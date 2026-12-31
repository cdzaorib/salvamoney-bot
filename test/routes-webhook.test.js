'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerRoutes } = require('../src/routes');
const { createWebhookParser } = require('../src/webhook-parser');

function createFakeApp() {
  const handlers = new Map();

  return {
    delete(path, handler) {
      handlers.set(`DELETE ${path}`, handler);
    },
    get(path, handler) {
      handlers.set(`GET ${path}`, handler);
    },
    handler(method, path) {
      return handlers.get(`${method} ${path}`);
    },
    post(path, handler) {
      handlers.set(`POST ${path}`, handler);
    },
  };
}

function createResponse() {
  return {
    body: null,
    headers: {},
    statusCode: null,
    json(body) {
      this.body = body;
      return this;
    },
    send() {
      return this;
    },
    sendStatus(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
  };
}

function evolutionTextPayload(event = 'messages.upsert') {
  return {
    event,
    data: {
      key: {
        id: `id-${event}`,
        remoteJid: '5511987654321@s.whatsapp.net',
      },
      message: {
        conversation: 'oi',
      },
    },
  };
}

function createWebhookHarness({
  bot = {},
  configOverrides = {},
  session = null,
} = {}) {
  const app = createFakeApp();
  const processed = [];
  const received = [];
  const sent = [];

  registerRoutes({
    app,
    botService: {
      apagarGastoPorId: async () => {},
      dateParts: () => ({ month: '05' }),
      getGastosMesComIds: async () => [],
      MESES: [],
      processarMensagem: async (phone, text, mediaInfo, options) => {
        processed.push({ phone, text, mediaInfo });
        received.push(options);
        return 'resposta';
      },
      ...bot,
    },
    config: {
      dashboardToken: '',
      groqApiKey: '',
      requireRouteTokens: false,
      siteUrl: 'https://site.example/',
      webhookToken: '',
      ...configOverrides,
    },
    messageDedupe: {
      isDuplicateMessage: () => false,
    },
    safeLog: {
      logPhoneCandidates: (value) => value,
      logText: (value) => value,
      maskPhone: (value) => value,
    },
    sendMessage: async (phone, message, messageId) => {
      sent.push({ phone, message, messageId });
    },
    sessionStore: {
      getSession: async () => session,
    },
    webhookParser: createWebhookParser(),
  });

  return {
    app,
    handler: app.handler('POST', '/webhook'),
    processed,
    received,
    sent,
  };
}

test('webhook route processes Evolution messages.upsert and sends a reply through the fake sender', async () => {
  const { handler, processed, sent } = createWebhookHarness();
  const res = createResponse();

  await handler({ body: evolutionTextPayload(), get: () => '', query: {} }, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(processed, [{
    phone: '5511987654321',
    text: 'oi',
    mediaInfo: {
      type: null,
      base64: null,
      mediaUrl: null,
      mimeType: null,
    },
  }]);
  assert.deepEqual(sent, [{
    phone: '5511987654321',
    message: 'resposta',
    messageId: 'id-messages.upsert',
  }]);
});

test('webhook route keeps accepting Evolution MESSAGES_UPSERT casing', async () => {
  const { handler, processed, sent } = createWebhookHarness();

  await handler({ body: evolutionTextPayload('MESSAGES_UPSERT'), get: () => '', query: {} }, createResponse());

  assert.equal(processed.length, 1);
  assert.equal(sent.length, 1);
});

test('webhook route ignores fromMe payload before bot processing', async () => {
  const { handler, processed, sent } = createWebhookHarness();
  const payload = evolutionTextPayload();

  payload.data.key.fromMe = true;
  await handler({ body: payload, get: () => '', query: {} }, createResponse());

  assert.equal(processed.length, 0);
  assert.equal(sent.length, 0);
});

test('webhook route ignores group payload before bot processing', async () => {
  const { handler, processed, sent } = createWebhookHarness();
  const payload = evolutionTextPayload();

  payload.data.key.remoteJid = '120363000000000000@g.us';
  await handler({ body: payload, get: () => '', query: {} }, createResponse());

  assert.equal(processed.length, 0);
  assert.equal(sent.length, 0);
});

test('production webhook refuses requests while token is missing', async () => {
  const { handler, processed } = createWebhookHarness({
    configOverrides: {
      requireRouteTokens: true,
    },
  });
  const res = createResponse();

  await handler({ body: evolutionTextPayload(), get: () => '', query: {} }, res);

  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, { ok: false, error: 'Webhook não autorizado.' });
  assert.deepEqual(processed, []);
});

test('production webhook accepts the configured token and refuses a wrong token', async () => {
  const { handler, processed } = createWebhookHarness({
    configOverrides: {
      requireRouteTokens: true,
      webhookToken: 'webhook-secret',
    },
  });
  const accepted = createResponse();
  const refused = createResponse();

  await handler({
    body: evolutionTextPayload(),
    get: (name) => name === 'x-webhook-token' ? 'webhook-secret' : '',
    query: {},
  }, accepted);
  await handler({
    body: evolutionTextPayload(),
    get: (name) => name === 'x-webhook-token' ? 'wrong-secret' : '',
    query: {},
  }, refused);

  assert.equal(accepted.statusCode, 200);
  assert.equal(refused.statusCode, 401);
  assert.equal(processed.length, 1);
});

test('production dashboard API refuses requests while token is missing', async () => {
  const { app } = createWebhookHarness({
    configOverrides: {
      requireRouteTokens: true,
    },
  });
  const res = createResponse();

  await app.handler('GET', '/api/dashboard')({
    get: () => '',
    query: { phone: '5511999999999' },
  }, res);

  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, { ok: false, error: 'Dashboard não autorizado.' });
});

