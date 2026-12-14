'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createAiGateway } = require('../src/ai/ai-gateway');
const { createAiProviderRouter } = require('../src/ai/ai-provider-router');
const { createOllamaClient } = require('../src/ai/ollama-client');
const { runWithContext } = require('../src/ai/request-context');
const { calculatePayroll2026, payrollReply } = require('../src/bot/payroll-service');
const { createPersonalPluggyService } = require('../src/bot/personal-pluggy-service');
const { createHarness, USERS } = require('./helpers/assistant-harness');

test('2026 CLT salary simulation uses progressive INSS, IRRF reduction, dependents and ceiling', () => {
  assert.deepEqual(calculatePayroll2026(300000), { grossCents: 300000, inssCents: 24860, irrfCents: 0, netCents: 275140 });
  assert.equal(calculatePayroll2026(500000).irrfCents, 0);
  assert.equal(calculatePayroll2026(600000).irrfCents, 38510);
  assert.ok(calculatePayroll2026(900000, 2).irrfCents < calculatePayroll2026(900000).irrfCents);
  assert.equal(calculatePayroll2026(900000).inssCents, calculatePayroll2026(1300000).inssCents);
  assert.match(payrollReply('salário líquido 3.000,00', 2027), /tabela disponível é a de 2026/);
  assert.match(payrollReply('salário líquido 2026 3.000,00', 2027), /2\.751,40/);
});

test('WhatsApp personalizes savings bands and keeps each stock list independent', async () => {
  const { say } = createHarness();
  const { ana, carlos } = USERS;
  await say(ana, 'recebo 3000 todo dia 5');
  assert.match(await say(ana, 'simular economia gastos 2000'), /Boa \(30% da sobra\): R\$ 300,00/);
  assert.match(await say(ana, 'definir faixas de economia 10 17 33'), /Faixas salvas/);
  assert.match(await say(ana, 'simular economia gastos 2000'), /Muito boa \(17% da renda\): R\$ 510,00/);
  assert.match(await say(carlos, 'simular economia gastos 2000'), /Informe sua renda líquida/);
  assert.match(await say(ana, 'acompanhar PETR4'), /PETR4 está na sua lista/);
  assert.match(await say(ana, 'minha lista de ações'), /Acompanhar: PETR4/);
  assert.match(await say(carlos, 'minha lista de ações'), /lista está vazia/);
  assert.match(await say(ana, 'parar de acompanhar PETR4'), /PETR4 removido/);
  assert.match(await say(ana, 'minha lista de ações'), /lista está vazia/);
});

test('Ollama handles structured output and text does not fall back to Groq or DeepSeek', async () => {
  const config = { features: { conversationalAi: true }, groqApiKey: 'test',
    ollama: { baseUrl: 'http://localhost:11434', model: 'qwen3.5:9b' } };
  let calls = 0;
  let unavailable = false;
  const ollamaClient = createOllamaClient({
    config,
    fetchImpl: async (url, { body }) => {
      calls += 1;
      assert.equal(url.pathname, '/api/chat');
      const request = JSON.parse(body);
      assert.equal(request.model, 'qwen3.5:9b');
      assert.equal(request.think, false);
      assert.equal(request.format, 'json');
      assert.doesNotMatch(request.messages[0].content, /123456|example\.com/);
      if (unavailable) return { ok: false, status: 503 };
      return { ok: true, json: async () => ({ message: { content: '{"intent":"help"}' } }) };
    },
  });
  const unexpected = () => assert.fail('provedor legado chamado');
  const groq = { chatCompletion: unexpected, chamarIA: unexpected };
  const gateway = createAiGateway({ config, ollamaClient, groqClient: groq,
    deepseekClient: { isConfigured: () => true, chat: unexpected }, logger: {} });
  const router = createAiProviderRouter({ aiGateway: gateway, config, groq });
  const request = { prompt: 'A tag 123456, email x@example.com', task: 'intent_router', fallback: { intent: 'unknown' } };
  assert.deepEqual(await router.generateJson(request), { intent: 'unknown' });
  assert.equal(calls, 0);

  await runWithContext({ aiConsent: true, tag: '123456' }, async () => {
    assert.deepEqual(await router.generateJson(request), { intent: 'help' });
    unavailable = true;
    assert.deepEqual(await router.generateJson(request), { intent: 'unknown' });
  });
  assert.equal(calls, 2);
});

