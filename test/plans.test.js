'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const { createAiMetrics } = require('../src/ai/ai-metrics');
const { DUPLICATE_MESSAGE_REPLY } = require('../src/bot-service');
const { planSettingsProblem } = require('../src/config');
const { registerAdminRoutes } = require('../src/platform/admin-routes');
const { registerApiRoutes } = require('../src/platform/api-routes');
const { createEntitlements } = require('../src/platform/entitlements');
const { createMetrics } = require('../src/platform/metrics');
const { DEFAULT_PLANS, ENFORCED, resolvePlans } = require('../src/platform/plans');
const { call, consented, createAgentHarness, say } = require('./helpers/agent-harness');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { followsGuide } = require('./helpers/contract');
const { createFakeFirebase } = require('./helpers/fake-firebase');
const { DATABASE_URL, createSchema } = require('./helpers/pg-schema');

// Planos, limites de uso e métricas do operador. Nada aqui cobra ninguém: os planos são hipóteses
// de produto, ficam desligados por padrão e só mudam por um pedido do operador.

const { ana, carlos } = USERS;
const ADMIN = 'senha-do-operador-com-mais-de-32-caracteres';
const PLANS_ON = { plans: { defaultPlan: 'gratis', enabled: true, json: '' } };
const spent = (user, date, desc, value, cat = 'Alimentação') => ({ cat, createdAt: `${date}T12:00:00.000Z`, date, desc, user: user.tag, value });
const tokenIn = (text) => String(text?.message || text).match(/https:\/\/salva\.example\/banco\/conectar#([\w-]{43})/)?.[1];

function seed() {
  return baseSeed({
    [ana.tag]: { gastos: { '2026_8': { s1: spent(ana, '2026-09-10', 'mercado secreto da ana', 312.45) } }, perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 4500 } },
    [carlos.tag]: { gastos: { '2026_8': { c1: spent(carlos, '2026-09-11', 'segredo do carlos', 999.99) } } },
  });
}

function entitlementsOn(options = {}) {
  const firebase = createFakeFirebase(seed());
  const clock = { now: new Date('2026-09-25T15:00:00.000Z') };
  const audited = [];
  const entitlements = createEntitlements({
    audit: { record: async (...args) => audited.push(args) }, db: {}, enabled: true, firebaseOps: firebase.ops, now: () => clock.now, pepper: 'segredo', ...options,
  });

  return { audited, clock, entitlements, firebase };
}

// O servidor de verdade em uma porta livre: a API do aplicativo e as rotas do operador.
async function withServer(work, { adminToken = ADMIN, config = PLANS_ON, harnessOptions = {}, limits = {} } = {}) {
  const harness = createHarness({ configOverrides: config, features: { ...ALL_FEATURES, appApi: true }, seed: seed(), ...harnessOptions });
  const app = express();

  registerApiRoutes({ app, botService: harness.service, config: { features: { appApi: true } }, duplicateReply: DUPLICATE_MESSAGE_REPLY, logger: { error() {} }, now: () => harness.clock.now });

  const mounted = registerAdminRoutes({ app, botService: harness.service, limits, logger: { error() {} }, now: () => harness.clock.now, token: adminToken });
  const server = app.listen(0, '127.0.0.1');

  await once(server, 'listening');

  const request = async (path, { body, method = body ? 'POST' : 'GET', token } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      body: body && JSON.stringify(body),
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      method,
    });
    const text = await response.text();
    const json = /json/.test(response.headers.get('content-type') || '') ? JSON.parse(text) : null;

    if (path.startsWith('/api/v1/')) {
      followsGuide({ body, json, method, path: path.slice('/api/v1'.length), status: response.status });
    }

    return { headers: response.headers, json, status: response.status, text };
  };
  const login = async (user) => {
    const { json: pairing } = await request('/api/v1/auth/pairing', { body: { device: 'Aparelho de Teste' } });

    await harness.say(user, pairing.code);
    await harness.say(user, 'sim');

    return (await request('/api/v1/auth/pairing/claim', { body: { id: pairing.id, secret: pairing.secret } })).json.token;
  };
  const admin = (path, options = {}) => request(`/api/admin${path}`, { token: ADMIN, ...options });

  try {
    await work({ ...harness, admin, login, mounted, request });
  } finally {
    server.close();
  }
}

test('catálogo: três planos, e só entram limites que o servidor aplica de verdade', () => {
  const { plans } = resolvePlans('');

  assert.deepEqual(Object.keys(plans), ['gratis', 'plus', 'premium']);
  assert.deepEqual(Object.values(plans).map(({ precoCentavos }) => precoCentavos), [0, 1990, 3990]);
  Object.values(plans).forEach(({ limites }) => assert.deepEqual(Object.keys(limites).sort(), [...ENFORCED].sort()));
  // Conexão com banco custa por conexão: só o plano mais caro a inclui, e uma só.
  assert.deepEqual(Object.values(plans).map(({ limites }) => limites.bancos), [0, 0, 1]);
  assert.notEqual(plans, DEFAULT_PLANS, 'o catálogo padrão não é alterado por quem o lê');
});

