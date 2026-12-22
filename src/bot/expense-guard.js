'use strict';

const { daysBetween, isBillDescription } = require('../bank/classify');
const { looksRepeated } = require('./duplicate-finder');
const { formatDateBr, formatMoney, normalizedCommand, toCents } = require('./finance-utils');
const { sessionTag } = require('./user-data');

const CARD_HISTORY_DAYS = 45;
const TWIN_DAYS = 10;
const REVERT_MS = 60 * 60 * 1000;
const PREFERENCE = 'preferencias/faturaComoGasto';

function shiftDays(iso, days) {
  return new Date(Date.parse(iso) + days * 86400000).toISOString().slice(0, 10);
}

function parseBillPreference(text) {
  const match = normalizedCommand(text).match(/^(nao )?(?:contar|somar|conte|some) (?:a )?fatura (?:como gasto|nos gastos)$/);

  return match ? { count: !match[1] } : null;
}

// Cuida do gasto digitado: pagar a fatura não é gastar de novo e o que já veio do
// banco não deve entrar outra vez.
function createExpenseGuard({ dateUtils, financeData, now = () => new Date(), registerExpense }) {
  function paymentChanges({ data, desc, valor }) {
    const id = `m${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

    return { [`pagamentosFatura/${id}`]: { criadoEm: now().toISOString(), data, desc, valor } };
  }

  function savedMessage({ desc, valor }) {
    return [
      `💳 Anotei o pagamento de *${desc}*: ${formatMoney(valor)}.`,
      'Não somei nos gastos, porque as compras do cartão já contam quando são feitas.',
      'Se preferir somar, envie *contar fatura como gasto*.',
    ].join('\n');
  }

  async function hasCardPurchases(tag, date) {
    const expenses = await financeData.listExpenses(tag, { from: shiftDays(date, -CARD_HISTORY_DAYS), to: date });

    return expenses.some((expense) => (expense.conta === 'cartao' || expense.origem === 'fatura_csv' || expense.cartaoId ||
      expense.parcelaId) && expense.date <= date && daysBetween(expense.date, date) <= CARD_HISTORY_DAYS);
  }

  async function beforeExpense(session, expense) {
    const desc = String(expense.desc || expense.descricao || '').trim();
    const valor = Number(expense.valor || expense.value || 0);

    if (!(valor > 0) || !isBillDescription(desc)) {
      return null;
    }

    const tag = sessionTag(session);
    const preference = await financeData.read(tag, PREFERENCE);

    if (preference === true) {
      return null;
    }

    const payment = { data: expense.data || dateUtils.todayIso(now()), desc, valor };

    if (preference === false || await hasCardPurchases(tag, payment.data)) {
      await financeData.commit(tag, paymentChanges(payment));

      return savedMessage(payment);
    }

    return {
      message: [
        `💳 *${desc}* · ${formatMoney(valor)}`,
        'Você já anota aqui as compras desse cartão?',
        '',
        '*1* - Sim. Então a fatura não soma de novo',
        '*2* - Não. Conte a fatura como gasto',
      ].join('\n'),
      pending: { ...payment, acao: 'fatura_manual' },
    };
  }

  async function replyBill(session, pending, text) {
    const command = normalizedCommand(text);
    const tag = sessionTag(session);

    if (/^(?:1|sim|s)$/.test(command)) {
      await financeData.commit(tag, { ...paymentChanges(pending), [PREFERENCE]: false });

      return { clear: true, message: savedMessage(pending) };
    }

    if (/^(?:2|nao|n)$/.test(command)) {
      await financeData.commit(tag, { [PREFERENCE]: true });

      return {
        clear: true,
        message: `${await registerExpense(session, { data: pending.data, desc: pending.desc, valor: pending.valor })}\n\nVou contar as próximas faturas como gasto também. Para mudar: *não contar fatura como gasto*.`,
      };
    }

    return /^\d+$/.test(command) ? 'Responda *1* ou *2*.' : null;
  }

  async function process(session, text) {
    const command = parseBillPreference(text);

    if (!command) {
      return null;
    }

    const tag = sessionTag(session);
    const changes = { [PREFERENCE]: command.count };

    if (!command.count) {
      await financeData.commit(tag, changes);

      return 'Certo. Pagamento de fatura não soma mais nos gastos: só as compras contam.';
    }

    // Quem muda de ideia logo depois de anotar quer que aquele pagamento também conte.
    const recent = Object.entries((await financeData.read(tag, 'pagamentosFatura')) || {})
      .filter(([, payment]) => now().getTime() - Date.parse(payment?.criadoEm) <= REVERT_MS)
      .sort(([, a], [, b]) => b.criadoEm.localeCompare(a.criadoEm))[0];

    if (recent) {
      changes[`pagamentosFatura/${recent[0]}`] = null;
    }

    await financeData.commit(tag, changes);

    return [
      ...(recent ? [await registerExpense(session, { data: recent[1].data, desc: recent[1].desc, valor: recent[1].valor }), ''] : []),
      'Certo. A fatura paga passa a contar como gasto. Para não contar duas vezes, não anote as compras desse cartão.',
    ].join('\n');
  }

  // Avisa na hora, em vez de esperar o fechamento da semana.
  async function duplicateWarning(session, expense) {
    const manual = {
      cat: expense.cat, createdAt: now().toISOString(), date: expense.data || dateUtils.todayIso(now()),
      desc: expense.desc || expense.descricao || '', origem: 'texto', value: expense.valor || expense.value,
    };
    const expenses = await financeData.listExpenses(sessionTag(session), {
      from: shiftDays(manual.date, -TWIN_DAYS), to: manual.date,
    });
    const twin = expenses.find((other) => ['banco', 'fatura_csv'].includes(other.origem) && !other.previsto &&
      toCents(other.value) === toCents(manual.value) && looksRepeated(manual, other));

    return twin
      ? `⚠️ Esse valor já ${twin.origem === 'banco' ? 'veio do banco' : 'veio da fatura'} em ${formatDateBr(twin.date).slice(0, 5)} como *${twin.desc}*. Se for a mesma compra, envie *revisar*.`
      : '';
  }

  return { beforeExpense, duplicateWarning, process, replyBill };
}

module.exports = { createExpenseGuard };
