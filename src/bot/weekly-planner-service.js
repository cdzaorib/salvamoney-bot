'use strict';

const { createTransactionStore, onlyPaid } = require('../services/transaction-store');
const { DEFAULT_GROUP, normalizeAccessTag } = require('../services/user-service');
const { fromCents } = require('./finance-utils');
const { goalGapCents, headline } = require('./free-balance-service');
const { monthGoal } = require('./month-goal');
const { rewriteWithAi } = require('./reply-check');
const { normalizeText } = require('./text-utils');

const WEEKLY_PLANNER_REQUIRED_MESSAGE = 'Para isso você precisa estar na sua conta. Envie *entrar* para voltar ou *criar conta* para começar.';
const WEEKLY_PLANNER_COMMANDS = new Set([
  'monte meu plano da semana',
  'plano da semana',
  'como economizar ate domingo',
  'me faca um plano ate o cartao vencer',
  'plano para bater minha meta',
  'me ajude a bater minha meta',
  'o que posso gastar essa semana',
  'quanto posso gastar por dia',
]);

function normalizedCommand(value) {
  return normalizeText(value).trim().replace(/[?!.]+$/g, '').replace(/\s+/g, ' ');
}

function isWeeklyPlannerCommand(value) {
  return WEEKLY_PLANNER_COMMANDS.has(normalizedCommand(value));
}

