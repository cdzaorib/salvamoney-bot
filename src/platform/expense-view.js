'use strict';

const { isPendingChargeCommitment } = require('../services/transaction-store');

const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;

// Os gastos de um mês no formato que as APIs devolvem: centavos inteiros, do mais novo para o mais
// antigo. Sem mês pedido, vale o mês atual do servidor (no fuso do bot), e a resposta diz qual é.
// O id de cada um é o público: o do banco pode levar dentro dele o código interno da conta.
// `pending` é a parte de uma conta dividida que a pessoa aceitou e ainda não pagou: não é dinheiro gasto,
// e por isso fica fora do total, como no resumo do WhatsApp.
function expenseItem(ids, tag, expense) {
  const { cat, createdAt, date, desc, id, origem, value } = expense;

  return {
    category: cat || 'Outros', cents: Math.round(Number(value || 0) * 100), createdAt: createdAt || '', date: date || '', description: desc || 'Gasto', id: ids.expense(tag, id),
    pending: isPendingChargeCommitment(expense), source: origem || 'texto',
  };
}

function createExpenseReader({ currentMonth, listExpenses, now = () => new Date(), publicIds }) {
  // `itemOf` é para quem mostra mais do que o básico de cada gasto, como o painel.
  async function month({ session, tag }, wanted = '', itemOf = null) {
    // Meio-dia do dia 15: nenhum fuso horário empurra a data para o mês vizinho.
    const date = wanted ? new Date(`${wanted}-15T12:00:00.000Z`) : now();
    const ids = await publicIds.load();
    const items = (await listExpenses(session, date)).map(itemOf || ((expense) => expenseItem(ids, tag, expense))).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
    const totalOf = (isPending) => items.filter(({ pending }) => pending === isPending).reduce((total, { cents }) => total + cents, 0);

    return { items, month: wanted || currentMonth(), pendingCents: totalOf(true), totalCents: totalOf(false) };
  }

  return { month };
}

module.exports = { MONTH, createExpenseReader, expenseItem };
