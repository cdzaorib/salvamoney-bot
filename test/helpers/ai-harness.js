'use strict';

const { createAiGateway } = require('../../src/ai/ai-gateway');
const { createCircuitBreaker } = require('../../src/ai/circuit-breaker');
const { createCostTracker } = require('../../src/ai/cost-tracker');
const { ALL_FEATURES, createHarness, friendsSeed } = require('./assistant-harness');

const AI_FEATURES = { ...ALL_FEATURES, conversationalAi: true };
const AI_CONFIG = {
  ai: { consentVersion: 'v-test', maxRetries: 1, textDeadlineMs: 800 },
  budget: { adminPhone: '5511900000000', alertPercent: 80, deepseekBrl: 35, monthlyBrl: 60, reserveBrl: 15, searchBrl: 10 },
  deepseek: { timeoutMs: 300 },
  groqApiKey: 'fake',
  groqFallbackTimeoutMs: 300,
  pricing: {
    deepseekInputUsdPerMTok: 1,
    deepseekOutputUsdPerMTok: 2,
    groqFallbackInputUsdPerMTok: 0.1,
    groqFallbackOutputUsdPerMTok: 0.5,
    usdBrlRate: 5,
  },
};
const ACCEPTED = { ia: { estado: 'aceito', versao: 'v-test' } };

function consentedSeed(seed = friendsSeed()) {
  seed.grupos.SALVAMONEY.usuarios[111111].privacidade = structuredClone(ACCEPTED);

  return seed;
}

// Harness com gateway real (DeepSeek/GPT-OSS simulados) e controle de custos real.
// `agent: false` é o modo de reversão (AI_AGENT=false): o classificador antigo, que estes testes cobrem.
function createAiHarness({ agent = false, deepseekChat, features = AI_FEATURES, groqChat, seed = consentedSeed(), ...options } = {}) {
  const config = { ...AI_CONFIG, ai: { ...AI_CONFIG.ai, agent } };
  const prompts = [];
  let harness;
  const deepseekClient = {
    chat: async (request) => {
      prompts.push(request.messages);
      return await deepseekChat(request);
    },
    isConfigured: () => true,
  };
  const groqClient = {
    chatCompletion: async (request) => {
      prompts.push(request.messages);
      return await (groqChat ? groqChat(request) : Promise.reject(Object.assign(new Error('x'), { retryable: false })));
    },
  };
  const lazyTracker = {
    release: (reservation) => harness.costTracker.release(reservation),
    reserve: (provider, usage) => harness.costTracker.reserve(provider, usage),
    settle: (reservation, usage) => harness.costTracker.settle(reservation, usage),
  };
  const aiGateway = createAiGateway({
    circuitBreaker: createCircuitBreaker(),
    config: { ...config, features },
    costTracker: lazyTracker,
    deepseekClient,
    groqClient,
    logger: { info() {}, warn() {} },
  });

  harness = createHarness({ ...options, aiGateway, configOverrides: config, costTracker: null, features, seed });
  harness.costTracker = createCostTracker({
    config: { ...AI_CONFIG, timeZone: 'America/Sao_Paulo' },
    db: {},
    firebaseOps: harness.firebase.ops,
    logger: { warn() {} },
    notificationSender: async () => true,
    now: () => harness.clock.now,
  });
  harness.prompts = prompts;

  return harness;
}

module.exports = { AI_FEATURES, consentedSeed, createAiHarness };
