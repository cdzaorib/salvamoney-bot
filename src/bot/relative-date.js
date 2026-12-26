'use strict';

const { foldText } = require('../ai/privacy');
const { daysBetween } = require('../bank/classify');
const { isoFrom, parseIso } = require('./card-cycle');
const { MONTH_NAMES, monthNumber } = require('./date-text');

const WEEKDAYS = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
const WORKDAY = WEEKDAYS.slice(1, 6).join('|');
const MONTH = `(${MONTH_NAMES.map(foldText).join('|')})`;
const HALF_YEAR_DAYS = 183;
const OVERDUE_DAYS = 60;
const EARLY_IN_MONTH = 5;
const MOMENT = '(?: (?:cedo|(?:de|pela) manha|a tarde|de tarde|a noite|de noite))?';
// "Na segunda" é um dia; "a segunda parcela" e "na quinta da boa vista" não são.
const NOT_A_DAY = '(?! (?:parcela|prestacao|via|vez|mao|compra|d[aeo]s?)\\b)';
// "Toda sexta", "até sábado" e "quinta e sexta" não dizem em que dia foi.
const SEVERAL_DAYS = '(?:tod[oa]s?|cada|ate|desde|entre|por|ou|e)(?: [oa]s?)?';
const ONE_DAY = `(?<!\\b${SEVERAL_DAYS} )`;
const ALONE = `(?! (?:e|ou|a|ate)(?: n?[oa])? (?:${WEEKDAYS.join('|')})\\b)`;
const YEAR = '(?: ?/ ?(\\d{4}|\\d{2}))?';
const NO_MORE_DIGITS = '(?![\\d/]|[.,]\\d)';
const DAY_OF_MONTH = `(\\d{1,2})(?: ?/ ?(\\d{1,2})${YEAR})?${NO_MORE_DIGITS}`;
const DAY_AND_MONTH = `(\\d{1,2}) ?/ ?(\\d{1,2})${YEAR}${NO_MORE_DIGITS}`;
// Sem "dia" nem "em", só "20/12", com os dois números inteiros: "1/2 kg" e "parcela 03/10" não são datas.
const SLASH_DATE = new RegExp(`(?:\\bem |(?<=^|\\s)(?<!\\b(?:parcelas?|parc|prestac(?:ao|oes)|cotas?)\\.? )(?=\\d{2}/\\d{2}))${DAY_AND_MONTH}(?=$|[\\s,.!])`);
const WEEKDAY = `(?:proxim[oa] )?(${WEEKDAYS.join('|')})(?:-feira| feira)?(?: que vem)?\\b${NOT_A_DAY}`;
const dueInMonth = ([, day, name, year], today) => dueOn({ day, month: monthNumber(name), year }, today);
const dueInDays = ([, day, month, year], today) => dueOn({ day, month, year }, today);
const DUE_WORD = '(?:\\b(?:que |e )?venc(?:e|em|er|endo|imento|iam?)(?: (?:n?[oa]|em))?)';
const DUE = `(?:${DUE_WORD}|\\b(?:para|pra|pro|ate)(?: o)?)`;
const PAST_DUE = '\\b(?:que |e )?(?:ja )?(?:venceu|venceram|vencid[oa]s?)(?: (?:n?[oa]|em|desde)(?: o)?)?';
// "Dia 28 vence o boleto de 300" e "quinta venceu o boleto de 300".
const THEN_DUE = '(?: ja)? (?:venc(?:e|em|era|erao)|(?:vai|vao) vencer)\\b';
const THEN_LATE = '(?: passad[oa])?(?: ja)? venc(?:eu|eram)\\b';
const overdue = (found) => found && { due: found.date, isDue: true };
// Quem fala do vencimento fala do próximo, mesmo que o dia 10 deste mês já tenha passado.
const DUE_DATES = [
  [new RegExp(`(?:${DUE} |\\b(?:no |o )?)dia (\\d{1,2}) d(?:o|este|esse) (mes passado|mes que vem|proximo mes|mes\\b(?! de\\b))`), dayInMonth],
  [new RegExp(`${DUE}(?: dia)? (\\d{1,2}) de ${MONTH}(?: de (\\d{4}))?\\b`), dueInMonth],
  [new RegExp(`${DUE} dia ${DAY_OF_MONTH}`), dueInDays],
  [new RegExp(`${DUE} ${DAY_AND_MONTH}`), dueInDays],
  [new RegExp(`${DUE_WORD} (\\d{1,2})(?=$|[.!])`), dueInDays],
  [new RegExp(`(?:${DUE_WORD}|\\b(?:para|pra|pro)(?: [oa])?) ${WEEKDAY}`), nextWeekday],
  [new RegExp(`${DUE_WORD} hoje\\b`), (_, today) => ({ due: today, isDue: true })],
  [new RegExp(`\\b(?:no |o )?dia ${DAY_OF_MONTH}${THEN_DUE}`), dueInDays],
  [new RegExp(`\\b(?:n?[oa] )?${WEEKDAY}${THEN_DUE}`), nextWeekday],
  [new RegExp(`\\bhoje${THEN_DUE}`), (_, today) => ({ due: today, isDue: true })],
  [new RegExp(`${PAST_DUE} (?:dia )?(\\d{1,2}) de ${MONTH}(?: de (\\d{4}))?\\b`), ([, day, name, year], today) => overdue(dayOf({ day, month: monthNumber(name), year }, today))],
  [new RegExp(`${PAST_DUE} dia ${DAY_OF_MONTH}`), ([, day, month, year], today) => overdue(dayOf({ day, month, year }, today))],
  [new RegExp(`${PAST_DUE} ${DAY_AND_MONTH}`), ([, day, month, year], today) => overdue(dayOf({ day, month, year }, today))],
  [new RegExp(`${PAST_DUE} ontem\\b`), (_, today) => ({ due: shiftIso(today, -1), isDue: true })],
  [new RegExp(`${PAST_DUE} ${WEEKDAY}`), (match, today) => overdue(weekdayOf(match, today))],
  [new RegExp(`\\b(?:no |o )?dia ${DAY_OF_MONTH}${THEN_LATE}`), ([, day, month, year], today) => overdue(dayOf({ day, month, year }, today))],
  [new RegExp(`\\b(?:n?[oa] )?${WEEKDAY}${THEN_LATE}`), (match, today) => overdue(weekdayOf(match, today))],
  [new RegExp(`\\bontem${THEN_LATE}`), (_, today) => ({ due: shiftIso(today, -1), isDue: true })],
];
// Vencida, sem dizer o dia: é para já.
const LATE_BILL = [/(?:^|[\s,]+)(?:que )?(?:(?:esta|estava|ta|tava|ja) )*(?:venceu|vencid[oa]s?|atrasad[oa]s?|em atraso)(?=$|[\s,.!])/, (_, today) => ({ due: today, isDue: true })];
// Uma conta que ainda vai ser paga: o dia 10 é o próximo, e sexta também.
const NEXT_WEEKDAY = [new RegExp(`\\b(?:(?:n?[oa]|(?:para|pra|ate)(?: [oa])?) )?${WEEKDAY}`), nextWeekday];
const NEXT_DATES = [
  [new RegExp(`\\b(?:(?:(?:no |o )?dia|em) )?(\\d{1,2}) de ${MONTH}(?: de (\\d{4}))?\\b`), dueInMonth],
  [new RegExp(`\\b(?:no |o )?dia ${DAY_OF_MONTH}`), dueInDays],
  [SLASH_DATE, dueInDays],
  NEXT_WEEKDAY,
  [/\bhoje\b/, (_, today) => ({ due: today, isDue: true })],
];
const DATES = [
  ...DUE_DATES,
  [new RegExp(`\\b(?:anteontem|antes de ontem)${MOMENT}\\b`), (_, today) => ({ date: shiftIso(today, -2) })],
  [new RegExp(`\\bontem${MOMENT}\\b`), (_, today) => ({ date: shiftIso(today, -1) })],
  [new RegExp(`\\bhoje${MOMENT}\\b`), (_, today) => ({ date: today })],
  [new RegExp(`\\b(?:(?:no |o )?dia|em) (\\d{1,2}) de ${MONTH}(?: de (\\d{4}))?\\b`), ([, day, name, year], today) => dayOf({ day, month: monthNumber(name), year }, today)],
  [new RegExp(`\\b(?:no |o )?dia ${DAY_OF_MONTH}`), ([, day, month, year], today) => dayOf({ day, month, year }, today)],
  [SLASH_DATE, ([, day, month, year], today) => dayOf({ day, month, year }, today)],
  [new RegExp(`\\b(?:n?ess|n?est)[ea] ${WEEKDAY}${MOMENT}\\b`), weekdayOf],
  [new RegExp(`${ONE_DAY}\\b(?:(?:n[oa]|d[eo]) )?(?:ultim[oa] )?(sabado|domingo)${ALONE}(?: passado)?${MOMENT}\\b${NOT_A_DAY}`), weekdayOf],
  [new RegExp(`\\bna (?:ultima )?(${WORKDAY})(?:-feira| feira)?(?: passada)?${MOMENT}\\b${NOT_A_DAY}`), weekdayOf],
  [new RegExp(`${ONE_DAY}\\b(${WORKDAY})(?:(?:-feira| feira)(?: passada)?| passada)${MOMENT}\\b`), weekdayOf],
  [new RegExp(`^(${WORKDAY})(?=,? (?:eu )?(?:gastei|paguei|comprei|foi|fui)\\b)`), weekdayOf],
  // Sem o "na", só junto do valor ou no fim: "mercado 50 sexta", "mercado sexta 50" e "gastei 50 no mercado sexta".
  [new RegExp(`(?<=\\d(?: reais)?,? )(${WORKDAY})${MOMENT}(?=$|[,.!]| n[oa] )`), weekdayOf],
  [new RegExp(`(?<=[a-z],? )(?<!\\b(?:[oa]|[dn][aeo]) )${ONE_DAY}(${WORKDAY})${MOMENT}(?=$|[,.!]|,? (?:r\\$ ?)?\\d)`), weekdayOf],
];
const NEXT_DAYS = [
  [new RegExp(`\\b(?:(?:n?[oa]|(?:para|pra|ate)(?: [oa])?) )?(?:proxim[oa] (${WEEKDAYS.join('|')})(?:-feira| feira)?|(${WEEKDAYS.join('|')})(?:-feira| feira)? que vem)\\b`),
    ([, next, coming], today) => nextWeekday([null, next || coming], today)],
  [/\b(?:(?:para|pra|ate) )?depois de amanha\b/, (_, today) => ({ due: shiftIso(today, 2) })],
  [/\b(?:(?:para|pra|ate) )?amanha\b/, (_, today) => ({ due: shiftIso(today, 1) })],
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
  [/\bno (?:comeco|inicio) d(?:o|este|esse) mes\b/, (_, today) => ({ date: `${today.slice(0, 8)}${String(Math.min(EARLY_IN_MONTH, Number(today.slice(8)))).padStart(2, '0')}` })],
  // "Em janeiro" ou, logo depois do valor, só "janeiro": "IPVA 1800 janeiro".
  [new RegExp(`(?:\\b(?:em|no mes de|durante) |(?<=\\d (?:reais )?))${MONTH}(?: (?:de |do ano de )?(\\d{4})| do ano (passado|que vem)| d?(?:este|esse) ano)?(?=$|[\\s,.!])`), monthOf],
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

// "Dia 5 do mês que vem", "dia 20 do mês passado" e "dia 28 deste mês".
function dayInMonth([, day, which], today) {
  const { monthIndex, year } = parseIso(today);
  const date = isoFrom(year, monthIndex + (which === 'mes passado' ? -1 : Number(which !== 'mes')), Number(day));

  return Number(day) >= 1 && Number(day) <= 31 && (date > today ? { due: date, isDue: true } : { date });
}

// Com o mês, uma data que acabou de passar já venceu: não é a do ano que vem.
function dueOn({ day, month, year }, today) {
  const found = dayOf({ day, month, year }, today);
  const { monthIndex, year: thisYear } = parseIso(today);

  if (!found || year) {
    return found && { due: found.date, isDue: true };
  }

  if (month) {
    return { due: daysBetween(found.date, today) <= OVERDUE_DAYS ? found.date : found.due, isDue: true };
  }

  return { due: found.date === today ? today : found.due || isoFrom(thisYear, monthIndex + 1, Number(day)), isDue: true };
}

function nextWeekday([, name], today) {
  const days = (WEEKDAYS.indexOf(name) - new Date(`${today}T12:00:00Z`).getUTCDay() + 7) % 7;

  return { due: shiftIso(today, days || 7), isDue: true };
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
      const { date = null, due = null, isDue = false } = when;
      const rest = [...chars.slice(0, match.index), ' ', ...chars.slice(match.index + match[0].length)].join('');
      const isNear = isDue || (due > today && (!date || date === due || due <= shiftIso(today, HALF_YEAR_DAYS)));
      const hasDay = !PERIODS.some(([period]) => period === pattern);

      return { ahead: isNear, date, due: isNear ? due : null, hasDay, isDue, rest: rest.replace(/\s+/g, ' ').trim() };
    }
  }

  return { ahead: false, date: null, due: null, hasDay: false, isDue: false, rest: String(text || '').trim() };
}

