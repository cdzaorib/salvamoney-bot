'use strict';

const { randomBytes } = require('node:crypto');

// O que uma pessoa precisa saber porque outra agiu ("Carlos aceitou", "Bia informou um pagamento").
//
//   notificacoes/{tag}/{id}   o que aconteceu, para a central de notificações do painel
//   avisosPendentes/{id}      a mensagem de WhatsApp que ainda precisa sair
//
// Os dois são gravados junto com a mudança. Se o WhatsApp falhar, ou o servidor cair logo depois, o aviso
// continua na fila e sai mais tarde: a mudança nunca se desfaz nem se repete por causa dele.
const QUEUE = 'avisosPendentes';
const LOG = 'notificacoes';
// Enquanto o próprio pedido entrega o aviso, a fila não mexe nele.
const FIRST_TRY_MS = 2 * 60 * 1000;
const MINUTE = 60 * 1000;
const RETRY_AFTER = [10 * MINUTE, 30 * MINUTE, 2 * 60 * MINUTE, 6 * 60 * MINUTE, 12 * 60 * MINUTE];
const KEEP_MS = 90 * 24 * 60 * MINUTE;
const KEEP_MAX = 200;

// `canRetry` diz se agora é hora de repetir um aviso: de madrugada, o que falhou espera a manhã.
function createOutbox({ canRetry = () => true, db, firebaseOps, logger = console, now = () => new Date() }) {
  const { get, ref, transaction, update } = firebaseOps;
  const senders = new Map();
  const read = async (path) => (await get(ref(db, path))).val();
  let last = 0;

  // Cresce com o tempo: a ordem dos ids é a ordem dos acontecimentos, e o último visto serve de marcador.
  function newId() {
    last = Math.max(now().getTime(), last + 1);

    return `n${last.toString(36).padStart(9, '0')}_${randomBytes(4).toString('hex')}`;
  }

  // Quem sabe escrever e enviar os avisos de um assunto. Devolve true (saiu), false (não saiu, tentar depois)
  // ou null (deixou de fazer sentido: a cobrança foi cancelada antes de o aviso sair).
  function register(subject, send) {
    senders.set(subject, send);
  }

  // Prepara os avisos de uma mudança. `changes` entra na mesma gravação dela; depois, é só entregar.
  async function prepare(notices) {
    const changes = {};
    const records = [];
    const em = now().toISOString();

    for (const { dados = {}, de, para, pedido, silent = false, subject, tipo, valor = null } of notices) {
      const id = newId();
      const record = { assunto: subject, dados, de, em, para, pedido, tipo };

      changes[`${LOG}/${para}/${id}`] = { assunto: subject, de, em, pedido, tipo, ...(valor === null ? {} : { valor }) };

      if (!silent) {
        changes[`${QUEUE}/${id}`] = { ...record, livreEm: new Date(now().getTime() + FIRST_TRY_MS).toISOString(), tentativas: 0 };
        records.push({ ...record, id, tentativas: 0 });
      }
    }

    for (const tag of new Set(notices.map(({ para }) => para))) {
      const saved = Object.entries((await read(`${LOG}/${tag}`)) || {}).sort(([a], [b]) => b.localeCompare(a));
      const limit = now().getTime() - KEEP_MS;

      saved.filter(([, item], index) => index >= KEEP_MAX - 1 || Date.parse(item?.em) < limit).forEach(([id]) => {
        changes[`${LOG}/${tag}/${id}`] = null;
      });
    }

    return { changes, records };
  }

  async function deliver(record) {
    const send = senders.get(record.assunto);
    let sent = false;

    try {
      sent = send ? await send(record) : null;
    } catch {
      logger.warn?.('[avisos] um aviso não saiu e vai ser tentado de novo.');
    }

    const waitMs = RETRY_AFTER[record.tentativas];

    if (sent !== false || waitMs === undefined) {
      await update(ref(db), { [`${QUEUE}/${record.id}`]: null });
    } else {
      await update(ref(db, `${QUEUE}/${record.id}`), {
        livreEm: new Date(now().getTime() + waitMs).toISOString(),
        tentativas: record.tentativas + 1,
      });
    }

    return Boolean(sent);
  }

  // Tenta de novo os avisos que ficaram para trás. Dois servidores não pegam o mesmo aviso.
  async function flush() {
    if (!canRetry()) {
      return { sent: 0 };
    }

    const waiting = Object.entries((await read(QUEUE)) || {}).sort(([a], [b]) => a.localeCompare(b));
    let sent = 0;

    for (const [id] of waiting.filter(([, record]) => !(Date.parse(record?.livreEm) > now().getTime()))) {
      let mine = null;
      const { committed } = await transaction(ref(db, `${QUEUE}/${id}`), (current) => {
        mine = null;

        if (!current) {
          return current ?? null;
        }

        if (Date.parse(current.livreEm) > now().getTime()) {
          return undefined;
        }

        mine = { ...current, livreEm: new Date(now().getTime() + FIRST_TRY_MS).toISOString() };

        return mine;
      });

      if (committed && mine) {
        sent += await deliver({ ...mine, id }) ? 1 : 0;
      }
    }

    return { sent };
  }

  // A central de notificações, da mais nova para a mais antiga. `before` continua a lista; `after` traz só as novas.
  async function list(tag, { after = '', before = '', limit = 30 } = {}) {
    const saved = Object.entries((await read(`${LOG}/${tag}`)) || {})
      .filter(([id, item]) => item && (!after || id > after) && (!before || id < before))
      .sort(([a], [b]) => b.localeCompare(a));

    return { items: saved.slice(0, limit).map(([id, item]) => ({ ...item, id })), more: saved.length > limit };
  }

  async function markRead(tag, ids) {
    const saved = (await read(`${LOG}/${tag}`)) || {};
    const lidaEm = now().toISOString();
    const known = (ids || Object.keys(saved)).filter((id) => saved[id] && !saved[id].lidaEm);

    if (known.length) {
      await update(ref(db, `${LOG}/${tag}`), Object.fromEntries(known.map((id) => [`${id}/lidaEm`, lidaEm])));
    }

    return { read: known.length };
  }

  // O que sai junto com a conta: as notificações dela e os avisos que falam dela.
  async function deletionPaths(tag) {
    const waiting = Object.entries((await read(QUEUE)) || {}).filter(([, record]) => record?.para === tag || record?.de === tag);

    return { [`${LOG}/${tag}`]: null, ...Object.fromEntries(waiting.map(([id]) => [`${QUEUE}/${id}`, null])) };
  }

  return { deletionPaths, deliver, flush, list, markRead, prepare, register };
}

module.exports = { LOG, QUEUE, createOutbox };
