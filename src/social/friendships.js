'use strict';

const crypto = require('node:crypto');
const { createSerialQueue } = require('../bot/serial-queue');
const { userPath } = require('../bot/user-data');
const { normalizeAccessTag } = require('../services/user-service');

// A relação entre duas pessoas tem um registro só, e é nele que toda mudança acontece, de uma vez:
//
//   amizades/{menor}_{maior}     { id, estado, de, para, ... , versao }
//
// Cada pessoa guarda uma cópia do lado dela, que é o que o resto do sistema lê (e onde moram o apelido
// e o primeiro nome):
//
//   grupos/SALVAMONEY/usuarios/{tag}/amigos/{outra}
//
// Dois convites ao mesmo tempo, ou um "aceitar" junto de um "cancelar", disputam o registro único: um
// deles vale primeiro e o outro já encontra o resultado. As cópias são refeitas a partir dele.
const ROOT = 'amizades';
const DAY_MS = 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 30 * DAY_MS;
// Quem teve o convite recusado espera cada vez mais para tentar de novo.
const AFTER_DECLINE_MS = [1, 7, 30].map((days) => days * DAY_MS);
const AFTER_CANCEL_MS = DAY_MS;
const MAX_HISTORY = 30;
const PENDING = new Set(['convite_enviado', 'convite_recebido']);

const pairKey = (a, b) => [a, b].sort().join('_');
const timeOf = (iso) => Date.parse(iso || '') || 0;
const newId = () => `am_${crypto.randomBytes(10).toString('hex')}`;

function noted(pair, at, action, by, changes) {
  const history = [...(Array.isArray(pair?.historico) ? pair.historico : Object.values(pair?.historico || {})), { acao: action, em: at, por: by }];

  return { ...pair, ...changes, atualizadoEm: at, historico: history.slice(-MAX_HISTORY) };
}

// Quando este convite foi feito. `criadoEm` é o começo da relação, e a mesma pessoa pode ser convidada mais de uma vez.
const invitedAt = ({ criadoEm, expiraEm }) => (timeOf(expiraEm) ? new Date(timeOf(expiraEm) - INVITE_TTL_MS).toISOString() : criadoEm || null);

// Um convite sem resposta perde a validade. Não há nada agendado para isso: vale na próxima leitura.
function settled(pair, at) {
  return pair?.estado === 'pendente' && timeOf(pair.expiraEm) && timeOf(pair.expiraEm) <= timeOf(at)
    ? noted(pair, at, 'expirada', null, { estado: 'expirada' })
    : pair;
}

// Até quando quem convida precisa esperar para convidar a mesma pessoa outra vez.
function waitUntil(pair, from) {
  if (pair?.de !== from) {
    return 0;
  }

  if (pair.estado === 'recusada') {
    const times = Math.max(Number(pair.recusas) || 1, 1);

    return timeOf(pair.respondidoEm || pair.atualizadoEm) + AFTER_DECLINE_MS[Math.min(times, AFTER_DECLINE_MS.length) - 1];
  }

  return ['cancelada', 'expirada'].includes(pair.estado) ? timeOf(pair.enviadoEm) + AFTER_CANCEL_MS : 0;
}

