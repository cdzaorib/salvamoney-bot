'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { DUPLICATE_MESSAGE_REPLY, UNFINISHED_MESSAGE_REPLY } = require('../src/bot-service');
const { registerApiRoutes } = require('../src/platform/api-routes');
const { AGENT_FEATURES, consented, createAgentHarness, say } = require('./helpers/agent-harness');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');
const { followsGuide } = require('./helpers/contract');

const { ana, carlos } = USERS;

const EMPTY = { cursor: null, gap: false, hasMore: false, messages: [], previousCursor: null, reset: false, stored: true };

// O servidor de verdade em uma porta livre, com o bot inteiro e o assistente ligado (o modelo é um
// roteiro). É com o assistente ligado que a conversa recente fica guardada.
async function withApi(work, { script = [], tags = [ana.tag] } = {}) {
  const harness = createAgentHarness({ features: { ...AGENT_FEATURES, appApi: true }, script, seed: consented(friendsSeed(), tags) });
  const app = express();

  registerApiRoutes({
    app,
    botService: harness.service,
    config: { features: { appApi: true } },
    duplicateReply: DUPLICATE_MESSAGE_REPLY,
    logger: { error() {} },
    now: () => harness.clock.now,
    unfinishedReply: UNFINISHED_MESSAGE_REPLY,
  });

  const server = app.listen(0, '127.0.0.1');

  await once(server, 'listening');

  const call = async (path, { body, extras = false, token } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
      body: body && JSON.stringify(body),
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      method: body ? 'POST' : 'GET',
    });
    const text = await response.text();
    const json = text && /json/.test(response.headers.get('content-type') || '') ? JSON.parse(text) : null;

    followsGuide({ body, extras, json, path, status: response.status });

    return { headers: response.headers, json, status: response.status };
  };
  const login = async (user) => {
    const { json: pairing } = await call('/auth/pairing', { body: { device: 'Aparelho de Teste' } });

    await harness.say(user, pairing.code);
    await harness.say(user, 'sim');

    return { code: pairing.code, ...(await call('/auth/pairing/claim', { body: { id: pairing.id, secret: pairing.secret } })).json };
  };
  const history = async (token) => (await call('/chat/messages', { token })).json;

  try {
    await work({ ...harness, call, history, login });
  } finally {
    server.close();
  }
}

test('conversa recente: o que foi dito no WhatsApp aparece no aplicativo, e o que é dito no aplicativo entra na mesma conversa', async () => {
  await withApi(async ({ assertScriptDone, call, history, login, say: whatsapp }) => {
    await whatsapp(ana, 'gastei 30 no mercado');
    await whatsapp(ana, 'tô gastando muito?');

    const { code, token } = await login(ana);
    const first = await call('/chat/messages', { token });

    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.equal(first.json.stored, true);
    assert.deepEqual(first.json.messages.map(({ from, text }) => [from, text.slice(0, 40)]), [
      ['me', 'gastei 30 no mercado'],
      ['bot', '✅ Anotei: *mercado* — R$ 30,00 (Alimenta'],
      ['me', 'tô gastando muito?'],
      ['bot', 'Pelo que anotei até agora, o mês está de'],
    ]);
    assert.ok(first.json.messages.every(({ at }) => at === '2026-09-25T15:00:00.000Z'));
    // Só o que a tela precisa: quem falou, quando, por onde, o texto e o que serve para juntar com o que já está nela.
    assert.deepEqual(Object.keys(first.json.messages[0]).sort(), ['at', 'channel', 'clientMessageId', 'from', 'id', 'replyTo', 'seq', 'text', 'truncated']);
    // O código de entrada do aplicativo e a confirmação dele não ficam na conversa guardada.
    assert.ok(!JSON.stringify(first.json).includes(code));
    assert.ok(!JSON.stringify(first.json).includes(ana.tag), 'o código interno da conta não sai');

    // Agora a pessoa escreve no aplicativo: a mesma conversa continua.
    const sent = await call('/chat/messages', { body: { clientMessageId: 'app-historia-1', text: 'uber 25' }, token });

    assert.match(sent.json.reply, /Anotei: \*uber\* — R\$ 25,00/);

    const after = await history(token);

    assert.equal(after.messages.length, 6);
    assert.deepEqual(after.messages.slice(-2).map(({ from, text }) => [from, text.slice(0, 30)]), [['me', 'uber 25'], ['bot', '✅ Anotei: *uber* — R$ 25,00 (T']]);

    // E o assistente, no WhatsApp, recebe essa mesma conversa para reler (o que foi dito no aplicativo).
    await whatsapp(ana, 'e isso é muito?');
    assertScriptDone();
  }, {
    script: [
      say('Pelo que anotei até agora, o mês está dentro do normal.'),
      (request) => {
        assert.ok(request.messages.some(({ content, role }) => role === 'user' && /uber 25/.test(String(content))), 'a mensagem do aplicativo está na conversa que o modelo relê');

        return say('Para um trajeto, está na média do que você costuma gastar.');
      },
    ],
  });
});

