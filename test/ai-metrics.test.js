'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAiGateway } = require('../src/ai/ai-gateway');
const { createAiMetrics, percentile } = require('../src/ai/ai-metrics');
const { createAiProviderRouter } = require('../src/ai/ai-provider-router');
const { createCircuitBreaker } = require('../src/ai/circuit-breaker');
const { createMeteredGroq } = require('../src/ai/metered-groq');
const { errorKind, isTimeout, providerError } = require('../src/ai/providers/provider-error');
const { runWithContext } = require('../src/ai/request-context');
const { createFakeFirebase } = require('./helpers/fake-firebase');

const consented = (fn) => runWithContext({ aiConsent: true, tag: '111111' }, fn);
const ok = (text, usage = { inputTokens: 100, outputTokens: 20 }) => ({ stopReason: 'end', text, toolCalls: [], usage });

function setup({ now = new Date('2026-09-25T15:00:00.000Z'), seed = {} } = {}) {
  const firebase = createFakeFirebase(seed);
  const clock = { now };
  const metrics = createAiMetrics({ db: {}, firebaseOps: firebase.ops, logger: { warn() {} }, now: () => clock.now });

  return { clock, firebase, metrics };
}

function createGateway({ answers, breaker = null, costTracker = null, metrics, usageLimits = null }) {
  const names = Object.keys(answers);

  return createAiGateway({
    anthropicProvider: {
      chat: async ({ model }) => {
        const next = answers[model].shift();

        if (next instanceof Error) throw next;

        return next;
      },
      configured: () => true,
    },
    circuitBreaker: breaker,
    config: { ai: { maxRetries: 1, models: { chat: names.map((name) => `anthropic:${name}@1/5`).join(', ') } }, features: { conversationalAi: true } },
    costTracker,
    logger: { info() {}, warn() {} },
    metrics,
    usageLimits,
  });
}

test('métricas da IA: mediana e pior caso saem das faixas de tempo', () => {
  assert.equal(percentile({}, 0.5), null);
  // Dez chamadas entre 1 e 1,5 s: a metade fica no meio da faixa.
  assert.equal(percentile({ ate1500: 10 }, 0.5), 1250);
  assert.equal(percentile({ ate250: 95, ate8000: 5 }, 0.5), 132);
  assert.equal(percentile({ ate250: 94, ate8000: 6 }, 0.95) > 6000, true);
  assert.equal(percentile({ ate60000: 1 }, 0.95) <= 60000, true);
});

test('métricas da IA: contam tentativas, erros por tipo, descartes, reserva, repetição, tokens e custo, uma gravação por dia', async () => {
  const { firebase, metrics } = setup();
  const gateway = createGateway({
    answers: {
      primeiro: [
        ok('certo', { cachedTokens: 60, inputTokens: 100, outputTokens: 20 }),
        providerError('http_503', { retryable: true, status: 503 }), ok('na segunda'),
        providerError('http_429', { code: 'rate_limit', status: 429 }),
        { ...ok('pela metade'), stopReason: 'length' },
        providerError('timeout', { code: 'timeout' }),
      ],
      segundo: [ok('reserva'), ok('reserva'), providerError('http_401', { code: 'auth', status: 401 })],
    },
    costTracker: { reserve: async () => ({ allowed: true, reservation: {} }), settle: async (_, usage) => (usage ? 0.002 : 0) },
    metrics,
  });
  const ask = () => consented(() => gateway.complete({ messages: [{ content: 'segredo da pessoa', role: 'user' }], task: 'conversation_reply' }));

  assert.deepEqual([await ask(), await ask(), await ask(), await ask(), await ask()].map(({ ok: done, reason, text }) => (done ? text : reason)),
    ['certo', 'na segunda', 'reserva', 'reserva', 'erro_provedor']);
  gateway.noteQuality('conversation_reply', 'conferidas', 'valor');
  assert.equal(firebase.transactions.length, 0, 'nada vai para o banco a cada chamada');
  await metrics.flush();
  assert.equal(firebase.transactions.length, 1);

  const day = firebase.getValue('sistema/metricasIA/dias/2026-09-25');
  const first = day.modelos.anthropic_primeiro;
  const second = day.modelos.anthropic_segundo;

  assert.deepEqual([first.chamadas, first.ok], [6, 3]);
  assert.deepEqual(first.erros, { limite_de_uso: 1, servidor: 1, tempo_esgotado: 1 });
  assert.deepEqual(first.descartadas, { resposta_cortada: 1 });
  assert.equal(first.cache, 60);
  // As três respostas e o tempo esgotado têm custo; 429 e 503 não são cobrados.
  assert.equal(first.custo, 0.008);
  assert.deepEqual([second.chamadas, second.ok, second.erros], [3, 2, { autenticacao: 1 }]);
  // Um erro devolvido na hora não entra nos tempos: faria o modelo parecer rápido.
  assert.equal(Object.values(first.tempos).reduce((sum, count) => sum + count, 0), 4);

  const task = day.tarefas.conversation_reply;

  assert.deepEqual([task.pedidos, task.respondidos, task.reserva, task.repeticoes], [5, 4, 2, 1]);
  assert.deepEqual(task.semResposta, { erro_provedor: 1 });
  assert.deepEqual(task.qualidade, { conferidas: 1, valor: 1 });
  assert.doesNotMatch(JSON.stringify(day), /segredo|111111|certo|na segunda/, 'só contagens, sem texto nem conta de ninguém');
});