// ─── AS MUDANÇAS POSSÍVEIS ────────────────────────────────
// Cada uma recebe o registro atual (ou null) e devolve { code } e, quando algo muda, `next`.
const STEPS = {
  accept(pair, { at, by }) {
    if (pair?.estado === 'ativa') {
      return { code: 'friends' };
    }

    if (pair?.estado !== 'pendente' || pair.para !== by) {
      return { code: pair?.estado === 'expirada' && pair.para === by ? 'expired' : 'not_found' };
    }

    return { code: 'accepted', next: noted(pair, at, 'aceita', by, { aceitaEm: at, estado: 'ativa', recusas: 0, removidaEm: null, respondidoEm: at }) };
  },

  block(pair, { at, by, other }) {
    if (pair?.bloqueios?.[by]) {
      return { code: 'blocked_before' };
    }

    // Quem foi bloqueado não é avisado: para essa pessoa, a amizade acabou ou o convite não foi aceito.
    const estado = pair?.estado === 'ativa' ? 'removida' : pair?.estado === 'pendente' ? (pair.de === by ? 'cancelada' : 'recusada') : pair?.estado || 'nenhuma';

    return {
      code: 'blocked',
      next: noted(pair || { criadoEm: at, de: by, id: newId(), para: other }, at, 'bloqueada', by, {
        bloqueios: { ...(pair?.bloqueios || {}), [by]: at },
        estado,
        ...(pair?.estado === 'ativa' ? { removidaEm: at } : {}),
        ...(estado === 'recusada' && pair?.estado === 'pendente' ? { recusas: (Number(pair.recusas) || 0) + 1, respondidoEm: at } : {}),
      }),
    };
  },

  cancel(pair, { at, by }) {
    return pair?.estado === 'pendente' && pair.de === by
      ? { code: 'cancelled', next: noted(pair, at, 'cancelada', by, { estado: 'cancelada' }) }
      : { code: 'not_found' };
  },

  decline(pair, { at, by }) {
    if (pair?.estado !== 'pendente' || pair.para !== by) {
      return { code: pair?.estado === 'recusada' && pair.para === by ? 'declined_before' : 'not_found' };
    }

    return { code: 'declined', next: noted(pair, at, 'recusada', by, { estado: 'recusada', recusas: (Number(pair.recusas) || 0) + 1, respondidoEm: at }) };
  },

  // Não muda nada: só confere a validade do convite e refaz as cópias dos dois lados.
  look: (pair) => ({ code: pair ? 'found' : 'not_found' }),

  remove(pair, { at, by }) {
    return pair?.estado === 'ativa'
      ? { code: 'removed', next: noted(pair, at, 'removida', by, { estado: 'removida', removidaEm: at }) }
      : { code: pair?.estado === 'removida' ? 'removed_before' : 'not_found' };
  },

  request(pair, { at, by, origin, other }) {
    if (pair?.bloqueios?.[by]) {
      return { code: 'blocked_by_me' };
    }

    if (pair?.bloqueios?.[other]) {
      return { code: 'unavailable' };
    }

    if (pair?.estado === 'ativa') {
      return { code: 'friends' };
    }

    if (pair?.estado === 'pendente') {
      // Os dois se convidaram: ninguém precisa responder mais nada.
      return pair.de === by ? { code: 'sent_before' } : STEPS.accept(pair, { at, by });
    }

    const until = waitUntil(pair, by);

    if (until > timeOf(at)) {
      return { code: 'too_soon', until: new Date(until).toISOString() };
    }

    return {
      code: 'sent',
      next: noted(pair, at, 'enviada', by, {
        criadoEm: pair?.criadoEm || at,
        de: by,
        enviadoEm: at,
        estado: 'pendente',
        expiraEm: new Date(timeOf(at) + INVITE_TTL_MS).toISOString(),
        id: pair?.id || newId(),
        origem: origin || null,
        para: other,
        // As recusas contam contra quem convidou; se agora é a outra pessoa que convida, começa do zero.
        recusas: pair?.de === by ? Number(pair.recusas) || 0 : 0,
      }),
    };
  },

  unblock(pair, { at, by }) {
    if (!pair?.bloqueios?.[by]) {
      return { code: 'not_blocked' };
    }

    const { [by]: _mine, ...others } = pair.bloqueios;

    return { code: 'unblocked', next: noted(pair, at, 'desbloqueada', by, { bloqueios: Object.keys(others).length ? others : null }) };
  },
};

// O que a outra pessoa precisa saber da situação atual, com o momento em que ela começou: o convite, o aceite ou
// a recusa. É o que fica anotado em `avisado` depois que o aviso sai, para ele não se repetir nem se perder.
function toldMark(pair) {
  const since = { ativa: pair?.aceitaEm, pendente: pair?.enviadoEm, recusada: pair?.respondidoEm }[pair?.estado];

  return since ? `${pair.estado} ${since}` : null;
}

