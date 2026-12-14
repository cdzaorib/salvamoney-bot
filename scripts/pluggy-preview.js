'use strict';

// One-shot, read-only preview. No database, AI, webhook, payment or service routes.
const API = 'https://api.pluggy.ai';
const MAX_ROWS = 10;

function required(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Configure ' + field + ' localmente.');
  return value.trim();
}

async function previewPluggy({ env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  const clientId = required(env.PLUGGY_CLIENT_ID, 'PLUGGY_CLIENT_ID');
  const clientSecret = required(env.PLUGGY_CLIENT_SECRET, 'PLUGGY_CLIENT_SECRET');
  const itemId = required(env.PLUGGY_ITEM_ID, 'PLUGGY_ITEM_ID');
  const requestedAccount = env.PLUGGY_ACCOUNT_ID?.trim();
  const request = async (stage, endpoint, options) => {
    try {
      const response = await fetchImpl(API + endpoint, {
        ...options, redirect: 'error', signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) return { failure: stage + ': HTTP ' + response.status };
      return { data: await response.json() };
    } catch {
      // Never surface provider bodies, URLs, credentials, or descriptions in errors.
      return { failure: stage + ': resposta indisponível' };
    }
  };
  async function read(stage, path, options) {
    const { data, failure } = await request(stage, path, options);
    if (failure) throw new Error(failure);
    return data;
  }

  const auth = await read('Autenticação', '/auth', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId, clientSecret }),
  });
  const key = auth?.apiKey;
  if (typeof key !== 'string' || !key.trim()) throw new Error('Chave da API indisponível.');
  const options = { headers: { 'X-API-KEY': key } };
  const item = await read('Conexão', '/items/' + encodeURIComponent(itemId), options);
  const expiresAt = item?.consentExpiresAt;
  if (expiresAt && (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= now())) {
    throw new Error('Consentimento vencido ou inválido. Revise no Meu Pluggy.');
  }
  if (item?.status !== 'UPDATED') throw new Error('Conexão ainda não está pronta. Confira no Meu Pluggy.');
  const accounts = await read('Contas', '/accounts?' + new URLSearchParams({ itemId }), options);
  const results = accounts?.results;
  if (!Array.isArray(results)) throw new Error('Lista de contas indisponível.');
  if (!requestedAccount) {
    return {
      mode: 'accounts',
      accounts: results.filter((a) => a && typeof a.id === 'string').map((a) => ({ id: a.id, type: a.type })),
    };
  }
  if (!results.some((a) => a?.id === requestedAccount)) {
    throw new Error('A conta selecionada não pertence à conexão informada.');
  }
  const data = await read('Movimentações', '/transactions?' + new URLSearchParams({
    accountId: requestedAccount, page: '1', pageSize: String(MAX_ROWS),
  }), options);
  if (!Array.isArray(data?.results)) throw new Error('Lista de movimentações indisponível.');
  return {
    mode: 'preview',
    partialSync: item.executionStatus === 'PARTIAL_SUCCESS',
    rows: data.results.slice(0, MAX_ROWS).map((t) => ({
      date: t?.date ?? null,
      amount: Number.isFinite(t?.amount) ? t.amount : null,
      currency: t?.currencyCode ?? null,
      status: t?.status ?? null,
    })),
  };
}

if (require.main === module) {
  previewPluggy()
    .then((data) => process.stdout.write(JSON.stringify(data, null, 2) + '\n'))
    .catch((error) => {
      process.stderr.write(error.message + '\n');
      process.exitCode = 1;
    });
}

module.exports = { previewPluggy };