test('catálogo: ajustes por configuração são validados, e um erro de digitação não vira plano sem limite', () => {
  const adjusted = resolvePlans('{"plus":{"precoCentavos":2490,"limites":{"bancos":1,"ia":{"dailyCalls":500}}}}').plans;

  assert.equal(adjusted.plus.precoCentavos, 2490);
  assert.deepEqual(adjusted.plus.limites, { bancos: 1, exportacoesPorMes: 30, ia: { dailyCalls: 500, dailyTokens: 400000, monthlyBrl: 6 } });
  assert.deepEqual(adjusted.gratis, DEFAULT_PLANS.gratis, 'os outros planos não mudam');
  assert.equal(DEFAULT_PLANS.plus.precoCentavos, 1990);

  assert.match(resolvePlans('{não é json').error, /não é um JSON válido/);
  assert.match(resolvePlans('[]').error, /deve ser um objeto/);
  assert.match(resolvePlans('{"ouro":{"precoCentavos":1}}').error, /plano desconhecido "ouro"/);
  assert.match(resolvePlans('{"plus":{"limites":{"bancoz":2}}}').error, /campo desconhecido em "plus": bancoz/);
  assert.match(resolvePlans('{"plus":{"limites":{"ia":{"callsPerDay":2}}}}').error, /campo desconhecido em "plus": callsPerDay/);
  assert.match(resolvePlans('{"plus":{"nome":"Outro"}}').error, /campo desconhecido em "plus": nome/);

  for (const bad of ['{"plus":{"precoCentavos":-1}}', '{"plus":{"precoCentavos":19.9}}', '{"plus":{"limites":{"bancos":99}}}', '{"plus":{"limites":{"exportacoesPorMes":"muitas"}}}', '{"plus":{"limites":{"ia":{"monthlyBrl":-3}}}}']) {
    assert.match(resolvePlans(bad).error, /valores inválidos em "plus"/, bad);
  }
});

test('configuração: plano padrão desconhecido ou senha de operador curta impedem o servidor de subir', () => {
  const ok = { adminToken: '', plans: { defaultPlan: 'gratis', json: '' } };

  assert.equal(planSettingsProblem(ok), '');
  assert.equal(planSettingsProblem({ ...ok, adminToken: ADMIN }), '');
  assert.match(planSettingsProblem({ ...ok, adminToken: 'curta' }), /ADMIN_TOKEN deve ter pelo menos 32 caracteres/);
  assert.match(planSettingsProblem({ ...ok, plans: { defaultPlan: 'ouro', json: '' } }), /PLANS_DEFAULT deve ser um destes: gratis, plus, premium/);
  assert.match(planSettingsProblem({ ...ok, plans: { defaultPlan: 'gratis', json: '{' } }), /PLANS_JSON/);
});

test('planos desligados (o padrão): nada é limitado por plano e nada é gravado', async () => {
  const firebase = createFakeFirebase(seed());
  const entitlements = createEntitlements({ db: {}, firebaseOps: firebase.ops });
  const before = JSON.stringify(firebase.getValue(''));

  assert.equal(entitlements.enabled, false);
  assert.equal(await entitlements.planOf(ana.tag), null);
  assert.equal(await entitlements.aiLimitsFor(ana.tag), null);
  assert.equal(await entitlements.bankLimitFor(ana.tag), null);

  for (let index = 0; index < 50; index += 1) {
    assert.deepEqual(await entitlements.consume(ana.tag, 'exportacoesPorMes'), { allowed: true });
  }

  assert.deepEqual(await entitlements.view(ana.tag), { enabled: false, limits: null, plan: null, usage: null });
  assert.equal(JSON.stringify(firebase.getValue('')), before);
});

test('planos ligados: conta sem plano cai no padrão, e a troca só acontece em conta e plano que existem', async () => {
  const { audited, entitlements, firebase } = entitlementsOn();

  assert.deepEqual(await entitlements.planOf(ana.tag), { desde: null, id: 'gratis', limites: DEFAULT_PLANS.gratis.limites, nome: 'Grátis', precoCentavos: 0 });
  assert.deepEqual(await entitlements.setPlan(ana.tag, 'ouro'), { error: 'plano_desconhecido' });
  assert.deepEqual(await entitlements.setPlan('999999', 'plus'), { error: 'conta_desconhecida' });
  assert.deepEqual(await entitlements.setPlan('', 'plus'), { error: 'conta_desconhecida' });
  assert.equal(audited.length, 0);

  assert.deepEqual(await entitlements.setPlan(ana.tag, 'plus'), { plan: { id: 'plus', nome: 'Plus', precoCentavos: 1990 } });
  assert.deepEqual(firebase.getValue(`grupos/SALVAMONEY/usuarios/${ana.tag}/plano`), { desde: '2026-09-25T15:00:00.000Z', id: 'plus', origem: 'operador' });
  assert.deepEqual(audited, [[ana.tag, 'plano_alterado', { canal: 'operador', detalhe: 'Plus' }]]);
  assert.equal((await entitlements.planOf(ana.tag)).id, 'plus');
  assert.equal((await entitlements.planOf(carlos.tag)).id, 'gratis', 'a troca vale só para a conta escolhida');
  assert.deepEqual(await entitlements.aiLimitsFor(ana.tag), { dailyCalls: 300, dailyTokens: 400000, monthlyBrl: 6 });
  assert.deepEqual(await entitlements.bankLimitFor(ana.tag), { max: 0, plano: 'Plus' });
});

