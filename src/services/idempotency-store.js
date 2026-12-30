'use strict';

const crypto = require('node:crypto');
const { DEFAULT_GROUP, normalizeAccessTag } = require('./user-service');

// Uma tentativa que consta como em andamento há mais tempo que isto é dada como interrompida, e a
// próxima entrega da mesma chave roda de novo.
const STALE_PROCESSING_MS = 2 * 60 * 1000;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const PRUNE_PROBABILITY = 0.02;
// Quantas ações concluídas, mas ainda sem o registro de conclusão gravado, este processo lembra.
const MAX_UNMARKED = 500;

function hashKey(value, pepper = '') {
  return crypto.createHash('sha256').update(`${pepper}:${String(value || '')}`).digest('hex').slice(0, 32);
}

// Garante que uma ação mutável rode uma única vez por chave, mesmo após retry do
// webhook, reinício do processo ou resposta duplicada do modelo. As chaves são
// armazenadas como hash para não expor telefone, mensagem ou identificadores.
function createIdempotencyStore({
  db,
  firebaseOps,
  now = () => new Date(),
  pepper = '',
  random = Math.random,
}) {
  const { get, ref, transaction, update } = firebaseOps;
  // Ações que terminaram, mas cujo registro de conclusão não pôde ser gravado (o banco caiu logo
  // depois). Sem esta lembrança, a chave "em andamento" venceria e a mesma ação rodaria de novo.
  // Vale só para este processo: depois de um reinício, resta o prazo de STALE_PROCESSING_MS.
  const unmarked = new Map();

  function hash(value) {
    return hashKey(value, pepper);
  }

  function pathFor(scope, key) {
    const tag = normalizeAccessTag(scope);
    const hashed = hash(key);

    return tag
      ? `grupos/${DEFAULT_GROUP}/usuarios/${tag}/idempotencia/${hashed}`
      : `sistema/idempotencia/${hash(scope)}/${hashed}`;
  }

  // A mesma chave com outro conteúdo não é uma repetição: é um pedido diferente que reaproveitou a chave.
  const isAnother = (record, content) => Boolean(content && record?.conteudo && record.conteudo !== content);

  // Devolve se a chave ficou com esta chamada e, quando não ficou, se o motivo é outra tentativa
  // que ainda consta como em andamento (em vez de uma que já terminou).
  async function claim(path, tipo, content) {
    const startedAt = now();
    let seen = null;
    const result = await transaction(ref(db, path), (current) => {
      seen = current || null;

      if (current?.estado === 'concluido' || isAnother(current, content)) {
        return undefined;
      }

      if (current?.estado === 'processando') {
        const age = startedAt.getTime() - new Date(current.em || 0).getTime();

        if (Number.isFinite(age) && age < STALE_PROCESSING_MS) {
          return undefined;
        }
      }

      return {
        ...(content ? { conteudo: content } : {}),
        em: startedAt.toISOString(),
        estado: 'processando',
        tipo: String(tipo || 'acao').slice(0, 40),
      };
    });

    const claimed = result?.committed === true;
    const mismatch = !claimed && isAnother(seen, content);

    return { claimed, mismatch, unfinished: !claimed && !mismatch && seen?.estado === 'processando' };
  }

  // Grava que a ação terminou. Se a ação apagou os dados da pessoa (ex.: "apagar meus dados"), o
  // registro sumiu junto e não é recriado.
  async function markDone(path, record) {
    const outcome = await transaction(ref(db, path), (current) => (current ? record : undefined));

    return outcome?.committed === true;
  }

  function remember(path, record) {
    unmarked.delete(path);
    unmarked.set(path, record);

    while (unmarked.size > MAX_UNMARKED) {
      unmarked.delete(unmarked.keys().next().value);
    }
  }

  // Solta a chave de uma tentativa que não aconteceu, para a próxima entrega poder tentar.
  async function release(path) {
    await transaction(ref(db, path), (current) => (current?.estado === 'processando' ? null : undefined))
      .catch(() => null);
  }

  // `finished(resultado)` diz se a ação aconteceu de fato. Quando ela só esbarrou em outra tentativa
  // ainda em andamento, a chave não pode ficar como concluída: seria afirmar o que não se sabe.
  // `content` é o resumo do que foi pedido, para quem recebe a chave de fora (a API): a mesma chave com outro
  // conteúdo volta com `mismatch`, e nada roda.
  async function run({ content = null, execute, finished = () => true, key, scope, tipo }) {
    if (!key || !scope) {
      return {
        duplicate: false,
        result: await execute(),
      };
    }

    const path = pathFor(scope, key);

    if (unmarked.has(path)) {
      if (isAnother(unmarked.get(path), content)) {
        return { duplicate: true, mismatch: true, result: null, unfinished: false };
      }

      // A ação já foi feita por este processo: não roda de novo. Aproveita para gravar a conclusão;
      // enquanto ela não estiver gravada, a lembrança fica.
      if (await markDone(path, unmarked.get(path)).catch(() => false)) {
        unmarked.delete(path);
      }

      return { duplicate: true, result: null, unfinished: false };
    }

    const { claimed, mismatch, unfinished } = await claim(path, tipo, content);

    if (!claimed) {
      // `unfinished`: a outra tentativa não terminou (está rodando agora ou parou no meio). Quem
      // chama não pode dizer à pessoa que a ação foi registrada.
      return { duplicate: true, ...(mismatch ? { mismatch } : {}), result: null, unfinished };
    }

    let result;

    try {
      result = await execute();
    } catch (err) {
      await release(path);
      throw err;
    }

    if (!finished(result)) {
      await release(path);

      return { duplicate: false, result };
    }

    const done = {
      ...(content ? { conteudo: content } : {}),
      concluidoEm: now().toISOString(),
      estado: 'concluido',
      tipo: String(tipo || 'acao').slice(0, 40),
    };

    // A ação terminou. Se a gravação disso falhar, o resultado continua valendo e o processo lembra.
    await markDone(path, done).catch(() => remember(path, done));

    await maybePrune(path);

    return { duplicate: false, result };
  }

  // Limpeza ocasional: chaves com mais de 7 dias não protegem mais contra retry.
  async function maybePrune(path) {
    if (typeof get !== 'function' || typeof update !== 'function' || random() >= PRUNE_PROBABILITY) {
      return;
    }

    try {
      const folder = path.slice(0, path.lastIndexOf('/'));
      const snap = await get(ref(db, folder));
      const limit = now().getTime() - RETENTION_MS;
      const stale = Object.entries(snap.val() || {})
        .filter(([, record]) => new Date(record?.concluidoEm || record?.em || 0).getTime() < limit)
        .map(([key]) => [`${folder}/${key}`, null]);

      if (stale.length) {
        await update(ref(db), Object.fromEntries(stale));
      }
    } catch (_) {
      // A limpeza é opcional; nunca interrompe a ação principal.
    }
  }

  return {
    hashKey: hash,
    pathFor,
    run,
  };
}

module.exports = {
  MAX_UNMARKED,
  STALE_PROCESSING_MS,
  createIdempotencyStore,
  hashKey,
};
