'use strict';

const { errorSummary } = require('./error-summary');
const { createAiGateway } = require('./ai/ai-gateway');
const { createAiProviderRouter } = require('./ai/ai-provider-router');
const { createCircuitBreaker } = require('./ai/circuit-breaker');
const { createConversationContext } = require('./ai/conversation-context');
const { createCostTracker } = require('./ai/cost-tracker');
const { createDeepseekClient } = require('./ai/deepseek-client');
const { getContext, runWithContext } = require('./ai/request-context');
const {
  isCancelCommand,
  isDeleteCommand,
  isHelpCommand,
  isInstallmentAttempt,
  isListCommand,
  isParcelamento,
  isSummaryCommand,
  isTodayCommand,
} = require('./bot/commands');
const { createAccountService } = require('./bot/account-service');
const { createAlertService } = require('./bot/alert-service');
const { createAiMediaService } = require('./bot/ai-media-service');
const { plainAmounts } = require('./bot/amount-text');
const { createAssistantService } = require('./bot/assistant-service');
const { createChargeService } = require('./bot/charge-service');
const { createCopilotService } = require('./bot/copilot-service');
const { MESES, createDateUtils } = require('./bot/date-utils');
const { createExpenseService } = require('./bot/expense-service');
const { createExpenseQueryService } = require('./bot/expense-query-service');
const { formatDateBr, formatMoney } = require('./bot/finance-utils');
const { createFinancialAdvisorService } = require('./bot/financial-advisor-service');
const { createFinancialProfileService } = require('./bot/financial-profile-service');
const { createFixedExpenseService } = require('./bot/fixed-expense-service');
const { createIntentRouterService } = require('./bot/intent-router-service');
const { createMonthlySummaryService, isMonthlySummaryCommand } = require('./bot/monthly-summary-service');
const { createPaydayBudget } = require('./bot/payday-budget');
const { payrollReply } = require('./bot/payroll-service');
const { createPurchaseSimulation } = require('./bot/purchase-simulation');
const { createInstallmentProjection, isInstallmentProjectionCommand } = require('./bot/installment-projection');
const { createSavingsGoalService } = require('./bot/savings-goal-service');
const { normalizeText } = require('./bot/text-utils');
const { createWeeklyPlannerService } = require('./bot/weekly-planner-service');
const { createUserDataStore } = require('./bot/user-data');
const { createWatchlistService } = require('./bot/watchlist-service');
const { createWeeklyReportPreferencesService } = require('./bot/weekly-report-preferences-service');
const { createWeeklyReportService, isWeeklyReportCommand } = require('./bot/weekly-report-service');
const { parsearGasto, parsearParcelamento, parsearVariosGastos } = require('./expense-parser');
const { createIdempotencyStore } = require('./services/idempotency-store');
const { createTransactionStore } = require('./services/transaction-store');
const {
  DEFAULT_GROUP,
  createUserService,
  isValidEmail,
  normalizeEmail,
  normalizeAccessTag,
} = require('./services/user-service');

const SIGNUP_ASK_NAME = 'signup_ask_name';
const SIGNUP_ASK_EMAIL = 'signup_ask_email';
const SIGNUP_CONFIRM = 'signup_confirm';
const SIGNUP_STEPS = new Set([
  SIGNUP_ASK_NAME,
  SIGNUP_ASK_EMAIL,
  SIGNUP_CONFIRM,
]);
const SIGNUP_START_COMMANDS = new Set([
  'cadastro',
  'comecar cadastro',
  'criar conta',
]);
const SIGNUP_CANCEL_COMMANDS = new Set([
  'cancelar',
  'cancelar cadastro',
]);
const ACCOUNT_LOGOUT_COMMANDS = new Set([
  'sair da conta',
]);
const MY_TAG_COMMANDS = new Set([
  'minha tag',
  'mostrar minha tag',
  'qual e a minha tag',
  'qual e minha tag',
  'qual minha tag',
  'ver minha tag',
]);
const MY_PROFILE_COMMANDS = new Set([
  'meu perfil',
]);
const FIND_TAG_COMMAND_PATTERN = /^(buscar|procurar|encontrar) tag(?: (.+))?$/;
const TAG_ACCOUNT_REQUIRED_MESSAGE = 'Para usar o SalvaMoney, crie sua conta pelo WhatsApp usando: criar conta SeuNome ou entre com sua tag: entrar 123456.';
const INSTALLMENT_HELP = 'Para anotar um parcelamento, me diga o valor total e em quantas vezes. Exemplo: *comprei TV 1200 em 12x*.';
const MAX_EXPENSES_PER_MESSAGE = 15;
const DUPLICATE_MESSAGE_REPLY = '✅ Essa mensagem já foi registrada antes. Nada foi duplicado.';
const NOTHING_TO_CANCEL = 'Não há nenhuma pergunta em aberto para cancelar.\nPara apagar o último gasto, envie *apagar último*.';
const AI_DISABLED_MEDIA_MESSAGE = 'Você desativou a IA, e áudio/imagem precisam dela. Envie em texto (ex.: mercado 45,90) ou reative com: ativar IA';

function defaultFirebaseOps() {
  const { getFirebaseOps } = require('./firebase-db');

  return getFirebaseOps();
}

function normalizedCommand(value) {
  return normalizeText(value).trim().replace(/\s+/g, ' ');
}

function normalizedQuestionCommand(value) {
  return normalizedCommand(value).replace(/[?!.]+$/g, '').trim();
}

function isSignupStartCommand(value) {
  return SIGNUP_START_COMMANDS.has(normalizedCommand(value));
}

function parseSignupStartCommand(value) {
  const match = String(value || '').trim().match(/^(criar conta|cadastro)(?:\s+(.+))?$/i);

  if (!match) {
    return null;
  }

  return {
    name: String(match[2] || '').trim(),
  };
}

function isSignupCancelCommand(value) {
  return SIGNUP_CANCEL_COMMANDS.has(normalizedCommand(value));
}