test('planos ligados: um plano gravado que saiu do catálogo vale como o padrão, nunca como plano sem limite', async () => {
  const { entitlements, firebase } = entitlementsOn();

  await firebase.ops.update(firebase.ops.ref({}, `grupos/SALVAMONEY/usuarios/${ana.tag}`), { plano: { desde: '2026-01-01T00:00:00.000Z', id: 'vitalicio' } });

  assert.equal((await entitlements.planOf(ana.tag)).id, 'gratis');
  assert.equal((await createEntitlements({ db: {}, defaultPlan: 'inexistente', enabled: true, firebaseOps: firebase.ops }).planOf(carlos.tag)).id, 'gratis');
});

test('cota mensal: conta exatamente até o limite, mesmo com pedidos ao mesmo tempo, e zera no mês seguinte', async () => {
  const { clock, entitlements, firebase } = entitlementsOn();
  const results = await Promise.all(Array.from({ length: 6 }, () => entitlements.consume(ana.tag, 'exportacoesPorMes')));

  assert.equal(results.filter(({ allowed }) => allowed).length, 2, 'o plano Grátis inclui duas exportações');
  assert.deepEqual(results.find(({ allowed }) => !allowed), { allowed: false, limit: 2, plano: 'Grátis', used: 2 });
  assert.equal(firebase.getValue(`grupos/SALVAMONEY/usuarios/${ana.tag}/usoPlano/2026-09/exportacoes`), 2);
  assert.deepEqual(await entitlements.consume(carlos.tag, 'exportacoesPorMes'), { allowed: true, limit: 2, used: 1 }, 'a cota é de cada conta');
  assert.deepEqual(await entitlements.consume(ana.tag, 'medidor_que_nao_existe'), { allowed: true });

  clock.now = new Date('2026-10-01T03:30:00.000Z');
  assert.deepEqual(await entitlements.consume(ana.tag, 'exportacoesPorMes'), { allowed: true, limit: 2, used: 1 });

  // Contadores antigos somem sozinhos.
  clock.now = new Date('2027-03-10T15:00:00.000Z');
  await entitlements.consume(ana.tag, 'exportacoesPorMes');
  clock.now = new Date('2027-07-10T15:00:00.000Z');
  await entitlements.consume(ana.tag, 'exportacoesPorMes');
  assert.ok(!firebase.getValue(`grupos/SALVAMONEY/usuarios/${ana.tag}/usoPlano/2027-03`));
});

test('aplicativo: mostra o plano, os limites e o uso; a exportação para no limite e volta quando o plano muda', async () => {
  await withServer(async ({ admin, login, request }) => {
    const token = await login(ana);
    const plan = async () => (await request('/api/v1/plan', { token })).json;
    const exportCsv = () => request('/api/v1/expenses/export?month=2026-09', { token });

    assert.deepEqual(await plan(), {
      enabled: true,
      limits: { aiCallsPerDay: 40, banks: 0, exportsPerMonth: 2 },
      plan: { id: 'gratis', name: 'Grátis', priceCents: 0, since: null },
      usage: { exportsThisMonth: 0, month: '2026-09' },
    });
    assert.equal((await exportCsv()).status, 200);
    assert.equal((await exportCsv()).status, 200);

    const blocked = await exportCsv();

    assert.equal(blocked.status, 403);
    assert.deepEqual(blocked.json, { error: { code: 'plan_limit', message: 'Você chegou ao limite do seu plano neste mês.' }, limit: 2, plan: 'Grátis', used: 2 });
    assert.doesNotMatch(blocked.text, /mercado secreto/, 'pedido recusado não entrega arquivo');
    assert.equal((await plan()).usage.exportsThisMonth, 2);

    const activity = async () => (await request('/api/v1/activity', { token })).json.events.map(({ channel, detail, type }) => [type, channel, detail]);

    assert.equal((await activity()).filter(([type]) => type === 'dados_exportados').length, 2, 'só o que foi entregue entra na atividade');
    assert.equal((await request('/api/v1/expenses?month=2026-09', { token })).status, 200, 'ver os gastos na tela não tem cota');

    // O operador troca o plano pelo número de WhatsApp. A pessoa vê a troca na atividade dela.
    assert.deepEqual((await admin('/accounts/plan', { body: { phone: ana.phone, plan: 'plus' }, method: 'PUT' })).json, { plan: { id: 'plus', nome: 'Plus', precoCentavos: 1990 } });
    assert.deepEqual((await plan()).plan, { id: 'plus', name: 'Plus', priceCents: 1990, since: '2026-09-25T15:00:00.000Z' });
    assert.equal((await exportCsv()).status, 200);
    assert.deepEqual((await activity()).find(([type]) => type === 'plano_alterado'), ['plano_alterado', 'operador', 'Plus']);
  });
});