function roundMoney(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function formatMoney(value) {
  return `R$ ${Number(value || 0).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function validPositiveNumber(value) {
  const number = Number(value);

  return Number.isFinite(number) && number > 0 ? number : null;
}

function categoryName(expense) {
  const category = String(expense?.cat || '').trim();

  return category || 'Outros';
}

function summarizeCategories(expenses) {
  const totals = {};

  expenses.forEach((expense) => {
    const value = Number(expense?.value || 0);

    if (!Number.isFinite(value)) {
      return;
    }

    const category = categoryName(expense);

    totals[category] = (totals[category] || 0) + value;
  });

  return Object.entries(totals)
    .map(([categoria, total]) => ({
      categoria,
      total: roundMoney(total),
    }))
    .sort((a, b) => b.total - a.total || a.categoria.localeCompare(b.categoria));
}

function dateMetrics(dateUtils, date) {
  const parts = dateUtils.dateParts(date);
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const localCalendarDate = new Date(Date.UTC(year, month - 1, day, 12));
  const weekDay = localCalendarDate.getUTCDay();
  const lastDayOfMonth = new Date(Date.UTC(year, month, 0, 12)).getUTCDate();

  return {
    diasAteDomingo: (7 - weekDay) % 7 + 1,
    diasRestantesMes: lastDayOfMonth - day + 1,
  };
}

function activeGoal(goal) {
  if (!goal || goal.ativo === false) {
    return null;
  }

  return validPositiveNumber(goal.valorMeta);
}

function normalizeActiveAlerts(alerts) {
  return Object.values(alerts || {})
    .filter((alert) => alert && alert.ativo !== false)
    .map((alert) => ({
      categoria: alert.tipo === 'categoria' ? alert.categoria || null : null,
      limite: validPositiveNumber(alert.limite),
      tipo: alert.tipo || 'categoria',
    }))
    .filter((alert) => alert.limite);
}

function monthlySpendingLimit({ orcamentoMensal, rendaMensal, valorMeta }) {
  const limits = [];

  if (orcamentoMensal) {
    limits.push(orcamentoMensal);
  }

  if (rendaMensal) {
    limits.push(Math.max(rendaMensal - Number(valorMeta || 0), 0));
  }

  return limits.length ? Math.min(...limits) : null;
}

function buildWeeklyPlannerData({
  alerts,
  balance = null,
  dateUtils,
  expenses,
  fixedExpenses,
  goal,
  profile,
  question,
  referenceDate,
}) {
  const totalMesAtual = roundMoney(expenses.reduce((total, expense) => total + Number(expense.value || 0), 0));
  const gastosFixosTotal = roundMoney(fixedExpenses.reduce((total, expense) => total + Number(expense.value || 0), 0));
  const rendaMensal = validPositiveNumber(profile?.rendaMensal);
  const orcamentoMensal = validPositiveNumber(profile?.orcamentoMensal);
  const vencimentoCartao = Number(profile?.vencimentoCartao);
  const valorMeta = activeGoal(goal);
  const { diasAteDomingo, diasRestantesMes } = dateMetrics(dateUtils, referenceDate);
  const limiteMensal = monthlySpendingLimit({ orcamentoMensal, rendaMensal, valorMeta });
  const saldoDisponivel = limiteMensal === null ? null : roundMoney(Math.max(limiteMensal - totalMesAtual, 0));

  return {
    totalMesAtual,
    categoriasTop: summarizeCategories(expenses).slice(0, 3),
    rendaMensal,
    orcamentoMensal,
    vencimentoCartao: Number.isInteger(vencimentoCartao) && vencimentoCartao >= 1 && vencimentoCartao <= 31
      ? vencimentoCartao
      : null,
    valorMeta,
    diasAteDomingo,
    diasRestantesMes,
    livreAteSalario: balance ? fromCents(balance.livreCents) : null,
    // Dividir o dinheiro do mês pelos dias até domingo deixaria o resto do mês sem nada.
    limiteDiarioSemana: balance ? fromCents(balance.porDiaCents) : saldoDisponivel === null ? null : roundMoney(saldoDisponivel / diasRestantesMes),
    faltaParaMeta: balance ? fromCents(goalGapCents(balance)) : null,
    gastosFixosTotal,
    alertasAtivos: normalizeActiveAlerts(alerts),
    perguntaUsuario: String(question || '').trim(),
  };
}

function hasPlannerData(data) {
  return Boolean(
    data.totalMesAtual ||
    data.gastosFixosTotal ||
    data.rendaMensal ||
    data.orcamentoMensal ||
    data.valorMeta ||
    data.alertasAtivos.length
  );
}

function buildWeeklyPlannerPrompt(data) {
  return [
    {
      role: 'system',
      content: [
        'Você escreve um plano financeiro semanal curto para o SalvaMoney.',
        'Responda em português brasileiro, de forma direta, prática e amigável.',
        'Use somente os números e categorias recebidos.',
        'Não invente números, categorias, datas ou percentuais.',
        'Os cálculos já foram feitos; não refaça os cálculos principais.',
        'livreAteSalario é o que sobra depois de separar as contas e a meta. Negativo quer dizer que falta.',
        'Dê no máximo 5 ações práticas.',
        'Não recomende investimentos específicos.',
        'Não dê aconselhamento financeiro profissional.',
        'Não mande comprar ou vender ativos.',
        'Não prometa resultado.',
        'Não execute nem prometa executar alterações.',
        'Não diga que recebeu JSON ou dados estruturados.',
        'Não use tom alarmista.',
      ].join('\n'),
    },
    {
      role: 'user',
      content: `Dados calculados para o plano semanal:\n${JSON.stringify(data, null, 2)}`,
    },
  ];
}

function buildDeterministicWeeklyPlan(data, balance = null) {
  if (!hasPlannerData(data)) {
    return 'Ainda tenho poucos dados para montar um plano. Comece registrando gastos e me diga sua renda com: recebo 3000 todo dia 5';
  }

  const lines = [
    'Plano da semana:',
    '',
    `Você gastou ${formatMoney(data.totalMesAtual)} este mês.`,
  ];

  if (data.categoriasTop[0]) {
    lines.push(`Sua maior categoria é ${data.categoriasTop[0].categoria}.`);
  }

  if (balance) {
    lines.push(headline(balance));
  }

  lines.push('', 'Sugestão para esta semana:');

  const actions = [];

  if (balance && data.limiteDiarioSemana < 1) {
    actions.push('Deixe para depois do salário tudo o que puder esperar.');
  } else if (data.limiteDiarioSemana !== null) {
    actions.push(`Limite gastos variáveis a ${formatMoney(data.limiteDiarioSemana)} por dia até domingo.`);
  } else {
    actions.push('Defina um teto simples para os gastos variáveis até domingo.');
  }

  if (data.categoriasTop[0]) {
    actions.push(`Evite novos gastos em ${data.categoriasTop[0].categoria} que não sejam necessários.`);
  }

  if (data.vencimentoCartao) {
    actions.push(`Revise compras no cartão antes do vencimento no dia ${data.vencimentoCartao}.`);
  }

  if (data.valorMeta) {
    actions.push('Acompanhe sua meta enviando: minha meta.');
  } else if (!data.rendaMensal) {
    actions.push('Informe sua renda com: recebo 3000 todo dia 5.');
  }

  actions.slice(0, 5).forEach((action, index) => {
    lines.push(`${index + 1}. ${action}`);
  });

  return lines.join('\n');
}

// `loadFreeBalance` traz o saldo livre até o salário, já sem contas, parcelas e meta.
function createWeeklyPlannerService({
  aiProviderRouter,
  dateUtils,
  db,
  firebaseOps,
  loadFreeBalance = async () => null,
  now = () => new Date(),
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

  async function readUserChild(session, child) {
    const snap = await get(ref(db, `grupos/${DEFAULT_GROUP}/usuarios/${session.user}/${child}`));

    return snap.val() || {};
  }

  async function processarPlanoSemanal(session, text) {
    if (!isWeeklyPlannerCommand(text)) {
      return null;
    }

    if (!hasValidAccessSession(session)) {
      return WEEKLY_PLANNER_REQUIRED_MESSAGE;
    }

    const referenceDate = now();
    const [balance, expenses, fixedExpenses, profile, goal, alerts] = await Promise.all([
      loadFreeBalance(session),
      transactionStore.listMonthlyExpensesWithIds({ date: referenceDate, group: DEFAULT_GROUP, user: session.user }),
      transactionStore.listFixedExpensesWithIds({ group: DEFAULT_GROUP, user: session.user }),
      readUserChild(session, 'perfilFinanceiro'),
      readUserChild(session, `metasEconomia/${dateUtils.monthKey(referenceDate)}`),
      readUserChild(session, 'alertas'),
    ]);
    const plannerData = buildWeeklyPlannerData({
      alerts,
      balance,
      dateUtils,
      expenses: onlyPaid(expenses),
      fixedExpenses,
      goal: monthGoal(profile, goal),
      profile,
      question: text,
      referenceDate,
    });
    const fallback = buildDeterministicWeeklyPlan(plannerData, balance);

    if (!hasPlannerData(plannerData)) {
      return fallback;
    }

    return await rewriteWithAi(aiProviderRouter, {
      data: plannerData,
      fallback,
      messages: buildWeeklyPlannerPrompt(plannerData),
      said: text,
      task: 'weekly_financial_plan',
    });
  }

  return {
    processarPlanoSemanal,
  };
}

module.exports = {
  WEEKLY_PLANNER_REQUIRED_MESSAGE,
  buildDeterministicWeeklyPlan,
  buildWeeklyPlannerData,
  buildWeeklyPlannerPrompt,
  createWeeklyPlannerService,
  dateMetrics,
  isWeeklyPlannerCommand,
};
