'use strict';

const { addMonthsIso, isoFrom, parseIso } = require('./card-cycle');
const { normalizeText } = require('./text-utils');

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const MONTH = '(jan(?:eiro)?|fev(?:ereiro)?|mar(?:[cç]o)?|abr(?:il)?|maio?|jun(?:ho)?|jul(?:ho)?|ago(?:sto)?|set(?:embro)?|out(?:ubro)?|nov(?:embro)?|dez(?:embro)?)';
const NUMBERS = { cinco: 5, dez: 10, dois: 2, doze: 12, duas: 2, oito: 8, quatro: 4, seis: 6, tres: 3, um: 1, uma: 1 };
const MAX_YEARS = 40;

function monthNumber(text) {
  return MONTHS.indexOf(normalizeText(text).slice(0, 3)) + 1;
}

function yearOf(text) {
  return Number(text) < 100 ? 2000 + Number(text) : Number(text);
}

// Cada regra devolve a data: sem dia, vale o último do mês; sem ano, a próxima vez que ela chega.
const RULES = [
  [/\bat[ée] (?:o )?(?:(?:fim|final) d[eo] )?ano que vem\b/i, (_, { year }) => isoFrom(year + 1, 11, 31)],
  [/\bat[ée] (?:o )?(?:fim|final) d[eo] ano\b/i, (_, { year }) => isoFrom(year, 11, 31)],
  [/\bat[ée] (?:(?:o )?(?:fim|final) de )?(\d{4})\b/i, ([, year]) => isoFrom(Number(year), 11, 31)],
  [/\bat[ée] (\d{1,2})[/-](\d{4})\b/i, ([, month, year]) => (Number(month) <= 12 ? isoFrom(Number(year), month - 1, 31) : null)],
  [/\bat[ée] (?:o )?(?:dia )?(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}|\d{2}))?\b/i, ([, day, month, year], now) => datedBy(day, month, year, now)],
  [new RegExp(`\\b(?:at[ée]|para|pra|em) (?:(?:o )?(?:fim|final|m[eê]s) de )?(?:(?:o )?(?:dia )?(\\d{1,2}) de )?${MONTH}(?:(?: de| do)? (\\d{4}|(?:ano )?que vem))?\\b`, 'i'),
    ([, day, month, year], now) => datedBy(day || 31, monthNumber(month), /vem/i.test(year || '') ? now.year + 1 : year, now)],
  [/\bem (\d{1,3}|cinco|dez|dois|doze|duas|oito|quatro|seis|tr[eê]s|uma?) (m[eê]s|meses|anos?)\b/i,
    ([, count, unit], { today }) => addMonthsIso(today, (NUMBERS[normalizeText(count)] || Number(count)) * (/^a/i.test(unit) ? 12 : 1))],
];

function datedBy(day, month, year, { today, year: thisYear }) {
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) {
    return null;
  }

  const date = isoFrom(year ? yearOf(year) : thisYear, month - 1, Number(day));

  return year || date >= today ? date : isoFrom(thisYear + 1, month - 1, Number(day));
}

// "até dezembro", "em julho", "até 15/03/2027", "em 10 meses", "até o fim do ano". `invalid` marca prazo no passado.
function parseDeadline(text, today) {
  const { year } = parseIso(today);

  for (const [pattern, dateOf] of RULES) {
    const match = String(text || '').match(pattern);
    const iso = match && dateOf(match, { today, year });

    if (match) {
      return iso && iso > today && parseIso(iso).year <= year + MAX_YEARS ? { iso, text: match[0] } : { invalid: true, text: match[0] };
    }
  }

  return null;
}

module.exports = { MONTH, monthNumber, parseDeadline };
