'use strict';

const { errorSummary } = require('./error-summary');
const { createAiGateway } = require('./ai/ai-gateway');
const { createAiProviderRouter } = require('./ai/ai-provider-router');
const { createCircuitBreaker } = require('./ai/circuit-breaker');
const { createConversationContext } = require('./ai/conversation-context');
const { NOT_UNDERSTOOD } = require('./agent/signals');
const { createCostTracker } = require('./ai/cost-tracker');
const { createUsageLimits } = require('./ai/usage-limits');
const { createDeepseekClient } = require('./ai/deepseek-client');
const { getContext, runWithContext } = require('./ai/request-context');
const {
  isCancelCommand,
  isDeleteCommand,
  isInstallmentAttempt,
  isListCommand,
  isParcelamento,
  isSummaryCommand,
  isTodayCommand,
} = require('./bot/commands');
const { createAccountNotices } = require('./bot/account-notices');
const { createAccountService } = require('./bot/account-service');
const { isPlanCommand } = require('./bot/advisor-service');
const { createAlertService } = require('./bot/alert-service');
const { createAiMediaService } = require('./bot/ai-media-service');
const { saidAmounts } = require('./bot/amount-text');
const { createAssistantService } = require('./bot/assistant-service');
const { readCardTalk } = require('./bot/card-talk');
const { validCategories } = require('./bot/categories');
const { createChargeService } = require('./bot/charge-service');
const { createCopilotService } = require('./bot/copilot-service');
const { MESES, createDateUtils } = require('./bot/date-utils');
const { parseDeleteAnswer } = require('./bot/delete-answer');
const { asksWhoIAm, everydayCommand, isGreeting, plainWords, smallTalkReply, thanksReply, withoutCourtesy } = require('./bot/everyday-phrases');
const { createExpenseService } = require('./bot/expense-service');
const { createExpenseQueryService } = require('./bot/expense-query-service');
const { firstName, formatDateBr, formatMoney } = require('./bot/finance-utils');
const { createFinancialAdvisorService } = require('./bot/financial-advisor-service');
const { createFinancialProfileService } = require('./bot/financial-profile-service');
const { createFixedExpenseService } = require('./bot/fixed-expense-service');
const { moneyLine } = require('./bot/free-balance-service');
const { createHelp } = require('./bot/help');
const { createIntentRouterService } = require('./bot/intent-router-service');
const { glossaryReply } = require('./bot/money-glossary');
const { createMonthlySummaryService, isMonthlySummaryCommand } = require('./bot/monthly-summary-service');
const { createLastMessage } = require('./bot/last-message');
const { moneyTalk } = require('./bot/money-talk');
const { createOpenQuestion, isShortAnswer } = require('./bot/open-question');
const { payrollReply } = require('./bot/payroll-service');
const { formatPhone } = require('./bot/phone');
const { createInstallmentProjection, isInstallmentProjectionCommand } = require('./bot/installment-projection');
const { DONE: DUPLICATE_MESSAGE_REPLY, UNFINISHED: UNFINISHED_MESSAGE_REPLY } = require('./bot/repeated-message');
const { createSavingsGoalService } = require('./bot/savings-goal-service');
const { createSerialQueue } = require('./bot/serial-queue');
const { normalizeText } = require('./bot/text-utils');
const { createWeeklyPlannerService } = require('./bot/weekly-planner-service');
const { createNotifier } = require('./bot/notifier');
const { createUserDataStore, hasOpenQuestion } = require('./bot/user-data');
const { createVoice, currentStyle, greeting, unknown, promptStyle: voicePrompt } = require('./bot/voice');
const { createWatchlistService } = require('./bot/watchlist-service');
const { createWeeklyReportPreferencesService } = require('./bot/weekly-report-preferences-service');
const { createWeeklyReportService, isWeeklyReportCommand } = require('./bot/weekly-report-service');
const welcome = require('./bot/welcome');
const { couldBeAnAnswer, isClearExpense, parsearGasto, parsearParcelamento, parsearVariosGastos, pedidosJuntos, soundsLikeTalk } = require('./expense-parser');
const { createAccessKeys } = require('./platform/access-keys');
const { createAppAccess, richTopic } = require('./platform/app-access');
const { createAppLinks } = require('./platform/app-links');
const { createAuditLog } = require('./platform/audit-log');
const { createChangeFeed } = require('./platform/changes');
const { createChatView } = require('./platform/chat-view');
const { createEntitlements } = require('./platform/entitlements');
const { createMetrics } = require('./platform/metrics');
const { DEFAULT_PLANS, resolvePlans } = require('./platform/plans');
const { CODE: DEVICE_CODE, createDevicePairing } = require('./platform/device-pairing');
const { createDeviceSessions } = require('./platform/device-sessions');
const { createIdentity } = require('./platform/identity');
const { createPublicIds } = require('./platform/api/public-ids');
const { createIdempotencyStore } = require('./services/idempotency-store');
const { createTransactionStore } = require('./services/transaction-store');
const {
  DEFAULT_GROUP,
  createUserService,
  isValidEmail,
  normalizeEmail,
  normalizeAccessTag,
} = require('./services/user-service');