function isAccountLogoutCommand(value) {
  return ACCOUNT_LOGOUT_COMMANDS.has(normalizedCommand(value));
}

function isMyTagCommand(value) {
  return MY_TAG_COMMANDS.has(normalizedQuestionCommand(value));
}

function isMyProfileCommand(value) {
  return MY_PROFILE_COMMANDS.has(normalizedCommand(value));
}

function parseFindTagCommand(value) {
  const match = normalizedCommand(value).match(FIND_TAG_COMMAND_PATTERN);

  if (!match) {
    return null;
  }

  return {
    shareTag: String(match[2] || '').trim().toUpperCase(),
  };
}

function isSignupActive(sessao) {
  return SIGNUP_STEPS.has(sessao?.signupStep);
}

function hasLinkedAccountSession(sessao) {
  return Boolean(sessao?.user && sessao?.group);
}

function hasValidAccessSession(sessao) {
  const tag = normalizeAccessTag(sessao?.tag || sessao?.user);

  return Boolean(tag && sessao?.group === DEFAULT_GROUP && sessao?.user === tag);
}

function hasPendingDelete(sessao) {
  return Boolean(sessao?.pendingDelete?.type);
}

function isDeleteStartCommand(value) {
  return /^(apagar|excluir|remover)\b/.test(normalizedCommand(value));
}

function sessionWithPhone(sessao, phone) {
  return {
    ...sessao,
    phone,
  };
}

