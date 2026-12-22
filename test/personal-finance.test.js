'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createAiGateway } = require('../src/ai/ai-gateway');
const { createAiProviderRouter } = require('../src/ai/ai-provider-router');
const { createOllamaClient } = require('../src/ai/ollama-client');
const { runWithContext } = require('../src/ai/request-context');
const { calculatePayroll2026, payrollReply } = require('../src/bot/payroll-service');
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