test('aplicativo: a cópia completa dos dados pelo WhatsApp nunca tem cota de plano', async () => {
  await withServer(async ({ login, request, say: talk, userValue }) => {
    const token = await login(ana);

    await request('/api/v1/expenses/export?month=2026-09', { token });
    await request('/api/v1/expenses/export?month=2026-09', { token });
    assert.equal((await request('/api/v1/expenses/export?month=2026-09', { token })).status, 403);

    const asked = await talk(ana, 'exportar meus dados');

    assert.doesNotMatch(String(asked?.message || asked), /limite do seu plano/);
    assert.equal(userValue(ana, 'usoPlano/2026-09/exportacoes'), 2, 'a cópia completa não gasta a cota');
  });
});

test('aplicativo: com os planos desligados, a rota diz isso e nenhuma cota vale', async () => {
  await withServer(async ({ login, request, userValue }) => {
    const token = await login(ana);

    assert.deepEqual((await request('/api/v1/plan', { token })).json, { enabled: false, limits: null, plan: null, usage: null });

    for (let index = 0; index < 4; index += 1) {
      assert.equal((await request('/api/v1/expenses/export?month=2026-09', { token })).status, 200);
    }

    assert.ok(!userValue(ana, 'usoPlano'));
  }, { config: {} });
});

