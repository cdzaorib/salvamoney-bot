'use strict';

const { daysBetween, isBillDescription } = require('../bank/classify');
const {
  LATE_DAYS, MAX_DAYS, expenseCents, installmentOf, isLateEntry, isPlausibleRounding, isWholeValue, paidCents, purchaseDate,
  roundingOf,
} = require('../bank/match');
const { SAME_NAME, merchantSimilarity, parseInstallment, sameMerchant } = require('../bank/merchant');
const { shortHash } = require('../bank/pluggy-client');
const { isCardPurchase, isImported, isPendingChargeCommitment } = require('../services/transaction-store');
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

// Duas cobranças que o banco confirmou são duas cobranças, não um erro de anotação.
function bothFromBank(a, b) {
  return Boolean(a.bancoId && b.bancoId && a.bancoId !== b.bancoId);
}

// `exact`, `cents` ou `tens`. Na conta dividida vale a parte da pessoa ou o total que ela pagou.
function closeness(a, b) {
  if (expenseCents(a).some((cents) => expenseCents(b).includes(cents))) {
    return 'exact';
  }

  // Só o que foi anotado à mão pode ser o arredondado do que veio do banco.
  if (isImported(a) === isImported(b)) {
    return null;
  }

  return isImported(a) ? roundingOf(b, toCents(a.value)) : roundingOf(a, toCents(b.value));
}

// As parcelas de uma compra variam alguns centavos entre si.
function isSamePrice(a, b, installments) {
  return Math.abs(toCents(a.value) - toCents(b.value)) <= installments || Boolean(closeness(a, b));
}

// Com nome diferente, só vale desconfiar quando um lado veio do banco ou da fatura.
function alike(a, b, gap, maxGap) {
  return sameMerchant(a.desc, b.desc) || (isImported(a) !== isImported(b) && gap <= maxGap);
}

function issueId(tipo, expenses) {
  return shortHash([tipo, ...expenses.map(({ id }) => id).sort()], 20);
}

