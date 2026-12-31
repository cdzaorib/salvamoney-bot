'use strict';

const { createTransactionStore, splitExpensesByPaymentStatus } = require('../services/transaction-store');
const { DEFAULT_GROUP, normalizeAccessTag } = require('../services/user-service');
const { joinNames } = require('./finance-utils');
const { normalizeText } = require('./text-utils');

const MAX_PENDING_NAMES = 4;
const EXPENSE_QUERY_REQUIRED_MESSAGE = 'Para isso você precisa estar na sua conta. Envie *entrar* para voltar ou *criar conta* para começar.';

const CATEGORY_ALIASES = [{
  category: 'Alimentação',
  terms: [
    'alimentacao',
    'comida',
    'delivery',
    'ifood',
    'jantar',
    'lanche',
    'mercado',
    'padaria',
    'restaurante',
    'supermercado',
  ],
}, {
  category: 'Transporte',
  terms: [
    '99',
    'combustivel',
    'gasolina',
    'onibus',
    'taxi',
    'transporte',
    'uber',
  ],
}, {
  category: 'Academia',
  terms: ['academia', 'gym', 'musculacao', 'pilates'],
}, {
  category: 'Roupas',
  terms: ['roupa', 'roupas', 'sapato', 'tenis', 'vestuario'],
}, {
  category: 'Lazer',
  terms: ['bar', 'cinema', 'jogo', 'lazer', 'netflix', 'show'],
}, {
  category: 'Saúde',
  terms: ['consulta', 'farmacia', 'medico', 'remedio', 'saude'],
}, {
  category: 'Moradia',
  terms: ['aluguel', 'casa', 'condominio', 'internet', 'luz', 'moradia'],
}];

function normalizedCommand(value) {
  return normalizeText(value).trim().replace(/[?!.]+$/g, '').replace(/\s+/g, ' ');
}

