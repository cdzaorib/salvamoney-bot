'use strict';

const { EARLY_DAYS, LATE_DAYS, matchPayments } = require('./bill-payment');
const { addDaysIso, parseIso } = require('./card-cycle');
const { toCents } = require('./finance-utils');

const NODE = 'contasAvulsas';
// Um mês depois de vencer, ou a pessoa pagou e não contou, ou não vai mais pagar.
const FORGET_DAYS = 30;

// As contas guardadas que ainda interessam, no mesmo formato das contas do mês.
function readOneOffs(node, { localDate, today }) {
  return Object.entries(node || {}).filter(([, item]) => item?.desc && toCents(item.valor) > 0 && parseIso(item.vencimento))
    .map(([id, { cat, criadoEm, desc, valor, vencimento }]) => ({
      avulsa: true, cat: cat || 'Outros', cents: toCents(valor), date: vencimento, desc, desde: localDate(criadoEm), em: criadoEm, hoje: today, id,
    }))
    .filter(({ date, desde }) => addDaysIso(date > desde ? date : desde, FORGET_DAYS) >= today)
    .sort((a, b) => a.date.localeCompare(b.date) || b.cents - a.cents);
}

// Desde que dia é preciso ler os gastos para achar o pagamento de todas elas.
function firstDay(bills) {
  return bills.map(({ desde }) => addDaysIso(desde, -EARLY_DAYS)).sort()[0] || null;
}

// Que gasto pagou cada conta avulsa. Um gasto paga uma conta só, então as do mês entram na mesma
// conferência: `monthly` lista as que vencem entre dois dias.
function payOneOffs(bills, expenses, { monthly, today }) {
  return bills.length
    ? matchPayments([...monthly(addDaysIso(firstDay(bills), -LATE_DAYS), addDaysIso(today, EARLY_DAYS + 1)), ...bills], expenses)
    : new Map();
}

module.exports = { FORGET_DAYS, NODE, firstDay, payOneOffs, readOneOffs };
