'use strict';

const { MESES } = require('./date-utils');
const { normalizeText } = require('./text-utils');

const PROJECTION_PATTERN = /^(?:(?:minhas|ver|listar)\s+parcelas|agenda de parcelas|parcelas(?: futuras)?)\s*[?!.]?$/;
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function isInstallmentProjectionCommand(text) {
  return PROJECTION_PATTERN.test(normalizeText(text).trim().replace(/\s+/g, ' '));
}

function createInstallmentProjection({ dateUtils, listExpenses, now }) {
  return async function projectInstallments(session) {
    const { year, month } = dateUtils.dateParts(now());
    const months = Array.from({ length: 6 }, (_, i) =>
      new Date(Date.UTC(Number(year), Number(month) - 1 + i, 15, 12))
    );
    // Consult the user's canonical monthly records only, not their mirrored
    // transactionsByUser copy. Equal amounts can belong to different purchases.
    let skipped = 0;
    const rows = await Promise.all(months.map(async (date) => {
      const items = await listExpenses({ date, group: session.group, user: session.user });
      let cents = 0;
      let count = 0;
      for (const item of items) {
        if (!item.parcelaId) continue;
        const value = Number(item.value);
        const rounded = Math.round(value * 100);
        if (!Number.isSafeInteger(rounded) || rounded <= 0 || !Number.isSafeInteger(cents + rounded)) {
          skipped++;
          continue;
        }
        cents += rounded;
        count++;
      }
      const { year: y, month: m } = dateUtils.dateParts(date);
      return { label: `${MESES[Number(m) - 1]}/${y}`, count, cents };
    }));

    if (!rows.some(({ count }) => count) && !skipped) {
      return 'Não encontrei parcelas cadastradas para este mês e os próximos 5.';
    }

    return [
      '*Agenda de parcelas (6 meses)*',
      ...rows.map(({ label, count, cents }) => {
        const formatted = money.format(cents / 100).replace(/\u00a0/g, ' ');
        return `${label}: ${formatted} (${count} ${count === 1 ? 'parcela' : 'parcelas'})`;
      }),
      ...(skipped ? ['Algumas parcelas tinham valores inválidos e não entraram no total.'] : []),
      'Considera só parcelas cadastradas, inclusive as já pagas no mês. Não é saldo em aberto nem previsão da fatura do banco.',
    ].join('\n');
  };
}

module.exports = { createInstallmentProjection, isInstallmentProjectionCommand };
