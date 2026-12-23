'use strict';

const { TIPOS, daysBetween, isBillDescription, isSameBillPayment } = require('../bank/classify');
const { sameMerchant } = require('../bank/merchant');
const { isCardPurchase, isPendingChargeCommitment } = require('../services/transaction-store');
const { addDaysIso, addMonthsIso, computeCycle } = require('./card-cycle');
const { toCents } = require('./finance-utils');
const { savedTowardsGoal } = require('./month-goal');
const { fixedOccurrences } = require('./payday');
const { normalizeText } = require('./text-utils');

const CLOSING_TO_DUE_DAYS = 7;
const CARD_HABIT_DAYS = 60;
const OVERDUE_DAYS = 20;
const PACE_DAYS = 28;
const PACE_MIN_DAYS = 14;
const PACE_MIN_EXPENSES = 8;

function sumCents(items) {
  return items.reduce((total, { cents }) => total + cents, 0);
}

function expenseTotal(expenses) {
  return expenses.reduce((total, { value }) => total + toCents(value), 0);
}

// Quem pagou a conta dividida desembolsou o valor cheio, não só a parte dele.
function paidCents({ value, valorBruto }) {
  return toCents(valorBruto ?? value);
}

// ─── CARTÕES ──────────────────────────────────────────────
// Sem o dia de fechamento, ele costuma ser uns sete dias antes do vencimento.
function settingsFromDue(dueDay) {
  return dueDay
    ? { apelido: '', diaFechamento: ((dueDay - CLOSING_TO_DUE_DAYS - 1 + 31) % 31) + 1, diaVencimento: dueDay }
    : null;
}

function mentions(text, nickname) {
  const name = normalizeText(nickname);

  return Boolean(name) && normalizeText(text).includes(name);
}

// Sem fatura publicada, o banco ainda costuma dizer quando a atual fecha e vence.
function settingsFromBank({ closingDate, dueDate }) {
  const settings = settingsFromDue(dueDate ? Number(dueDate.slice(8)) : null);

  return settings && closingDate ? { ...settings, diaFechamento: Number(closingDate.slice(8)) } : settings;
}

function settingsOf(account, { cards, dueDay }) {
  return cards.find(({ apelido }) => mentions(account.name, apelido) || mentions(apelido, account.name)) ||
    settingsFromBank(account) || (cards.length === 1 ? cards[0] : settingsFromDue(dueDay));
}

function signedCents(row) {
  if (row.tipo === TIPOS.GASTO || row.tipo === TIPOS.FATURA_PARCELADA) {
    return row.cents;
  }

  return row.tipo === TIPOS.ESTORNO || row.tipo === TIPOS.CREDITO ? -row.cents : 0;
}

function signedTotal(rows) {
  return rows.reduce((total, row) => total + signedCents(row), 0);
}

function paymentsSince(movements, closed) {
  return sumCents(movements.filter((row) => row.tipo === TIPOS.FATURA && row.flow === 'entrada' && row.date > closed));
}

function unpaidCents(bill, movements, rows) {
  const closed = bill.closingDate || addDaysIso(bill.dueDate, -CLOSING_TO_DUE_DAYS);
  const paid = Math.max(sumCents(bill.payments), paymentsSince(movements, closed));
  // Alguns bancos só mostram o pagamento do lado da conta.
  const paidFromAccount = !paid && rows.some((row) => row.kind === 'BANK' && row.tipo === TIPOS.FATURA &&
    row.cents === bill.totalCents && row.date > closed);

  return paidFromAccount ? 0 : bill.totalCents - paid;
}

// Fatura que o banco ainda não publicou, somada pelas compras que já estão no cartão.
function nextBills(last, movements, { payday, today }) {
  const gap = last.closingDate ? daysBetween(last.closingDate, last.dueDate) : CLOSING_TO_DUE_DAYS;
  const bills = [];
  // Quem paga mais do que a fatura fechada está adiantando a próxima.
  let credit = Math.max(paymentsSince(movements, addDaysIso(last.dueDate, -gap)) - last.totalCents, 0);

  for (let due = addMonthsIso(last.dueDate, 1); due < payday; due = addMonthsIso(due, 1)) {
    const opened = addDaysIso(addMonthsIso(due, -1), -gap);
    const closed = addDaysIso(due, -gap);

    if (due >= today) {
      bills.push({ cents: signedTotal(movements.filter(({ date }) => date > opened && date <= closed)) - credit, date: due, fechamento: closed });
    }

    credit = 0;
  }

  return bills;
}

