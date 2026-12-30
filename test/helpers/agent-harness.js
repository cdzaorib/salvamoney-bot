'use strict';

const assert = require('node:assert/strict');
const { createAiGateway } = require('../../src/ai/ai-gateway');
const { createCircuitBreaker } = require('../../src/ai/circuit-breaker');
const { createCostTracker } = require('../../src/ai/cost-tracker');
const { createUsageLimits } = require('../../src/ai/usage-limits');
const { ALL_FEATURES, createHarness, friendsSeed } = require('./assistant-harness');

// Bot inteiro com o agente ligado e um modelo roteirizado no lugar do provedor. Tudo o mais é real:
// o gateway (redação de dados, fila de modelos, custo, limite por pessoa), o laço do agente, as
// ferramentas, a conferência da resposta e o motor de regras.
//
// O roteiro é a lista do que o modelo "responde", na ordem das chamadas. Cada passo é uma resposta
// pronta (say, call) ou uma função que recebe o pedido que chegou ao provedor e devolve a resposta.

const AGENT_FEATURES = { ...ALL_FEATURES, conversationalAi: true };
const CHAT_MODEL = 'conversa';
const FAST_MODEL = 'rapido';
const USAGE = { inputTokens: 900, outputTokens: 60 };
const CONSENT = 'v-agente-teste';
const AGENT_CONFIG = {
  ai: {
    agent: true,
    agentDeadlineMs: 20000,
    chatDeadlineMs: 5000,
    consentProviders: ['anthropic'],
    consentVersion: CONSENT,
    maxRetries: 0,
    models: { chat: `anthropic:${CHAT_MODEL}@1/5`, fast: `anthropic:${FAST_MODEL}@0.1/0.5` },
    narrate: false,
    textDeadlineMs: 800,
    userLimits: { dailyCalls: 0, dailyTokens: 0, monthlyBrl: 0 },
  },
  anthropic: { apiKey: 'chave-de-teste' },
  budget: { adminPhone: '5511900000000', alertPercent: 80, deepseekBrl: 35, monthlyBrl: 60, reserveBrl: 15, searchBrl: 10, textBrl: 35 },
  groqApiKey: '',
  pricing: { usdBrlRate: 5 },
};

let callIds = 0;

function say(text) {
  return { raw: null, stopReason: 'end', text, toolCalls: [], usage: USAGE };
}

// Uma ou mais chamadas de ferramenta na mesma rodada: call('panorama') ou call(['a', {...}], ['b', {...}]).
function call(first, args = {}, ...rest) {
  const list = Array.isArray(first) ? [first, ...(Array.isArray(args) ? [args] : []), ...rest] : [[first, args]];

  return {
    raw: null,
    stopReason: 'tool_calls',
    text: '',
    toolCalls: list.map(([name, input = {}]) => ({ args: input, id: `t${callIds += 1}`, name })),
    usage: USAGE,
  };
}

function consented(seed = friendsSeed(), tags = ['111111']) {
  tags.forEach((tag) => {
    seed.grupos.SALVAMONEY.usuarios[tag].privacidade = { ia: { estado: 'aceito', versao: CONSENT } };
  });

  return seed;
}

function scriptedModel({ narrator = null, script = [], summarizer = null } = {}) {
  const requests = [];
  const fastRequests = [];
  const state = { unexpected: 0 };

  return {
    chat: async (request) => {
      if (request.model === FAST_MODEL) {
        fastRequests.push(request);

        const handler = String(request.messages[0]?.content || '').startsWith('Você mantém um resumo') ? summarizer : narrator;

        if (!handler) {
          throw Object.assign(new Error('sem modelo rápido neste teste'), { code: 'erro', retryable: false });
        }

        const out = await handler(request);

        return typeof out === 'string' ? say(out) : out;
      }

      requests.push(request);

      if (!script.length) {
        state.unexpected += 1;
        throw Object.assign(new Error('roteiro acabou'), { code: 'erro', retryable: false });
      }

      const next = script.shift();

      if (next instanceof Error) {
        throw next;
      }

      return typeof next === 'function' ? await next(request) : next;
    },
    configured: () => true,
    fastRequests,
    name: 'anthropic',
    requests,
    script,
    state,
  };
}

