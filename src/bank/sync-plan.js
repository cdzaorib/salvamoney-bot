'use strict';

const { addDaysIso } = require('../bot/card-cycle');
const { classifyMovements, daysBetween } = require('./classify');
const { createImporter, movementItem, record } = require('./importer');
const { reconcile } = require('./match');

const KEEP_DAYS = 200;
const VANISHED_DAYS = 4;
const LATE_FORECAST_DAYS = 12;
// Estorno que o banco mostrou antes da compra: fica à espera dela, sem ser anunciado de novo.
const WAITING = 'solto';

// Decide tudo sem gravar nada: `changes` são os caminhos a escrever dentro do usuário.
function buildSyncPlan({
  bank = {}, categoryOf, expenses = [], monthKeyOf, natureOf, now, pending = {}, snapshot, tag, today,
}) {
  const changes = {};
  const records = Object.fromEntries(Object.entries(bank?.movimentos || {}).filter(([, saved]) => saved));
  const rows = classifyMovements(snapshot.rows, snapshot.bills, natureOf);
  const seen = new Set(rows.map((row) => row.key));
  const linked = new Map(expenses.filter((expense) => expense.bancoId).map((expense) => [expense.bancoId, expense]));
  // Só dá para dizer que algo sumiu do banco quando todas as contas responderam.
  const missing = new Set(snapshot.partial ? [] : Object.entries(records)
    .filter(([key, saved]) => !seen.has(key) && saved?.d >= snapshot.from).map(([key]) => key));
  const itemOf = (row) => movementItem(row, categoryOf);
  const isWaiting = ({ key }) => records[key]?.s === WAITING;
  const remember = (row, state) => {
    changes[`banco/movimentos/${row.key}`] = record(itemOf(row), state);
  };

  // Compra que já tem lançamento nunca entra de novo.
  rows.filter((row) => !records[row.key] && linked.has(row.key)).forEach((row) => {
    records[row.key] = record(itemOf(row), 'gasto');
    remember(row, 'gasto');
  });

  // Renovar a autorização troca o id de tudo. A mesma linha com id novo herda a decisão antiga.
  let renewed = 0;

  rows.filter((row) => !records[row.key]).forEach((row) => {
    const { marca } = itemOf(row);
    const old = [...missing].find((key) => records[key].f === marca);

    if (!old) {
      return;
    }

    renewed += 1;
    missing.delete(old);
    records[row.key] = records[old];
    changes[`banco/movimentos/${old}`] = null;
    remember(row, records[old].s);

    if (linked.has(old)) {
      const expense = linked.get(old);

      changes[`${expense.path}/bancoId`] = row.key;
      linked.set(row.key, expense);
      linked.delete(old);
    }
  });

  if (renewed) {
    changes['revisao/ultimo'] = null;
  }

  const result = reconcile({
    categoryOf,
    expenses,
    known: rows.filter(({ key }) => records[key] && linked.has(key)).map((row) => ({ expense: linked.get(row.key), row })),
    linkState: ({ bancoId }) => {
      if (!bancoId) {
        return 'livre';
      }

      return missing.has(bancoId) ? 'orfao' : 'ocupado';
    },
    rows: rows.filter((row) => !records[row.key] || isWaiting(row)),
  });
  const importer = createImporter({ expenses, monthKeyOf, now, tag });
  const imported = result.novas.map((row) => importer.add(itemOf(row)));

  result.ligacoes.forEach(({ expense, row }) => {
    if (expense.bancoId) {
      missing.delete(expense.bancoId);
      changes[`banco/movimentos/${expense.bancoId}`] = null;
    }

    // Parcela prevista ou compra que voltou com outro id é trocada; o que a pessoa anotou só ganha o vínculo.
    if (expense.previsto || expense.origem === 'banco') {
      importer.confirm(expense, itemOf(row));
    } else {
      importer.connect(expense, itemOf(row));
    }
  });

  const { adjusted, changes: importedChanges, newPlans, planned } = importer.finish();

  Object.assign(changes, importedChanges);

  [
    ...result.faturas, ...result.transferencias, ...result.investimentos, ...result.inteiras, ...result.faturasParceladas, ...result.anuladas,
  ].forEach((row) => remember(row, 'fora'));
  result.estornos.filter(({ compra, lancamento, row }) => !lancamento && (compra || !isWaiting(row)))
    .forEach(({ compra, row }) => remember(row, compra ? 'fora' : WAITING));

  // A compra devolvida que ainda não foi conferida vai junto da pergunta, para sair com o estorno.
  const purchaseOf = ({ ligada, row }) => ({ data: row.date, key: row.key, ligada, marca: itemOf(row).marca });
  const doubts = result.duvidas.map(({ candidatos, compra, row, tipo }) => ({
    ...itemOf(row), candidatos: candidatos.map(({ path }) => path), ...(compra ? { compra: purchaseOf(compra) } : {}), tipo,
  }));

  // Compra que o banco mostrava e parou de mostrar costuma ser pré-autorização cancelada.
  Object.entries(records).filter(([key]) => !changes[`banco/movimentos/${key}`]).forEach(([key, saved]) => {
    const expense = linked.get(key);

    if (seen.has(key) && saved.sumiu) {
      changes[`banco/movimentos/${key}/sumiu`] = null;
    } else if (missing.has(key) && !saved.sumiu) {
      changes[`banco/movimentos/${key}/sumiu`] = today;
    } else if (missing.has(key) && expense?.origem === 'banco' && daysBetween(saved.sumiu, today) >= VANISHED_DAYS) {
      doubts.push({
        candidatos: [expense.path], cat: expense.cat, conta: expense.conta, data: expense.date, desc: expense.desc, key,
        tipo: 'sumiu', valor: expense.value,
      });
    }
  });

  // Parcela prevista que o banco não cobrou: antecipada, cancelada ou estornada.
  const charged = new Set(result.ligacoes.map(({ expense }) => expense.path));

  expenses.filter((expense) => !snapshot.partial && expense.previsto && expense.origem === 'banco' && !charged.has(expense.path) &&
    expense.date >= snapshot.from && expense.date <= addDaysIso(today, -LATE_FORECAST_DAYS)).forEach((expense) => doubts.push({
    candidatos: [expense.path], cat: expense.cat, conta: expense.conta, data: expense.date, desc: expense.desc, key: expense.id,
    tipo: 'parcela_sumiu', valor: expense.value,
  }));

  // As dúvidas são refeitas a cada conferência; as que se resolveram ou saíram do banco saem da fila.
  Object.entries(pending || {}).forEach(([key, item]) => {
    if (item?.origem === 'banco' && (seen.has(key) || records[key] || (!snapshot.partial && item.data >= snapshot.from))) {
      changes[`revisao/pendentes/${key}`] = null;
    }
  });
  doubts.forEach(({ key, ...doubt }) => {
    changes[`revisao/pendentes/${key}`] = {
      ...doubt, criadoEm: pending?.[key]?.criadoEm || now.toISOString(), origem: 'banco',
    };
  });

  const oldest = addDaysIso(today, -KEEP_DAYS);

  Object.entries(records).filter(([key, saved]) => !(saved?.d >= oldest) && !seen.has(key)).forEach(([key]) => {
    delete changes[`banco/movimentos/${key}/sumiu`];
    changes[`banco/movimentos/${key}`] = null;
  });

  return {
    acertadas: adjusted,
    changes,
    conhecidas: rows.filter((row) => bank?.movimentos?.[row.key]?.s === 'gasto').length + result.ligacoes.length,
    duvidas: doubts,
    estornos: result.estornos.filter(({ row }) => !isWaiting(row)),
    faturas: result.faturas,
    faturasParceladas: result.faturasParceladas,
    importadas: imported,
    inteiras: result.inteiras,
    investimentos: result.investimentos,
    ligadas: result.ligacoes.length,
    ligados: result.ligacoes.map(({ expense }) => expense.path),
    movimentos: rows,
    parcelamentos: newPlans,
    previstas: planned,
    renovadas: renewed,
    rendas: result.rendas,
    transferencias: result.transferencias,
  };
}

module.exports = { buildSyncPlan };