test('métricas da IA: o que não saiu também conta, com o motivo: teto do sistema, teto da pessoa e disjuntor aberto', async () => {
  const { firebase, metrics } = setup();
  const breaker = createCircuitBreaker({ cooldownMs: 60000, failureThreshold: 1 });
  const gateway = createGateway({ answers: { primeiro: [ok('x')] }, breaker, costTracker: { reserve: async () => ({ allowed: false, reason: 'limite_mensal' }) }, metrics });
  const limited = createGateway({ answers: { primeiro: [] }, metrics, usageLimits: { check: async () => ({ allowed: false, reason: 'limite_diario_usuario' }) } });
  const ask = (target) => consented(() => target.complete({ messages: [{ content: 'oi', role: 'user' }], task: 'conversation_reply' }));

  assert.equal((await ask(gateway)).reason, 'limite_mensal');
  assert.equal((await ask(limited)).reason, 'limite_diario_usuario');
  breaker.recordFailure('anthropic:primeiro');
  assert.equal((await ask(gateway)).reason, 'circuit_open');
  await metrics.flush();

  const day = firebase.getValue('sistema/metricasIA/dias/2026-09-25');

  assert.deepEqual(day.modelos, { anthropic_primeiro: { bloqueadas: { limite_mensal: 1, pausado_por_falhas: 1 } } });
  assert.deepEqual(day.tarefas.conversation_reply, { pedidos: 3, semResposta: { limite_diario_usuario: 1, limite_mensal: 1, pausado_por_falhas: 1 } });
});

test('métricas da IA: se a gravação falha, as contagens esperam a próxima; o que passou do prazo é apagado', async () => {
  const old = { modelos: { x: { chamadas: 1 } } };
  const { clock, firebase, metrics } = setup({ seed: { sistema: { metricasIA: { dias: { '2026-08-01': old, '2026-09-20': old } } } } });
  const { transaction } = firebase.ops;

  metrics.attempt({ model: 'x', usage: { inputTokens: 5 } });
  await metrics.flush();
  assert.deepEqual(Object.entries(firebase.getValue('sistema/metricasIA/dias')).filter(([, counters]) => counters).map(([day]) => day).sort(), ['2026-09-20', '2026-09-25'], 'guarda 35 dias');

  const failing = createAiMetrics({
    db: {},
    firebaseOps: { ...firebase.ops, transaction: async (...args) => (failing.down ? Promise.reject(new Error('fora do ar')) : transaction(...args)) },
    logger: { warn() {} },
    now: () => clock.now,
  });

  failing.down = true;
  failing.attempt({ model: 'x', usage: {} });
  await failing.flush();
  failing.down = false;
  failing.attempt({ model: 'x', usage: {} });
  await failing.flush();
  assert.equal(firebase.getValue('sistema/metricasIA/dias/2026-09-25/modelos/x/chamadas'), 3);
});

