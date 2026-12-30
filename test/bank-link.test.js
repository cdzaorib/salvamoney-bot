'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { registerBankRoutes } = require('../src/bank-routes');
const { parseBankCommand } = require('../src/bot/bank-link-service');
const { ALL_FEATURES, USERS, createHarness } = require('./helpers/assistant-harness');
const { BANK, CARD, connectedEnv, fakePluggy, fromBank, onCard } = require('./helpers/fake-pluggy');

const { ana, bia, carlos } = USERS;
const NUBANK = 'aaaaaaaa-0000-4000-8000-000000000001';
const INTER = 'aaaaaaaa-0000-4000-8000-000000000002';
const MOVEMENTS = [onCard('a', 'PADARIA', 18.5, '2026-12-20'), fromBank('b', 'PIX RECEBIDO', 300, '2026-12-21')];

function setup({ configOverrides = {}, env = {}, features = ALL_FEATURES, ...world } = {}) {
  const state = {
    accounts: [{ ...CARD, itemId: NUBANK }, { ...BANK, itemId: NUBANK }], items: {}, pages: [MOVEMENTS], ...world,
  };
  const fake = fakePluggy(state);
  const harness = createHarness({
    configOverrides: {
      panelUrl: 'https://salva.example', pluggy: { clientId: 'app-exemplo', clientSecret: 'chave-exemplo', includeSandbox: true }, ...configOverrides,
    },
    env, features, fetchImpl: fake.fetchImpl, now: new Date('2026-12-22T15:00:00.000Z'),
  });
  const tokenIn = (text) => text.match(/https:\/\/salva\.example\/banco\/conectar#([\w-]{43})/)?.[1];
  const askLink = async (user) => {
    const reply = await harness.say(user, 'conectar banco');

    return tokenIn(reply) || tokenIn(await harness.say(user, 'sim'));
  };
  // O que a página faz: abre a tela do banco e registra a conexão que nasceu dela.
  const connect = async (user, id = NUBANK, name = 'Nubank') => {
    const token = await askLink(user);

    await harness.service.bankLink.openLink(token);
    state.items[id] = { clientUserId: fake.calls.findLast(({ pathname }) => pathname === '/connect_token').body.options.clientUserId, connector: { name } };

    return await harness.service.bankLink.registerItem(token, id);
  };

  return { ...harness, askLink, calls: fake.calls, connect, world: state };
}

test('reconhece os pedidos sobre o banco sem confundir com gastos', () => {
  for (const [text, action] of [
    ['conectar banco', 'connect'], ['quero conectar meu banco', 'connect'], ['conectar mais um banco', 'connect'], ['é seguro conectar meu banco?', 'info'],
    ['como funciona conectar banco', 'info'], ['meus bancos', 'list'], ['saldo bancário', 'balance'], ['quanto tenho na conta?', 'balance'],
    ['extrato bancário', 'statement'], ['extrato', 'statement'], ['reconectar banco', 'renew'], ['desconectar banco 2', 'disconnect'],
  ]) {
    assert.equal(parseBankCommand(text)?.action, action, text);
  }

  for (const text of ['tarifa do banco 30', 'conciliar banco', 'gastos do banco', 'saldo 3000', 'banco 50', 'remover 50 do banco']) {
    assert.equal(parseBankCommand(text), null, text);
  }
});

test('conectar pede o aceite, manda um link só da pessoa e avisa quando termina', async () => {
  const chat = setup();
  const notice = await chat.say(ana, 'conectar banco');

  assert.match(notice, /A senha é digitada na tela segura do Pluggy/);
  assert.match(notice, /Responda \*SIM\* ou \*NÃO\*/);
  assert.equal(chat.calls.length, 0);
  assert.match(await chat.say(ana, 'não'), /não conectei nada/);

  assert.deepEqual(await chat.connect(ana), { banco: 'Nubank' });
  assert.match(chat.takeSent().at(-1).message, /\*Nubank\* conectado ✅/);
  assert.match(await chat.say(ana, 'meus bancos'), /1\. Nubank/);

  // O Pluggy recebe um código qualquer: nem telefone, nem tag, nem nome.
  const { clientUserId } = chat.calls.find(({ pathname }) => pathname === '/connect_token').body.options;

  assert.match(clientUserId, /^[a-f0-9]{40}$/);
  assert.doesNotMatch(JSON.stringify(chat.calls.map(({ body, query }) => [body, query])), /5511911111111|111111|Ana/);
});

test('depois de conectado, saldo, extrato e conciliação usam o banco da pessoa', async () => {
  const chat = setup();

  await chat.connect(ana);
  assert.match(await chat.say(ana, 'saldo bancário'), /💰 Conta.*R\$ 1\.250,50/);

  const statement = await chat.say(ana, 'extrato bancário');

  assert.match(statement, /21\/12 · \+R\$ 300,00 · /);
  assert.match(statement, /20\/12 · −R\$ 18,50 · /);
  assert.match(await chat.say(ana, 'conciliar banco'), /18,50/);
  assert.match(await chat.say(ana, 'sim'), /✅/);
  assert.match(JSON.stringify(chat.userValue(ana, 'gastos')), /18\.5/);

  // Outra pessoa não vê nada, nem entrando com a tag da Ana em outro número.
  assert.match(await chat.say(bia, 'saldo bancário'), /ainda não tem banco conectado/);
  chat.sessions[carlos.phone] = { group: 'SALVAMONEY', tag: ana.tag, user: ana.tag };

  for (const text of ['saldo bancário', 'extrato bancário', 'meus bancos', 'conectar banco']) {
    assert.match(await chat.say(carlos, text), /só aparecem no WhatsApp que fez a conexão/, text);
  }

  assert.doesNotMatch(await chat.say(carlos, 'gastos do banco'), /18,50|1\.250/);
});

test('o link vale uma vez, por pouco tempo, e só o último funciona', async () => {
  const chat = setup();
  const first = await chat.askLink(ana);
  const second = await chat.askLink(ana);
  const { bankLink } = chat.service;

  assert.notEqual(first, second);
  assert.equal((await bankLink.openLink(first)).status, 410);
  assert.equal((await bankLink.openLink(second)).accessToken, 'autorizacao-da-tela');
  // O segredo não fica guardado: só o resumo dele.
  assert.doesNotMatch(JSON.stringify(chat.firebase.getValue('')), new RegExp(second));

  chat.clock.now = new Date(chat.clock.now.getTime() + 31 * 60000);
  assert.equal((await bankLink.openLink(second)).status, 410);

  await chat.connect(ana);

  for (const token of [first, second, 'x', null, undefined, { a: 1 }]) {
    assert.equal((await bankLink.registerItem(token, NUBANK)).status, 410);
  }
});

test('ninguém registra a conexão de outra pessoa', async () => {
  const chat = setup();

  await chat.connect(ana);

  const token = await chat.askLink(bia);
  const { bankLink } = chat.service;

  assert.equal((await bankLink.registerItem(token, NUBANK)).status, 403);
  assert.equal((await bankLink.registerItem(token, '../accounts')).status, 400);

  // Conexão sem dono declarado também não serve.
  chat.world.items[INTER] = { connector: { name: 'Inter' } };
  assert.equal((await bankLink.registerItem(token, INTER)).status, 403);
  assert.match(await chat.say(bia, 'meus bancos'), /ainda não tem banco conectado/);
});

test('reconectar só renova o banco escolhido', async () => {
  const chat = setup();

  await chat.connect(ana);
  await chat.connect(ana, INTER, 'Inter');
  assert.match(await chat.say(ana, 'reconectar banco'), /1\. Nubank\n2\. Inter/);

  const token = (await chat.say(ana, 'reconectar banco 2')).match(/#([\w-]{43})/)[1];

  assert.equal((await chat.service.bankLink.openLink(token)).updateItem, INTER);
  assert.equal(chat.calls.at(-1).body.itemId, INTER);
  assert.equal((await chat.service.bankLink.registerItem(token, NUBANK)).status, 400);
  assert.deepEqual(await chat.service.bankLink.registerItem(token, INTER), { banco: 'Inter' });
});

test('desconectar encerra no Pluggy, mantém as compras lançadas e tenta de novo se ele falhar', async () => {
  const chat = setup();

  await chat.connect(ana);
  await chat.say(ana, 'conciliar banco');
  await chat.say(ana, 'sim');
  assert.match(await chat.say(ana, 'desconectar banco'), /Desconectar \*Nubank\*\?/);
  assert.match(await chat.say(ana, 'não'), /continua conectado/);

  chat.world.fail = (pathname) => pathname === `/items/${NUBANK}`;
  await chat.say(ana, 'desconectar banco');
  assert.match(await chat.say(ana, 'sim'), /vou repetir o encerramento/);
  assert.match(await chat.say(ana, 'saldo bancário'), /ainda não tem banco conectado/);
  assert.match(JSON.stringify(chat.userValue(ana, 'gastos')), /18\.5/);

  // A atividade da conta mostra a conexão (feita na página) e a desconexão (pedida na conversa).
  assert.deepEqual(Object.values(chat.userValue(ana, 'auditoria') || {}).filter(Boolean).map(({ canal, detalhe, tipo }) => [tipo, canal, detalhe]), [
    ['banco_conectado', 'web', 'Nubank'], ['banco_desconectado', 'whatsapp', 'Nubank'],
  ]);

  await chat.service.bankLink.retryDeletes();
  assert.ok(chat.world.items[NUBANK]);
  chat.world.fail = () => false;
  await chat.service.bankLink.retryDeletes();
  assert.equal(chat.world.items[NUBANK], undefined);
  assert.doesNotMatch(JSON.stringify(chat.firebase.getValue('pluggyPendingDeletes') || {}), /criadoEm/);
});

test('apagar os dados também encerra a conexão com o banco', async () => {
  const chat = setup();

  await chat.connect(ana);
  assert.match(await chat.say(ana, 'ver meus dados'), /Bancos conectados: 1/);
  await chat.say(ana, 'apagar meus dados');
  await chat.say(ana, 'APAGAR MEUS DADOS 111111');
  assert.equal(chat.world.items[NUBANK], undefined);
  assert.equal(chat.userValue(ana, 'bancos') ?? null, null);
});

test('quem já usa o Meu Pluggy segue igual, e sem configuração o bot avisa', async () => {
  const owner = setup({ accounts: [CARD, BANK], env: connectedEnv(ana) });

  assert.match(await owner.say(ana, 'conectar banco'), /já está ligado pelo Meu Pluggy/);
  assert.match(await owner.say(ana, 'saldo bancário'), /1\.250,50/);

  for (const configOverrides of [{ panelUrl: '' }, { pluggy: {} }]) {
    assert.match(await setup({ configOverrides }).say(ana, 'conectar banco'), /ainda não está pronta/);
  }

  const off = setup({ features: { ...ALL_FEATURES, bankLink: false } });

  assert.doesNotMatch(await off.say(ana, 'conectar banco'), /salva\.example|SIM/);
});

test('rotas: a página não tem dado nenhum e as chaves nunca saem do servidor', async (t) => {
  const chat = setup();
  const app = express();

  app.use(express.json());
  registerBankRoutes({ app, bankLink: chat.service.bankLink, logger: { error() {} }, scriptUrl: 'https://cdn.pluggy.ai/x.js' });

  const server = app.listen(0);

  t.after(() => server.close());

  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => {
    const response = await fetch(base + path, { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, method: 'POST' });

    return { data: await response.json(), status: response.status };
  };
  const page = await fetch(`${base}/banco/conectar`);

  assert.match(page.headers.get('content-security-policy'), /script-src 'nonce-[^']+' https:\/\/cdn\.pluggy\.ai;/);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.doesNotMatch(await page.text(), /app-exemplo|chave-exemplo|Ana/);

  const token = await chat.askLink(ana);
  const opened = await post('/api/banco/abrir', { token });

  assert.deepEqual(opened, { data: { accessToken: 'autorizacao-da-tela', includeSandbox: true, mode: 'widget', updateItem: null }, status: 200 });
  assert.deepEqual(await post('/api/banco/abrir', {}), { data: { error: 'link_invalido' }, status: 410 });

  chat.world.fail = () => true;
  assert.deepEqual(await post('/api/banco/abrir', { token }), { data: { error: 'indisponivel' }, status: 502 });
});
