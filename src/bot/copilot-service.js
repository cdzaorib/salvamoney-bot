'use strict';

const { createBankSyncService } = require('./bank-sync-service');
const { createExpenseGuard } = require('./expense-guard');
const { createFinanceData } = require('./finance-data');
const { normalizedCommand } = require('./finance-utils');
const { createFreeBalanceService } = require('./free-balance-service');
const { createInvoiceImportService } = require('./invoice-import-service');
const { createMerchantRulesService } = require('./merchant-rules-service');
const { createReviewService, isReviewCommand, isUndoReviewCommand } = require('./review-service');
const { createSerialQueue } = require('./serial-queue');
const { hasValidAccessSession, sessionTag } = require('./user-data');
const { createWeeklyClosingService } = require('./weekly-closing-service');

const PENDING_TYPE = 'copiloto';
const PENDING_MINUTES = 30;
const YES = /^(?:sim|s|pode|pode sim|pode ser|confirmo|confirmar|ok|isso|claro|quero|bora|vamos)$/;
const NO = /^(?:nao|n|nao quero|cancelar|cancela|deixa|deixa pra la|agora nao|depois)$/;

// Conduz as conversas de várias etapas do assistente financeiro: conciliação,
// revisão, fechamento e o que ele aprende. Sessão guarda só a pergunta em aberto.
function createCopilotService({
  dateUtils,
  db,
  env,
  fetchImpl,
  firebaseOps,
  getSession,
  logger = console,
  now = () => new Date(),
  registerExpense,
  saveSession,
}) {
  const financeData = createFinanceData({ dateUtils, db, firebaseOps, now });
  const rules = createMerchantRulesService({ financeData, now });
  const bankSync = createBankSyncService({ dateUtils, env, fetchImpl, financeData, logger, now, rules });
  const review = createReviewService({ dateUtils, financeData, now, rules });
  const invoices = createInvoiceImportService({ dateUtils, financeData, logger, now, rules });
  const expenseGuard = createExpenseGuard({ dateUtils, financeData, now, registerExpense });
  const balances = createFreeBalanceService({ bankSync, dateUtils, financeData, now });
  const closing = createWeeklyClosingService({ balances, bankSync, dateUtils, financeData, now, review });
  const inOrder = createSerialQueue();

  async function writePending(phone, session, pending) {
    // O telefone vem junto da sessão durante a mensagem, mas não é gravado nela.
    const { pendingAction: _old, pendingDelete, phone: _phone, ...clean } = session || {};
    const { validadeMin = PENDING_MINUTES, ...data } = pending || {};

    await saveSession(phone, {
      ...clean,
      ...(pending ? {
        pendingAction: {
          ...data,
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

    const next = result.review ? await review.start(session) : null;
    const pending = next?.pending || result.pending;

    if (pending) {
      await writePending(phone, session, pending);
    } else if (result.clear) {
      await writePending(phone, session, null);
    }

    return [result.message, next?.pending ? next.message : ''].filter(Boolean).join('\n\n');
  }

  const replies = {
    async conciliar(phone, session, pending, { no, yes }) {
      if (no) {
        return { clear: true, message: 'Tudo bem, não lancei nada. Quando quiser, envie *conciliar banco*.' };
      }

      return yes ? { clear: true, ...await bankSync.confirm(session, phone, pending) } : null;
    },
    async fatura_csv(phone, session, pending, { no, yes }) {
      return yes || no
        ? await invoices.process(session, phone, `${yes ? 'confirmar' : 'cancelar'} fatura ${pending.codigo}`)
        : null;
    },
    fatura_manual: async (phone, session, pending, { text }) => await expenseGuard.replyBill(session, pending, text),
    async fechamento(phone, session, pending, { no, yes }) {
      if (no) {
        return { clear: true, message: 'Tudo bem. Quando quiser, envie *revisar*.' };
      }

      return yes ? { clear: true, ...await review.start(session) } : null;
    },
    revisar: async (phone, session, pending, { text }) => await review.reply(session, pending, text),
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

    const command = normalizedCommand(text);

    return await respond(phone, session, await replies[pending.acao](phone, session, pending, {
      no: NO.test(command), text, yes: YES.test(command),
    }));
  }

  const handlers = [
    (session, phone, text) => {
      if (isUndoReviewCommand(text)) {
        return review.undo(session);
      }

      return isReviewCommand(text) ? review.start(session) : null;
    },
    (session, phone, text) => bankSync.process(session, phone, text),
    (session, phone, text) => expenseGuard.process(session, text),
    (session, phone, text) => closing.process(session, phone, text),
    (session, phone, text) => balances.process(session, phone, text),
  ];

  async function process(phone, session, text) {
    if (!hasValidAccessSession(session)) {
      return null;
    }

    return await inOrder(sessionTag(session), async () => {
      const reply = await handlePending(phone, session, text);

      if (reply) {
        return reply;
      }

      for (const handler of handlers) {
        const result = await handler(session, phone, text);

        if (result) {
          return await respond(phone, session, result);
        }
      }

      return null;
    });
  }

  // A fatura em CSV chega com quebras de linha ou anexo, antes dos comandos comuns.
  async function processInvoice(phone, session, text, media) {
    return await inOrder(sessionTag(session) || phone, async () =>
      await respond(phone, session, await invoices.process(session, phone, text, media)));
  }

  function isBusy(session) {
    const { pendingAction, pendingDelete, signupStep } = session || {};

    return Boolean(signupStep || pendingDelete || Date.parse(pendingAction?.expiresAt) > now().getTime());
  }

  // Mensagem automática da semana. Só pergunta se a resposta não for confundida com outra
  // conversa em andamento, e só na sessão da própria conta.
  async function weeklyClosing(session, phone) {
    return await inOrder(sessionTag(session), async () => {
      const current = await getSession(phone);
      const canAsk = hasValidAccessSession(current) && sessionTag(current) === sessionTag(session) && !isBusy(current);
      const result = await closing.compose(session, phone, { canAsk });

      return result && await respond(phone, current, result);
    });
  }

  // Resposta que substitui o registro do gasto, ou null para registrar normalmente.
  async function beforeExpense(session, expense) {
    return hasValidAccessSession(session)
      ? await respond(session.phone, session, await expenseGuard.beforeExpense(session, expense))
      : null;
  }

  async function afterExpense(session, expense) {
    try {
      return await expenseGuard.duplicateWarning(session, expense);
    } catch {
      logger.error?.('[gastos] falha ao conferir repetição.');
      return '';
    }
  }

  return { afterExpense, beforeExpense, process, processInvoice, weeklyClosing };
}

module.exports = { createCopilotService };
