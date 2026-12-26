'use strict';

const AMOUNT = '(?<![\\d.,])\\d(?:[\\d.,]*\\d)?(?:\\s*mil(?!\\p{L}))?';
// "US$ 50", "€ 20", "50 dólares" e "20 euros". "2 pesos" e "5 libras" podem ser da academia.
const FOREIGN = new RegExp([
  `(?<!\\p{L})(?:us?\\$|usd|eur|gbp|[€£])\\s*${AMOUNT}(?:\\s*(?:d[oó]lar(?:es)?|euros?|libras?)(?!\\p{L}))?`,
  `${AMOUNT}\\s*(?:(?:d[oó]lar(?:es)?|euros?|usd|eur|gbp)(?!\\p{L})|us\\$|[€£])`,
  '(?<![\\d.,])\\d{2,}(?:[.,]\\d{1,2})?\\s*(?:libras?|pesos?)(?!\\p{L})',
].join('|'), 'giu');
const NOT_MONEY = /\bdia \d+|\d+\/\d+(?:\/\d+)?|\d+\s*(?:x|h|horas?|vezes|parcelas?)\b/gi;

// O valor em outra moeda e o que sobra da frase. Null quando ela também traz um valor em reais.
function readForeign(value) {
  const text = String(value || '');
  const amounts = (text.match(FOREIGN) || []).map((amount) => amount.trim());
  const rest = text.replace(FOREIGN, ' ').replace(/\s+/g, ' ').trim();

  return amounts.length && !/\d/.test(rest.replace(NOT_MONEY, ' ')) ? { amounts, rest } : null;
}

module.exports = { readForeign };
