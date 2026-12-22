'use strict';

const { isPendingChargeCommitment } = require('../services/transaction-store');
const { addMonthsIso } = require('./card-cycle');
const { toCents } = require('./finance-utils');
const { unpaidFixed } = require('./free-balance');
const { fixedOccurrences } = require('./payday');

const MONTHS = 3;
const MIN_EXPENSES = 5;
const LAST_START_DAY = 10;
// Aluguel, remédio e escola não são o lugar para começar a cortar.
const HARD_TO_CUT = new Set(['Educação', 'Moradia', 'Saúde']);

// Mês em que a pessoa começou a anotar no meio não mostra quanto ela gasta de verdade.
function isComplete(expenses) {
  const first = expenses.map(({ date }) => String(date)).sort()[0];

  return expenses.length >= MIN_EXPENSES && Number(first.slice(8, 10)) <= LAST_START_DAY;
}

function monthSpending(expenses, fixed, month) {
  const next = addMonthsIso(month, 1);
  const paid = expenses.filter((expense) => expense.date >= month && expense.date < next && !isPendingChargeCommitment(expense));

  if (!isComplete(paid)) {
    return null;
  }

  // Conta fixa que ficou sem anotar também saiu do bolso.
  return [
    ...paid.map(({ cat, value }) => ({ cat: cat || 'Outros', cents: toCents(value) })),
    ...unpaidFixed(fixedOccurrences(fixed, month, next), paid).map(({ cat, cents }) => ({ cat, cents })),
  ];
}

// Gasto médio por mês, pelos últimos meses fechados. Null quando ainda não dá para saber.
function monthlyHabit({ expenses, fixed = {}, today }) {
  const current = `${today.slice(0, 7)}-01`;
  const months = Array.from({ length: MONTHS }, (_, index) => monthSpending(expenses, fixed, addMonthsIso(current, -1 - index)))
    .filter(Boolean);

  if (!months.length) {
    return null;
  }

  const totals = new Map();

  months.flat().forEach(({ cat, cents }) => totals.set(cat, (totals.get(cat) || 0) + cents));

  const categories = [...totals].map(([nome, cents]) => ({ cents: Math.round(cents / months.length), nome }))
    .sort((a, b) => b.cents - a.cents || a.nome.localeCompare(b.nome));

  return {
    categories,
    cents: Math.round([...totals.values()].reduce((total, cents) => total + cents, 0) / months.length),
    flexible: categories.find(({ nome }) => !HARD_TO_CUT.has(nome)) || null,
    months: months.length,
  };
}

module.exports = { monthlyHabit };
