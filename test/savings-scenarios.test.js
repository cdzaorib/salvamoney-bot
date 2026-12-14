'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { savingsScenarios } = require('../src/bot/savings-scenarios');

test('keeps aspirational targets distinct from what fits the budget', () => {
  const out = savingsScenarios({ netIncomeCents: 400000, committedCents: 350000 });
  assert.equal(out.availableCents, 50000);
  assert.deepEqual(out.scenarios, [
    { label: 'Boa', rate: 10, targetCents: 40000, gapCents: 0, fits: true },
    { label: 'Muito boa', rate: 15, targetCents: 60000, gapCents: 10000, fits: false },
    { label: 'Excelente', rate: 20, targetCents: 80000, gapCents: 30000, fits: false },
  ]);
});

test('reports a deficit and does not treat a zero target as feasible in deficit', () => {
  const out = savingsScenarios({ netIncomeCents: 1, committedCents: 101 });
  assert.equal(out.deficitCents, 100);
  assert.equal(out.availableCents, 0);
  assert.ok(out.scenarios.every((s) => !s.fits));
});

test('uses editable rates and rounds down reliably even for large integer inputs', () => {
  assert.deepEqual(savingsScenarios({ netIncomeCents: 999, committedCents: 0, rates: [5, 10, 25] })
    .scenarios.map((s) => s.targetCents), [49, 99, 249]);
  assert.equal(savingsScenarios({ netIncomeCents: Number.MAX_SAFE_INTEGER, committedCents: 0, rates: [1, 50, 100] })
    .scenarios.at(-1).targetCents, Number.MAX_SAFE_INTEGER);
});

test('does not assume missing expenses are zero or coerce malformed inputs', () => {
  assert.throws(() => savingsScenarios({ netIncomeCents: 10000 }), RangeError);
  assert.throws(() => savingsScenarios({ netIncomeCents: '10000', committedCents: 0 }), RangeError);
  assert.throws(() => savingsScenarios({ netIncomeCents: 10000, committedCents: -1 }), RangeError);
  assert.throws(() => savingsScenarios({ netIncomeCents: 10000, committedCents: 0, rates: [9, 9, 20] }), RangeError);
  assert.throws(() => savingsScenarios({ netIncomeCents: 10000, committedCents: 0, rates: [9, , 20] }), RangeError);
});