// Como a relação aparece para uma das duas pessoas.
function stateFor(pair, tag) {
  if (pair.bloqueios?.[tag]) {
    return 'bloqueada';
  }

  if (pair.estado === 'pendente') {
    return pair.de === tag ? 'convite_enviado' : 'convite_recebido';
  }

  return pair.estado === 'nenhuma' ? null : pair.estado;
}

// O registro único de uma relação que só existia nas duas cópias, antes de ele existir.
function fromCopies(mine, theirs, { me, other }) {
  const [state, reverse] = [mine?.estado, theirs?.estado];

  if (!state && !reverse) {
    return null;
  }

  const sentByMe = state === 'convite_enviado' || reverse === 'convite_recebido' ||
    (!PENDING.has(state) && !PENDING.has(reverse) && Boolean(mine?.ultimoConviteEm) && timeOf(mine.ultimoConviteEm) >= timeOf(theirs?.ultimoConviteEm));
  const sender = sentByMe ? mine : theirs;
  const pending = PENDING.has(state) || PENDING.has(reverse);
  const active = !pending && (state || reverse) === 'ativa' && (reverse || state) === 'ativa';
  const sentAt = sender?.ultimoConviteEm || sender?.criadoEm || mine?.criadoEm || theirs?.criadoEm || null;
  const removed = mine?.removidaEm || theirs?.removidaEm || mine?.aceitaEm || theirs?.aceitaEm;
  const pair = {
    aceitaEm: mine?.aceitaEm || theirs?.aceitaEm || null,
    atualizadoEm: mine?.atualizadoEm || theirs?.atualizadoEm || null,
    criadoEm: mine?.criadoEm || theirs?.criadoEm || null,
    de: sentByMe ? me : other,
    enviadoEm: sentAt,
    // Antes, um convite cancelado ficava com o mesmo nome de uma amizade desfeita.
    estado: pending ? 'pendente' : active ? 'ativa' : [state, reverse].includes('recusada') ? 'recusada' : removed ? 'removida' : 'cancelada',
    expiraEm: pending && sentAt ? new Date(timeOf(sentAt) + INVITE_TTL_MS).toISOString() : null,
    id: newId(),
    para: sentByMe ? other : me,
    recusas: [state, reverse].includes('recusada') ? 1 : 0,
    removidaEm: mine?.removidaEm || theirs?.removidaEm || null,
    respondidoEm: null,
    versao: 0,
  };

  // O que aconteceu antes de o registro existir já foi avisado na época.
  return { ...pair, avisado: toldMark(pair) };
}