// Separa a data citada do resto da frase: "ontem gastei 50" vira a data de ontem e "gastei 50".
// `ahead` avisa que ela também pode ser `due`, um dia que ainda vai chegar: "luz 100 dia 28". Com `isDue`
// a frase diz que é um vencimento: "vence dia 28", "para dia 28". Um período, como "mês que vem", não tem `hasDay`.
function takeDate(text, today) {
  return takeFrom(DATES, text, today);
}

// O mesmo, aceitando períodos: "semana passada", "em agosto", "mês que vem". No nome de uma conta
// (`isBill`), sexta é a próxima, não a que passou.
function takeWhen(text, today, { isBill = false } = {}) {
  return takeFrom([...(isBill ? [...DUE_DATES, NEXT_WEEKDAY] : []), ...DATES, ...NEXT_DAYS, ...PERIODS, ...(isBill ? [LATE_BILL] : [])], text, today);
}

// O dia de algo que ainda vai ser pago: "tenho que pagar 200 dia 10" fala do próximo dia 10.
function takeNext(text, today) {
  return takeFrom([...DUE_DATES, ...NEXT_DATES, ...NEXT_DAYS, ...PERIODS, LATE_BILL], text, today);
}

module.exports = {
  shiftIso,
  takeDate,
  takeNext,
  takeWhen,
};
