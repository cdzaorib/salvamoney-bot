'use strict';

const { TIPOS, daysBetween, isRoughlySame, isSameBillPayment, namesIssuer } = require('../bank/classify');
const { addDaysIso, addMonthsIso, computeCycle } = require('./card-cycle');
const { normalizeText } = require('./text-utils');

const CLOSING_TO_DUE_DAYS = 7;
// O banco leva alguns dias para mostrar uma compra. Passou disso, ela não foi nesse cartão.
const UNSEEN_DAYS = 5;
const SAME_PAYMENT_DAYS = 20;
const LATE_PAYMENT_DAYS = 10;
const OVERDUE_DAYS = 3;
const COMMON_WORDS = new Set([
  'banco', 'black', 'card', 'cartao', 'conta', 'credito', 'da', 'das', 'de', 'do', 'dos', 'elo', 'em', 'fatura', 'gold',
  'infinite', 'internacional', 'master', 'mastercard', 'meu', 'minha', 'na', 'nacional', 'no', 'platinum', 'visa',
]);

function sumCents(items) {
  return items.reduce((total, { cents }) => total + cents, 0);
}

// ─── DATAS E NOMES ────────────────────────────────────────
// Sem o dia de fechamento, ele costuma ser uns sete dias antes do vencimento.
function settingsFromDue(dueDay) {
  return dueDay
    ? { diaFechamento: ((dueDay - CLOSING_TO_DUE_DAYS - 1 + 31) % 31) + 1, diaVencimento: dueDay }
    : null;
}

// Sem fatura publicada, o banco ainda costuma dizer quando a atual fecha e vence.
function settingsFromBank({ closingDate, dueDate }) {
  const settings = settingsFromDue(dueDate ? Number(dueDate.slice(8)) : null);

  return settings && closingDate ? { ...settings, diaFechamento: Number(closingDate.slice(8)) } : settings;
}

function mentions(text, name) {
  const plain = normalizeText(name);

  return Boolean(plain) && normalizeText(text).includes(plain);
}

function wordsOf(text) {
  return normalizeText(text).replace(/\bnu (?:pagamentos?|financeira)\b/g, 'nubank').split(/[^a-z0-9]+/);
}

// "Fatura nubank" fala do cartão "Nubank Ultravioleta".
function isAbout(text, name) {
  const words = wordsOf(text);

  return wordsOf(name).some((word) => word.length > 1 && !COMMON_WORDS.has(word) && words.includes(word));
}

// ─── COMPRAS DE CADA CARTÃO ───────────────────────────────
// Os cartões do banco, os cadastrados e, para o que não se sabe onde foi, "o cartão" da pessoa.
function listCards({ bank, cards, dueDay }) {
  const accounts = (bank?.accounts || []).filter(({ kind }) => kind === 'CREDIT');
  const connected = accounts.map((account) => {
    const saved = cards.find(({ apelido }) => mentions(account.name, apelido) || mentions(apelido, account.name));

    return {
      account: account.key,
      bills: (bank.bills || []).filter((bill) => bill.account === account.key).sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
      nome: account.name,
      rows: bank.rows.filter((row) => row.account === account.key),
      saved,
      settings: saved || settingsFromBank(account) || (cards.length === 1 ? cards[0] : settingsFromDue(dueDay)),
    };
  });
  const others = cards.filter((card) => !connected.some(({ saved }) => saved === card))
    .map((card) => ({ bills: [], nome: card.apelido, rows: [], saved: card, settings: card }));

  return { connected, loose: { bills: [], nome: '', rows: [], settings: settingsFromDue(dueDay) }, others };
}

// Põe em cada cartão o que o banco não mostrou: a compra que acabou de ser anotada, a parcela que
// ainda vai entrar e tudo o que é de um cartão sem conexão.
function placePurchases({ connected, loose, others }, purchases, { cards, today }) {
  const byAccount = (key) => connected.find(({ account }) => account === key);
  const planAccounts = new Map(purchases.filter(({ contaId, parcelaId }) => contaId && parcelaId)
    .map(({ contaId, parcelaId }) => [parcelaId, contaId]));
  const usual = cards.find(({ padrao }) => padrao) || cards[0];
  const [busiest] = [...connected].sort((a, b) => b.rows.length - a.rows.length);

  // O cartão certo é o do banco. Sem isso, o citado, o de sempre ou o único conectado.
  function cardOf({ cartaoId, parcelaId }, key) {
    const saved = cards.find(({ id }) => id === cartaoId) || usual;
    const named = saved && [...connected, ...others].find((card) => card.saved === saved);

    // Aquele banco não respondeu agora: a compra não é de outro cartão conectado.
    if (key) {
      return byAccount(key) || (named && !named.account ? named : loose);
    }

    return named || (!parcelaId && busiest) || loose;
  }

  purchases.forEach((purchase) => {
    const { cartaoId, cents, contaId, date, desc, parcelaId, visto } = purchase;
    const key = contaId || planAccounts.get(parcelaId);
    const card = cardOf(purchase, key);
    const isLate = card.account && date <= addDaysIso(today, -UNSEEN_DAYS);

    if ((visto && (!contaId || byAccount(contaId))) || (isLate && (cartaoId || key))) {
      return;
    }

    (isLate ? loose : card).rows.push({
      anotada: true, cents, date, desc, flow: 'saida', parcela: Boolean(parcelaId), tipo: TIPOS.GASTO,
    });
  });

  return [...connected, ...others, loose];
}

