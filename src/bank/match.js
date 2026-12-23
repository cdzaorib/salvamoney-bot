'use strict';

const { addMonthsIso } = require('../bot/card-cycle');
const { toCents } = require('../bot/finance-utils');
const { isImported, isPendingChargeCommitment } = require('../services/transaction-store');
const { TIPOS, daysBetween } = require('./classify');
const { SAME_NAME, merchantSimilarity, sameMerchant } = require('./merchant');

const MAX_DAYS = 4;
const LATE_DAYS = 10;
const ROUNDED_DAYS = 1;
const INSTALLMENT_MAX_DAYS = 45;
const REFUND_MAX_DAYS = 90;
const PURCHASE_MAX_DAYS = 5;
const MAX_CANDIDATES = 3;
const WHOLE_TOLERANCE = 0.02;

function distance(a, b) {
  const days = Math.abs(daysBetween(a, b));

  return Number.isFinite(days) ? days : Infinity;
}

// Numa conta dividida o banco mostra o valor cheio, não só a parte do usuário.
function expenseCents(expense) {
  return [expense.value, expense.valorBruto]
    .filter((value) => value !== undefined && value !== null)
    .map(toCents)
    .filter((cents) => cents > 0);
}

function paidCents(expense) {
  return Math.max(...expenseCents(expense), 0);
}

// Cobrança paga entra no extrato no dia do pagamento, não no dia da conta.
function expenseDistance(row, expense) {
  return Math.min(distance(row.date, expense.date), distance(row.date, String(expense.paidAt || '').slice(0, 10)));
}

function installmentOf(expense) {
  const total = Number(expense.parcelaTotal);
  const num = Number(expense.parcelaNum);

  return total >= 2 && num >= 1 ? { num, total } : null;
}

function purchaseDate(row) {
  return row.parcela?.compra || (row.parcela ? addMonthsIso(row.date, -(row.parcela.num - 1)) : row.date);
}

// Quem anota de cabeça corta os centavos (R$ 92,35 vira 92) ou vai na dezena mais próxima (90).
function roundingOf(expense, exactCents) {
  const values = isImported(expense) ? [] : expenseCents(expense);
  const isNear = (step, limit) => values.some((cents) => cents % step === 0 && cents !== exactCents &&
    Math.abs(cents - exactCents) < step && Math.abs(cents - exactCents) <= exactCents * limit);

  if (isNear(100, 0.1) || isNear(10, 0.1)) {
    return 'cents';
  }

  return isNear(1000, 0.05) ? 'tens' : null;
}

// O valor aproximado precisa de outro sinal: o mesmo nome ou, sem ele, uma data próxima e nenhuma contradição.
function isPlausibleRounding({ conflict, days, rounding, sameCategory, similarity }) {
  if (similarity >= SAME_NAME) {
    return rounding === 'cents' || days <= ROUNDED_DAYS;
  }

  return rounding === 'cents' ? days <= ROUNDED_DAYS && !conflict : days === 0 && sameCategory;
}

// Valor redondo se repete por acaso; R$ 254,33 na mesma loja dez dias depois, não.
function isLateEntry(cents, similarity) {
  return similarity >= SAME_NAME && cents % 100 !== 0;
}

// Compara uma movimentação com um lançamento. Devolve null quando não podem ser a mesma compra.
function comparePair(row, expense, categoryOf) {
  const saved = installmentOf(expense);
  const installment = Boolean(row.parcela && saved && saved.total === row.parcela.total && saved.num === row.parcela.num);

  if (row.parcela && saved && !installment) {
    return null;
  }

  // Bancos jogam os centavos que sobram na primeira parcela.
  const tolerance = installment ? row.parcela.total : 0;
  const gap = Math.min(...expenseCents(expense).map((cents) => Math.abs(cents - row.cents)), Infinity);
  const days = expenseDistance(row, expense);
  const rounding = gap > tolerance ? roundingOf(expense, row.cents) : null;

  if ((gap > tolerance && !rounding) || days > (installment ? INSTALLMENT_MAX_DAYS : LATE_DAYS)) {
    return null;
  }

  const similarity = merchantSimilarity(row.description, expense.desc);
  // Anotado dias depois: com nome e centavos iguais vale perguntar, mas não ligar sozinho.
  const late = !installment && days > MAX_DAYS;
  const bankCategory = categoryOf(row);
  const savedCategory = expense.cat || 'Outros';
  const comparable = bankCategory !== 'Outros' && savedCategory !== 'Outros';
  const pair = {
    conflict: comparable && bankCategory !== savedCategory,
    days,
    expense,
    gap,
    installment,
    late,
    rounding,
    row,
    sameCategory: comparable && bankCategory === savedCategory,
    similarity,
  };

  if ((late && (rounding || !isLateEntry(row.cents, similarity))) || (rounding && !installment && !isPlausibleRounding(pair))) {
    return null;
  }

  return pair;
}