test('production dashboard delete refuses requests while token is missing', async () => {
  const { app } = createWebhookHarness({
    configOverrides: {
      requireRouteTokens: true,
    },
  });
  const res = createResponse();

  await app.handler('DELETE', '/api/gasto/:id')({
    get: () => '',
    params: { id: 'gasto_1' },
    query: { phone: '5511999999999' },
  }, res);

  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, { ok: false, error: 'Dashboard não autorizado.' });
});

test('production dashboard API accepts the configured token and refuses a wrong token', async () => {
  const { app } = createWebhookHarness({
    configOverrides: {
      dashboardToken: 'dashboard-secret',
      requireRouteTokens: true,
    },
    session: {
      group: 'SALVAMONEY',
      user: '482913',
    },
  });
  const accepted = createResponse();
  const refused = createResponse();
  const handler = app.handler('GET', '/api/dashboard');

  await handler({
    get: (name) => name === 'x-dashboard-token' ? 'dashboard-secret' : '',
    query: { phone: '5511999999999' },
  }, accepted);
  await handler({
    get: (name) => name === 'x-dashboard-token' ? 'wrong-secret' : '',
    query: { phone: '5511999999999' },
  }, refused);

  assert.equal(accepted.body.ok, true);
  assert.equal(refused.statusCode, 401);
});

test('o webhook entrega ao bot o número da instância, para o convite de amigos levar o link certo', async () => {
  const { handler, received } = createWebhookHarness();

  await handler({ body: { ...evolutionTextPayload(), sender: '5511900001234@s.whatsapp.net' }, get: () => '', query: {} }, createResponse());
  await handler({ body: evolutionTextPayload('MESSAGES_UPSERT'), get: () => '', query: {} }, createResponse());

  assert.deepEqual(received, [{ botPhone: '5511900001234', messageId: 'id-messages.upsert' }, { messageId: 'id-MESSAGES_UPSERT' }]);
});

test('painel antigo: o total não conta o que falta pagar a um amigo, e o gasto que depende dele não é apagado', async () => {
  const items = [
    { cat: 'Transporte', date: '2026-09-25', desc: 'Uber', id: 'g1', value: 20 },
    { cat: 'Alimentação', cobrancaStatus: 'aceita', date: '2026-09-25', desc: 'Mercado', id: 'g2', origem: 'cobranca', pendente: true, value: 100 },
  ];
  const { app } = createWebhookHarness({
    bot: {
      apagarGastoPorId: async (session, id) => (id === 'g2' ? 'Mude por aqui: *contestar Mercado*.' : null),
      getGastosMesComIds: async () => items,
    },
    session: { group: 'SALVAMONEY', user: '482913' },
  });
  const request = { get: () => '', query: { phone: '5511999999999' } };
  const [list, kept, removed] = [createResponse(), createResponse(), createResponse()];

  await app.handler('GET', '/api/dashboard')(request, list);
  assert.deepEqual([list.body.total, list.body.aPagar, list.body.porCat, list.body.porDia], [20, 100, { Transporte: 20 }, { '2026-09-25': 20 }]);
  assert.deepEqual(list.body.ultimos.map(({ desc, pendente }) => [desc, pendente]).sort(), [['Mercado', true], ['Uber', false]]);

  await app.handler('DELETE', '/api/gasto/:id')({ ...request, params: { id: 'g2' } }, kept);
  assert.deepEqual([kept.statusCode, kept.body], [409, { error: 'Mude por aqui: contestar Mercado.', ok: false }]);
  await app.handler('DELETE', '/api/gasto/:id')({ ...request, params: { id: 'g1' } }, removed);
  assert.deepEqual(removed.body, { ok: true });
});
