'use strict';

const { getContext } = require('../ai/request-context');
const { parsearGastoIncompleto } = require('../expense-parser');
const { createPanelAccess } = require('../panel/panel-access');
const { createSelicClient } = require('../research/selic-client');
const { createAnnualExpenseService } = require('./annual-expense-service');
const { createBankSyncService } = require('./bank-sync-service');
const { createCategoryLearningService } = require('./category-learning-service');
const { VALUE_SLOT } = require('./command-builder');
const { createCorrectionService } = require('./correction-service');
const { createDebtsView } = require('./debts-view');
const { createExpenseGuard } = require('./expense-guard');
const { createFinanceData } = require('./finance-data');
const { formatShort, normalizedCommand, plainValue, toCents } = require('./finance-utils');
const { createFreeBalanceService, moneyLine } = require('./free-balance-service');
const { createGoalService } = require('./goal-service');
const { parseAmountAnswer } = require('./goals');
const { createInvestmentGuideService } = require('./investment-guide-service');
const { createInvoiceImportService } = require('./invoice-import-service');
const { asksUndo } = require('./last-record');
const { createLastRecordService } = require('./last-record-service');
const { createMerchantRulesService } = require('./merchant-rules-service');
const { createMoneyFacts } = require('./money-facts');
const { createMoneySituation } = require('./money-situation');
const { createMonthlyBills } = require('./monthly-bills');
const { createNotifier } = require('./notifier');
const { createOpenQuestion, questionOf } = require('./open-question');
const { createPanelService } = require('./panel-service');
const { createPurchaseSimulation } = require('./purchase-simulation');
const { createReviewService, isReviewCommand, isUndoReviewCommand } = require('./review-service');
const { createSavingsAdviceService } = require('./savings-advice-service');
const { createSavingsSpots } = require('./savings-spots');
const { createSerialQueue } = require('./serial-queue');
const { createSpendingView } = require('./spending-view');
const { createSubscriptionService } = require('./subscription-service');
const { SIM, createSuggestions } = require('./suggestions');
const { createToldInvoiceService } = require('./told-invoice-service');
const { askInReais, readUnclear } = require('./unclear-expense');
const { createUpcomingBills } = require('./upcoming-bill-service');
const { createUserDataStore, hasOpenQuestion, hasValidAccessSession, sessionTag } = require('./user-data');
const { saysNeverMind } = require('./value-fix');
const { createWeeklyClosingService } = require('./weekly-closing-service');

const PENDING_TYPE = 'copiloto';
const PENDING_MINUTES = 30;
const OPTION = /^(?:(?:e |a |o )?(?:opcao |numero )?([1-9])|(?:a |o )?(primeir[oa]|segund[oa]|terceir[oa]))$/;
const CANCEL_CSV = /^cancel(?:ar?|e) (?:a |essa )?fatura$/;
const SAVED_ALONE = /^(?:guardei|economizei|poupei|juntei)(?: (?:um |uma )?(?:dinheir\w+|pouco|grana|valor|algo))?$/;
// Nestas perguntas o "não" também grava: a fatura vira gasto, as compras ficam separadas, a pessoa não tem dívida.
const NO_SAVES = new Set(['fatura_manual', 'investir', 'revisar']);
// Uma palavra só: falta o valor e o resto.
const ALONE = [
  [/^(?:gastei|comprei|paguei|gasto|nov[oa] (?:gasto|compra|despesa)|(?:anot|registr|lanc)(?:ar|a|e)(?: (?:um |uma )?(?:gasto|compra|despesa|conta|coisa))?|(?:adicion|cadastr)(?:ar|a|e) (?:um |uma )?(?:gasto|compra|despesa)|inclu(?:ir|i|a) (?:um |uma )?(?:gasto|compra|despesa)|(?:gastei|comprei|paguei) (?:um |uma )?(?:gasto|compra|conta|coisa))$/, 'Quanto foi, e com o quê? Exemplo: *50 no mercado*.'],
  [/^(?:recebi|ganhei|entrou|caiu)(?: (?:um )?(?:dinheiro|pix|deposito))?$/, 'Quanto entrou? Exemplo: *recebi 500 de freela*.\nSe foi o salário, conte assim: *recebo 3000 todo dia 5*.'],
  [/^(?:r\$ ?)?\d[\d.,]*(?: mil)?(?: reais)? (?:todo (?:santo )?dia \d{1,2}|(?:todo|por|ao|cada) mes|mensa(?:l|is))$/,
    'Esse valor é o seu salário ou uma conta?\n• Salário: *recebo 3000 todo dia 5*\n• Conta: *aluguel 900 todo dia 10*'],
];

