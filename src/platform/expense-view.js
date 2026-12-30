'use strict';

const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;

// Os gastos de um mês no formato que as APIs devolvem: centavos inteiros, do mais novo para o mais
// antigo. Sem mês pedido, vale o mês atual do servidor (no fuso do bot), e a resposta diz qual é.
// O id de cada um é o público: o do banco pode levar dentro dele o código interno da conta.
function createExpenseReader({ currentMonth, listExpenses, now = () => new Date(), publicIds }) {
  async function month({ session, tag }, wanted = '') {
    // Meio-dia do dia 15: nenhum fuso horário empurra a data para o mês vizinho.
    const date = wanted ? new Date(`${wanted}-15T12:00:00.000Z`) : now();
    const ids = await publicIds.load();
    const items = (await listExpenses(session, date)).map(({ cat, createdAt, date: day, desc, id, origem, value }) => ({
      category: cat || 'Outros', cents: Math.round(Number(value || 0) * 100), createdAt: createdAt || '', date: day || '', description: desc || 'Gasto', id: ids.expense(tag, id),
      source: origem || 'texto',
    })).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));

    return { items, month: wanted || currentMonth(), totalCents: items.reduce((total, { cents }) => total + cents, 0) };
  }

  return { month };
}

module.exports = { MONTH, createExpenseReader };
