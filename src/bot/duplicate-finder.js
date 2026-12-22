'use strict';

const { daysBetween, isBillDescription } = require('../bank/classify');
const { LATE_DAYS, installmentOf, isLateEntry, purchaseDate } = require('../bank/match');
const { merchantSimilarity, parseInstallment, sameMerchant } = require('../bank/merchant');
const { shortHash } = require('../bank/pluggy-client');
const { isPendingChargeCommitment } = require('../services/transaction-store');
const { toCents } = require('./finance-utils');

const SAME_PLAN_DAYS = 35;
const FULL_PURCHASE_DAYS = 5;
const CROSS_SOURCE_DAYS = 4;
const RESEND_MS = 15 * 60 * 1000;
const NOTABLE_CENTS = 3000;
const CARD_HISTORY_DAYS = 45;
const IMPORTED = new Set(['banco', 'fatura_csv']);

function gapInDays(a, b) {
  const days = Math.abs(daysBetween(a, b));

  return Number.isFinite(days) ? days : Infinity;
}

function isImported(expense) {
  return IMPORTED.has(expense.origem);
}

// Duas cobranças que o banco confirmou são duas cobranças, não um erro de anotação.
function bothFromBank(a, b) {
  return Boolean(a.bancoId && b.bancoId && a.bancoId !== b.bancoId);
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
      cents: toCents(expense.value), id: expense.parcelaId, itens: [], purchase: purchaseDate({ date: expense.date, parcela }),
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
    const samePrice = plan.total === other.total && Math.abs(plan.cents - other.cents) <= plan.total;
    const gap = gapInDays(plan.purchase, other.purchase);
    const chargedTwice = plan.itens.some((a) => other.itens.some((b) => a.parcelaNum === b.parcelaNum && bothFromBank(a, b)));

    if (!samePrice || chargedTwice || gap > SAME_PLAN_DAYS || !alike(plan.itens[0], other.itens[0], gap, FULL_PURCHASE_DAYS)) {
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
        Math.abs(toCents(a.expense.value) - toCents(b.expense.value)) > a.total ||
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
    const matches = !used.has(expense) && Math.abs(toCents(expense.value) - plan.total * plan.cents) <= plan.total &&
      gap <= FULL_PURCHASE_DAYS && alike(expense, plan.itens[0], gap, 1);

    if (matches) {
      used.add(expense);
    }

    return matches;
  }).map((expense) => issue('compra_e_parcelas', [expense, plan.itens[0]], toCents(expense.value), { planos: [plan.id] })));
}

function looksRepeated(a, b) {
  const cents = toCents(a.value);
  const gap = gapInDays(a.date, b.date);
  const sameName = sameMerchant(a.desc, b.desc);
  const notable = cents >= NOTABLE_CENTS && a.cat !== 'Transporte';

  if (bothFromBank(a, b)) {
    return sameName && gap === 0 && notable ? 'cobranca_repetida' : null;
  }

  if (isImported(a) || isImported(b)) {
    return a.origem !== b.origem && ((sameName && gap <= CROSS_SOURCE_DAYS) ||
      (gap <= LATE_DAYS && isLateEntry(cents, merchantSimilarity(a.desc, b.desc))) ||
      (gap <= 1 && a.cat === b.cat && a.cat !== 'Outros')) ? 'gasto_repetido' : null;
  }

  // Anotados à mão: duas corridas iguais no dia são normais; a mesma mensagem em minutos, não.
  const resent = Math.abs(Date.parse(a.createdAt) - Date.parse(b.createdAt)) <= RESEND_MS;

  return sameName && gap === 0 && (resent || notable) ? 'gasto_repetido' : null;
}

function repeatedExpenses(singles, used) {
  const byValue = new Map();
  const issues = [];

  singles.filter((expense) => !used.has(expense)).forEach((expense) => {
    const cents = toCents(expense.value);

    byValue.set(cents, [...(byValue.get(cents) || []), expense]);
  });

  byValue.forEach((group, cents) => group.forEach((a, index) => group.slice(index + 1).forEach((b) => {
    const tipo = !used.has(a) && !used.has(b) && looksRepeated(a, b);

    if (tipo) {
      used.add(a).add(b);
      issues.push(issue(tipo, [a, b], cents));
    }
  })));

  return issues;
}

function paidBills(singles, expenses, used) {
  const cardPurchases = expenses.filter((expense) => expense.conta === 'cartao' || expense.origem === 'fatura_csv' ||
    expense.cartaoId || expense.parcelaId);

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
  findDuplicates,
  isImported,
  looksRepeated,
  plansOf,
};