// Conduz as conversas de várias etapas do assistente financeiro: conciliação,
// revisão, fechamento e o que ele aprende. Sessão guarda só a pergunta em aberto.
function createCopilotService({
  dateUtils,
  db,
  env,
  features = {},
  fetchImpl,
  firebaseOps,
  getSession,
  logger = console,
  notificationSender,
  now = () => new Date(),
  panelUrl = '',
  questions,
  registerExpense,
  runElsewhere = async () => null,
  saveSession,
}) {
  const financeData = createFinanceData({ dateUtils, db, firebaseOps, now });
  const rules = createMerchantRulesService({ financeData, now });
  const bankSync = createBankSyncService({ dateUtils, env, fetchImpl, financeData, logger, now, rules });
  const review = createReviewService({ dateUtils, financeData, now, rules });
  const invoices = createInvoiceImportService({ dateUtils, financeData, logger, now, rules });
  const expenseGuard = createExpenseGuard({
    balanceLine,
    dateUtils,
    financeData,
    findBillPayment: bankSync.findBillPayment,
    findOpenBill: async (session, nome) => await upcoming.findOpen(session, nome),
    now,
    openInvoices: async (session, phone) => await balances.openInvoices(session, phone),
  });
  const annual = createAnnualExpenseService({ dateUtils, financeData, now });
  const subscriptions = createSubscriptionService({ dateUtils, financeData, now });
  const balances = createFreeBalanceService({
    bankSync,
    dateUtils,
    extrasFor: async (tag, period) => {
      const { recebedores, ...repeated } = await subscriptions.upcoming(tag, period);
      const sources = [repeated, await annual.commitments(tag, period)];

      return { recebedores, ...Object.fromEntries(['items', 'labels', 'notes'].map((key) => [key, sources.flatMap((source) => source[key] || [])])) };
    },
    financeData,
    now,
  });
  const categories = createCategoryLearningService({ dateUtils, financeData, logger, now, rules });
  const closing = createWeeklyClosingService({ balances, bankSync, categories, dateUtils, financeData, now, review, subscriptions });
  const loadSituation = createMoneySituation({ dateUtils, financeData, now });
  const goals = createGoalService({
    canShare: features.sharedGoals === true,
    dateUtils,
    db,
    financeData,
    firebaseOps,
    loadSituation,
    notify: createNotifier({ logger, notificationSender }),
    now,
    userData: createUserDataStore({ db, firebaseOps }),
  });
  const savings = createSavingsAdviceService({ destinations: [annual.deposit, goals.deposit], financeData, loadSituation, now });
  const savingSpots = createSavingsSpots({ financeData, loadSituation, subscriptions });
  const investments = createInvestmentGuideService({
    canResearch: features.investmentResearch === true,
    currentSelic: createSelicClient({ fetchImpl, logger, now }),
    dateUtils,
    financeData,
    loadSituation,
    now,
  });
  const toldInvoices = createToldInvoiceService({
    askAmount: expenseGuard.askMissing, balances, canSaveCards: features.cards === true, dateUtils, financeData, now, registerExpense,
  });
  const purchases = createPurchaseSimulation({ annual, balances, dateUtils, financeData, now });
  const spending = createSpendingView({ dateUtils, financeData, loadSituation, now });
  const debts = createDebtsView({ canRegister: features.advisor === true, dateUtils, financeData, now });
  const bills = createMonthlyBills({ dateUtils, financeData, now, register: runElsewhere });
  const suggestions = createSuggestions({ canSpend: balances.process, dateUtils, now });
  const upcoming = createUpcomingBills({
    balances, canCharge: features.splits === true && features.friends === true, dateUtils, financeData,
    forgetInvoice: async (session, phone, card) => await toldInvoices.forget(session, phone, card) || await expenseGuard.askUnpaid(session, card),
    limitFor: bills.limitFor, now, register: runElsewhere, tellInvoice: toldInvoices.tellBill,
  });
  const panelAccess = createPanelAccess({ baseUrl: panelUrl, db, firebaseOps, getSession, now });
  const panel = createPanelService({
    annual, balances, categories, dateUtils, financeData, goals, loadSituation, now, review, subscriptions,
  });
  const loadFacts = createMoneyFacts({ annual, balances, dateUtils, financeData, goals, loadSituation, now, review, subscriptions });
  const inOrder = createSerialQueue();
  const openQuestion = questions || createOpenQuestion({ getSession, now, saveSession });
  const lastRecord = createLastRecordService({ balanceLine, dateUtils, financeData, isLastQuestion: openQuestion.isLast, now, runCommand });
  const corrections = createCorrectionService({
    balanceLine, categories, dateUtils, financeData, findOpenBill: upcoming.findOpen, lastSaved: lastRecord.justNoted, now, runCommand,
  });

  async function balanceLine(session, phone) {
    const { balance } = await balances.calculate(session, phone);

    return balance ? moneyLine(balance) : '';
  }

  async function writePending(phone, session, pending) {
    // O telefone vem junto da sessão durante a mensagem, mas não é gravado nela.
    const { pendingAction: _old, pendingDelete, phone: _phone, ...clean } = session || {};
    const { validadeMin = PENDING_MINUTES, ...data } = pending || {};

    await saveSession(phone, {
      ...clean,
      ...(pending ? {
        pendingAction: {
          ...data,
          ...(financeData.hasNoted() ? { anotou: true } : {}),
          expiresAt: new Date(now().getTime() + validadeMin * 60000).toISOString(),
          tipo: PENDING_TYPE,
        },
      } : pendingDelete && { pendingDelete }),
    });
  }

  async function respond(phone, session, result) {
    if (!result || typeof result === 'string') {
      return result || null;
    }

    // Um pedido que só o bot sabe atender, como apagar um gasto: quem chamou começa de novo com ele.
    if (result.again) {
      if (result.clear) {
        await writePending(phone, session, null);
      }

      return { again: result.again, isTyped: result.isTyped };
    }

    // A pergunta respondida fecha antes: anotar o gasto pode abrir outra.
    if (result.expense) {
      if (result.clear) {
        await writePending(phone, session, null);
      }

      return [result.message, await registerExpense(session, result.expense)].filter(Boolean).join('\n\n');
    }

    const next = (result.review && await review.start(session)) || (result.paid && await balances.askAlreadyOut(session, phone)) || null;
    const pending = next?.pending || result.pending;
    const message = [result.message, next?.pending ? next.message : ''].filter(Boolean).join('\n\n');

    if (pending) {
      await writePending(phone, session, { ...pending, pergunta: questionOf(message) });
    } else if (result.clear) {
      await writePending(phone, session, null);
    }

    return message;
  }

  const replies = {
    anual: async (phone, session, pending, answer) => await annual.reply(session, pending, answer),
    assinaturas: async (phone, session, pending, answer) => await subscriptions.reply(session, pending, answer),
    categoria: async (phone, session, pending, answer) => await categories.reply(session, pending, answer),
    // Um comando que o bot sugeriu. A pergunta fecha antes, porque ele pode abrir outra.
    async comando(phone, session, { comando }, { no, yes }) {
      if (no) {
        return { clear: true, message: 'Tudo bem, não mudei nada.' };
      }

      if (!yes) {
        return null;
      }

      await writePending(phone, session, null);

      return await runCommand(phone, session, comando);
    },
    // Falta só o valor: a resposta completa o comando que o bot já montou.
    async valor(phone, session, { comando }, { no, text }) {
      if (no) {
        return { clear: true, message: 'Tudo bem, não mudei nada.' };
      }

      const answer = parseAmountAnswer(text, dateUtils.todayIso(now()));

      if (!answer) {
        return null;
      }

      await writePending(phone, session, null);

      const command = comando.replace(VALUE_SLOT, plainValue(answer.valor));

      // Se depois vier "na verdade é 350", o que muda é o comando, não o número solto.
      Object.assign(getContext() || {}, { relido: command });

      return await runCommand(phone, session, command);
    },
    // Saídas numeradas: cada uma roda um comando ou anota um gasto. Com uma só, basta o SIM.
    async opcao(phone, session, { opcoes }, { no, text, yes }) {
      const options = Object.values(opcoes || {});
      const plain = normalizedCommand(text);
      const [, digit, word] = plain.match(OPTION) || [];
      const at = digit ? Number(digit) - 1 : word ? ['primeir', 'segund', 'terceir'].indexOf(word.slice(0, -1)) : options.length === 1 && yes ? 0
        : options.findIndex(({ palavras }) => palavras && new RegExp(`^(?:\\S+ ){0,3}(?:${palavras})(?: \\S+){0,3}$`).test(plain));
      const { comando, gasto } = options[at] || {};

      if (comando || gasto) {
        return { clear: true, ...(gasto ? { expense: gasto } : { again: comando }) };
      }

      return no ? { clear: true, message: 'Tudo bem, não mudei nada.' } : digit ? 'Responda com um dos números da lista.' : null;
    },
    conta_avulsa: async (phone, session, pending, answer) => await upcoming.reply(session, phone, pending, answer),
    contas: async (phone, session, pending, answer) =>
      await upcoming.replyMonthly(session, phone, pending, answer) || await bills.reply(session, pending, answer),
    async conciliar(phone, session, pending, { no, yes }) {
      if (no) {
        return { clear: true, message: 'Tudo bem, não lancei nada. Quando quiser, envie *conciliar banco*.' };
      }

      return yes ? { clear: true, ...await bankSync.confirm(session, phone, pending) } : null;
    },
    async fatura_csv(phone, session, pending, { no, text, yes }) {
      return yes || no || CANCEL_CSV.test(normalizedCommand(text))
        ? await invoices.process(session, phone, `${yes ? 'confirmar' : 'cancelar'} fatura ${pending.codigo}`)
        : null;
    },
    fatura_manual: async (phone, session, pending, answer) => await expenseGuard.replyBill(session, pending, answer),
    fatura_repetida: async (phone, session, pending, answer) => await expenseGuard.replyRepeated(session, pending, answer),
    async fechamento(phone, session, pending, { no, yes }) {
      if (no) {
        return { clear: true, message: 'Tudo bem. Quando quiser, envie *revisar*.' };
      }

      return yes ? { clear: true, ...await review.start(session) } : null;
    },
    async gasto(phone, session, pending, answer) {
      if (answer.no) {
        return { clear: true, message: 'Tudo bem, não anotei nada.' };
      }

      const completed = expenseGuard.completeExpense(pending, answer.text, answer);

      if (completed?.again) {
        Object.assign(getContext() || {}, { relido: completed.again });
      }

      return completed?.expense || completed?.again ? { ...completed, clear: true } : completed;
    },
    guardar: async (phone, session, pending, answer) => await savings.reply(session, pending, answer),
    investir: async (phone, session, pending, answer) => await investments.reply(session, pending, answer),
    ja_saiu: async (phone, session, pending, answer) => await balances.replyAlreadyOut(session, phone, pending, answer),
    meta: async (phone, session, pending, answer) => await goals.reply(session, pending, answer),
    renda: async (phone, session, pending, answer) => await savings.replyIncome(session, pending, answer),
    revisar: async (phone, session, pending, answer) => await review.reply(session, pending, answer),
    fatura_informada: async (phone, session, pending, answer) => await toldInvoices.reply(session, phone, pending, answer),
  };

  async function handlePending(phone, session, text) {
    // Lê de novo: outra mensagem da pessoa pode ter respondido enquanto esta esperava.
    const pending = (await getSession(phone))?.pendingAction;

    if (pending?.tipo !== PENDING_TYPE || !replies[pending.acao]) {
      return null;
    }

    if (!(Date.parse(pending.expiresAt) > now().getTime())) {
      await writePending(phone, session, null);
      return null;
    }

    const answer = openQuestion.read(phone, pending, text, { noSaves: NO_SAVES.has(pending.acao) });

    if (answer.unclear) {
      return await openQuestion.repeat(phone);
    }

    const reply = await respond(phone, session, await replies[pending.acao](phone, session, pending, answer));

    if (reply) {
      openQuestion.keep(phone, pending);
    }

    return reply;
  }

  const handlers = [
    (session, phone, text) => askInReais(text, dateUtils.todayIso(now())),
    (session, phone, text) => lastRecord.process(session, phone, text),
    (session, phone, text) => corrections.process(session, phone, text),
    (session, phone, text) => {
      if (isUndoReviewCommand(text)) {
        return review.undo(session);
      }

      return isReviewCommand(text) ? review.start(session) : null;
    },
    (session, phone, text) => bankSync.process(session, phone, text),
    (session, phone, text) => expenseGuard.process(session, phone, text),
    (session, phone, text) => toldInvoices.process(session, phone, text),
    (session, phone, text) => corrections.notSpent(session, phone, text),
    (session, phone, text) => closing.process(session, phone, text),
    (session, phone, text) => balances.process(session, phone, text),
    (session, phone, text) => purchases.process(session, phone, text),
    (session, phone, text) => debts.process(session, text),
    (session, phone, text) => spending.process(session, text),
    (session, phone, text) => upcoming.process(session, phone, text),
    (session, phone, text) => savings.process(session, text),
    (session, phone, text) => investments.process(session, text),
    (session, phone, text) => subscriptions.process(session, text),
    (session, phone, text) => annual.process(session, text),
    (session, phone, text) => goals.process(session, text),
    (session, phone, text) => (features.webPanel === true ? panelAccess.process(session, phone, text) : null),
    (session, phone, text) => categories.process(session, text),
    (session, phone, text) => bills.process(session, text),
    (session, phone, text) => suggestions.process(session, phone, text),
    (session, phone, text) => upcoming.talk(session, phone, text),
  ];

  async function runHandlers(phone, session, text) {
    for (const handler of handlers) {
      const result = await handler(session, phone, text);

      if (result) {
        return await respond(phone, session, result);
      }
    }

    return null;
  }

  async function runCommand(phone, session, command) {
    return await runHandlers(phone, session, command) || await runElsewhere(session, command);
  }

  // Volta a resposta, null, ou { again } com o pedido que deve entrar no lugar desta mensagem.
  async function process(phone, session, text) {
    if (!hasValidAccessSession(session)) {
      return null;
    }

    // Registrar um gasto pode abrir outra pergunta, e ela precisa saber em qual conversa.
    const current = { ...session, phone };

    return await inOrder(sessionTag(session), async () =>
      (!asksUndo(text) && !saysNeverMind(text) && await handlePending(phone, current, text)) || await runHandlers(phone, current, text));
  }

  // Quem grava por conta própria avisa aqui o que vai mudar, para "desfazer" e "apagar último" valerem.
  // Depois de criado, uma falha não pode parecer que nada foi gravado.
  async function remember(session, paths, { isNew = false } = {}) {
    try {
      await financeData.remember(sessionTag(session), paths, { isNew });
    } catch (error) {
      if (!isNew) {
        throw error;
      }

      logger.error?.('[registro] falha ao guardar o que foi criado.');
    }
  }

  async function onExpenseSaved(session, path) {
    try {
      await financeData.noteExpense(sessionTag(session), path);
    } catch {
      logger.error?.('[registro] falha ao juntar o gasto aos outros da mensagem.');
    }
  }

  // Mostra o que vai fazer e espera o SIM, ou pergunta o valor que falta no comando.
  // O comando é sempre montado pelo bot, nunca é texto da IA.
  async function suggest(session, { command, message, template }) {
    const pending = template ? { acao: 'valor', comando: template } : { acao: 'comando', comando: command };

    return await inOrder(sessionTag(session), async () => await respond(session.phone, session, { message, pending }));
  }

  // A frase tem um valor, mas parece conversa: só vira gasto depois do SIM.
  async function confirmExpense(session, { valor, ...known }) {
    return await inOrder(sessionTag(session), async () => await respond(session.phone, session, {
      message: `Não tenho certeza se isso é um gasto. Anoto *${known.desc}*, ${formatShort(toCents(valor))}? ${SIM}\nSe for outro assunto, escreva de outro jeito ou envie *ajuda*.`,
      pending: { ...known, acao: 'gasto', sugestao: valor, validadeMin: 10 },
    }));
  }

  // Falta o valor ou o nome do gasto: a resposta seguinte completa o que já se sabe.
  async function askExpense(session, known) {
    return known && hasValidAccessSession(session)
      ? await inOrder(sessionTag(session), async () => await respond(session.phone, session, await expenseGuard.askMissing(session, known)))
      : null;
  }

  // Uma frase com duas leituras ou dois pedidos: pergunta em vez de escolher.
  async function askUnclear(session, text) {
    return hasValidAccessSession(session)
      ? await inOrder(sessionTag(session), async () => await respond(session.phone, session, readUnclear(text, dateUtils.todayIso(now()))))
      : null;
  }

  async function askMissing(session, text) {
    const command = normalizedCommand(text);
    const [, reply] = ALONE.find(([pattern]) => pattern.test(command)) || [];

    if (SAVED_ALONE.test(command) && hasValidAccessSession(session)) {
      return await suggest(session, { message: 'Boa! 👏 Quanto você guardou?', template: `guardei ${VALUE_SLOT}` });
    }

    const known = parsearGastoIncompleto(text, dateUtils.todayIso(now()));
    // Um número sem mais nada pode ser a resposta da pergunta que ainda está aberta.
    const isAnswer = known?.solto && hasOpenQuestion(session, now());

    return reply || await askUpcoming(session, text) || await askExpense(session, isAnswer ? null : known);
  }

  // "Aluguel 900 dia 28", dito antes do dia 28: ainda não é gasto, mas o dinheiro já pode ficar separado.
  async function askUpcoming(session, text) {
    return hasValidAccessSession(session)
      ? await inOrder(sessionTag(session), async () => await respond(session.phone, session, await upcoming.answer(session, session.phone, text)))
      : null;
  }

  // A fatura em CSV chega com quebras de linha ou anexo, antes dos comandos comuns.
  async function processInvoice(phone, session, text, media) {
    return await inOrder(sessionTag(session) || phone, async () =>
      await respond(phone, session, await invoices.process(session, phone, text, media)));
  }

  // Mensagem automática da semana. Só pergunta se a resposta não for confundida com outra
  // conversa em andamento, e só na sessão da própria conta.
  async function weeklyClosing(session, phone) {
    return await inOrder(sessionTag(session), async () => {
      const current = await getSession(phone);
      const canAsk = hasValidAccessSession(current) && sessionTag(current) === sessionTag(session) && !hasOpenQuestion(current, now());
      const result = await closing.compose(session, phone, { canAsk });

      return result && await respond(phone, current, result);
    });
  }

  async function withCard(session, expense) {
    return hasValidAccessSession(session) ? await expenseGuard.withCard(session, expense) : expense;
  }

  // Resposta que substitui o registro do gasto, ou null para registrar normalmente.
  async function beforeExpense(session, expense) {
    return hasValidAccessSession(session)
      ? await respond(session.phone, session, await expenseGuard.beforeExpense(session, expense))
      : null;
  }

  // A conta dividida podia já estar nos gastos. Uma falha aqui não desfaz a divisão.
  async function afterSplit(session, splitId) {
    try {
      return await inOrder(sessionTag(session), async () =>
        await respond(session.phone, session, await review.askAboutSplit(session, splitId)));
    } catch {
      logger.error?.('[divisao] falha ao procurar a mesma conta nos gastos.');
      return null;
    }
  }

  // Repetição, despesa anual ou conta a pagar quitada e aumento de assinatura. Uma falha aqui não desfaz o registro.
  async function afterExpense(session, expense) {
    const notes = await Promise.all([expenseGuard.duplicateWarning, annual.afterExpense, subscriptions.afterExpense, upcoming.afterExpense].map(async (check) => {
      try {
        return await check(session, expense);
      } catch {
        logger.error?.('[gastos] falha ao conferir o que foi registrado.');
        return '';
      }
    }));

    return notes.filter(Boolean).join('\n\n');
  }

  // Uma conta paga no dia em que a pessoa contou o saldo: pergunta se o dinheiro já tinha saído dele.
  async function askAfterPaying(session) {
    try {
      return hasValidAccessSession(session) ? await respond(session.phone, session, await balances.askAlreadyOut(session, session.phone)) || '' : '';
    } catch {
      logger.error?.('[saldo] falha ao conferir se o pagamento já tinha saído.');
      return '';
    }
  }

  // Depois que a pessoa conta quanto ganha: quanto é bom, muito bom e excelente guardar.
  async function afterIncome(session, { received = false } = {}) {
    try {
      return await respond(session.phone, session, await savings.advise(session, { justPaid: received })) || '';
    } catch {
      logger.error?.('[economia] falha ao sugerir quanto guardar.');
      return '';
    }
  }

  // Faltou dizer quanto recebe por mês: a resposta pode ser só o valor.
  async function askIncome(session, message) {
    return await respond(session.phone, session, { message, pending: { acao: 'renda' } });
  }

  // O mesmo número de "quanto posso gastar?" para toda resposta que fala do que sobra.
  // Null quando falta renda ou saldo para calcular.
  async function freeBalance(session) {
    return (await balances.calculate(session, session.phone)).balance;
  }

  return {
    afterExpense,
    afterIncome,
    afterSplit,
    askAfterPaying,
    askExpense,
    askIncome,
    askMissing,
    askUnclear,
    askUpcoming,
    beforeExpense,
    confirmExpense,
    explainFix: async (session, text) => (hasValidAccessSession(session)
      ? await inOrder(sessionTag(session), async () => await lastRecord.explain(session, text)) : null),
    forgetCategory: categories.forgetCategory,
    freeBalance,
    learnedCategory: categories.learnedCategory,
    // A compra parcelada grava muitos gastos de uma vez, sem passar por `onExpenseSaved`.
    markSaved: () => { financeData.markNoted(); },
    onExpenseSaved,
    moneyFacts: async (session) => await inOrder(sessionTag(session), async () => await loadFacts(session)),
    // O painel entra na mesma fila da conversa: as duas telas nunca mudam a mesma coisa ao mesmo tempo.
    panel: {
      act: async (session, phone, action) => await inOrder(sessionTag(session), async () => await panel.act(session, phone, action)),
      close: panelAccess.close,
      sessionFor: panelAccess.sessionFor,
      snapshot: async (session, phone) => await inOrder(sessionTag(session), async () => await panel.snapshot(session, phone)),
    },
    process,
    processInvoice,
    remember,
    savingSpots,
    suggest,
    weeklyClosing,
    withCard,
  };
}

module.exports = { createCopilotService };
