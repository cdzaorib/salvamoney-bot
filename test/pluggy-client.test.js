'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPluggyClient, jwtExpiresAt, safeId } = require('../src/pluggy/pluggy-client');
const { signPluggyPayload, verifyPluggySignature } = require('../src/pluggy/webhook-signature');

const CONFIG = { pluggy: { baseUrl: 'https://api.pluggy.test', clientId: 'id-do-cliente', clientSecret: 'segredo-do-cliente', timeoutMs: 1000 } };

function jwt(expSeconds) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

  return `${encode({ alg: 'HS256' })}.${encode({ exp: expSeconds })}.assinatura`;
}

function httpError(status, data = {}) {
  const error = new Error(`Request failed with status code ${status}`);

  error.response = { data, status };

  return error;
}

// Servidor HTTP simulado: cada rota devolve uma lista de respostas, na ordem.
function createHttp(routes) {
  const requests = [];

  return {
    requests,
    async request(options) {
      const path = options.url.replace('https://api.pluggy.test/', '');
      const key = `${options.method} ${path}`;
      const queue = routes[key];

      requests.push({ ...options, key });

      if (!queue || !queue.length) {
        throw httpError(404);
      }

      const next = queue.length > 1 ? queue.shift() : queue[0];
      const result = typeof next === 'function' ? next(options) : next;

      if (result instanceof Error) {
        throw result;
      }

      return { data: result };
    },
  };
}

function createClient(routes, { now = () => new Date('2026-09-25T15:00:00.000Z') } = {}) {
  const http = createHttp({ 'post auth': [{ apiKey: jwt(Math.floor(new Date('2026-09-25T17:00:00.000Z').getTime() / 1000)) }], ...routes });
  const sleeps = [];
  const client = createPluggyClient({ config: CONFIG, httpClient: http, now, sleep: async (ms) => sleeps.push(ms) });

  return { client, http, sleeps };
}

test('pluggy: autentica uma vez, reutiliza a chave e nunca segue redirecionamento', async () => {
  const { client, http } = createClient({
    'get items/item-0001': [{ id: 'item-0001', status: 'UPDATED' }],
  });

  await Promise.all([client.getItem('item-0001'), client.getItem('item-0001')]);
  await client.getItem('item-0001');

  const auth = http.requests.filter((request) => request.key === 'post auth');

  assert.equal(auth.length, 1, 'chamadas simultâneas e seguintes usam a mesma chave');
  assert.deepEqual(auth[0].data, { clientId: 'id-do-cliente', clientSecret: 'segredo-do-cliente', nonExpiring: false });
  assert.ok(http.requests.every((request) => request.maxRedirects === 0));
  assert.ok(http.requests.filter((request) => request.key !== 'post auth').every((request) => request.headers['X-API-KEY']));
});

test('pluggy: chave vencida é renovada antes da próxima chamada', async () => {
  let current = new Date('2026-09-25T15:00:00.000Z');
  const { client, http } = createClient({ 'get items/item-0001': [{ id: 'item-0001' }] }, { now: () => current });

  await client.getItem('item-0001');
  current = new Date('2026-09-25T16:59:30.000Z');
  await client.getItem('item-0001');

  assert.equal(http.requests.filter((request) => request.key === 'post auth').length, 2);
  assert.equal(jwtExpiresAt('não-é-jwt'), null);
});

test('pluggy: 401 renova a chave uma vez; limite de taxa e falha de leitura são repetidos', async () => {
  const { client, http, sleeps } = createClient({
    'get accounts': [httpError(401), httpError(429), httpError(503), { results: [{ id: 'acc-0001' }] }],
  });

  assert.deepEqual(await client.listAccounts('item-0001'), [{ id: 'acc-0001' }]);
  assert.equal(http.requests.filter((request) => request.key === 'post auth').length, 2);
  assert.deepEqual(sleeps, [400, 800]);
});

test('pluggy: escrita que falha no servidor não é repetida', async () => {
  const { client, http } = createClient({ 'patch items/item-0001': [httpError(500)] });

  await assert.rejects(() => client.refreshItem('item-0001'), (err) => err.code === 'unavailable');
  assert.equal(http.requests.filter((request) => request.key === 'patch items/item-0001').length, 1);
});

