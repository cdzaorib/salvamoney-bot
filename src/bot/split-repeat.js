'use strict';

const { foldText } = require('../ai/privacy');
const { MONTH_NAMES, monthNumber } = require('./date-text');
const { takeNext } = require('./relative-date');

// O pedaço da frase que diz que uma divisão se repete: "todo mês dia 10", "repete mensalmente", "sempre no dia 5".
// Sai do texto antes de o resto ser lido: "dia 10" é o dia de todo mês, e não o da compra.
const LINK = '(?:,|\\be\\b|\\bque\\b)?\\s*(?:(?:vai |pode |quero que |deve )?(?:se )?repet(?:e|ir|indo|a)(?: (?:isso|essa|ela|a divisao))?\\s+)?';
const MONTHLY = `${LINK}\\b(?:tod[oa]s? (?:os )?mes(?:es)?|cada mes|todo santo mes|mes a mes|mensalmente)\\b(?:,? (?:(?:no|o|todo|sempre no) )?dia (?<day>\\d{1,2})\\b)?`;
const PATTERNS = [
  new RegExp(`${LINK}\\b(?:(?:no |o |todo )?dia (?<of>\\d{1,2}) de (?:cada|todo) mes)\\b`),
  new RegExp(MONTHLY),
  new RegExp(`${LINK}\\b(?:todo|sempre(?: no)?) dia (?<every>\\d{1,2})\\b(?: (?:do|de cada|de todo) mes\\b)?`),
];
// O bot só repete por mês. As outras frequências saem da frase, e a prévia avisa que esta vai uma vez só.
const DAYS = '(?:segunda|terca|quarta|quinta|sexta)(?:-feira| feira)?|sabado|domingo';
const OTHER = new RegExp(`${LINK}\\b(?:tod[oa]s? (?:as )?semanas?|cada semana|semanalmente|(?:a )?cada (?:15|quinze) dias|quinzenalmente|de quinze em quinze dias|tod[oa]s? (?:os |as )?(?:${DAYS})s?|tod[oa]s? (?:os )?anos?|cada ano|anualmente)\\b`);
const MONTH = MONTH_NAMES.map(foldText).join('|');
const FROM = new RegExp(`(?:,|\\be\\b|\\bmas\\b)?\\s*(?:\\bso )?\\b(?:a partir|comecando|comecar|comeca|iniciando|(?:a )?primeira)(?: (?:de|do|da|em|no|na|so|para|pra|e|eh|vai|ser|fica))*(?: o)? (?<when>dia \\d{1,2}(?: de (?:${MONTH})| do (?:mes que vem|proximo mes))?|\\d{1,2}/\\d{1,2}|mes que vem|proximo mes|(?<month>${MONTH}))\\b`);

function cut(text, match) {
  const chars = Array.from(text);

  return [...chars.slice(0, match.index), ' ', ...chars.slice(match.index + match[0].length)].join('').replace(/\s+/g, ' ').replace(/\s+([,.!?])/g, '$1').trim();
}

// Devolve { rest, repeat }: `repeat` é null, { unsupported: true } ou { day, from }. `day` é null quando a pessoa não
// disse o dia. `from` ('2027-01') é o mês da primeira, quando ela pediu para começar mais para a frente.
function takeRepeat(value, today) {
  const text = String(value || '').normalize('NFC');
  const other = foldText(text).match(OTHER);

  if (other) {
    return { repeat: { unsupported: true }, rest: cut(text, other) };
  }

  const match = PATTERNS.map((pattern) => foldText(text).match(pattern)).find(Boolean);

  if (!match) {
    return { repeat: null, rest: text };
  }

  const { day, every, of } = match.groups;
  const said = Number(day || every || of) || null;

  if (said && (said < 1 || said > 31)) {
    return { repeat: null, rest: text };
  }

  const rest = cut(text, match);
  const start = readStart(rest, today);

  return { repeat: { day: said || start?.day || null, from: start?.month || null }, rest: start ? start.rest : rest };
}

// "A partir de janeiro", "começando no mês que vem", "a partir do dia 10". Um dia deste mês não muda nada: esta já é a primeira.
function readStart(value, today) {
  const text = String(value || '').normalize('NFC');
  const match = foldText(text).match(FROM);

  if (!match) {
    return null;
  }

  const { month: name, when } = match.groups;
  const now = today.slice(0, 7);
  // Um mês pelo nome é o próximo com esse nome.
  const named = name && [Number(now.slice(0, 4)), Number(now.slice(0, 4)) + 1].map((year) => `${year}-${String(monthNumber(name)).padStart(2, '0')}`).find((month) => month >= now);
  const due = named ? null : takeNext(when, today).due;
  const month = named || due?.slice(0, 7);

  return month ? { day: /\d/.test(when) ? Number(due.slice(8)) : null, month: month > now ? month : null, rest: cut(text, match) } : null;
}

module.exports = { readStart, takeRepeat };
