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
// Onde fica o valor da fatura de quem não disse qual é o cartão.
const NO_CARD = 'geral';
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

// O apelido que a pessoa deu e o nome que o banco usa: "Nubank" e "Nubank Ultravioleta".
function isSameCard(name, other) {
  return mentions(name, other) || mentions(other, name);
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
    const saved = cards.find(({ apelido }) => isSameCard(account.name, apelido));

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
    const { cartaoId, cents, contaId, createdAt, date, desc, parcelaId, visto } = purchase;
    const key = contaId || planAccounts.get(parcelaId);
    const card = cardOf(purchase, key);
    const isLate = card.account && date <= addDaysIso(today, -UNSEEN_DAYS);

    if ((visto && (!contaId || byAccount(contaId))) || (isLate && (cartaoId || key))) {
      return;
    }

    (isLate ? loose : card).rows.push({
      anotada: true, cents, date, desc, em: createdAt, flow: 'saida', parcela: Boolean(parcelaId), tipo: TIPOS.GASTO,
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

  return card.settings ? withReading(billsBySettings(card, period), card, period) : [];
}

// Sem saber quando a fatura vence, cada parcela conta no próprio dia e o resto vira aviso.
function withoutDates({ nome, reading, rows }, { payday, since, today }) {
  const isRecent = ({ date }) => date <= today && date > addMonthsIso(today, -1);
  const recent = reading && isRecent(reading) ? reading.cents
    : signedTotal(rows.filter((row) => isRecent(row) && !(row.anotada && row.parcela)));

  return {
    items: rows.filter(({ anotada, date, parcela }) => anotada && parcela && date >= since && date < payday)
      .map(({ cents, date, desc }) => ({ cents, date, desc, tipo: 'parcela' })),
    unknown: recent > 0 ? [{ cents: recent, nome: nome || 'Seu cartão' }] : [],
  };
}

// "Fatura do nubank" não é de um cartão com outro nome. Com um cartão só, sem o nome do banco, é dele.
function isFromOtherCard(desc, names) {
  return namesIssuer(desc) && (names.filter(Boolean).length > 1 || names.some(namesIssuer));
}

// ─── VALOR INFORMADO ──────────────────────────────────────
// O valor lido no aplicativo já desconta o que tinha sido pago antes.
function isBeforeReading({ date, em }, reading) {
  return em ? Date.parse(em) < Date.parse(reading.em) : date < reading.date;
}

// "Minha fatura está em 1200" fala da que fechou e ainda não venceu. Se ela já foi paga, é da próxima.
function cycleOf(reading, settings, payments) {
  const closed = computeCycle(settings, addMonthsIso(reading.date, -1));
  const isPaid = closed && payments.some((payment) => payment.date >= closed.fechamento && isBeforeReading(payment, reading));

  return closed && closed.vencimento >= reading.date && !isPaid ? closed : computeCycle(settings, reading.date);
}

// A fatura de que a pessoa falou, se sai do bolso no período, e as compras que vieram depois dessa leitura.
// `date` é o dia do vencimento ou aquele em que ela disse que vai pagar.
function readInvoice({ nome, reading, rows, settings }, { from, names, payday, payments }) {
  const paid = payments.filter(({ desc }) => isAbout(desc, nome) || !(isFromOtherCard(desc, names) || names.some((name) => isAbout(desc, name))));
  const cycle = reading && settings && cycleOf(reading, settings, paid);
  const date = cycle && (reading.pagarEm || cycle.vencimento);

  return cycle && date >= from && date < payday ? {
    ...cycle,
    date,
    later: rows.filter(({ anotada, date, em, parcela }) => anotada && !parcela && date < cycle.fechamento &&
      (date > reading.date || (date === reading.date && Date.parse(em) > Date.parse(reading.em)))),
  } : null;
}

// O que a pessoa leu no aplicativo do cartão vale mais do que a soma das compras anotadas, que pode ter
// falhas. Depois dessa leitura, só entra o que aconteceu mais tarde.
function withReading(bills, card, { payday, today, ...period }) {
  const { date, fechamento, later, vencimento } = readInvoice(card, { ...period, payday }) || {};

  if (!vencimento) {
    return bills;
  }

  const told = (rows, due, cents) => ({ ...openBill(rows, { date: due, fechamento, paidCents: -cents, today }), lida: card.reading });
  // Quem vai pagar antes paga o que já contou. O que comprar depois fica para o vencimento.
  const isEarly = date < vencimento;

  return [
    ...bills.filter((bill) => bill.date !== vencimento),
    told(isEarly ? [] : later, date, card.reading.cents),
    ...(isEarly && later.length && vencimento < payday ? [told(later, vencimento, 0)] : []),
  ];
}

// Sem dizer o cartão, a pessoa fala do que ela sempre usa. O banco conectado já sabe o valor certo.
function readingsByCard(all, readings, cards) {
  const usual = cards.find(({ padrao }) => padrao) || cards[0];
  const connected = all.filter(({ account }) => account);
  const { [NO_CARD]: general } = readings;
  const isFromBank = connected.length > 0 && (!general?.nome || connected.some(({ nome }) => isAbout(nome, general.nome)));

  return all.map((card) => {
    const isUsual = usual ? card.saved === usual : !card.saved;
    const reading = readings[card.saved?.id] || (isUsual && !isFromBank && general);

    return reading && !card.account ? { ...card, nome: card.nome || reading.nome || '', reading } : card;
  });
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

// Todo pagamento de fatura que se conhece fora do cartão conectado: o que a pessoa avisou e o que saiu da conta.
function invoicePayments(bank, payments) {
  return [...unseenPayments(payments, bank), ...unconfirmedPayments(bank)];
}

// Cada pagamento baixa uma fatura só: a do cartão citado ou, sem citar nenhum, a de mesmo valor e
// depois a que vence primeiro. Valor maior que o da fatura já fechada é de outro cartão.
function settle(bills, payments, names) {
  const open = bills.map((bill) => ({ ...bill }));

  [...payments].sort((a, b) => a.date.localeCompare(b.date)).forEach(({ cents, date, desc, em }) => {
    const unpaid = open.filter((bill) => bill.cents > 0 && daysBetween(bill.date, date) <= LATE_PAYMENT_DAYS &&
      !(bill.lida && isBeforeReading({ date, em }, bill.lida)));
    const isNamed = names.some((name) => isAbout(desc, name));
    const mine = isNamed ? unpaid.filter(({ nome }) => isAbout(desc, nome)) : unpaid;
    const fits = (bill) => isNamed || (!isFromOtherCard(desc, names) && (!bill.exata || cents <= bill.cents));
    const bill = mine.find((item) => isRoughlySame(item.cents, cents) && daysBetween(date, item.date) <= SAME_PAYMENT_DAYS) ||
      mine.find((item) => date >= item.fechamento && fits(item));

    if (bill) {
      bill.cents = isRoughlySame(bill.cents, cents) ? 0 : bill.cents - cents;
    }
  });

  return open;
}

// Cada cartão com as compras e com o valor da fatura que a pessoa contou.
function cardsWithRows({ bank = null, cards = [], dueDay = null, purchases = [], readings = {}, today }) {
  return readingsByCard(placePurchases(listCards({ bank, cards, dueDay }), purchases, { cards, today }), readings, cards);
}

function billName(nome) {
  return nome ? `Fatura ${nome}` : 'Fatura do cartão';
}

// Sem o saldo, as compras anotadas já saíram da renda. Da fatura que a pessoa contou, falta descontar só
// o que ela não anotou, mesmo depois de paga. `spent` são as faturas que ela prefere somar como gasto.
function unnotedBills({ from, payday, payments = [], spent = [], ...data }) {
  const all = cardsWithRows(data);
  const names = all.map(({ nome }) => nome);
  const told = all.flatMap((card) => {
    const { date, fechamento, later, vencimento } = readInvoice(card, { from, names, payday, payments: [...payments, ...spent] }) || {};
    const isNoted = (row) => !later.includes(row) && computeCycle(card.settings, row.date).vencimento === vencimento;

    return vencimento
      ? [{ anotadoCents: signedTotal(card.rows.filter(isNoted)), cents: card.reading.cents, date, fechamento, lida: card.reading, nome: card.nome }]
      : [];
  });

  const open = settle(told, spent, names).filter(({ cents }) => cents > 0);

  return settle(open, payments, names).map(({ anotadoCents, cents, date, nome }, index) => ({
    anotadoCents, cents: Math.max(open[index].cents - anotadoCents, 0), date, desc: billName(nome), paga: cents <= 0, tipo: 'fatura',
  }));
}

// Quanto cada cartão cobra até o próximo salário. `purchases` são as compras do SalvaMoney, com
// `visto` nas que o banco já mostrou; `payments`, os pagamentos que a pessoa avisou; `readings`, o
// valor da fatura que ela contou, por cartão; e `since`, o dia do saldo: a fatura que venceu depois
// dele sem pagamento anotado continua a pagar.
function cardBills({ bank = null, payday, payments = [], today, since = today, ...data }) {
  const all = cardsWithRows({ ...data, bank, today });
  const names = all.map(({ nome }) => nome);
  const loose = invoicePayments(bank, payments);
  const period = { bankRows: bank?.rows || [], from: addDaysIso(today, -LATE_PAYMENT_DAYS), names, payday, payments: loose, since, today };
  const bills = all.flatMap((card) => billsOf(card, period).map((bill) => ({
    ...bill, atrasada: bill.atrasada || (bill.date < today && bill.date >= since), nome: card.nome,
  }))).sort((a, b) => a.date.localeCompare(b.date));
  const undated = all.filter((card) => !card.bills.length && !card.settings).map((card) => withoutDates(card, period));

  return {
    items: [
      ...settle(bills, loose, names).filter(({ atrasada, date }) => date >= today || atrasada)
        .map(({ atrasada, cents, date, fechamento, lida, nome, previstoCents }) => ({
          ...(atrasada ? { atrasada } : {}), cents, date, desc: billName(nome), fechamento,
          ...(lida ? { informada: true } : {}), ...(previstoCents > 0 ? { previstoCents } : {}), tipo: 'fatura',
        })),
      ...undated.flatMap(({ items }) => items),
    ],
    unknown: undated.flatMap(({ unknown }) => unknown),
  };
}

module.exports = { NO_CARD, cardBills, invoicePayments, isAbout, isSameCard, settingsFromDue, unnotedBills, unseenPayments };
