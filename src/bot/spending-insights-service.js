'use strict';

const { splitExpensesByPaymentStatus } = require('../services/transaction-store');
const { DEFAULT_GROUP } = require('../services/user-service');
const { CATEGORIAS_VALIDAS, getCategoryLabel, normalizeCustomCategories } = require('./categories');
const { MESES } = require('./date-utils');
const { normalizedCommand, toCents } = require('./finance-utils');
const { findMerchant, resolveSubcategory, subcategoriesOf } = require('./merchants');
const {
  buildBreakdown,
  categoryMessage,
  comparisonMessage,
  detectRecurring,
  monthMessage,
  placesMessage,
  projectMonth,
  recurringMessage,
  significantWords,
  subcategoryMessage,
  topPlacesMessage,
} = require('./spending-insights');
const { normalizeText } = require('./text-utils');
const { sessionTag } = require('./user-data');

const CATEGORY_ALIASES = {
  Academia: ['academia'],
  Alimentação: ['alimentacao', 'comida', 'comer', 'alimentos'],
  Educação: ['educacao', 'estudo', 'estudos'],
  Lazer: ['lazer', 'diversao', 'entretenimento'],
  Moradia: ['moradia', 'casa'],
  Outros: ['outros', 'outras coisas'],
  Roupas: ['roupa', 'roupas', 'vestuario'],
  Saúde: ['saude'],
  Transporte: ['transporte', 'locomocao', 'deslocamento'],
};
const MONTH_NAMES = MESES.map((name) => normalizeText(name));
const MONTH_PATTERN = new RegExp(`\\b(?:(?:do|no|em|de)\\s+)?(?:mes\\s+de\\s+)?(${MONTH_NAMES.join('|')})\\b`);
const PREVIOUS_PATTERN = /\b(?:(?:do|no|de|em)\s+)?(?:mes passado|mes anterior|ultimo mes)\b/;
const CURRENT_PATTERN = /\b(?:deste|desse|neste|nesse|esse|este|do|no)\s+mes(?:\s+atual)?\b/;
const SHORT_PERIOD_PATTERN = /\b(hoje|ontem|semana|anteontem)\b/;

function stripLeadingWords(text) {
  let query = String(text || '').trim();

  for (let index = 0; index < 4; index++) {
    query = query.replace(/^(com|de|do|da|dos|das|em|no|na|nos|nas|o|a|os|as|meus|minhas|meu|minha)\s+/, '').trim();
  }

  return query;
}

// Separa o período ("mês passado", "novembro") do restante do comando.
function extractPeriod(command) {
  let rest = command;
  let period = { type: 'current' };
  const month = rest.match(MONTH_PATTERN);

  if (PREVIOUS_PATTERN.test(rest)) {
    period = { type: 'previous' };
    rest = rest.replace(PREVIOUS_PATTERN, ' ');
  } else if (month) {
    period = { month: MONTH_NAMES.indexOf(month[1]) + 1, type: 'named' };
    rest = rest.replace(MONTH_PATTERN, ' ');
  } else if (CURRENT_PATTERN.test(rest)) {
    rest = rest.replace(CURRENT_PATTERN, ' ');
  }

  return { period, rest: rest.replace(/\s+/g, ' ').trim() };
}

function parseInsightCommand(text) {
  const command = normalizedCommand(text);

  if (!command || SHORT_PERIOD_PATTERN.test(command)) {
    return null;
  }

  if (/^(quais sao |quais |ver |listar )?(as )?(minhas |meus )?(assinaturas|gastos recorrentes|contas recorrentes|recorrentes)$/.test(command) ||
    /^quanto (eu )?(gasto|pago|gastei) (com|de|em) assinaturas?$/.test(command)) {
    return { action: 'recurring' };
  }

  const { period, rest } = extractPeriod(command);
  let match;

  if (/^(comparar|compara|comparacao|comparativo)( (os )?(meses|gastos|meus gastos))?( com| o| ao)?$/.test(rest) ||
    /^(gastei|estou gastando|to gastando) mais (que|do que)( o| no)?$/.test(rest) ||
    /^como (estou|to) (em relacao|comparado) (ao|a|com)?$/.test(rest)) {
    return { action: 'compare', period: period.type === 'previous' ? { type: 'current' } : period };
  }

  if (/^raio[ -]?x$|^raio[ -]?x (do|de|dos|da) (mes|gastos|meus gastos|minhas financas)$/.test(rest) ||
    /^(para|pra) onde (foi|vai|esta indo|ta indo) (o )?meu dinheiro$/.test(rest) ||
    /^onde (eu )?(mais )?(gastei|gasto|estou gastando|to gastando|ando gastando)( mais)?$/.test(rest) ||
    /^com (o )?que (eu )?(mais )?(gastei|gasto|estou gastando|to gastando)( mais)?$/.test(rest) ||
    /^(analise|analisar|analisa)( detalhada)? (os |dos |de )?(meus )?gastos$/.test(rest) ||
    /^(detalhar|detalha|detalhe|detalhes|detalhamento)( (os |dos |de )?(meus )?gastos| (o |do )?mes)?$/.test(rest) ||
    /^(meus )?gastos (detalhados|por subcategoria)$/.test(rest)) {
    return { action: 'month', period };
  }

  if (/^(onde (eu )?mais compro|gastos por (estabelecimento|loja|lugar)|(top|maiores|principais) (estabelecimentos|lojas|lugares)|em quais lugares (eu )?(mais )?gasto)$/.test(rest)) {
    return { action: 'places', period };
  }

  match = rest.match(/^(?:detalhar|detalha|detalhe|detalhes|detalhamento|abrir|abre)\s+(.+)$/) ||
    rest.match(/^raio[ -]?x\s+(?:de|da|do|em|dos|das)\s+(.+)$/);

  if (match) {
    return { action: 'target', explicit: true, period, query: stripLeadingWords(match[1]) };
  }

  match = rest.match(/^quanto (?:eu )?(?:gastei|gasto|tenho gastado|estou gastando|to gastando)\s+(?:com|de|em|no|na|nos|nas)\s+(.+)$/) ||
    rest.match(/^(?:meus )?gastos\s+(?:com|de|em|no|na)\s+(.+)$/);

  if (match) {
    return { action: 'target', explicit: false, period, query: stripLeadingWords(match[1]) };
  }

  return null;
}

