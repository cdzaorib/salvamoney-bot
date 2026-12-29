'use strict';

const { isBankName, isIssuerName } = require('../bank/classify');
const { parsearGasto } = require('../expense-parser');
const { addDaysIso, parseIso, validDay } = require('./card-cycle');
const { MONTH_NAMES, monthNumber } = require('./date-text');
const { MONEY_TEXT, normalizedCommand, parseMoneyToken } = require('./finance-utils');
const { takeDate, takeWhen } = require('./relative-date');
const { normalizeText, titleCase } = require('./text-utils');

const MAX_NAME_WORDS = 3;
const MAX_INVOICE = 10000000;
const CLOSES = 'fecha|fechar|fechamento|fechando|vira|virada';
const DUE = 'vence|vencer|vencimento|vencendo';
// Já aconteceu, ou é uma conta fixa, que tem o próprio cadastro.
const OTHER_TALK = /\b(?:paguei|pagamos|pago|paga|pagou|quitei|quitamos|quitad[oa]|parcelei|parcelar|gastei|comprei|acab(?:ei|o) de|fix[oa]s?)\b/;
// O valor de uma fatura que ainda vai ser paga: "minha fatura veio 1200", "o cartão deu 1200".
const TELLS = /\b(?:veio|vem|vir|deu|chegou|fechou|virou|bateu|ficou|esta|ta|estava|tava|e|vai|foi|tenho|temos|devo|preciso|vence|atual|zerada|zerou)\b/;
// "Vou pagar a fatura 800" e "falta pagar 800 do cartão".
const TO_PAY = new RegExp('^(?:(?:e|eu|a gente|nos|hoje|amanha|ainda|so|agora|tambem) )*' +
  '(?:(?:tenho|temos|tem|vou|vamos|preciso|precisamos|devo|falta|quero|queria|pretendo|pretendemos)(?: (?:ter|que|de|para|pra))* )?(?:pagar|quitar)\\b');
// Sem dizer "fatura": "o nubank veio 1200" fala dela, e "foi 50 no nubank" é uma compra.
const BEFORE_NAME = /^(?:(?:e|o|a|meu|minha|ja|hoje|agora|esse|este|nesse|neste|mes) )+/;
const NAME_TELLS = /^ (?:ja )?(?:veio|vem|deu|chegou|fechou|virou|bateu|ficou|foi|esta|ta|estava|tava|vai (?:dar|vir|ficar|ser))\b/;
// "Tenho 500 no nubank" é saldo, e "tenho 500 no cartão" pode ser o limite.
const HAS_THERE = /\b(?:tenho|temos)\b(?!.*\b(?:fatura|pagar)\b).*\bn[oa]\b/;
const EMPTY = /\b(?:zerad[oa]|zerou|zer(?:ar?|e))\b/g;
const NOT_THE_TOTAL = /\d(?: reais)? a (?:mais|menos)\b/;
const PAST = /\b(?:passad[ao]|anterior|ultim[ao])\b/;
const MONTHS = MONTH_NAMES.map(normalizeText);
const ASKS = /^(?:em )?(?:que|qual|quais|quando)\b/;
const DAY_WORDS = new RegExp(`\\b(?:${CLOSES}|${DUE}|fechou|virou)\\b`);
const BEST_DAY = /\b(?:melhor dia|melhor data|que dia (?:e melhor|compensa))\b.{0,20}\bcompra/;
const HAS_CARD = /\b(?:cartao|fatura)\b/;
const ABOUT_CARD = new RegExp(`${HAS_CARD.source}|${[TELLS, DAY_WORDS, BEST_DAY].map(({ source }) => source).join('|')}`);
// O que sobra depois destas palavras é o nome do cartão.
const LINKS = new Set([
  'a', 'o', 'as', 'os', 'um', 'uma', 'e', 'eu', 'ja', 'la', 'que', 'se', 'so', 'ate', 'meu', 'minha', 'meus', 'minhas', 'nosso', 'nossa',
  'de', 'do', 'da', 'dos', 'das', 'no', 'na', 'em', 'por', 'para', 'pra', 'pro', 'com', 'cartao', 'credito', 'fatura', 'faturas', 'conta',
  'dia', 'dias', 'data', 'mes', 'todo', 'sempre', 'hoje', 'ontem', 'amanha', 'agora', 'desse', 'deste', 'dessa', 'desta', 'esse', 'este', 'essa', 'esta',
  'nesse', 'neste', 'atual', 'aberta', 'fechada', 'passado', 'passada', 'proximo', 'proxima', 'novo', 'nova', 'valor', 'total', 'reais', 'uns', 'umas',
  'quase', 'cerca', 'mais', 'menos', 'ou', 'torno', 'volta', 'qual', 'quais', 'quando', 'ele', 'ela', 'costuma', 'normalmente', 'geralmente',
  'mudei', 'mudou', 'mudar', 'muda', 'mude', 'trocar', 'troquei', 'corrigir', 'corrija', 'alterar', 'altera', 'altere', 'definir', 'passou', 'passa',
  'veio', 'vem', 'vir', 'deu', 'dar', 'chegou', 'fechou', 'virou', 'bateu', 'ficou', 'ficar', 'fica', 'ta', 'estava', 'tava', 'vai', 'ser', 'foi',
  'tenho', 'temos', 'tem', 'ter', 'devo', 'preciso', 'precisamos', 'pagar', 'quitar', 'vou', 'vamos', 'quero', 'queria', 'pretendo', 'pretendemos', 'posso', 'consigo',
  'falta', 'pague', 'nos', 'ainda', 'tambem', 'gente', 'anterior', 'ultimo', 'ultima', 'alto', 'alta', 'caro', 'cara', 'baixo', 'baixa', 'pesada', 'salgada',
  ...MONTHS, ...`${CLOSES}|${DUE}`.split('|'),
]);
const DAY = '(\\d{1,2})(?:/\\d{1,2})?(?![\\d.,/]| ?(?:reais|x|vezes|dias|mil|%))';
const BETWEEN = `((?: (?!(?:${CLOSES}|${DUE})\\b)[^\\s\\d]\\S*){0,7})`;

