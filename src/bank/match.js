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
const CLOSE_VALUE = 0.01;
const NOTABLE_CENTS = 5000;
// Cerveja no bar, pipoca no cinema: a mesma compra cabe nas duas categorias.
const NEIGHBOR_CATEGORIES = new Set(['Alimentação', 'Lazer']);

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
// `leftover` são os centavos que sobram ao dividir em parcelas.
function roundingBetween(spokenCents, exactCents, leftover = 0) {
  const gap = Math.abs(spokenCents - exactCents);
  const isNear = (step, limit, maxGap = step) => gap > 0 && gap < maxGap + leftover ** 2 && gap <= exactCents * limit &&
    Math.abs(spokenCents - Math.round(spokenCents / step) * step) <= leftover;

  // Num valor pequeno, os centavos cortados pesam mais: "pão 4" no lugar de R$ 4,90.
  if (isNear(100, spokenCents < exactCents ? 0.2 : 0.1) || isNear(10, 0.1)) {
    return 'cents';
  }

  // Quanto maior o valor, mais longe vai o arredondamento: 1500 no lugar de 1.489,90.
  return isNear(1000, 0.05) || isNear(1000, 0.1, 501) || isNear(1000, WHOLE_TOLERANCE, Infinity) ? 'tens' : null;
}

// Na compra parcelada, o redondo pode ser o total: "sofá 3011 em 2x" são duas de R$ 1.505,50.
function roundingOf(expense, exactCents, installments = 1) {
  const kinds = (isImported(expense) ? [] : expenseCents(expense)).flatMap((cents) => [
    roundingBetween(cents, exactCents),
    installments > 1 ? roundingBetween(cents * installments, exactCents * installments, installments) : null,
  ]);

  return ['cents', 'tens'].find((kind) => kinds.includes(kind)) || null;
}

function categorySignals(a, b) {
  const known = [a, b].every((category) => category && category !== 'Outros');
  const neighbors = NEIGHBOR_CATEGORIES.has(a) && NEIGHBOR_CATEGORIES.has(b);

  return { conflict: known && a !== b && !neighbors, sameCategory: known && a === b };
}

// Quantos dias de diferença ainda cabem na mesma compra. Quanto menos o valor prova sozinho,
// mais os outros sinais precisam confirmar. Vale nas duas ordens: anotada antes ou depois do banco.
function maxDaysApart({ cents, conflict, gap, installment, rounding, sameCategory, similarity }) {
  const sameName = similarity >= SAME_NAME;

  if (installment) {
    return INSTALLMENT_MAX_DAYS;
  }

  if (!rounding) {
    // Valor redondo se repete por acaso; R$ 254,33 na mesma loja dez dias depois, não.
    return sameName && cents % 100 !== 0 ? LATE_DAYS : MAX_DAYS;
  }

  if (sameName || sameCategory || (!conflict && cents >= NOTABLE_CENTS && gap <= cents * CLOSE_VALUE)) {
    return MAX_DAYS;
  }

  return conflict ? -1 : ROUNDED_DAYS;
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
  const rounding = gap > tolerance ? roundingOf(expense, row.cents, installment ? row.parcela.total : 1) : null;

  if (gap > tolerance && !rounding) {
    return null;
  }

  const pair = {
    ...categorySignals(categoryOf(row), expense.cat),
    cents: row.cents,
    days: expenseDistance(row, expense),
    expense,
    gap,
    installment,
    rounding,
    row,
    similarity: merchantSimilarity(row.description, expense.desc),
  };

  return pair.days <= maxDaysApart(pair) ? pair : null;
}

// O valor exato vem primeiro: "uber 15" só fica com a corrida de R$ 15,40 se não houver uma de R$ 15.
function exactFirst(a, b) {
  return Number(Boolean(a.rounding)) - Number(Boolean(b.rounding));
}

function bestFirst(a, b) {
  return exactFirst(a, b) || b.similarity - a.similarity || Number(b.sameCategory) - Number(a.sameCategory) || a.days - b.days;
}

function takeStrongPairs(pairs, used) {
  const links = [];

  // Anotado dias depois: vale perguntar, mas não ligar sozinho.
  [...pairs]
    .filter(({ days, installment, rounding, similarity }) => similarity >= SAME_NAME && rounding !== 'tens' &&
      (installment || days <= (rounding ? ROUNDED_DAYS : MAX_DAYS)))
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
    return rounding === 'cents' && (installment ? days <= PURCHASE_MAX_DAYS && !conflict : days === 0 && sameCategory);
  }

  return installment || (days <= 1 && !conflict && (sameCategory || row.cents % 100 !== 0));
}

// O valor cheio de uma compra parcelada. O total refeito por uma parcela varia, porque os
// centavos que sobram ficam só na primeira.
function isWholeValue(cents, totalCents, installments) {
  return Math.abs(cents - totalCents) <= Math.max(installments, Math.min(installments ** 2, totalCents * WHOLE_TOLERANCE));
}