// Os resultados de ferramenta que o modelo recebeu em um pedido, já como objetos.
function toolResults(request) {
  return request.messages.filter(({ role }) => role === 'tool').map(({ content, isError, name }) => ({ data: JSON.parse(content), isError: Boolean(isError), name }));
}

// Tudo o que saiu do servidor em direção ao provedor, em um texto só: serve para provar o que não foi enviado.
function everythingSent(model) {
  return JSON.stringify([...model.requests, ...model.fastRequests].map(({ messages, tools }) => ({ messages, tools })));
}

function createAgentHarness({
  config = {},
  features = AGENT_FEATURES,
  // Para a avaliação com um provedor de verdade: recebe as peças e devolve o gateway a usar.
  gateway = null,
  limits = null,
  narrator = null,
  script = [],
  seed = consented(),
  summarizer = null,
  ...options
} = {}) {
  const model = scriptedModel({ narrator, script, summarizer });
  const merged = {
    ...AGENT_CONFIG,
    ...config,
    ai: { ...AGENT_CONFIG.ai, narrate: Boolean(narrator), ...(limits ? { userLimits: limits } : {}), ...(config.ai || {}) },
  };
  const logs = [];
  let harness;
  const lazyTracker = {
    release: (reservation) => harness.costTracker.release(reservation),
    reserve: (...args) => harness.costTracker.reserve(...args),
    settle: (reservation, usage) => harness.costTracker.settle(reservation, usage),
  };
  const lazyLimits = {
    check: (tag) => harness.usageLimits.check(tag),
    record: (tag, usage) => harness.usageLimits.record(tag, usage),
  };
  const gatewayParts = {
    circuitBreaker: createCircuitBreaker(),
    config: { ...merged, features },
    costTracker: lazyTracker,
    logger: { info: (...args) => logs.push(args), warn() {} },
    usageLimits: lazyLimits,
  };
  const aiGateway = gateway ? gateway(gatewayParts) : createAiGateway({ ...gatewayParts, anthropicProvider: model });

  harness = createHarness({
    ...options,
    aiGateway,
    configOverrides: merged,
    costTracker: null,
    features,
    logger: { error() {}, info: (...args) => logs.push(args), warn() {} },
    seed,
  });
  harness.costTracker = createCostTracker({
    config: { ...merged, timeZone: 'America/Sao_Paulo' },
    db: {},
    firebaseOps: harness.firebase.ops,
    logger: { warn() {} },
    notificationSender: async () => true,
    now: () => harness.clock.now,
  });
  harness.usageLimits = createUsageLimits({
    config: { ...merged, timeZone: 'America/Sao_Paulo' },
    db: {},
    firebaseOps: harness.firebase.ops,
    // Igual ao servidor de verdade: com os planos ligados, o teto de IA vem do plano da conta.
    limitsFor: async (tag) => await harness.service.platform.entitlements.aiLimitsFor(tag),
    now: () => harness.clock.now,
  });
  harness.aiGateway = aiGateway;
  harness.logs = logs;
  harness.model = model;
  // O roteiro foi seguido até o fim e o modelo não foi chamado além dele.
  harness.assertScriptDone = () => {
    assert.equal(model.script.length, 0, `sobraram ${model.script.length} passos no roteiro`);
    assert.equal(model.state.unexpected, 0, 'o modelo foi chamado mais vezes do que o roteiro previa');
  };

  return harness;
}

module.exports = { AGENT_CONFIG, AGENT_FEATURES, CHAT_MODEL, CONSENT, FAST_MODEL, call, consented, createAgentHarness, everythingSent, say, toolResults };
