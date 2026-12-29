'use strict';

const { getContext } = require('../ai/request-context');
const { createMigrationService } = require('../services/migration-service');
const { splitExpensesByPaymentStatus } = require('../services/transaction-store');
const { createAdvisorService } = require('./advisor-service');
const { createBalanceReportService } = require('./balance-report-service');
const { createCardService } = require('./card-service');
const { createConsentService } = require('./consent-service');
const { createConversationService } = require('./conversation-service');
const { fromCents, normalizedCommand } = require('./finance-utils');
const { goalGapCents } = require('./free-balance-service');
const { createFriendService, readPhoneAnswer } = require('./friend-service');
const { createInvestmentResearchService } = require('./investment-research-service');
const { monthGoal } = require('./month-goal');
const { createNotifier } = require('./notifier');
const { createObligationService } = require('./obligation-service');
const { questionOf } = require('./open-question');
const { createPersonalityService, economicoComment, frame } = require('./personality-service');
const { createPrivacyDataService } = require('./privacy-data-service');
const { createSplitService, splitIdOf } = require('./split-service');
const { createUserDataStore, hasValidAccessSession, sessionTag } = require('./user-data');
const { createWeeklyReportComposer } = require('./weekly-report-composer');

const PENDING_TTL_MS = 15 * 60 * 1000;
const DUPLICATE_MESSAGE = 'Essa ação já foi registrada ✅ Nada foi duplicado.';

