'use strict';

const { foldText } = require('../ai/privacy');
const { isoFrom, parseIso } = require('./card-cycle');
const { MONTH_NAMES, monthNumber } = require('./date-text');

const WEEKDAYS = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
const MONTH = `(${MONTH_NAMES.map(foldText).join('|')})`;
const HALF_YEAR_DAYS = 183;
const EARLY_IN_MONTH = 5;
const MOMENT = '(?: (?:cedo|(?:de|pela) manha|a tarde|de tarde|a noite|de noite))?';
// "Na segunda" é um dia; "a segunda parcela" e "na quinta da boa vista" não são.
const NOT_A_DAY = '(?! (?:parcela|prestacao|via|vez|mao|compra|d[aeo]s?)\\b)';
const DATES = [
  [new RegExp(`\\b(?:anteontem|antes de ontem)${MOMENT}\\b`), (_, today) => ({ date: shiftIso(today, -2) })],
  [new RegExp(`\\bontem${MOMENT}\\b`), (_, today) => ({ date: shiftIso(today, -1) })],
  [new RegExp(`\\bhoje${MOMENT}\\b`), (_, today) => ({ date: today })],
  [new RegExp(`\\b(?:(?:no |o )?dia|em) (\\d{1,2}) de ${MONTH}(?: de (\\d{4}))?\\b`), ([, day, name, year], today) => dayOf({ day, month: monthNumber(name), year }, today)],
  [/\b(?:no |o )?dia (\d{1,2})(?: ?\/ ?(\d{1,2})(?: ?\/ ?(\d{4}|\d{2}))?)?(?![\d/]|[.,]\d)/, ([, day, month, year], today) => dayOf({ day, month, year }, today)],
  [new RegExp(`\\b(?:n[oa] )?(?:ultim[oa] )?(sabado|domingo)(?: passado)?\\b${NOT_A_DAY}`), weekdayOf],
  [new RegExp(`\\bna (?:ultima )?(segunda|terca|quarta|quinta|sexta)(?:-feira| feira)?(?: passada)?\\b${NOT_A_DAY}`), weekdayOf],
  [/\b(segunda|terca|quarta|quinta|sexta)(?:(?:-feira| feira)(?: passada)?| passada)\b/, weekdayOf],
];
// Em "a luz do mês passado", o período é da conta, não do dia em que ela foi paga.
const NOT_OF = '(?<!\\bd[aeo] )';
// Períodos não dizem o dia. O que já passou fica no último dia dele; o que vai chegar só tem `due`.
const PERIODS = [
  [new RegExp(`${NOT_OF}\\b(?:n?a )?semana (passada|retrasada)\\b`), ([, which], today) => ({ date: shiftIso(today, which === 'passada' ? -7 : -14) })],
  [new RegExp(`${NOT_OF}\\b(?:n?o )?mes (passado|retrasado)\\b`), ([, which], today) => ({ date: monthEnd(today, which === 'passado' ? -1 : -2) })],
  [new RegExp(`${NOT_OF}\\b(?:n?o )?ano passado\\b`), (_, today) => ({ date: monthEnd(`${today.slice(0, 4)}-12-01`, -12) })],
  [new RegExp(`${NOT_OF}\\b(?:(?:n?o|para o|pro) )?(?:mes que vem|proximo mes)\\b`), (_, today) => ({ due: monthEnd(today, 1) })],
  [new RegExp(`${NOT_OF}\\b(?:(?:n?a|para a|pra) )?(?:semana que vem|proxima semana)\\b`), (_, today) => ({ due: shiftIso(today, 7) })],
  [new RegExp(`${NOT_OF}\\b(?:(?:n?o|para o|pro) )?(?:ano que vem|proximo ano)\\b`), (_, today) => ({ due: monthEnd(`${today.slice(0, 4)}-12-01`, 12) })],
  [/\b(?:n|pr)?o (?:fim|final) d(?:o|este|esse) (mes|ano)\b/, ([, unit], today) => ({ due: unit === 'mes' ? monthEnd(today, 0) : `${today.slice(0, 4)}-12-31` })],
  [/\b(?:(?:para|pra) )?amanha\b/, (_, today) => ({ due: shiftIso(today, 1) })],
  [/\bno (?:comeco|inicio) d(?:o|este|esse) mes\b/, (_, today) => ({ date: `${today.slice(0, 8)}${String(Math.min(EARLY_IN_MONTH, Number(today.slice(8)))).padStart(2, '0')}` })],
  // "Em janeiro" ou, logo depois do valor, só "janeiro": "IPVA 1800 janeiro".
  [new RegExp(`(?:\\b(?:em|no mes de|durante) |(?<=\\d ))${MONTH}(?: (?:de |do ano de )?(\\d{4})| do ano (passado|que vem)| d?(?:este|esse) ano)?(?=$|[\\s,.!])`), monthOf],
  [/\b(?:n?(?:este|esse)|no) mes\b(?! de\b)/, (_, today) => ({ date: today })],
];

