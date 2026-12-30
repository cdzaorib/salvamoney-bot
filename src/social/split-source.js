'use strict';

const { isImported, isCountableExpense, isShared } = require('../services/transaction-store');
const { toCents } = require('../bot/finance-utils');

// Dividir uma compra que já está anotada. O gasto continua sendo um só e passa a valer apenas a parte da pessoa: nada
// entra duas vezes. Uma compra parcelada volta inteira, com todas as parcelas.
const rowsOf = (monthKey, items) => Object.entries(items || {}).filter(([, item]) => item).map(([id, item]) => ({ ...item, id, monthKey }));
const canShare = (item) => isCountableExpense(item) && !isShared(item) && !item.divisaoId && Number(item.value) > 0;
const momentOf = (item) => String(isImported(item) ? `${item.date}T12:00:00.000Z` : item.createdAt || `${item.date}T00:00:00.000Z`);

function createSplitSource({ dateUtils, now = () => new Date(), todayIso, userData }) {
  const monthOf = async (tag, monthKey) => rowsOf(monthKey, await userData.readChild(tag, `gastos/${monthKey}`));

  // A compra inteira, a partir de uma linha dela.
  async function whole(tag, row) {
    const rows = row.parcelaId
      ? Object.entries((await userData.readChild(tag, 'gastos')) || {}).flatMap(([monthKey, items]) => rowsOf(monthKey, items))
        .filter((item) => item.parcelaId === row.parcelaId).sort((a, b) => Number(a.parcelaNum) - Number(b.parcelaNum))
      : [row];

    return {
      cardId: row.cartaoId || null,
      cents: rows.reduce((total, { value }) => total + toCents(value), 0),
      date: rows[0].date,
      description: String(row.desc || '').replace(/\s*\(\d+\/\d+x?\)$/i, ''),
      installments: rows.length > 1 ? rows.length : null,
      paymentType: row.meioPagamento || null,
      ref: rows.map(({ id, monthKey }) => ({ id, monthKey })),
    };
  }

  // "Divide essa última compra": o gasto que a pessoa contou por último, ou o mais novo que o banco trouxe.
  async function last(tag) {
    const months = [dateUtils.monthKey(now()), dateUtils.monthKey(new Date(`${todayIso().slice(0, 8)}01T12:00:00.000Z`).getTime() - 86400000)];
    const recent = (await Promise.all([...new Set(months)].map((monthKey) => monthOf(tag, monthKey)))).flat();
    const [found] = recent.filter((item) => canShare(item) && String(item.date || '') <= todayIso()).sort((a, b) => momentOf(b).localeCompare(momentOf(a)));

    return found ? await whole(tag, found) : null;
  }

  // Um gasto escolhido na tela, com o mês dele ('2026-09'). `isIt` reconhece qual é pelo id. Null quando ele não existe, foi
  // apagado ou já é de uma divisão.
  async function fromExpense(tag, { isIt, month }) {
    const found = (await monthOf(tag, dateUtils.monthKey(new Date(`${month}-15T12:00:00.000Z`)))).find(({ id }) => isIt(id));

    return found && canShare(found) ? await whole(tag, found) : null;
  }

  return { fromExpense, last };
}

module.exports = { createSplitSource };
