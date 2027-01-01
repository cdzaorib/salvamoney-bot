'use strict';

const { createAgent } = require('../agent/agent');
const { createBankLabels } = require('../agent/bank-text');
const { createMemory } = require('../agent/memory');
const { createTools } = require('../agent/tools');
const { getContext } = require('../ai/request-context');
const { createMigrationService } = require('../services/migration-service');
const { splitExpensesByPaymentStatus } = require('../services/transaction-store');
const { createCharges } = require('../social/charges');
const { createLocks } = require('../social/locks');
const { SUBJECT: OWN_ACCOUNT } = require('./account-notices');
const { MESSAGE, createOutbox } = require('../social/outbox');
const { createPaymentPlans } = require('../social/payment-plans');
const { createPendingCenter } = require('../social/pending-center');
const { createRecurringSplits } = require('../social/recurring-splits');
const { createSettlements } = require('../social/settlements');
const { createSplitSource } = require('../social/split-source');
const { createSplits } = require('../social/splits');
const { createAdvisorService } = require('./advisor-service');
const { parseAgreementCommand, readRecurring } = require('./agreement-commands');
const { createAgreementService } = require('./agreement-service');
const { createBalanceReportService } = require('./balance-report-service');
const { createCardService } = require('./card-service');
const { asksAboutBills } = require('./charge-commands');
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
const { createRepeatService } = require('./repeat-service');
const { ACTION_DONE: DUPLICATE_MESSAGE, UNFINISHED: UNFINISHED_MESSAGE } = require('./repeated-message');
const { createSharedExpense } = require('./shared-expense');
const { createSplitService, splitIdOf } = require('./split-service');
const { createUserDataStore, hasOpenQuestion, hasValidAccessSession, sessionTag } = require('./user-data');
const { createWeeklyReportComposer } = require('./weekly-report-composer');
const { localDateParts } = require('./weekly-report-scheduler');

