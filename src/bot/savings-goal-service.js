'use strict';

const { parseMoney } = require('../expense-parser');
const { createTransactionStore, onlyPaid } = require('../services/transaction-store');
const { DEFAULT_GROUP, normalizeAccessTag } = require('../services/user-service');
const { normalizeText } = require('./text-utils');
const { BRL_AMOUNT, formatBrlCents, parseBrlCents } = require('./brl-cents');
const { formatShort, fromCents, plainValue, toCents } = require('./finance-utils');
const { incomeInfo } = require('./financial-planner');
const { moneyLine, setAsideLine } = require('./free-balance-service');
const { listSavings, monthGoal, savedTowardsGoal } = require('./month-goal');
const { rewriteWithAi } = require('./reply-check');
const { roundFriendly, savingsLadder, validRates } = require('./savings-ladder');

const SAVINGS_GOAL_REQUIRED_MESSAGE = 'Para isso você precisa estar na sua conta. Envie *entrar* para voltar ou *criar conta* para começar.';
const MONEY_PATTERN_TEXT = '(?:R\\$\\s*)?(?:\\d{1,3}(?:\\.\\d{3})+|\\d+)(?:[,.]\\d{1,2})?';
const MONEY_PATTERN = new RegExp(MONEY_PATTERN_TEXT, 'i');

function normalizedCommand(value) {
  return normalizeText(value).trim().replace(/[?!.]+$/g, '').replace(/\s+/g, ' ');
}