function billsBySettings(settings, movements, { payday, today }) {
  const byDue = new Map();

  movements.forEach((row) => {
    const { fechamento, vencimento } = computeCycle(settings, row.date);

    if (vencimento >= today && vencimento < payday) {
      byDue.set(vencimento, { fechamento, rows: [...(byDue.get(vencimento)?.rows || []), row] });
    }
  });

  return [...byDue].map(([date, { fechamento, rows }]) => ({
    cents: signedTotal(rows) - paymentsSince(movements, fechamento), date, fechamento,
  }));
}

// Quanto cada cartão conectado cobra até o próximo salário.
function connectedBills({ accounts, bills = [], rows }, options) {
  const items = [];
  const unknown = [];

  accounts.filter(({ kind }) => kind === 'CREDIT').forEach((account) => {
    const movements = rows.filter((row) => row.account === account.key);
    const published = bills.filter((bill) => bill.account === account.key).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    const last = published[published.length - 1];
    const settings = settingsOf(account, options);
    let due = published.filter(({ dueDate }) => dueDate >= options.today && dueDate < options.payday)
      .map((bill) => ({ cents: unpaidCents(bill, movements, rows), date: bill.dueDate, fechamento: bill.closingDate }));

    if (last) {
      due = [...due, ...nextBills(last, movements, options)];
    } else if (settings) {
      due = billsBySettings(settings, movements, options);
    } else {
      const recent = signedTotal(movements.filter(({ date }) => date > addMonthsIso(options.today, -1)));

      if (recent > 0) {
        unknown.push({ cents: recent, nome: account.name });
      }
    }

    items.push(...due.map((bill) => ({ ...bill, desc: `Fatura ${account.name}`, tipo: 'fatura' })));
  });

  return { items, unknown };
}

// Pagamento de fatura que não é de um cartão conectado: o anotado e o que saiu da conta.
function looseBillPayments(bank, payments) {
  const rows = bank?.rows || [];
  const connected = new Set([
    ...(bank?.bills || []).map(({ totalCents }) => totalCents),
    ...rows.filter((row) => row.kind === 'CREDIT' && row.tipo === TIPOS.FATURA).map(({ cents }) => cents),
  ]);

  return [
    ...payments,
    ...rows.filter((row) => row.kind === 'BANK' && row.tipo === TIPOS.FATURA && !connected.has(row.cents) &&
      !payments.some(({ cents }) => cents === row.cents)).map(({ cents, date, description }) => ({ cents, date, desc: description })),
  ];
}

// Compras de um cartão que o banco conectado não mostra.
function otherCardBills(expenses, { cards, dueDay, isFromBank, payday, payments, today }) {
  const bankPlans = new Set(expenses.filter((expense) => expense.parcelaId && isFromBank(expense)).map(({ parcelaId }) => parcelaId));
  const defaultCard = cards.find(({ padrao }) => padrao) || cards[0] || settingsFromDue(dueDay);
  const bills = new Map();
  const items = [];
  let unknownCents = 0;

  expenses.filter((expense) => isCardPurchase(expense) && !isPendingChargeCommitment(expense) && !isFromBank(expense) &&
    !bankPlans.has(expense.parcelaId)).forEach((expense) => {
    const card = cards.find(({ id }) => id === expense.cartaoId) || defaultCard;
    const cents = paidCents(expense);

    if (card) {
      const { fechamento, vencimento } = computeCycle(card, expense.date);
      const key = `${card.apelido}:${vencimento}`;

      if (vencimento >= today && vencimento < payday) {
        bills.set(key, { apelido: card.apelido, cents: (bills.get(key)?.cents || 0) + cents, date: vencimento, fechamento });
      }
    } else if (expense.parcelaId && expense.date >= today && expense.date < payday) {
      items.push({ cents, date: expense.date, desc: expense.desc, tipo: 'parcela' });
    } else if (!expense.parcelaId && expense.date <= today && expense.date > addMonthsIso(today, -1)) {
      unknownCents += cents;
    }
  });

  return {
    items: [...items, ...[...bills.values()].map(({ apelido, cents, date, fechamento }) => ({
      cents: cents - sumCents(payments.filter((payment) => payment.date >= fechamento &&
        (bills.size === 1 || mentions(payment.desc, apelido)))),
      date,
      desc: apelido ? `Fatura ${apelido}` : 'Fatura do cartão',
      fechamento,
      tipo: 'fatura',
    }))],
    unknown: unknownCents ? [{ cents: unknownCents, nome: 'Seu cartão' }] : [],
  };
}

// ─── GASTOS FIXOS ─────────────────────────────────────────
// Conta de luz muda de valor todo mês, mas continua sendo a conta de luz.
function paysFixed(expense, fixed) {
  const days = daysBetween(fixed.date, expense.date);
  const cents = toCents(expense.value);

  return days >= -8 && days <= 12 && (
    (sameMerchant(expense.desc, fixed.desc) && cents >= fixed.cents / 2 && cents <= fixed.cents * 2) ||
    (cents === fixed.cents && Math.abs(days) <= 5 && expense.cat === fixed.cat && fixed.cat !== 'Outros'));
}