test('banco: o plano decide quantos bancos NOVOS a conta conecta; os que já existem continuam funcionando', async () => {
  const chat = createHarness({
    configOverrides: { ...PLANS_ON, bank: { provider: 'simulado' }, nodeEnv: 'test', panelUrl: 'https://salva.example' },
    features: ALL_FEATURES, now: new Date('2026-12-22T15:00:00.000Z'), seed: baseSeed(),
  });
  const { bankLink, platform: { entitlements } } = chat.service;
  const askLink = async (user) => tokenIn(await chat.say(user, 'conectar banco')) || tokenIn(await chat.say(user, 'sim'));

  // Grátis e Plus não incluem conexão com banco.
  assert.match(await chat.say(ana, 'conectar banco'), /^A conexão com banco não faz parte do plano \*Grátis\*\./);
  await entitlements.setPlan(ana.tag, 'plus');
  assert.match(await chat.say(ana, 'conectar banco'), /não faz parte do plano \*Plus\*/);
  assert.ok(!chat.userValue(ana, 'bancos/itens'), 'nenhuma conexão nasceu');

  // Premium inclui um banco.
  await entitlements.setPlan(ana.tag, 'premium');

  const token = await askLink(ana);
  const opened = await bankLink.openLink(token);

  assert.deepEqual(await bankLink.registerItem(token, opened.connectionId), { banco: 'Banco de Demonstração' });
  assert.equal(Object.keys(chat.userValue(ana, 'bancos/itens')).length, 1);
  assert.match(await chat.say(ana, 'conectar banco'), /^O plano \*Premium\* inclui 1 banco\(s\) conectado\(s\), e você já tem 1\. Para trocar: \*desconectar banco\*/);

  // O plano caiu: nada é cortado. O banco conectado continua sendo lido e pode ser desconectado.
  await entitlements.setPlan(ana.tag, 'gratis');
  assert.match(await chat.say(ana, 'saldo bancário'), /Dados de demonstração/);
  assert.match(await chat.say(ana, 'reconectar banco'), /salva\.example\/banco\/conectar#|Posso mandar o link/, 'renovar a autorização do banco que já existe não conta como banco novo');
  assert.match(await chat.say(ana, 'conectar banco'), /não faz parte do plano \*Grátis\*/);
});

test('banco: o limite vale de novo na hora de registrar, mesmo com um link criado antes de o plano mudar', async () => {
  const chat = createHarness({
    configOverrides: { ...PLANS_ON, bank: { provider: 'simulado' }, nodeEnv: 'test', panelUrl: 'https://salva.example', plans: { defaultPlan: 'premium', enabled: true, json: '' } },
    features: ALL_FEATURES, now: new Date('2026-12-22T15:00:00.000Z'), seed: baseSeed(),
  });
  const { bankLink, platform: { entitlements } } = chat.service;
  const token = tokenIn(await chat.say(ana, 'conectar banco')) || tokenIn(await chat.say(ana, 'sim'));
  const opened = await bankLink.openLink(token);

  await entitlements.setPlan(ana.tag, 'gratis');
  assert.deepEqual(await bankLink.registerItem(token, opened.connectionId), { error: 'limite', status: 409 });
  assert.ok(!chat.userValue(ana, 'bancos/itens'));
});

test('banco: com os planos desligados vale o limite técnico de sempre', async () => {
  const chat = createHarness({ configOverrides: { bank: { provider: 'simulado' }, nodeEnv: 'test', panelUrl: 'https://salva.example' }, features: ALL_FEATURES, seed: baseSeed() });

  assert.match(await chat.say(ana, 'conectar banco'), /banco de demonstração/i);
});

test('IA: o teto de uso de cada conta é o do plano dela, e mudar o plano muda o teto na hora', async () => {
  const harness = createAgentHarness({
    config: { plans: { defaultPlan: 'gratis', enabled: true, json: '{"gratis":{"limites":{"ia":{"dailyCalls":2}}}}' } },
    script: [say('Oi!'), say('Tudo certo por aqui.'), say('Voltei.'), call('panorama'), say('Sem renda cadastrada, não sei dizer.')],
    seed: consented(),
  });

  assert.equal(await harness.say(ana, 'opa, tudo certo?'), 'Oi!');
  assert.equal(await harness.say(ana, 'e você, como vai?'), 'Tudo certo por aqui.');
  assert.match(await harness.say(ana, 'me conta uma coisa'), /^Por hoje a conversa livre chegou ao limite de uso\. Ela volta amanhã\./);
  assert.equal(harness.model.requests.length, 2, 'no limite, o modelo não é chamado');
  assert.match(await harness.say(ana, 'gastei 12 no café'), /\*café\* — R\$ 12,00/, 'anotar gasto não depende do plano');

  await harness.service.platform.entitlements.setPlan(ana.tag, 'plus');
  assert.equal(await harness.say(ana, 'me conta uma coisa'), 'Voltei.');
  assert.equal(await harness.say(ana, 'quanto sobra pra mim no fim do mês?'), 'Sem renda cadastrada, não sei dizer.');
  harness.assertScriptDone();
  // Quatro respostas escritas pela IA, e o aviso de limite não conta como uma.
  assert.equal((await harness.service.platform.metrics.summary({ days: 1 })).totais.respostasIa, 4);
});

test('métricas: só contagens por dia, a mesma conta conta uma vez, e nada identifica uma pessoa', async () => {
  const firebase = createFakeFirebase({});
  const clock = { now: new Date('2026-09-25T15:00:00.000Z') };
  const metrics = createMetrics({ db: {}, firebaseOps: firebase.ops, now: () => clock.now, pepper: 'segredo' });

  metrics.bump('mensagens');
  metrics.bump('mensagens', 2);
  metrics.bump('respostasIa');
  metrics.bump('contador_inventado', 5);
  metrics.bump('mensagens', -3);
  metrics.bump('mensagens', 1.5);
  metrics.seen(ana.tag);
  metrics.seen(ana.tag);
  metrics.seen(carlos.tag);
  metrics.seen('');
  assert.equal(firebase.getValue('sistema/metricas'), undefined, 'nada vai para o banco de dados antes da gravação em lote');
  await metrics.flush();

  clock.now = new Date('2026-09-26T15:00:00.000Z');
  metrics.bump('mensagens');
  metrics.bump('importacoes');
  metrics.seen(ana.tag);

  assert.deepEqual(await metrics.summary({ days: 7 }), {
    dias: [
      { contasAtivas: 2, contasNovas: 0, dia: '2026-09-25', exportacoes: 0, importacoes: 0, mensagens: 3, respostasIa: 1 },
      { contasAtivas: 1, contasNovas: 0, dia: '2026-09-26', exportacoes: 0, importacoes: 1, mensagens: 1, respostasIa: 0 },
    ],
    periodo: { ate: '2026-09-26', de: '2026-09-20', dias: 7 },
    totais: { contasAtivas: 2, contasNovas: 0, exportacoes: 0, importacoes: 1, mensagens: 4, respostasIa: 1 },
  });
  assert.equal((await metrics.summary({ days: 1 })).dias.length, 1);

  const stored = JSON.stringify(firebase.getValue('sistema/metricas'));

  assert.ok(!stored.includes(ana.tag) && !stored.includes(carlos.tag) && !stored.includes(ana.phone), 'a conta vira um resumo irreversível');
  assert.deepEqual(Object.keys(firebase.getValue('sistema/metricas')).sort(), ['ativos', 'dias']);

  // Outro segredo do servidor dá outro resumo: quem só tem o banco de dados não refaz a conta.
  const other = createMetrics({ db: {}, firebaseOps: createFakeFirebase({}).ops, now: () => clock.now, pepper: 'outro' });
  const mine = Object.keys(firebase.getValue('sistema/metricas/ativos/2026-09-26'))[0];

  other.seen(ana.tag);
  assert.match(mine, /^[0-9a-f]{24}$/);
});

test('métricas: dias antigos somem, e uma falha de gravação não derruba nada nem perde a contagem', async () => {
  const firebase = createFakeFirebase({ sistema: { metricas: { ativos: { '2026-01-01': { abc: 1 } }, dias: { '2026-01-01': { mensagens: 9 }, '2026-09-01': { mensagens: 4 } } } } });
  const clock = { now: new Date('2026-09-25T15:00:00.000Z') };
  let broken = true;
  const ops = { ...firebase.ops, transaction: async (...args) => { if (broken) { throw new Error('banco fora do ar'); } return await firebase.ops.transaction(...args); } };
  const warnings = [];
  const metrics = createMetrics({ db: {}, firebaseOps: ops, logger: { warn: (text) => warnings.push(text) }, now: () => clock.now });

  metrics.bump('mensagens', 2);
  await metrics.flush();
  assert.deepEqual(warnings, ['[metricas] falha ao gravar as contagens.']);

  broken = false;
  metrics.bump('mensagens');

  const summary = await metrics.summary({ days: 90 });

  assert.equal(summary.totais.mensagens, 7, 'as 2 que falharam, a nova e as 4 de setembro');
  assert.ok(!firebase.getValue('sistema/metricas/dias/2026-01-01'), 'mais de 90 dias: apagado');
  assert.ok(!firebase.getValue('sistema/metricas/ativos/2026-01-01'));
});

test('métricas: o bot conta mensagem, conta ativa, importação, exportação e conta nova, sem guardar conteúdo', async () => {
  await withServer(async ({ admin, firebase, login, request, say: talk }) => {
    const token = await login(ana);

    await talk(ana, 'gastei 30 no mercado secreto');
    await talk(carlos, 'quanto gastei?');
    await talk(ana, 'prévia fatura\ndata;descricao;valor\n20/09/2026;LOJA SECRETA;45,00');
    await talk(ana, 'sim');
    await request('/api/v1/expenses/export?month=2026-09', { token });

    // Um número novo cria a conta dele: conta nova e conta ativa no mesmo dia.
    for (const text of ['oi', 'sim', 'Dani']) {
      await talk({ phone: '5511977776666' }, text);
    }

    const { json } = await admin('/metrics?days=7');
    const [today] = json.metricas.dias;

    assert.deepEqual(today, { contasAtivas: 3, contasNovas: 1, dia: '2026-09-25', exportacoes: 1, importacoes: 1, mensagens: 9, respostasIa: 0 });
    assert.deepEqual(json.metricas.totais, { contasAtivas: 3, contasNovas: 1, exportacoes: 1, importacoes: 1, mensagens: 9, respostasIa: 0 });
    assert.deepEqual(json.planos.atribuidos, { gratis: 0, plus: 0, premium: 0 });
    assert.equal(json.planos.ligado, true);
    assert.equal(json.ia, null, 'sem controle de custos neste teste');

    // Nada do que o operador lê ou do que fica guardado identifica alguém ou mostra um gasto.
    const everything = `${JSON.stringify(json)}${JSON.stringify(firebase.getValue('sistema/metricas'))}${JSON.stringify(firebase.getValue('sistema/planos') || {})}`;

    for (const secret of [ana.phone, carlos.phone, ana.tag, carlos.tag, 'secret', 'SECRET', 'Ana', 'Carlos', 'Dani', '312.45', '312,45', '999.99', '45,00', '5511977776666', '6666']) {
      assert.ok(!everything.includes(secret), `vazou: ${secret}`);
    }
  });
});

test('operador: sem a senha configurada as rotas não existem; com ela, senha errada não entra e as tentativas têm limite', async () => {
  await withServer(async ({ mounted, request }) => {
    assert.equal(mounted, false);
    assert.equal((await request('/api/admin/metrics', { token: ADMIN })).status, 404);
    assert.equal((await request('/api/admin/accounts/plan', { body: { phone: ana.phone, plan: 'premium' }, method: 'PUT', token: ADMIN })).status, 404);
  }, { adminToken: '' });

  await withServer(async ({ admin, mounted, request, userValue }) => {
    assert.equal(mounted, true);
    assert.equal((await request('/api/admin/metrics')).status, 401);
    assert.equal((await request('/api/admin/metrics', { token: `${ADMIN}x` })).status, 401);
    assert.equal((await request('/api/admin/accounts/plan', { body: { phone: ana.phone, plan: 'premium' }, method: 'PUT', token: 'errada' })).status, 401);
    assert.ok(!userValue(ana, 'plano'), 'pedido sem a senha não muda nada');

    const limited = await request('/api/admin/metrics', { token: 'errada' });

    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);

    const ok = await admin('/metrics');

    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal(ok.headers.get('access-control-allow-origin'), null, 'nenhum site lê estas rotas de dentro do navegador');
  }, { limits: { failures: { max: 3, windowMs: 600000 } } });
});

