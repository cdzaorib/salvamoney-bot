'use strict';

const { billKind } = require('../bank/bill-kinds');
const { daysBetween } = require('../bank/classify');
const { sameMerchant } = require('../bank/merchant');
const { isPendingChargeCommitment } = require('../services/transaction-store');
const { isWithin } = require('./bill-payment');
const { addDaysIso, addMonthsIso, isoFrom, monthsBetween, parseIso } = require('./card-cycle');
const { MONTH, monthNumber } = require('./date-text');
const { MONEY_TEXT, fromCents, parsePositiveMoney, toCents } = require('./finance-utils');
const { cleanLabel, normalizeText } = require('./text-utils');

const DEFAULT_DAY = 10;
const OVERDUE_DAYS = 30;
const PAID_EARLY_DAYS = 75;
const PAID_LATE_DAYS = 45;
const MAX_INSTALLMENTS = 12;
const INSTALLMENT_SLACK_DAYS = 20;
const HALF_MONTH_DAYS = 15;
const DATES = [
  /(?:\b(?:em|dia|todo dia|no dia) )?\b(\d{1,2})[/-](\d{1,2})(?:[/-]\d{2,4})?\b/i,
  new RegExp(`(?:\\b(?:em|dia|todo dia|no dia) )?\\b(\\d{1,2})º? de ${MONTH}\\b`, 'i'),
  new RegExp(`\\b(?:em|todo|no m[eê]s de|todo m[eê]s de|de) ()${MONTH}\\b`, 'i'),
];
const EVERY_YEAR = /\b(?:todo ano|todos os anos|por ano|ao ano|cada ano|anualmente|anual|uma vez (?:por|ao) ano)\b/i;
const START = /^(?:(?:cadastrar|adicionar|anotar|registrar|criar|nova?) )?(?:despesa|conta|gasto) anual\b[:,]?/i;
// Contas que voltam todo ano. Fora desta lista, uma conta futura é só uma conta.
const YEARLY = /\b(?:ipva|iptu|licenciamento|seguro d[oae] \p{L}+|seguro residencial|(?:re)?matr[ií]cula(?: d[oae] \p{L}+)?|material escolar|anuidade(?: d[oae] \p{L}+)?|imposto de renda|irpf|crea|crm|oab|coren|alvar[aá])(?!\p{L})/iu;
// Sem o mês, só vale perguntar quando a frase fala de pagar: "ganho 36000 por ano" é renda.
const PAYS = /\b(?:pago|pagamos|pagar|custa|vem|tem)\b/i;
const FILLER = /\b(?:no valor de|reais|que vence|vence|vencimento|eu pago|pago|pagamos|pagar|gasto|custa|vem|tem)\b/gi;

function dateIn(text) {
  const match = DATES.map((pattern) => text.match(pattern)).find(Boolean);

  if (!match) {
    return null;
  }

  const month = /^\d+$/.test(match[2]) ? Number(match[2]) : monthNumber(match[2]);
  const day = match[1] ? Number(match[1]) : DEFAULT_DAY;

  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? { day, exact: Boolean(match[1]), month, text: match[0] } : null;
}

// "despesa anual IPVA 1800 em janeiro" ou "pago 900 de IPTU todo ano dia 10/02".
// Devolve null quando a frase não é sobre isso e `falta` quando falta algum dado.
function parseAnnualExpense(value) {
  const text = String(value || '').normalize('NFC').trim().replace(/[?!.]+$/g, '').replace(/\s+/g, ' ');
  const isExplicit = START.test(text);

  if (text.length > 120 || !(isExplicit || EVERY_YEAR.test(text))) {
    return null;
  }

  const body = text.replace(START, ' ');
  const date = dateIn(body);
  const withoutDate = date ? body.replace(date.text, ' ') : body;
  const money = withoutDate.match(new RegExp(MONEY_TEXT, 'i'))?.[0];
  const amount = money ? parsePositiveMoney(money) : null;
  const nome = cleanLabel((money ? withoutDate.replace(money, ' ') : withoutDate).replace(EVERY_YEAR, ' ').replace(FILLER, ' '));

  if (amount && /\p{L}{2}/u.test(nome) && (date || isExplicit || PAYS.test(text) || YEARLY.test(nome))) {
    return date ? { dia: date.day, exato: date.exact, mes: date.month, nome, valor: amount } : { falta: 'mes', nome, valor: amount };
  }

  if (isExplicit && !amount && /\p{L}{2}/u.test(nome)) {
    return { falta: 'valor', nome, ...(date ? { dia: date.day, exato: date.exact, mes: date.month } : {}) };
  }

  return isExplicit ? { falta: 'tudo' } : null;
}

