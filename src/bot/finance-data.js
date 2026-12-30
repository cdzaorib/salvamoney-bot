'use strict';

const { getContext } = require('../ai/request-context');
const { isCountableExpense, withPlainName } = require('../services/transaction-store');
const { addMonthsIso } = require('./card-cycle');
const { userPath } = require('./user-data');

const LAST_NOTE = 'ultimoRegistro';

const DEEP_RECORD = /^(?:gastos|perfilFinanceiro\/(?:dividas|objetivos))\//;

// O registro a que um campo pertence: "contasAvulsas/x/valor" é de "contasAvulsas/x".
function recordOf(path) {
  const parts = path.split('/');
  const size = DEEP_RECORD.test(path) ? 3 : 2;

  return parts.length > size ? parts.slice(0, size).join('/') : null;
}

// Leitura por período e gravação em bloco com histórico para desfazer. Toda mudança
// automática passa por aqui: ou entra inteira, ou não entra, e sempre dá para voltar.
function createFinanceData({ dateUtils, db, firebaseOps, now = () => new Date() }) {
  const { get, ref, update } = firebaseOps;

  function monthKeyOf(iso) {
    return dateUtils.monthKey(new Date(`${String(iso).slice(0, 7)}-15T12:00:00.000Z`));
  }

  function monthKeys(from, to) {
    const keys = [];

    for (let month = `${from.slice(0, 7)}-01`; month.slice(0, 7) <= to.slice(0, 7); month = addMonthsIso(month, 1)) {
      keys.push(monthKeyOf(month));
    }

    return keys;
  }

  async function read(tag, child) {
    return (await get(ref(db, `${userPath(tag)}/${child}`))).val() ?? null;
  }

  async function readAll(tag, children) {
    return await Promise.all(children.map((child) => read(tag, child)));
  }

  async function listExpenses(tag, { from, to }) {
    const keys = monthKeys(from, to);
    const months = await readAll(tag, keys.map((key) => `gastos/${key}`));

    return months.flatMap((month, index) => Object.entries(month || {})
      .filter(([, item]) => isCountableExpense(item))
      .map(([id, item]) => ({ ...withPlainName(item), id, monthKey: keys[index], path: `gastos/${keys[index]}/${id}` })));
  }

  function valueAt(node, path) {
    return path.reduce((value, key) => value?.[key], node) ?? null;
  }

  // Lê cada ramo uma vez só para guardar como estava antes.
  async function snapshotOf(tag, paths) {
    const branches = [...new Set(paths.map((path) => path.split('/').slice(0, 2).join('/')))];
    const values = Object.fromEntries((await readAll(tag, branches)).map((value, index) => [branches[index], value]));

    return paths.map((path) => {
      const parts = path.split('/');

      return { c: path, v: valueAt(values[parts.slice(0, 2).join('/')], parts.slice(2)) };
    });
  }

  function clean(value) {
    // O Firebase recusa `undefined`; o Postgres e os testes precisam se comportar igual.
    return value === undefined ? null : JSON.parse(JSON.stringify(value));
  }

  // Como estava antes, no formato que o desfazer lê: `c` é o caminho, `v` o valor e `d` o registro de que
  // a mudança depende, para não mexer no que já foi resolvido depois.
  function undoRecord(items, info) {
    return clean({
      ...info,
      criadoEm: now().toISOString(),
      itens: items.map(({ c, d, v }) => ({ c, ...(v === null ? {} : { v: JSON.stringify(v) }), ...(d ? { d } : {}) })),
    });
  }

  // `changes` usa caminhos dentro do usuário; null apaga.
  async function commit(tag, changes, { ownerOf = () => null, undoPath = null, undoInfo = {} } = {}) {
    const paths = Object.keys(changes);

    if (!paths.length) {
      return;
    }

    const root = userPath(tag);
    const multipath = Object.fromEntries(paths.map((path) => [`${root}/${path}`, clean(changes[path])]));

    if (undoPath) {
      markNoted();
      multipath[`${root}/${undoPath}`] = undoRecord((await snapshotOf(tag, paths)).map((item) => ({ ...item, d: ownerOf(item.c) })), undoInfo);
    }

    await update(ref(db), multipath);
  }

  // Devolver o valor de um gasto que já foi apagado criaria um gasto sem nome nem data.
  function ownerPath({ c, d, v }) {
    const [, expense, field] = c.match(/^(gastos\/[^/]+\/[^/]+)(\/.+)?$/) || [];

    return d || (field || v === undefined ? expense : null) || null;
  }

  // Devolve o registro com `apagados`: os gastos criados pela operação que saíram agora.
  async function undo(tag, undoPath) {
    const record = await read(tag, undoPath);
    const items = Object.values(record?.itens || {});

    if (!items.length) {
      return null;
    }

    const owners = await snapshotOf(tag, items.map(ownerPath).filter(Boolean));
    const gone = new Set(owners.filter(({ v }) => v === null).map(({ c }) => c));
    const changes = Object.fromEntries(items.filter((item) => !gone.has(ownerPath(item)))
      .map(({ c, v }) => [c, v === undefined ? null : JSON.parse(v)]));

    await commit(tag, { ...changes, [undoPath]: null });

    return {
      ...record,
      apagados: Object.entries(changes).filter(([path, value]) => value === null && /^gastos\/[^/]+\/[^/]+$/.test(path))
        .map(([path]) => path.split('/').pop()),
    };
  }

  // ─── O QUE A PESSOA ACABOU DE CONTAR ────────────────────
  // Tudo o que uma mensagem anota forma um registro só: uma lista de contas se desfaz de uma vez.
  function markNoted(items = []) {
    const message = getContext() || {};
    const noted = message.anotados || [];

    message.anotados = [...noted, ...items.filter(({ c }) => !noted.some((item) => item.c === c))];

    return message.anotados;
  }

  const hasNoted = () => Boolean(getContext()?.anotados);

  // Só depende de um registro o campo que já existia nele: o registro criado campo a campo sai inteiro.
  async function before(tag, paths) {
    const all = await snapshotOf(tag, [...paths, ...paths.map((path) => recordOf(path) || path)]);

    return paths.map((c, index) => ({ c, d: all[paths.length + index].v === null ? null : recordOf(c), v: all[index].v }));
  }

  // Grava o que a pessoa contou junto com o que havia antes, para "desfazer" e "apagar último" mexerem
  // nisso e não em outro gasto. Mudança automática usa o `commit`.
  async function note(tag, changes, info = {}) {
    await commit(tag, { ...changes, [LAST_NOTE]: undoRecord(markNoted(await before(tag, Object.keys(changes))), info) });
  }

  // Para quem grava por conta própria: chame antes de mudar, ou depois de criar com `isNew`.
  // Sem nenhum caminho, a mensagem fica marcada como algo que não volta atrás.
  async function remember(tag, paths, { isNew = false } = {}) {
    const items = markNoted(isNew ? paths.map((c) => ({ c, v: null })) : await before(tag, paths));

    await commit(tag, { [LAST_NOTE]: undoRecord(items, items.length ? {} : { avisado: getContext()?.avisou }) });
  }

  // Um gasto sozinho já é o último pela data. Junto de outros, a mensagem inteira vira um registro.
  async function noteExpense(tag, path) {
    const items = markNoted([{ c: path, v: null }]);

    if (items.length > 1) {
      await commit(tag, { [LAST_NOTE]: undoRecord(items) });
    }
  }

  // O último registro: `de` é o que está gravado agora, `para` é o que volta e `dono` é o registro do campo.
  // Não conta o que já voltou ao que era nem o campo de um registro que não existe mais.
  async function lastNote(tag) {
    const { itens, ...record } = (await read(tag, LAST_NOTE)) || {};
    const items = Object.values(itens || {});
    const all = await snapshotOf(tag, [...items.map(({ c }) => c), ...items.map(({ c, d }) => d || c)]);
    const changes = items.map(({ c, d, v }, index) => ({
      c, de: all[index].v, ...(d ? { dono: all[items.length + index].v, donoEm: d } : {}), para: v === undefined ? null : JSON.parse(v),
    })).filter(({ de, dono, para }) => dono !== null && JSON.stringify(de) !== JSON.stringify(para));

    return record.criadoEm && (changes.length || !items.length) ? { ...record, trocas: changes } : null;
  }

  // Troca o que está gravado pelo que havia antes. Fazer de novo traz de volta.
  async function undoNote(tag, { desfeito = false, trocas }) {
    await commit(tag, {
      ...Object.fromEntries(trocas.map(({ c, para }) => [c, para])),
      [LAST_NOTE]: undoRecord(trocas.map(({ c, de, donoEm }) => ({ c, d: donoEm, v: de })), { desfeito: !desfeito }),
    });
  }

  return {
    commit,
    hasNoted,
    markNoted,
    lastNote,
    listExpenses,
    monthKeyOf,
    monthKeys,
    note,
    noteExpense,
    read,
    readAll,
    remember,
    undo,
    undoNote,
  };
}

module.exports = { LAST_NOTE, createFinanceData, recordOf };
