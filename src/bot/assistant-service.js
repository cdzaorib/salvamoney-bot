'use strict';

const { createAgent } = require('../agent/agent');
const { createMemory } = require('../agent/memory');
const { createTools } = require('../agent/tools');
const { getContext } = require('../ai/request-context');
const { createMigrationService } = require('../services/migration-service');
const { splitExpensesByPaymentStatus } = require('../services/transaction-store');
const { createAdvisorService } = require('./advisor-service');
const { createBalanceReportService } = require('./balance-report-service');
const { createCardService } = require('./card-service');
const { createConsentService } = require('./consent-service');
const { createConversationService } = require('./conversation-service');
const { createFinanceData } = require('./finance-data');
const { fromCents, normalizedCommand } = require('./finance-utils');
const { goalGapCents } = require('./free-balance-service');
const { createFriendService } = require('./friend-service');
const { createInvestmentResearchService } = require('./investment-research-service');
const { monthGoal } = require('./month-goal');
const { WHICH, createNoticeDesk } = require('./notice-desk');
const { createNotifier } = require('./notifier');
const { createObligationService } = require('./obligation-service');
const { questionOf } = require('./open-question');
const { DEFAULT_PERSONALITY, PERSONALITIES, containsForbiddenWord, createPersonalityService, economicoComment } = require('./personality-service');
const { createPrivacyDataService } = require('./privacy-data-service');
const { ACTION_DONE: DUPLICATE_MESSAGE, UNFINISHED: UNFINISHED_MESSAGE } = require('./repeated-message');
const { createSplitService, splitIdOf } = require('./split-service');
const { createUserDataStore, hasOpenQuestion, hasValidAccessSession, sessionTag } = require('./user-data');
const { createWeeklyReportComposer } = require('./weekly-report-composer');

const PENDING_TTL_MS = 15 * 60 * 1000;
const FRIEND_QUESTIONS = new Set(['friend_block', 'friend_invite', 'friend_number', 'friend_pick', 'friend_pin_new', 'friend_remove', 'friend_rename']);

