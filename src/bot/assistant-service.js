'use strict';

const { getContext } = require('../ai/request-context');
const { createMigrationService } = require('../services/migration-service');
const { splitExpensesByPaymentStatus } = require('../services/transaction-store');
const { createAdvisorService } = require('./advisor-service');
const { createBalanceReportService } = require('./balance-report-service');
const { createBankService } = require('./bank-service');
const { createBankSyncService } = require('./bank-sync-service');
const { createCardService } = require('./card-service');
const { createConsentService } = require('./consent-service');
const { createConversationService } = require('./conversation-service');
const { createEducationService } = require('./education-service');
const { normalizedCommand } = require('./finance-utils');
const { createFriendService } = require('./friend-service');
const { createInvestmentResearchService } = require('./investment-research-service');
const { NO_OPEN_RECEIPT_MESSAGE, createObligationService } = require('./obligation-service');
const { createPersonalityService, economicoComment, frame } = require('./personality-service');
const { createPersonalizationService } = require('./personalization-service');
const { createPrivacyDataService } = require('./privacy-data-service');
const { createSalaryPlanService } = require('./salary-plan-service');
const { createSpendingInsightsService } = require('./spending-insights-service');
const { createSplitService } = require('./split-service');
const { createUserDataStore, hasValidAccessSession, sessionTag } = require('./user-data');
const { createWeeklyReportComposer } = require('./weekly-report-composer');

const PENDING_TTL_MS = 15 * 60 * 1000;
const YES = /^(sim|s|confirmar|confirmo|ok|pode|pode sim|isso|certo|claro|yes|pode gravar|pode salvar)$/;
const NO = /^(nao|n|cancelar|cancela|desistir|deixa|deixa pra la)$/;
// Soam como "sim" sem confirmar nada. Com uma pergunta em aberto, o bot pede a resposta
// certa em vez de responder "Fechado!", que pareceria uma confirmação.
const SOUNDS_LIKE_YES = /^(beleza|blz|show|show de bola|top|joia|maravilha|massa|tranquilo|fechado|fechou|combinado|perfeito|otimo|pode ser|ta bom|ta otimo|esta bom|bora|vamos|manda|manda ver|pode mandar|uhum|aham|positivo|legal)$/;
const YES_NO_PENDING = new Set([
  'ai_expense',
  'approve_suggestion',
  'bank_connect',
  'bank_disconnect',
  'cancel_charge',
  'confirm_receipt',
  'friend_remove',
  'inform_payment',
]);
// Depois desse tempo, uma pergunta vencida já não é o assunto da conversa.
const EXPIRED_HINT_MS = 60 * 60 * 1000;
const DUPLICATE_MESSAGE = 'Essa ação já foi registrada ✅ Nada foi duplicado.';

