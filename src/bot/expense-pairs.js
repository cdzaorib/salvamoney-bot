'use strict';

const { detectarCategoria } = require('./categories');
const { normalizeText } = require('./text-utils');

const MAX_LENGTH = 300;
const MAX_NAME_WORDS = 5;
const AMOUNT = '(?:\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,2})?|\\d+(?:[,.]\\d{1,2})?)';
// O aplicativo 99 é o único nome que começa com um número: "99 pop 25" são R$ 25.
const RIDE_99 = '99\\s?(?:app|comfort|entregas?|food|moto|plus|pop|t[aá]xi)';
const NAME = `(?:${RIDE_99}|\\p{L}[^\\d,;\\n]*?)`;
const LINK = '(?:(?:com|em|n[oa]s?|numa?|d[eoa]s?|pr[ao]|para)\\s+)?';
const NAME_FIRST = new RegExp(`(${NAME})\\s+(${AMOUNT})(\\s*reais)?(?=\\s+\\p{L}|$)`, 'giu');
const VALUE_FIRST = new RegExp(`(${AMOUNT})(\\s*reais)?\\s+(${LINK}${NAME})(?=\\s+\\d|$)`, 'giu');
// O número destes nomes é o modelo ou o endereço: "iPhone 15" e "apto 32".
const NUMBERED = /(?:^|\s)(?:aro|iphone|galaxy|redmi|moto g|ps|playstation|xbox|windows|office|formula|numero|tamanho|tam|ap|apto|apartamento|km|linha|canal|turma|volume)$/;
// "Tênis 42" pode ser o tamanho ou o preço.
const SIZED = /(?:^|\s)(?:tenis|sapat\w+|chinelos?|sandalias?|botas?|calcas?|bermudas?|shorts?|camis\w+|blusas?|vestidos?|saias?|jaquetas?|casacos?|ternos?|roupas?|jeans)$/;
const SIZE = /^(?:3[3-9]|4\d|5[0-8])$/;
// "Posto 7" é um endereço; "posto 200", um gasto.
const PLACE = /(?:^|\s)(?:posto|bar|mesa|bloco|quarto|sala|casa|loja|box|praia|kit|combo)$/;
// "Comida 30 dia 18", "sanduíche 2 por 30" e "60 no mercado com 10 de desconto" não são dois gastos.
const LINKS = '(?:com|em|n[oa]s?|numa?|d[eoa]s?|pr[ao]|para|por|e|ou|as?|os?|uma?)';
const NOT_A_NAME = new RegExp(`^(?:${LINKS} )*(?:(?:dias?|mes|meses|anos?|horas?|vezes|parcelas?|x|mais|menos|ate|total|cada(?: uma?)?|${LINKS})$|(?:desconto|troco|cashback|juros)\\b)`);

// "Carne 2 kg 80", "tv 50 polegadas 2500" e "cinema 2 ingressos 60": o primeiro número é a quantidade.
const UNIT = /^(?:kgs?|kilos?|quilos?|g|gramas?|l|litros?|ml|un|unidades?|pol|polegadas?|metros?|m2?|cm|gb|tb|watts?|w|pares?|duzias?|pessoas?|dias|noites|semanas|meses|anos)(?: |$)/;

const YEAR = /^20[2-4]\d$/;
const IN_YEAR = /(?:^|\s)(?:em|ate|ano(?: de)?)$/;
const isDigit = ({ amount }) => /^\d$/.test(amount);
const isName = ({ name }) => name.split(/\s+/).length <= MAX_NAME_WORDS && !NOT_A_NAME.test(normalizeText(name).trim());

// O número do modelo, do endereço, da quantidade ou do ano não é preço.
function isNotPrice(amount, before, after) {
  const name = normalizeText(before).trim();
  const next = normalizeText(after).trim();

  return NUMBERED.test(name) || UNIT.test(next) || (YEAR.test(amount) && IN_YEAR.test(name)) || (/^\d$/.test(amount) && (PLACE.test(name) || /^[a-z]{3,}s(?: |$)/.test(next)));
}

const isNumbered = ({ amount, name }, index, pairs) => isNotPrice(amount, name, pairs[index + 1]?.name || '');

// "Mercado 50 uber 20" são dois gastos. "Almoço 35 presente 12" e "tênis 42 nike 300", talvez.
function isExpense(pair) {
  return !isDigit(pair) && detectarCategoria(pair.name) !== 'Outros' && !(SIZE.test(pair.amount) && SIZED.test(normalizeText(pair.name).trim()));
}

function readAll(text, pattern, parts) {
  const found = [...text.matchAll(pattern)];
  const isWhole = found.map(([whole]) => whole).join(' ').replace(/\s+/g, ' ') === text;

  return isWhole && found.length > 1 ? found.map(parts) : [];
}

// "mercado 50 uber 20", sem vírgula, e "gasolina 200 posto 7". Devolve:
// - `one`, quando só um dos números pode ser o preço, com o texto que sobra para o nome;
// - `many`, quando cada nome tem o seu preço. `isSure` diz que não precisa perguntar.
function readPairs(value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  const pairs = text.length > MAX_LENGTH ? [] : [
    ...readAll(text, NAME_FIRST, ([whole, name, amount, coin]) => ({ amount, coin, name, whole })),
    ...readAll(text, VALUE_FIRST, ([whole, amount, coin, name]) => ({ amount, coin, name, whole })),
  ];

  if (!pairs.length || !pairs.every(isName)) {
    return null;
  }

  // Antes de um valor com "reais", o número é do nome: "loja 10 centro 50 reais".
  const lastMarked = pairs.findLastIndex(({ coin }) => coin);
  const prices = pairs.filter((pair, index) => pair.coin || (index > lastMarked && !isNumbered(pair, index, pairs)));

  if (prices.length === 1) {
    const [{ amount, coin = '' }] = prices;

    return { one: { amount, rest: text.replace(new RegExp(`(^|\\s)${amount.replace(/\./g, '\\.')}${coin}(?=\\s|$)`), ' ').replace(/\s+/g, ' ').trim() } };
  }

  return prices.length === pairs.length ? {
    isSure: pairs.every((pair) => pair.coin || isExpense(pair)),
    many: pairs.map(({ whole }) => whole.trim()),
  } : null;
}

module.exports = { RIDE_99, isNotPrice, readPairs };
