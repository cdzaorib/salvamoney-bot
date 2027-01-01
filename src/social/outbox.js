'use strict';

const { randomBytes } = require('node:crypto');

// O que uma pessoa precisa saber porque outra agiu ("Carlos aceitou", "Bia informou um pagamento").
//
//   notificacoes/{tag}/{id}   o que aconteceu, para a central de notificações do painel
//   avisosPendentes/{id}      a mensagem de WhatsApp que ainda precisa sair
//
// Os dois são gravados junto com a mudança. Se o WhatsApp falhar, ou o servidor cair logo depois, o aviso
// continua na fila e sai mais tarde: a mudança nunca se desfaz nem se repete por causa dele.
//
// Na API oficial do WhatsApp, quem não escreve há 24 horas não pode receber texto livre (docs/canais-whatsapp.md). O
// aviso fica com `espera` e sai quando a pessoa escrever.
//
// De madrugada ninguém é acordado: o aviso espera a manhã, ou a pessoa escrever.
const QUEUE = 'avisosPendentes';
const LOG = 'notificacoes';
// Enquanto o próprio pedido entrega o aviso, a fila não mexe nele.
const FIRST_TRY_MS = 2 * 60 * 1000;
const MINUTE = 60 * 1000;
const RETRY_AFTER = [10 * MINUTE, 30 * MINUTE, 2 * 60 * MINUTE, 6 * 60 * MINUTE, 12 * 60 * MINUTE];
// Quem espera a pessoa escrever é conferido de tempos em tempos, para o caso de o servidor ter reiniciado nesse meio-tempo.
const WAIT_CHECK_MS = 6 * 60 * MINUTE;
const WAIT_MAX_MS = 30 * 24 * 60 * MINUTE;
const KEEP_MS = 90 * 24 * 60 * MINUTE;
const KEEP_MAX = 200;
// Quem escreveu há pouco está acordado: a conta dividida no bar às 23h30 chega na hora.
const AROUND_MS = 30 * MINUTE;
const MESSAGE = 'recado';