// Resposta a "em que mês vence?": "janeiro", "dia 10 de fevereiro", "10/02" ou só "1".
function parseDueAnswer(value) {
  const text = String(value || '').normalize('NFC').trim().replace(/[?!.]+$/g, '');
  const month = /^(?:m[eê]s )?\d{1,2}$/i.test(text) ? Number(text.match(/\d+/)[0]) : null;

  if (month) {
    return month <= 12 ? { dia: DEFAULT_DAY, exato: false, mes: month } : null;
  }

  const date = text.split(/\s+/).length <= 6 && dateIn(`em ${text}`);

  return date ? { dia: date.day, exato: date.exact, mes: date.month } : null;
}

function nameMatches(text, name) {
  const plain = normalizeText(text);
  const words = normalizeText(name).split(/[^a-z0-9]+/).filter((word) => word.length >= 3);

  return (words.length > 0 && words.every((word) => plain.includes(word))) || sameMerchant(text, name);
}

// As parcelas do cartão já vêm marcadas. As do carnê aparecem pelo valor: 600 de um IPVA
// de 1.800 é a primeira de três.
function installmentsOf(expense, expectedCents) {
  const marked = Number(expense.parcelaTotal) || 1;
  const cents = toCents(expense.value);
  const guess = Math.round(expectedCents / cents);
  const closes = guess > 1 && guess <= MAX_INSTALLMENTS && Math.abs(guess * cents - expectedCents) <= expectedCents * 0.15;

  return marked > 1 || !closes ? marked : guess;
}

// Quanto do ano este gasto paga, ou null se ele é de outra coisa. O IPTU sai do banco como "Prefeitura":
// sem o nome certo, o valor precisa fechar.
function yearTotal(expense, { cents, nome }) {
  const parcelas = installmentsOf(expense, cents);
  const total = toCents(expense.value) * parcelas;

  if (nameMatches(expense.desc, nome)) {
    return total >= cents * 0.3 && total <= cents * 3 ? total : null;
  }

  const kind = billKind(expense.desc, nome);

  return kind && isWithin(total, cents) && parcelas <= Math.max(kind.parcelas || 1, Number(expense.parcelaTotal) || 1) ? total : null;
}

// Enquanto as parcelas de um ano não terminam, elas não são o pagamento do ano seguinte.
function planEnd(pagamento) {
  return pagamento?.parcelas > 1 ? addDaysIso(addMonthsIso(pagamento.data, pagamento.parcelas - 1), INSTALLMENT_SLACK_DAYS) : '';
}

// O próximo vencimento ainda não pago. Um mês depois de vencer sem pagamento, passa a valer o do ano seguinte.
function nextDue({ dia, mes, pagamento }, today) {
  const { year } = parseIso(today);
  const settledUntil = pagamento?.data ? addDaysIso(pagamento.data, PAID_EARLY_DAYS) : '';

  return [year - 1, year, year + 1, year + 2].map((value) => isoFrom(value, mes - 1, dia))
    .find((due) => due >= addDaysIso(today, -OVERDUE_DAYS) && due > settledUntil);
}

function isPaymentOf(expense, item, due) {
  const days = daysBetween(expense.date, due);

  return days >= -PAID_LATE_DAYS && days <= PAID_EARLY_DAYS && expense.date > planEnd(item.pagamento) && !isPendingChargeCommitment(expense) &&
    yearTotal(expense, item) !== null;
}

// "Prefeitura" de R$ 150 é a parcela do IPTU quando a primeira também foi de R$ 150.
function isPayeeOf(expense, { nome, pagamento }) {
  return nameMatches(expense.desc, nome) || (Boolean(billKind(expense.desc, nome)) && isWithin(toCents(expense.value), toCents(pagamento.valorParcela)));
}

function isInstallmentOf(expense, item) {
  const { pagamento } = item;

  if (expense.id === pagamento.gasto) {
    return true;
  }

  return pagamento.parcelaId
    ? expense.parcelaId === pagamento.parcelaId
    : expense.date > pagamento.data && expense.date <= planEnd(pagamento) && isPayeeOf(expense, item);
}

function sumCents(savings) {
  return savings.reduce((total, { cents }) => total + cents, 0);
}

function ownSavings(savings, { id }) {
  return savings.filter(({ destino, para }) => destino === 'anual' && para === id);
}