function formatMoney(value) {
  return `R$ ${Number(value || 0).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function normalizeMoneyValue(raw) {
  const clean = String(raw || '')
    .replace(/R\$/gi, '')
    .replace(/\s/g, '')
    .trim();

  if (/^\d{1,3}(?:\.\d{3})+$/.test(clean)) {
    return Number(clean.replace(/\./g, ''));
  }

  return parseMoney(clean);
}

function extractMoney(text) {
  const match = String(text || '').match(MONEY_PATTERN);

  if (!match) {
    return null;
  }

  const value = normalizeMoneyValue(match[0]);

  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function roundMoney(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function validPositiveNumber(value) {
  const number = Number(value);

  return Number.isFinite(number) && number > 0 ? number : null;
}

function categoryName(expense) {
  const category = String(expense?.cat || '').trim();

  return category || 'Outros';
}

function topCategory(expenses) {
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
    .map(([categoria, total]) => ({ categoria, total: roundMoney(total) }))
    .sort((a, b) => b.total - a.total || a.categoria.localeCompare(b.categoria))[0] || null;
}

const MIN_INCOME_CENTS = 10000;
const SIMULATION_USAGE = [
  'Informe a renda líquida do mês e os gastos já comprometidos (contas, parcelas e outras despesas do mês).',
  'Exemplo: simular economia 4000 gastos 3500',
  'Com renda cadastrada, use: simular economia gastos 3500.',
  'Se você não tem gastos comprometidos, informe gastos 0.',
].join('\n');

const SIMULATION_PATTERN = new RegExp(
  `^simular\\s+economia\\s+(?:(${BRL_AMOUNT.source})\\s+)?gastos\\s+(${BRL_AMOUNT.source})$`,
  'i'
);

function parseSavingsSimulationCommand(text) {
  const command = String(text || '').trim();
  if (!/^simular\s+economia(?:\s|$)/i.test(command)) {
    return null;
  }
  const match = command.replace(/\s+reais\b/gi, '').match(SIMULATION_PATTERN);
  if (!match) {
    return { action: 'simulate', error: SIMULATION_USAGE };
  }
  const netIncomeCents = match[1] ? parseBrlCents(match[1]) : undefined;
  const committedCents = parseBrlCents(match[2]);
  if ((match[1] && !(netIncomeCents >= MIN_INCOME_CENTS)) || committedCents === null) {
    return { action: 'simulate', error: SIMULATION_USAGE };
  }
  return { action: 'simulate', netIncomeCents, committedCents };
}

// As mesmas faixas de "quanto devo guardar?", comparadas com os gastos que a pessoa informou.
function savingsSimulationMessage({ committedCents, netIncomeCents }, customRates) {
  const leftCents = netIncomeCents - committedCents;
  const opening = `Com ${formatShort(netIncomeCents)} por mês e ${formatShort(committedCents)} de gastos,`;

  if (leftCents <= 0) {
    return [
      '🎯 *Simulação de economia*',
      `${opening} ${leftCents ? `faltam ${formatShort(-leftCents)}` : 'não sobra nada'}. Ainda não dá para guardar.`,
      'O primeiro passo é abrir uma folga: *onde posso economizar?*',
    ].join('\n');
  }

  const levels = savingsLadder(netIncomeCents, customRates);
  const best = levels.filter(({ cents }) => cents <= leftCents).pop();
  const target = best ? best.cents : roundFriendly(leftCents / 2, Math.floor);

  return [
    '🎯 *Simulação de economia*',
    `${opening} sobram ${formatShort(leftCents)}.`,
    '',
    ...levels.map(({ cents, nivel }) => `• guardar ${formatShort(cents)} é *${nivel}*: ${cents <= leftCents ? 'cabe' : `faltam ${formatShort(cents - leftCents)}`}`),
    '',
    ...(target < leftCents ? [`${best ? 'Para usar como meta' : 'Dá para começar com menos'}: *guardar ${plainValue(fromCents(target))} por mês*.`] : []),
    'Isto é só uma simulação: não mudei nada.',
  ].join('\n');
}

function parseSavingsGoalCommand(text) {
  const simulation = parseSavingsSimulationCommand(text);
  if (simulation) {
    return simulation;
  }
  const command = normalizedCommand(text);

  if (/^definir faixas de economia(?:\s|$)/.test(command)) {
    const rates = command.match(/^definir faixas de economia (\d{1,3}) (\d{1,3}) (\d{1,3})$/)?.slice(1).map(Number);
    return validRates(rates)
      ? { action: 'rates', rates }
      : { action: 'rates', error: 'Envie três percentuais crescentes entre 1 e 100. Exemplo: definir faixas de economia 10 17 33.' };
  }

  if (/^(cancelar|remover)\s+(minha\s+)?meta(?:\s+de\s+economia)?$/.test(command)) {
    return {
      action: 'cancel',
    };
  }

  if (/^(quanto\s+falta\s+para\s+minha\s+meta|como\s+esta\s+minha\s+meta|minha\s+meta)$/.test(command)) {
    return {
      action: 'view',
    };
  }

  if (/^(criar\s+meta\s+de\s+economizar|quero\s+economizar|minha\s+meta\s+e\s+economizar|meta\s+de\s+economia)\b/.test(command)) {
    const value = extractMoney(command);

    if (!validPositiveNumber(value)) {
      return {
        action: 'create',
        error: 'Informe um valor positivo para a meta. Exemplo: criar meta de economizar 500 esse mês',
      };
    }

    return {
      action: 'create',
      goal: {
        descricao: 'Economia mensal',
        valorMeta: roundMoney(value),
      },
    };
  }

  return null;
}

function goalCreatedMessage(goal) {
  return [
    'Meta criada ✅',
    `Você quer economizar ${formatMoney(goal.valorMeta)} este mês.`,
    '',
    'Para acompanhar, envie: minha meta',
  ].join('\n');
}

function noActiveGoalMessage() {
  return [
    'Você ainda não tem uma meta de economia ativa neste mês.',
    '',
    'Para criar, envie: criar meta de economizar 500 esse mês',
  ].join('\n');
}

function cancelGoalMessage(goal) {
  return `Meta cancelada: ${formatMoney(goal.valorMeta)} este mês.`;
}

function deterministicTip({ maiorCategoria, rendaMensal }) {
  if (maiorCategoria) {
    return `mantenha atenção em ${maiorCategoria.categoria}, que é sua maior categoria.`;
  }

  if (!rendaMensal) {
    return 'me diga sua renda para eu calcular o progresso com mais precisão.';
  }

  return 'acompanhe os gastos variáveis antes de assumir novas compras.';
}

function buildGoalPrompt(data) {
  return [
    {
      role: 'system',
      content: [
        'Você escreve apenas uma dica curta para acompanhar uma meta de economia do SalvaMoney.',
        'Responda em português brasileiro.',
        'Use somente os números e categorias recebidos.',
        'livreAteSalario é o que sobra depois de separar as contas e a meta. Negativo quer dizer que falta.',
        'Não invente números, datas ou categorias.',
        'Não recomende investimentos específicos.',
        'Não dê aconselhamento financeiro profissional.',
        'Não prometa resultado.',
        'Não diga que acessa banco ou JSON.',
        'Não execute nem prometa executar alterações.',
        'Seja direto, amigável e sem tom alarmista.',
      ].join('\n'),
    },
    {
      role: 'user',
      content: `Dados calculados da meta:\n${JSON.stringify(data, null, 2)}`,
    },
  ];
}

async function buildGoalTip({ aiProviderRouter, fallbackTip, tipData }) {
  return await rewriteWithAi(aiProviderRouter, {
    data: tipData,
    fallback: fallbackTip,
    messages: buildGoalPrompt(tipData),
    task: 'savings_goal_tip',
  });
}

function savedLine(savedCents, missingCents) {
  if (savedCents <= 0) {
    return [];
  }

  return [`Você já guardou ${formatBrlCents(savedCents)}${missingCents > 0 ? ` e faltam ${formatBrlCents(missingCents)}.` : '. Meta batida! 🎉'}`];
}

// O que sobra é o mesmo número de "quanto posso gastar?", já sem as contas e sem a meta.
function goalProgressMessage({ balance, data, savedCents, tip }) {
  return [
    `Sua meta de economia este mês é ${formatMoney(data.valorMeta)}.`,
    ...savedLine(savedCents, toCents(data.valorMeta) - savedCents),
    '',
    ...(data.rendaMensal ? [`Renda mensal: ${formatMoney(data.rendaMensal)}`] : []),
    `Gasto até agora: ${formatMoney(data.totalGasto)}`,
    '',
    ...(balance
      ? [moneyLine(balance), setAsideLine(balance), ...(balance.metaTotalCents > 0 ? [] : ['Essa meta começa a contar no próximo salário.'])]
      : ['Para calcular melhor, me diga sua renda com: recebo 3000 todo dia 5']),
    '',
    `Dica: ${tip}`,
  ].join('\n');
}

// `loadFreeBalance` traz o saldo livre até o salário, já sem contas, parcelas e meta.
function createSavingsGoalService({
  aiProviderRouter,
  dateUtils,
  db,
  firebaseOps,
  loadFreeBalance = async () => null,
  now = () => new Date().toISOString(),
  remember = async () => {},
  transactionStore: providedTransactionStore,
}) {
  const { get, ref, update } = firebaseOps;
  const transactionStore = providedTransactionStore || createTransactionStore({
    db,
    firebaseOps: { get, ref },
    monthKey: dateUtils.monthKey,
  });

  function hasValidAccessSession(session) {
    const tag = normalizeAccessTag(session?.tag || session?.user);

    return Boolean(tag && session?.group === DEFAULT_GROUP && session?.user === tag);
  }

  const goalNode = (date) => `metasEconomia/${dateUtils.monthKey(date)}`;

  function currentGoalPath(session, date) {
    const tag = normalizeAccessTag(session?.tag || session?.user);

    return `grupos/${DEFAULT_GROUP}/usuarios/${tag}/${goalNode(date)}`;
  }

  function userRef(session, child) {
    const tag = normalizeAccessTag(session?.tag || session?.user);

    return ref(db, `grupos/${DEFAULT_GROUP}/usuarios/${tag}/${child}`);
  }

  async function readProfile(session) {
    return (await get(userRef(session, 'perfilFinanceiro'))).val() || {};
  }

  // A meta deste mês ou, sem uma, a que se repete todo mês.
  async function readCurrentGoal(session, date) {
    const [saved, profile] = await Promise.all([get(ref(db, currentGoalPath(session, date))), readProfile(session)]);

    return monthGoal(profile, saved.val()) || null;
  }

  async function readSavedCents(session) {
    const month = `${dateUtils.todayIso(new Date(now())).slice(0, 7)}-01`;

    return savedTowardsGoal(listSavings((await get(userRef(session, 'economias'))).val()), { from: month });
  }

  async function createGoal(session, parsedGoal) {
    const existingGoal = await readCurrentGoal(session);
    const timestamp = now();
    const data = {
      valorMeta: parsedGoal.valorMeta,
      descricao: parsedGoal.descricao,
      ativo: true,
      createdAt: existingGoal?.createdAt || timestamp,
      updatedAt: timestamp,
    };

    await remember(session, [goalNode()]);
    await update(ref(db, currentGoalPath(session)), data);

    return goalCreatedMessage(data);
  }

  async function viewGoal(session) {
    const goal = await readCurrentGoal(session);

    if (!goal || goal.ativo === false) {
      return noActiveGoalMessage();
    }

    const [balance, monthExpenses, profile, savedInMonth] = await Promise.all([
      loadFreeBalance(session),
      transactionStore.listMonthlyExpensesWithIds({ group: DEFAULT_GROUP, user: session.user }),
      readProfile(session),
      readSavedCents(session),
    ]);
    const expenses = onlyPaid(monthExpenses);
    // O guardado desde o último salário é o que o saldo livre já descontou da meta.
    const savedCents = balance?.metaTotalCents > 0 ? balance.guardadoCents : savedInMonth;
    const data = {
      jaGuardado: fromCents(savedCents),
      livreAteSalario: balance ? fromCents(balance.livreCents) : null,
      maiorCategoria: topCategory(expenses),
      rendaMensal: validPositiveNumber(profile?.rendaMensal),
      totalGasto: roundMoney(expenses.reduce((total, expense) => total + Number(expense.value || 0), 0)),
      valorMeta: Number(goal.valorMeta || 0),
    };
    const tip = await buildGoalTip({ aiProviderRouter, fallbackTip: deterministicTip(data), tipData: data });

    return goalProgressMessage({ balance, data, savedCents, tip });
  }

  async function cancelGoal(session) {
    const goal = await readCurrentGoal(session);

    if (!goal || goal.ativo === false) {
      return noActiveGoalMessage();
    }

    await remember(session, [goalNode(), 'perfilFinanceiro/metaMensal']);
    await update(ref(db, currentGoalPath(session)), {
      ativo: false,
      updatedAt: now(),
    });

    if (Number((await readProfile(session)).metaMensal) > 0) {
      await update(userRef(session, 'perfilFinanceiro'), { metaMensal: null });
    }

    return cancelGoalMessage(goal);
  }

  async function processarMetaEconomia(session, text) {
    const command = parseSavingsGoalCommand(text);

    if (!command) {
      return null;
    }

    if (!hasValidAccessSession(session)) {
      return SAVINGS_GOAL_REQUIRED_MESSAGE;
    }

    if (command.error) {
      return command.error;
    }

    if (command.action === 'rates') {
      const tag = normalizeAccessTag(session.tag || session.user);
      await remember(session, ['perfilFinanceiro/faixasEconomia']);
      await update(ref(db, `grupos/${DEFAULT_GROUP}/usuarios/${tag}/perfilFinanceiro`), { faixasEconomia: command.rates });
      const [good, better, best] = command.rates;
      return `Faixas salvas, em parte da sua renda: *bom* ${good}% · *muito bom* ${better}% · *excelente* ${best}%.\nPara ver em reais: *quanto devo guardar?*`;
    }

    if (command.action === 'simulate') {
      const profile = await readProfile(session);
      const netIncomeCents = command.netIncomeCents ?? toCents(incomeInfo(profile).conservadora);
      if (netIncomeCents <= 0) {
        return 'Informe sua renda líquida na simulação ou cadastre a renda com: recebo 3000 todo dia 5.';
      }
      return savingsSimulationMessage({ ...command, netIncomeCents }, profile.faixasEconomia);
    }

    if (command.action === 'create') {
      return await createGoal(session, command.goal);
    }

    if (command.action === 'view') {
      return await viewGoal(session);
    }

    if (command.action === 'cancel') {
      return await cancelGoal(session);
    }

    return null;
  }

  return {
    processarMetaEconomia,
  };
}

module.exports = {
  SAVINGS_GOAL_REQUIRED_MESSAGE,
  createSavingsGoalService,
  parseSavingsGoalCommand,
};
