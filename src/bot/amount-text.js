'use strict';

const NUMBERS = {
  um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10,
  onze: 11, doze: 12, treze: 13, catorze: 14, quatorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19,
  vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90,
  cem: 100, cento: 100, duzentos: 200, trezentos: 300, quatrocentos: 400, quinhentos: 500,
  seiscentos: 600, setecentos: 700, oitocentos: 800, novecentos: 900,
};
const WORD = `(?:${Object.keys(NUMBERS).join('|').replace('tres', 'tr[eê]s')}|mil)`;
const WORDS = `${WORD}(?:\\s+(?:e\\s+)?${WORD})*`;
const COIN = '(?:reais|real|contos?|pilas?|mangos?|pratas?)';
const AFTER_THOUSAND = '(?=\\s*(?:$|[,.!?]|(?:reais|por|todo|ao|no|na|em|de|do|da|pra|para|com|limpo|dia|mensa(?:l|is))\\b))';
// Em "7 mil reais", o "mil" pertence ao 7: quem junta os dois é a conta de milhar.
const SAID_WITH_COIN = new RegExp(`(?<![\\p{L}\\d])(?!(?<=\\d\\s*)mil(?!\\p{L}))(${WORDS})(?=\\s+(?:${COIN}|centavos?)(?!\\p{L}))`, 'giu');
const SAID_THOUSANDS = new RegExp(`(?<![\\p{L}\\d]|\\d\\s)(${WORDS})${AFTER_THOUSAND}`, 'giu');
const REST_OF_THOUSANDS = new RegExp(`(\\d\\s*mil\\s+e\\s+)(${WORDS})(?!\\p{L})`, 'giu');

const HAS_AMOUNT = new RegExp(`\\d|(?<!\\p{L})(?:(?!uma?(?!\\p{L}))${WORD}|milh(?:ão|ões))(?!\\p{L})`, 'iu');

// "Dois mil" e "300" trazem um valor; "uma viagem", não.
function hasAmount(text) {
  return HAS_AMOUNT.test(String(text || ''));
}

function numberOf(words) {
  let total = 0;
  let current = 0;

  for (const word of words.toLowerCase().replace('ê', 'e').split(/\s+(?:e\s+)?/)) {
    if (word === 'mil') {
      total += (current || 1) * 1000;
      current = 0;
    } else {
      current += NUMBERS[word];
    }
  }

  return total + current;
}

// Deixa o valor em algarismos, como a pessoa digitaria no banco: "2 mil e 500" vira "2500",
// "cinquenta reais" vira "50 reais" e "40 conto" vira "40 reais". Fatura colada não muda.
function plainAmounts(text) {
  const typed = String(text || '');

  if (typed.includes('\n') && /[;\t]|\b\d{1,4}[/-]\d{1,2}\b/.test(typed)) {
    return typed;
  }

  return typed
    .replace(REST_OF_THOUSANDS, (_, start, words) => start + numberOf(words))
    .replace(SAID_WITH_COIN, (words) => String(numberOf(words)))
    .replace(SAID_THOUSANDS, (words) => (/\bmil\b/i.test(words) ? String(numberOf(words)) : words))
    .replace(
      /(?<![\d.,])(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:mil|k)\b(?:\s+e\s+(\d{1,3})(?![\d.,]|\s*(?:x|vezes|parcelas|%)))?/gi,
      (_, thousands, rest) => String(Math.round(Number(thousands.replace(',', '.')) * 1000) + Number(rest || 0))
    )
    .replace(new RegExp(`(\\d)\\s*(?:${COIN})(?!\\p{L})`, 'giu'), '$1 reais')
    .replace(/(\d+) reais e (\d{1,2}) centavos?/gi, (_, reais, cents) => `${reais},${cents.padStart(2, '0')}`);
}

module.exports = { hasAmount, plainAmounts };