function clearSignupFields(sessao) {
  const cleaned = { ...(sessao || {}) };

  delete cleaned.signupStep;
  delete cleaned.pendingName;
  delete cleaned.pendingEmail;

  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

function clearAccountSessionFields(sessao) {
  const cleaned = clearSignupFields(sessao) || {};

  delete cleaned.user;
  delete cleaned.group;
  delete cleaned.pendingDelete;

  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

function clearPendingDeleteFields(sessao) {
  const cleaned = { ...(sessao || {}) };

  delete cleaned.pendingDelete;

  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

function signupConfirmMessage(name, email) {
  return [
    'Confirma seus dados?',
    '',
    `Nome: ${name}`,
    `E-mail: ${email}`,
    '',
    'Responda:',
    '1 - Confirmar',
    '2 - Corrigir',
  ].join('\n');
}

function existingAccountMessage(user) {
  return [
    'Você já possui uma conta no SalvaMoney.',
    '',
    `Nome: ${user.name || '-'}`,
    `Sua tag de acesso é: ${user.tag || user.shareTag || '-'}`,
  ].join('\n');
}

function welcomeSignupMessage(user, fallbackName) {
  const name = user.name || fallbackName;

  return [
    `Conta criada, ${name}!`,
    '',
    `Sua tag de acesso é: ${user.tag || user.shareTag}`,
    '',
    'Use essa tag para entrar no site e no WhatsApp.',
  ].join('\n');
}

function missingUserAccountMessage() {
  return [
    'Você ainda não criou sua conta no SalvaMoney.',
    '',
    'Para criar, envie:',
    'criar conta',
  ].join('\n');
}

function myTagMessage(user) {
  return [
    `Sua tag de acesso é: ${user.tag || user.shareTag}`,
  ].join('\n');
}

function myProfileMessage(user) {
  return [
    'Seu perfil no SalvaMoney:',
    '',
    `Nome: ${user.name || '-'}`,
    `E-mail: ${user.email || '-'}`,
    `Tag: ${user.tag || user.shareTag || '-'}`,
  ].join('\n');
}

function missingSearchTagMessage() {
  return [
    'Envie a tag que deseja buscar.',
    '',
    'Exemplo:',
    'buscar tag 123456',
  ].join('\n');
}

function foundShareTagMessage(user, shareTag) {
  return [
    'Encontrei:',
    '',
    `Nome: ${user.name || '-'}`,
    `Tag: ${user.tag || user.shareTag || shareTag}`,
  ].join('\n');
}

function notFoundShareTagMessage() {
  return [
    'Não encontrei ninguém com essa tag.',
    '',
    'Confira se digitou corretamente.',
  ].join('\n');
}

function createBotService({
  aiGateway: providedAiGateway,
  braveClient,
  circuitBreaker: providedCircuitBreaker,
  config,
  conversationContext: providedConversationContext,
  costTracker: providedCostTracker,
  db,
  env = process.env,
  fetchImpl = fetch,
  firebaseOps,
  groq,
  idempotencyStore: providedIdempotencyStore,
  logger = console,
  notificationSender,
  now = () => new Date(),
  safeLog,
  sessionStore,
  userService: providedUserService,
}) {
  const SITE_URL = config.siteUrl;
  const TIME_ZONE = config.timeZone;
  const features = config.features || {};
  const { getSession, saveSession } = sessionStore;
  const { ref, get, push, set, update, remove, transaction } = firebaseOps || defaultFirebaseOps();
  const circuitBreaker = providedCircuitBreaker || createCircuitBreaker({
    cooldownMs: config.ai?.circuitCooldownMs,
    failureThreshold: config.ai?.circuitFailureThreshold,
  });
  // O controle de custos existe sempre que há orçamento configurado (produção).
  const costTracker = providedCostTracker !== undefined
    ? providedCostTracker
    : (config.budget && typeof transaction === 'function'
      ? createCostTracker({ config, db, firebaseOps: { get, ref, transaction }, logger, notificationSender })
      : null);
  const aiGateway = providedAiGateway !== undefined
    ? providedAiGateway
    : (features.conversationalAi
      ? createAiGateway({
        circuitBreaker,
        config,
        costTracker,
        deepseekClient: createDeepseekClient({ config }),
        groqClient: groq,
        logger,
      })
      : null);
  const conversationContext = providedConversationContext || createConversationContext({
    maxMessages: config.ai?.contextMaxMessages,
    ttlMs: config.ai?.contextTtlMs,
  });
  const idempotencyStore = providedIdempotencyStore !== undefined
    ? providedIdempotencyStore
    : (typeof transaction === 'function'
      ? createIdempotencyStore({ db, firebaseOps: { get, ref, transaction, update }, now, pepper: config.webhookToken || '' })
      : null);
  const dateUtils = createDateUtils({
    monthIndexMode: config.monthIndexMode,
    now,
    timeZone: TIME_ZONE,
  });
  const { dateParts } = dateUtils;
  const watchlistService = createWatchlistService({ db, firebaseOps: { get, ref, remove, set }, now });
  const todayIso = (date = now()) => dateUtils.todayIso(date);
  const expenseService = createExpenseService({
    dateUtils,
    db,
    firebaseOps: { get, push, ref, remove, set },
    learnedCategory: async (session, description) => await copilot.learnedCategory(session, description),
    now,
    onCategoryRemoved: async (session, name) => await copilot.forgetCategory(session, name),
    siteUrl: SITE_URL,
  });
  const {
    apagarGastoPorId,
    apagarGastoSelecionado,
    apagarGastoPorTexto,
    apagarParcelamentoSelecionado,
    buscarParcelamentosParaApagar,
    getCategoriasPersonalizadas,
    getGastosMesComIds,
    installmentConfirmationMessage,
    montarListaGastos,
    montarResumoFormatado,
    montarResumoHoje,
    processarCategoriaPersonalizada,
    registrarGasto,
    registrarParcelamento,
  } = expenseService;
  const listExpenses = ({ group, user, date }) => getGastosMesComIds(group, user, date);
  const userData = createUserDataStore({ db, firebaseOps: { get, ref } });
  const projectInstallments = createInstallmentProjection({ dateUtils, listExpenses, now });
  const simulatePurchase = createPurchaseSimulation({
    dateUtils,
    listExpenses,
    now,
    userData,
  });
  const paydayBudget = createPaydayBudget({ dateUtils, listExpenses, now, userData });
  const fixedExpenseService = createFixedExpenseService({
    dateUtils,
    db,
    firebaseOps: { get, push, ref, remove, set },
  });
  const expenseQueryService = createExpenseQueryService({
    dateUtils,
    db,
    firebaseOps: { get, ref },
  });
  const financialProfileService = createFinancialProfileService({
    afterIncome: async (session, options) => await copilot.afterIncome(session, options),
    db,
    firebaseOps: { get, ref, update },
    now: () => now().toISOString(),
    today: todayIso,
  });
  const aiProviderRouter = createAiProviderRouter({
    aiGateway,
    circuitBreaker,
    config,
    costTracker,
    groq,
  });
  const monthlySummaryService = createMonthlySummaryService({
    aiProviderRouter,
    dateUtils,
    db,
    firebaseOps: { get, ref },
  });
  const financialAdvisorService = createFinancialAdvisorService({
    aiProviderRouter,
    dateUtils,
    db,
    firebaseOps: { get, ref },
  });
  const intentRouterService = createIntentRouterService({
    aiProviderRouter,
    logger,
  });
  const savingsGoalService = createSavingsGoalService({
    aiProviderRouter,
    dateUtils,
    db,
    firebaseOps: { get, ref, update },
    now: () => now().toISOString(),
  });
  const weeklyPlannerService = createWeeklyPlannerService({
    aiProviderRouter,
    dateUtils,
    db,
    firebaseOps: { get, ref },
    now,
  });
  const weeklyReportService = createWeeklyReportService({
    aiProviderRouter,
    dateUtils,
    db,
    firebaseOps: { get, ref },
    now,
  });
  const weeklyReportPreferencesService = createWeeklyReportPreferencesService({
    db,
    firebaseOps: { get, ref, update },
  });
  const alertService = createAlertService({
    dateUtils,
    db,
    firebaseOps: { get, push, ref, update },
    now,
  });
  const chargeService = createChargeService({
    dateUtils,
    db,
    firebaseOps: { get, push, ref, set, update },
    notificationSender,
  });
  const userService = providedUserService || createUserService({
    db,
    firebaseOps: { get, ref, set, update },
  });
  const accountService = createAccountService({
    db,
    firebaseOps: { get, ref, set },
    saveSession,
    siteUrl: SITE_URL,
    todayIso,
    userService,
  });
  const copilot = createCopilotService({
    dateUtils,
    db,
    env,
    features,
    fetchImpl,
    firebaseOps: { get, ref, update },
    getSession,
    logger,
    notificationSender,
    now,
    panelUrl: config.panelUrl,
    registerExpense: registrarGastoComAlertas,
    runElsewhere: async (session, command) => await financialProfileService.processarPerfilFinanceiro(session, command) ||
      await fixedExpenseService.processarComandoFixo(session, command),
    saveSession,
  });
  const expenseServiceWithAlerts = {
    ...expenseService,
    registrarGasto: registrarGastoComAlertas,
    registrarParcelamento: registrarParcelamentoComAlertas,
  };
  const aiMediaService = createAiMediaService({
    aiProviderRouter,
    expenseService: expenseServiceWithAlerts,
    groq,
    safeLog,
    todayIso,
  });
  const assistantService = createAssistantService({
    afterIncome: copilot.afterIncome,
    aiGateway,
    braveClient,
    config,
    conversationContext,
    costTracker,
    dateUtils,
    db,
    expenseService,
    firebaseOps: { get, push, ref, remove, set, transaction, update },
    idempotencyStore,
    logger,
    notificationSender,
    now,
    registrarGasto: registrarGastoComAlertas,
    saveSession,
    summaryHandler: (session) => monthlySummaryService.processarResumoMensal(session, 'resumo do mês'),
    transactionStore: createTransactionStore({
      db,
      firebaseOps: { get, push, ref, remove, set },
      monthKey: dateUtils.monthKey,
    }),
    weeklyReportService,
  });

  async function classificarCategoriaDoGastoParseado(session, msg, desc) {
    const localCategory = await expenseService.categoryFor(session, desc);

    if (localCategory !== 'Outros') {
      return localCategory;
    }

    return await aiMediaService.classificarCategoriaComIA({
      customCategories: await getCategoriasPersonalizadas(session),
      desc,
      texto: msg,
    }) || 'Outros';
  }

  async function syncReceivedChargesBeforeSummary(session) {
    try {
      await chargeService.syncReceivedCharges(session, { onlyIfChanged: true });
    } catch (err) {
      console.error('Erro ao sincronizar cobranças antes do resumo:', errorSummary(err));
    }
  }

  function shouldCheckAlerts(response) {
    return typeof response === 'string' && /\b(registrado|parcelado)\b/i.test(response);
  }

  async function appendAlertMessages(response, session) {
    try {
      const alertMessages = await alertService.verificarAlertas(session);
      const framedAlerts = [];

      for (const alertMessage of alertMessages) {
        framedAlerts.push(await assistantService.frameAlert(session, alertMessage));
      }

      return framedAlerts.length
        ? [response, ...framedAlerts].join('\n\n')
        : response;
    } catch (err) {
      console.error('Erro ao verificar alertas financeiros:', errorSummary(err));

      return response;
    }
  }

  async function appendPersonalityComment(response, session) {
    try {
      const comment = await assistantService.expenseComment(session);

      return comment ? `${response}\n\n${comment}` : response;
    } catch (_) {
      return response;
    }
  }

  // Chave idempotente por mensagem do WhatsApp: um retry do webhook (mesmo após
  // reinício do processo) não duplica o gasto.
  async function withMessageIdempotency(session, tipo, execute) {
    const messageId = getContext()?.messageId;
    const tag = normalizeAccessTag(session?.tag || session?.user);

    if (!idempotencyStore || !messageId || !tag) {
      return await execute();
    }

    const { duplicate, result } = await idempotencyStore.run({
      execute,
      key: `msg:${messageId}:${tipo}`,
      scope: tag,
      tipo,
    });

    return duplicate ? DUPLICATE_MESSAGE_REPLY : result;
  }

  async function registrarGastoComAlertas(session, typed, source = 'texto') {
    return await withMessageIdempotency(session, 'gasto', async () => {
      const expense = await copilot.withCard(session, typed);
      const respostaFatura = await copilot.beforeExpense(session, expense);

      if (respostaFatura) {
        return respostaFatura;
      }

      const response = await registrarGasto(session, expense, source);

      if (!shouldCheckAlerts(response)) {
        return response;
      }

      const repeated = await copilot.afterExpense(session, expense);

      return await appendPersonalityComment(
        await appendAlertMessages([response, repeated].filter(Boolean).join('\n\n'), session), session);
    });
  }

  // Uma lista na mesma mensagem: um registro para cada gasto e uma resposta só.
  async function registrarVariosGastos(session, typed) {
    if (typed.length > MAX_EXPENSES_PER_MESSAGE) {
      return `Mande até ${MAX_EXPENSES_PER_MESSAGE} gastos por mensagem, para eu não me confundir.`;
    }

    return await withMessageIdempotency(session, 'gastos', async () => {
      const lines = [];
      const notes = [];
      let total = 0;

      for (const item of typed) {
        const expense = await copilot.withCard(session, item);
        const bill = await copilot.beforeExpense(session, expense);

        if (bill) {
          notes.push(bill);
          continue;
        }

        const cat = await expenseService.categoryFor(session, expense.desc);

        await registrarGasto(session, { ...expense, cat }, 'texto');
        lines.push(['•', expense.desc, '·', formatMoney(expense.valor), '·', cat,
          ...(expense.data ? ['·', formatDateBr(expense.data).slice(0, 5)] : []),
          ...(expense.conta ? ['·', `💳 ${expense.cartaoNome || 'cartão'}`] : [])].join(' '));
        total += expense.valor;
        notes.push(await copilot.afterExpense(session, expense));
      }

      const summary = lines.length ? [
        `✅ Anotei ${lines.length === 1 ? 'este gasto' : `${lines.length} gastos`}:`,
        ...lines,
        ...(lines.length > 1 ? [`Total: ${formatMoney(total)}`] : []),
        '',
        `Se algum estiver errado: *apagar ${typed[0].desc}*`,
      ].join('\n') : '';

      return await appendAlertMessages([summary, ...notes].filter(Boolean).join('\n\n'), session);
    });
  }

  async function registrarParcelamentoComAlertas(session, typed) {
    return await withMessageIdempotency(session, 'parcelamento', async () => {
      const installment = await copilot.withCard(session, typed);
      const date = installment.data ? new Date(`${installment.data}T15:00:00.000Z`) : now();
      const response = await registrarParcelamento(session, installment, date);
      if (!shouldCheckAlerts(response)) {
        return response;
      }

      let withGoalImpact = response;
      try {
        const impact = await savingsGoalService.installmentGoalImpact(session, date);
        if (impact) {
          withGoalImpact = [response, impact].join('\n\n');
        }
      } catch (err) {
        console.error('Erro ao verificar impacto do parcelamento na meta:', errorSummary(err));
      }
      return await appendAlertMessages(withGoalImpact, session);
    });
  }

  async function processarIntencaoRoteada(session, msg) {
    const classification = await intentRouterService.classificarIntencao(msg);

    if (!classification || classification.intent === 'unknown') {
      return null;
    }

    if (classification.intent === 'financial_advice') {
      return await financialAdvisorService.responderAdvisorFinanceiro(session, msg);
    }

    return null;
  }

  async function saveSignupSession(phone, sessao, data) {
    await saveSession(phone, {
      ...(sessao || {}),
      ...data,
    });
  }

  async function clearSignupSession(phone, sessao) {
    await saveSession(phone, clearSignupFields(sessao));
  }

  async function logoutAccountSession(phone, sessao) {
    await saveSession(phone, clearAccountSessionFields(sessao));

    return [
      'Você saiu da sua conta atual.',
      '',
      'Seu cadastro, sua tag e seus gastos foram preservados.',
      '',
      'Para entrar novamente, envie:',
      'entrar 123456',
    ].join('\n');
  }

  async function savePendingDeleteSession(phone, sessao, pendingDelete) {
    await saveSession(phone, {
      ...(sessao || {}),
      pendingDelete,
    });
  }

  async function clearPendingDeleteSession(phone, sessao) {
    await saveSession(phone, clearPendingDeleteFields(sessao));
  }

  function pendingDeleteInvalidChoiceMessage(pendingDelete) {
    const count = pendingDelete?.candidates?.length || 0;

    return count > 0
      ? `Responda com um número de 1 a ${count} ou "cancelar".`
      : 'Responda com o número do gasto que deseja apagar ou "cancelar".';
  }

  function isPendingDeleteCancelCommand(value) {
    return ['cancela', 'cancelar'].includes(normalizedCommand(value));
  }

  async function processarPendingDelete(phone, msg, sessao) {
    if (!hasPendingDelete(sessao)) {
      return null;
    }

    if (isPendingDeleteCancelCommand(msg)) {
      await clearPendingDeleteSession(phone, sessao);

      return 'Exclusão cancelada. Nenhum gasto foi apagado.';
    }

    const command = normalizedCommand(msg);
    const option = /^\d+$/.test(command) ? Number(command) : NaN;
    const { pendingDelete } = sessao;
    const candidates = pendingDelete.candidates || [];

    if (pendingDelete.type === 'expense_selection') {
      if (!Number.isInteger(option) || option < 1 || option > candidates.length) {
        return pendingDeleteInvalidChoiceMessage(pendingDelete);
      }

      const resposta = await apagarGastoSelecionado(sessionWithPhone(sessao, phone), candidates[option - 1]);

      await clearPendingDeleteSession(phone, sessao);

      return resposta;
    }

    if (pendingDelete.type === 'fixed_expense_selection') {
      if (!Number.isInteger(option) || option < 1 || option > candidates.length) {
        return pendingDeleteInvalidChoiceMessage(pendingDelete);
      }

      const resposta = await fixedExpenseService.removerFixoSelecionado(
        sessionWithPhone(sessao, phone),
        candidates[option - 1]
      );

      await clearPendingDeleteSession(phone, sessao);

      return resposta;
    }

    if (pendingDelete.type === 'installment_selection') {
      if (!Number.isInteger(option) || option < 1 || option > candidates.length) {
        return pendingDeleteInvalidChoiceMessage(pendingDelete);
      }

      const installment = candidates[option - 1];

      await savePendingDeleteSession(phone, sessao, {
        type: 'installment_confirmation',
        installment,
      });

      return installmentConfirmationMessage(installment);
    }

    if (pendingDelete.type === 'installment_confirmation') {
      if (command !== 'sim') {
        return 'Responda SIM para confirmar ou CANCELAR.';
      }

      const resposta = await apagarParcelamentoSelecionado(
        sessionWithPhone(sessao, phone),
        pendingDelete.installment
      );

      await clearPendingDeleteSession(phone, sessao);

      return resposta;
    }

    return null;
  }

  async function processarConsultaUsuario(phone, msg) {
    const findTagCommand = parseFindTagCommand(msg);

    if (!isMyTagCommand(msg) && !isMyProfileCommand(msg) && !findTagCommand) {
      return null;
    }

    if (findTagCommand) {
      if (!findTagCommand.shareTag) {
        return missingSearchTagMessage();
      }

      const foundUser = await userService.getUserByShareTag(findTagCommand.shareTag);

      return foundUser
        ? foundShareTagMessage(foundUser, findTagCommand.shareTag)
        : notFoundShareTagMessage();
    }

    const existingUser = await userService.getUserByPhone(phone);

    if (!existingUser) {
      return missingUserAccountMessage();
    }

    const user = await userService.getOrCreateUserByPhone(phone, {
      email: existingUser.email,
      name: existingUser.name,
    });

    await accountService.saveAccessSession(phone, user);

    return isMyTagCommand(msg)
      ? myTagMessage(user)
      : myProfileMessage(user);
  }

  async function createAccountAndSession(phone, sessao, name) {
    const user = await userService.getOrCreateUserByPhone(phone, { name });
    const tag = user.tag || user.shareTag;

    await saveSession(phone, {
      group: DEFAULT_GROUP,
      user: tag,
      name: user.name || name,
      tag,
      updatedAt: todayIso(),
    });

    return welcomeSignupMessage(user, name);
  }

  async function startSignup(phone, sessao, name = '') {
    const existingUser = await userService.getUserByPhone(phone);

    if (existingUser) {
      const user = await userService.getOrCreateUserByPhone(phone, {
        email: existingUser.email,
        name: existingUser.name,
      });

      await accountService.saveAccessSession(phone, user);

      return existingAccountMessage(user);
    }

    if (name) {
      return await createAccountAndSession(phone, sessao, name);
    }

    await saveSignupSession(phone, sessao, {
      signupStep: SIGNUP_ASK_NAME,
      pendingName: null,
      pendingEmail: null,
    });

    return [
      'Vamos criar sua conta no SalvaMoney.',
      'Qual é o seu nome?',
    ].join('\n');
  }

  async function processarCadastro(phone, msg, sessao) {
    const signupActive = isSignupActive(sessao);
    const signupStart = parseSignupStartCommand(msg);

    if (!signupActive && signupStart) {
      return await startSignup(phone, sessao, signupStart.name);
    }

    if (!signupActive) {
      return null;
    }

    if (isSignupCancelCommand(msg)) {
      await clearSignupSession(phone, sessao);

      return 'Cadastro cancelado. Quando quiser, envie "criar conta" novamente.';
    }

    if (sessao.signupStep === SIGNUP_ASK_NAME) {
      const name = msg.trim();

      if (!name) {
        return 'Qual é o seu nome?';
      }

      return await createAccountAndSession(phone, sessao, name);
    }

    if (sessao.signupStep === SIGNUP_ASK_EMAIL) {
      const email = normalizeEmail(msg);

      if (!isValidEmail(email)) {
        return [
          'Esse e-mail parece inválido.',
          'Envie novamente um e-mail válido.',
        ].join('\n');
      }

      await saveSignupSession(phone, sessao, {
        signupStep: SIGNUP_CONFIRM,
        pendingEmail: email,
      });

      return signupConfirmMessage(sessao.pendingName, email);
    }

    if (sessao.signupStep === SIGNUP_CONFIRM) {
      if (msg === '2') {
        await saveSignupSession(phone, sessao, {
          signupStep: SIGNUP_ASK_NAME,
          pendingName: null,
          pendingEmail: null,
        });

        return [
          'Tudo bem. Vamos começar de novo.',
          'Qual é o seu nome?',
        ].join('\n');
      }

      if (msg !== '1') {
        return [
          'Responda:',
          '1 - Confirmar',
          '2 - Corrigir',
        ].join('\n');
      }

      const user = await userService.getOrCreateUserByPhone(phone, {
        name: sessao.pendingName,
        email: sessao.pendingEmail,
      });

      await clearSignupSession(phone, sessao);

      return welcomeSignupMessage(user, sessao.pendingName);
    }

    return null;
  }

  // ─── MENSAGEM PRINCIPAL ───────────────────────────────────
  async function processarMensagem(phone, texto, mediaInfo = null, options = {}) {
    const sessaoAtual = await getSession(phone);
    const context = await assistantService.requestContext(sessaoAtual, options);
    const run = () => runWithContext(context, () => processarMensagemInterna(phone, texto, mediaInfo, options));

    // Webhook repetido (mesmo após reinício) não reprocessa a mensagem.
    if (!options.messageId || options.nested || !idempotencyStore) {
      return await run();
    }

    const tag = normalizeAccessTag(sessaoAtual?.tag || sessaoAtual?.user);
    const { duplicate, result } = await idempotencyStore.run({
      execute: run,
      key: `webhook:${options.messageId}`,
      scope: tag || `phone:${String(phone || '').replace(/\D/g, '')}`,
      tipo: 'mensagem',
    });

    return duplicate ? DUPLICATE_MESSAGE_REPLY : result;
  }

  async function processarMensagemInterna(phone, texto, mediaInfo = null, options = {}) {
    const msg = plainAmounts(String(texto || '').trim());
    const msgMin = msg.toLowerCase();
    let sessao = await getSession(phone);

    // ── AJUDA ──
    if (isHelpCommand(msgMin)) {
      return [
        'Olá, eu sou o SalvaMoney 💰',
        '',
        'Comandos principais:',
        '',
        'Conta:',
        '- criar conta Carlos',
        '- minha tag',
        '- entrar 123456',
        '',
        'Gastos:',
        '- gastei 30 no mercado',
        '- gastei 120 em 3x no cartão',
        '- comprei um tênis de 300 em 3x',
        '- minhas parcelas',
        '- prévia fatura (CSV)',
        '- simular compra 1200 em 6x gastos 1800',
        '- quanto posso gastar?',
        '- posso gastar 300?',
        '- meu saldo é 1000',
        '- apagar mercado',
        '- quanto gastei com delivery esse mês?',
        '',
        'Categorias:',
        '- mover uber para Trabalho',
        '- organizar categorias · minhas regras',
        '- adicionar categoria Pets com ração, veterinário, petshop',
        '',
        'Fixos:',
        '- gasto fixo internet 99 dia 10',
        '- listar fixos · minhas assinaturas',
        '- despesa anual IPVA 1800 em janeiro',
        '',
        'Perfil:',
        '- recebo 3000 todo dia 5',
        '- salário líquido 2026 3000',
        '- meu cartão vence dia 12',
        '- definir orçamento 2000',
        '',
        'Guardar e investir:',
        '- quanto devo guardar?',
        '- guardar 500 por mês · minha meta',
        '- guardei 300 · quanto já guardei?',
        '- criar meta viagem 5000 até dezembro · minhas metas',
        '- convidar 123456 para a meta viagem',
        '- como investir',
        '- simular investimento 500 por mês por 12 meses',
        '- simular economia gastos 2000',
        '- definir faixas de economia 10 17 33',
        '',
        'Inteligência:',
        ...(config.features?.webPanel ? ['- painel (abre no navegador)'] : []),
        '- resumo do mês',
        '- onde posso economizar?',
        '- estou gastando muito com delivery?',
        '- fechamento semanal · ativar fechamento semanal',
        '- conciliar banco · gastos do banco',
        '- revisar duplicadas',
        '- acompanhar PETR4 · minha lista de ações',
        '',
        'Alertas:',
        '- me avise quando eu gastar mais de 300 com mercado',
        '- meus alertas',
        '',
        'Cobranças:',
        '- cobrar 80 da tag 123456 pelo almoço',
        '- cobranças recebidas',
        '- aceitar cobrança 1',
        '- recebi cobrança 1',
        '',
        ...assistantService.helpLines(),
        'Site:',
        SITE_URL,
      ].join('\n');
    }

    if (isAccountLogoutCommand(msg)) {
      return await logoutAccountSession(phone, sessao);
    }

    const invoice = await copilot.processInvoice(phone, sessao, msg, mediaInfo);
    if (invoice) return invoice;

    if (hasPendingDelete(sessao) && isDeleteStartCommand(msg)) {
      await clearPendingDeleteSession(phone, sessao);
      sessao = clearPendingDeleteFields(sessao);
    }

    const respostaPendingDelete = await processarPendingDelete(phone, msg, sessao);

    if (respostaPendingDelete) {
      return respostaPendingDelete;
    }

    const respostaConsultaUsuario = await processarConsultaUsuario(phone, msg);

    if (respostaConsultaUsuario) {
      return respostaConsultaUsuario;
    }

    const respostaCadastro = await processarCadastro(phone, msg, sessao);

    if (respostaCadastro) {
      return respostaCadastro;
    }

    const respostaConta = await accountService.processarComandoConta({
      phone,
      sessao,
      texto: msg,
    });

    if (respostaConta) {
      return respostaConta;
    }

    const respostaCopiloto = await copilot.process(phone, sessao, msg);
    if (respostaCopiloto) return respostaCopiloto;

    const payroll = payrollReply(msg, dateParts(now()).year);
    if (payroll) return payroll;
    const watchlist = await watchlistService.process(sessao, msg);
    if (watchlist) return watchlist;
    try {
      const simulation = await simulatePurchase(sessao, msg);
      if (simulation) return simulation;
      const toPayday = await paydayBudget(sessao, msg);
      if (toPayday) return toPayday;
    } catch (err) {
      console.error('Erro ao simular compra:', errorSummary(err));
      return 'Não consegui carregar os dados da simulação. Tente novamente em instantes.';
    }

    if (isInstallmentProjectionCommand(msg)) {
      if (!hasValidAccessSession(sessao)) {
        return 'Entre com sua tag de 6 dígitos usando: entrar 123456';
      }
      try {
        return await projectInstallments(sessao);
      } catch (err) {
        console.error('Erro ao consultar agenda de parcelas:', errorSummary(err));
        return 'Não consegui carregar suas parcelas agora. Tente novamente em instantes.';
      }
    }

    // ── SEM SESSÃO VÁLIDA ──
    if (!hasValidAccessSession(sessao)) {
      const respostaPreferenciaRelatorioSemanal =
        await weeklyReportPreferencesService.processarPreferenciaRelatorioSemanal(sessao, msg);

      if (respostaPreferenciaRelatorioSemanal) {
        return respostaPreferenciaRelatorioSemanal;
      }

      const respostaCobranca = await chargeService.processarCobranca(sessao, msg);

      if (respostaCobranca) {
        return respostaCobranca;
      }

      const respostaAlerta = await alertService.processarComandoAlerta(sessao, msg);

      if (respostaAlerta) {
        return respostaAlerta;
      }

      const respostaConsultaGastos = await expenseQueryService.processarConsultaGastos(sessao, msg);

      if (respostaConsultaGastos) {
        return respostaConsultaGastos;
      }

      const respostaResumoMensal = await monthlySummaryService.processarResumoMensal(sessao, msg);

      if (respostaResumoMensal) {
        return respostaResumoMensal;
      }

      const respostaPerfilFinanceiro = await financialProfileService.processarPerfilFinanceiro(sessao, msg);

      if (respostaPerfilFinanceiro) {
        return respostaPerfilFinanceiro;
      }

      const respostaMetaEconomia = await savingsGoalService.processarMetaEconomia(sessao, msg);

      if (respostaMetaEconomia) {
        return respostaMetaEconomia;
      }

      const respostaPlanoSemanal = await weeklyPlannerService.processarPlanoSemanal(sessao, msg);

      if (respostaPlanoSemanal) {
        return respostaPlanoSemanal;
      }

      const respostaRelatorioSemanal = await weeklyReportService.processarRelatorioSemanal(sessao, msg);

      if (respostaRelatorioSemanal) {
        return respostaRelatorioSemanal;
      }

      const respostaAdvisorFinanceiro = await financialAdvisorService.processarAdvisorFinanceiro(sessao, msg);

      if (respostaAdvisorFinanceiro) {
        return respostaAdvisorFinanceiro;
      }

      const respostaIntencaoRoteada = mediaInfo ? null : await processarIntencaoRoteada(sessao, msg);

      if (respostaIntencaoRoteada) {
        return respostaIntencaoRoteada;
      }

      return `${TAG_ACCOUNT_REQUIRED_MESSAGE}

🌐 Site:
${SITE_URL}`;
    }

    const sessaoComPhone = sessionWithPhone(sessao, phone);

    const respostaAssistente = await assistantService.process(phone, sessaoComPhone, msg);

    if (respostaAssistente) {
      return respostaAssistente;
    }

    const respostaPreferenciaRelatorioSemanal =
      await weeklyReportPreferencesService.processarPreferenciaRelatorioSemanal(sessaoComPhone, msg);

    if (respostaPreferenciaRelatorioSemanal) {
      return respostaPreferenciaRelatorioSemanal;
    }

    const respostaCobranca = await chargeService.processarCobranca(sessaoComPhone, msg);

    if (respostaCobranca) {
      return respostaCobranca;
    }

    const respostaCategoriaPersonalizada = await processarCategoriaPersonalizada(sessaoComPhone, msg);

    if (respostaCategoriaPersonalizada) {
      return respostaCategoriaPersonalizada;
    }

    const respostaAlerta = await alertService.processarComandoAlerta(sessaoComPhone, msg);

    if (respostaAlerta) {
      return respostaAlerta;
    }

    if (isMonthlySummaryCommand(msg)) {
      await syncReceivedChargesBeforeSummary(sessaoComPhone);
    }

    const respostaResumoMensal = await monthlySummaryService.processarResumoMensal(sessaoComPhone, msg);

    if (respostaResumoMensal) {
      return respostaResumoMensal;
    }

    const respostaConsultaGastos = await expenseQueryService.processarConsultaGastos(sessaoComPhone, msg);

    if (respostaConsultaGastos) {
      return respostaConsultaGastos;
    }

    const respostaPerfilFinanceiro = await financialProfileService.processarPerfilFinanceiro(sessaoComPhone, msg);

    if (respostaPerfilFinanceiro) {
      return respostaPerfilFinanceiro;
    }

    const respostaMetaEconomia = await savingsGoalService.processarMetaEconomia(sessaoComPhone, msg);

    if (respostaMetaEconomia) {
      return respostaMetaEconomia;
    }

    const respostaPlanoSemanal = await weeklyPlannerService.processarPlanoSemanal(sessaoComPhone, msg);

    if (respostaPlanoSemanal) {
      return respostaPlanoSemanal;
    }

    const respostaRelatorioSemanal = isWeeklyReportCommand(msg)
      ? await assistantService.composeWeeklyReport(sessaoComPhone, msg)
      : null;

    if (respostaRelatorioSemanal) {
      return respostaRelatorioSemanal;
    }

    const respostaAdvisorFinanceiro = await financialAdvisorService.processarAdvisorFinanceiro(sessaoComPhone, msg);

    if (respostaAdvisorFinanceiro) {
      return respostaAdvisorFinanceiro;
    }

    // Com a IA conversacional ativa, o interpretador novo substitui o roteador antigo.
    const respostaIntencaoRoteada = mediaInfo || features.conversationalAi
      ? null
      : await processarIntencaoRoteada(sessaoComPhone, msg);

    if (respostaIntencaoRoteada) {
      return respostaIntencaoRoteada;
    }

    if ((mediaInfo?.type === 'audio' || mediaInfo?.type === 'image') && getContext()?.aiDisabled === true) {
      return AI_DISABLED_MEDIA_MESSAGE;
    }

    // ── ÁUDIO ──
    if (mediaInfo?.type === 'audio') {
      return await aiMediaService.processarAudio(
        phone,
        mediaInfo,
        (audioPhone, transcricao, audioMedia) => processarMensagem(audioPhone, transcricao, audioMedia, { ...options, nested: true })
      );
    }

    // ── IMAGEM ──
    if (mediaInfo?.type === 'image') {
      return await aiMediaService.processarImagemComFallback(mediaInfo, sessaoComPhone);
    }

    const respostaFixo = await fixedExpenseService.processarComandoFixo(sessaoComPhone, msg, {
      createPendingSelection: true,
    });

    if (respostaFixo) {
      if (respostaFixo?.pendingDelete) {
        await savePendingDeleteSession(phone, sessao, respostaFixo.pendingDelete);

        return respostaFixo.message;
      }

      return respostaFixo;
    }

    // ── HOJE ──
    if (isTodayCommand(msgMin)) {
      return await montarResumoHoje(sessaoComPhone);
    }

    // ── RESUMO ──
    if (isSummaryCommand(msgMin)) {
      await syncReceivedChargesBeforeSummary(sessaoComPhone);

      return await montarResumoFormatado(sessaoComPhone);
    }

    // ── LISTAR ──
    if (isListCommand(msgMin)) {
      return await montarListaGastos(sessaoComPhone);
    }

    if (isCancelCommand(msg)) {
      return NOTHING_TO_CANCEL;
    }

    // ── APAGAR ──
    if (isDeleteCommand(msgMin)) {
      const respostaParcelamento = await buscarParcelamentosParaApagar(sessaoComPhone, msg, {
        createPendingSelection: true,
      });

      if (respostaParcelamento) {
        if (respostaParcelamento?.pendingDelete) {
          await savePendingDeleteSession(phone, sessao, respostaParcelamento.pendingDelete);

          return respostaParcelamento.message;
        }

        return respostaParcelamento;
      }

      const respostaApagar = await apagarGastoPorTexto(sessaoComPhone, msg, {
        createPendingSelection: true,
      });

      if (respostaApagar?.pendingDelete) {
        await savePendingDeleteSession(phone, sessao, respostaApagar.pendingDelete);

        return respostaApagar.message;
      }

      return respostaApagar;
    }

    // ── PARCELAMENTO ──
    if (isParcelamento(msg)) {
      const parcela = parsearParcelamento(msg, todayIso());

      if (parcela) {
        return await registrarParcelamentoComAlertas(sessaoComPhone, parcela);
      }

      if (isInstallmentAttempt(msg)) {
        return INSTALLMENT_HELP;
      }
    }

    // ── PARSER SIMPLES ──
    const varios = isParcelamento(msg) ? null : parsearVariosGastos(msg, todayIso());

    if (varios) {
      return await registrarVariosGastos(sessaoComPhone, varios);
    }

    const gasto = isParcelamento(msg) ? null : parsearGasto(msg, todayIso());

    if (gasto) {
      const category = await classificarCategoriaDoGastoParseado(sessaoComPhone, msg, gasto.desc);

      return await registrarGastoComAlertas(sessaoComPhone, {
        cat: category,
        data: todayIso(),
        ...gasto,
      }, 'texto');
    }

    const faltaAlgo = isParcelamento(msg) ? null : await copilot.askMissing(sessaoComPhone, msg);

    if (faltaAlgo) {
      return faltaAlgo;
    }

    // ── IA CONVERSACIONAL (DeepSeek com consentimento) ──
    const respostaConversa = await assistantService.processFallback(phone, sessaoComPhone, msg);

    if (respostaConversa) {
      return respostaConversa;
    }

    // ── IA ──
    const respostaIA = features.conversationalAi
      ? undefined
      : await aiMediaService.processarTextoComIA(msg, sessaoComPhone);

    if (respostaIA !== undefined) {
      return respostaIA;
    }

    return `🤔 Não entendi. Tente:
_gastei 50 almoço_
_35 uber_
_apagar último_

Ou *ajuda* para ver os comandos.`;
  }

  // Relatório automático: usa a personalidade e o consentimento de cada usuário.
  async function gerarRelatorioSemanal(session, text = 'relatório da semana') {
    const context = await assistantService.requestContext(session);

    return await runWithContext(context, () => assistantService.composeWeeklyReport(session, text));
  }

  // Envio automático da semana. Sem dados para o fechamento, segue o relatório de sempre.
  async function gerarFechamentoSemanal(session, text, { phone } = {}) {
    let closing = null;

    try {
      closing = await copilot.weeklyClosing(session, phone);
    } catch (err) {
      console.error('Erro ao montar o fechamento semanal:', errorSummary(err));
    }

    return closing || await gerarRelatorioSemanal(session, text);
  }

  return {
    MESES,
    apagarGastoPorId,
    dateParts,
    gerarFechamentoSemanal,
    gerarRelatorioSemanal,
    getGastosMesComIds,
    obligationService: assistantService.obligationService,
    panel: copilot.panel,
    processarMensagem,
  };
}

module.exports = {
  createBotService,
};
