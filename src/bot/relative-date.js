'use strict';

const { foldText } = require('../ai/privacy');
const { isoFrom, parseIso } = require('./card-cycle');

const WEEKDAYS = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
const MOMENT = '(?: (?:cedo|(?:de|pela) manha|a tarde|de tarde|a noite|de noite))?';
// "Na segunda" é um dia; "a segunda parcela" e "na quinta da boa vista" não são.
const NOT_A_DAY = '(?! (?:parcela|prestacao|via|vez|mao|compra|d[aeo]s?)\\b)';
const DATES = [
  [new RegExp(`\\b(?:anteontem|antes de ontem)${MOMENT}\\b`), (_, today) => shiftIso(today, -2)],
  [new RegExp(`\\bontem${MOMENT}\\b`), (_, today) => shiftIso(today, -1)],
  [new RegExp(`\\bhoje${MOMENT}\\b`), (_, today) => today],
  [/\b(?:no |o )?dia (\d{1,2})(?: ?\/ ?(\d{1,2})(?: ?\/ ?(\d{4}|\d{2}))?)?(?![\d/]|[.,]\d)/, dayOf],
  [new RegExp(`\\b(?:n[oa] )?(?:ultim[oa] )?(sabado|domingo)(?: passado)?\\b${NOT_A_DAY}`), weekdayOf],
  [new RegExp(`\\bna (?:ultima )?(segunda|terca|quarta|quinta|sexta)(?:-feira| feira)?(?: passada)?\\b${NOT_A_DAY}`), weekdayOf],
  [/\b(segunda|terca|quarta|quinta|sexta)(?:(?:-feira| feira)(?: passada)?| passada)\b/, weekdayOf],
];

function shiftIso(iso, days) {
  const date = new Date(`${iso}T12:00:00Z`);

  date.setUTCDate(date.getUTCDate() + days);

  return date.toISOString().slice(0, 10);
}

// Sem o mês, vale a última vez que esse dia passou.
function dayOf([, day, month, year], today) {
  const { monthIndex, year: thisYear } = parseIso(today);

  if (Number(day) < 1 || Number(day) > 31 || (month && (Number(month) < 1 || Number(month) > 12))) {
    return null;
  }

  const date = isoFrom(year ? 2000 + Number(year) % 100 : thisYear, month ? month - 1 : monthIndex, Number(day));

  if (date <= today || year) {
    return date;
  }

  return month ? isoFrom(thisYear - 1, month - 1, Number(day)) : isoFrom(thisYear, monthIndex - 1, Number(day));
}

function weekdayOf([, name], today) {
  const days = (new Date(`${today}T12:00:00Z`).getUTCDay() - WEEKDAYS.indexOf(name) + 7) % 7;

  return shiftIso(today, -(days || 7));
}

// Separa a data citada do resto da frase: "ontem gastei 50" vira a data de ontem e "gastei 50".
// `ahead` avisa que o dia, lido neste mês, ainda não chegou: pode ser um vencimento.
function takeDate(text, today) {
  const chars = Array.from(String(text || '').normalize('NFC'));
  const folded = foldText(chars.join(''));

  for (const [pattern, dateOf] of DATES) {
    const match = folded.match(pattern);
    const date = match && dateOf(match, today);

    if (date) {
      const rest = [...chars.slice(0, match.index), ' ', ...chars.slice(match.index + match[0].length)].join('');

      return { ahead: dateOf === dayOf && !match[2] && Number(match[1]) > Number(today.slice(8)), date, rest: rest.replace(/\s+/g, ' ').trim() };
    }
  }

  return { ahead: false, date: null, rest: String(text || '').trim() };
}

// Data citada na mensagem ("ontem", "anteontem", "dia 12/09"); padrão: hoje.
function relativeDateIso(text, todayIso) {
  const folded = foldText(text);

  if (/\banteontem\b/.test(folded)) {
    return shiftIso(todayIso, -2);
  }

  if (/\bontem\b/.test(folded)) {
    return shiftIso(todayIso, -1);
  }

  const match = folded.match(/\bdia\s+(\d{1,2})\/(\d{1,2})\b/);

  if (match) {
    const [year] = todayIso.split('-');
    const candidate = `${year}-${String(match[2]).padStart(2, '0')}-${String(match[1]).padStart(2, '0')}`;
    const parsed = new Date(`${candidate}T12:00:00Z`);

    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === candidate) {
      return candidate > todayIso ? `${Number(year) - 1}${candidate.slice(4)}` : candidate;
    }
  }

  return todayIso;
}

module.exports = {
  relativeDateIso,
  shiftIso,
  takeDate,
};