// Confere uma despesa com os gastos lançados: reconhece o pagamento, tira da reserva o que ele
// usou e devolve quando o gasto é apagado. Com os mesmos dados, rodar de novo não muda nada.
function settleAnnual(original, { expenses, from, savings, today }) {
  const item = { ...original };
  const changes = {};
  const exists = (id) => expenses.some((expense) => expense.id === id);
  const useId = ({ id }) => `pg_${item.id}_${id}`;
  let own = ownSavings(savings, item);

  own.filter(({ date, id, pagamento }) => pagamento && date >= from && !expenses.some((expense) => useId(expense) === id)).forEach((entry) => {
    changes[`economias/${entry.id}`] = null;
    own = own.filter((other) => other !== entry);
  });

  if (item.pagamento?.gasto && item.pagamento.data >= from && !exists(item.pagamento.gasto)) {
    Object.assign(item, { cents: toCents(item.pagamento.antes), pagamento: null });
  }

  const payment = expenses.find((expense) => isPaymentOf(expense, item, nextDue(item, today)));

  if (payment) {
    const parcelas = installmentsOf(payment, item.cents);
    const total = toCents(payment.value) * parcelas;

    Object.assign(item, {
      cents: total,
      pagamento: {
        antes: fromCents(item.cents), data: payment.date, gasto: payment.id, parcelaId: payment.parcelaId || null, parcelas,
        reserva: fromCents(Math.min(Math.max(sumCents(own), 0), total)), valorParcela: payment.value,
      },
    });
  }

  const { pagamento } = item;
  let reservedCents = pagamento?.gasto
    ? toCents(pagamento.reserva) + sumCents(own.filter((entry) => entry.pagamento && entry.date >= pagamento.data))
    : 0;
  let usedCents = 0;

  (reservedCents > 0 ? expenses.filter((expense) => isInstallmentOf(expense, item) && !own.some(({ id }) => id === useId(expense))) : [])
    .forEach((expense) => {
      const cents = Math.min(reservedCents, toCents(expense.value));

      if (cents > 0) {
        changes[`economias/${useId(expense)}`] = {
          criadoEm: expense.createdAt || `${expense.date}T12:00:00.000Z`, data: expense.date, destino: 'anual', pagamento: true, para: item.id,
          valor: -fromCents(cents),
        };
        own = [...own, { cents: -cents, date: expense.date, destino: 'anual', id: useId(expense), pagamento: true, para: item.id }];
        reservedCents -= cents;
        usedCents += cents;
      }
    });

  if (item.pagamento !== original.pagamento) {
    changes[`despesasAnuais/${item.id}/pagamento`] = item.pagamento;
    changes[`despesasAnuais/${item.id}/valor`] = fromCents(item.cents);
  }

  // O que falta das parcelas continua guardado para elas, não para o ano que vem.
  item.reservedCents = today <= planEnd(pagamento) ? Math.max(reservedCents, 0) : 0;

  return {
    changes,
    item,
    savings: [...savings.filter((entry) => !(entry.destino === 'anual' && entry.para === item.id)), ...own],
    settled: payment || usedCents ? { isNew: Boolean(payment), item, usedCents } : null,
  };
}

// Pagamento em carnê: o cartão já deixa as próximas parcelas lançadas.
function hasGuessedPlan({ pagamento }) {
  return pagamento?.parcelas > 1 && !pagamento.parcelaId;
}

// Parcelas do carnê que ainda vencem até o salário, sem o que a reserva cobre.
function installmentsDue(item, expenses, { payday, today }) {
  if (!hasGuessedPlan(item)) {
    return [];
  }

  const { nome, pagamento } = item;
  let reservedCents = item.reservedCents || 0;

  return Array.from({ length: pagamento.parcelas - 1 }, (_, index) => ({ date: addMonthsIso(pagamento.data, index + 1), number: index + 2 }))
    .filter(({ date }) => date < payday && date >= addDaysIso(today, -OVERDUE_DAYS) && !expenses.some((expense) =>
      isPayeeOf(expense, item) && Math.abs(daysBetween(expense.date, date)) <= HALF_MONTH_DAYS))
    .map(({ date, number }) => {
      const cents = toCents(pagamento.valorParcela);
      const covered = Math.min(reservedCents, cents);

      reservedCents -= covered;

      return { atrasada: date < today, cents: cents - covered, date, desc: `${nome} (${number} de ${pagamento.parcelas})`, tipo: 'anual' };
    });
}

// Quanto guardar em cada salário para ter o valor inteiro no vencimento.
function annualPlan(item, { savings, since, today }) {
  const own = ownSavings(savings, item);
  const balanceCents = Math.max(sumCents(own) - (item.reservedCents || 0), 0);
  const savedNow = Math.min(Math.max(sumCents(own.filter(({ date, pagamento }) => date >= since && !pagamento)), 0), balanceCents);
  const due = nextDue(item, today);
  const salaries = Math.max(monthsBetween(since, due) + Number(due.slice(8) >= since.slice(8)), 1);
  const missingBefore = Math.max(item.cents - (balanceCents - savedNow), 0);
  const monthlyCents = Math.min(Math.ceil(missingBefore / salaries / 100) * 100, missingBefore);

  return {
    balanceCents,
    due,
    missingCents: Math.max(monthlyCents - savedNow, 0),
    monthlyCents,
    overdue: due < today,
    remainingCents: Math.max(item.cents - balanceCents, 0),
    savedNow,
  };
}

module.exports = {
  EVERY_YEAR,
  YEARLY,
  annualPlan,
  dateIn,
  hasGuessedPlan,
  installmentsDue,
  isPaymentOf,
  nameMatches,
  nextDue,
  parseAnnualExpense,
  parseDueAnswer,
  settleAnnual,
};
