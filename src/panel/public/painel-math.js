'use strict';
(function expose(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SalvaPainelMath = Object.freeze(api);
})(typeof globalThis === 'object' ? globalThis : this, function factory() {
  // Parse decimal currency without relying on floating point for cents.
  function parseCents(value) {
    const match = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(String(value ?? '').trim());
    if (!match) return null;
    const cents = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0') || 0);
    return cents > 0 && cents <= 10000000000 ? cents : null;
  }
  function simulatePurchase(price, installments, financedTotal = '') {
    const cash = parseCents(price);
    const n = Number(installments);
    const total = financedTotal === '' ? cash : parseCents(financedTotal);
    if (cash === null || total === null || !Number.isInteger(n) || n < 1 || n > 72 || total < n) return null;
    const base = Math.floor(total / n);
    const extra = total % n;
    return { cash, total, difference: total - cash, payments: Array.from({length: n}, (_, i) => base + (i < extra ? 1 : 0)) };
  }
  return { parseCents, simulatePurchase };
});