test('pluggy: transações seguem o cursor e caem na paginação antiga se o endpoint novo não existir', async () => {
  const cursor = createClient({
    'get v2/transactions': [
      { next: '/v2/transactions?accountId=acc-0001&after=cursor-2', results: [{ id: 't1' }] },
      { next: null, results: [{ id: 't2' }] },
    ],
  });

  assert.deepEqual(await cursor.client.listTransactions('acc-0001', { from: '2026-09-01', to: '2026-09-26' }), [{ id: 't1' }, { id: 't2' }]);

  const pages = cursor.http.requests.filter((request) => request.key === 'get v2/transactions');

  assert.deepEqual(pages.map((request) => request.params.after), [undefined, 'cursor-2']);
  assert.equal(pages[0].params.dateFrom, '2026-09-01');

  const legacy = createClient({
    'get transactions': [
      { results: [{ id: 'a' }], totalPages: 2 },
      { results: [{ id: 'b' }], totalPages: 2 },
    ],
  });

  assert.deepEqual(await legacy.client.listTransactions('acc-0001', { from: '2026-09-01', to: '2026-09-26' }), [{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(legacy.http.requests.filter((request) => request.key === 'get transactions').map((request) => request.params.page), [1, 2]);
});

test('pluggy: ids são validados antes de irem para a URL e erros não carregam segredos', async () => {
  const { client, http } = createClient({ 'get items/item-0001': [httpError(500, { message: 'falha segredo-do-cliente' })] });

  assert.throws(() => safeId('../auth'), (err) => err.code === 'invalid_id');
  await assert.rejects(() => client.getItem('item/../../auth'), (err) => err.code === 'invalid_id');
  assert.equal(http.requests.length, 0, 'id inválido não chega a fazer chamada');

  await assert.rejects(() => client.getItem('item-0001'), (err) => {
    assert.equal(err.code, 'unavailable');
    assert.doesNotMatch(`${err.message} ${JSON.stringify(err)}`, /segredo-do-cliente/);

    return true;
  });
});

test('pluggy: sem credenciais não chama a API; apagar conexão inexistente conta como feito', async () => {
  const offline = createPluggyClient({ config: { pluggy: {} }, httpClient: { request: async () => assert.fail('não deveria chamar') } });

  assert.equal(offline.isConfigured(), false);
  await assert.rejects(() => offline.getItem('item-0001'), (err) => err.code === 'not_configured');

  const { client } = createClient({ 'delete items/item-0001': [httpError(404)] });

  await client.deleteItem('item-0001');
});

test('pluggy: token de conexão leva o usuário opaco, o webhook e o item em reconexão', async () => {
  const { client, http } = createClient({ 'post connect_token': [{ accessToken: 'tok-widget' }] });

  assert.equal(await client.createConnectToken({ clientUserId: 'abc', itemId: 'item-0001', webhookUrl: 'https://bot.example/webhook/pluggy' }), 'tok-widget');
  assert.deepEqual(http.requests.at(-1).data, {
    itemId: 'item-0001',
    options: { avoidDuplicates: true, clientUserId: 'abc', webhookUrl: 'https://bot.example/webhook/pluggy' },
  });
});

test('assinatura do webhook: aceita a válida e recusa adulteração, atraso e formato errado', () => {
  const now = new Date('2026-09-25T15:00:00.000Z');
  const timestamp = Math.floor(now.getTime() / 1000);
  const rawBody = Buffer.from('{"event":"item/updated","itemId":"item-0001"}');
  const header = signPluggyPayload({ rawBody, secret: 'segredo-novo', timestamp });
  const verify = (fields) => verifyPluggySignature({ header, now, rawBody, secrets: ['segredo-novo'], ...fields });

  assert.deepEqual(verify(), { valid: true });
  assert.deepEqual(verify({ secrets: ['segredo-antigo', 'segredo-novo'] }), { valid: true }, 'troca de segredo');
  assert.equal(verify({ rawBody: Buffer.from('{"event":"item/updated","itemId":"item-9999"}') }).reason, 'signature_mismatch');
  assert.equal(verify({ secrets: ['outro'] }).reason, 'signature_mismatch');
  assert.equal(verify({ now: new Date(now.getTime() + 301 * 1000) }).reason, 'timestamp_out_of_tolerance');
  assert.equal(verify({ header: 't=abc,v1=123' }).reason, 'malformed_header');
  assert.equal(verify({ header: `${header},v1=${'0'.repeat(64)}` }).reason, 'malformed_header', 'assinatura duplicada');
  assert.equal(verify({ header: '' }).reason, 'missing_header');
  assert.equal(verify({ secrets: [] }).reason, 'no_secret');
  assert.equal(verify({ rawBody: undefined }).reason, 'invalid_payload');
});