// Orquestra os recursos novos. Cada subsistema respeita a própria feature flag
// e devolve null quando a mensagem não é dele, preservando o fluxo existente.
function createAssistantService({
  afterIncome,
  audit = null,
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
  getSession = async () => null,
  hasAccessPin = false,
  idempotencyStore,
  loadFacts,
  loadFreeBalance = async () => null,
  logger = console,
  notificationSender,
  now = () => new Date(),
  // Perguntas de sim ou não abertas por outras partes do sistema (por exemplo, liberar um aparelho):
  // { tipo: async ({ no, pending, phone, session, yes }) => resposta }.
  pendingHandlers = {},
  personalName = async () => '',
  personalStyle = async () => '',
  questions,
  registrarGasto,
  remember = async () => {},
  runCommand,
  // O mesmo que runCommand, mas avisa quando o motor de regras não reconheceu o pedido.
  runForAgent = runCommand,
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
  const agentIsOn = Boolean(features.conversationalAi && aiGateway?.chat && config?.ai?.agent !== false);
  // A conversa guardada de cada pessoa e o que ela pediu para lembrar. Só existe com o agente ligado.
  const memory = agentIsOn ? createMemory({
    aiGateway,
    audit,
    config,
    listTags: async () => Object.keys((await firebaseOps.get(firebaseOps.ref(db, 'grupos/SALVAMONEY/usuarios'))).val() || {}),
    logger,
    now,
    userData,
  }) : null;
  // Quem recusa ou desliga a IA não deixa conversa guardada para trás.
  const everyContext = {
    clear: async (tag) => {
      conversationContext?.clear(tag);
      await memory?.clearConversation(tag);
    },
  };
  const consentService = createConsentService({ audit, config, conversationContext: everyContext, now, remember, userData });
  const personalityService = createPersonalityService({ now, remember, userData });
  const friendService = createFriendService({
    botPhone: botPhone || (() => config?.botPhone),
    dateOf: (iso) => dateUtils.todayIso(new Date(iso)),
    db,
    firebaseOps,
    hasAccessPin,
    hasOpenQuestion: async (phone) => hasOpenQuestion(await getSession(phone), now()),
    logger,
    notify,
    now,
    remember,
    todayIso: () => dateUtils.todayIso(now()),
    userData,
  });
  const privacyDataService = createPrivacyDataService({
    audit,
    bankDeletion,
    clearMemory: async (tag) => await memory?.clearConversation(tag),
    conversationContext,
    db,
    firebaseOps,
    friendDeletion: friendService.social.deletionPaths,
    hasMemory: Boolean(memory),
    now,
    saveSession,
    userData,
  });
  const noticeDesk = createNoticeDesk({
    // "Aceito" também responde ao aviso da IA, quando ele acabou de aparecer.
    consentAsked: (tag) => Boolean(features.conversationalAi && consentService.hasPrompt(tag)),
    inbox: friendService.inbox,
    kinds: features.friends ? [friendService.notice] : [],
    now,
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
      surnames: me?.surnames || [],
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
  // O que a pessoa configurou sobre a conversa. Vai para o modelo como informação sobre ela, e não
  // como frases prontas: quem escreve é o modelo.
  async function conversationPreferences(session) {
    const style = features.personalities ? await personalityService.getPersonality(session) : DEFAULT_PERSONALITY;

    const asked = getContext()?.voice;

    return [
      ...(asked?.asked === 'formal' ? ['Ela pediu um tratamento mais formal.'] : []),
      ...(asked?.asked === 'leve' ? ['Ela pediu um tratamento mais descontraído.'] : []),
      ...(asked?.emoji === false ? ['Ela pediu respostas sem emojis.'] : []),
      ...(style !== DEFAULT_PERSONALITY ? [`Ela escolheu este jeito de conversa: ${PERSONALITIES[style].descricao}. Sem insultar, humilhar ou julgar os gastos dela.`] : []),
    ];
  }

  // A IA que conversa: escolhe as ferramentas abaixo e escreve a resposta. Cada ferramenta usa um
  // serviço que já existe, sempre na conta de quem mandou a mensagem.
  const agent = agentIsOn ? createAgent({
    aiGateway,
    config,
    forbidden: containsForbiddenWord,
    logger,
    memory,
    now,
    preferences: conversationPreferences,
    privacyTerms,
    todayIso: () => dateUtils.todayIso(now()),
    tools: createTools({
      aggregates: conversationService.aggregates,
      askExpense,
      balanceReport: features.splits ? (session) => balanceService.report(session) : null,
      categoryFor: expenseService?.categoryFor,
      customCategories: async (session) => await expenseService?.getCategoriasPersonalizadas?.(session) || {},
      features,
      financeData: createFinanceData({ dateUtils, db, firebaseOps, now }),
      getSession,
      memory,
      respond: (phone, session, result) => respond(phone, session, result),
      runCommand: runForAgent,
      splitStart: features.splits && features.friends ? (session, text) => splitService.start(session, text) : null,
      suggestCommand,
      todayIso: () => dateUtils.todayIso(now()),
    }),
  }) : null;
  const migrationService = createMigrationService({ db, firebaseOps, logger, now });
  const weeklyComposer = createWeeklyReportComposer({ balanceService, features, weeklyReportService });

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

    // Um PIN sai com o texto exato, e não fica na conversa guardada para a IA.
    if (result.literal) {
      Object.assign(getContext() || {}, { literal: true });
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

    const { duplicate, result, unfinished } = await idempotencyStore.run({
      execute,
      key,
      scope: sessionTag(session),
      tipo,
    });

    if (!duplicate) {
      return result;
    }

    return unfinished ? UNFINISHED_MESSAGE : DUPLICATE_MESSAGE;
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

        // A primeira confirmação não terminou: a pergunta continua aberta para a nova tentativa.
        if (message === UNFINISHED_MESSAGE) {
          return message;
        }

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

    if (pending.tipo === WHICH) {
      return await finishChoice(phone, session, await noticeDesk.choose(session, pending, { no, text }));
    }

    // As perguntas sobre amizades. Repetir a resposta não repete o convite: quem garante é o registro da amizade.
    if (FRIEND_QUESTIONS.has(pending.tipo)) {
      const result = await friendService.answer(session, pending, { no, text, yes });

      if (result === null || result === undefined) {
        return null;
      }

      if (!no) {
        await markFinal(session);
      }

      if (!result.pendingAction) {
        await clearPending(phone, session);
      }

      return await respond(phone, session, result);
    }

    if (!yes && !no) {
      return null;
    }

    if (pendingHandlers[pending.tipo]) {
      // Fecha a pergunta antes de responder: um "sim" repetido não age duas vezes.
      await clearPending(phone, session);

      return await pendingHandlers[pending.tipo]({ no, pending, phone, session, yes });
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

    if (['inform_payment', 'confirm_receipt', 'approve_suggestion', 'cancel_charge'].includes(pending.tipo)) {
      message = await once(session, `pending:${pending.id}`, pending.tipo, () => obligationService.executePending(session, pending));
    }

    // A primeira confirmação não terminou: a pergunta continua aberta para a nova tentativa.
    if (message === UNFINISHED_MESSAGE) {
      return message;
    }

    await markFinal(session);
    await clearPending(phone, session);

    return message;
  }

  // A pessoa escolheu a qual aviso estava respondendo. A pergunta que estava aberta antes volta a valer.
  async function finishChoice(phone, session, choice) {
    if (!choice) {
      return null;
    }

    const { acted, consent, message, restore, result, retry } = choice;

    if (acted) {
      await markFinal(session);
    }

    if (result?.pendingAction || choice.pendingAction) {
      return await respond(phone, session, result?.pendingAction ? result : choice);
    }

    await (restore ? savePending(phone, session, restore) : clearPending(phone, session));

    if (retry) {
      return await runCommand({ ...session, phone }, retry);
    }

    if (consent) {
      return await processConsent(phone, { ...await getSession(phone), phone }, consent);
    }

    const said = result ? result.message ?? result : message;

    return [said, restore?.pergunta && `Voltando ao que eu tinha perguntado:\n${restore.pergunta}`].filter(Boolean).join('\n\n');
  }

  // A resposta a um aviso de outra pessoa: um convite de amizade, uma cobrança. Null quando não é o caso.
  async function answerNotice(phone, session, text, exact) {
    if (!hasValidAccessSession(session)) {
      return null;
    }

    const answered = await noticeDesk.answer(session, text, exact);

    if (!answered) {
      return null;
    }

    if (answered.acted) {
      await markFinal(session);
    }

    return await respond(phone, session, answered.acted ? answered.result : answered);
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

      const resumed = agent
        ? (await agent.reply({ phone, session, text: result.resumeText }))?.text
        : await respond(phone, session, await conversationService.process(session, result.resumeText));

      // Sem resposta agora, a pessoa precisa saber que a pergunta não foi adiante.
      return `${result.message}\n\n${resumed || 'Não consegui responder à sua mensagem agora. Pode mandar de novo?'}`;
    }

    return result.message;
  }

  async function process(phone, session, text) {
    if (!hasValidAccessSession(session)) {
      return null;
    }

    // Com todos os recursos desligados, só as perguntas de outras partes do sistema continuam valendo.
    if (!anyEnabled) {
      return pendingHandlers[session.pendingAction?.tipo] ? await handlePending(phone, session, text) : null;
    }

    const tag = sessionTag(session);

    if (features.cards || features.splits) {
      await migrationService.ensureUser(tag).catch(() => null);
    }

    const pendingReply = await handlePending(phone, session, text);

    if (pendingReply) {
      return pendingReply;
    }

    // Avisos de privacidade e controles da memória vão sempre com o texto exato.
    const literal = (reply) => {
      Object.assign(getContext() || {}, { literal: true });

      return reply;
    };
    const consentReply = await processConsent(phone, session, text);

    if (consentReply) {
      return literal(consentReply);
    }

    const memoryReply = memory ? await memory.process(session, text) : null;

    if (memoryReply) {
      return literal(memoryReply);
    }

    const privacyReply = await privacyDataService.process(phone, session, text);

    if (privacyReply !== null && privacyReply !== undefined) {
      return literal(await respond(phone, session, privacyReply));
    }

    const handlers = [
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

  // Toda conta nova já nasce com o seu PIN de amizade. Se falhar aqui, ele é criado na primeira vez que for pedido.
  async function createFriendPin(tag) {
    if (!features.friends) {
      return;
    }

    try {
      await friendService.social.ensurePin(tag);
    } catch {
      logger.warn?.('[amizade] o PIN de uma conta nova ficou para depois.');
    }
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
      const message = await friendService.inviteByPhone(session, offer.pendingAction.numero);

      await markFinal(session);
      await clearPending(phone, session);

      return await respond(phone, session, message);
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
      // Por onde a mensagem chegou: "whatsapp" ou "app". A conta e os serviços são os mesmos.
      canal: options.channel === 'app' ? 'app' : 'whatsapp',
      messageId: options.messageId || null,
      tag: hasValidAccessSession(session) ? sessionTag(session) : null,
    };

    if (features.conversationalAi && context.tag) {
      try {
        const state = await consentService.aiState(context.tag);

        context.aiConsent = state === 'aceito';
        context.aiDisabled = state === 'recusado' || state === 'revogado';
        // Com o aceite, quem conversa é o agente: o motor de regras para de responder conversa fiada.
        context.agent = Boolean(agent && context.aiConsent);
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
    agent,
    answerNotice,
    anyEnabled,
    // Abre uma pergunta em nome de outra parte do sistema: guarda o que espera resposta e devolve o texto.
    ask: async (phone, session, result) => await respond(phone, session, result),
    composeWeeklyReport: (session, text) => weeklyComposer.compose(session, text),
    consentService,
    createFriendPin,
    expenseComment,
    // A pessoa escreveu: devolve os avisos que tinham chegado desde a última mensagem dela.
    heard: async (tag) => (features.friends ? await friendService.inbox.heard(tag, getContext()?.canal) : new Set()),
    // Convites de amizade feitos para este número antes de a conta existir.
    invitesWaiting: async (session) => (features.friends ? await friendService.claimWaitingInvites(session) : ''),
    memory,
    offerContact,
    obligationService,
    personalityService,
    process,
    processFallback,
    remindNotice: async (phone, session) => await respond(phone, session, await noticeDesk.remind(session)),
    requestContext,
    social: features.friends ? friendService.social : null,
  };
}

module.exports = {
  createAssistantService,
};