test('operador: troca o plano pelo número e recebe só o plano de volta; conta ou plano que não existe não muda nada', async () => {
  await withServer(async ({ admin, firebase, userValue }) => {
    const put = (body) => admin('/accounts/plan', { body, method: 'PUT' });
    const done = await put({ phone: `+55 (11) ${ana.phone.slice(4, 9)}-${ana.phone.slice(9)}`, plan: 'premium' });

    assert.equal(done.status, 200);
    assert.deepEqual(done.json, { plan: { id: 'premium', nome: 'Premium', precoCentavos: 3990 } });
    assert.equal(userValue(ana, 'plano/id'), 'premium');
    assert.ok(!userValue(carlos, 'plano'));

    assert.equal((await put({ phone: '5511900000000', plan: 'premium' })).status, 404);
    assert.equal((await put({ phone: ana.phone, plan: 'ouro' })).status, 400);
    assert.equal((await put({ phone: 'abc', plan: 'plus' })).status, 400);
    assert.equal((await put({ plan: 'plus' })).status, 400);
    assert.equal((await put({ phone: ana.phone, tag: carlos.tag, plan: 'plus' })).status, 200, 'o código de outra conta no corpo é ignorado');
    assert.ok(!userValue(carlos, 'plano'));
    assert.equal((await admin('/metrics?days=0')).status, 400);
    assert.equal((await admin('/metrics?days=400')).status, 400);
    assert.equal((await admin('/usuarios')).status, 404, 'não há rota que liste contas ou gastos');
    assert.equal((await admin('/accounts/plan')).status, 404, 'nem que leia o plano de uma conta pelo número');

    const { json: plans } = await admin('/plans');

    assert.deepEqual(plans.atribuidos, { gratis: 0, plus: 1, premium: 0 });
    assert.deepEqual(plans.catalogo.map(({ id, precoCentavos }) => [id, precoCentavos]), [['gratis', 0], ['plus', 1990], ['premium', 3990]]);
    assert.equal(plans.padrao, 'gratis');
    assert.ok(!JSON.stringify(firebase.getValue('sistema/planos')).includes(ana.tag));
  });
});