function resolveCategory(query, customCategories = []) {
  const normalized = normalizeText(query).trim();

  for (const [category, aliases] of Object.entries(CATEGORY_ALIASES)) {
    if (normalizeText(category) === normalized || aliases.includes(normalized)) {
      return category;
    }
  }

  const base = CATEGORIAS_VALIDAS.map(getCategoryLabel).find((label) => normalizeText(label) === normalized);

  if (base) {
    return base;
  }

  return normalizeCustomCategories(customCategories)
    .find((category) => !category.regra && normalizeText(category.nome) === normalized)?.nome || null;
}

function resolveMerchants(query) {
  const parts = String(query || '').split(/\s*(?:,|\/|\+|\be\b|\bou\b)\s*/).map((part) => part.trim()).filter(Boolean);
  const names = [];

  for (const part of parts) {
    const normalized = normalizeText(part);
    const found = findMerchant(normalized, { includeWeak: false });

    // O trecho precisa ser o próprio estabelecimento, sem palavras extras.
    if (!found?.nome || found.tamanho !== normalized.length) {
      return null;
    }

    names.push(found.nome);
  }

  return names.length ? [...new Set(names)] : null;
}

// Alvo do detalhamento: categoria, estabelecimento(s) ou subcategoria.
function resolveTarget(query, customCategories = []) {
  if (!query) {
    return null;
  }

  const category = resolveCategory(query, customCategories);

  if (category) {
    return { category, type: 'category' };
  }

  const merchants = resolveMerchants(query);

  if (merchants) {
    return { names: merchants, type: 'places' };
  }

  const sub = resolveSubcategory(query);

  if (sub) {
    const exactName = normalizeText(sub.sub) === normalizeText(query).trim();

    if (exactName || significantWords(query).length === 1) {
      return { category: sub.categoria, sub: sub.sub, type: 'sub' };
    }
  }

  return null;
}

