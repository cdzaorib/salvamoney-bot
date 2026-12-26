'use strict';

const BRL_AMOUNT = /(?:R\$\s*)?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?/i;

function parseBrlCents(value) {
  const input = String(value ?? '').trim();
  if (input.length > 32 || !new RegExp(`^${BRL_AMOUNT.source}$`, 'i').test(input)) return null;

  const [reais, cents = ''] = input.replace(/^R\$\s*/i, '').replace(/\./g, '').split(',');
  const result = BigInt(reais) * 100n + BigInt(cents.padEnd(2, '0'));
  return result <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(result) : null;
}

function formatBrlCents(value) {
  const amount = BigInt(value);
  return `R$ ${(amount / 100n).toLocaleString('pt-BR')},${String(amount % 100n).padStart(2, '0')}`;
}

module.exports = { BRL_AMOUNT, formatBrlCents, parseBrlCents };