function formatMoney(value) {
  return `R$ ${Number(value || 0).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function dateFromParts(dateUtils, date) {
  const parts = dateUtils.dateParts(date);

  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), 12));
}

function addDays(date, amount) {
  const next = new Date(date);

  next.setUTCDate(next.getUTCDate() + amount);

  return next;
}

function monthDateForOffset(dateUtils, offset) {
  const today = dateFromParts(dateUtils);

  return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, 15, 12));
}

function isoDate(dateUtils, date) {
  return dateUtils.todayIso(date);
}

function weekRange(dateUtils) {
  const today = dateFromParts(dateUtils);
  const daysSinceMonday = (today.getUTCDay() + 6) % 7;
  const start = addDays(today, -daysSinceMonday);

  return {
    end: today,
    endIso: isoDate(dateUtils, today),
    start,
    startIso: isoDate(dateUtils, start),
  };
}

const MONTH_NAMES = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const MONTH_LABELS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const NAMED_MONTH = new RegExp(`\\b(?:(?:em|de|no mes de|do mes de|mes de) )?(${MONTH_NAMES.join('|')})(?: de (20\\d{2}))?\\b`);

function periodDetails(type, dateUtils, named = null) {
  const today = dateFromParts(dateUtils);

  // "Em setembro": o mês com esse nome que já chegou. Sem o ano, um mês que ainda não veio é o do ano passado.
  if (type === 'named_month') {
    const year = named.year || (named.month > today.getUTCMonth() ? today.getUTCFullYear() - 1 : today.getUTCFullYear());

    return {
      dateFilter: () => true,
      datesToRead: [new Date(Date.UTC(year, named.month, 15, 12))],
      label: `em ${MONTH_LABELS[named.month]}${year === today.getUTCFullYear() ? '' : ` de ${year}`}`,
    };
  }

  if (type === 'today') {
    const todayIso = isoDate(dateUtils, today);

    return {
      dateFilter: (expense) => expense.date === todayIso,
      datesToRead: [today],
      label: 'hoje',
    };
  }

  if (type === 'yesterday') {
    const yesterday = addDays(today, -1);
    const yesterdayIso = isoDate(dateUtils, yesterday);

    return {
      dateFilter: (expense) => expense.date === yesterdayIso,
      datesToRead: [yesterday],
      label: 'ontem',
    };
  }

  if (type === 'week') {
    const range = weekRange(dateUtils);
    const datesToRead = [range.start];

    if (dateUtils.monthKey(range.start) !== dateUtils.monthKey(range.end)) {
      datesToRead.push(range.end);
    }

    return {
      dateFilter: (expense) => {
        const date = String(expense.date || '');

        return date >= range.startIso && date <= range.endIso;
      },
      datesToRead,
      label: 'nesta semana',
    };
  }

  if (type === 'previous_month') {
    return {
      dateFilter: () => true,
      datesToRead: [monthDateForOffset(dateUtils, -1)],
      label: 'no mês passado',
    };
  }

  return {
    dateFilter: () => true,
    datesToRead: [today],
    label: 'neste mês',
  };
}

function detectPeriod(command) {
  const periods = [{
    pattern: /\bmes passado\b/g,
    type: 'previous_month',
  }, {
    pattern: /\b(essa|esta)\s+semana\b/g,
    type: 'week',
  }, {
    pattern: /\bontem\b/g,
    type: 'yesterday',
  }, {
    pattern: /\bhoje\b/g,
    type: 'today',
  }, {
    pattern: /\b(esse|este)\s+mes\b/g,
    type: 'current_month',
  }];

  const [said, monthName, year] = command.match(NAMED_MONTH) || [];

  if (monthName) {
    return {
      commandWithoutPeriod: command.replace(said, ' ').replace(/\s+/g, ' ').trim(),
      explicit: true,
      named: { month: MONTH_NAMES.indexOf(monthName), year: year ? Number(year) : null },
      type: 'named_month',
    };
  }

  for (const period of periods) {
    if (period.pattern.test(command)) {
      return {
        commandWithoutPeriod: command.replace(period.pattern, ' ').replace(/\s+/g, ' ').trim(),
        explicit: true,
        type: period.type,
      };
    }
  }

  return {
    commandWithoutPeriod: command,
    explicit: false,
    type: 'current_month',
  };
}

function cleanQuery(value) {
  let query = String(value || '')
    .replace(/^quanto\s+(eu\s+)?gastei\b/, ' ')
    .replace(/^gastos?\b/, ' ')
    .replace(/^total\b/, ' ')
    // "No total", "ao todo", "até agora" pedem a soma de tudo: não são o nome de um gasto.
    .replace(/\b(?:no total|ao todo|no geral|em tudo|tudo|total|ate agora|ate hoje|ate o momento|ja)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  for (let index = 0; index < 4; index++) {
    query = query
      .replace(/^(com|de|do|da|dos|das|em|no|na|o|a)\s+/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  return query;
}

function looksLikeExpenseQuery(command) {
  return /^quanto\s+(eu\s+)?gastei\b/.test(command) ||
    /^gastos\s+(com|de|do|da)\b/.test(command) ||
    /^total\s+(de|do|da)\b/.test(command);
}

function resolveCategory(query) {
  const normalized = normalizeText(query);

  return CATEGORY_ALIASES.find(({ terms }) =>
    terms.some((term) => new RegExp(`(^|\\W)${term}(\\W|$)`).test(normalized))
  )?.category || null;
}

function displayFilter(query, category) {
  if (!query) {
    return '';
  }

  const normalizedQuery = normalizeText(query);

  if (!category || normalizedQuery === normalizeText(category)) {
    return category || query;
  }

  return `${query}/${String(category).toLowerCase()}`;
}

function parseExpenseQueryCommand(text) {
  const command = normalizedCommand(text);

  if (!looksLikeExpenseQuery(command)) {
    return null;
  }

  const period = detectPeriod(command);
  const query = cleanQuery(period.commandWithoutPeriod);

  if (!query && !period.explicit) {
    return null;
  }

  const category = query ? resolveCategory(query) : null;

  return {
    category,
    periodNamed: period.named || null,
    periodType: period.type,
    query,
  };
}

function descriptionMatches(expense, query) {
  if (!query) {
    return true;
  }

  const description = normalizeText(expense.desc || '');
  const words = normalizeText(query)
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word.length >= 2);

  return words.length > 0 && words.every((word) => description.includes(word));
}

function categoryMatches(expense, category) {
  if (!category) {
    return false;
  }

  return normalizeText(expense.cat || 'Outros') === normalizeText(category);
}

function filterExpenses(expenses, query) {
  if (!query.query && !query.category) {
    return expenses;
  }

  return expenses.filter((expense) =>
    categoryMatches(expense, query.category) || descriptionMatches(expense, query.query)
  );
}

function formatExpenseDate(date) {
  const match = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);

  return match ? `${match[3]}/${match[2]}` : '--/--';
}

const totalOf = (expenses) => Math.round(expenses.reduce((amount, { value }) => amount + Number(value || 0), 0) * 100) / 100;

function expenseLine(expense, index) {
  return `${index + 1}. ${expense.desc || 'Gasto'} - ${formatMoney(expense.value)} - ${formatExpenseDate(expense.date)}`;
}

function querySuccessMessage({ expenses, filterLabel, periodLabel, total }) {
  const target = filterLabel ? ` com ${filterLabel}` : '';
  const biggest = [...expenses]
    .sort((a, b) => Number(b.value || 0) - Number(a.value || 0))
    .slice(0, 5);

  const head = `Você gastou ${formatMoney(total)}${target} ${periodLabel}.`;

  // Um gasto só cabe na mesma frase. Com vários, a lista mostra os maiores.
  if (expenses.length === 1) {
    return `${head} Foi um gasto só: ${biggest[0].desc || 'Gasto'}${/^(?:hoje|ontem)$/.test(periodLabel) ? '' : `, em ${formatExpenseDate(biggest[0].date)}`}.`;
  }

  return [
    head,
    '',
    expenses.length > biggest.length ? `Foram ${expenses.length} gastos. Os maiores:` : `Foram ${expenses.length} gastos:`,
    ...biggest.map(expenseLine),
  ].join('\n');
}

function queryEmptyMessage({ filterLabel, periodLabel }) {
  const target = filterLabel ? ` com ${filterLabel}` : '';

  return `Não encontrei gastos${target} ${periodLabel}.`;
}

// A parte de uma conta dividida que a pessoa aceitou e ainda não pagou não é dinheiro gasto: fica fora do total e aparece à parte.
function pendingLine(pending) {
  const names = [...new Set(pending.map(({ desc }) => desc || 'Conta dividida'))];
  const shown = names.length > MAX_PENDING_NAMES ? [...names.slice(0, MAX_PENDING_NAMES - 1), `mais ${names.length - MAX_PENDING_NAMES + 1}`] : names;

  return `Ainda falta pagar ${formatMoney(totalOf(pending))} de ${pending.length === 1 ? 'uma conta dividida' : 'contas divididas'}: ${joinNames(shown)}.`;
}

function createExpenseQueryService({
  dateUtils,
  db,
  firebaseOps,
  transactionStore: providedTransactionStore,
}) {
  const { get, ref } = firebaseOps;
  const transactionStore = providedTransactionStore || createTransactionStore({
    db,
    firebaseOps: { get, ref },
    monthKey: dateUtils.monthKey,
  });

  function hasValidAccessSession(session) {
    const tag = normalizeAccessTag(session?.tag || session?.user);

    return Boolean(tag && session?.group === DEFAULT_GROUP && session?.user === tag);
  }

  async function listExpensesForPeriod(session, period, named = null) {
    const details = periodDetails(period, dateUtils, named);
    const seenMonths = new Set();
    const expenses = [];

    for (const date of details.datesToRead) {
      const key = dateUtils.monthKey(date);

      if (seenMonths.has(key)) {
        continue;
      }

      seenMonths.add(key);
      expenses.push(...await transactionStore.listMonthlyExpensesWithIds({
        date,
        group: DEFAULT_GROUP,
        user: session.user,
      }));
    }

    return {
      expenses: expenses.filter(details.dateFilter),
      label: details.label,
    };
  }

  async function processarConsultaGastos(session, text) {
    const query = parseExpenseQueryCommand(text);

    if (!query) {
      return null;
    }

    if (!hasValidAccessSession(session)) {
      return EXPENSE_QUERY_REQUIRED_MESSAGE;
    }

    const { expenses, label: periodLabel } = await listExpensesForPeriod(session, query.periodType, query.periodNamed);
    const { paidExpenses, pendingCommitments } = splitExpensesByPaymentStatus(filterExpenses(expenses, query));
    const filterLabel = displayFilter(query.query, query.category);
    const answer = paidExpenses.length
      ? querySuccessMessage({ expenses: paidExpenses, filterLabel, periodLabel, total: totalOf(paidExpenses) })
      : queryEmptyMessage({ filterLabel, periodLabel });

    return pendingCommitments.length ? `${answer}\n${paidExpenses.length > 1 ? '\n' : ''}${pendingLine(pendingCommitments)}` : answer;
  }

  return {
    processarConsultaGastos,
  };
}

module.exports = {
  EXPENSE_QUERY_REQUIRED_MESSAGE,
  createExpenseQueryService,
  parseExpenseQueryCommand,
};