// O mesmo, com um dos lados dito de cabeça: R$ 1.199 vira 1200, mas R$ 256,12 não é 260.
function isSpokenTotal(spokenCents, exactCents, installments) {
  return isWholeValue(spokenCents, exactCents, installments) || Boolean(roundingBetween(spokenCents, exactCents, installments));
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

// Liga o que tem prova suficiente: primeiro pelo nome, depois quando só há uma possibilidade.
function linkPairs(pairs, used) {
  const links = takeStrongPairs(pairs, used);

  // Uma aproximação não deixa em dúvida quem tem o valor exato.
  [(pair) => !pair.rounding, () => true].forEach((isLevel) => {
    const remaining = pairs.filter((pair) => isLevel(pair) && !used.has(pair.row) && !used.has(pair.expense));

    remaining.forEach((pair) => {
      const alone = remaining.filter((other) => other.row === pair.row || other.expense === pair.expense).length === 1;

      if (alone && isConfident(pair)) {
        used.add(pair.row).add(pair.expense);
        links.push(pair);
      }
    });
  });

  return links;
}

// A compra que cada estorno devolveu, entre as novas e as que já estavam conferidas.
function findReturned(refunds, purchases) {
  const taken = new Set();

  return new Map(refunds.map((refund) => {
    const purchase = purchases
      .filter((row) => !taken.has(row) && row.account === refund.account && row.cents === refund.cents &&
        row.date <= refund.date && distance(row.date, refund.date) <= REFUND_MAX_DAYS &&
        sameMerchant(row.description, refund.description))
      .sort((a, b) => b.date.localeCompare(a.date))[0] || null;

    taken.add(purchase);

    return [refund, purchase];
  }));
}

// Motor da conciliação: recebe movimentações já classificadas e os lançamentos do
// usuário e decide o que ligar, lançar, perguntar ou deixar de fora.
// `known` traz as compras já conferidas que têm lançamento, para o estorno encontrar a dele.
function reconcile({ categoryOf = () => 'Outros', expenses = [], known = [], linkState = () => 'livre', rows = [] }) {
  const open = expenses.filter((expense) => !isPendingChargeCommitment(expense) && linkState(expense) !== 'ocupado');
  const spending = rows.filter((row) => row.tipo === TIPOS.GASTO && row.flow === 'saida');
  const lookup = new Map(known.map(({ expense, row }) => [row, expense]));
  const returned = findReturned(rows.filter((row) => row.tipo === TIPOS.ESTORNO), [...spending, ...lookup.keys()]);
  const isReturned = new Set(returned.values());
  const used = new Set();
  const result = {
    anuladas: [],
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
  const plans = plansFrom(spending.filter((row) => !isReturned.has(row)), expenses);

  spending.filter((row) => !isReturned.has(row) && plans.some((plan) => isWholePurchase(row, plan))).forEach((row) => {
    used.add(row);
    result.inteiras.push(row);
  });

  const pairs = spending.filter((row) => !used.has(row)).flatMap((row) => open
    .map((expense) => comparePair(row, expense, categoryOf))
    .filter((pair) => pair && (linkState(pair.expense) !== 'orfao' ||
      (pair.similarity === 1 && (pair.installment || pair.days <= 1)))));
  const candidatesOf = (row) => pairs.filter((pair) => pair.row === row && !used.has(pair.expense)).sort(bestFirst)
    .map((pair) => pair.expense);

  // A compra devolvida só fica com a anotação que nenhuma outra compra explica.
  [false, true].forEach((state) => {
    result.ligacoes.push(...linkPairs(pairs.filter(({ row }) => isReturned.has(row) === state), used));
  });

  spending.filter((row) => !used.has(row) && !isReturned.has(row)).forEach((row) => {
    const candidates = candidatesOf(row).slice(0, MAX_CANDIDATES);
    // O usuário lançou "tv 1200" e o banco mostra 10x de 119,90.
    const whole = !candidates.length && row.parcela ? open.find((expense) => !used.has(expense) && !installmentOf(expense) &&
      expenseCents(expense).some((cents) => (isImported(expense) ? isWholeValue : isSpokenTotal)(
        cents, row.parcela.total * row.cents, row.parcela.total)) &&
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

  // Compra e estorno se anulam. Se ela já estava nos gastos, o usuário decide se sai da conta.
  const asked = new Set(result.duvidas.flatMap(({ candidatos }) => candidatos));
  const savedLike = (refund) => expenses
    .filter((expense) => expenseCents(expense).includes(refund.cents) && String(expense.date) <= refund.date &&
      distance(expense.date, refund.date) <= REFUND_MAX_DAYS && sameMerchant(expense.desc, refund.description))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));

  returned.forEach((compra, row) => {
    const isNew = Boolean(compra) && !lookup.has(compra);
    const linked = lookup.get(compra) || result.ligacoes.find((link) => link.row === compra)?.expense;
    const lancamento = linked ||
      (compra ? candidatesOf(compra) : savedLike(row)).find((expense) => !asked.has(expense)) || null;

    if (lancamento) {
      asked.add(lancamento);
      result.duvidas.push({
        candidatos: [lancamento], compra: isNew ? { ligada: Boolean(linked), row: compra } : null, row, tipo: 'estorno',
      });
    } else if (isNew) {
      result.anuladas.push(compra);
    }

    result.estornos.push({ compra, lancamento, row });
  });

  return result;
}

module.exports = {
  LATE_DAYS,
  MAX_DAYS,
  bestFirst,
  categorySignals,
  expenseCents,
  installmentOf,
  isSpokenTotal,
  isWholeValue,
  maxDaysApart,
  paidCents,
  purchaseDate,
  reconcile,
  roundingOf,
};
