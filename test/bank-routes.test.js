'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { bankConnectCsp, bankConnectPage } = require('../src/bank-connect-page');
const { captureRawBody, createRateLimiter, pluggyWebhookAuthorized, registerBankRoutes } = require('../src/bank-routes');
const { opaqueUserId } = require('../src/bot/bank-sync-service');
const { signPluggyPayload } = require('../src/pluggy/webhook-signature');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { createFakePluggy } = require('./helpers/fake-pluggy');

const NOW = new Date('2026-09-25T15:00:00.000Z');
const SCRIPT_URL = 'https://cdn.pluggy.ai/pluggy-connect/latest/pluggy-connect.js';

function createFakeApp() {
  const handlers = new Map();

  return {
    get(path, handler) {
      handlers.set(`GET ${path}`, handler);
    },
    handler(method, path) {
      return handlers.get(`${method} ${path}`);
    },
    handlers,
    post(path, handler) {
      handlers.set(`POST ${path}`, handler);
    },
  };
}

function createResponse() {
  return {
    body: null,
    headers: {},
    statusCode: 200,
    json(body) {
      this.body = body;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
    sendStatus(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
  };
}

function createRequest({ body = {}, headers = {}, ip = '10.0.0.1', query = {}, rawBody } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));

  return {
    body,
    get: (name) => lower[String(name).toLowerCase()],
    ip,
    query,
    rawBody,
  };
}

function setup({ bankService = {}, pluggy = {}, features = { bankSync: true } } = {}) {
  const app = createFakeApp();
  const logs = [];
  const logger = { error: (line) => logs.push(line), info: (line) => logs.push(line), warn: (line) => logs.push(line) };

  registerBankRoutes({
    app,
    bankService,
    config: { features, pluggy: { connectScriptUrl: SCRIPT_URL, ...pluggy } },
    logger,
    now: () => NOW,
  });

  return { app, logs };
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

test('rotas do banco: com a flag desligada nenhuma rota é criada', () => {
  assert.equal(setup({ features: { bankSync: false } }).app.handlers.size, 0);
  assert.deepEqual([...setup().app.handlers.keys()].sort(), [
    'GET /banco/conectar',
    'POST /api/banco/connect-token',
    'POST /api/banco/item',
    'POST /webhook/pluggy',
  ]);
});

test('página de conexão: CSP restrita, sem cache e nonce diferente a cada abertura', () => {
  const { app } = setup();
  const first = createResponse();
  const second = createResponse();

  app.handler('GET', '/banco/conectar')(createRequest(), first);
  app.handler('GET', '/banco/conectar')(createRequest(), second);

  const csp = first.headers['content-security-policy'];
  const nonce = csp.match(/'nonce-([^']+)'/)[1];

  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'nonce-[^']+' https:\/\/cdn\.pluggy\.ai(;|$)/);
  assert.doesNotMatch(csp.match(/script-src[^;]+/)[0], /unsafe-inline|unsafe-eval|\*/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /connect-src 'self' https:\/\/api\.pluggy\.ai/);
  assert.match(csp, /form-action 'none'/);
  assert.equal(first.headers['cache-control'], 'no-store');
  assert.equal(first.headers['referrer-policy'], 'no-referrer');
  assert.equal(first.headers['x-frame-options'], 'DENY');
  assert.match(first.headers['content-type'], /text\/html/);
  assert.equal((first.body.match(new RegExp(`nonce="${nonce.replace(/[+/=]/g, '\\$&')}"`, 'g')) || []).length, 2);
  assert.notEqual(second.headers['content-security-policy'], csp);
  assert.match(first.body, new RegExp(`src="${SCRIPT_URL.replace(/[./]/g, '\\$&')}"`));
  assert.match(first.body, /history\.replaceState/, 'o token sai da barra de endereço');
  assert.match(first.body, /não recebe nem guarda/);
});

