'use strict';

const { madeUpLinks, namesIn } = require('../ai/link-guard');
const { getContext } = require('../ai/request-context');
const { plainAmounts } = require('./amount-text');
const { MONEY_TEXT, parsePositiveMoney } = require('./finance-utils');

const AMOUNT = `(?<![\\d.,/])(${MONEY_TEXT})`;
// "R$ 50", "50 reais" e "50 por dia" falam de dinheiro. "3 meses", "dia 5" e "2 por semana" não.
const WRITTEN = new RegExp([
  `R\\$\\s*(${MONEY_TEXT})`, `${AMOUNT}\\s*reais(?!\\p{L})`, `(?=[\\d.,]{2})${AMOUNT}\\s*(?:por|ao|a cada|/)\\s*(?:dia|semana|m[eê]s|ano)(?!\\p{L})`,
].join('|'), 'giu');
const ANY_NUMBER = new RegExp(AMOUNT, 'gi');
const MONTHS = /(\d{1,3})\s*(?:meses|m[eê]s|parcelas|vezes|x)(?!\p{L})/giu;
const YEARS = /(\d{1,2})\s*anos?(?!\p{L})/giu;
const PERCENT = /(\d+(?:[.,]\d+)?)\s?%/g;
const COUNT = /^(?:quant|dias|meses$|prazoMeses$|vencimento|paraRevisar$)/;
const RATE_TOPIC = /(?:ao (?:ano|m[eê]s|dia)|a\.\s?[amd]\b|cdi|selic|juros|rend(?!a)\p{L}+|retorno|poupan[cç]a|tesouro|cdb|lc[ia](?!\p{L})|infla[cç][aã]o|ipca)/iu;

// Contagem e dia não são dinheiro: "3 assinaturas" não pode confirmar "R$ 3".
function factsIn(value, key = '') {
  if (value && typeof value === 'object') {
    const parts = Object.entries(value).map(([name, item]) => factsIn(item, Array.isArray(value) ? key : name));

    return { money: parts.flatMap(({ money }) => money), percents: parts.flatMap(({ percents }) => percents) };
  }

  const isNumber = typeof value === 'number';
  const isPercent = isNumber && /percent/i.test(key);

  return { money: isNumber && value !== 0 && !isPercent && !COUNT.test(key) ? [Math.abs(value)] : [], percents: isPercent ? [Math.abs(value)] : [] };
}

function captured(text, pattern) {
  return [...text.matchAll(pattern)].map((match) => match.slice(1).find(Boolean));
}

function percentsIn(text) {
  return captured(text, PERCENT).map((percent) => Number(percent.replace(',', '.')));
}

function sameAmount(a, b) {
  return Math.abs(a - b) <= Math.max(0.5, b * 0.01);
}

// Confere a resposta escrita pela IA. Todo valor precisa existir nos dados da pessoa ou no que ela escreveu,
// sozinho ou multiplicado pelos meses citados. Porcentagem segue a mesma regra quando a resposta fala dos
// dados dela. Sem dados, só a taxa de rendimento é barrada: "guarde 10% da renda" é um conselho comum.
function hasMadeUpNumbers(reply, { data = null, said = '' } = {}) {
  const text = plainAmounts(reply);
  const asked = plainAmounts(said);
  const { money, percents } = factsIn(data);
  const known = [...money, ...captured(asked, ANY_NUMBER).map(parsePositiveMoney).filter(Boolean)];
  const months = [1, ...(/\ban(?:o|ual)(?!\p{L})/iu.test(text) ? [12] : []), ...captured(text, MONTHS).map(Number), ...captured(text, YEARS).map((years) => years * 12)].filter((count) => count > 0);
  const isKnown = (amount) => known.some((value) => months.some((count) => sameAmount(amount, value * count) || sameAmount(amount, value / count)));
  const knownPercents = [...percentsIn(asked), ...percents];
  const sentences = data ? [text] : text.split(/[!?\n]|\.(?!\d)/).filter((sentence) => RATE_TOPIC.test(sentence));

  return captured(text, WRITTEN).map(parsePositiveMoney).some((amount) => amount && !isKnown(amount)) ||
    sentences.flatMap(percentsIn).some((percent) => !knownPercents.includes(percent));
}

// Endereço de internet que não veio dos dados, do texto pronto nem da pessoa.
function hasMadeUpLinks(reply, { data = null, said = '' } = {}) {
  return madeUpLinks(reply, [...namesIn(JSON.stringify(data) || ''), ...namesIn(said)]).length > 0;
}

// A IA pode reescrever um texto pronto do bot. Se ela faltar, trocar um número ou inventar um site, vai o texto pronto.
async function rewriteWithAi(aiProviderRouter, { data, fallback, messages, said = '', task }) {
  if (!aiProviderRouter?.generateText) {
    return fallback;
  }

  const reply = await aiProviderRouter.generateText({ fallback, messages, task });

  if (!reply || reply === fallback || hasMadeUpNumbers(reply, { data, said }) || hasMadeUpLinks(reply, { data, said })) {
    return fallback;
  }

  // Este texto já foi escrito pela IA: ninguém precisa reescrevê-lo de novo nesta mensagem.
  const context = getContext();

  if (context) {
    context.reescrita = true;
  }

  return reply;
}

module.exports = { hasMadeUpLinks, hasMadeUpNumbers, rewriteWithAi };
