'use strict';

const { isPendingChargeCommitment } = require('../services/transaction-store');
const { addMonthsIso, daysInMonth } = require('./card-cycle');
const { validCategories } = require('./categories');
const { MESES } = require('./date-utils');
const { normalizedCommand, toCents } = require('./finance-utils');
const { findMerchant, resolveSubcategory } = require('./merchants');
const {
  buildBreakdown,
  categoryMessage,
  comparisonMessage,
  monthMessage,
  placesMessage,
  projectMonth,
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

  match = rest.match(/^(?:detalhar|detalha|detalhe|detalhes|detalhamento)\s+(.+)$/) ||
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

  return validCategories(customCategories).find((name) => normalizeText(name) === normalized) || null;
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

function hasTarget({ categories, places }, { category, names, sub, type }) {
  if (type === 'places') {
    return places.some(({ nome }) => names.includes(nome));
  }

  const found = categories.find(({ nome }) => normalizeText(nome) === normalizeText(category));

  return Boolean(found && (type === 'category' || found.subs.some(({ nome }) => nome === sub)));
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

function createSpendingInsightsService({ dateUtils, financeData, now = () => new Date() }) {
  // O mês pedido e o anterior. No mês atual, os dois vão até o dia de hoje, para a comparação ser justa.
  function monthInfo({ month: named, type }) {
    const today = dateUtils.todayIso(now());
    const current = `${today.slice(0, 7)}-01`;
    const asked = `${today.slice(0, 5)}${String(named).padStart(2, '0')}-01`;
    // Mês que ainda não chegou é o do ano passado.
    const month = type === 'previous' ? addMonthsIso(current, -1) : type !== 'named' ? current : asked > current ? addMonthsIso(asked, -12) : asked;
    const previous = addMonthsIso(month, -1);
    const isCurrent = month === current;
    const lastDay = (iso) => daysInMonth(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1);
    const day = isCurrent ? Number(today.slice(8)) : lastDay(month);
    const dayIn = (iso, wanted) => `${iso.slice(0, 7)}-${String(Math.min(wanted, lastDay(iso))).padStart(2, '0')}`;
    const label = (iso) => MESES[Number(iso.slice(5, 7)) - 1].toLowerCase();

    return {
      current: isCurrent, cutoffDay: isCurrent ? day : null, dayOfMonth: day, daysInMonth: lastDay(month), from: month, label: label(month),
      previousFrom: previous, previousLabel: label(previous), previousTo: dayIn(previous, isCurrent ? day : 31), to: dayIn(month, day),
    };
  }

  // Lançamento antigo pode não ter data: ele conta no mês em que está guardado.
  async function loadMonth(tag, from, to) {
    const all = await financeData.listExpenses(tag, { from, to });
    const isPaid = (expense) => !isPendingChargeCommitment(expense) && !(String(expense.date || '').slice(0, 10) > to);

    return { expenses: all.filter(isPaid), laterCents: all.filter((expense) => !isPaid(expense)).reduce((sum, { value }) => sum + toCents(value), 0) };
  }

  async function snapshot(tag, period = { type: 'current' }) {
    const info = monthInfo(period);
    const [month, previous] = await Promise.all([loadMonth(tag, info.from, info.to), loadMonth(tag, info.previousFrom, info.previousTo)]);

    return {
      breakdown: buildBreakdown(month.expenses),
      info,
      pendingCents: month.laterCents,
      previousBreakdown: buildBreakdown(previous.expenses),
      projectionCents: info.current ? projectMonth(month.expenses, info) : null,
    };
  }

  async function process(session, text) {
    const command = parseInsightCommand(text);

    if (!command) {
      return null;
    }

    const tag = sessionTag(session);
    const target = command.action === 'target' ? resolveTarget(command.query, await financeData.read(tag, 'categorias')) : null;

    if (command.action === 'target' && !target) {
      // "quanto gastei com presente da mãe" segue para a busca por descrição.
      return command.explicit
        ? [
          `Não reconheci "${command.query}" como categoria, tipo de gasto ou lugar.`,
          'Exemplos: *detalhar alimentação* · *detalhar delivery* · *detalhar ifood e 99food* · *raio-x*',
        ].join('\n')
        : null;
    }

    const data = await snapshot(tag, command.period);
    const { breakdown, info, previousBreakdown } = data;
    const common = { breakdown, cutoffDay: info.cutoffDay, monthLabel: info.label, previousBreakdown, previousLabel: info.previousLabel };

    // Uma palavra que não apareceu no catálogo ainda pode estar escrita em algum gasto.
    if (target && !command.explicit && !hasTarget(breakdown, target)) {
      return null;
    }

    if (command.action === 'compare') {
      return comparisonMessage(common);
    }

    if (command.action === 'places') {
      return topPlacesMessage(common);
    }

    if (command.action === 'month') {
      const profile = await financeData.read(tag, 'perfilFinanceiro');
      const budget = Number(profile?.orcamentoMensal) > 0 && info.current ? Number(profile.orcamentoMensal) : null;

      return monthMessage({ ...common, budget, daysInMonth: info.daysInMonth, pendingCents: data.pendingCents, projectionCents: data.projectionCents });
    }

    if (target.type === 'category') {
      return categoryMessage({ ...common, category: target.category });
    }

    return target.type === 'places' ? placesMessage({ ...common, names: target.names }) : subcategoryMessage({ ...common, category: target.category, sub: target.sub });
  }

  return { process, snapshot };
}

module.exports = {
  createSpendingInsightsService,
  parseInsightCommand,
  resolveTarget,
};
