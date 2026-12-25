'use strict';

const { billKind, isAnotherBill } = require('../bank/bill-kinds');
const { findBrand } = require('../bank/brands');
const { daysBetween } = require('../bank/classify');
const { merchantKey, sameMerchant } = require('../bank/merchant');
const { isImported, isPendingChargeCommitment } = require('../services/transaction-store');
const { isSameInvoice } = require('./card-bill-name');
const { addDaysIso } = require('./card-cycle');
const { HABITS } = require('./categories');
const { toCents } = require('./finance-utils');
const { normalizeText } = require('./text-utils');

// Pagar com três semanas de atraso ainda é pagar esta conta. Mais do que isso já é a do mês seguinte.
const EARLY_DAYS = 8;
const LATE_DAYS = 20;
const SAME_VALUE_DAYS = 5;
const STEADY = 1.25;
const VARIES = 2;
// Pix de R$ 100 para alguém é comum. De R$ 900,00 bem no vencimento do aluguel, quase nunca é por acaso.
const NOTABLE_CENTS = 15000;
const ROUND_CENTS = 1000;
// Nomes que servem para qualquer conta. O extrato mostra quem recebeu.
const ANY_BILL = /^(?:(?:um |uma |o |a )?(?:boletos?|contas?|carnes?|titulos?|guias?|dividas?|pagamentos?))$/;

function isWithin(cents, expected, times = STEADY) {
  return cents >= expected / times && cents <= expected * times;
}

// O nome do extrato não diz o que é: um Pix para o dono do imóvel ou o boleto de uma empresa desconhecida.
function isUnknownPayment({ cat, desc, origem }, cents) {
  return origem === 'banco' && (!cat || cat === 'Outros') && !findBrand(merchantKey(desc)) &&
    (cents >= NOTABLE_CENTS || cents % ROUND_CENTS !== 0);
}

// "Boleto" não é nome de loja, mas quem escreve "paguei boleto 300" fala do boleto.
function isNamed(desc, name) {
  return Boolean(name) && (normalizeText(desc) === normalizeText(name) || sameMerchant(desc, name));
}

// A conta do mês pode ser paga uns dias antes ou depois. A avulsa, desde que a pessoa contou dela: o
// "dentista 200" anotado antes disso foi outra consulta.
function isInTime(expense, { avulsa = false, date, desde, em }) {
  const days = daysBetween(date, expense.date);

  if (!avulsa) {
    return days >= -EARLY_DAYS && days <= LATE_DAYS;
  }

  return isImported(expense) || !expense.createdAt
    ? expense.date > desde || (expense.date === desde && days >= -EARLY_DAYS)
    : Date.parse(expense.createdAt) >= Date.parse(em) && expense.date >= addDaysIso(desde, -EARLY_DAYS);
}

// Um ingresso em 3x ou dividido com amigos ainda paga o ingresso inteiro.
function paidCents({ parcelaId, parcelaTotal, value, valorBruto }, { avulsa }) {
  return avulsa ? toCents(valorBruto ?? value) * ((parcelaId && Number(parcelaTotal)) || 1) : toCents(value);
}

// O valor igual só vale perto do vencimento. Para a conta avulsa, um valor quebrado já basta em qualquer dia.
function isSameByValue(expense, bill, cents) {
  const isNear = Math.abs(daysBetween(bill.date, expense.date)) <= SAME_VALUE_DAYS || (bill.avulsa && cents % ROUND_CENTS !== 0);

  return cents === bill.cents && isNear && !isAnotherBill(expense.desc, bill.desc) && ((expense.cat === bill.cat && bill.cat !== 'Outros') ||
    isUnknownPayment(expense, cents) || (Boolean(bill.avulsa) && ANY_BILL.test(normalizeText(bill.desc)) && !HABITS.has(expense.cat)));
}

// Quanto o gasto parece ser o pagamento dessa conta: 0 é certeza e null, não é. A conta de luz muda
// de valor todo mês, mas continua sendo a conta de luz. `recebedor` é quem costuma receber, `avulsa`
// marca a que se paga uma vez só, e `fatura` traz o cartão quando a conta fixa é a fatura dele. O
// pagamento de uma fatura (`pagaFatura`) só pode pagar essa última.
function paymentRank(expense, bill) {
  const cents = paidCents(expense, bill);
  const isSame = cents === bill.cents;

  if (isPendingChargeCommitment(expense) || !isInTime(expense, bill)) {
    return null;
  }

  // O valor da fatura muda muito de um mês para o outro.
  if (typeof bill.fatura === 'string' && isSameInvoice(expense.desc, bill.fatura)) {
    return isSame ? 0 : 2;
  }

  if (expense.pagaFatura || !isWithin(cents, bill.cents, VARIES)) {
    return null;
  }

  if ([bill.desc, bill.recebedor].some((name) => isNamed(expense.desc, name))) {
    return isSame ? 0 : 2;
  }

  const kind = billKind(expense.desc, bill.desc);

  if (kind && isWithin(cents, bill.cents, kind.steady ? STEADY : VARIES)) {
    return isSame ? 1 : 3;
  }

  return isSameByValue(expense, bill, cents) ? 4 : null;
}

function paysBill(expense, bill) {
  return paymentRank(expense, bill) !== null;
}

// Liga cada conta ao gasto que a pagou, começando pelo par mais parecido: com internet de R$ 100 e
// celular de R$ 50, os R$ 54,99 da Vivo são do celular. `idOf` diz quando duas opções falam da mesma conta
// e `ownerOf`, do mesmo gasto.
function matchPayments(bills, expenses, { idOf = (bill) => bill, ownerOf = (expense) => expense } = {}) {
  const payments = new Map();
  const used = new Set();

  bills.flatMap((bill) => expenses.map((expense) => ({
    bill, days: Math.abs(daysBetween(bill.date, expense.date)), expense, gap: Math.abs(paidCents(expense, bill) - bill.cents), rank: paymentRank(expense, bill),
  }))).filter(({ rank }) => rank !== null).sort((a, b) => a.rank - b.rank || a.gap - b.gap || a.days - b.days).forEach(({ bill, expense }) => {
    if (!payments.has(idOf(bill)) && !used.has(ownerOf(expense))) {
      payments.set(idOf(bill), ownerOf(expense));
      used.add(ownerOf(expense));
    }
  });

  return payments;
}

function unpaidBills(bills, expenses) {
  const payments = matchPayments(bills, expenses);

  return bills.filter((bill) => !payments.has(bill));
}

module.exports = { ANY_BILL, EARLY_DAYS, LATE_DAYS, isNamed, isWithin, matchPayments, paysBill, unpaidBills };