// ─── FATURAS ──────────────────────────────────────────────
function signedCents(row) {
  if (row.tipo === TIPOS.GASTO || row.tipo === TIPOS.FATURA_PARCELADA) {
    return row.cents;
  }

  return row.tipo === TIPOS.ESTORNO || row.tipo === TIPOS.CREDITO ? -row.cents : 0;
}

function signedTotal(rows) {
  return rows.reduce((total, row) => total + signedCents(row), 0);
}

function paymentsSince(rows, closed) {
  return sumCents(rows.filter((row) => row.tipo === TIPOS.FATURA && row.flow === 'entrada' && row.date > closed));
}

function closingOf({ closingDate, dueDate }) {
  return closingDate || addDaysIso(dueDate, -CLOSING_TO_DUE_DAYS);
}

// A parte da fatura que ainda vai entrar: parcelas e mensalidades com data marcada.
function comingCents(rows, today) {
  return sumCents(rows.filter(({ anotada, date }) => anotada && date > today));
}

function publishedBills({ bills, rows }, { bankRows, from, payday, today }) {
  // Só dá para dizer que uma fatura não foi paga quando o banco costuma mostrar o pagamento.
  const showsPayments = paymentsSince(rows, '') > 0 || bills.some(({ payments }) => payments.length);

  return bills.filter(({ dueDate }) => dueDate >= from && dueDate < payday).map((bill) => {
    const closed = closingOf(bill);
    const paid = Math.max(sumCents(bill.payments), paymentsSince(rows, closed));
    // Alguns bancos só mostram o pagamento do lado da conta.
    const paidFromAccount = !paid && bankRows.some((row) => row.kind === 'BANK' && row.tipo === TIPOS.FATURA &&
      row.cents === bill.totalCents && row.date > closed);
    // Enquanto não fecha, ainda faltam as compras que o banco não mostrou.
    const missing = closed > today ? rows.filter(({ anotada, date }) => anotada && date <= closed) : [];

    return {
      atrasada: showsPayments && daysBetween(bill.dueDate, today) >= OVERDUE_DAYS,
      cents: paidFromAccount ? 0 : bill.totalCents - paid + sumCents(missing),
      date: bill.dueDate,
      exata: closed <= today,
      fechamento: closed,
      previstoCents: comingCents(missing, today),
    };
  });
}

function openBill(rows, { date, fechamento, paidCents, today }) {
  return { cents: signedTotal(rows) - paidCents, date, fechamento, previstoCents: comingCents(rows, today) };
}

// Fatura que o banco ainda não publicou, somada pelas compras que já estão no cartão.
function nextBills({ bills, rows }, { from, payday, today }) {
  const last = bills[bills.length - 1];
  const gap = daysBetween(closingOf(last), last.dueDate);
  const next = [];
  // Quem paga mais do que a fatura fechada está adiantando a próxima.
  let credit = Math.max(paymentsSince(rows, closingOf(last)) - last.totalCents, 0);

  for (let due = addMonthsIso(last.dueDate, 1); due < payday; due = addMonthsIso(due, 1)) {
    const opened = addDaysIso(addMonthsIso(due, -1), -gap);
    const fechamento = addDaysIso(due, -gap);

    if (due >= from) {
      next.push(openBill(rows.filter(({ date }) => date > opened && date <= fechamento), { date: due, fechamento, paidCents: credit, today }));
    }

    credit = 0;
  }

  return next;
}

function billsBySettings({ rows, settings }, { from, payday, today }) {
  const byDue = new Map();

  rows.forEach((row) => {
    const { fechamento, vencimento } = computeCycle(settings, row.date);

    if (vencimento >= from && vencimento < payday) {
      byDue.set(vencimento, { fechamento, rows: [...(byDue.get(vencimento)?.rows || []), row] });
    }
  });

  return [...byDue].map(([date, { fechamento, rows: mine }]) =>
    openBill(mine, { date, fechamento, paidCents: paymentsSince(rows, fechamento), today }));
}

function billsOf(card, period) {
  if (card.bills.length) {
    return [...publishedBills(card, period), ...nextBills(card, period)];
  }

  return card.settings ? billsBySettings(card, period) : [];
}

