'use strict';

const { foldText } = require('../ai/privacy');
const { isoFrom, parseIso } = require('./card-cycle');
const { MONTH_NAMES, monthNumber } = require('./date-text');
const { shiftIso } = require('./relative-date');

// O período de que a pessoa fala: "de outubro", "desta semana", "dos próximos 7 dias", "até sexta". Devolve o primeiro
// e o último dia, sem supor que o assunto é passado ou futuro: "outubro" é o mais perto de hoje, para trás ou para a
// frente. `name` serve de título ("outubro") e `when` completa uma frase ("em outubro").
const WEEKDAYS = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
const WEEKDAY_NAMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const MAX_DAYS = 366;
const OF = '(?:n?(?:[oa]s?|est[ae]s?|ess[ae]s?)|d(?:[aeo]s?|est[ae]s?|ess[ae]s?)|em|para|pra|pro|com)';
const MONTH = `(${MONTH_NAMES.map(foldText).join('|')})`;
const COUNTS = { cinco: 5, dez: 10, dois: 2, duas: 2, quatro: 4, quinze: 15, seis: 6, sete: 7, tres: 3, trinta: 30, um: 1, uma: 1 };

const monthRange = (year, monthIndex) => ({ from: isoFrom(year, monthIndex, 1), to: isoFrom(year, monthIndex, 31) });

// A semana vai de segunda a domingo.
function weekRange(today, weeks) {
  const weekday = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;

  return { from: shiftIso(today, weeks * 7 - weekday), to: shiftIso(today, weeks * 7 - weekday + 6) };
}

// Dezembro, dito em janeiro, é o que acabou de passar. Março, dito em dezembro, é o próximo.
function nearestYear(monthIndex, today) {
  const { monthIndex: now, year } = parseIso(today);
  const ahead = monthIndex - now;

  return year + (ahead > 6 ? -1 : ahead < -5 ? 1 : 0);
}

function namedMonth([, name, year, relative], today) {
  const monthIndex = monthNumber(name) - 1;
  const { year: thisYear } = parseIso(today);
  const chosen = year ? Number(year) : relative === 'passado' ? thisYear - 1 : relative === 'que vem' ? thisYear + 1 : nearestYear(monthIndex, today);

  const title = `${MONTH_NAMES[monthIndex]}${chosen === thisYear ? '' : ` de ${chosen}`}`;

  return { ...monthRange(chosen, monthIndex), name: title, when: `em ${title}` };
}

function dayAhead([, day, month, year], today) {
  const { monthIndex, year: thisYear } = parseIso(today);

  if (Number(day) < 1 || Number(day) > 31 || (month && (Number(month) < 1 || Number(month) > 12))) {
    return null;
  }

  if (month) {
    const chosen = year ? 2000 + (Number(year) % 100) : isoFrom(thisYear, month - 1, Number(day)) < today ? thisYear + 1 : thisYear;

    return isoFrom(chosen, month - 1, Number(day));
  }

  const date = isoFrom(thisYear, monthIndex, Number(day));

  return date < today ? isoFrom(thisYear, monthIndex + 1, Number(day)) : date;
}

const countOf = (text) => Number(text) || COUNTS[text] || 0;
const until = (to, name) => (to ? { from: null, name, to, when: name } : null);
const shortDate = (iso) => `${iso.slice(8)}/${iso.slice(5, 7)}`;

