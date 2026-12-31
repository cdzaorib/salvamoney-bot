'use strict';

const { daysBetween, isBillDescription } = require('../bank/classify');
const {
  LATE_DAYS, MAX_DAYS, bestFirst, categorySignals, expenseCents, installmentOf, isSpokenTotal, isWholeValue, maxDaysApart,
  paidCents, purchaseDate, roundingOf,
} = require('../bank/match');
const { SAME_NAME, merchantSimilarity, parseInstallment, sameMerchant } = require('../bank/merchant');
const { shortHash } = require('../bank/pluggy-client');
const { isCardPurchase, isImported, isPendingChargeCommitment, isShared } = require('../services/transaction-store');
const { toCents } = require('./finance-utils');

const SAME_PLAN_DAYS = 35;
const FULL_PURCHASE_DAYS = 5;
const RESEND_MS = 15 * 60 * 1000;
const NOTABLE_CENTS = 3000;
const CARD_HISTORY_DAYS = 45;

function gapInDays(a, b) {
  const days = Math.abs(daysBetween(a, b));

  return Number.isFinite(days) ? days : Infinity;
}

// Duas partes de contas divididas têm cada uma a sua cobrança: tirar um gasto não desfaz a outra. Quem dividiu a mesma conta duas vezes
// é avisado antes de enviar, e cancela a divisão que sobra.
const bothShared = (a, b) => isShared(a) && isShared(b);

// Duas linhas do mesmo extrato ou da mesma fatura são duas cobranças, não um erro de anotação.
function confirmedApart(a, b) {
  return ['bancoId', 'faturaId'].some((link) => a[link] && b[link] && a[link] !== b[link]);
}

function isConfirmed(expense) {
  return isImported(expense) || Boolean(expense.bancoId || expense.faturaId);
}

// `exact`, `cents` ou `tens`. Na conta dividida vale a parte da pessoa ou o total que ela pagou.
function closeness(a, b, installments) {
  if (expenseCents(a).some((cents) => expenseCents(b).includes(cents))) {
    return 'exact';
  }

  // Só o que foi anotado à mão pode ser o arredondado de um valor que o banco confirmou.
  if (isConfirmed(a) === isConfirmed(b)) {
    return null;
  }

  const [exact, note] = isConfirmed(a) ? [a, b] : [b, a];

  return roundingOf(note, paidCents(exact), installments);
}

// As parcelas de uma compra variam alguns centavos entre si.
function isSamePrice(a, b, installments) {
  return Math.abs(toCents(a.value) - toCents(b.value)) <= installments || Boolean(closeness(a, b, installments));
}

// Com nome diferente, só vale desconfiar quando um lado veio do banco ou da fatura.
function alike(a, b, gap, maxGap) {
  return sameMerchant(a.desc, b.desc) || (isImported(a) !== isImported(b) && gap <= maxGap);
}

// Junta os casos. Cada gasto entra em um só, e o que a pessoa já respondeu não esconde outro.
function createCollector(ignored) {
  const issues = [];
  const used = new Set();

  return {
    add(tipo, itens, cents, { ids = itens.map(({ id }) => id), ...extra } = {}) {
      const id = shortHash([tipo, ...[...ids].sort()], 20);

      if (ignored?.[id]) {
        return false;
      }

      itens.forEach((expense) => used.add(expense));
      issues.push({ cents, id, itens, tipo, ...extra });

      return true;
    },
    issues,
    used,
  };
}

// Parcelas do CSV chegam avulsas ("LOJA 3/10"), sem identificador do parcelamento.
function installmentInfo(expense) {
  return installmentOf(expense) || (expense.parcelaId ? null : parseInstallment(expense.desc, { allowBare: isImported(expense) }));
}