test('excluir a conta apaga também a marca do plano que o operador tinha dado', async () => {
  const harness = createHarness({ configOverrides: { ...PLANS_ON, webhookToken: 'segredo-do-servidor' }, features: ALL_FEATURES, seed: seed() });
  const { entitlements } = harness.service.platform;

  await entitlements.setPlan(ana.tag, 'premium');
  await entitlements.setPlan(carlos.tag, 'plus');
  assert.deepEqual((await entitlements.overview()).atribuidos, { gratis: 0, plus: 1, premium: 1 });

  const asked = await harness.say(ana, 'apagar meus dados');
  const [phrase] = String(asked?.message || asked).match(/APAGAR MEUS DADOS \d{6}/);

  await harness.say(ana, phrase);
  assert.deepEqual((await entitlements.overview()).atribuidos, { gratis: 0, plus: 1, premium: 0 });
});

test('o servidor de produção passa o teto do plano para o controle de uso de IA', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server.js'), 'utf8');

  assert.match(source, /createUsageLimits\(\{[^}]*limitsFor: async \(tag\) => await botService\.platform\.entitlements\.aiLimitsFor\(tag\)/);
  assert.match(source, /registerAdminRoutes\(\{ app, botService, costTracker, token: config\.adminToken \}\)/);
});

