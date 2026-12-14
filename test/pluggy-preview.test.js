'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { previewPluggy } = require('../scripts/pluggy-preview');

const env = { PLUGGY_CLIENT_ID: 'id-fiction', PLUGGY_CLIENT_SECRET: 'secret-fiction',
  PLUGGY_ITEM_ID: 'item-fiction', PLUGGY_ACCOUNT_ID: 'card-fiction' };

function fixture({ alteredItem, failStage } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const parsed = new URL(url);
    calls.push({ parsed, options });
    assert.equal(parsed.origin, 'https://api.pluggy.ai');
    const path = parsed.pathname;
    if (path === failStage) return { ok: false, status: 403 };
    const responses = {
      '/auth': { apiKey: 'key-fiction' },
      '/items/item-fiction': { status: 'UPDATED', consentExpiresAt: '2030-01-01', ...alteredItem },
      '/accounts': { results: [{ id: 'card-fiction', type: 'CREDIT', number: 'sensitive' }] },
      '/transactions': { results: Array.from({ length: 12 }, () =>
        ({ date: '2026-12-01', amount: 42.5, status: 'PENDING', currencyCode: 'BRL', description: 'sensitive' })) },
    };
    assert.ok(responses[path]);
    return { ok: true, json: async () => responses[path] };
  };
  return { calls, fetchImpl, now: () => Date.parse('2026-12-14') };
}

test('returns at most ten rows without descriptions and does not write anything', async () => {
  const f = fixture();
  const result = await previewPluggy({ env, ...f });
  assert.equal(result.rows.length, 10);
  assert.deepEqual(result.rows[0], { date: '2026-12-01', amount: 42.5, currency: 'BRL', status: 'PENDING' });
  assert.deepEqual(f.calls.map((x) => x.options.method || 'GET'), ['POST', 'GET', 'GET', 'GET']);
  assert.equal(f.calls.at(-1).parsed.searchParams.get('accountId'), 'card-fiction');
});

test('without account selection lists only connection account IDs/types', async () => {
  const f = fixture();
  assert.deepEqual(await previewPluggy({ env: { ...env, PLUGGY_ACCOUNT_ID: '' }, ...f }),
    { mode: 'accounts', accounts: [{ id: 'card-fiction', type: 'CREDIT' }] });
  assert.equal(f.calls.length, 3);
});

test('does not read an account from another connection', async () => {
  const f = fixture();
  await assert.rejects(previewPluggy({ env: { ...env, PLUGGY_ACCOUNT_ID: 'another' }, ...f }), /não pertence/);
  assert.equal(f.calls.length, 3);
});

test('does not list accounts after expiry or a failed connection', async () => {
  for (const alteredItem of [{ consentExpiresAt: '2026-12-14' }, { status: 'LOGIN_ERROR' }]) {
    const f = fixture({ alteredItem });
    await assert.rejects(previewPluggy({ env, ...f }), /Consentimento|não está pronta/);
    assert.equal(f.calls.length, 2);
  }
});

test('does not leak provider responses in an API error', async () => {
  const f = fixture({ failStage: '/transactions' });
  await assert.rejects(previewPluggy({ env, ...f }), { message: 'Movimentações: HTTP 403' });
});