test('página de conexão: endereço do script é escapado e origem inválida não entra na CSP', () => {
  const page = bankConnectPage({ nonce: 'abc', scriptUrl: 'https://cdn.pluggy.ai/x.js"><script>alert(1)</script>' });

  assert.doesNotMatch(page, /<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(bankConnectCsp({ nonce: 'abc', scriptUrl: 'javascript:alert(1)' }), /javascript/);
  assert.doesNotMatch(bankConnectCsp({ nonce: 'abc', scriptUrl: 'http://cdn.inseguro.test/x.js' }), /inseguro/);
});

test('rotas do banco: token de conexão e registro repassam só o necessário', async () => {
  const calls = [];
  const { app } = setup({
    bankService: {
      connectToken: async (token) => {
        calls.push(['connectToken', token]);

        return token === 'bom' ? { accessToken: 'tok-widget', includeSandbox: false, nome: 'Ana', updateItem: null } : { error: 'link_invalido', status: 410 };
      },
      registerItem: async (token, itemId) => {
        calls.push(['registerItem', token, itemId]);

        return token === 'bom' ? { banco: 'Nubank', itemId, ok: true, tag: '111111' } : { error: 'item_nao_autorizado', status: 403 };
      },
      syncAndNotify: async (...args) => {
        calls.push(['syncAndNotify', ...args]);
      },
    },
  });
  const ok = createResponse();
  const bad = createResponse();
  const registered = createResponse();
  const refused = createResponse();

  await app.handler('POST', '/api/banco/connect-token')(createRequest({ body: { token: 'bom' } }), ok);
  await app.handler('POST', '/api/banco/connect-token')(createRequest({ body: { token: 'ruim' } }), bad);
  await app.handler('POST', '/api/banco/item')(createRequest({ body: { itemId: 'item-0001', token: 'bom' } }), registered);
  await app.handler('POST', '/api/banco/item')(createRequest({ body: { itemId: 'item-0001', token: 'ruim' } }), refused);
  await flush();

  assert.deepEqual(ok.body, { accessToken: 'tok-widget', includeSandbox: false, nome: 'Ana', updateItem: null });
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.deepEqual([bad.statusCode, bad.body], [410, { error: 'link_invalido' }]);
  assert.deepEqual(registered.body, { banco: 'Nubank', ok: true }, 'a tag não volta para o navegador');
  assert.deepEqual([refused.statusCode, refused.body], [403, { error: 'item_nao_autorizado' }]);
  assert.deepEqual(calls.filter(([name]) => name === 'syncAndNotify'), [['syncAndNotify', '111111', 'item-0001', { direct: true }]]);
});

test('rotas do banco: erro interno não vaza detalhe e há limite de tentativas por IP', async () => {
  const { app, logs } = setup({
    bankService: {
      connectToken: async () => {
        throw new Error('detalhe interno com segredo');
      },
    },
  });
  const failed = createResponse();

  await app.handler('POST', '/api/banco/connect-token')(createRequest({ body: { token: 'x' } }), failed);
  assert.deepEqual([failed.statusCode, failed.body], [500, { error: 'erro_interno' }]);
  assert.doesNotMatch(logs.join('\n'), /segredo/);

  let last = null;

  for (let attempt = 0; attempt < 61; attempt += 1) {
    last = createResponse();
    await app.handler('POST', '/api/banco/connect-token')(createRequest({ body: {}, ip: '10.9.9.9' }), last);
  }

  assert.deepEqual([last.statusCode, last.body], [429, { error: 'muitas_tentativas' }]);

  let current = NOW;
  const allow = createRateLimiter({ max: 2, now: () => current, windowMs: 1000 });

  assert.deepEqual([allow('a'), allow('a'), allow('a'), allow('b')], [true, true, false, true]);
  current = new Date(NOW.getTime() + 1001);
  assert.equal(allow('a'), true, 'a janela reinicia');
});

test('webhook do Pluggy: exige assinatura válida ou token; sem configuração recusa tudo', () => {
  const rawBody = Buffer.from('{"event":"item/updated","itemId":"item-0001"}');
  const timestamp = Math.floor(NOW.getTime() / 1000);
  const signature = signPluggyPayload({ rawBody, secret: 'segredo-webhook', timestamp });
  const authorized = (settings, request) => pluggyWebhookAuthorized(createRequest(request), settings, NOW);

  assert.equal(authorized({}, { query: { token: 'qualquer' } }), false, 'nada configurado');
  assert.equal(authorized({ webhookToken: 'tok' }, { query: { token: 'tok' } }), true);
  assert.equal(authorized({ webhookToken: 'tok' }, { headers: { 'x-webhook-token': 'tok' } }), true);
  assert.equal(authorized({ webhookToken: 'tok' }, { query: { token: 'errado' } }), false);
  assert.equal(authorized({ webhookToken: 'tok' }, {}), false);

  assert.equal(authorized({ webhookSecret: 'segredo-webhook' }, { headers: { 'x-pluggy-signature': signature }, rawBody }), true);
  assert.equal(authorized({ webhookSecret: 'novo', webhookSecretOld: 'segredo-webhook' }, { headers: { 'x-pluggy-signature': signature }, rawBody }), true);
  assert.equal(authorized({ webhookSecret: 'segredo-webhook' }, { headers: { 'x-pluggy-signature': signature }, rawBody: Buffer.from('{"itemId":"outro"}') }), false);
  assert.equal(authorized({ webhookSecret: 'segredo-webhook' }, { headers: { 'x-pluggy-signature': signature } }), false, 'sem corpo bruto não há como conferir');
  assert.equal(authorized({ webhookSecret: 'segredo-webhook' }, { query: { token: 'tok' } }), false, 'segredo configurado, sem assinatura e sem token');
  assert.equal(
    authorized({ webhookSecret: 'segredo-webhook', webhookToken: 'tok' }, { headers: { 'x-pluggy-signature': `t=${timestamp},v1=${'0'.repeat(64)}` }, query: { token: 'tok' }, rawBody }),
    false,
    'assinatura presente e errada não é salva pelo token'
  );
  assert.equal(authorized({ webhookSecret: 'segredo-webhook', webhookToken: 'tok' }, { query: { token: 'tok' } }), true);
});

test('webhook do Pluggy: responde rápido, processa depois e não derruba em erro', async () => {
  const received = [];
  const { app, logs } = setup({
    bankService: {
      handleWebhook: async (payload) => {
        received.push(payload);

        if (payload.itemId === 'quebra') {
          throw new Error('falha com dado sensível 5511911111111');
        }

        return { state: 'ok' };
      },
    },
    pluggy: { webhookToken: 'tok' },
  });
  const handler = app.handler('POST', '/webhook/pluggy');
  const denied = createResponse();
  const accepted = createResponse();
  const broken = createResponse();

  handler(createRequest({ body: { event: 'item/updated', itemId: 'item-0001' }, query: { token: 'errado' } }), denied);
  handler(createRequest({ body: { event: 'item/updated', itemId: 'item-0001' }, query: { token: 'tok' } }), accepted);
  handler(createRequest({ body: { event: 'item/error\n[falso] linha', itemId: 'quebra' }, query: { token: 'tok' } }), broken);
  await flush();

  assert.equal(denied.statusCode, 401);
  assert.equal(accepted.statusCode, 200);
  assert.equal(broken.statusCode, 200);
  assert.equal(received.length, 2, 'chamada não autorizada nem chega ao serviço');
  assert.deepEqual(logs, ['[pluggy-webhook] evento=item/updated resultado=ok', '[pluggy-webhook] evento=item/errorfalsolinha resultado=erro']);
});

test('corpo bruto: guardado só para o webhook do Pluggy', () => {
  const pluggy = { originalUrl: '/webhook/pluggy?token=abc' };
  const whatsapp = { originalUrl: '/webhook' };
  const other = { originalUrl: '/webhook/pluggy/extra' };

  [pluggy, whatsapp, other].forEach((req) => captureRawBody(req, null, Buffer.from('{"a":1}')));

  assert.equal(pluggy.rawBody.toString(), '{"a":1}');
  assert.equal(whatsapp.rawBody, undefined);
  assert.equal(other.rawBody, undefined);
});

test('rotas do banco: fluxo completo do link até o resumo no WhatsApp', async () => {
  const pluggy = createFakePluggy();
  const harness = createHarness({
    configOverrides: { appSecret: 'segredo-do-app', pluggy: { webhookSecret: 'segredo-webhook' }, publicBaseUrl: 'https://bot.example' },
    firebaseOptions: { removeNullOnUpdate: true },
    pluggyClient: pluggy.client,
    seed: baseSeed(),
  });
  const app = createFakeApp();

  registerBankRoutes({
    app,
    bankService: harness.service.bankService,
    config: { features: { bankSync: true }, pluggy: { connectScriptUrl: SCRIPT_URL, webhookSecret: 'segredo-webhook' } },
    logger: { error() {}, info() {}, warn() {} },
    now: () => harness.clock.now,
  });

  await harness.say(USERS.ana, 'conectar banco');

  const token = (await harness.say(USERS.ana, 'sim')).match(/#t=([A-Za-z0-9_-]+)/)[1];
  const session = createResponse();

  await app.handler('POST', '/api/banco/connect-token')(createRequest({ body: { token } }), session);
  assert.equal(session.body.accessToken, 'connect-token-1');
  assert.equal(pluggy.state.connectTokens[0].webhookUrl, 'https://bot.example/webhook/pluggy', 'com assinatura, a URL não leva token');

  pluggy.addItem({
    accounts: [{ balance: 1500, id: 'acc-bank-0001', name: 'Conta', number: '9999', transactions: [pluggy.transaction({ amount: -40, description: 'PADARIA REAL' })], type: 'BANK' }],
    clientUserId: opaqueUserId(USERS.ana.tag, 'segredo-do-app'),
    id: 'item-ana-0001',
  });

  const registered = createResponse();

  await app.handler('POST', '/api/banco/item')(createRequest({ body: { itemId: 'item-ana-0001', token } }), registered);
  await flush();
  await flush();

  assert.deepEqual(registered.body, { banco: 'Nubank', ok: true });
  assert.match(harness.takeSent()[0].message, /Nubank conectado[\s\S]*1 gasto\(s\) \(R\$ 40,00\)/);

  // Webhook assinado dispara nova leitura na API.
  pluggy.state.transactions.get('acc-bank-0001').push(pluggy.transaction({ amount: -25, date: '2026-09-24T00:00:00.000Z', description: 'UBER *TRIP' }));

  const rawBody = Buffer.from(JSON.stringify({ event: 'transactions/created', eventId: 'ev-1', itemId: 'item-ana-0001' }));
  const response = createResponse();

  app.handler('POST', '/webhook/pluggy')(createRequest({
    body: JSON.parse(rawBody.toString()),
    headers: { 'X-Pluggy-Signature': signPluggyPayload({ rawBody, secret: 'segredo-webhook', timestamp: Math.floor(harness.clock.now.getTime() / 1000) }) },
    rawBody,
  }), response);
  await flush();
  await flush();

  assert.equal(response.statusCode, 200);
  assert.equal(Object.keys(harness.userValue(USERS.ana, 'gastos/2026_8')).length, 2);
});

test('config: avisos do banco dizem o que falta sem mostrar valores', () => {
  const { featureWarnings } = require('../src/config');
  const ready = {
    appSecret: 'valor-secreto-123',
    features: { bankSync: true },
    pluggy: { clientId: 'id-secreto', clientSecret: 'chave-secreta', webhookToken: 'token-secreto' },
    publicBaseUrl: 'https://bot.example',
  };
  const missing = featureWarnings({ appSecret: '', features: { bankSync: true }, pluggy: {}, publicBaseUrl: '' });

  assert.equal(missing.length, 4);
  ['PLUGGY_CLIENT_ID', 'PUBLIC_BASE_URL', 'PLUGGY_WEBHOOK_SECRET', 'APP_SECRET ausente']
    .forEach((name) => assert.ok(missing.some((warning) => warning.includes(name)), name));

  assert.deepEqual(featureWarnings(ready), []);
  assert.deepEqual(featureWarnings({ features: { bankSync: false }, pluggy: {} }), []);

  // Sem APP_SECRET próprio o WEBHOOK_TOKEN assume o papel: trocá-lo afetaria as conexões.
  const shared = featureWarnings({ ...ready, appSecretIsWebhookToken: true });

  assert.equal(shared.length, 1);
  assert.match(shared[0], /APP_SECRET não definido[\s\S]*APP_SECRET_OLD/);
  assert.doesNotMatch(shared.join(' '), /secret[ao]|valor-secreto/);
});