// Orquestra os recursos novos. Cada subsistema respeita a própria feature flag
// e devolve null quando a mensagem não é dele, preservando o fluxo existente.
function createAssistantService({
  afterIncome,
  afterSplit = async () => null,
  aiGateway,
  askExpense,
  bankDeletion,
  botPhone,
  braveClient,
  config,
  conversationContext,
  costTracker,
  dateUtils,
  db,
  expenseService,
  firebaseOps,
  idempotencyStore,
  loadFacts,
  loadFreeBalance = async () => null,
  logger = console,
  notificationSender,
  now = () => new Date(),
  personalName = async () => '',
  personalStyle = async () => '',
  questions,
  registrarGasto,
  remember = async () => {},
  runCommand,
  saveSession,
  suggestCommand,
  summaryHandler,
  transactionStore,
  weeklyReportService,
}) {
  const features = config?.features || {};
  const anyEnabled = Object.values(features).some(Boolean);
  const userData = createUserDataStore({ db, firebaseOps });

  const notify = createNotifier({ logger, notificationSender });
  const consentService = createConsentService({ config, conversationContext, now, remember, userData });
  const personalityService = createPersonalityService({ now, remember, userData });
  const privacyDataService = createPrivacyDataService({ bankDeletion, conversationContext, db, firebaseOps, now, saveSession, userData });
  const friendService = createFriendService({
    botPhone: botPhone || (() => config?.botPhone), db, firebaseOps, notify, now, remember, todayIso: () => dateUtils.todayIso(now()), userData,
  });
  const obligationService = createObligationService({ dateUtils, db, firebaseOps, friendService, notify, now, userData });
  const cardService = createCardService({
    dateUtils,
    db,
    firebaseOps,
    now,
    onCardClosed: async (session, card, closingIso) => (features.splits
      ? await obligationService.closeCardCycle(session, card, closingIso)
      : { closed: 0 }),
    remember,
    userData,
  });
  const splitService = createSplitService({
    cardService,
    categoryFor: expenseService?.categoryFor,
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
  const advisorService = createAdvisorService({
    afterIncome,
    now,
    personalityService: features.personalities ? personalityService : null,
    remember,
    userData,
  });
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

  // O que sai de todo texto antes de ir para a IA.
  async function privacyTerms(tag) {
    const friends = features.friends ? await friendService.activeFriends(tag) : [];
    const [me, chosenName] = await Promise.all([userData.getContact(tag), personalName(tag)]);

    return {
      knownTags: [tag, ...friends.map((friend) => friend.tag)],
      names: [me?.firstName !== 'Alguém' && me?.firstName, chosenName].filter(Boolean),
      nicknames: friends.map((friend) => friend.apelido),
    };
  }

  const conversationService = createConversationService({
    aiGateway,
    askExpense,
    balanceService,
    config,
    consentService,
    conversationContext,
    dateUtils,
    expenseService,
    loadFacts,
    logger,
    now,
    personalStyle,
    personalityService: features.personalities ? personalityService : null,
    privacyTerms,
    runCommand,
    splitService,
    suggestCommand,
    summaryHandler,
    todayIso: () => dateUtils.todayIso(now()),
    transactionStore,
    userData,
  });
  const migrationService = createMigrationService({ db, firebaseOps, logger, now });
  const weeklyComposer = createWeeklyReportComposer({ balanceService, features, personalityService, weeklyReportService });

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

    // Falta só um pedaço do pedido: a resposta seguinte completa o comando.
    if (result.template) {
      return await suggestCommand({ ...session, phone }, { message: result.message, template: result.template });
    }

    if (result.pendingAction) {
      await savePending(phone, session, { ...result.pendingAction, pergunta: questionOf(result.message) });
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

  // O que envolve outra pessoa já foi avisado a ela. "Desfazer" logo depois não pode mexer em outra coisa.
  const markFinal = async (session) => await remember(session, [], { isNew: true });

  async function handlePending(phone, session, text) {
    const pending = session?.pendingAction;

    // As perguntas do copiloto são dele, mesmo quando a resposta não serve para nenhuma.
    if (!pending?.tipo || pending.tipo === 'copiloto') {
      return null;
    }

    const expired = !pending.expiresAt || new Date(pending.expiresAt).getTime() < now().getTime();
    const answer = questions.read(phone, pending, text, { noSaves: pending.tipo === 'advisor_question' });

    if (pending.tipo === 'data_deletion') {
      if (/^apagar meus dados\s+\d{6}$/.test(normalizedCommand(text)) || answer.no) {
        return await privacyDataService.confirmDeletion(phone, session, text);
      }

      await clearPending(phone, session);
      return null;
    }

    if (expired) {
      await clearPending(phone, session);
      return null;
    }

    if (answer.unclear) {
      return await questions.repeat(phone);
    }

    const reply = await answerPending(phone, session, pending, answer);

    if (reply) {
      questions.keep(phone, pending);
    }

    return reply;
  }

  async function answerPending(phone, session, pending, { justAsked, no, text, yes }) {
    if (pending.tipo === 'split') {
      const reply = await splitService.handleReply(session, pending, { no, text, yes });

      if (!reply) {
        return null;
      }

      if (reply.execute) {
        const message = await once(session, `pending:${pending.id}`, 'divisao', () => splitService.execute(session, pending));

        await markFinal(session);
        await clearPending(phone, session);

        return [message, await afterSplit({ ...session, phone }, splitIdOf(pending))].filter(Boolean).join('\n\n');
      }

      if (reply.pendingAction) {
        return await respond(phone, session, { ...reply, pendingAction: { ...reply.pendingAction, id: pending.id } });
      }

      return await respond(phone, session, reply);
    }

    if (pending.tipo === 'advisor_question') {
      const answer = await advisorService.answer(session, pending, text, { justAsked });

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

      return await respond(phone, cleanSession, await advisorService.planOrAsk(cleanSession));
    }

    // "Adicionar amigo", sem o número: a resposta seguinte é o WhatsApp da pessoa.
    if (pending.tipo === 'friend_number') {
      const number = readPhoneAnswer(text);

      if (!number && !no) {
        return null;
      }

      await clearPending(phone, session);

      if (!number) {
        return 'Tudo bem, deixei para depois. Quando quiser: *adicionar amigo* e o WhatsApp da pessoa.';
      }

      const message = await once(session, `pending:${pending.id}`, 'convite', () => friendService.inviteByPhone(session, number));

      await markFinal(session);

      return message;
    }

    if (!yes && !no) {
      return null;
    }

    if (no) {
      await clearPending(phone, session);

      return 'Tudo bem, cancelado. Nada foi alterado.';
    }

    if (pending.tipo === 'ai_expense') {
      // A pergunta respondida fecha antes: anotar o gasto pode abrir outra.
      await clearPending(phone, session);

      return await once(session, `pending:${pending.id}`, 'gasto_ia', () => registrarGasto(session, pending.expense, 'ia'));
    }

    let message = null;

    if (pending.tipo === 'friend_remove') {
      message = await once(session, `pending:${pending.id}`, 'amizade', () => friendService.confirmRemoval(session, pending.friendTag));
    } else if (pending.tipo === 'friend_invite') {
      message = await once(session, `pending:${pending.id}`, 'convite', () => friendService.inviteByPhone(session, pending.numero));
    } else if (['inform_payment', 'confirm_receipt', 'approve_suggestion', 'cancel_charge'].includes(pending.tipo)) {
      message = await once(session, `pending:${pending.id}`, pending.tipo, () => obligationService.executePending(session, pending));
    }

    await markFinal(session);
    await clearPending(phone, session);

    return message;
  }

  async function processConsent(phone, session, text) {
    if (!features.conversationalAi && !features.investmentResearch) {
      return null;
    }

    // "Aceito" e "recuso" também respondem a uma cobrança ou a um convite de amigo. Só falam da IA para quem
    // acabou de receber o aviso dela: sem o aviso, nenhum consentimento é gravado.
    if (/^(?:sim[, ]+)?(?:eu )?aceito$|^(?:eu )?recuso$|^nao aceito$/.test(normalizedCommand(text)) &&
      !(features.conversationalAi && consentService.hasPrompt(sessionTag(session)))) {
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

      // Sem resposta agora, a pessoa precisa saber que a pergunta não foi adiante.
      return `${result.message}\n\n${resumed || 'Não consegui responder à sua mensagem agora. Pode mandar de novo?'}`;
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

    const consentReply = await processConsent(phone, session, text);

    if (consentReply) {
      return consentReply;
    }

    const handlers = [
      () => privacyDataService.process(phone, session, text),
      () => (features.personalities ? personalityService.process(session, text) : null),
      () => (features.friends ? friendService.process(session, text) : null),
      () => (features.cards ? cardService.process(session, text) : null),
      () => (features.investmentResearch ? researchService.process(session, text) : null),
      () => (features.advisor ? advisorService.process(session, text) : null),
      () => (features.splits && features.friends ? obligationService.process(session, text) : null),
      () => (features.splits ? balanceService.process(session, text) : null),
      () => (features.splits && features.friends ? splitService.start(session, text) : null),
    ];

    for (const handler of handlers) {
      const result = await handler();

      if (result !== null && result !== undefined) {
        return await respond(phone, session, result);
      }
    }

    return null;
  }

  // Um contato compartilhado na conversa vira um convite de amizade, depois do "sim".
  async function offerContact(phone, session, contacts) {
    if (!features.friends) {
      return 'Recebi o contato, mas a parte de amigos está desligada por aqui.';
    }

    const offer = friendService.offerContact(session, contacts);
    const pending = session?.pendingAction;
    const justAsked = pending?.tipo === 'friend_number' && new Date(pending.expiresAt).getTime() > now().getTime();

    // A pessoa acabou de pedir para adicionar alguém: o contato já é a resposta, sem perguntar de novo.
    if (justAsked && offer?.pendingAction?.numero) {
      await clearPending(phone, session);

      const message = await once(session, `pending:${pending.id}`, 'convite', () => friendService.inviteByPhone(session, offer.pendingAction.numero));

      await markFinal(session);

      return message;
    }

    return await respond(phone, session, offer);
  }

  async function processFallback(phone, session, text, options) {
    if (!features.conversationalAi || !hasValidAccessSession(session)) {
      return null;
    }

    return await respond(phone, session, await conversationService.process(session, text, options));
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
        context.privacyTerms = () => privacyTerms(context.tag);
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
    const [profile, expenses, savedGoal] = await Promise.all([
      userData.readChild(tag, 'perfilFinanceiro'),
      transactionStore.listMonthlyExpensesWithIds({ date: now(), group: 'SALVAMONEY', user: tag }),
      userData.readChild(tag, `metasEconomia/${dateUtils.monthKey(now())}`),
    ]);
    const { paidExpenses } = splitExpensesByPaymentStatus(expenses);
    const total = paidExpenses.reduce((sum, expense) => sum + Number(expense.value || 0), 0);
    const goal = monthGoal(profile, savedGoal);
    const hasGoal = goal && goal.ativo !== false;
    const balance = hasGoal ? await loadFreeBalance(session) : null;

    return economicoComment(personality, {
      faltaParaMeta: balance ? fromCents(goalGapCents(balance)) : null,
      orcamentoMensal: profile?.orcamentoMensal,
      prioridades: profile?.prioridades,
      totalMes: total,
      valorMeta: hasGoal ? goal.valorMeta : null,
    });
  }

  return {
    activeFriends: async (session) => (features.friends ? await friendService.activeFriends(sessionTag(session)) : []),
    anyEnabled,
    composeWeeklyReport: (session, text) => weeklyComposer.compose(session, text),
    consentService,
    expenseComment,
    frameAlert,
    // Convites de amizade feitos para este número antes de a conta existir.
    invitesWaiting: async (session) => (features.friends ? await friendService.claimWaitingInvites(session) : ''),
    offerContact,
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