test('o servidor de produção conta as chamadas de IA de texto, áudio e foto, e grava as contagens antes de sair', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server.js'), 'utf8');

  assert.equal(source.match(/metrics: aiMetrics/g).length, 2, 'o gateway e o cliente de áudio e foto');
  assert.match(source, /createBotService\(\{\s*aiGateway,\s*aiMetrics,/);
  assert.match(source, /flushMetrics = \(\) => Promise\.all\(\[botService\.platform\.metrics\.flush\(\), aiMetrics\.flush\(\)\]\)/);
  assert.match(source, /setInterval\(flushMetrics, /);
  assert.match(source, /await flushMetrics\(\);\s*await pool/);
});

test('tela do operador: só existe com a senha configurada, não traz dado nem a senha, e não carrega nada de fora', async () => {
  await withServer(async ({ request }) => {
    assert.equal((await request('/admin')).status, 404);
  }, { adminToken: '' });

  await withServer(async ({ request }) => {
    const first = await request('/admin');
    const second = await request('/admin');
    const [, nonce] = first.headers.get('content-security-policy').match(/script-src 'nonce-([^']+)'/);

    assert.equal(first.status, 200);
    assert.match(first.headers.get('content-type'), /^text\/html/);
    assert.equal(first.headers.get('content-security-policy'), `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    assert.equal(first.headers.get('x-frame-options'), 'DENY');
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.equal(first.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.ok(first.text.includes(`<script nonce="${nonce}">`) && first.text.includes(`<style nonce="${nonce}">`));
    assert.notEqual(second.headers.get('content-security-policy'), first.headers.get('content-security-policy'), 'cada abertura tem o seu código de uso único');

    assert.ok(!first.text.includes(ADMIN), 'a senha não vai dentro da página');
    assert.doesNotMatch(first.text, /https?:\/\//, 'nenhum endereço de fora');
    assert.doesNotMatch(first.text, /localStorage|sessionStorage|document\.cookie|innerHTML/, 'a senha não é guardada e nada entra como HTML');
    assert.doesNotMatch(first.text, /mercado secreto|segredo do carlos|111111|222222/);
  });
});

test('operador: as contagens da IA saem junto das outras, no período pedido, e null quando o servidor não as tem', async (t) => {
  const read = async (aiMetrics) => {
    const app = express();

    registerAdminRoutes({ app, botService: { platform: { ...(aiMetrics ? { aiMetrics } : {}), entitlements: { overview: async () => ({}) }, metrics: { summary: async () => ({}) } } }, token: ADMIN });

    const server = await new Promise((resolve) => { const started = app.listen(0, '127.0.0.1', () => resolve(started)); });

    t.after(() => server.close());

    return await (await fetch(`http://127.0.0.1:${server.address().port}/api/admin/metrics?days=7`, { headers: { Authorization: `Bearer ${ADMIN}` } })).json();
  };
  const metrics = createAiMetrics({ db: {}, firebaseOps: createFakeFirebase({}).ops });

  metrics.attempt({ durationMs: 900, model: 'deepseek', usage: { inputTokens: 10, outputTokens: 5 } });

  const { qualidadeIa } = await read(metrics);

  assert.equal(qualidadeIa.periodo.dias, 7);
  assert.deepEqual(qualidadeIa.modelos.map(({ chamadas, modelo }) => [modelo, chamadas]), [['deepseek', 1]]);
  assert.equal((await read(null)).qualidadeIa, null);
});

// O mesmo comportamento nos dois formatos do PostgreSQL de verdade (só com SALVAMONEY_TEST_DATABASE_URL).
for (const layout of ['linha única', 'documentos']) {
  test(`PostgreSQL (${layout}): plano, cota com pedidos simultâneos e métricas funcionam igual ao banco de teste`, { skip: !DATABASE_URL }, async (t) => {
    const { getFirebaseOps } = require('../src/firebase-db');
    const { createMigrator } = require('../src/db/migrator');
    const { init } = require('../src/db/layout');
    const { createPostgresDb } = require('../src/postgres-db');
    const { createPostgresDocsDb } = require('../src/postgres-docs-db');
    const pool = await createSchema(t);

    await createMigrator({ logger: { log() {}, warn() {} }, pool }).up();

    if (layout === 'documentos') {
      await init(pool, { apply: true });
    } else {
      await pool.query('INSERT INTO salvamoney_rtdb VALUES (1, $1::jsonb)', ['{}']);
    }

    const db = layout === 'documentos' ? createPostgresDocsDb(pool) : createPostgresDb(pool);
    const firebaseOps = getFirebaseOps();
    const clock = { now: new Date('2026-09-25T15:00:00.000Z') };
    const read = async (path) => (await db.ref(path).once('value')).val();

    await db.ref(`grupos/SALVAMONEY/usuarios/${ana.tag}`).set({ nome: 'Ana', tag: ana.tag });
    await db.ref(`grupos/SALVAMONEY/usuarios/${carlos.tag}`).set({ nome: 'Carlos', tag: carlos.tag });

    const entitlements = createEntitlements({ db, enabled: true, firebaseOps, now: () => clock.now, pepper: 'segredo' });
    const results = await Promise.all(Array.from({ length: 6 }, () => entitlements.consume(ana.tag, 'exportacoesPorMes')));

    assert.equal(results.filter(({ allowed }) => allowed).length, 2);
    assert.equal(await read(`grupos/SALVAMONEY/usuarios/${ana.tag}/usoPlano/2026-09/exportacoes`), 2);
    assert.deepEqual(await entitlements.consume(ana.tag, 'exportacoesPorMes'), { allowed: false, limit: 2, plano: 'Grátis', used: 2 });

    assert.deepEqual(await entitlements.setPlan(ana.tag, 'premium'), { plan: { id: 'premium', nome: 'Premium', precoCentavos: 3990 } });
    assert.deepEqual(await entitlements.setPlan('999999', 'premium'), { error: 'conta_desconhecida' });
    assert.equal((await entitlements.planOf(ana.tag)).id, 'premium');
    assert.equal((await entitlements.planOf(carlos.tag)).id, 'gratis');
    assert.deepEqual((await entitlements.overview()).atribuidos, { gratis: 0, plus: 0, premium: 1 });
    assert.deepEqual((await entitlements.view(ana.tag)).usage, { exportsThisMonth: 2, month: '2026-09' });
    assert.equal((await entitlements.consume(ana.tag, 'exportacoesPorMes')).allowed, true, 'o plano novo tem cota maior');

    await firebaseOps.update(firebaseOps.ref(db), entitlements.deletionPaths(ana.tag));
    assert.deepEqual((await entitlements.overview()).atribuidos, { gratis: 0, plus: 0, premium: 0 });

    const metrics = createMetrics({ db, firebaseOps, now: () => clock.now, pepper: 'segredo' });

    metrics.bump('mensagens', 3);
    metrics.bump('importacoes');
    metrics.seen(ana.tag);
    metrics.seen(carlos.tag);
    await metrics.flush();
    metrics.bump('mensagens');
    metrics.seen(ana.tag);

    assert.deepEqual((await metrics.summary({ days: 7 })).totais, { contasAtivas: 2, contasNovas: 0, exportacoes: 0, importacoes: 1, mensagens: 4, respostasIa: 0 });
    assert.ok(!JSON.stringify(await read('sistema')).includes(ana.tag));
  });
}