// O valor exato vem primeiro: "uber 15" só fica com a corrida de R$ 15,40 se não houver uma de R$ 15.
function exactFirst(a, b) {
  return Number(Boolean(a.rounding)) - Number(Boolean(b.rounding));
}

function takeStrongPairs(pairs, used) {
  const links = [];

  [...pairs]
    .filter(({ days, installment, late, rounding, similarity }) => similarity >= SAME_NAME && !late &&
      (!rounding || (rounding === 'cents' && (installment || days <= ROUNDED_DAYS))))
    .sort((a, b) => exactFirst(a, b) || Number(b.installment) - Number(a.installment) || b.similarity - a.similarity ||
      a.days - b.days || a.gap - b.gap)
    .forEach((pair) => {
      if (used.has(pair.row) || used.has(pair.expense)) {
        return;
      }

      used.add(pair.row).add(pair.expense);
      links.push(pair);
    });

  return links;
}

// Sem nome em comum, só liga sozinho quando não há outra possibilidade e os
// sinais combinam. "Almoço 32,47" no mesmo dia é o restaurante; 50,00 redondo não basta.
function isConfident({ conflict, days, installment, rounding, row, sameCategory }) {
  if (rounding) {
    return rounding === 'cents' && (installment ? !conflict : days === 0 && sameCategory);
  }

  return installment || (days <= 1 && !conflict && (sameCategory || row.cents % 100 !== 0));
}

// O valor cheio de uma compra parcelada. Dito de cabeça, R$ 1.199 vira 1200.
function isWholeValue(cents, totalCents, installments, { byHand = false } = {}) {
  return Math.abs(cents - totalCents) <= Math.max(installments, byHand ? totalCents * WHOLE_TOLERANCE : 0);
}

// Alguns bancos mandam a compra parcelada inteira além das parcelas.
function isWholePurchase(row, plan) {
  return !row.parcela && row.kind === 'CREDIT' && row !== plan.row &&
    isWholeValue(row.cents, plan.total * plan.cents, plan.total) &&
    distance(row.date, plan.purchase) <= PURCHASE_MAX_DAYS &&
    sameMerchant(row.description, plan.description);
}

function plansFrom(rows, expenses) {
  return [
    ...rows.filter((row) => row.parcela).map((row) => ({
      cents: row.cents, description: row.description, purchase: purchaseDate(row), row, total: row.parcela.total,
    })),
    ...expenses.filter((expense) => installmentOf(expense) && expense.date).map((expense) => {
      const { num, total } = installmentOf(expense);

      return { cents: paidCents(expense), description: expense.desc, purchase: addMonthsIso(expense.date, -(num - 1)), total };
    }),
  ];
}

