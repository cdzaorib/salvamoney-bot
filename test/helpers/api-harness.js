'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { DUPLICATE_MESSAGE_REPLY, UNFINISHED_MESSAGE_REPLY } = require('../../src/bot-service');
const { registerApiRoutes } = require('../../src/platform/api-routes');
const { ALL_FEATURES, createHarness } = require('./assistant-harness');
const { followsGuide } = require('./contract');

// Um servidor de verdade, em uma porta livre (ou na que for pedida), com o bot inteiro por trás e o banco de mentira.
// `faults` deixa o teste derrubar o banco: `dieOn` é a operação em que ele cai, `down` é ele fora do ar.
// `harness` são as opções do bot (test/helpers/assistant-harness.js): os dados do começo, a hora, o WhatsApp que falha.
// `create` troca o bot por outro com a mesma forma, como o do assistente ligado (test/helpers/agent-harness.js).
async function withApi(work, { config = {}, create = createHarness, faults = null, features = {}, harness: options = {}, limits = {}, port = 0 } = {}) {
  let harness = null;
  const guarded = (name) => (...args) => {
    if (faults.dieOn === name) {
      Object.assign(faults, { dieOn: null, down: true });
    }

    return faults.down ? Promise.reject(Object.assign(new Error('banco fora do ar'), { code: 'ECONNRESET' })) : harness.firebase.ops[name](...args);
  };

  harness = create({
    features: { ...ALL_FEATURES, appApi: true, ...features },
    firebaseOpsOverrides: faults ? Object.fromEntries(['get', 'push', 'remove', 'set', 'transaction', 'update'].map((name) => [name, guarded(name)])) : {},
    ...options,
  });

  const errors = [];
  let app = null;
  let server = null;

  // Depois de um reinício do bot, a API também sobe de novo: nada do que estava só na memória continua lá.
  async function listen() {
    app = express();
    registerApiRoutes({
      app,
      botService: harness.service,
      config: { features: { appApi: true, cards: true }, http: { allowedOrigins: ['https://app.salvamoney.example'] }, ...config },
      duplicateReply: DUPLICATE_MESSAGE_REPLY,
      limits,
      logger: { error: (...args) => errors.push(args.join(' ')) },
      now: () => harness.clock.now,
      unfinishedReply: UNFINISHED_MESSAGE_REPLY,
    });

    server = app.listen(port, '127.0.0.1');
    await once(server, 'listening');
  }

  const call = async (path, { body, extras = false, headers = {}, key, method = null, raw, token } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
      body: raw ?? (body && JSON.stringify(body)),
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body || raw ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}), ...headers,
      },
      method: method || (body || raw ? 'POST' : 'GET'),
    });
    const text = await response.text();
    const json = text && /json/.test(response.headers.get('content-type') || '') ? JSON.parse(text) : null;

    // Todo pedido de todo teste da API é comparado com o guia de integração do painel.
    followsGuide({ body, extras, json, method: method || (raw ? 'POST' : null), path, status: response.status });

    return { headers: response.headers, json, status: response.status, text };
  };
  // O caminho completo de quem usa: pede o código no aplicativo, manda pelo WhatsApp, responde sim.
  const login = async (user, device = 'iPhone de Teste') => {
    const { json: pairing } = await call('/auth/pairing', { body: { device } });

    await harness.say(user, pairing.code);
    await harness.say(user, 'sim');

    return (await call('/auth/pairing/claim', { body: { id: pairing.id, secret: pairing.secret } })).json;
  };
  const restartApi = async () => {
    server.close();
    harness.restart();
    await listen();
  };

  // Todas as rotas que o servidor registrou: [['GET', '/me'], …].
  const routes = () => app._router.stack.flatMap(({ handle }) => handle.stack || []).filter(({ route }) => route)
    .flatMap(({ route }) => Object.keys(route.methods).map((method) => [method.toUpperCase(), route.path]));

  await listen();

  try {
    await work({ ...harness, call, errors, login, restartApi, routes, url: () => `http://127.0.0.1:${server.address().port}` });
  } finally {
    server.close();
  }
}

// O que nunca pode sair em uma resposta: o código interno de uma pessoa (sozinho ou dentro de um identificador), um
// telefone inteiro ou o nome de um campo do banco.
const INTERNAL = /["_|/](?:111111|222222|333333|444444|555555)["_|/]|55119\d{8}|SALVAMONEY\/|tagOrigem|tagDestino/;

// O painel de cada pessoa, já com a sessão aberta: `ana.get('/friends')` devolve o corpo da resposta. Sem dizer nada,
// um pedido precisa dar certo; `status` diz outra resposta esperada, e aí volta o `error` com o que veio ao lado.
async function openPanels({ call, login, takeSent }, users) {
  const panels = {};

  for (const [name, user] of Object.entries(users)) {
    const { token } = await login(user, `Painel de ${name}`);
    const send = (method) => async (path, body, { key, status = null } = {}) => {
      const response = await call(path, { body, key, method, token });
      const about = `${method} ${path} (${name}) → ${response.status} ${response.text.slice(0, 900)}`;

      assert.ok(status ? response.status === status : response.status < 300, about);
      assert.doesNotMatch(response.text, INTERNAL, about);

      return response.json;
    };

    panels[name] = {
      delete: (path, options) => send('DELETE')(path, undefined, options),
      get: (path, options) => send('GET')(path, undefined, options),
      patch: send('PATCH'),
      post: (path, body = {}, options = {}) => send('POST')(path, body, options),
      token,
      user,
    };
  }

  takeSent();

  return panels;
}

module.exports = { INTERNAL, openPanels, withApi };
