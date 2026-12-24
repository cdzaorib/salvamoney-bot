'use strict';

const LEVELS = ['bom', 'muito bom', 'excelente'];
// Quem ganha pouco gasta quase tudo com o básico; quem ganha mais consegue guardar uma fatia maior.
// Entre dois pontos a porcentagem sobe aos poucos, sem salto de um salário para o outro.
const RATE_POINTS = [
  { incomeCents: 150000, rates: [3, 5, 10] },
  { incomeCents: 300000, rates: [5, 10, 15] },
  { incomeCents: 600000, rates: [10, 15, 20] },
  { incomeCents: 1000000, rates: [10, 20, 30] },
  { incomeCents: 2000000, rates: [15, 25, 40] },
];
// Limite do valor e de quanto em quanto ele é arredondado.
const STEPS = [[10000, 500], [25000, 1000], [100000, 5000], [Infinity, 10000]];

function roundFriendly(cents, round = Math.round) {
  const [, step] = STEPS.find(([limit]) => cents < limit);

  return Math.max(round(cents / step) * step, step);
}

// As faixas que a própria pessoa definiu: três porcentagens da renda, em ordem crescente.
function validRates(rates) {
  return Array.isArray(rates) && rates.length === LEVELS.length &&
    Array.from(rates).every((rate, index) => Number.isInteger(rate) && rate >= 1 && rate <= 100 && (index === 0 || rate > rates[index - 1]));
}

function ratesFor(incomeCents) {
  const next = RATE_POINTS.findIndex((point) => incomeCents < point.incomeCents);

  if (next <= 0) {
    return RATE_POINTS[next === 0 ? 0 : RATE_POINTS.length - 1].rates;
  }

  const [low, high] = [RATE_POINTS[next - 1], RATE_POINTS[next]];
  const position = (incomeCents - low.incomeCents) / (high.incomeCents - low.incomeCents);

  return low.rates.map((rate, index) => rate + (high.rates[index] - rate) * position);
}

// Quanto é bom, muito bom e excelente guardar com esta renda.
function savingsLadder(incomeCents, customRates) {
  const custom = validRates(customRates);
  const rates = custom ? customRates : ratesFor(incomeCents);

  return LEVELS.map((nivel, index) => {
    const cents = incomeCents * rates[index] / 100;

    return { cents: custom ? Math.floor(cents) : roundFriendly(cents), nivel };
  });
}

module.exports = { roundFriendly, savingsLadder, validRates };