// Motor da conciliação: recebe movimentações já classificadas e os lançamentos do
// usuário e decide o que ligar, lançar, perguntar ou deixar de fora.
function reconcile({ categoryOf = () => 'Outros', expenses = [], linkState = () => 'livre', rows = [] }) {
  const open = expenses.filter((expense) => !isPendingChargeCommitment(expense) && linkState(expense) !== 'ocupado');
  const spending = rows.filter((row) => row.tipo === TIPOS.GASTO && row.flow === 'saida');
  const used = new Set();
  const result = {
    creditos: rows.filter((row) => row.tipo === TIPOS.CREDITO),
    duvidas: [],
    estornos: [],
    faturas: rows.filter((row) => row.tipo === TIPOS.FATURA && row.kind === 'BANK'),
    faturasParceladas: rows.filter((row) => row.tipo === TIPOS.FATURA_PARCELADA),
    inteiras: [],
    investimentos: rows.filter((row) => row.tipo === TIPOS.INVESTIMENTO || row.tipo === TIPOS.RESGATE),
    ligacoes: [],
    novas: [],
    rendas: rows.filter((row) => row.tipo === TIPOS.RENDA),
    transferencias: rows.filter((row) => row.tipo === TIPOS.PROPRIA && row.flow === 'saida'),
  };

  // Compra estornada no mesmo período: as duas pontas se anulam.
  rows.filter((row) => row.tipo === TIPOS.ESTORNO).forEach((refund) => {
    const purchase = spending
      .filter((row) => !used.has(row) && row.account === refund.account && row.cents === refund.cents &&
        row.date <= refund.date && distance(row.date, refund.date) <= REFUND_MAX_DAYS &&
        sameMerchant(row.description, refund.description))
      .sort((a, b) => b.date.localeCompare(a.date))[0];

    result.estornos.push({ compra: purchase || null, row: refund });

    if (purchase) {
      used.add(purchase);
    }
  });

  const plans = plansFrom(spending.filter((row) => !used.has(row)), expenses);

  spending.filter((row) => !used.has(row) && plans.some((plan) => isWholePurchase(row, plan))).forEach((row) => {
    used.add(row);
    result.inteiras.push(row);
  });

  const pairs = spending.filter((row) => !used.has(row)).flatMap((row) => open
    .map((expense) => comparePair(row, expense, categoryOf))
    .filter((pair) => pair && (linkState(pair.expense) !== 'orfao' ||
      (pair.similarity === 1 && (pair.installment || pair.days <= 1)))));

  result.ligacoes.push(...takeStrongPairs(pairs, used));

  // Uma aproximação não deixa em dúvida quem tem o valor exato.
  [(pair) => !pair.rounding, () => true].forEach((isLevel) => {
    const remaining = pairs.filter((pair) => isLevel(pair) && !used.has(pair.row) && !used.has(pair.expense));

    remaining.forEach((pair) => {
      const alone = remaining.filter((other) => other.row === pair.row || other.expense === pair.expense).length === 1;

      if (alone && isConfident(pair)) {
        used.add(pair.row).add(pair.expense);
        result.ligacoes.push(pair);
      }
    });
  });

  spending.filter((row) => !used.has(row)).forEach((row) => {
    const candidates = pairs
      .filter((pair) => pair.row === row && !used.has(pair.expense))
      .sort((a, b) => exactFirst(a, b) || b.similarity - a.similarity || a.days - b.days)
      .slice(0, MAX_CANDIDATES)
      .map((pair) => pair.expense);
    // O usuário lançou "tv 1200" e o banco mostra 10x de 119,90.
    const whole = !candidates.length && row.parcela ? open.find((expense) => !used.has(expense) && !installmentOf(expense) &&
      expenseCents(expense).some((cents) => isWholeValue(cents, row.parcela.total * row.cents, row.parcela.total, { byHand: !isImported(expense) })) &&
      distance(expense.date, purchaseDate(row)) <= PURCHASE_MAX_DAYS) : null;

    if (candidates.length) {
      result.duvidas.push({ candidatos: candidates, row, tipo: 'duplicada' });
    } else if (whole) {
      result.duvidas.push({ candidatos: [whole], row, tipo: 'compra_inteira' });
    } else if (row.talvezFatura) {
      result.duvidas.push({ candidatos: [], row, tipo: 'fatura' });
    } else {
      result.novas.push(row);
    }
  });

  // Estorno de compra que já estava lançada: o usuário decide se ela sai da conta.
  result.estornos = result.estornos.map(({ compra, row }) => {
    const refunded = compra ? null : expenses
      .filter((expense) => expenseCents(expense).includes(row.cents) && String(expense.date) <= row.date &&
        distance(expense.date, row.date) <= REFUND_MAX_DAYS && sameMerchant(expense.desc, row.description))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];

    if (refunded) {
      result.duvidas.push({ candidatos: [refunded], row, tipo: 'estorno' });
    }

    return { compra, lancamento: refunded || null, row };
  });

  return result;
}

module.exports = {
  LATE_DAYS,
  MAX_DAYS,
  expenseCents,
  installmentOf,
  isLateEntry,
  isPlausibleRounding,
  isWholeValue,
  paidCents,
  purchaseDate,
  reconcile,
  roundingOf,
};