const PENDING_TTL_MS = 15 * 60 * 1000;
// A hora em que um aviso de outra pessoa espera a manhã.
const NIGHT = { from: 23, until: 7 };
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
  const financeData = agentIsOn ? createFinanceData({ dateUtils, db, firebaseOps, now }) : null;
  const bankLabels = agentIsOn ? createBankLabels({ financeData, todayIso: () => dateUtils.todayIso(now()) }).list : null;
  // A conversa guardada de cada pessoa e o que ela pediu para lembrar. Só existe com o agente ligado.
  const memory = agentIsOn ? createMemory({
    aiGateway,
    audit,
    bankLabels,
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
  const todayIso = () => dateUtils.todayIso(now());

  // O horário em que o bot pode escrever sem ninguém ter falado com ele, o mesmo das mensagens proativas.
  const localHour = () => localDateParts(now(), config?.timeZone || 'America/Sao_Paulo').hour;
  const hours = { from: config?.schedulers?.reminderHour ?? 9, until: config?.schedulers?.quietHourStart ?? 21 };
  const isDaytime = () => localHour() >= hours.from && localHour() < hours.until;
  // O que um amigo acabou de fazer também é esperado à noite, e só a madrugada espera. O que o bot conta por conta própria
  // respeita o horário das mensagens automáticas.
  const night = config?.schedulers?.night || NIGHT;
  const isNight = () => localHour() >= night.from || localHour() < night.until;
  const mustWait = ({ assunto }, { isAround }) => (assunto === OWN_ACCOUNT ? !isDaytime() : isNight() && !isAround);

  // O que uma pessoa precisa saber porque outra agiu: a central de notificações do painel e a fila do WhatsApp.
  const outbox = createOutbox({
    canRetry: isDaytime, db, firebaseOps, logger, mustWait, now,
    // A outra pessoa vai saber, agora ou de manhã: "desfazer" não mexe mais nisso.
    onDeliver: ({ assunto }) => {
      const context = getContext();

      if (context && assunto !== OWN_ACCOUNT) {
        context.avisou = true;
      }
    },
  });

  outbox.register(MESSAGE, async ({ dados, para }) => {
    const contact = await userData.getContact(para);

    return contact?.phone ? await notify.tracked(contact.phone, dados?.texto) : null;
  });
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
    outbox,
    relationship: async (tag, friendTag) => (features.splits ? await obligationService.relationship(tag, friendTag) : null),
    remember,
    todayIso,
    userData,
  });
  // As contas entre amigos. As regras ficam em src/social: a conversa do WhatsApp e o painel web usam as mesmas.
  const isFriend = async (tag, friendTag) => Boolean(await friendService.findActiveFriendByTag(tag, friendTag));
  const charges = createCharges({
    dateUtils,
    db,
    firebaseOps,
    inbox: friendService.inbox,
    isFriend,
    locks: createLocks({ db, firebaseOps, now }),
    nicknamesOf: friendService.nicknamesOf,
    notify,
    now,
    outbox,
    todayIso,
    userData,
  });
  const splits = createSplits({
    cardOf: async (tag, cardId) => (features.cards ? (await cardService.listCards(tag)).find(({ id }) => id === cardId) || null : null),
    categoryFor: async (me, text) => await expenseService?.categoryFor?.({ group: 'SALVAMONEY', phone: me.phone, user: me.tag }, text),
    charges,
    dateUtils,
    isFriend,
    now,
    todayIso,
    userData,
  });
  // Os combinados: juntar as contas dos dois lados, acertar uma dívida em parcelas e dividir a mesma conta todo mês.
  const settlements = createSettlements({
    charges,
    db,
    firebaseOps,
    inbox: friendService.inbox,
    isBlocked: friendService.social.isBlocked,
    nicknamesOf: friendService.nicknamesOf,
    notify,
    now,
    outbox,
    todayIso,
    userData,
  });
  const plans = createPaymentPlans({ charges, todayIso });
  const recurring = createRecurringSplits({ dateUtils, db, firebaseOps, now, splits, todayIso, userData });
  const splitSource = createSplitSource({ dateUtils, now, todayIso, userData });
  const pendingCenter = createPendingCenter({
    charges, dateOf: (iso) => dateUtils.todayIso(new Date(iso)), nicknamesOf: friendService.nicknamesOf, now, plans, recurring, settlements, social: friendService.social, todayIso,
  });
  const privacyDataService = createPrivacyDataService({
    audit,
    bankDeletion,
    clearMemory: async (tag) => await memory?.clearConversation(tag),
    conversationContext,
    db,
    firebaseOps,
    friendDeletion: async (tag) => ({ ...await friendService.social.deletionPaths(tag), ...await outbox.deletionPaths(tag), ...await settlements.deletionPaths(tag) }),
    friendNotices: async (tag) => (await outbox.list(tag, { limit: 500 })).items,
    hasMemory: Boolean(memory),
    now,
    saveSession,
    userData,
  });
  // Os lembretes e a pergunta de todo mês só saem sozinhos com as mensagens automáticas ligadas.
  const reminds = Boolean(features.proactive);
  const openNotice = async (session, kind, id) => await noticeDesk.show(session, kind, id);
  const obligationService = createObligationService({
    // O que os combinados mostram na lista de pendências e no perfil de cada amigo.
    agreements: {
      canNet: async (me, other) => await agreementService.canNet(me, other),
      pending: async (tag) => {
        const [agreed, monthly] = await Promise.all([agreementService.pending(tag), repeatService.pending(tag)]);

        return { groups: [...agreed.groups, ...monthly.groups], waiting: [...agreed.waiting, ...monthly.waiting] };
      },
    },
    center: pendingCenter,
    charges,
    dateUtils,
    db,
    firebaseOps,
    friendService,
    now,
    openNotice,
    plans,
    reminds,
    ruleOf: recurring.ruleOf,
    splits,
    userData,
  });
  const agreementService = createAgreementService({ board: obligationService.board, charges, friendService, openNotice, plans, reminds, settlements });
  const repeatService = createRepeatService({ friendService, inbox: friendService.inbox, recurring, reminds, userData });
  // Quem cuida de cada pergunta sobre as contas com amigos.
  const billServices = [obligationService, agreementService, repeatService];
  const noticeDesk = createNoticeDesk({
    // "Aceito" também responde ao aviso da IA, quando ele acabou de aparecer.
    consentAsked: (tag) => Boolean(features.conversationalAi && consentService.hasPrompt(tag)),
    inbox: friendService.inbox,
    isForOpen: (pending, said) => billServices.some((service) => service.isAnswerTo(pending, said)),
    // Uma cobrança já enviada continua podendo ser respondida, mesmo com as divisões novas desligadas.
    kinds: [...(features.friends ? [friendService.notice] : []), ...billServices.flatMap(({ notices }) => notices)],
    now,
  });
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
    ...(expenseService?.categoryFor ? { categoryFor: expenseService.categoryFor } : {}),
    dateUtils,
    features,
    friendService,
    now,
    recurring,
    reminds,
    source: splitSource,
    splits,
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
    bankLabels,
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
      financeData,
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

  async function answerPending(phone, session, pending, said) {
    const { justAsked, no, text, yes } = said;

    if (pending.tipo === 'split') {
      const reply = await splitService.handleReply({ ...session, phone }, pending, { justAsked, no, text, yes });

      if (!reply) {
        return null;
      }

      // "É a mesma conta": em vez de anotar outra dívida, aceita a cobrança que já estava esperando.
      if (reply.accept) {
        await clearPending(phone, session);

        return await respond(phone, session, await obligationService.actOn({ ...session, phone }, reply.accept, 'accept'));
      }

      if (reply.execute) {
        const message = await once(session, `pending:${pending.id}`, 'divisao', () => splitService.execute({ ...session, phone }, pending));

        // A primeira confirmação não terminou: a pergunta continua aberta para a nova tentativa.
        if (message === UNFINISHED_MESSAGE) {
          return message;
        }

        // Nada foi gravado porque outra mudança estava em andamento: a mesma pergunta vale de novo.
        if (message?.busy) {
          return await respond(phone, session, { message: message.message, pendingAction: { ...pending, id: undefined } });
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

    // As perguntas sobre as contas com amigos. A mesma resposta repetida não age duas vezes.
    const billService = billServices.find(({ questions: asked }) => asked.has(pending.tipo));

    if (billService) {
      const result = await billService.answer(session, pending, said, (execute) => once(session, `pending:${pending.id}`, pending.tipo, execute));

      // A primeira confirmação não terminou: a pergunta continua aberta para a nova tentativa.
      if (result === null || result === undefined || result === UNFINISHED_MESSAGE) {
        return result ?? null;
      }

      if (typeof result === 'string' && !no) {
        await markFinal(session);
      }

      // Sem uma pergunta nova na resposta, a de antes já foi respondida: o próximo "1" não é para ela.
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

    await clearPending(phone, session);

    return null;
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

  // A resposta à prévia de uma divisão que está na tela. Vem antes de tudo: "muda a parte do Carlos para 80" e "errei"
  // também são jeitos de falar de um gasto já anotado.
  async function answerSplit(phone, session, text) {
    return hasValidAccessSession(session) && session.pendingAction?.tipo === 'split' ? await handlePending(phone, session, text) : null;
  }

  // O que só pode ser sobre as contas com amigos. Null quando não é, ou quando a frase fala de quem não está na lista.
  async function answerBills(phone, session, text) {
    if (!features.friends || !features.splits || !hasValidAccessSession(session)) {
      return null;
    }

    const command = normalizedCommand(text);
    const isAboutFriends = parseAgreementCommand(command) || readRecurring(command) || asksAboutBills(text);
    const handlers = [
      ...(isAboutFriends ? [agreementService, repeatService, obligationService].map((service) => () => service.process(session, text)) : []),
      () => splitService.declared(session, text),
    ];

    for (const handler of handlers) {
      const result = await handler();

      if (result !== null && result !== undefined) {
        return await respond(phone, session, result);
      }
    }

    return null;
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

  // A última tentativa antes do "não entendi": o aviso que acabou de chegar ou a conta que a pessoa citou por um nome que não existe.
  async function answerUnread(phone, session, text) {
    if (!hasValidAccessSession(session)) {
      return null;
    }

    const found = await noticeDesk.repeat(session) || (features.splits && features.friends ? await obligationService.unread(session, text) : null);

    return found ? await respond(phone, session, found) : null;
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
      // O id que o aplicativo deu à mensagem: é como ele reconhece, na conversa guardada, a que ele mesmo mandou.
      idNoAparelho: options.clientMessageId || null,
      messageId: options.messageId || null,
      recebidaEm: now().toISOString(),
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
    answerBills,
    answerNotice,
    answerUnread,
    answerSplit,
    anyEnabled,
    // Abre uma pergunta em nome de outra parte do sistema: guarda o que espera resposta e devolve o texto.
    ask: async (phone, session, result) => await respond(phone, session, result),
    composeWeeklyReport: (session, text) => weeklyComposer.compose(session, text),
    consentService,
    // Os cartões da pessoa, só com o apelido e os dias da fatura.
    cardsOf: async (tag) => (features.cards ? await cardService.listCards(tag) : []),
    createFriendPin,
    expenseComment,
    // A pessoa escreveu: devolve os avisos que tinham chegado desde a última mensagem dela.
    heard: async (tag) => {
      const channel = getContext()?.canal;

      // Só uma mensagem no WhatsApp abre a janela de 24 horas.
      if (channel !== 'app') {
        outbox.heard(tag);
      }

      return await friendService.inbox.heard(tag, channel);
    },
    // Convites de amizade feitos para este número antes de a conta existir.
    invitesWaiting: async (session) => (features.friends ? await friendService.claimWaitingInvites(session) : ''),
    memory,
    offerContact,
    obligationService,
    // O horário dos avisos que o bot manda por conta própria.
    noticeHours: hours,
    localHour,
    // Os avisos, inclusive os que ainda não saíram: o servidor tenta de novo a cada minuto.
    outbox,
    personalityService,
    process,
    processFallback,
    remindNotice: async (phone, session) => await respond(phone, session, await noticeDesk.remind(session)),
    repeatService: features.friends && features.splits ? repeatService : null,
    requestContext,
    // Por que o gasto de uma conta dividida não muda nem sai sozinho. Sem a parte de divisão ligada, nada prende um gasto.
    sharedExpense: features.friends && features.splits
      ? createSharedExpense({ listOf: charges.listOf, nicknamesOf: friendService.nicknamesOf })
      : { billsOf: async () => () => null, whyFixed: async () => null, whyKeep: async () => null },
    social: features.friends ? friendService.social : null,
    // As contas entre amigos, com as mesmas regras e avisos da conversa. Null com a parte de divisão desligada.
    sharedBills: features.friends && features.splits ? { charges, pendingCenter, plans, recurring, settlements, source: splitSource, splits } : null,
  };
}

module.exports = {
  createAssistantService,
};