const SIGNUP_OFFER = 'signup_offer';
const SIGNUP_ASK_NAME = 'signup_ask_name';
const SIGNUP_ASK_EMAIL = 'signup_ask_email';
const SIGNUP_CONFIRM = 'signup_confirm';
const SIGNUP_STEPS = new Set([
  SIGNUP_OFFER,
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
  'codigo de acesso',
  'meu codigo',
  'meu codigo de acesso',
  'qual e o meu codigo',
  'qual meu codigo',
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
const SITE_COMMAND = /^(?:(?:abrir |ver )?(?:o )?site|link do site)$/;
const FIND_TAG_COMMAND_PATTERN = /^(buscar|procurar|encontrar) tag(?: (.+))?$/;
// Só atende o primeiro pedido de antes da conta se ele ainda for recente.
const FIRST_REQUEST_TTL_MS = 60 * 60 * 1000;
const INSTALLMENT_HELP = 'Para anotar um parcelamento, me diga o valor total e em quantas vezes. Exemplo: *comprei TV 1200 em 12x*.';
const MAX_EXPENSES_PER_MESSAGE = 15;
const MAX_ROUNDS = 2;
const MAX_REQUESTS_PER_MESSAGE = 5;
// Avisos fixos de quando a conversa livre com a IA atingiu o teto de uso da pessoa.
const PERSONAL_LIMIT = new Set(['limite_diario_usuario', 'limite_mensal_usuario']);
const DAILY_LIMIT_NOTICE = 'Por hoje a conversa livre chegou ao limite de uso. Ela volta amanhã.\nOs comandos continuam funcionando normalmente, como *gastei 30 no mercado* e *quanto posso gastar?* Para ver todos: *ajuda*';
const MONTHLY_LIMIT_NOTICE = 'A conversa livre chegou ao limite de uso deste mês. Ela volta no mês que vem.\nOs comandos continuam funcionando normalmente, como *gastei 30 no mercado* e *quanto posso gastar?* Para ver todos: *ajuda*';
const NOTHING_TO_CANCEL = 'Não há nenhuma pergunta em aberto para cancelar.\nPara voltar atrás no que você acabou de anotar, envie *desfazer*.';
// Como um arquivo aparece na conversa guardada.
const SENT_MEDIA = { contact: '[contato]', 'file-unsupported': '[arquivo]', image: '[foto]', 'invoice-csv': '[arquivo]', 'statement-ofx': '[arquivo]' };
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
  delete cleaned.primeiroPedido;
  delete cleaned.primeiroPedidoEm;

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

function myProfileMessage(user, { siteFollowsBot }) {
  return [
    'Seu perfil no SalvaMoney:',
    '',
    `Nome: ${user.name || '-'}`,
    `WhatsApp: ${formatPhone(user.phone) || '-'}`,
    ...(user.email ? [`E-mail: ${user.email}`] : []),
    ...(siteFollowsBot ? [`Código para o site: ${user.tag || user.shareTag || '-'}`] : []),
    '',
    'Sua conta é este número de WhatsApp.',
  ].join('\n');
}

function missingSearchTagMessage() {
  return [
    'Envie o código que deseja buscar.',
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
    `Código: ${user.tag || user.shareTag || shareTag}`,
  ].join('\n');
}

function notFoundShareTagMessage() {
  return [
    'Não encontrei ninguém com esse código.',
    '',
    'Confira se digitou corretamente.',
  ].join('\n');
}

function createBotService({
  aiGateway: providedAiGateway,
  // Contagens da IA para o operador (src/ai/ai-metrics.js). Null: a tela do operador não mostra essa parte.
  aiMetrics = null,
  braveClient,
  circuitBreaker: providedCircuitBreaker,
  config: givenConfig,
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
  // O painel web (APP_WEB_URL). Com ele, "painel" abre o aplicativo publicado, e não mais a página antiga do bot.
  const appLinks = createAppLinks({ baseUrl: givenConfig.appWebUrl });
  const config = appLinks.isOn ? { ...givenConfig, features: { ...givenConfig.features, webPanel: true } } : givenConfig;
  const SITE_URL = config.siteUrl;
  // O número de WhatsApp do próprio bot: vem da configuração ou da primeira mensagem recebida.
  let ownPhone = String(config.botPhone || '').replace(/\D/g, '');
  const TIME_ZONE = config.timeZone;
  const features = config.features || {};
  const panelIsOn = Boolean(appLinks.isOn || (features.webPanel && config.panelUrl));
  // O site lê o Firebase. Com os dados no Postgres, ele fica parado no tempo: quem mostra tudo é o painel.
  const siteFollowsBot = config.storageBackend !== 'postgres' && !appLinks.isOn;
  const siteLines = siteFollowsBot ? `🌐 Site:\n${SITE_URL}` : '';
  const panelLine = panelIsOn ? '🌐 Para ver tudo no navegador, envie *painel*' : '';
  const helpReply = createHelp({ features, seeMore: ({ hasAccount }) => siteLines || (hasAccount ? panelLine : '') });
  const { getSession, saveSession } = sessionStore;
  // As operações do banco, que também anotam o que mudou em cada conta: é o que mantém em dia um painel aberto.
  const changes = createChangeFeed({ db, firebaseOps: firebaseOps || defaultFirebaseOps(), monthIndexMode: config.monthIndexMode, now });
  const { ref, get, push, set, update, remove, transaction } = changes.ops;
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
        ...(aiMetrics ? { metrics: aiMetrics } : {}),
        usageLimits: typeof transaction === 'function'
          // Com os planos ligados, o teto de IA de cada conta é o do plano dela.
          ? createUsageLimits({ config, db, firebaseOps: { get, ref, transaction, update }, limitsFor: async (tag) => await entitlements.aiLimitsFor(tag), logger, now })
          : null,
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
  const todayIso = (date = now()) => dateUtils.todayIso(date);
  const remember = async (session, paths, options) => await copilot.remember(session, paths, options);
  const watchlistService = createWatchlistService({ db, firebaseOps: { get, ref, remove, set }, now, remember });
  // O gasto de uma conta dividida só muda junto com a cobrança. As contas com amigos são montadas mais abaixo.
  const sharedExpense = {
    billsOf: async (tag) => await assistantService.sharedExpense.billsOf(tag),
    whyFixed: async (tag, expense) => await assistantService.sharedExpense.whyFixed(tag, expense),
    whyKeep: async (tag, expenses) => await assistantService.sharedExpense.whyKeep(tag, expenses),
  };
  const expenseService = createExpenseService({
    dateUtils,
    db,
    firebaseOps: { get, push, ref, remove, set },
    keepDeleted: async (session, expenses) => await copilot.keepDeleted(session, expenses),
    learnedCategory: async (session, description) => await copilot.learnedCategory(session, description),
    now,
    onCategoryRemoved: async (session, name) => await copilot.forgetCategory(session, name),
    onSaved: async (session, path) => await copilot.onExpenseSaved(session, path),
    queue: async (session, task) => await copilot.inLine(session, task),
    remember,
    // Com o painel novo, quem decide quando vale a pena falar dele é src/platform/app-access.js.
    seeMore: siteFollowsBot ? `🌐 Ver no site:\n${SITE_URL}` : appLinks.isOn ? '' : panelLine,
    whyKeep: sharedExpense.whyKeep,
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
  const projectInstallments = createInstallmentProjection({ dateUtils, listExpenses, now });
  const fixedExpenseService = createFixedExpenseService({
    dateUtils,
    db,
    firebaseOps: { get, push, ref, remove, set, update },
    remember,
  });
  const expenseQueryService = createExpenseQueryService({
    dateUtils,
    db,
    firebaseOps: { get, ref },
  });
  const financialProfileService = createFinancialProfileService({
    afterIncome: async (session, options) => await copilot.afterIncome(session, options),
    askIncome: async (session, question) => await copilot.askIncome(session, question),
    db,
    firebaseOps: { get, ref, update },
    now: () => now().toISOString(),
    remember,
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
  // Toda resposta que fala do que sobra usa o mesmo saldo livre.
  const loadFreeBalance = async (session) => await copilot.freeBalance(session);
  const financialAdvisorService = createFinancialAdvisorService({
    aiProviderRouter,
    dateUtils,
    db,
    firebaseOps: { get, ref },
    loadFreeBalance,
    savingSpots: (session, text) => copilot.savingSpots(session, text),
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
    loadFreeBalance,
    now: () => now().toISOString(),
    remember,
  });
  const weeklyPlannerService = createWeeklyPlannerService({
    aiProviderRouter,
    dateUtils,
    db,
    firebaseOps: { get, ref },
    loadFreeBalance,
    now,
  });
  const weeklyReportService = createWeeklyReportService({
    aiProviderRouter,
    dateUtils,
    db,
    firebaseOps: { get, ref },
    loadFreeBalance,
    now,
  });
  const weeklyReportPreferencesService = createWeeklyReportPreferencesService({
    db,
    firebaseOps: { get, ref, update },
    remember,
  });
  const alertService = createAlertService({
    dateUtils,
    db,
    firebaseOps: { get, push, ref, update },
    now,
    onPassed: async (session, alerta, total) => await accountNotices.limitPassed(session, alerta, total),
    remember,
  });
  // O que outra pessoa já recebeu não volta atrás. O aviso fica marcado para "desfazer" não mexer em outro gasto.
  const markNotified = (send) => async (...args) => {
    const context = getContext();

    if (context) {
      context.avisou = true;
    }

    return await send(...args);
  };
  const notifyPerson = typeof notificationSender === 'function' ? Object.assign(markNotified(notificationSender),
    // O canal que informa o id da mensagem e mostra botões oferece também esta forma de enviar.
    typeof notificationSender.tracked === 'function' ? { tracked: markNotified(notificationSender.tracked) } : {}) : notificationSender;
  // O que só a própria pessoa recebe não prende o "desfazer" dela.
  const notifyOwner = createNotifier({ logger, notificationSender });
  const chargeService = createChargeService({
    dateUtils,
    db,
    firebaseOps: { get, push, ref, set, update },
    friendsOnly: Boolean(config.features?.friends && config.features?.splits),
    notificationSender: notifyPerson,
    // O serviço das regras novas é criado mais abaixo, junto com o assistente.
    obligations: () => assistantService.obligationService,
  });
  const userService = providedUserService || createUserService({
    db,
    firebaseOps: { get, ref, set, update },
  });
  const accountService = createAccountService({
    db,
    firebaseOps: { get, ref, set },
    saveSession,
    todayIso,
    userService,
  });
  const questions = createOpenQuestion({ getSession, now, saveSession });
  const voice = createVoice({ logger, now, userData: createUserDataStore({ db, firebaseOps: { get, ref, update } }) });
  const lastMessage = createLastMessage({ isLastQuestion: questions.isLast, now });
  // O registro das operações sensíveis de cada conta, que a própria pessoa consulta.
  const platformOps = { get, push, ref, remove, set, transaction, update };
  const audit = createAuditLog({ db, firebaseOps: platformOps, now });
  // O que cada conta pode fazer pelo plano dela. Desligado (o padrão), nada é limitado por plano.
  const entitlements = createEntitlements({
    audit,
    db,
    defaultPlan: config.plans?.defaultPlan,
    enabled: config.plans?.enabled === true && typeof transaction === 'function',
    firebaseOps: platformOps,
    now,
    pepper: config.webhookToken || '',
    plans: resolvePlans(config.plans?.json).plans || DEFAULT_PLANS,
    timeZone: TIME_ZONE,
  });
  // Contagens do sistema para o operador. Só números: nenhum valor, texto ou telefone.
  const metrics = createMetrics({ db, firebaseOps: platformOps, logger, now, pepper: config.webhookToken || '', timeZone: TIME_ZONE });
  const copilot = createCopilotService({
    alertsFor: alertService.verificarAlertas,
    audit,
    bank: config.bank,
    bankLimitFor: entitlements.bankLimitFor,
    categoryFor: expenseService.categoryFor,
    listTags: async () => Object.keys((await get(ref(db, 'grupos/SALVAMONEY/usuarios'))).val() || {}),
    onImported: () => metrics.bump('importacoes'),
    dateUtils,
    db,
    env,
    features,
    fetchImpl,
    firebaseOps: { get, ref, transaction, update },
    getSession,
    loadFriends: async (session) => await assistantService.activeFriends(session),
    logger,
    nodeEnv: config.nodeEnv,
    notificationSender: notifyPerson,
    now,
    onGoalReached: async (session, goal) => await accountNotices.goalReached(session, goal),
    tell: async (tag, message) => await assistantService.outbox.say(tag, message),
    panelUrl: config.panelUrl,
    pluggy: config.pluggy,
    questions,
    registerExpense: registrarGastoComAlertas,
    removeCopy: expenseService.removeCopy,
    runElsewhere: async (session, command) => await financialProfileService.processarPerfilFinanceiro(session, command) ||
      await fixedExpenseService.processarComandoFixo(session, command) || await alertService.processarComandoAlerta(session, command),
    saveSession,
    sharedExpense,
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
  // Contas fora do WhatsApp: id global, aparelhos conectados e o registro das operações sensíveis.
  // Só o pareamento depende da API do aplicativo estar ligada; ver e remover aparelhos vale sempre.
  const identity = createIdentity({ db, firebaseOps: platformOps, now });
  const publicIds = createPublicIds({ db, firebaseOps: platformOps, now });
  const deviceSessions = createDeviceSessions({ db, firebaseOps: platformOps, getSession, now });
  const devicePairing = createDevicePairing({
    audit, botPhone: () => ownPhone, db, deviceSessions, firebaseOps: platformOps, getSession, now,
    // O aviso não atrasa nem impede a entrada: se o WhatsApp falhar, a pessoa entra do mesmo jeito.
    onPinLogin: async ({ device, phone, tag }) => {
      const time = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', hourCycle: 'h23', minute: '2-digit', timeZone: TIME_ZONE }).format(now());

      const invite = await accountNotices.invite(tag).catch(() => '');

      await notifyOwner(phone, [
        '🔐 *Entraram na sua conta pelo painel*', `Aparelho: ${device} · às ${time}`, '',
        'Foi você? Então está tudo certo. Se não foi, envie *desconectar todos os aparelhos* agora.', ...(invite ? ['', `🔔 ${invite}`] : []),
      ].join('\n'));
    },
  });
  const appAccess = createAppAccess({
    closeOld: async (session) => await copilot.panel.close(session), devicePairing, deviceSessions, links: appLinks, nameOf: async (session) => await nomeDeQuemFala(session), now,
  });
  // Chaves que a pessoa cria para outro programa ler os dados dela. Ver e revogar vale sempre.
  const accessKeys = createAccessKeys({ audit, db, firebaseOps: platformOps, getSession, now });
  const assistantService = createAssistantService({
    afterIncome: copilot.afterIncome,
    audit,
    afterSplit: copilot.afterSplit,
    aiGateway,
    askExpense: copilot.askExpense,
    // O que cada parte guarda fora dos dados da pessoa e precisa sumir junto com a conta.
    bankDeletion: async (record) => ({
      ...await copilot.bankDeletion(record),
      ...(record?.tag ? {
        ...await deviceSessions.deletionPaths(record.tag), ...await accessKeys.deletionPaths(record.tag), ...await identity.deletionPaths(record.tag),
        ...entitlements.deletionPaths(record.tag),
      } : {}),
    }),
    botPhone: () => ownPhone,
    braveClient,
    config,
    conversationContext,
    costTracker,
    dateUtils,
    db,
    expenseService,
    firebaseOps: { get, push, ref, remove, set, transaction, update },
    getSession,
    // O PIN de acesso (entrar no painel) é outra coisa. Quando ele existe, o bot sabe explicar a diferença.
    hasAccessPin: typeof devicePairing.issuePin === 'function',
    idempotencyStore,
    loadFacts: copilot.moneyFacts,
    loadFreeBalance,
    logger,
    notificationSender: notifyPerson,
    now,
    pendingHandlers: {
      // A liberação de um aparelho sai com o texto do servidor, sem passar pela IA.
      device_link: async (answer) => {
        Object.assign(getContext() || {}, { literal: true });

        return await devicePairing.answer(answer);
      },
    },
    personalName: copilot.personalName,
    // A IA recebe o tom da conversa (formal, leve, sem emoji) junto do que a pessoa já contou de si.
    personalStyle: async (tag) => [voicePrompt(currentStyle()), await copilot.personalStyle(tag)].filter(Boolean).join(' '),
    questions,
    registrarGasto: registrarGastoComAlertas,
    remember,
    // Comando montado pelo bot a partir do que a IA entendeu. Ele não volta para a IA.
    runCommand: async (session, command) => await processarMensagemInterna(session.phone, command, null, { understood: true }),
    // O mesmo comando, pedido por uma ferramenta do agente: se o motor de regras não reconhecer, avisa em vez de responder "não entendi".
    runForAgent: async (session, command) => await processarMensagemInterna(session.phone, command, null, { agentFallback: true, understood: true }),
    saveSession,
    suggestCommand: copilot.suggest,
    summaryHandler: (session) => monthlySummaryService.processarResumoMensal(session, 'resumo do mês'),
    transactionStore: createTransactionStore({
      db,
      firebaseOps: { get, push, ref, remove, set },
      monthKey: dateUtils.monthKey,
    }),
    weeklyReportService,
  });
  // O que aconteceu na conta da própria pessoa fora da conversa do WhatsApp.
  const accountNotices = createAccountNotices({
    dateUtils,
    db,
    enabled: config.features?.accountNotices === true,
    firebaseOps: { get, ref, update },
    goalNow: async ({ tag }, id) => await copilot.goalText(tag, id),
    hours: assistantService.noticeHours,
    invoicesNow: copilot.invoicesNow,
    limitNow: alertService.passedText,
    localHour: assistantService.localHour,
    logger,
    notify: notifyOwner,
    now,
    outbox: assistantService.outbox,
    passLimits: alertService.verificarAlertas,
    remember,
    userData: createUserDataStore({ db, firebaseOps: { get, ref, update } }),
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

  // As confirmações de gasto e de parcelamento começam assim. Uma pergunta ("qual foi o valor?"), não.
  function shouldCheckAlerts(response) {
    return typeof response === 'string' && /^(?:✅|💳)/u.test(response);
  }

  async function appendAlertMessages(response, session) {
    try {
      const alertMessages = await alertService.verificarAlertas(session);

      return alertMessages.length
        ? [response, ...alertMessages].join('\n\n')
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
    const { messageId, parte = '' } = getContext() || {};
    const tag = normalizeAccessTag(session?.tag || session?.user);

    if (!idempotencyStore || !messageId || !tag) {
      return await execute();
    }

    const { duplicate, result, unfinished } = await idempotencyStore.run({
      execute,
      key: `msg:${messageId}:${tipo}${parte && `:${parte}`}`,
      scope: tag,
      tipo,
    });

    if (duplicate) {
      copilot.markSaved();
    }

    if (!duplicate) {
      return result;
    }

    return unfinished ? UNFINISHED_MESSAGE_REPLY : DUPLICATE_MESSAGE_REPLY;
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
      const saved = await appendPersonalityComment(
        await appendAlertMessages([response, repeated].filter(Boolean).join('\n\n'), session), session);

      return [saved, await copilot.askAfterPaying(session)].filter(Boolean).join('\n\n');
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
        `Se algum estiver errado: *apagar ${typed[0].desc}*${lines.length > 1 ? '. Para tirar todos: *desfazer*' : ''}`,
      ].join('\n') : '';

      return [
        await appendAlertMessages([summary, ...notes].filter(Boolean).join('\n\n'), session), await copilot.askAfterPaying(session),
      ].filter(Boolean).join('\n\n');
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

      copilot.markSaved();

      const balance = await loadFreeBalance(session).catch((err) => {
        console.error('Erro ao calcular o saldo livre depois do parcelamento:', errorSummary(err));
        return null;
      });

      return await appendAlertMessages([response, balance && moneyLine(balance)].filter(Boolean).join('\n\n'), session);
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

  // Quem saiu de propósito só volta quando pedir: a entrada automática respeita isso.
  async function logoutAccountSession(phone, sessao) {
    await saveSession(phone, { ...(clearAccountSessionFields(sessao) || {}), saiu: true });

    return welcome.loggedOut();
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

  async function processarPendingDelete(phone, msg, sessao) {
    // Áudio e foto chegam sem texto: o que eles dizem é tratado depois da leitura.
    if (!hasPendingDelete(sessao) || !msg) {
      return null;
    }

    const { pendingDelete } = sessao;
    const { candidates = [], installment, type } = pendingDelete;
    const { cancel, option, yes } = parseDeleteAnswer(msg, candidates) || {};
    const current = sessionWithPhone(sessao, phone);

    if (cancel) {
      await clearPendingDeleteSession(phone, sessao);

      return 'Exclusão cancelada. Nenhum gasto foi apagado.';
    }

    if (type === 'installment_confirmation') {
      if (!yes) {
        return 'Responda SIM para confirmar ou CANCELAR.';
      }

      const resposta = await apagarParcelamentoSelecionado(current, installment);

      await clearPendingDeleteSession(phone, sessao);

      return resposta;
    }

    const chosen = candidates[option - 1];

    if (!chosen) {
      return pendingDeleteInvalidChoiceMessage(pendingDelete);
    }

    if (type === 'installment_selection') {
      await savePendingDeleteSession(phone, sessao, { type: 'installment_confirmation', installment: chosen });

      return installmentConfirmationMessage(chosen);
    }

    const resposta = type === 'fixed_expense_selection'
      ? await fixedExpenseService.removerFixoSelecionado(current, chosen)
      : await apagarGastoSelecionado(current, chosen);

    await clearPendingDeleteSession(phone, sessao);

    return resposta;
  }

  async function processarConsultaUsuario(phone, msg, sessao) {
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

    const existingUser = sessao?.saiu ? null : await userService.getUserByPhone(phone);

    // Sem conta, ou fora dela, quem responde é a recepção.
    if (!existingUser) {
      return null;
    }

    const user = hasValidAccessSession(sessao) ? existingUser : (await entrarNaConta(phone, existingUser)).user;

    return isMyTagCommand(msg)
      ? welcome.accessCode({ code: user.tag || user.shareTag, siteFollowsBot })
      : myProfileMessage({ ...user, phone: user.phone || phone }, { siteFollowsBot });
  }

  const tagOf = (user) => user.tag || user.shareTag;

  // Entra na conta do número. Cadastro antigo, ainda sem código interno, ganha o seu aqui.
  async function entrarNaConta(phone, existingUser) {
    const user = normalizeAccessTag(tagOf(existingUser))
      ? existingUser
      : await userService.getOrCreateUserByPhone(phone, { email: existingUser.email, name: existingUser.name });

    return { session: await accountService.saveAccessSession(phone, user), user };
  }

  // A conta é o próprio número: quem já tem conta entra sem digitar nada.
  async function entrarSozinho(phone, sessao) {
    if (hasValidAccessSession(sessao) || sessao?.saiu) {
      return sessao;
    }

    try {
      const existingUser = await userService.getUserByPhone(phone);

      if (!existingUser) {
        return sessao;
      }

      return (await entrarNaConta(phone, existingUser)).session;
    } catch (err) {
      console.error('Erro ao entrar na conta pelo número:', errorSummary(err));

      return sessao;
    }
  }

  // "Entrar", sem código: a conta é a deste número.
  async function processarEntrada(phone, msg, sessao) {
    if (!welcome.wantsLogin(msg)) {
      return null;
    }

    if (hasValidAccessSession(sessao)) {
      return `Você já está na sua conta${sessao.name ? `, ${firstName(sessao.name)}` : ''}. 🙂 É só me chamar por aqui.`;
    }

    const existingUser = await userService.getUserByPhone(phone);

    if (!existingUser) {
      await saveSignupSession(phone, sessao, { signupStep: SIGNUP_OFFER });

      return welcome.noAccountHere();
    }

    const { user } = await entrarNaConta(phone, existingUser);

    return welcome.backIn({ name: firstName(user.name) });
  }

  // O que a pessoa pediu antes de ter conta: atende agora, se foi há pouco e se for um registro.
  async function atenderPrimeiroPedido(phone, sessao, options) {
    const { primeiroPedido, primeiroPedidoEm } = sessao || {};

    if (!primeiroPedido || !(now().getTime() - Date.parse(primeiroPedidoEm) < FIRST_REQUEST_TTL_MS)) {
      return '';
    }

    if (!hasValidAccessSession(await getSession(phone))) {
      return '';
    }

    const hadSaved = Boolean(getContext()?.anotados);

    try {
      const reply = await processarMensagemInterna(phone, primeiroPedido, null, { ...options, isPart: true });

      // Só mostra se virou um registro. Uma pergunta antiga ou um "não entendi" não entram na boas-vindas.
      return !hadSaved && getContext()?.anotados && reply
        ? `E sobre o que você me mandou antes (_${primeiroPedido}_):\n\n${reply}`
        : '';
    } catch (err) {
      console.error('Erro ao atender o primeiro pedido depois do cadastro:', errorSummary(err));

      return '';
    }
  }

  // Cria a conta do número (ou devolve a que já existe). A criação entra na atividade da conta.
  async function criarContaDoNumero(phone, data) {
    const existed = Boolean(await userService.getUserByPhone(phone));
    const user = await userService.getOrCreateUserByPhone(phone, data);

    if (!existed) {
      await audit.record(tagOf(user), 'whatsapp_vinculado', { detalhe: `número com final ${String(phone).slice(-4)}` });
      metrics.bump('contasNovas');
      // Quem acabou de criar a conta já conta como conta ativa do dia.
      metrics.seen(normalizeAccessTag(tagOf(user)));
      await assistantService.createFriendPin(tagOf(user));
    }

    return user;
  }

  async function createAccountAndSession(phone, sessao, name, options = {}) {
    const user = await criarContaDoNumero(phone, { name });
    const tag = tagOf(user);

    await saveSession(phone, {
      group: DEFAULT_GROUP,
      user: tag,
      name: user.name || name,
      tag,
      updatedAt: todayIso(),
    });

    const newSession = { group: DEFAULT_GROUP, name: user.name || name, phone, tag, user: tag };
    const invites = await assistantService.invitesWaiting(newSession).catch((err) => {
      console.error('Erro ao buscar convites de amizade de antes do cadastro:', errorSummary(err));

      return '';
    });

    return [
      welcome.created({
        code: tag, friends: Boolean(features.friends), name: firstName(user.name || name), showCode: siteFollowsBot,
      }),
      invites,
      await atenderPrimeiroPedido(phone, sessao, options),
    ].filter(Boolean).join('\n\n');
  }

  async function startSignup(phone, sessao, name = '', options = {}) {
    if (hasValidAccessSession(sessao)) {
      return welcome.alreadyHasAccount({ code: sessao.tag || sessao.user, name: firstName(sessao.name), showCode: siteFollowsBot });
    }

    const existingUser = await userService.getUserByPhone(phone);

    if (existingUser) {
      const { user } = await entrarNaConta(phone, existingUser);

      return welcome.alreadyHasAccount({ code: tagOf(user), name: firstName(user.name), showCode: siteFollowsBot });
    }

    const validName = welcome.readName(name);

    if (validName) {
      return await createAccountAndSession(phone, sessao, validName, options);
    }

    await saveSignupSession(phone, sessao, {
      signupStep: SIGNUP_ASK_NAME,
      pendingName: null,
      pendingEmail: null,
    });

    return welcome.askName();
  }

  async function processarCadastro(phone, msg, sessao, options = {}) {
    const signupActive = isSignupActive(sessao);
    const signupStart = parseSignupStartCommand(msg);
    const hasAccount = hasValidAccessSession(sessao);

    // "Criar conta" vale a qualquer momento, inclusive no meio da conversa de boas-vindas.
    if (signupStart || (!hasAccount && welcome.wantsSignup(msg))) {
      return await startSignup(phone, sessao, signupStart?.name || '', options);
    }

    if (!signupActive) {
      return null;
    }


    if (sessao.signupStep === SIGNUP_OFFER) {
      const { no, yes } = welcome.readOffer(msg);

      if (yes) {
        return await startSignup(phone, sessao, '', options);
      }

      if (no) {
        await clearSignupSession(phone, sessao);

        return welcome.declined();
      }

      // Outro assunto: a recepção responde e lembra da conta.
      return null;
    }

    if (isSignupCancelCommand(msg)) {
      await clearSignupSession(phone, sessao);

      return 'Tudo bem, deixei o cadastro para depois. Quando quiser, é só enviar *criar conta*.';
    }

    if (sessao.signupStep === SIGNUP_ASK_NAME) {
      const name = welcome.readName(msg);

      if (!name) {
        return welcome.readOffer(msg).yes ? welcome.askName() : welcome.askNameAgain();
      }

      return await createAccountAndSession(phone, sessao, name, options);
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
          'Como posso te chamar?',
        ].join('\n');
      }

      if (msg !== '1') {
        return [
          'Responda:',
          '1 - Confirmar',
          '2 - Corrigir',
        ].join('\n');
      }

      const user = await criarContaDoNumero(phone, {
        name: sessao.pendingName,
        email: sessao.pendingEmail,
      });

      await accountService.saveAccessSession(phone, user);

      return welcome.created({
        code: tagOf(user), friends: Boolean(features.friends), name: firstName(user.name || sessao.pendingName), showCode: siteFollowsBot,
      });
    }

    return null;
  }

  // Quem escreve sem conta: apresenta o bot e convida a criar. Da segunda vez em diante, só lembra.
  async function recepcionar(phone, sessao, typed, { asked = false } = {}) {

    if (sessao?.saiu) {
      return welcome.stillOut();
    }

    // A conta existe, mas a entrada não ficou guardada: melhor pedir de novo do que criar outra.
    if (await userService.getUserByPhone(phone)) {
      return welcome.ACCOUNT_REQUIRED_MESSAGE;
    }

    const request = welcome.firstRequest(typed);
    const alreadyOffered = Boolean(sessao?.conviteFeito);

    await saveSignupSession(phone, sessao, {
      conviteFeito: true,
      signupStep: SIGNUP_OFFER,
      ...(request ? { primeiroPedido: request, primeiroPedidoEm: now().toISOString() } : {}),
    });

    if (!alreadyOffered) {
      return welcome.offer({ friends: Boolean(features.friends), hasRequest: Boolean(request) });
    }

    // Quem pergunta o que o bot faz recebe a resposta, não só o lembrete da conta.
    return asked
      ? welcome.about({ friends: Boolean(features.friends) })
      : welcome.nudge({ greeting: isGreeting(typed), hasRequest: Boolean(request), who: asksWhoIAm(typed) });
  }

  // Uma falha aqui não pode custar a resposta que a pessoa já tem.
  async function acompanharPergunta(phone, pergunta, resposta) {
    try {
      await questions.afterMessage(phone, pergunta, resposta);
    } catch {
      logger.error?.('[conversa] falha ao atualizar a pergunta em aberto.');
    }
  }

  // Como chamar a pessoa: o nome que ela pediu ou o primeiro nome do cadastro.
  async function nomeDeQuemFala(sessao) {
    return await copilot.personalName(normalizeAccessTag(sessao?.tag || sessao?.user)) || firstName(sessao?.name);
  }

  // ─── MENSAGEM PRINCIPAL ───────────────────────────────────
  const umaPorVez = createSerialQueue({ maxWaitMs: 90000 });

  // A resposta de sempre para o que ninguém entendeu: repete a pergunta em aberto, explica o que
  // faltou ou diz, em uma frase fixa, que não entendeu. É o que sobra quando a IA não está disponível.
  async function respostaPadrao(phone, sessaoComPhone, typed, { fix } = {}) {

    return await questions.repeat(phone, { onlyIfLast: true }) || await copilot.explainFix(sessaoComPhone, fix || typed) ||
      await copilot.explainTopic(sessaoComPhone, typed) || smallTalkReply(typed, { name: await nomeDeQuemFala(sessaoComPhone) }) ||
      await assistantService.answerUnread(phone, sessaoComPhone, typed) || unknown();
  }

  // Quando a IA fez a última pergunta da conversa. Fica só na memória do processo: se o servidor
  // reiniciar, a resposta volta a ser lida como qualquer mensagem.
  const perguntasDaIA = new Map();
  const AI_QUESTION_TTL_MS = 15 * 60 * 1000;
  const iaPerguntou = (phone) => now().getTime() - (perguntasDaIA.get(phone) || 0) <= AI_QUESTION_TTL_MS;

  // A pergunta que continua valendo depois da resposta da IA, a não ser que a IA tenha aberto outra no lugar.
  async function perguntaDeVolta(phone, pending) {
    const atual = (await getSession(phone))?.pendingAction;

    return atual && JSON.stringify(atual) === JSON.stringify(pending) ? questions.remind(phone, pending) : null;
  }

  // O motor de regras não reconheceu o pedido: a IA conversa, usando as ferramentas do bot.
  // Se ela não puder responder (fornecedor fora do ar, limite atingido), vale a resposta de sempre.
  async function conversarComAgente(phone, texto, options) {
    const sessao = sessionWithPhone(await getSession(phone), phone);
    const typed = withoutCourtesy(saidAmounts(String(texto || '').trim()));
    const pending = sessao?.pendingAction;
    const openQuestion = pending?.pergunta && Date.parse(pending.expiresAt) > now().getTime() ? pending.pergunta : '';
    let answer = null;

    try {
      answer = await assistantService.agent.reply({ openQuestion, phone, repeats: Boolean(openQuestion && pending.resumo), session: sessao, text: String(texto || '').trim() });
    } catch (err) {
      console.error('Erro na conversa com a IA:', errorSummary(err));
    }

    const lembrete = answer?.text && openQuestion && pending.resumo ? await perguntaDeVolta(phone, pending) : null;

    // Se a IA terminou com uma pergunta, a próxima mensagem curta da pessoa é a resposta a ela.
    if (answer?.asks && !lembrete) {
      perguntasDaIA.set(phone, now().getTime());
    } else {
      perguntasDaIA.delete(phone);
    }

    if (answer?.text) {
      metrics.bump('respostasIa');

      return [answer.text, lembrete].filter(Boolean).join('\n\n');
    }

    // A pessoa conversou bastante hoje: melhor dizer isso do que responder "não entendi".
    if (PERSONAL_LIMIT.has(answer?.reason)) {
      return answer.reason === 'limite_diario_usuario' ? DAILY_LIMIT_NOTICE : MONTHLY_LIMIT_NOTICE;
    }

    return await respostaPadrao(phone, sessao, typed, { fix: options.fix });
  }

  // O motor de regras respondeu. Se for uma resposta curta, o modelo rápido diz o mesmo com
  // naturalidade; se ele perder ou trocar qualquer número, vai o texto do motor. Listas, links,
  // avisos de privacidade e perguntas que esperam uma resposta exata seguem sempre como estão.
  async function dizerComNaturalidade(phone, texto, reply, { antes, mediaInfo }) {
    const { agent } = assistantService;
    const typed = String(texto || '').trim();

    if (typeof reply !== 'string' || !reply || !typed || mediaInfo?.type || getContext()?.literal) {
      return reply;
    }

    const sessao = sessionWithPhone(await getSession(phone), phone);
    const asked = sessao?.pendingAction || sessao?.pendingDelete || sessao?.signupStep;
    const opened = asked && JSON.stringify(sessao.pendingAction || null) !== JSON.stringify(antes || null);
    let said = null;

    // As análises (conselho, resumo do mês, relatório) já saem escritas pela IA a partir dos dados.
    if (!asked && !opened && !getContext()?.reescrita) {
      try {
        said = await agent.narrate({ engineText: reply, session: sessao, text: typed });
      } catch (err) {
        console.error('Erro ao reescrever a resposta com a IA:', errorSummary(err));
      }
    }

    return said || reply;
  }

  // O que fica guardado da conversa: a mensagem e a resposta como a pessoa as viu, venha a resposta do motor de regras ou
  // da IA. É o que a IA relê para entender um "e no mês passado?" depois, e o que aparece no painel.
  async function guardarConversa(phone, texto, mediaInfo, resposta) {
    const dito = [SENT_MEDIA[mediaInfo?.type], String(texto || '').trim()].filter(Boolean).join(' ');

    // Um áudio já foi guardado por dentro, com o texto dele. Códigos e respostas sobre a própria memória ficam de fora.
    if (mediaInfo?.type === 'audio' || typeof resposta !== 'string' || !resposta || !dito || getContext()?.literal) {
      return;
    }

    // A sessão de agora: esta mesma mensagem pode ter saído da conta ou apagado tudo.
    const sessao = await getSession(phone);

    await assistantService.agent.remember(normalizeAccessTag(sessao?.tag || sessao?.user), dito, resposta);
  }

  // Depois de uma resposta com números, de vez em quando: "a lista completa está no painel". Nunca dentro do próprio painel,
  // com uma pergunta em aberto ou em um texto que precisa sair como está. Fica fora da conversa guardada.
  async function comDicaDoPainel(phone, resposta, { channel = 'whatsapp' } = {}) {
    const { assunto, literal } = getContext() || {};

    if (!assunto || literal || channel !== 'whatsapp' || typeof resposta !== 'string') {
      return resposta;
    }

    const sessao = await getSession(phone);
    const dica = hasOpenQuestion(sessao, now()) ? '' : await appAccess.suggest(sessao, assunto, resposta);

    return dica ? `${resposta}\n\n${dica}` : resposta;
  }

  async function processarMensagem(phone, texto, received = null, options = {}) {
    // A Evolution manda o campo de mídia em toda mensagem, vazio quando é só texto. Sem tipo, não há arquivo.
    const mediaInfo = received?.type ? received : null;

    // Sem o número configurado, vale o que veio com a mensagem.
    if (!config.botPhone && options.botPhone) {
      ownPhone = String(options.botPhone).replace(/\D/g, '');
    }

    const sessaoAtual = await entrarSozinho(phone, await getSession(phone));
    const tagAtual = hasValidAccessSession(sessaoAtual) ? normalizeAccessTag(sessaoAtual.tag || sessaoAtual.user) : '';
    const context = {
      ...await assistantService.requestContext(sessaoAtual, options),
      // O tom acompanha o jeito de a pessoa escrever. O áudio transcrito chega por dentro, já contado.
      voice: options.nested ? currentStyle() : await voice.stateOf(tagAtual),
      ...(options.nested ? { novos: getContext()?.novos } : {}),
    };
    const run = () => runWithContext(context, async () => {
      // Entrar no painel. Credencial só na conversa direta: não passa pela IA, pela memória do chat nem pelo log.
      const entrada = mediaInfo || options.nested ? null : await appAccess.process(phone, sessaoAtual, texto, {
        channel: options.channel, direct: true, isWaiting: hasOpenQuestion(sessaoAtual, now()),
      });

      if (entrada) {
        return voice.finish(entrada, context.voice);
      }

      // Com o agente ligado para esta pessoa, o motor de regras avisa quando não reconhece o pedido
      // em vez de responder com uma frase pronta, e quem conversa é a IA.
      const comAgente = Boolean(context.agent && assistantService.agent);
      const antes = comAgente ? sessaoAtual?.pendingAction : null;

      // O contexto que vale daqui para dentro é a cópia desta mensagem.
      Object.assign(getContext() || {}, { respondeIA: comAgente && iaPerguntou(phone) });

      // Os avisos de outras pessoas que chegaram depois da última mensagem: esta pode ser a resposta a um deles.
      if (!options.nested && tagAtual) {
        Object.assign(getContext() || {}, { novos: await assistantService.heard(tagAtual) });
      }

      const doMotor = await processarMensagemInterna(phone, texto, mediaInfo, { ...options, agentFallback: comAgente });

      // O motor de regras respondeu: a pergunta da IA ficou para trás.
      if (doMotor !== NOT_UNDERSTOOD && !options.nested) {
        perguntasDaIA.delete(phone);
      }

      const interna = doMotor === NOT_UNDERSTOOD
        ? await conversarComAgente(phone, texto, options)
        : comAgente ? await dizerComNaturalidade(phone, texto, doMotor, { antes, mediaInfo }) : doMotor;
      const { acolhida, anotados, avisou, relido } = getContext();
      // A frase de acolhida vem antes dos números, quando a pessoa desabafou em vez de pedir.
      const completa = acolhida && typeof interna === 'string' && interna && interna !== unknown() ? `${acolhida}\n\n${interna}` : interna;
      // O jeito de falar pode ter mudado nesta mesma mensagem: "pode usar emoji" já responde com emoji.
      const resposta = voice.finish(completa, tagAtual ? await voice.stateOf(tagAtual) : context.voice);

      if (comAgente) {
        await guardarConversa(phone, texto, mediaInfo, resposta);
      }

      if (avisou && !anotados) {
        await remember(sessaoAtual, [], { isNew: true });
      }

      // A próxima confirmação de gasto sai com outras palavras, como numa conversa.
      if (anotados && !options.nested && typeof interna === 'string' && interna.startsWith('✅')) {
        voice.nextTurn(tagAtual);
      }

      if (texto) {
        lastMessage.keep(phone, { isSaved: Boolean(anotados || avisou), text: relido || texto });
      }

      // O áudio já chega aqui transcrito por dentro de outra mensagem: conta uma vez só.
      if (options.nested) {
        return resposta;
      }

      await acompanharPergunta(phone, sessaoAtual?.pendingAction, resposta);
      metrics.bump('mensagens');
      metrics.seen(tagAtual);

      return await comDicaDoPainel(phone, resposta, options);
    });

    // Webhook repetido (mesmo após reinício) não reprocessa a mensagem.
    if (!options.messageId || options.nested || !idempotencyStore) {
      return await run();
    }

    const tag = normalizeAccessTag(sessaoAtual?.tag || sessaoAtual?.user);
    const once = async () => await idempotencyStore.run({
      execute: run,
      // A resposta foi "a tentativa anterior não terminou": esta entrega também não fez nada, então
      // a mensagem não fica marcada como atendida.
      finished: (reply) => reply !== UNFINISHED_MESSAGE_REPLY,
      key: `webhook:${options.messageId}`,
      scope: tag || `phone:${String(phone || '').replace(/\D/g, '')}`,
      tipo: 'mensagem',
    });
    // A conversa com a IA leva alguns segundos. Duas mensagens seguidas da mesma pessoa são atendidas
    // uma de cada vez, para a segunda já encontrar o que a primeira deixou (a pergunta, a conversa).
    const { duplicate, result, unfinished } = context.agent && !options.nested ? await umaPorVez(String(phone), once) : await once();

    if (!duplicate) {
      return result;
    }

    // A primeira entrega pode ter parado no meio: não dá para dizer que foi registrada.
    return unfinished ? UNFINISHED_MESSAGE_REPLY : DUPLICATE_MESSAGE_REPLY;
  }

  // "Recebi 3000 e paguei 900 de aluguel": atende um pedido de cada vez, como se fossem duas mensagens.
  // Se um deles abrir uma pergunta, os outros esperam, para a resposta não ir para a pergunta errada.
  async function processarPedidos(phone, pedidos, options) {
    if (pedidos.length > MAX_REQUESTS_PER_MESSAGE) {
      return `Mande até ${MAX_REQUESTS_PER_MESSAGE} pedidos por mensagem, para eu não me confundir.`;
    }

    const perguntaAtual = async () => (await getSession(phone))?.pendingAction?.expiresAt;
    const antes = await perguntaAtual();
    const respostas = [];

    for (const [index, pedido] of pedidos.entries()) {
      Object.assign(getContext() || {}, { parte: index + 1 });

      try {
        respostas.push(`➡️ *${pedido}*\n${await processarMensagemInterna(phone, pedido, null, { ...options, agentFallback: false, isPart: true })}`);
      } catch (err) {
        console.error('Erro ao atender um dos pedidos da mensagem:', errorSummary(err));
        respostas.push(`➡️ *${pedido}*\nNão consegui agora. Tente mandar só esse de novo.`);
      }

      const faltam = pedidos.slice(index + 1);
      const pergunta = faltam.length ? await perguntaAtual() : null;

      if (pergunta && pergunta !== antes) {
        respostas.push(`Depois de responder, mande também:\n${faltam.map((falta) => `*${falta}*`).join('\n')}`);
        break;
      }
    }

    return respostas.join('\n\n');
  }

  async function processarMensagemInterna(phone, texto, mediaInfo = null, options = {}) {
    let sessao = await getSession(phone);
    const typed = withoutCourtesy(saidAmounts(String(texto || '').trim()));
    // "Me ajuda a organizar meu dinheiro" já é um comando quando o plano financeiro está ligado.
    // E "quando fecha o nubank?" é respondida pelo cartão cadastrado.
    const about = features.cards ? readCardTalk(typed, todayIso()) : null;
    const asTyped = options.understood || (features.advisor && isPlanCommand(typed)) || (about?.asksDays && about.saysCard && about.name);
    const known = asTyped ? null : everydayCommand(typed);
    // Com o agente ligado para esta pessoa, cumprimento, agradecimento, desabafo e conversa solta
    // não têm resposta pronta: chegam ao fim do fluxo e a IA responde.
    const comAgente = Boolean(getContext()?.agent);
    // Um desabafo ("tô sem grana") vira o pedido que ajuda, com uma frase de acolhida na frente.
    const talk = comAgente || asTyped || known || options.isPart || mediaInfo?.type ? null : moneyTalk(typed, { features });
    const everyday = known || talk?.command || null;

    if (hasPendingDelete(sessao) && typed && !parseDeleteAnswer(typed, sessao.pendingDelete.candidates)) {
      await clearPendingDeleteSession(phone, sessao);
      sessao = clearPendingDeleteFields(sessao);
    }

    // Com uma pergunta em aberto, a resposta vale do jeito que foi escrita.
    const openQuestion = hasOpenQuestion(sessao, now());
    let msg = everyday && !openQuestion ? everyday : typed;

    const comConta = hasValidAccessSession(sessao);

    // Um "oi" de quem já tem conta recebe um "oi" de volta, não um menu. Com o agente, quem responde é a IA.
    if (comConta && isGreeting(typed) && !mediaInfo?.type) {
      return options.agentFallback ? NOT_UNDERSTOOD : greeting({ name: await nomeDeQuemFala(sessao), text: typed });
    }

    // O assunto desta resposta, para saber se o painel mostra mais do que cabe aqui. Vale também para o que a IA consulta.
    if (comConta && !openQuestion && getContext()) {
      getContext().assunto = richTopic(msg) || getContext().assunto;
    }

    // "Quem é você?" e "o que você faz?" também são conversa: com o agente, a IA responde, e mostra o
    // menu se for o caso. Quem pede ajuda pelo nome continua recebendo o menu direto.
    const asksAboutBot = asksWhoIAm(typed) || (known === 'ajuda' && !/\b(?:ajuda|help|menu|comandos?|socorro)\b/.test(plainWords(typed)));

    // "O que é isso?", logo depois de um aviso, é sobre o aviso.
    const sobreAviso = comConta && asksAboutBot && getContext()?.novos?.size && !options.isPart && !mediaInfo?.type
      ? await assistantService.answerNotice(phone, sessionWithPhone(sessao, phone), typed, { quotedId: options.quotedId })
      : null;

    if (sobreAviso) {
      return sobreAviso;
    }

    if (comConta && options.agentFallback && asksAboutBot && !mediaInfo?.type) {
      return NOT_UNDERSTOOD;
    }

    // ── AJUDA E DÚVIDAS (não dependem de conta) ──
    // Sem conta, o "oi" e o "ajuda" são atendidos pela recepção, que apresenta o bot e convida a criar a conta.
    const respostaAjuda = glossaryReply(plainWords(typed), { alone: !openQuestion }) ||
      (comConta || !welcome.isMainHelp(msg) ? helpReply(msg, { hasAccount: comConta }) : null);

    if (respostaAjuda) {
      return respostaAjuda;
    }

    // O mesmo pedido dito em um áudio, no meio de outros ou pela IA: vai o endereço, nunca o PIN.
    const entrada = comConta && !openQuestion ? await appAccess.process(phone, sessao, SITE_COMMAND.test(normalizedQuestionCommand(msg)) ? 'painel' : msg) : null;

    if (entrada) {
      Object.assign(getContext() || {}, { literal: true });

      return entrada;
    }

    if (SITE_COMMAND.test(normalizedQuestionCommand(msg))) {
      if (comConta && panelIsOn) {
        msg = 'painel';
      } else if (comConta || siteLines) {
        return siteLines || 'Ainda não tenho uma página para abrir no navegador. Por aqui, envie *resumo* para ver os gastos do mês.';
      }
    }

    const msgMin = msg.toLowerCase();

    if (isAccountLogoutCommand(msg)) {
      return await logoutAccountSession(phone, sessao);
    }

    const invoice = await copilot.processInvoice(phone, sessao, msg, mediaInfo);
    if (invoice) return invoice;

    const respostaPendingDelete = await processarPendingDelete(phone, msg, sessao);

    if (respostaPendingDelete) {
      return respostaPendingDelete;
    }

    const respostaConsultaUsuario = await processarConsultaUsuario(phone, msg, sessao);

    if (respostaConsultaUsuario) {
      return respostaConsultaUsuario;
    }

    const respostaCadastro = await processarCadastro(phone, msg, sessao, options);

    if (respostaCadastro) {
      return respostaCadastro;
    }

    const respostaConta = await processarEntrada(phone, msg, sessao) || await accountService.processarComandoConta({
      phone,
      sessao,
      texto: msg,
    });

    if (respostaConta) {
      return respostaConta;
    }

    // O código do aplicativo só vale para quem já tem conta: o aparelho entra em uma conta que existe.
    if (!comConta && DEVICE_CODE.test(typed) && !sessao?.signupStep) {
      return [
        'Esse é um código para entrar no aplicativo, e este WhatsApp ainda não tem uma conta do SalvaMoney.',
        'Para criar a sua, responda *criar conta*. Depois é só mandar o código de novo.',
      ].join('\n');
    }

    // ── SEM CONTA: a recepção cuida de tudo daqui em diante ──
    if (!comConta) {
      // "Como funciona?" continua sendo uma pergunta, mesmo com o convite em aberto.
      return thanksReply(typed) || await recepcionar(phone, sessao, typed, { asked: welcome.isMainHelp(everyday || msg) && !isGreeting(typed) });
    }

    if (mediaInfo?.type === 'contact') {
      return await assistantService.offerContact(phone, sessionWithPhone(sessao, phone), mediaInfo.contacts);
    }

    // Entrar no aplicativo, ver e remover aparelhos. São respostas de segurança: saem como estão.
    const aparelho = mediaInfo?.type || options.isPart ? null : await devicePairing.process(phone, sessao, typed) || await accessKeys.process(sessao, typed);

    if (aparelho) {
      Object.assign(getContext() || {}, { literal: true });

      return await assistantService.ask(phone, sessionWithPhone(sessao, phone), aparelho);
    }

    // "1", "aceito" ou "recuso" depois de um aviso de outra pessoa: a resposta vai para o aviso certo.
    const aviso = mediaInfo?.type || options.isPart || options.understood
      ? null
      : await assistantService.answerNotice(phone, sessionWithPhone(sessao, phone), typed, { button: options.button, quotedId: options.quotedId });

    if (aviso) {
      return aviso;
    }

    const previa = mediaInfo?.type || options.isPart || options.understood
      ? null
      : await assistantService.answerSplit(phone, sessionWithPhone(sessao, phone), typed);

    if (previa) {
      return previa;
    }

    // "Quanto eu devo pro Carlos?", "mudar o valor da divisão da internet": vem antes dos gastos, que têm palavras parecidas.
    const comAmigos = mediaInfo?.type || options.understood ? null : await assistantService.answerBills(phone, sessionWithPhone(sessao, phone), typed);

    if (comAmigos) {
      return comAmigos;
    }

    // Um desabafo sobre dinheiro: a resposta acolhe antes de mostrar os números da pessoa.
    if (talk && !openQuestion) {
      if (talk.reply) {
        return talk.reply;
      }

      Object.assign(getContext() || {}, { acolhida: talk.lead });
    }

    // Com o agente, "fala mais formal" é uma preferência que a IA guarda. Só o "sem emoji" segue fixo.
    const estilo = await voice.process(normalizeAccessTag(sessao.tag || sessao.user), msg, { onlyEmoji: comAgente });

    if (estilo) {
      return estilo;
    }

    // "Na verdade é 350" muda a última frase, quando ela ainda não foi anotada.
    const reread = options.isReread || options.understood || !hasValidAccessSession(sessao) ? null : lastMessage.reread(phone, typed, sessao.pendingAction);

    if (reread?.text) {
      Object.assign(getContext() || {}, { relido: reread.text });

      return await processarMensagemInterna(phone, reread.text, null, { ...options, isReread: true });
    }

    if (reread) return reread.message;

    const pedidos = options.understood || options.isPart || !hasValidAccessSession(sessao) ? null : pedidosJuntos(msg);

    if (pedidos) {
      return await processarPedidos(phone, pedidos, options);
    }

    const respostaCopiloto = await copilot.process(phone, sessao, msg);

    // "Na verdade não comprei o tênis" vira "não comprei o tênis", que vira "apagar tênis". Tem limite,
    // porque um pedido que levasse a ele mesmo nunca terminaria.
    const rounds = options.rounds || 0;

    if (respostaCopiloto?.again && rounds < MAX_ROUNDS) {
      const { again, isTyped } = respostaCopiloto;

      return await processarMensagemInterna(phone, again, null, { ...options, rounds: rounds + 1, understood: !isTyped, ...(isTyped ? { fix: typed } : {}) });
    }

    if (typeof respostaCopiloto === 'string') return respostaCopiloto;

    const payroll = payrollReply(msg, dateParts(now()).year);
    if (payroll) return payroll;
    const watchlist = await watchlistService.process(sessao, msg);
    if (watchlist) return watchlist;
    if (isInstallmentProjectionCommand(msg)) {
      try {
        return await projectInstallments(sessao);
      } catch (err) {
        console.error('Erro ao consultar agenda de parcelas:', errorSummary(err));
        return 'Não consegui carregar suas parcelas agora. Tente novamente em instantes.';
      }
    }

    const sessaoComPhone = sessionWithPhone(sessao, phone);

    const respostaAssistente = await assistantService.process(phone, sessaoComPhone, msg);

    if (respostaAssistente) {
      return respostaAssistente;
    }

    // Não respondia a pergunta em aberto: era um pedido novo, dito do jeito da pessoa.
    if (everyday && openQuestion) {
      Object.assign(getContext() || {}, talk?.lead ? { acolhida: talk.lead } : {});

      return await processarMensagemInterna(phone, everyday, mediaInfo, { ...options, understood: true });
    }

    if (talk?.reply && openQuestion) {
      return talk.reply;
    }

    const sobreAvisos = hasValidAccessSession(sessaoComPhone) ? await accountNotices.process(sessaoComPhone, msg) : null;

    if (sobreAvisos) {
      return sobreAvisos;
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

    // A IA acabou de fazer uma pergunta: "1500" ou "acho que uns 300" é a resposta a ela, não um gasto.
    if (options.agentFallback && getContext()?.respondeIA && !openQuestion && couldBeAnAnswer(msg, todayIso())) {
      return NOT_UNDERSTOOD;
    }

    // ── PARCELAMENTO ──
    const duvida = options.understood ? null : await copilot.askUnclear(sessaoComPhone, msg);

    if (duvida) {
      return duvida;
    }

    if (isParcelamento(msg)) {
      const parcela = parsearParcelamento(msg, todayIso());

      if (parcela) {
        return await registrarParcelamentoComAlertas(sessaoComPhone, parcela);
      }

      if (isInstallmentAttempt(msg)) {
        return await copilot.askInstallments(sessaoComPhone, msg) || INSTALLMENT_HELP;
      }
    }

    // ── PARSER SIMPLES ──
    const varios = isParcelamento(msg) ? null : parsearVariosGastos(msg, todayIso());

    if (varios) {
      return await registrarVariosGastos(sessaoComPhone, varios);
    }

    const gasto = isParcelamento(msg) ? null : parsearGasto(msg, todayIso());

    if (gasto) {
      // Com a IA ligada, ela desempata a frase que só parece um gasto. Se nem assim ficar claro, o bot pergunta.
      const outroPedido = comAgente || options.understood || isClearExpense(msg, todayIso())
        ? null
        : await assistantService.processFallback(phone, sessaoComPhone, msg, { unlessExpense: true });

      if (outroPedido) {
        return outroPedido;
      }

      if (!options.understood && soundsLikeTalk(msg, todayIso())) {
        // Tem um valor, mas parece conversa: a IA decide se é um gasto e pergunta do jeito dela.
        return options.agentFallback ? NOT_UNDERSTOOD : await copilot.confirmExpense(sessaoComPhone, gasto);
      }

      const category = await classificarCategoriaDoGastoParseado(sessaoComPhone, msg, gasto.desc);

      return await registrarGastoComAlertas(sessaoComPhone, {
        cat: category,
        data: todayIso(),
        ...gasto,
      }, 'texto');
    }

    const faltaAlgo = isParcelamento(msg) ? await copilot.askUpcoming(sessaoComPhone, msg) : await copilot.askMissing(sessaoComPhone, msg);

    if (faltaAlgo) {
      return faltaAlgo;
    }

    // "Cartão" ou "meu banco", sem dizer o que quer: mostra o que dá para pedir sobre o assunto.
    const conversa = (comAgente ? null : thanksReply(typed)) || helpReply(`ajuda com ${typed}`, { hasAccount: true });

    if (conversa) {
      return conversa;
    }

    // "Talvez" logo depois de uma pergunta é resposta para ela, não assunto novo para a IA. E um "sim" sem
    // pergunta nenhuma pode ser a resposta atrasada a um aviso de outra pessoa.
    const perguntaDeNovo = isShortAnswer(typed)
      ? await questions.repeat(phone, { onlyIfLast: true }) || await assistantService.remindNotice(phone, sessaoComPhone)
      : null;

    if (perguntaDeNovo) {
      return perguntaDeNovo;
    }

    // Daqui para baixo ninguém reconheceu o pedido. Quem chamou pelo agente recebe o aviso e decide.
    if (options.agentFallback) {
      return NOT_UNDERSTOOD;
    }

    // ── IA CONVERSACIONAL (com consentimento) ──
    const respostaConversa = options.understood ? null : await assistantService.processFallback(phone, sessaoComPhone, msg);

    if (respostaConversa) {
      return respostaConversa;
    }

    // ── IA ──
    const respostaIA = features.conversationalAi || options.understood
      ? undefined
      : await aiMediaService.processarTextoComIA(msg, sessaoComPhone);

    if (respostaIA !== undefined) {
      return respostaIA;
    }

    return await respostaPadrao(phone, sessaoComPhone, typed, { fix: options.fix });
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
    accountNotices,
    apagarGastoPorId,
    bankLink: copilot.bankLink,
    dateParts,
    gerarFechamentoSemanal,
    gerarRelatorioSemanal,
    getGastosMesComIds,
    // A conversa guardada de cada pessoa (só existe com o agente ligado).
    memory: assistantService.memory,
    obligationService: assistantService.obligationService,
    panel: copilot.panel,
    // A pergunta das divisões de todo mês, que o servidor faz no dia combinado.
    repeatService: assistantService.repeatService,
    // O que a API do aplicativo usa: as mesmas instâncias que atendem o WhatsApp.
    platform: {
      accessKeys,
      aiMetrics,
      audit,
      cardsOf: assistantService.cardsOf,
      // As categorias prontas e as que a pessoa criou, pelo nome que ela vê.
      categoriesOf: async (session) => {
        const standard = new Set(validCategories());

        return validCategories(await getCategoriasPersonalizadas(session)).map((name) => ({ name, isCustom: !standard.has(name) }));
      },
      // O que mudou em cada conta, para o painel aberto recarregar só o que precisa.
      changes: { read: changes.read, wait: changes.wait },
      // A conversa recente da pessoa, do jeito que o assistente a guarda para reler: as últimas
      // mensagens, de qualquer canal, com prazo e com documentos, e-mails e números longos
      // mascarados.
      chat: createChatView({ consentService: assistantService.consentService, memory: assistantService.memory, publicIds }),
      // O mês atual no fuso do bot (AAAA-MM): é o que vale quando ninguém pede um mês.
      currentMonth: () => todayIso().slice(0, 7),
      dateUtils,
      devicePairing,
      deviceSessions,
      entitlements,
      // Criar, corrigir, apagar e recuperar gastos, com as mesmas regras da conversa e na mesma fila dela.
      expenses: {
        ...copilot.expenses,
        // Uma correção no painel também pode fazer um limite passar. Quem não ligou os avisos fica sabendo no próximo gasto.
        change: async (session, ...args) => {
          const result = await copilot.expenses.change(session, ...args);

          if (result.changed && await accountNotices.isOn(normalizeAccessTag(session.tag || session.user))) {
            await alertService.verificarAlertas(session);
          }

          return result;
        },
      },
      // O que garante que um pedido repetido não rode duas vezes. É o mesmo registro das mensagens do WhatsApp.
      idempotency: idempotencyStore,
      identity,
      metrics,
      // Quanto entra por mês, em que dia cai e o orçamento.
      moneyProfile: copilot.moneyProfile,
      // O que cada pessoa escolheu sobre os avisos da própria conta no WhatsApp.
      noticeSettings: { change: accountNotices.choose, get: async ({ tag }) => await accountNotices.settings(tag) },
      // O que cada pessoa precisa saber: a lista do painel e a fila de avisos.
      outbox: assistantService.outbox,
      publicIds,
      // Contas entre amigos: divisões, cobranças, pagamentos, pendências. Null com a divisão desligada.
      sharedBills: assistantService.sharedBills,
      // Amizades: PIN, convites e a lista, com as mesmas regras e avisos da conversa no WhatsApp.
      social: assistantService.social,
      // A conta de um número, para o operador trocar o plano. Devolve só o código interno, ou ''.
      todayIso,
      tagOfPhone: async (phone) => normalizeAccessTag(tagOf(await userService.getUserByPhone(String(phone || '').replace(/\D/g, '')) || {})) || '',
      // Os gastos de um mês, do jeito que o banco guarda. `date` é qualquer dia do mês pedido.
      listExpenses: async (session, date) => await getGastosMesComIds(session.group, session.user, date),
      // O nome para mostrar no aplicativo: o que a pessoa pediu para ser chamada, o da sessão ou o do cadastro.
      nameOf: async (session) => await nomeDeQuemFala(session)
        || firstName((await get(ref(db, `grupos/${session.group}/usuarios/${session.user}/nome`))).val() || ''),
    },
    processarMensagem,
  };
}

module.exports = {
  DUPLICATE_MESSAGE_REPLY,
  UNFINISHED_MESSAGE_REPLY,
  createBotService,
};