function unpaidFixed(occurrences, expenses) {
  const used = new Set();

  return occurrences.filter((fixed) => {
    const payment = expenses.find((expense) => !used.has(expense) && !isPendingChargeCommitment(expense) && paysFixed(expense, fixed));

    if (payment) {
      used.add(payment);
    }

    return !payment;
  });
}

function usuallyOnCard(fixed, expenses, today) {
  return expenses.some((expense) => expense.conta === 'cartao' && expense.date <= today &&
    daysBetween(expense.date, today) <= CARD_HABIT_DAYS && sameMerchant(expense.desc, fixed.desc));
}

// Só dá para dizer que uma conta não foi paga quando o banco mostrou o pagamento do mês anterior.
function overdueFixed(fixed, expenses, { isFromBank, today }) {
  const paidByAccount = expenses.filter((expense) => isFromBank(expense) && expense.conta !== 'cartao');

  return unpaidFixed(fixedOccurrences(fixed, addDaysIso(today, -OVERDUE_DAYS), today), expenses)
    .filter((item) => paidByAccount.some((expense) => paysFixed(expense, { ...item, date: addMonthsIso(item.date, -1) })));
}

// ─── RITMO ────────────────────────────────────────────────
// Gasto médio por dia nas últimas semanas, sem o que se repete, parcelas e a compra que foge do padrão.
function dailyPace(expenses, recurring, today) {
  const start = addDaysIso(today, 1 - PACE_DAYS);
  const values = expenses.filter((expense) => expense.date >= start && expense.date <= today && !expense.parcelaId &&
    !isPendingChargeCommitment(expense) && !isBillDescription(expense.desc) &&
    !recurring.some((name) => name && sameMerchant(name, expense.desc)));
  const first = values.map(({ date }) => date).sort()[0];
  const days = first ? daysBetween(first, today) + 1 : 0;

  if (values.length < PACE_MIN_EXPENSES || days < PACE_MIN_DAYS) {
    return null;
  }

  const total = expenseTotal(values);
  const biggest = Math.max(...values.map(({ value }) => toCents(value)));

  return Math.round((biggest > total * 0.4 ? total - biggest : total) / days);
}

// ─── CONTA PRINCIPAL ──────────────────────────────────────
function isAfterReading({ data, em }, date, savedAt) {
  return date >= data && Date.parse(savedAt) > Date.parse(em);
}

// O que saiu da conta depois que o saldo foi lido e, por isso, ainda não está nele.
function spentAfter(reading, expenses, payments, isFromBank) {
  return expenses.filter((expense) => !isCardPurchase(expense) && !isFromBank(expense) &&
    isAfterReading(reading, String(expense.paidAt || expense.date).slice(0, 10), expense.paidAt || expense.createdAt))
    .reduce((total, expense) => total + paidCents(expense), 0) +
    sumCents(payments.filter((payment) => isAfterReading(reading, payment.date, payment.em)));
}

function savedAfter(reading, savings) {
  return sumCents(savings.filter(({ date, em }) => isAfterReading(reading, date, em)));
}

// "Paguei a fatura 850", dito dias depois: se o banco já mostrou esse pagamento, ele já saiu do saldo.
function unseenPayments(payments, rows = []) {
  return payments.filter((payment) => !rows.some((row) => isSameBillPayment(row, payment)));
}

function availableBase({ bank, expenses, incomeCents, informed, isFromBank, movedCents, payments, previousPayday, savings, today }) {
  const settled = expenses.filter((expense) => !isPendingChargeCommitment(expense) && expense.date <= today);
  const accounts = (bank?.accounts || []).filter(({ balanceCents, kind, savings }) =>
    kind === 'BANK' && !savings && balanceCents !== null);

  if (accounts.length) {
    const balance = accounts.reduce((total, { balanceCents }) => total + balanceCents, 0);
    // Se o banco já mostrou a transferência para a poupança, ela não sai duas vezes.
    const saved = Math.min(savedAfter(bank, savings), Math.max(sumCents(savings) - movedCents, 0));

    return { cents: balance - spentAfter(bank, settled, unseenPayments(payments, bank.rows), isFromBank) - saved, saldoCents: balance, tipo: 'banco' };
  }

  if (informed) {
    const later = unseenPayments(payments, (bank?.rows || []).filter(({ date }) => date < informed.data));

    return {
      cents: informed.cents - spentAfter(informed, settled, later, isFromBank) - savedAfter(informed, savings),
      data: informed.data,
      saldoCents: informed.cents,
      tipo: 'informado',
    };
  }

  return incomeCents > 0
    ? { cents: incomeCents - expenseTotal(settled.filter(({ date }) => date >= previousPayday)) - sumCents(savings), tipo: 'renda' }
    : null;
}