// `canRetry` diz se agora é hora de repetir um aviso: à noite, o que falhou espera a manhã. `mustWait` diz se um aviso novo
// também precisa esperar; `isAround` é se a pessoa usou o bot há pouco. `onDeliver` roda antes de cada entrega, saia ela agora ou não.
function createOutbox({ canRetry = () => true, db, firebaseOps, logger = console, mustWait = () => false, now = () => new Date(), onDeliver = () => {} }) {
  const { get, ref, transaction, update } = firebaseOps;
  const senders = new Map();
  const read = async (path) => (await get(ref(db, path))).val();
  const later = (ms) => new Date(now().getTime() + ms).toISOString();
  // Quem escreveu no WhatsApp desde a última passada pela fila.
  const back = new Set();
  const seen = new Map();
  let last = 0;

  // Cresce com o tempo: a ordem dos ids é a ordem dos acontecimentos, e o último visto serve de marcador.
  function newId() {
    last = Math.max(now().getTime(), last + 1);

    return `n${last.toString(36).padStart(9, '0')}_${randomBytes(4).toString('hex')}`;
  }

  // Quem sabe escrever e enviar os avisos de um assunto. Devolve o que o canal respondeu ({ ok, reason? }), ou só true
  // ou false, ou null (deixou de fazer sentido: a cobrança foi cancelada antes de o aviso sair).
  function register(subject, send) {
    senders.set(subject, send);
  }

  // Prepara os avisos de uma mudança. `changes` entra na mesma gravação dela; depois, é só entregar.
  async function prepare(notices) {
    const changes = {};
    const records = [];
    const em = now().toISOString();

    // `log` é o que só a lista do painel precisa saber, como o nome da meta.
    for (const { dados = {}, de, log = {}, para, pedido, silent = false, subject, tipo, valor = null } of notices) {
      const id = newId();
      const record = { assunto: subject, dados, de, em, para, pedido, tipo };

      changes[`${LOG}/${para}/${id}`] = { assunto: subject, de, em, pedido, tipo, ...(valor === null ? {} : { valor }), ...log };

      if (!silent) {
        changes[`${QUEUE}/${id}`] = { ...record, livreEm: later(FIRST_TRY_MS), tentativas: 0 };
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

  // O que fica anotado em um aviso que não saiu. Null: ele sai da fila.
  function retryOf({ em, tentativas }, reason) {
    if (reason === 'fora_da_janela') {
      return now().getTime() - Date.parse(em) < WAIT_MAX_MS ? { espera: true, livreEm: later(WAIT_CHECK_MS) } : null;
    }

    // Qualquer outro motivo quer dizer que repetir não adianta.
    return reason || RETRY_AFTER[tentativas] === undefined ? null : { livreEm: later(RETRY_AFTER[tentativas]), tentativas: tentativas + 1 };
  }

  const isAround = (tag) => now().getTime() - (seen.get(tag) || 0) < AROUND_MS;

  async function deliver(record) {
    onDeliver(record);

    if (mustWait(record, { isAround: isAround(record.para) })) {
      await update(ref(db, `${QUEUE}/${record.id}`), { livreEm: now().toISOString() });

      return false;
    }

    const send = senders.get(record.assunto);
    let result = { ok: false };

    try {
      const answer = send ? await send(record) : null;

      result = typeof answer === 'boolean' ? { ok: answer } : answer;
    } catch {
      logger.warn?.('[avisos] um aviso não saiu e vai ser tentado de novo.');
    }

    const retry = result && !result.ok ? retryOf(record, result.reason) : null;

    await (retry ? update(ref(db, `${QUEUE}/${record.id}`), retry) : update(ref(db), { [`${QUEUE}/${record.id}`]: null }));

    return Boolean(result?.ok);
  }

  // Um texto pronto para uma pessoa, sem lugar na lista do painel. Devolve se saiu agora; se não, ele continua na fila.
  async function say(para, texto) {
    const id = newId();
    const record = { assunto: MESSAGE, dados: { texto }, de: para, em: now().toISOString(), para, pedido: id, tentativas: 0, tipo: MESSAGE };

    await update(ref(db), { [`${QUEUE}/${id}`]: { ...record, livreEm: later(FIRST_TRY_MS) } });

    return await deliver({ ...record, id });
  }

  // A pessoa escreveu no WhatsApp: o que esperava por isso sai na próxima passada, depois da resposta a ela.
  function heard(tag) {
    back.add(tag);

    if (seen.size > 5000) {
      [...seen.keys()].filter((other) => !isAround(other)).forEach((other) => seen.delete(other));
    }

    seen.set(tag, now().getTime());
  }

  // De vários avisos iguais sobre a mesma conta que ficaram esperando, só o mais novo interessa.
  async function dropRepeated(waiting) {
    const about = ({ assunto, para, pedido, tipo }) => [para, assunto, pedido, tipo].join(' ');
    const parked = waiting.filter(([, record]) => record?.espera);
    const newest = new Map(parked.map(([id, record]) => [about(record), id]));
    const old = new Set(parked.filter(([id, record]) => newest.get(about(record)) !== id).map(([id]) => id));

    if (old.size) {
      await update(ref(db), Object.fromEntries([...old].map((id) => [`${QUEUE}/${id}`, null])));
    }

    return waiting.filter(([id]) => !old.has(id));
  }

  // Tenta de novo os avisos que ficaram para trás. Dois servidores não pegam o mesmo aviso.
  async function flush() {
    const isOpen = canRetry();

    if (!isOpen && !back.size) {
      return { sent: 0 };
    }

    const awake = new Set(back);
    // Fora do horário, só quem acabou de escrever recebe.
    const isDue = (record) => (isOpen || awake.has(record?.para)) &&
      (!(Date.parse(record?.livreEm) > now().getTime()) || Boolean(record.espera && awake.has(record.para)));

    back.clear();

    const waiting = await dropRepeated(Object.entries((await read(QUEUE)) || {}).sort(([a], [b]) => a.localeCompare(b)));
    let sent = 0;

    for (const [id] of waiting.filter(([, record]) => isDue(record))) {
      let mine = null;
      const { committed } = await transaction(ref(db, `${QUEUE}/${id}`), (current) => {
        mine = null;

        if (!current) {
          return current ?? null;
        }

        if (!isDue(current)) {
          return undefined;
        }

        const { espera: _, ...rest } = current;

        mine = { ...rest, livreEm: later(FIRST_TRY_MS) };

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

  return { deletionPaths, deliver, flush, heard, list, markRead, prepare, register, say };
}

module.exports = { LOG, MESSAGE, QUEUE, createOutbox };