// Orquestra os recursos novos. Cada subsistema respeita a própria feature flag
// e devolve null quando a mensagem não é dele, preservando o fluxo existente.
function createAssistantService({
  aiGateway,
  braveClient,
  config,
  conversationContext,
  costTracker,
  dateUtils,
  db,
  expenseService,
  firebaseOps,
  idempotencyStore,
  logger = console,
  notificationSender,
  now = () => new Date(),
  pluggyClient = null,
  registrarGasto,
  saveSession,
  summaryHandler,
  transactionStore,
  weeklyReportService,
}) {
  const features = config?.features || {};
  const anyEnabled = Object.values(features).some(Boolean);
  const userData = createUserDataStore({ db, firebaseOps });

  async function notify(phone, message) {
    if (!phone || !message || typeof notificationSender !== 'function') {
      return false;
    }

    try {
      return (await notificationSender(phone, message)) !== false;
    } catch (_) {
      logger.warn?.('[notificacao] falha ao enviar notificação.');
      return false;
    }
  }

  const consentService = createConsentService({ config, conversationContext, now, userData });
  const personalityService = createPersonalityService({ now, userData });
  // Conexão bancária (Pluggy). Sem credenciais, os comandos respondem que não está disponível.
  const bankService = features.bankSync
    ? createBankService({
      config,
      dateUtils,
      db,
      features,
      firebaseOps,
      logger,
      notify,
      now,
      pluggyClient,
      syncService: createBankSyncService({
        config,
        dateUtils,
        db,
        firebaseOps,
        getCustomCategories: (tag) => expenseService?.getCategoriasPersonalizadas?.({ group: 'SALVAMONEY', user: tag }) || [],
        logger,
        now,
        pluggyClient,
        userData,
      }),
      userData,
    })
    : null;
  const privacyDataService = createPrivacyDataService({ bankService, conversationContext, db, firebaseOps, now, saveSession, userData });
  const friendService = createFriendService({ db, firebaseOps, notify, now, userData });
  const obligationService = createObligationService({ dateUtils, db, firebaseOps, friendService, notify, now, userData });
  const cardService = createCardService({
    dateUtils,
    db,
    firebaseOps,
    now,
    onCardClosed: async (session, card, closingIso) => (features.splits
      ? await obligationService.closeCardCycle(session, card, closingIso)
      : { closed: 0 }),
    userData,
  });
  const splitService = createSplitService({
    cardService,
    dateUtils,
    db,
    features,
    firebaseOps,
    friendService,
    notify,
    now,
    obligationService,
    userData,
  });
  const balanceService = createBalanceReportService({ dateUtils, db, firebaseOps, now, obligationService, transactionStore });
  const advisorService = createAdvisorService({ now, personalityService: features.personalities ? personalityService : null, userData });
  const researchService = createInvestmentResearchService({
    advisorService,
    braveClient,
    config,
    consentService,
    costTracker,
    dateUtils,
    logger,
    now,
    personalityService: features.personalities ? personalityService : null,
    userData,
  });
  const insightsService = createSpendingInsightsService({ dateUtils, expenseService, now, transactionStore, userData });
  // Nome preferido, nível, foco, dicas com os números da pessoa e categorias aprendidas.
  const personalizationService = features.personalization
    ? createPersonalizationService({
      bankService,
      dateUtils,
      db,
      expenseService,
      features,
      firebaseOps,
      insightsService,
      now,
      timeZone: config?.timeZone,
      transactionStore,
      userData,
    })
    : null;
  const conversationService = createConversationService({
    aiGateway,
    balanceService,
    config,
    consentService,
    conversationContext,
    expenseService,
    friendService,
    logger,
    personalityService: features.personalities ? personalityService : null,
    personalizationService,
    splitService,
    summaryHandler,
    todayIso: () => dateUtils.todayIso(now()),
    transactionStore,
    userData,
  });
  const educationService = createEducationService({ dateUtils, features, now, userData });
  const salaryPlanService = createSalaryPlanService({
    advisorService,
    bankLatestSalary: bankService ? (tag) => bankService.latestSalary(tag) : null,
    bankSummary: bankService ? (tag) => bankService.summaryFor(tag) : null,
    dateUtils,
    features,
    now,
    personalityService: features.personalities ? personalityService : null,
    transactionStore,
    userData,
  });
  const migrationService = createMigrationService({ db, firebaseOps, logger, now });
  const weeklyComposer = createWeeklyReportComposer({
    balanceService,
    features,
    insightsService,
    personalityService,
    personalizationService,
    weeklyReportService,
  });

  function stripSession(session) {
    const { phone: _phone, ...clean } = session || {};

    return clean;
  }

  async function savePending(phone, session, pendingAction) {
    const { pendingDelete: _pendingDelete, ...clean } = stripSession(session);

    await saveSession(phone, {
      ...clean,
      pendingAction: {
        ...pendingAction,
        expiresAt: new Date(now().getTime() + PENDING_TTL_MS).toISOString(),
        // O id acompanha as etapas da mesma ação e vira a chave idempotente.
        id: pendingAction.id || `a${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      },
    });
  }

  async function clearPending(phone, session) {
    const { pendingAction: _pending, ...clean } = stripSession(session);

    await saveSession(phone, Object.keys(clean).length ? clean : null);
  }

  async function respond(phone, session, result) {
    if (result === null || result === undefined) {
      return null;
    }

    if (typeof result === 'string') {
      return result;
    }

    if (result.pendingAction) {
      await savePending(phone, session, result.pendingAction);
    } else if (result.clearPending) {
      await clearPending(phone, session);
    }

    return result.message ?? null;
  }

  async function once(session, key, tipo, execute) {
    if (!idempotencyStore || !key) {
      return await execute();
    }

    const { duplicate, result } = await idempotencyStore.run({
      execute,
      key,
      scope: sessionTag(session),
      tipo,
    });

    return duplicate ? DUPLICATE_MESSAGE : result;
  }

  async function handlePending(phone, session, text) {
    const pending = session?.pendingAction;

    if (!pending?.tipo) {
      return null;
    }

    const command = normalizedCommand(text);
    const expired = !pending.expiresAt || new Date(pending.expiresAt).getTime() < now().getTime();

    if (pending.tipo === 'data_deletion') {
      if (/^apagar meus dados\s+\d{6}$/.test(command) || NO.test(command)) {
        return await privacyDataService.confirmDeletion(phone, session, text);
      }

      await clearPending(phone, session);
      return null;
    }

    if (expired) {
      await clearPending(phone, session);
      return null;
    }

    if (pending.tipo === 'split') {
      const reply = await splitService.handleReply(session, pending, text);

      if (!reply) {
        return null;
      }

      if (reply.execute) {
        const message = await once(session, `pending:${pending.id}`, 'divisao', () => splitService.execute(session, pending));

        await clearPending(phone, session);

        return message;
      }

      if (reply.pendingAction) {
        return await respond(phone, session, { ...reply, pendingAction: { ...reply.pendingAction, id: pending.id } });
      }

      return await respond(phone, session, reply);
    }

    if (pending.tipo === 'salary_income') {
      const reply = features.salaryPlan ? await salaryPlanService.answerIncome(session, pending, text) : null;

      if (!reply) {
        return null;
      }

      await clearPending(phone, session);

      return await respond(phone, { ...session, pendingAction: null }, reply);
    }

    if (pending.tipo === 'advisor_question') {
      const answer = await advisorService.answer(session, pending, text);

      if (!answer) {
        return null;
      }

      if (!answer.answered) {
        return await respond(phone, session, answer);
      }

      await clearPending(phone, session);

      const cleanSession = { ...session, pendingAction: null };

      if (pending.origem === 'research') {
        return await respond(phone, cleanSession, await researchService.run(cleanSession, 'pesquisar investimentos'));
      }

      if (pending.origem === 'review') {
        return 'Perfil de investidor revisado ✅';
      }

      if (pending.origem === 'salary') {
        return await respond(phone, cleanSession, await salaryPlanService.planOrAsk(cleanSession, pending.contexto || {}));
      }

      return await respond(phone, cleanSession, await advisorService.planOrAsk(cleanSession));
    }

    if (!YES.test(command) && !NO.test(command)) {
      return null;
    }

    if (NO.test(command)) {
      await clearPending(phone, session);

      return 'Tudo bem, cancelado. Nada foi alterado.';
    }

    let message = null;

    if (pending.tipo === 'friend_remove') {
      message = await once(session, `pending:${pending.id}`, 'amizade', () => friendService.confirmRemoval(session, pending.friendTag));
    } else if (['inform_payment', 'confirm_receipt', 'approve_suggestion', 'cancel_charge'].includes(pending.tipo)) {
      message = await once(session, `pending:${pending.id}`, pending.tipo, () => obligationService.executePending(session, pending));
    } else if (pending.tipo === 'ai_expense') {
      message = await once(session, `pending:${pending.id}`, 'gasto_ia', () => registrarGasto(session, pending.expense, 'ia'));
    } else if (['bank_connect', 'bank_disconnect'].includes(pending.tipo) && bankService) {
      message = await bankService.executePending(session, pending);
    }

    await clearPending(phone, session);

    return message;
  }

  // A pessoa respondeu "beleza" (ou parecido) a uma pergunta que esperava outra resposta.
  function pendingHint(session, text) {
    const pending = session?.pendingAction;

    if (!pending?.tipo) {
      return null;
    }

    const command = normalizedCommand(text).replace(/[,!.?;]+/g, ' ').replace(/\s+/g, ' ').trim();

    if (!SOUNDS_LIKE_YES.test(command)) {
      return null;
    }

    if (pending.tipo === 'data_deletion') {
      // Qualquer resposta diferente da frase de confirmação cancela o pedido.
      return 'Não apaguei nada: o pedido para apagar seus dados foi cancelado. Se ainda quiser, envie _apagar meus dados_.';
    }

    const expiresAt = new Date(pending.expiresAt || 0).getTime();

    if (!expiresAt || expiresAt < now().getTime()) {
      return expiresAt && now().getTime() - expiresAt < EXPIRED_HINT_MS
        ? 'Aquela pergunta já expirou e nada foi feito. Se ainda quiser, é só pedir de novo.'
        : null;
    }

    if (YES_NO_PENDING.has(pending.tipo) || (pending.tipo === 'split' && pending.step === 'confirmar')) {
      return 'Só para eu não errar: responda *sim* para confirmar ou *não* para cancelar. Por enquanto, nada foi feito.';
    }

    return 'Ainda preciso da sua resposta para a pergunta acima 👆 Para deixar para lá, envie _cancelar_.';
  }

  // "recebi 800" sem cobrança de amigo em aberto é tratado como entrada de dinheiro.
  async function processObligation(session, text) {
    const result = features.splits && features.friends ? await obligationService.process(session, text) : null;

    if (features.salaryPlan && result === NO_OPEN_RECEIPT_MESSAGE) {
      return (await salaryPlanService.incomeFallback(session, text)) || result;
    }

    return result;
  }

  async function processConsent(phone, session, text) {
    if (!features.conversationalAi && !features.investmentResearch) {
      return null;
    }

    const result = await consentService.process(session, text);

    if (!result) {
      return null;
    }

    const command = normalizedCommand(text);

    // Comandos de IA exigem a flag de IA; pesquisa externa exige a flag de pesquisa.
    if (!features.conversationalAi && /\b(ia|inteligencia artificial|consentimento|aceito|concordo|recuso)\b/.test(command)) {
      return null;
    }

    if (result.resumeText) {
      const context = getContext();

      if (context) {
        context.aiConsent = true;
      }

      const resumed = await respond(phone, session, await conversationService.process(session, result.resumeText));

      return resumed ? `${result.message}\n\n${resumed}` : result.message;
    }

    return result.message;
  }

  async function process(phone, session, text) {
    if (!anyEnabled || !hasValidAccessSession(session)) {
      return null;
    }

    const tag = sessionTag(session);

    if (features.cards || features.splits) {
      await migrationService.ensureUser(tag).catch(() => null);
    }

    const pendingReply = await handlePending(phone, session, text);

    if (pendingReply) {
      return pendingReply;
    }

    const hint = pendingHint(session, text);

    if (hint) {
      return hint;
    }

    const consentReply = await processConsent(phone, session, text);

    if (consentReply) {
      return consentReply;
    }

    const handlers = [
      () => privacyDataService.process(phone, session, text),
      () => (features.personalities ? personalityService.process(session, text) : null),
      () => (personalizationService ? personalizationService.process(session, text, { phone }) : null),
      () => (features.friends ? friendService.process(session, text) : null),
      () => (features.cards ? cardService.process(session, text) : null),
      () => (bankService ? bankService.process(session, text) : null),
      () => (features.insights ? insightsService.process(session, text) : null),
      // Antes de educação e pesquisa: "como investir meu salário" pede o plano pessoal.
      () => (features.salaryPlan ? salaryPlanService.process(session, text) : null),
      () => (features.education ? educationService.process(session, text) : null),
      () => (features.investmentResearch ? researchService.process(session, text) : null),
      () => (features.advisor ? advisorService.process(session, text) : null),
      () => processObligation(session, text),
      () => (features.splits ? balanceService.process(session, text) : null),
      () => (features.splits && features.friends ? splitService.start(session, text) : null),
      // Depois de todos os comandos: "ifood é lazer" ensina uma categoria.
      () => (personalizationService ? personalizationService.processShortRule(session, text, { phone }) : null),
      // Por último: "recebi pix de 200" vira entrada, nunca gasto.
      () => (features.salaryPlan ? salaryPlanService.processIncome(session, text) : null),
    ];

    for (const handler of handlers) {
      const result = await handler();

      if (result !== null && result !== undefined) {
        return await respond(phone, session, result);
      }
    }

    return null;
  }

  async function processFallback(phone, session, text) {
    if (!features.conversationalAi || !hasValidAccessSession(session)) {
      return null;
    }

    return await respond(phone, session, await conversationService.process(session, text));
  }

  // Última tentativa antes do "não entendi": orienta quando a pergunta era sobre dinheiro.
  async function lastChance(session, text) {
    if (!hasValidAccessSession(session)) {
      return null;
    }

    return features.education ? educationService.fallback(text) : null;
  }

  // Contexto usado pelos provedores de IA durante a mensagem.
  async function requestContext(session, options = {}) {
    const context = {
      aiConsent: false,
      aiDisabled: false,
      messageId: options.messageId || null,
      tag: hasValidAccessSession(session) ? sessionTag(session) : null,
    };

    if (features.conversationalAi && context.tag) {
      try {
        const state = await consentService.aiState(context.tag);

        context.aiConsent = state === 'aceito';
        context.aiDisabled = state === 'recusado' || state === 'revogado';
      } catch (_) {
        context.aiDisabled = true;
      }
    }

    return context;
  }

  async function personalityFor(session) {
    return features.personalities && hasValidAccessSession(session)
      ? await personalityService.getPersonality(session)
      : null;
  }

  async function frameAlert(session, message) {
    const personality = await personalityFor(session);

    return personality ? frame(personality, 'alert', message) : message;
  }

  // Comentário objetivo do Econômico após registrar um gasto.
  async function expenseComment(session) {
    const personality = await personalityFor(session);

    if (personality !== 'economico' || !transactionStore) {
      return '';
    }

    const tag = sessionTag(session);
    const [profile, expenses, goal] = await Promise.all([
      userData.readChild(tag, 'perfilFinanceiro'),
      transactionStore.listMonthlyExpensesWithIds({ date: now(), group: 'SALVAMONEY', user: tag }),
      userData.readChild(tag, `metasEconomia/${dateUtils.monthKey(now())}`),
    ]);
    const { paidExpenses } = splitExpensesByPaymentStatus(expenses);
    const total = paidExpenses.reduce((sum, expense) => sum + Number(expense.value || 0), 0);
    const renda = Number(profile?.rendaMensal) || null;

    return economicoComment(personality, {
      economiaProjetada: renda ? renda - total : null,
      orcamentoMensal: profile?.orcamentoMensal,
      prioridades: profile?.prioridades,
      totalMes: total,
      valorMeta: goal && goal.ativo !== false ? goal.valorMeta : null,
    });
  }

  // Exemplos mostrados no "ajuda". Cada linha com "- " traz comandos separados por " · ";
  // test/help.test.js envia todos eles para garantir que continuam funcionando.
  function helpLines() {
    const lines = [];

    if (features.insights) {
      lines.push('Raio-x dos gastos:', '- raio-x · raio-x de agosto', '- detalhar alimentação · comparar meses', '- onde mais compro · minhas assinaturas', '');
    }

    if (features.salaryPlan) {
      lines.push('Salário e investimentos:', '- plano do salário · caiu meu salário', '- recebi 500 de freela · minhas entradas', '- simular 300 por mês por 5 anos', '');
    }

    if (features.education) {
      lines.push('Aprender sobre dinheiro:', '- temas · próxima aula · dica do dia', '- por que investir? · o que é CDB?', '- CDB ou poupança?', '');
    }

    if (features.bankSync && bankService?.available()) {
      lines.push('Banco (Open Finance, somente leitura):', '- conectar banco · meus bancos', '- saldo bancário · extrato bancário', '- minha fatura · meus investimentos', '');
    }

    if (personalizationService) {
      lines.push('Do seu jeito:', '- minhas dicas · minhas preferências', '- me chame de Cris · sou iniciante', '- meu foco é sair das dívidas', '- ifood é lazer · minhas regras', '');
    }

    if (features.friends) {
      lines.push('Amigos:', '- adicionar amigo 123456', '- aceitar amigo 123456', '- apelido Carlos', '- meus amigos', '');
    }

    if (features.splits) {
      lines.push('Divisões e cobranças:', '- dividir 150 com Carlos', '- a conta deu 300 e Carlos deve metade', '- cobranças · balanço', '- paguei cobrança 1 · recebi cobrança 2', '- cobrar novamente Carlos', '');
    }

    if (features.cards) {
      lines.push('Cartões:', '- adicionar cartão Nubank fecha dia 3 vence dia 10', '- meus cartões', '- minha fatura Nubank fechou hoje', '');
    }

    if (features.personalities) {
      lines.push('Personalidade:', '- personalidades', '- mudar personalidade para professor', '');
    }

    if (features.advisor) {
      lines.push('Consultoria:', '- orientação financeira', '- despesas essenciais 2200', '- dívida cartão 2000 juros 12% ao mês', '');
    }

    if (features.investmentResearch) {
      lines.push('Investimentos:', '- pesquisar investimentos', '- ativar pesquisa externa', '');
    }

    if (anyEnabled) {
      lines.push('Privacidade:', '- meus dados · exportar meus dados · apagar meus dados');

      if (features.conversationalAi) {
        lines.push('- ativar IA · desativar IA');
      }

      lines.push('');
    }

    return lines;
  }

  return {
    anyEnabled,
    bankService,
    composeWeeklyReport: (session, text) => weeklyComposer.compose(session, text),
    consentService,
    expenseComment,
    frameAlert,
    helpLines,
    lastChance,
    obligationService,
    personalityService,
    process,
    processFallback,
    requestContext,
  };
}

module.exports = {
  createAssistantService,
};
