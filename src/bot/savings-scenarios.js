'use strict';

const DEFAULT_RATES = Object.freeze([10, 15, 20]);
const LABELS = Object.freeze(['Boa', 'Muito boa', 'Excelente']);

function nonNegativeCents(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(name + ' deve ser informado em centavos inteiros não negativos');
  }
}

function validRates(rates) {
  return Array.isArray(rates) && rates.length === LABELS.length &&
    Array.from(rates).every((rate, index) => Number.isInteger(rate) && rate >= 1 && rate <= 100 &&
      (index === 0 || rate > rates[index - 1]));
}

function savingsScenarios({ netIncomeCents, committedCents, useSurplus = false, rates = useSurplus ? [30, 50, 100] : DEFAULT_RATES }) {
  nonNegativeCents(netIncomeCents, 'renda líquida');
  nonNegativeCents(committedCents, 'gastos comprometidos');
  if (!validRates(rates)) {
    throw new RangeError('informe três percentuais inteiros crescentes entre 1 e 100');
  }
  const remainingCents = netIncomeCents - committedCents;
  const availableCents = Math.max(remainingCents, 0);
  const deficitCents = Math.max(-remainingCents, 0);
  return {
    availableCents,
    deficitCents,
    scenarios: LABELS.map((label, i) => {
      const rate = rates[i];
      // Round down to cents so the target never exceeds the exact percentage.
      const baseCents = useSurplus ? availableCents : netIncomeCents;
      const targetCents = Number(BigInt(baseCents) * BigInt(rate) / 100n);
      const gapCents = Math.max(targetCents - availableCents, 0);
      return { label, rate, targetCents, gapCents, fits: deficitCents === 0 && gapCents === 0 };
    }),
  };
}

module.exports = { savingsScenarios, validRates };
