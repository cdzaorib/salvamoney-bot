'use strict';

const { addMonthsIso } = require('./card-cycle');
const { fromCents } = require('./finance-utils');

// Como um gasto fica gravado. A conversa e o painel passam por aqui: o que se anota em um lado é igual ao que se anota no
// outro.
const PLAN_SUFFIX = /\s*\(\d+\/\d+x?\)$/i;
const withoutPlan = (desc) => String(desc || '').replace(PLAN_SUFFIX, '');
const planDesc = (desc, number, total) => `${withoutPlan(desc)} (${number}/${total}x)`;

function expenseRecord({ at, cardId = null, category, day, desc, isCard = false, method = null, source, user, value }) {
  return {
    desc,
    value,
    cat: category,
    date: day,
    user,
    viaBot: true,
    origem: source,
    createdAt: at,
    ...(isCard ? { conta: 'cartao' } : {}),
    ...(cardId ? { cartaoId: cardId } : {}),
    ...(method ? { meioPagamento: method } : {}),
  };
}

// As parcelas de uma compra, uma por mês. Os centavos que sobram entram nas primeiras, e o dia 31 vira o último dia dos
// meses mais curtos.
function installmentRecords({ count, day, desc, planId, totalCents, ...about }) {
  const base = Math.floor(totalCents / count);
  const extra = totalCents % count;

  return Array.from({ length: count }, (_, index) => ({
    ...expenseRecord({ ...about, day: addMonthsIso(day, index), desc: planDesc(desc, index + 1, count), value: fromCents(base + (index < extra ? 1 : 0)) }),
    parcelaId: planId,
    parcelaNum: index + 1,
    parcelaTotal: count,
  }));
}

module.exports = { expenseRecord, installmentRecords, planDesc, withoutPlan };