test('métricas da IA: a leitura soma o período, do mais usado para o menos usado', async () => {
  const { clock, metrics } = setup();

  metrics.attempt({ durationMs: 900, model: 'groq-text', usage: { inputTokens: 10, outputTokens: 5 } });
  metrics.saved('agent_concept', true);
  clock.now = new Date('2026-09-26T15:00:00.000Z');
  metrics.attempt({ durationMs: 900, model: 'deepseek', usage: { inputTokens: 10, outputTokens: 5 } });
  metrics.attempt({ durationMs: 900, model: 'deepseek', usage: { inputTokens: 10, outputTokens: 5 } });

  const both = await metrics.summary({ days: 7 });

  assert.deepEqual(both.periodo, { ate: '2026-09-26', de: '2026-09-20', dias: 7 });
  assert.deepEqual(both.modelos.map(({ chamadas, modelo, p50Ms, tokens }) => [modelo, chamadas, p50Ms, tokens]), [
    ['deepseek', 2, 875, { cache: 0, entrada: 20, saida: 10 }],
    ['groq-text', 1, 875, { cache: 0, entrada: 10, saida: 5 }],
  ]);
  assert.deepEqual(both.tarefas, [{ guardadas: { acertos: 1, faltas: 0 }, p50Ms: null, p95Ms: null, pedidos: 0, qualidade: {}, repeticoes: 0, reserva: 0, respondidos: 0, semResposta: {}, tarefa: 'agent_concept' }]);
  assert.deepEqual((await metrics.summary({ days: 1 })).modelos.map(({ modelo }) => modelo), ['deepseek']);
  assert.equal((await metrics.summary({ days: 90 })).periodo.dias, 30, 'a tela pede até 90 dias; estas contagens guardam menos');
});

test('métricas da IA: áudio, foto e o caminho antigo da Groq contam como as outras chamadas, e o teto da pessoa vale no caminho antigo', async () => {
  const { firebase, metrics } = setup();
  const recorded = [];
  let limit = { allowed: true };
  const gateway = createGateway({
    answers: { primeiro: [] },
    metrics,
    usageLimits: { check: async () => limit, record: async (...args) => recorded.push(args) },
  });
  const groq = createMeteredGroq({
    groq: { analisarImagem: async () => { throw new Error('Request timed out.'); }, transcreverAudioDetalhado: async () => ({ duration: 12, text: 'oi' }) },
    logger: { info() {} },
    metrics,
  });
  const calls = [];
  const router = createAiProviderRouter({
    aiGateway: gateway,
    config: { groqApiKey: 'x' },
    costTracker: { reserve: async () => ({ allowed: true, reservation: {} }), settle: async (_, usage) => (usage ? 0.01 : 0) },
    groq: { chamarIA: async (messages) => { calls.push(messages); return 'Resposta'; } },
  });
  // Classificar um gasto não entra nas filas do gateway: segue pelo caminho antigo.
  const write = () => consented(() => router.generateText({ fallback: 'texto do servidor', messages: [{ content: 'padaria', role: 'user' }], task: 'expense_category_classifier' }));

  await groq.transcreverAudio('aaaa', 'audio/ogg');
  await assert.rejects(groq.analisarImagem('aaaa'));

  assert.equal(await write(), 'Resposta');
  assert.deepEqual(recorded, [['111111', { costBrl: 0.01, tokens: 4 }]]);

  limit = { allowed: false, reason: 'limite_mensal_usuario' };
  assert.equal(await write(), 'texto do servidor');
  assert.equal(calls.length, 1, 'com o teto da pessoa atingido, o caminho antigo também não chama a IA');

  await metrics.flush();

  const { modelos, tarefas } = firebase.getValue('sistema/metricasIA/dias/2026-09-25');

  assert.equal(modelos['groq-audio'].ok, 1);
  assert.deepEqual(modelos['groq-vision'].erros, { tempo_esgotado: 1 });
  assert.equal(modelos['groq-legacy'].custo, 0.01);
  assert.deepEqual([tarefas.audio_transcription.respondidos, tarefas.image_reader.semResposta, tarefas.expense_category_classifier.respondidos], [1, { tempo_esgotado: 1 }, 1]);
});

test('erros: o tipo é uma palavra nossa, nunca a mensagem do provedor', () => {
  const kinds = [
    [providerError('timeout', { code: 'timeout' }), 'tempo_esgotado'],
    [new Error('Request timed out.'), 'tempo_esgotado'],
    [Object.assign(new Error('Gateway timeout'), { status: 504 }), 'servidor'],
    [providerError('http_429', { code: 'rate_limit', status: 429 }), 'limite_de_uso'],
    [providerError('http_402', { code: 'no_balance', status: 402 }), 'sem_saldo'],
    [Object.assign(new Error('modelo x não existe'), { status: 404 }), 'modelo_inexistente'],
    [Object.assign(new Error('texto com o que a pessoa escreveu'), { status: 400 }), 'pedido_invalido'],
    [providerError('network', { code: 'ECONNRESET' }), 'rede'],
    [new Error('qualquer coisa'), 'outro'],
  ];

  assert.deepEqual(kinds.map(([error]) => errorKind(error)), kinds.map(([, kind]) => kind));
  assert.equal(isTimeout(Object.assign(new Error('Gateway timeout'), { status: 504 })), false, 'com resposta do servidor, não foi o nosso prazo');
});