function createFriendships({ db, firebaseOps, logger = console, now = () => new Date(), userData }) {
  const { get, ref, transaction, update } = firebaseOps;
  // Neste processo, as mudanças da mesma relação andam uma de cada vez.
  const inOrder = createSerialQueue({ maxWaitMs: 10000 });
  const read = async (path) => (await get(ref(db, path))).val();
  const copyPath = (owner, friend) => `${userPath(owner)}/amigos/${friend}`;

  async function list(tag) {
    const copies = (await userData.readChild(tag, 'amigos')) || {};

    return Object.entries(copies)
      .map(([friendTag, value]) => ({ ...(value || {}), tag: normalizeAccessTag(friendTag) }))
      .filter((friend) => friend.tag && friend.estado)
      .sort((a, b) => String(a.apelido || a.primeiroNome || '').localeCompare(String(b.apelido || b.primeiroNome || '')));
  }

  // Escreve o lado de cada pessoa a partir do registro único. Se ele mudou nesse meio-tempo, escreve de novo:
  // quem gravar por último sempre deixa as cópias iguais ao registro mais novo.
  async function project(key, fieldsFor) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const pair = await read(`${ROOT}/${key}`);

      if (!pair) {
        return null;
      }

      const changes = { [`${ROOT}/${key}/copiado`]: pair.versao };

      for (const tag of [pair.de, pair.para]) {
        const other = tag === pair.de ? pair.para : pair.de;
        const estado = stateFor(pair, tag);
        const fields = {
          aceitaEm: pair.aceitaEm || null,
          atualizadoEm: pair.atualizadoEm || null,
          criadoEm: pair.criadoEm || null,
          expiraEm: pair.estado === 'pendente' ? pair.expiraEm || null : null,
          id: pair.id,
          removidaEm: pair.removidaEm || null,
          ultimoConviteEm: pair.de === tag ? pair.enviadoEm || null : null,
          ...(await fieldsFor?.(tag, other, pair) || {}),
          estado,
        };

        if (estado) {
          Object.entries(fields).forEach(([name, value]) => {
            changes[`${copyPath(tag, other)}/${name}`] = value ?? null;
          });
        } else {
          changes[copyPath(tag, other)] = null;
        }
      }

      await update(ref(db), changes);

      if ((await read(`${ROOT}/${key}/versao`)) === pair.versao) {
        return pair;
      }
    }

    logger.warn?.('[amizade] as cópias desta relação continuam mudando; a próxima leitura refaz.');

    return await read(`${ROOT}/${key}`);
  }

  // Uma mudança na relação de `by` com `other`. `fieldsFor(dono, outra, par)` diz o que mais entra na cópia de
  // cada um (nome, apelido), porque isso depende de quem está olhando.
  async function change(step, { by, fieldsFor, origin, other }) {
    const key = pairKey(by, other);

    return await inOrder(key, async () => {
      const at = now().toISOString();
      const [mine, theirs, existing] = await Promise.all([read(copyPath(by, other)), read(copyPath(other, by)), read(`${ROOT}/${key}`)]);
      const legacy = existing ? null : fromCopies(mine, theirs, { me: by, other });
      let outcome = null;
      const { snapshot } = await transaction(ref(db, `${ROOT}/${key}`), (current) => {
        const start = current || legacy;
        const pair = settled(start, at);

        outcome = STEPS[step](pair, { at, by, origin, other });

        const next = outcome.next || (pair !== start || (!current && legacy) ? pair : null);

        // Sem mudança, devolve o que está lá: desistir da gravação esconderia uma mudança que acabou de acontecer.
        return next ? { ...next, versao: (Number(start?.versao) || 0) + 1 } : current ?? null;
      });
      const saved = snapshot.val();
      const pair = saved && (outcome.next || saved.copiado !== saved.versao || step === 'look') ? await project(key, fieldsFor) : saved;

      return { ...outcome, next: undefined, pair };
    });
  }

  // O aviso desta situação ainda não saiu? Uma queda ou o WhatsApp fora do ar deixam isso em aberto, e quem
  // repete o pedido faz o bot tentar outra vez.
  const isUntold = (pair) => Boolean(toldMark(pair)) && pair.avisado !== toldMark(pair);

  async function markTold(pair) {
    await update(ref(db, `${ROOT}/${pairKey(pair.de, pair.para)}`), { avisado: toldMark(pair) });
  }

  // A relação entre duas pessoas, sem mudar nada. Serve para as relações de antes, que só têm as cópias.
  async function between(me, other) {
    const [pair, mine, theirs] = await Promise.all([read(`${ROOT}/${pairKey(me, other)}`), read(copyPath(me, other)), read(copyPath(other, me))]);

    return settled(pair || fromCopies(mine, theirs, { me, other }), now().toISOString());
  }

  // Tudo o que as duas pontas guardam sobre uma pessoa, para apagar junto com a conta dela.
  async function deletionPaths(rawTag) {
    const tag = normalizeAccessTag(rawTag);

    return tag ? Object.fromEntries((await list(tag)).map((friend) => [`${ROOT}/${pairKey(tag, friend.tag)}`, null])) : {};
  }

  return { between, change, deletionPaths, isUntold, list, markTold };
}

module.exports = { AFTER_DECLINE_MS, INVITE_TTL_MS, ROOT, STEPS, createFriendships, fromCopies, invitedAt, pairKey, settled, stateFor, waitUntil };
