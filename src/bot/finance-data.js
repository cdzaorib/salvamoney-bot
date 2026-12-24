'use strict';

const { isCountableExpense } = require('../services/transaction-store');
const { addMonthsIso } = require('./card-cycle');
const { userPath } = require('./user-data');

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
      .map(([id, item]) => ({ ...item, id, monthKey: keys[index], path: `gastos/${keys[index]}/${id}` })));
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

  // `changes` usa caminhos dentro do usuário; null apaga. `ownerOf` diz de qual registro cada
  // mudança depende, para o desfazer não mexer no que já foi resolvido depois.
  async function commit(tag, changes, { ownerOf = () => null, undoPath = null, undoInfo = {} } = {}) {
    const paths = Object.keys(changes);

    if (!paths.length) {
      return;
    }

    const root = userPath(tag);
    const multipath = Object.fromEntries(paths.map((path) => [`${root}/${path}`, clean(changes[path])]));

    if (undoPath) {
      const items = await snapshotOf(tag, paths);

      multipath[`${root}/${undoPath}`] = clean({
        ...undoInfo,
        criadoEm: now().toISOString(),
        itens: items.map(({ c, v }) => ({
          c, ...(v === null ? {} : { v: JSON.stringify(v) }), ...(ownerOf(c) ? { d: ownerOf(c) } : {}),
        })),
      });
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

  return {
    commit,
    listExpenses,
    monthKeyOf,
    monthKeys,
    read,
    readAll,
    undo,
  };
}

module.exports = { createFinanceData };
