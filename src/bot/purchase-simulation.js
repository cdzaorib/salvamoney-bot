'use strict';

const { BRL_AMOUNT, formatBrlCents, parseBrlCents } = require('./brl-cents');
const { MESES } = require('./date-utils');
const { normalizedCommand } = require('./finance-utils');
const { incomeInfo } = require('./financial-planner');
const { goalCents } = require('./month-goal');
const { hasValidAccessSession, sessionTag } = require('./user-data');

const MAX_INSTALLMENTS = 12;
const MAX_AMOUNT_CENTS = 10000000000;
const AMOUNT = BRL_AMOUNT.source;
const PREFIX = /^(?:simular compra|posso comprar)(?:\s|$)/;
const PATTERN = new RegExp(
  `^(?:simular compra|posso comprar) (${AMOUNT}) em (\\d{1,2})\\s*x` +
  `(?: (mes que vem))?(?: gastos (${AMOUNT}))?(?: guardando (${AMOUNT}))?(?: ou a vista (${AMOUNT}))?$`,
  'i'
);
const USAGE = [
  'Exemplo: simular compra 1200 em 6x gastos 1800 guardando 500 ou à vista 1100.',
  'Informe em “gastos” o valor mensal habitual, sem as parcelas já cadastradas. A primeira parcela começa neste mês.',
  'Para começar no próximo mês, escreva “mês que vem” após o número de parcelas.',
].join('\n');

function cents(value) {
  const parsed = Math.round(Number(value) * 100);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= MAX_AMOUNT_CENTS ? parsed : 0;
}

function parsePurchaseSimulation(text) {
  const command = normalizedCommand(text);
  if (!PREFIX.test(command)) return null;
  const match = command.match(PATTERN);
  if (!match) return { error: USAGE };

  const [, rawPrice, count, nextMonth, rawExpenses, rawGoal, rawCash] = match;
  const price = parseBrlCents(rawPrice);
  const installments = Number(count);
  const expenses = rawExpenses === undefined ? undefined : parseBrlCents(rawExpenses);
  const goal = rawGoal === undefined ? undefined : parseBrlCents(rawGoal);
  const cash = rawCash === undefined ? undefined : parseBrlCents(rawCash);
  if (installments < 1 || installments > MAX_INSTALLMENTS || price === null || price < installments ||
      cash === 0 || [price, expenses, goal, cash].some((value) => value === null || value > MAX_AMOUNT_CENTS)) {
    return { error: `Informe um valor válido e de 1 a ${MAX_INSTALLMENTS} parcelas de pelo menos R$ 0,01.\n${USAGE}` };
  }
  return { price, installments, nextMonth: Boolean(nextMonth), expenses, goal, cash };
}

function summarizeExpenses(items) {
  const result = { regular: 0, installments: 0 };
  for (const expense of items) {
    const key = expense.parcelaId ? 'installments' : 'regular';
    result[key] += cents(expense.value);
  }
  return result;
}

function monthDate(parts, offset) {
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1 + offset, 15, 12));
}

function label(date) {
  return `${MESES[date.getUTCMonth()]}/${date.getUTCFullYear()}`;
}

function measureMonth({ income, budget, baseline, entries, goal, purchase }) {
  const spending = Math.max(baseline, entries.regular) + entries.installments + purchase;
  const balance = income - spending;
  return { balance, goalGap: Math.max(0, goal - balance),
    budgetGap: budget ? Math.max(0, spending - budget) : 0 };
}

function renderBalance({ balance, goalGap, budgetGap }, goal) {
  const status = balance < 0
    ? `déficit de ${formatBrlCents(-balance)}`
    : `sobra de ${formatBrlCents(balance)}`;
  return [
    status,
    goal && (goalGap ? `faltam ${formatBrlCents(goalGap)} para a meta` : 'meta cabe'),
    budgetGap && `${formatBrlCents(budgetGap)} acima do orçamento`,
  ].filter(Boolean).join(' · ');
}

function createPurchaseSimulation({ dateUtils, listExpenses, now, userData }) {
  return async function simulatePurchase(session, text) {
    const command = parsePurchaseSimulation(text);
    if (!command) return null;
    if (!hasValidAccessSession(session)) return 'Entre na sua conta do SalvaMoney para simular uma compra.';
    if (command.error) return command.error;

    const tag = sessionTag(session);
    const clock = now();
    const parts = dateUtils.dateParts(clock);
    const list = (date) => listExpenses({ group: session.group, user: session.user, date });
    const profile = await userData.readChild(tag, 'perfilFinanceiro');
    const income = cents(incomeInfo(profile).conservadora);
    if (!income) return 'Cadastre sua renda líquida antes de simular. Exemplo: recebo 3000 todo dia 5.';
    const budget = cents(profile?.orcamentoMensal);

    let baseline = command.expenses;
    let baselineOrigin = 'informado';
    if (baseline === undefined) {
      const history = await Promise.all([-3, -2, -1].map((offset) => list(monthDate(parts, offset))));
      const recorded = history.map((items) => summarizeExpenses(items).regular).filter((amount) => amount > 0);
      if (recorded.length < 2) return `Preciso dos seus gastos habituais para simular.\n${USAGE}`;
      baseline = Math.round(recorded.reduce((sum, amount) => sum + amount, 0) / recorded.length);
      baselineOrigin = `média de ${recorded.length} meses fechados com registros`;
    }

    async function monthInputs(date) {
      const [items, savedGoal] = await Promise.all([
        list(date),
        command.goal === undefined ? userData.readChild(tag, `metasEconomia/${dateUtils.monthKey(date)}`) : null,
      ]);
      const goal = command.goal ?? goalCents(profile, savedGoal);
      return { income, budget, baseline, entries: summarizeExpenses(items), goal };
    }

    const rows = await Promise.all(Array.from({ length: command.installments }, async (_, index) => {
      const date = monthDate(parts, index + Number(command.nextMonth));
      const installment = Math.floor(command.price / command.installments) + Number(index < command.price % command.installments);
      const inputs = await monthInputs(date);
      const result = measureMonth({ ...inputs, purchase: installment });
      return { date, inputs, installment, result };
    }));

    const lines = [
      `💳 Simulação de compra: ${formatBrlCents(command.price)} em ${command.installments}x`,
      `Renda usada: ${formatBrlCents(income)} · Gastos habituais: ${formatBrlCents(baseline)} (${baselineOrigin}).`,
      ...rows.map(({ date, inputs, installment, result }) =>
        `${label(date)}: +${formatBrlCents(installment)} · ${renderBalance(result, inputs.goal)}`),
    ];

    if (command.cash !== undefined) {
      const current = monthDate(parts, 0);
      const inputs = command.nextMonth ? await monthInputs(current) : rows[0].inputs;
      const result = measureMonth({ ...inputs, purchase: command.cash });
      const difference = command.price - command.cash;
      const cost = difference
        ? ` · ${formatBrlCents(Math.abs(difference))} a ${difference > 0 ? 'menos' : 'mais'} no total`
        : ' · mesmo custo total';
      lines.push(`À vista em ${label(current)}: ${formatBrlCents(command.cash)}${cost} · ${renderBalance(result, inputs.goal)}.`);
    }

    lines.push('Projeção com lançamentos do SalvaMoney. A data real pode variar conforme a fatura. Simulação sem registro de compra.');
    return lines.join('\n');
  };
}

module.exports = { createPurchaseSimulation };