function plansOf(expenses) {
  const plans = new Map();

  expenses.filter((expense) => expense.parcelaId && installmentOf(expense) && expense.date).forEach((expense) => {
    const parcela = installmentOf(expense);
    const plan = plans.get(expense.parcelaId) || {
      cents: paidCents(expense), id: expense.parcelaId, itens: [], purchase: purchaseDate({ date: expense.date, parcela }),
      total: parcela.total,
    };

    plan.itens.push(expense);
    plans.set(expense.parcelaId, plan);
  });

  return [...plans.values()].map((plan) => ({
    ...plan, itens: plan.itens.sort((a, b) => a.parcelaNum - b.parcelaNum || String(a.createdAt).localeCompare(String(b.createdAt))),
  }));
}

function repeatedPlans(plans, { add, used }) {
  plans.forEach((plan, index) => plans.slice(index + 1).forEach((other) => {
    const [first] = plan.itens;
    const [second] = other.itens;
    const gap = gapInDays(plan.purchase, other.purchase);
    const chargedTwice = plan.itens.some((a) => other.itens.some((b) => a.parcelaNum === b.parcelaNum && confirmedApart(a, b)));

    // O caso é do parcelamento, não da parcela: no mês seguinte continua sendo o mesmo.
    if (plan.total === other.total && !bothShared(first, second) && isSamePrice(first, second, plan.total) && !chargedTwice && gap <= SAME_PLAN_DAYS &&
        alike(first, second, gap, FULL_PURCHASE_DAYS) &&
        add('parcelamento_repetido', [first, second], plan.cents * plan.total, {
          ids: [plan.id, other.id], planos: [plan.id, other.id],
        })) {
      [...plan.itens, ...other.itens].forEach((expense) => used.add(expense));
    }
  }));
}

function repeatedInstallments(expenses, { add, used }) {
  const items = expenses.filter((expense) => installmentInfo(expense) && expense.date)
    .map((expense) => ({ expense, ...installmentInfo(expense) }));

  items.forEach((a, index) => items.slice(index + 1).forEach((b) => {
    const samePlan = a.expense.parcelaId && a.expense.parcelaId === b.expense.parcelaId;

    if (a.num !== b.num || a.total !== b.total || used.has(a.expense) || used.has(b.expense) ||
        (a.expense.parcelaId && b.expense.parcelaId && !samePlan) || confirmedApart(a.expense, b.expense) || bothShared(a.expense, b.expense) ||
        !isSamePrice(a.expense, b.expense, a.total) ||
        gapInDays(a.expense.date, b.expense.date) > SAME_PLAN_DAYS ||
        !(samePlan || alike(a.expense, b.expense, gapInDays(a.expense.date, b.expense.date), 1))) {
      return;
    }

    add('parcela_repetida', [a.expense, b.expense], toCents(b.expense.value));
  }));
}

function fullPurchases(singles, plans, { add, used }) {
  plans.forEach((plan) => singles.forEach((expense) => {
    const [first] = plan.itens;
    const whole = paidCents(expense);
    const total = plan.total * plan.cents;
    const samePrice = isWholeValue(whole, total, plan.total) ||
      (!isConfirmed(expense) && isSpokenTotal(whole, total, plan.total)) ||
      (!isConfirmed(first) && isSpokenTotal(total, whole, plan.total));

    // O banco pode mostrar a compra inteira e as parcelas, mas aí o nome é o mesmo.
    if (!used.has(expense) && samePrice && gapInDays(expense.date, plan.purchase) <= FULL_PURCHASE_DAYS &&
        (sameMerchant(expense.desc, first.desc) || isConfirmed(expense) !== isConfirmed(first))) {
      add('compra_e_parcelas', [expense, first], toCents(expense.value), { ids: [expense.id, plan.id], planos: [plan.id] });
    }
  }));
}