function shiftIso(iso, days) {
  const date = new Date(`${iso}T12:00:00Z`);

  date.setUTCDate(date.getUTCDate() + days);

  return date.toISOString().slice(0, 10);
}

function monthEnd(iso, months) {
  const { monthIndex, year } = parseIso(iso);

  return isoFrom(year, monthIndex + months, 31);
}

// Sem o mês, vale a última vez que esse dia passou. `due` é quando ele chega, se está perto.
function dayOf({ day, month, year }, today) {
  const { monthIndex, year: thisYear } = parseIso(today);

  if (Number(day) < 1 || Number(day) > 31 || (month && (Number(month) < 1 || Number(month) > 12))) {
    return null;
  }

  if (year) {
    const date = isoFrom(2000 + Number(year) % 100, month - 1, Number(day));

    return { date, due: date };
  }

  const [last, next] = [thisYear, thisYear + 1].map((value) => isoFrom(value, month - 1, Number(day)));
  const date = month ? last : isoFrom(thisYear, monthIndex, Number(day));

  if (date > today) {
    return { date: month ? isoFrom(thisYear - 1, month - 1, Number(day)) : isoFrom(thisYear, monthIndex - 1, Number(day)), due: date };
  }

  return { date, due: month ? next : null };
}

function weekdayOf([, name], today) {
  const days = (new Date(`${today}T12:00:00Z`).getUTCDay() - WEEKDAYS.indexOf(name) + 7) % 7;

  return { date: shiftIso(today, -(days || 7)) };
}

function monthOf([text, name, year, relative], today) {
  const { monthIndex, year: thisYear } = parseIso(today);
  const month = monthNumber(name) - 1;
  const endIn = (value) => isoFrom(value, month, 31);
  const stated = year || (relative && thisYear + (relative === 'passado' ? -1 : 1)) || (/ano$/.test(text) && thisYear);

  if (month === monthIndex && Number(stated || thisYear) === thisYear) {
    return { date: today };
  }

  if (stated) {
    return endIn(Number(stated)) < today ? { date: endIn(Number(stated)) } : { due: endIn(Number(stated)) };
  }

  return { date: endIn(thisYear - Number(month > monthIndex)), due: endIn(thisYear + Number(month < monthIndex)) };
}

function takeFrom(rules, text, today) {
  const chars = Array.from(String(text || '').normalize('NFC'));
  const folded = foldText(chars.join(''));

  for (const [pattern, whenOf] of rules) {
    const match = folded.match(pattern);
    // "Maiô" sem acento vira o mês de maio.
    const when = match && !/maiô/i.test(chars.slice(match.index, match.index + match[0].length).join('')) && whenOf(match, today);

    if (when) {
      const { date = null, due = null } = when;
      const rest = [...chars.slice(0, match.index), ' ', ...chars.slice(match.index + match[0].length)].join('');
      const isNear = due > today && (!date || date === due || due <= shiftIso(today, HALF_YEAR_DAYS));

      return { ahead: isNear, date, due: isNear ? due : null, rest: rest.replace(/\s+/g, ' ').trim() };
    }
  }

  return { ahead: false, date: null, due: null, rest: String(text || '').trim() };
}

// Separa a data citada do resto da frase: "ontem gastei 50" vira a data de ontem e "gastei 50".
// `ahead` avisa que ela também pode ser `due`, um dia que ainda vai chegar: "luz 100 dia 28".
function takeDate(text, today) {
  return takeFrom(DATES, text, today);
}

// O mesmo, aceitando períodos: "semana passada", "em agosto", "mês que vem".
function takeWhen(text, today) {
  return takeFrom([...DATES, ...PERIODS], text, today);
}

module.exports = {
  shiftIso,
  takeDate,
  takeWhen,
};