// Quanto dá para gastar até o próximo salário sem faltar para o que já está comprometido.
// Com saldo (do banco ou informado), conta o dinheiro que ainda vai sair. Sem saldo, parte
// da renda e desconta o que já foi gasto desde o último pagamento. `savings` é o que a pessoa
// anotou que guardou no período; `movedCents`, o que o banco mostrou indo para a poupança;
// `extras`, o que não está cadastrado como conta fixa; `recurring`, os nomes do que se repete.
function freeBalance({
  bank = null, cards = [], dueDay = null, expenses = [], extras = [], fixed = {}, goalCents = 0, incomeCents = 0,
  informed = null, linked = new Set(), movedCents = 0, payday, payments = [], previousPayday, recurring = [], savings = [], today,
}) {
  const isFromBank = (expense) => Boolean(expense.bancoId || expense.contaId || linked.has(expense.path));
  const base = availableBase({
    bank, expenses, incomeCents, informed, isFromBank, movedCents, payments, previousPayday, savings, today,
  });

  if (!base) {
    return null;
  }

  const fromIncome = base.tipo === 'renda';
  const inCycle = expenses.filter(({ date }) => date >= previousPayday);
  const hasBankCard = (bank?.accounts || []).some(({ kind }) => kind === 'CREDIT');
  const options = { cards, dueDay, isFromBank, payday, payments: looseBillPayments(bank, payments), today };
  // Sem saldo, a compra no cartão já foi descontada da renda no dia em que aconteceu.
  const billSources = fromIncome ? [] : [...(bank ? [connectedBills(bank, options)] : []), otherCardBills(expenses, options)];
  const bills = billSources.flatMap(({ items }) => items);
  const pending = unpaidFixed(fixedOccurrences(fixed, fromIncome ? previousPayday : today, payday), inCycle).filter((item) => {
    if (isBillDescription(item.desc)) {
      return fromIncome ? !inCycle.some(isCardPurchase) : !hasBankCard && !bills.some(({ tipo }) => tipo === 'fatura');
    }

    // Assinatura cobrada no cartão já está dentro da fatura.
    return fromIncome || !(hasBankCard || cards.length || dueDay) || !usuallyOnCard(item, expenses, today);
  });
  const scheduled = expenses.filter((expense) => expense.date > today && expense.date < payday &&
    !isPendingChargeCommitment(expense) && (fromIncome || !isCardPurchase(expense)));
  const charges = expenses.filter((expense) => isPendingChargeCommitment(expense) && expense.date < payday);
  const commitment = (tipo, extra) => ({ cents, date, desc }) => ({ cents, date, desc, tipo, ...extra });
  const expenseItem = (tipo) => (expense) => ({
    cents: toCents(expense.value), date: expense.date, desc: expense.desc, tipo: tipo || (expense.parcelaId ? 'parcela' : 'conta'),
  });
  const contas = [
    ...bills,
    ...(base.tipo === 'banco' ? overdueFixed(fixed, expenses, options) : []).map(commitment('conta', { atrasada: true })),
    ...pending.filter(({ date }) => date >= today).map(commitment('conta')),
    ...scheduled.map(expenseItem()),
    ...charges.map(expenseItem('cobranca')),
    // A mensalidade no cartão entra na próxima fatura, não sai do saldo de agora.
    ...extras.filter(({ date, noCartao }) => date < payday && (fromIncome || !noCartao)),
  ].filter(({ cents }) => cents > 0).sort((a, b) => a.date.localeCompare(b.date) || b.cents - a.cents);
  // Conta do ciclo que já venceu e não foi anotada: a renda estimada precisa descontar.
  const baseCents = base.cents - sumCents(pending.filter(({ date }) => date < today));
  const contasCents = sumCents(contas);
  const forGoal = savedTowardsGoal(savings, { from: previousPayday });
  const savedCents = Math.max(forGoal, movedCents - (sumCents(savings) - forGoal), 0);
  const metaCents = Math.max(goalCents - savedCents, 0);
  const livreCents = baseCents - contasCents - metaCents;
  const dias = Math.max(daysBetween(today, payday), 1);

  return {
    base: { ...base, cents: baseCents },
    contas,
    contasCents,
    dias,
    livreCents,
    metaCents,
    pagamento: payday,
    porDiaCents: Math.max(Math.floor(livreCents / dias), 0),
    ritmoCents: dailyPace(expenses, [...Object.values(fixed).map((item) => item?.desc), ...recurring], today),
    semVencimento: billSources.flatMap(({ unknown }) => unknown),
  };
}

module.exports = {
  dailyPace,
  freeBalance,
  settingsFromDue,
  unpaidFixed,
};