// Sem saber quando a fatura vence, cada parcela conta no próprio dia e o resto vira aviso.
function withoutDates({ nome, rows }, { payday, today }) {
  const recent = signedTotal(rows.filter(({ anotada, date, parcela }) =>
    date <= today && date > addMonthsIso(today, -1) && !(anotada && parcela)));

  return {
    items: rows.filter(({ anotada, date, parcela }) => anotada && parcela && date >= today && date < payday)
      .map(({ cents, date, desc }) => ({ cents, date, desc, tipo: 'parcela' })),
    unknown: recent > 0 ? [{ cents: recent, nome: nome || 'Seu cartão' }] : [],
  };
}

// ─── PAGAMENTOS ───────────────────────────────────────────
// O que a pessoa avisou e o banco ainda não mostrou. "Paguei a fatura 850", dito dias depois, já
// apareceu lá e não pode contar outra vez.
function unseenPayments(payments, bank) {
  const seen = [
    ...(bank?.rows || []),
    ...(bank?.bills || []).flatMap((bill) => bill.payments.map((payment) => ({ ...payment, tipo: TIPOS.FATURA }))),
  ];

  return payments.filter((payment) => !seen.some((row) => isSameBillPayment(row, payment)));
}

// O que saiu da conta para um cartão que não está conectado ou que ainda não confirmou.
function unconfirmedPayments(bank) {
  const confirmed = new Set([
    ...(bank?.bills || []).flatMap(({ payments, totalCents }) => [totalCents, ...payments.map(({ cents }) => cents)]),
    ...(bank?.rows || []).filter((row) => row.kind === 'CREDIT' && row.tipo === TIPOS.FATURA).map(({ cents }) => cents),
  ]);

  return (bank?.rows || []).filter((row) => row.kind === 'BANK' && row.tipo === TIPOS.FATURA && !confirmed.has(row.cents))
    .map(({ cents, date, description }) => ({ cents, date, desc: description }));
}

// Cada pagamento baixa uma fatura só: a do cartão citado ou, sem citar nenhum, a de mesmo valor e
// depois a que vence primeiro. Valor maior que o da fatura já fechada é de outro cartão.
function settle(bills, payments, names) {
  const open = bills.map((bill) => ({ ...bill }));

  [...payments].sort((a, b) => a.date.localeCompare(b.date)).forEach(({ cents, date, desc }) => {
    const unpaid = open.filter((bill) => bill.cents > 0 && daysBetween(bill.date, date) <= LATE_PAYMENT_DAYS);
    const isNamed = names.some((name) => isAbout(desc, name));
    const mine = isNamed ? unpaid.filter(({ nome }) => isAbout(desc, nome)) : unpaid;
    const fits = (bill) => isNamed || (!namesIssuer(desc) && (!bill.exata || cents <= bill.cents));
    const bill = mine.find((item) => isRoughlySame(item.cents, cents) && daysBetween(date, item.date) <= SAME_PAYMENT_DAYS) ||
      mine.find((item) => date >= item.fechamento && fits(item));

    if (bill) {
      bill.cents = isRoughlySame(bill.cents, cents) ? 0 : bill.cents - cents;
    }
  });

  return open;
}

// Quanto cada cartão cobra até o próximo salário. `purchases` são as compras do SalvaMoney, com
// `visto` nas que o banco já mostrou, e `payments`, os pagamentos que a pessoa avisou.
function cardBills({ bank = null, cards = [], dueDay = null, payday, payments = [], purchases = [], today }) {
  const period = { bankRows: bank?.rows || [], from: addDaysIso(today, -LATE_PAYMENT_DAYS), payday, today };
  const all = placePurchases(listCards({ bank, cards, dueDay }), purchases, { cards, today });
  const bills = all.flatMap((card) => billsOf(card, period).map((bill) => ({ ...bill, nome: card.nome })))
    .sort((a, b) => a.date.localeCompare(b.date));
  const undated = all.filter((card) => !card.bills.length && !card.settings).map((card) => withoutDates(card, period));
  const loose = [...unseenPayments(payments, bank), ...unconfirmedPayments(bank)];

  return {
    items: [
      ...settle(bills, loose, all.map(({ nome }) => nome)).filter(({ atrasada, date }) => date >= today || atrasada)
        .map(({ atrasada, cents, date, fechamento, nome, previstoCents }) => ({
          ...(atrasada ? { atrasada } : {}), cents, date, desc: nome ? `Fatura ${nome}` : 'Fatura do cartão', fechamento,
          ...(previstoCents > 0 ? { previstoCents } : {}), tipo: 'fatura',
        })),
      ...undated.flatMap(({ items }) => items),
    ],
    unknown: undated.flatMap(({ unknown }) => unknown),
  };
}

module.exports = { cardBills, unseenPayments };