function createSpendingInsightsService({
  dateUtils,
  expenseService,
  now = () => new Date(),
  transactionStore,
  userData,
}) {
  function monthInfo(period) {
    const parts = dateUtils.dateParts(now());
    const year = Number(parts.year);
    const month = Number(parts.month);
    const day = Number(parts.day);
    let targetYear = year;
    let targetMonth = month;

    if (period?.type === 'previous') {
      targetMonth -= 1;
    } else if (period?.type === 'named') {
      targetMonth = period.month;

      // Mês nomeado no futuro refere-se ao ano anterior.
      if (targetMonth > month) {
        targetYear -= 1;
      }
    }

    const target = new Date(Date.UTC(targetYear, targetMonth - 1, 15, 12));
    const previous = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() - 1, 15, 12));
    const current = target.getUTCFullYear() === year && target.getUTCMonth() + 1 === month;
    const daysInMonth = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    const daysInPrevious = new Date(Date.UTC(previous.getUTCFullYear(), previous.getUTCMonth() + 1, 0)).getUTCDate();
    const cutoffDay = current ? day : null;
    const previousCutoff = cutoffDay
      ? `${previous.getUTCFullYear()}-${String(previous.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(cutoffDay, daysInPrevious)).padStart(2, '0')}`
      : null;

    return {
      current,
      cutoffDay,
      date: target,
      dayOfMonth: current ? day : daysInMonth,
      daysInMonth,
      label: MESES[target.getUTCMonth()].toLowerCase(),
      previousCutoff,
      previousDate: previous,
      previousLabel: MESES[previous.getUTCMonth()].toLowerCase(),
    };
  }

  async function loadMonth(tag, date, cutoffIso = null) {
    const all = await transactionStore.listMonthlyExpensesWithIds({ date, group: DEFAULT_GROUP, user: tag });
    const { paidExpenses, pendingCommitments } = splitExpensesByPaymentStatus(all);
    const paid = cutoffIso
      ? paidExpenses.filter((expense) => !expense.date || String(expense.date).slice(0, 10) <= cutoffIso)
      : paidExpenses;

    return {
      expenses: paid,
      pendingCents: pendingCommitments.reduce((sum, expense) => sum + toCents(expense.value), 0),
    };
  }

  async function loadPeriod(tag, period) {
    const info = monthInfo(period);
    const [currentMonth, previousMonth] = await Promise.all([
      loadMonth(tag, info.date),
      loadMonth(tag, info.previousDate, info.previousCutoff),
    ]);

    return {
      breakdown: buildBreakdown(currentMonth.expenses),
      expenses: currentMonth.expenses,
      info,
      pendingCents: currentMonth.pendingCents,
      previousBreakdown: buildBreakdown(previousMonth.expenses),
    };
  }

  // Retrato do mês usado por outros serviços (saudação, plano do salário, IA).
  async function snapshot(tag, period = { type: 'current' }) {
    const data = await loadPeriod(tag, period);

    return {
      ...data,
      projectionCents: data.info.current
        ? projectMonth(data.expenses, { dayOfMonth: data.info.dayOfMonth, daysInMonth: data.info.daysInMonth })
        : null,
    };
  }

  // Retrato de um intervalo de dias (AAAA-MM-DD), que pode cruzar a virada do mês.
  async function rangeBreakdown(tag, startIso, endIso) {
    const valid = /^\d{4}-\d{2}-\d{2}$/;

    if (!valid.test(String(startIso)) || !valid.test(String(endIso)) || startIso > endIso) {
      return null;
    }

    const dates = [];
    let year = Number(startIso.slice(0, 4));
    let month = Number(startIso.slice(5, 7));
    const lastKey = endIso.slice(0, 7);

    while (dates.length < 3) {
      dates.push(new Date(Date.UTC(year, month - 1, 15, 12)));

      if (`${year}-${String(month).padStart(2, '0')}` >= lastKey) {
        break;
      }

      month += 1;

      if (month > 12) {
        month = 1;
        year += 1;
      }
    }

    const months = await Promise.all(dates.map((date) => loadMonth(tag, date)));

    return buildBreakdown(months.flatMap((item) => item.expenses).filter((expense) => {
      const day = String(expense.date || '').slice(0, 10);

      return day >= startIso && day <= endIso;
    }));
  }

  async function recurring(tag) {
    const parts = dateUtils.dateParts(now());
    const dates = [2, 1, 0].map((offset) => new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1 - offset, 15, 12)));
    const months = await Promise.all(dates.map((date) => loadMonth(tag, date)));
    const fixed = Object.values((await userData.readChild(tag, 'fixos')) || {})
      .filter((item) => item && Number(item.value) > 0);

    return {
      fixed,
      installments: months[2].expenses.filter((expense) => expense.parcelaId),
      recurring: detectRecurring(months.map((month) => month.expenses)),
    };
  }

  async function process(session, text) {
    const command = parseInsightCommand(text);

    if (!command) {
      return null;
    }

    const tag = sessionTag(session);

    if (command.action === 'recurring') {
      return recurringMessage(await recurring(tag));
    }

    let target = null;

    if (command.action === 'target') {
      const customCategories = expenseService?.getCategoriasPersonalizadas
        ? await expenseService.getCategoriasPersonalizadas({ group: DEFAULT_GROUP, user: tag })
        : [];

      target = resolveTarget(command.query, customCategories);

      if (!target) {
        // "quanto gastei com presente da mãe" segue para a busca por descrição.
        return command.explicit
          ? [
            `Não reconheci "${command.query}" como categoria, subcategoria ou estabelecimento.`,
            'Exemplos: _detalhar alimentação_ · _detalhar delivery_ · _detalhar ifood e 99food_ · _raio-x_',
          ].join('\n')
          : null;
      }
    }

    const data = await snapshot(tag, command.period);
    const { breakdown, info, previousBreakdown } = data;
    const common = {
      breakdown,
      cutoffDay: info.cutoffDay,
      monthLabel: info.label,
      previousBreakdown,
      previousLabel: info.previousLabel,
    };

    if (command.action === 'compare') {
      return comparisonMessage(common);
    }

    if (command.action === 'places') {
      return topPlacesMessage(common);
    }

    if (command.action === 'month') {
      const profile = await userData.readChild(tag, 'perfilFinanceiro');
      const budget = Number(profile?.orcamentoMensal) > 0 && info.current ? Number(profile.orcamentoMensal) : null;

      return monthMessage({
        ...common,
        budget,
        daysInMonth: info.daysInMonth,
        pendingCents: data.pendingCents,
        projectionCents: data.projectionCents,
      });
    }

    if (target.type === 'category') {
      return categoryMessage({ ...common, category: target.category });
    }

    if (target.type === 'places') {
      return placesMessage({ ...common, names: target.names });
    }

    return subcategoryMessage({ ...common, category: target.category, sub: target.sub });
  }

  return {
    process,
    rangeBreakdown,
    recurring,
    snapshot,
  };
}

module.exports = {
  createSpendingInsightsService,
  parseInsightCommand,
  resolveCategory,
  resolveTarget,
  subcategoriesOf,
};