// O que duas anotações têm em comum, ou null quando não parecem ser o mesmo gasto.
function compareExpenses(a, b) {
  const rounding = bothShared(a, b) ? null : closeness(a, b);
  const days = rounding ? gapInDays(a.date, b.date) : Infinity;

  if (days > LATE_DAYS) {
    return null;
  }

  const [bank, note] = isImported(a) || (isConfirmed(a) && !isImported(b)) ? [a, b] : [b, a];
  const cents = paidCents(bank);
  const signals = {
    ...categorySignals(a.cat, b.cat),
    cents,
    days,
    gap: rounding === 'exact' ? 0 : Math.min(...expenseCents(note).map((value) => Math.abs(value - cents))),
    rounding: rounding === 'exact' ? null : rounding,
    similarity: merchantSimilarity(a.desc, b.desc),
  };
  const sameName = signals.similarity >= SAME_NAME;
  const notable = cents >= NOTABLE_CENTS && a.cat !== 'Transporte';

  if (confirmedApart(a, b)) {
    return a.bancoId && b.bancoId && days === 0 && notable && sameName ? { ...signals, tipo: 'cobranca_repetida' } : null;
  }

  let isRepeated;

  if (isImported(bank) && !isConfirmed(note)) {
    isRepeated = days <= maxDaysApart(signals);
  } else if (isImported(bank)) {
    // Banco e fatura trazem o nome da loja: sem ele em comum, só no mesmo tipo de gasto.
    isRepeated = a.origem !== b.origem &&
      ((sameName && (days <= MAX_DAYS || cents % 100 !== 0)) || (days <= 1 && signals.sameCategory));
  } else {
    // Anotados à mão: duas corridas iguais no dia são normais; a mesma mensagem em minutos, não.
    const resent = Math.abs(Date.parse(a.createdAt) - Date.parse(b.createdAt)) <= RESEND_MS;
    // Anotar a conta e depois dividir com alguém também grava duas vezes.
    const isSplit = Boolean(a.divisaoId) !== Boolean(b.divisaoId);

    isRepeated = sameName && (isSplit ? days <= 1 : days === 0 && (resent || notable));
  }

  return isRepeated ? { ...signals, tipo: 'gasto_repetido' } : null;
}

function repeatedExpenses(singles, { add, used }) {
  const open = singles.filter((expense) => !used.has(expense));
  const pairs = open.flatMap((a, index) => open.slice(index + 1).map((b) => ({ a, b, ...compareExpenses(a, b) })))
    .filter(({ tipo }) => tipo);

  // O par mais parecido vem primeiro: "uber 15" é a corrida de R$ 15, não o lanche de R$ 15.
  pairs.sort(bestFirst).forEach(({ a, b, cents, tipo }) => {
    if (!used.has(a) && !used.has(b)) {
      add(tipo, [a, b], cents);
    }
  });
}

function paidBills(singles, expenses, { add, used }) {
  const cardPurchases = expenses.filter(isCardPurchase);

  singles.filter((expense) => !used.has(expense) && expense.origem !== 'banco' && expense.contarComoGasto !== true &&
    isBillDescription(expense.desc) &&
    cardPurchases.some((purchase) => purchase.date <= expense.date && gapInDays(purchase.date, expense.date) <= CARD_HISTORY_DAYS))
    .forEach((expense) => add('fatura_como_gasto', [expense], toCents(expense.value)));
}

// Procura gastos contados duas vezes. Só aponta: quem decide é sempre o usuário.
function findDuplicates(expenses, { ignored = {} } = {}) {
  const valid = expenses.filter((expense) => expense.date && toCents(expense.value) > 0 && !isPendingChargeCommitment(expense));
  const plans = plansOf(valid);
  const singles = valid.filter((expense) => !expense.parcelaId && !installmentInfo(expense));
  const collector = createCollector(ignored);

  repeatedPlans(plans, collector);

  const openPlans = plans.filter(({ itens }) => !collector.used.has(itens[0]));

  repeatedInstallments(valid, collector);
  fullPurchases(singles, openPlans, collector);
  repeatedExpenses(singles, collector);
  paidBills(singles, valid, collector);

  return collector.issues.sort((a, b) => b.cents - a.cents);
}

module.exports = {
  compareExpenses,
  findDuplicates,
  plansOf,
};