const RULES = [
  [new RegExp(`(?:${OF} )?(?:proxim[oa]s) (\\d{1,3}|${Object.keys(COUNTS).join('|')}) (dias|semanas)`), ([, count, unit], today) => {
    const days = countOf(count) * (unit === 'semanas' ? 7 : 1);

    return days > 0 && days <= MAX_DAYS ? { from: today, name: `próximos ${days} dias`, to: shiftIso(today, days), when: `nos próximos ${days} dias` } : null;
  }],
  [new RegExp(`(?:${OF} )?(?:ultim[oa]s) (\\d{1,3}|${Object.keys(COUNTS).join('|')}) (dias|semanas)`), ([, count, unit], today) => {
    const days = countOf(count) * (unit === 'semanas' ? 7 : 1);

    return days > 0 && days <= MAX_DAYS ? { from: shiftIso(today, 1 - days), name: `últimos ${days} dias`, to: today, when: `nos últimos ${days} dias` } : null;
  }],
  [new RegExp(`(?:que venc\\w+ )?ate (?:o )?(?:fim|final) d(?:o|este|esse) mes`), (_, today) => until(monthRange(...yearMonth(today)).to, 'até o fim do mês')],
  [new RegExp(`ate (?:[oa] )?(${WEEKDAYS.join('|')})(?:-feira| feira)?`), ([, name], today) => {
    const days = (WEEKDAYS.indexOf(name) - new Date(`${today}T12:00:00Z`).getUTCDay() + 7) % 7;

    return until(shiftIso(today, days || 7), `até ${WEEKDAY_NAMES[WEEKDAYS.indexOf(name)]}`);
  }],
  [/ate (?:o )?(?:dia )?(\d{1,2})(?: ?\/ ?(\d{1,2})(?: ?\/ ?(\d{4}|\d{2}))?)?(?![\d/,.])/, (match, today) => {
    const to = dayAhead(match, today);

    return until(to, to && `até ${shortDate(to)}`);
  }],
  [new RegExp(`(?:${OF} )?(?:semana que vem|proxima semana)`), (_, today) => ({ ...weekRange(today, 1), name: 'semana que vem', when: 'na semana que vem' })],
  [new RegExp(`(?:${OF} )?semana passada`), (_, today) => ({ ...weekRange(today, -1), name: 'semana passada', when: 'na semana passada' })],
  [/(?:n?(?:a|est[ae]|ess[ae])|d(?:a|est[ae]|ess[ae])) semana/, (_, today) => ({ ...weekRange(today, 0), name: 'esta semana', when: 'nesta semana' })],
  [new RegExp(`(?:${OF} )?(?:mes que vem|proximo mes)`), (_, today) => ({ ...monthRange(...yearMonth(today, 1)), name: 'mês que vem', when: 'no mês que vem' })],
  [new RegExp(`(?:${OF} )?mes passado`), (_, today) => ({ ...monthRange(...yearMonth(today, -1)), name: 'mês passado', when: 'no mês passado' })],
  [new RegExp(`(?:${OF} )?(?:mes de )?${MONTH}(?: (?:de |do ano de )?(20\\d{2})| do ano (passado|que vem))?(?![a-z])`), namedMonth],
  [/(?:n?(?:o|est[ae]|ess[ae])|d(?:o|est[ae]|ess[ae])) mes(?! de)/, (_, today) => ({ ...monthRange(...yearMonth(today)), name: 'este mês', when: 'neste mês' })],
  [/(?:n?(?:o|est[ae]|ess[ae])|d(?:o|est[ae]|ess[ae])) ano(?! (?:passado|que vem|de))/, (_, today) => yearRange(today, 0, 'este ano', 'neste ano')],
  [new RegExp(`(?:${OF} )?ano passado`), (_, today) => yearRange(today, -1, 'ano passado', 'no ano passado')],
  [new RegExp(`(?:${OF} )?(?:de |para |pra )?amanha`), (_, today) => ({ from: shiftIso(today, 1), name: 'amanhã', to: shiftIso(today, 1), when: 'amanhã' })],
  [new RegExp(`(?:${OF} )?ontem`), (_, today) => ({ from: shiftIso(today, -1), name: 'ontem', to: shiftIso(today, -1), when: 'ontem' })],
  [new RegExp(`(?:${OF} )?hoje`), (_, today) => ({ from: today, name: 'hoje', to: today, when: 'hoje' })],
].map(([pattern, rangeOf]) => [new RegExp(`(?<![\\w/])(?:${pattern.source})(?![\\w/])`), rangeOf]);

function yearMonth(today, shift = 0) {
  const { monthIndex, year } = parseIso(today);

  return [year, monthIndex + shift];
}

function yearRange(today, shift, name, when) {
  const year = parseIso(today).year + shift;

  return { from: `${year}-01-01`, name, to: `${year}-12-31`, when };
}

// Separa o período do resto da frase: "contas com a Bia em outubro" vira { period, rest: 'contas com a Bia' }.
// Sem período, `period` é null e a frase volta como veio.
function takePeriod(text, today) {
  const chars = Array.from(String(text || '').normalize('NFC'));
  const folded = foldText(chars.join(''));

  for (const [pattern, rangeOf] of RULES) {
    const match = folded.match(pattern);
    const period = match && rangeOf(match, today);

    if (period) {
      const rest = [...chars.slice(0, match.index), ' ', ...chars.slice(match.index + match[0].length)].join('');

      return { period, rest: rest.replace(/\s+/g, ' ').replace(/\s+([?!.,])/g, '$1').trim() };
    }
  }

  return { period: null, rest: String(text || '') };
}

// Vale quando qualquer uma das datas cai no período: a conta de outubro é a que foi feita ou a que vence em outubro.
function inPeriod(dates, { from = null, to = null }) {
  return [].concat(dates).some((date) => Boolean(date) && (!from || date >= from) && (!to || date <= to));
}

module.exports = { inPeriod, takePeriod };
