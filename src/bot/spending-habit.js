'use strict';

const { isCardPurchase, isPendingChargeCommitment } = require('../services/transaction-store');
const { unpaidBills } = require('./bill-payment');
const { addMonthsIso } = require('./card-cycle');
const { toCents } = require('./finance-utils');
const { fixedOccurrences } = require('./payday');
const { normalizeText } = require('./text-utils');

const MONTHS = 3;
const MIN_EXPENSES = 5;
const LAST_START_DAY = 10;
// Aluguel, remédio e escola não são o lugar para começar a cortar.
const HARD_TO_CUT = new Set(['Educação', 'Moradia', 'Saúde']);

// O que saiu do bolso de verdade, em centavos.
function paidExpenses(expenses) {
  return expenses.filter((expense) => !isPendingChargeCommitment(expense))
    .map(({ cat, date, desc, value }) => ({ cat: cat || 'Outros', cents: toCents(value), date: String(date), desc: String(desc || 'Gasto') }));
}

// Os gastos de um nome dito pela pessoa: a categoria inteira ou só os que têm essas palavras.
function matchingExpenses(expenses, name) {
  const wanted = normalizeText(name).trim();
  const words = wanted.split(/\s+/);
  const inCategory = expenses.filter(({ cat }) => normalizeText(cat) === wanted);

  return inCategory.length ? inCategory : expenses.filter(({ desc }) => words.every((word) => normalizeText(desc).includes(word)));
}

// Mês em que a pessoa começou a anotar no meio não mostra quanto ela gasta de verdade.
// Lançamento antigo, sem data, não diz quando ela começou.
function isComplete(expenses) {
  const [first] = expenses.map(({ date }) => String(date || '')).filter(Boolean).sort();

  return expenses.length >= MIN_EXPENSES && (!first || Number(first.slice(8, 10)) <= LAST_START_DAY);
}

// Os gastos do mês passado até o mesmo dia de hoje. Comparar dez dias com um mês inteiro sempre
// parece economia. Volta vazio quando o mês passado foi anotado pela metade.
function sameStretch(previous, today) {
  return isComplete(previous) ? previous.filter(({ date }) => !date || String(date).slice(8, 10) <= today.slice(8, 10)) : [];
}

function monthSpending(expenses, { cards, fixed, month }) {
  const next = addMonthsIso(month, 1);
  const paid = expenses.filter((expense) => expense.date >= month && expense.date < next && !isPendingChargeCommitment(expense));

  if (!isComplete(paid)) {
    return null;
  }

  const notesCard = paid.some(isCardPurchase);

  // Conta fixa que ficou sem anotar também saiu do bolso. A da fatura, não: as compras do cartão já contam.
  return [
    ...paid.map(({ cat, value }) => ({ cat: cat || 'Outros', cents: toCents(value) })),
    ...unpaidBills(fixedOccurrences(fixed, month, next, cards), paid).filter(({ isEstimate }) => !(isEstimate && notesCard)).map(({ cat, cents }) => ({ cat, cents })),
  ];
}

// Gasto médio por mês, pelos últimos meses fechados. Null quando ainda não dá para saber.
function monthlyHabit({ cards = [], expenses, fixed = {}, today }) {
  const current = `${today.slice(0, 7)}-01`;
  const months = Array.from({ length: MONTHS }, (_, index) => monthSpending(expenses, { cards, fixed, month: addMonthsIso(current, -1 - index) }))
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

module.exports = { HARD_TO_CUT, MONTHS, matchingExpenses, monthlyHabit, paidExpenses, sameStretch };