// "Fecha dia 10 e vence dia 17" e "todo dia 10 vence": cada palavra fica com o dia que está ao lado dela.
function takeDays(command) {
  const changed = command.replace(/\b(?:do|de)(?: dia)? \d{1,2} (?=(?:para|pra)\b)/g, '');
  const isBefore = new RegExp(`^[^\\d]*\\bdia ${DAY}(?: \\S+){0,2}? (?:${CLOSES}|${DUE})\\b`).test(changed) &&
    !new RegExp(`^[^\\d]*\\b(?:${CLOSES}|${DUE})\\b`).test(changed);

  return [['closingDay', CLOSES], ['dueDay', DUE]].reduce((found, [field, words]) => {
    const match = found.rest.match(new RegExp(isBefore ? `\\bdia ${DAY}((?: [^\\s\\d]\\S*){0,2}?) (?:${words})\\b` : `\\b(?:${words})\\b${BETWEEN} ${DAY}`));
    const [day, between] = match && (isBefore ? [match[1], match[2]] : [match[2], match[1]]) || [];

    return match ? { ...found, [field]: Number(day), rest: found.rest.replace(match[0], `${between} `) } : found;
  }, { closingDay: null, dueDay: null, rest: changed });
}

// "Fatura 800 dia 28", dito antes do dia 28, e "vou pagar a fatura sexta": o dia em que o dinheiro sai, que
// pode não ser o do vencimento. "Cartão nubank dia 28", sem o valor, conta o dia do cartão.
function takePayDate(text, command, today) {
  if (!HAS_CARD.test(command) || DAY_WORDS.test(command)) {
    return null;
  }

  const { ahead, date, due, hasDay, isDue, rest } = takeWhen(text, today, { isBill: true });
  const said = normalizedCommand(rest);
  const isPlan = TO_PAY.test(said);
  const day = ahead ? due : isPlan && date === today && date;

  // No dia 2, "fatura 800 dia 30" é um pagamento de dias atrás.
  return day && hasDay && (isPlan || (takeAmount(said).value !== null && (isDue || !parsearGasto(text, today)))) ? { date: day, rest: said } : null;
}

// "Cartão dia 10": sem dizer "vence", é o dia do vencimento.
function takeLooseDay(rest) {
  const match = rest.match(new RegExp(`\\bdia ${DAY}`));

  return match ? { day: Number(match[1]), rest: rest.replace(match[0], ' ') } : { day: null, rest };
}

function takeAmount(rest) {
  const numbers = rest.match(new RegExp(`(?<![\\w.,/])${MONEY_TEXT}(?![\\w/%]| (?:dias|x|vezes)\\b)`, 'g')) || [];
  const value = numbers.length === 1 ? parseMoneyToken(numbers[0]) : null;

  return value !== null && value <= MAX_INVOICE ? { rest: rest.replace(numbers[0], ' '), value } : { rest, value: null };
}