test('conversa recente: cada sessão só lê a conversa da própria conta', async () => {
  await withApi(async ({ call, history, login, say: whatsapp }) => {
    await whatsapp(ana, 'gastei 30 no mercado');
    await whatsapp(carlos, 'cinema 60');

    const anaApp = await login(ana);
    const carlosApp = await login(carlos);
    const hers = await history(anaApp.token);
    const his = await history(carlosApp.token);

    assert.deepEqual(hers.messages.map(({ text }) => text.slice(0, 20)), ['gastei 30 no mercado', '✅ Anotei: *mercado* ']);
    assert.deepEqual(his.messages.map(({ text }) => text.slice(0, 20)), ['cinema 60', '✅ Anotei: *cinema* —']);
    // Nenhum parâmetro escolhe a conta: o que vale é a sessão do aparelho.
    for (const path of [`/chat/messages?tag=${ana.tag}`, `/chat/messages?user=${ana.tag}&phone=${ana.phone}`, `/chat/messages/${ana.tag}`]) {
      const response = await call(path, { extras: true, token: carlosApp.token });

      assert.ok(response.status === 404 || !JSON.stringify(response.json).includes('mercado'), path);
    }

    assert.equal((await call('/chat/messages')).status, 401);
    assert.equal((await call('/chat/messages', { token: 'x'.repeat(43) })).status, 401);
  }, { tags: [ana.tag, carlos.tag] });
});

test('conversa recente: documento, e-mail e número longo saem mascarados, do jeito que ficam guardados', async () => {
  await withApi(async ({ history, login, say: whatsapp }) => {
    await whatsapp(ana, 'meu cpf é 123.456.789-09, meu email é ana@exemplo.com e meu telefone é 11 91234-5678, pode guardar?');

    const { messages } = await history((await login(ana)).token);
    const all = JSON.stringify(messages);

    assert.equal(messages.length, 2);
    assert.match(messages[0].text, /\[documento\]/);
    assert.match(messages[0].text, /\[email\]/);
    assert.ok(!/123\.456\.789-09|ana@exemplo\.com|91234-5678/.test(all), all);
  }, { script: [say('Não guardo documentos nem contatos. Para as suas finanças, não preciso deles.')] });
});

test('conversa recente: desligar a memória, apagá-la ou desativar a IA esvazia o que o aplicativo lê', async () => {
  await withApi(async ({ history, login, say: whatsapp }) => {
    const { token } = await login(ana);

    await whatsapp(ana, 'gastei 30 no mercado');
    assert.equal((await history(token)).messages.length, 2);

    await whatsapp(ana, 'apagar memória');
    assert.deepEqual(await history(token), EMPTY);

    await whatsapp(ana, 'padaria 12');
    assert.equal((await history(token)).messages.length, 2);

    // Com a memória desligada, nada é guardado: o aplicativo é avisado para poder dizer isso.
    await whatsapp(ana, 'desligar memória');
    assert.deepEqual(await history(token), { ...EMPTY, stored: false });
    await whatsapp(ana, 'uber 25');
    assert.deepEqual(await history(token), { ...EMPTY, stored: false });

    await whatsapp(ana, 'ligar memória');
    await whatsapp(ana, 'farmácia 18');
    assert.equal((await history(token)).messages.length, 2);

    await whatsapp(ana, 'desativar IA');
    assert.deepEqual(await history(token), { ...EMPTY, stored: false });
  });
});

test('conversa recente: quem não aceitou a IA não tem conversa guardada, e mensagem antiga sai pelo prazo', async () => {
  await withApi(async ({ clock, history, login, say: whatsapp }) => {
    // O Carlos não aceitou a IA: os comandos funcionam, e nada fica guardado como conversa.
    const { token: carlosToken } = await login(carlos);

    await whatsapp(carlos, 'cinema 60');
    assert.deepEqual(await history(carlosToken), { ...EMPTY, stored: false });

    const { token } = await login(ana);

    await whatsapp(ana, 'gastei 30 no mercado');
    assert.equal((await history(token)).messages.length, 2);

    // Trinta e um dias depois, a mensagem passou do prazo de guarda e não é mais devolvida.
    clock.now = new Date(clock.now.getTime() + 31 * 24 * 60 * 60 * 1000);
    assert.deepEqual(await history((await login(ana)).token), EMPTY);
  });
});
