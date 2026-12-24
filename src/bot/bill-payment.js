'use strict';

const { billKind, isAnotherBill } = require('../bank/bill-kinds');
const { findBrand } = require('../bank/brands');
const { daysBetween } = require('../bank/classify');
const { merchantKey, sameMerchant } = require('../bank/merchant');
const { isPendingChargeCommitment } = require('../services/transaction-store');
const { toCents } = require('./finance-utils');

// Pagar com três semanas de atraso ainda é pagar esta conta. Mais do que isso já é a do mês seguinte.
const EARLY_DAYS = 8;
const LATE_DAYS = 20;
const SAME_VALUE_DAYS = 5;
const STEADY = 1.25;
const VARIES = 2;
// Pix de R$ 100 para alguém é comum. De R$ 900,00 bem no vencimento do aluguel, quase nunca é por acaso.
const NOTABLE_CENTS = 15000;
const ROUND_CENTS = 1000;

function isWithin(cents, expected, times = STEADY) {
  return cents >= expected / times && cents <= expected * times;
}

// O nome do extrato não diz o que é: um Pix para o dono do imóvel ou o boleto de uma empresa desconhecida.
function isUnknownPayment({ cat, desc, origem }, cents) {
  return origem === 'banco' && (!cat || cat === 'Outros') && !findBrand(merchantKey(desc)) &&
    (cents >= NOTABLE_CENTS || cents % ROUND_CENTS !== 0);
}

// Quanto o gasto parece ser o pagamento dessa conta: 0 é certeza e null, não é. A conta de luz muda
// de valor todo mês, mas continua sendo a conta de luz. `recebedor` é quem costuma receber.
function paymentRank(expense, bill) {
  const days = daysBetween(bill.date, expense.date);
  const cents = toCents(expense.value);
  const isSame = cents === bill.cents;

  if (isPendingChargeCommitment(expense) || days < -EARLY_DAYS || days > LATE_DAYS || !isWithin(cents, bill.cents, VARIES)) {
    return null;
  }

  if ([bill.desc, bill.recebedor].some((name) => name && sameMerchant(expense.desc, name))) {
    return isSame ? 0 : 2;
  }

  const kind = billKind(expense.desc, bill.desc);

  if (kind && isWithin(cents, bill.cents, kind.steady ? STEADY : VARIES)) {
    return isSame ? 1 : 3;
  }

  return isSame && Math.abs(days) <= SAME_VALUE_DAYS && !isAnotherBill(expense.desc, bill.desc) &&
    ((expense.cat === bill.cat && bill.cat !== 'Outros') || isUnknownPayment(expense, cents)) ? 4 : null;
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
    bill, days: Math.abs(daysBetween(bill.date, expense.date)), expense, gap: Math.abs(toCents(expense.value) - bill.cents), rank: paymentRank(expense, bill),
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

module.exports = { EARLY_DAYS, LATE_DAYS, isWithin, matchPayments, paysBill, unpaidBills };