// O nome com os acentos e as maiúsculas de quem escreveu: "itaú" e não "itau".
function writtenName(text, words) {
  const written = String(text).normalize('NFC').split(/[\s,.;:!?]+/);

  return titleCase(words.map((word) => written.find((item) => normalizeText(item) === word) || word).join(' '));
}

// "A fatura passada foi 1200" e, em setembro, "a de agosto foi 1200" não falam da que está para vencer.
function isPastInvoice(command, today) {
  const month = MONTHS.find((name) => command.includes(` ${name}`));
  const behind = month ? (parseIso(today).monthIndex + 13 - monthNumber(month)) % 12 : 0;

  return PAST.test(command) || (behind > 0 && behind <= 6);
}

// Lê o que a pessoa conta ou pergunta sobre o cartão: dias, fechamento e o valor da fatura.
// Volta null quando sobra algo que não parece o nome de um cartão.
function readCardTalk(text, today) {
  const typed = normalizedCommand(text).replace(EMPTY, '0');
  const [, soon] = typed.match(/\bvence (hoje|amanha)\b/) || [];

  if (OTHER_TALK.test(typed) || NOT_THE_TOTAL.test(typed) || !ABOUT_CARD.test(typed)) {
    return null;
  }

  const toPay = takePayDate(text, typed, today);
  const command = toPay ? toPay.rest : typed;
  const isQuestion = /\?\s*$/.test(text) || ASKS.test(command);
  const best = BEST_DAY.test(command);
  const hasWord = HAS_CARD.test(command);
  const days = takeDays(command.replace(/\be o\b/g, 'o').replace(best ? /\b(?:melhor|comprar?|compras|compensa)\b/g : /$^/, ' '));
  const closed = /\b(?:fechou|virou)\b/.test(command) && takeDate(days.rest, today);
  const loose = days.dueDay || closed || !hasWord ? { day: null, rest: closed ? normalizedCommand(closed.rest) : days.rest } : takeLooseDay(days.rest);
  const { rest, value } = takeAmount(loose.rest);
  const words = rest.split(/[\s,.;:]+/).filter((word) => word && !LINKS.has(word));
  const name = words.join(' ');
  // Uma loja também "fecha" e uma conta também "vence": sem a palavra cartão, só vale o nome de um banco.
  const saysCard = hasWord || best || isIssuerName(name);
  const opening = command.replace(BEFORE_NAME, '');
  const nameTells = Boolean(name) && opening.startsWith(name) && NAME_TELLS.test(opening.slice(name.length));

  if (words.length > MAX_NAME_WORDS || words.some((word) => /^\d+$/.test(word)) || !(saysCard || nameTells || DAY_WORDS.test(command))) {
    return null;
  }

  // Só conta como valor da fatura o que a frase diz que é: "fatura 1200" sozinho é o pagamento. Ninguém paga zero.
  const tells = hasWord
    ? Boolean(toPay) || value === 0 || [TELLS, TO_PAY, /^(?:a )?minha fatura\b/].some((pattern) => pattern.test(command))
    : nameTells || Boolean(days.dueDay);

  // "Fatura 800 dia 18", dito no dia 20, é um pagamento, e não o dia em que o cartão vence.
  if (value !== null && !tells && !closed && !days.closingDay && !days.dueDay) {
    return null;
  }

  return {
    amount: value !== null && tells && !HAS_THERE.test(command) ? value : null,
    asksDays: best || (isQuestion && DAY_WORDS.test(command)),
    closed: closed ? { date: closed.date } : null,
    closingDay: days.closingDay,
    // "Veio 1200" é a conta pronta. "Está em 1200" ainda pode crescer.
    hasClosed: Boolean(closed) || /\b(?:veio|fechada)\b/.test(command),
    dueDay: days.dueDay || loose.day,
    // "Vence amanhã" pode ser só o fim de semana empurrando a data: não muda o dia já cadastrado.
    dueSoon: soon ? Number(addDaysIso(today, Number(soon === 'amanha')).slice(8)) : null,
    isPast: isPastInvoice(command, today),
    isQuestion,
    isValid: [days.closingDay, days.dueDay, loose.day].every((day) => day === null || validDay(day)),
    label: writtenName(text, words),
    name,
    // "O roxinho veio 300" só é uma fatura para quem deu esse nome a um cartão.
    needsCard: !hasWord && !isBankName(name),
    payDate: toPay?.date || null,
    saysCard,
    wantsBestDay: best,
  };
}

module.exports = { readCardTalk, takeDays };
