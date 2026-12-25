'use strict';

const { isoFrom, monthsBetween, parseIso, validDay } = require('./card-cycle');
const { toCents } = require('./finance-utils');

// O próximo salário. No próprio dia do pagamento, já vale o do mês seguinte.
function nextPayday(today, day) {
  const { year, monthIndex } = parseIso(today);
  const currentPayday = isoFrom(year, monthIndex, day);

  return today < currentPayday ? currentPayday : isoFrom(year, monthIndex + 1, day);
}

function previousPayday(payday, day) {
  const { year, monthIndex } = parseIso(payday);

  return isoFrom(year, monthIndex - 1, day);
}

// Vencimentos dos gastos fixos no período, incluindo o primeiro dia e excluindo o último.
function fixedOccurrences(fixed, from, to) {
  const { year, monthIndex } = parseIso(from);
  const months = Array.from({ length: Math.max(monthsBetween(from, to) + 1, 0) }, (_, offset) => offset);

  return months.flatMap((offset) => Object.entries(fixed || {}).flatMap(([id, item]) => {
    const day = validDay(item?.dia);
    const cents = toCents(item?.value);

    if (!day || !(cents > 0) || !item.desc) {
      return [];
    }

    const date = isoFrom(year, monthIndex + offset, day);

    return date >= from && date < to ? [{ cat: item.cat || 'Outros', cents, date, desc: item.desc, id }] : [];
  }));
}

module.exports = { fixedOccurrences, nextPayday, previousPayday };