function issue(tipo, expenses, cents, extra = {}) {
  return { cents, id: issueId(tipo, expenses), itens: expenses, tipo, ...extra };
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

function repeatedPlans(plans) {
  const issues = [];

  plans.forEach((plan, index) => plans.slice(index + 1).forEach((other) => {
    const gap = gapInDays(plan.purchase, other.purchase);
    const chargedTwice = plan.itens.some((a) => other.itens.some((b) => a.parcelaNum === b.parcelaNum && bothFromBank(a, b)));

    if (plan.total !== other.total || !isSamePrice(plan.itens[0], other.itens[0], plan.total) || chargedTwice ||
        gap > SAME_PLAN_DAYS || !alike(plan.itens[0], other.itens[0], gap, FULL_PURCHASE_DAYS)) {
      return;
    }

    issues.push(issue('parcelamento_repetido', [plan.itens[0], other.itens[0]], plan.cents * plan.total, {
      planos: [plan.id, other.id],
    }));
  }));

  return issues;
}

function repeatedInstallments(expenses, used) {
  const issues = [];
  const items = expenses.filter((expense) => installmentInfo(expense) && expense.date)
    .map((expense) => ({ expense, ...installmentInfo(expense) }));

  items.forEach((a, index) => items.slice(index + 1).forEach((b) => {
    const samePlan = a.expense.parcelaId && a.expense.parcelaId === b.expense.parcelaId;

    if (a.num !== b.num || a.total !== b.total || used.has(a.expense) || used.has(b.expense) ||
        (a.expense.parcelaId && b.expense.parcelaId && !samePlan) || bothFromBank(a.expense, b.expense) ||
        !isSamePrice(a.expense, b.expense, a.total) ||
        gapInDays(a.expense.date, b.expense.date) > SAME_PLAN_DAYS ||
        !(samePlan || alike(a.expense, b.expense, gapInDays(a.expense.date, b.expense.date), 1))) {
      return;
    }

    used.add(a.expense).add(b.expense);
    issues.push(issue('parcela_repetida', [a.expense, b.expense], toCents(b.expense.value)));
  }));

  return issues;
}

function fullPurchases(singles, plans, used) {
  return plans.flatMap((plan) => singles.filter((expense) => {
    const gap = gapInDays(expense.date, plan.purchase);
    const byHand = !isImported(expense) || !isImported(plan.itens[0]);
    const matches = !used.has(expense) && isWholeValue(paidCents(expense), plan.total * plan.cents, plan.total, { byHand }) &&
      gap <= FULL_PURCHASE_DAYS && alike(expense, plan.itens[0], gap, 1);

    if (matches) {
      used.add(expense);
    }

    return matches;
  }).map((expense) => issue('compra_e_parcelas', [expense, plan.itens[0]], toCents(expense.value), { planos: [plan.id] })));
}

// Um lado veio do banco ou da fatura e o outro foi anotado.
function isSamePurchase(a, b, days, rounding) {
  const similarity = merchantSimilarity(a.desc, b.desc);
  const sameCategory = a.cat === b.cat && a.cat !== 'Outros';

  if (rounding !== 'exact') {
    return days <= MAX_DAYS && isPlausibleRounding({ conflict: !sameCategory, days, rounding, sameCategory, similarity });
  }

  return (similarity >= SAME_NAME && days <= MAX_DAYS) || (days <= 1 && sameCategory) ||
    isLateEntry(toCents((isImported(a) ? a : b).value), similarity);
}

function looksRepeated(a, b) {
  const rounding = closeness(a, b);
  const gap = rounding ? gapInDays(a.date, b.date) : Infinity;

  if (gap > LATE_DAYS) {
    return null;
  }

  const notable = toCents(a.value) >= NOTABLE_CENTS && a.cat !== 'Transporte';

  if (bothFromBank(a, b)) {
    return gap === 0 && notable && sameMerchant(a.desc, b.desc) ? 'cobranca_repetida' : null;
  }

  if (isImported(a) || isImported(b)) {
    return a.origem !== b.origem && isSamePurchase(a, b, gap, rounding) ? 'gasto_repetido' : null;
  }

  // Anotados à mão: duas corridas iguais no dia são normais; a mesma mensagem em minutos, não.
  const resent = Math.abs(Date.parse(a.createdAt) - Date.parse(b.createdAt)) <= RESEND_MS;
  // Anotar a conta e depois dividir com alguém também grava duas vezes.
  const isSplit = Boolean(a.divisaoId) !== Boolean(b.divisaoId);

  return (isSplit ? gap <= 1 : gap === 0 && (resent || notable)) && sameMerchant(a.desc, b.desc) ? 'gasto_repetido' : null;
}

function repeatedExpenses(singles, used) {
  const byValue = new Map();
  const issues = [];
  const open = singles.filter((expense) => !used.has(expense));
  const compare = (a, b) => {
    const tipo = a !== b && !used.has(a) && !used.has(b) && looksRepeated(a, b);

    if (tipo) {
      used.add(a).add(b);
      issues.push(issue(tipo, [a, b], toCents((isImported(a) ? a : b).value)));
    }
  };

  open.forEach((expense) => new Set(expenseCents(expense)).forEach((cents) => {
    byValue.set(cents, [...(byValue.get(cents) || []), expense]);
  }));

  // Primeiro os valores iguais; depois o que foi anotado sem os centavos.
  byValue.forEach((group) => group.forEach((a, index) => group.slice(index + 1).forEach((b) => compare(a, b))));
  open.filter((a) => !isImported(a)).forEach((a) => open.filter(isImported).forEach((b) => compare(a, b)));

  return issues;
}

function paidBills(singles, expenses, used) {
  const cardPurchases = expenses.filter(isCardPurchase);

  return singles.filter((expense) => !used.has(expense) && expense.origem !== 'banco' && expense.contarComoGasto !== true &&
    isBillDescription(expense.desc) &&
    cardPurchases.some((purchase) => purchase.date <= expense.date && gapInDays(purchase.date, expense.date) <= CARD_HISTORY_DAYS))
    .map((expense) => issue('fatura_como_gasto', [expense], toCents(expense.value)));
}

// Procura gastos contados duas vezes. Só aponta: quem decide é sempre o usuário.
function findDuplicates(expenses, { ignored = {} } = {}) {
  const valid = expenses.filter((expense) => expense.date && toCents(expense.value) > 0 && !isPendingChargeCommitment(expense));
  const plans = plansOf(valid);
  const planIssues = repeatedPlans(plans);
  const inPlanIssue = new Set(planIssues.flatMap(({ planos }) => planos));
  const used = new Set(valid.filter((expense) => inPlanIssue.has(expense.parcelaId)));
  const installments = repeatedInstallments(valid, used);
  const singles = valid.filter((expense) => !expense.parcelaId && !installmentInfo(expense));

  return [
    ...planIssues,
    ...installments,
    ...fullPurchases(singles, plans.filter(({ id }) => !inPlanIssue.has(id)), used),
    ...repeatedExpenses(singles, used),
    ...paidBills(singles, valid, used),
  ].filter(({ id }) => !ignored?.[id]).sort((a, b) => b.cents - a.cents);
}

module.exports = {
  closeness,
  findDuplicates,
  looksRepeated,
  plansOf,
};