test('Pluggy matches the sender and the item, paginates results and keeps bank and card figures separate', async () => {
  const phone = '5521999999999';
  const session = { group: 'SALVAMONEY', user: '123456' };
  const calls = [];
  const record = (accountId, id, amount, fields = {}) => ({
    accountId, id, amount, date: '2026-12-01T14:30:00Z', type: 'DEBIT', status: 'POSTED', currencyCode: 'BRL', ...fields,
  });
  const service = createPersonalPluggyService({
    env: { PLUGGY_PERSONAL_CONNECTIONS: JSON.stringify({
      [phone]: { tag: '123456', clientId: 'demo-id', clientSecret: 'demo-secret', itemId: 'demo-item' },
    }) },
    now: () => new Date('2026-12-14T15:00:00Z'),
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      calls.push(parsed);
      const account = parsed.searchParams.get('accountId');
      const providerResponse = {
        '/auth': { apiKey: 'short-lived' },
        '/items/demo-item': { id: 'demo-item', status: 'UPDATED' },
        '/accounts': { results: [
          { id: 'bank', type: 'BANK', itemId: 'demo-item' },
          { id: 'card', type: 'CREDIT', subtype: 'CREDIT_CARD', itemId: 'demo-item' },
          { id: 'other', type: 'BANK', itemId: 'other-item' },
        ] },
        '/v2/transactions': account === 'card'
          ? { results: [record('card', 'c1', 12), record('card', 'cpf', -100, { type: 'CREDIT' })] }
          : parsed.searchParams.has('after')
            ? { results: [record('bank', 'b1', -50), record('bank', 'b2', -25)] }
            : { results: [record('bank', 'b1', -50), record('bank', 'b3', -77, { status: 'PENDING' })],
              next: '?accountId=another-account&after=next-cursor' },
      };
      return { ok: true, json: async () => providerResponse[parsed.pathname] };
    },
  });

  assert.match(await service.process(session, '5521888888888', 'gastos do banco'), /Nenhuma conexão/);
  assert.match(await service.process({ ...session, user: '654321' }, phone, 'gastos do banco'), /Nenhuma conexão/);
  assert.equal(calls.length, 0);
  const reply = await service.process(session, phone, 'gastos do banco');
  assert.match(reply, /Saídas da conta 1: R\$ 75,00/);
  assert.match(reply, /cartão 2: R\$ 12,00/);
  assert.doesNotMatch(reply, /demo-item|short-lived|demo-secret/);
  assert.equal(calls.find((url) => url.searchParams.has('after')).searchParams.get('accountId'), 'bank');
  assert.ok(!calls.some((url) => url.searchParams.get('accountId') === 'other'));
});

test('Pluggy report keeps a working bank visible when another connection needs consent', async () => {
  const phone = '5521999999999';
  const session = { group: 'SALVAMONEY', user: '123456' };
  const calls = [];
  const service = createPersonalPluggyService({
    env: { PLUGGY_PERSONAL_CONNECTIONS: JSON.stringify({
      [phone]: { tag: '123456', clientId: 'id', clientSecret: 'secret', itemIds: ['first', 'second'] },
    }) },
    now: () => new Date('2026-12-14T15:00:00Z'),
    fetchImpl: async (url) => {
      const { pathname, searchParams } = new URL(url);
      calls.push(pathname);
      const data = {
        '/auth': { apiKey: 'temp' },
        '/items/first': { id: 'first', status: 'UPDATED' },
        '/items/second': { id: 'second', status: 'UPDATED', consentExpiresAt: '2026-11-01T14:00:00Z' },
        '/accounts': { results: searchParams.get('itemId') === 'first'
          ? [{ id: 'bank', type: 'BANK', itemId: 'first' }]
          : [] },
        '/v2/transactions': { results: [{
          accountId: 'bank', id: 'a', amount: -60, type: 'DEBIT', status: 'POSTED',
          currencyCode: 'BRL', date: '2026-12-10T00:00:00Z',
        }] },
      };
      return { ok: true, json: async () => data[pathname] };
    },
  });

  const reply = await service.process(session, phone, 'gastos do banco');
  assert.match(reply, /Conexão 1\*\nSaídas da conta 1: R\$ 60,00/);
  assert.match(reply, /Conexão 2\*\nA conexão precisa ser atualizada/);
  assert.equal(calls.filter((path) => path === '/auth').length, 1);
  assert.equal(calls.filter((path) => path === '/accounts').length, 1);
});

test('Pluggy refuses to configure the same connection for two account holders', () => {
  const data = { clientId: 'id', clientSecret: 'secret' };
  const env = { PLUGGY_PERSONAL_CONNECTIONS: JSON.stringify({
    5521999999999: { ...data, tag: '123456', itemIds: ['same'] },
    5521888888888: { ...data, tag: '234567', itemId: 'same' },
  }) };
  assert.throws(() => createPersonalPluggyService({ env }), /Revise os titulares/);
});
