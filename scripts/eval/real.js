'use strict';

const { createAiGateway } = require('../../src/ai/ai-gateway');
const { createCostTracker } = require('../../src/ai/cost-tracker');
const { createDeepseekClient } = require('../../src/ai/deepseek-client');
const { buildModelChains } = require('../../src/ai/model-chain');
const { createOllamaClient } = require('../../src/ai/ollama-client');
const { createGroqClient } = require('../../src/providers/groq');
const { CONSENT } = require('../../test/helpers/agent-harness');

// O modo real: os modelos, as chaves, os preços e os tempos são os do ambiente; o banco de dados, o
// relógio e as pessoas continuam sendo os de mentira. As chaves ficam só no gateway: o bot de teste
// não recebe nenhuma, então nada além da IA consegue sair para um serviço de verdade.
const AI_SETTINGS = [
  'anthropic', 'compat', 'deepseek', 'gemini', 'groqApiKey', 'groqFallbackModel', 'groqFallbackTimeoutMs', 'groqTextModel', 'groqTextTimeoutMs',
  'ollama', 'openai', 'pricing',
];
// Tokens de uma resposta típica, para a estimativa.
const TYPICAL_REPLY = 200;

function realMode(config) {
  const clients = { deepseekClient: createDeepseekClient({ config }), groqClient: createGroqClient(config) };
  const settings = Object.fromEntries(AI_SETTINGS.map((key) => [key, config[key]]));

  return {
    gateway: (parts) => createAiGateway({ ...parts, ...clients, config: { ...parts.config, ...settings } }),
    settings: {
      ai: { ...config.ai, agent: true, consentVersion: CONSENT, narrate: false, userLimits: { dailyCalls: 0, dailyTokens: 0, monthlyBrl: 0 } },
      pricing: config.pricing,
    },
  };
}

// Os modelos que podem conversar com o que está configurado, na ordem de tentativa. Sem preço, o
// controle de custos não deixa a chamada sair.
function chatModels(config) {
  const tracker = createCostTracker({ config, db: {}, firebaseOps: {} });
  const { chains } = buildModelChains({
    config,
    deepseekClient: createDeepseekClient({ config }),
    groqClient: createGroqClient(config),
    ollamaClient: config.ollama?.baseUrl ? createOllamaClient({ config }) : null,
  });

  return chains.chat.filter((provider) => provider.available()).map(({ free, label, name, price }) => ({
    costBrl: (usage) => (free ? 0 : tracker.estimateCost(name, usage, price)),
    label,
    priced: Boolean(free) || tracker.pricingConfigured(name, price),
  }));
}

// O tamanho de uma rodada, medido nos pedidos do modo simulado.
function estimateRound({ results }) {
  const turns = results.flatMap((result) => result.turns);
  const sum = (key) => turns.reduce((total, turn) => total + turn[key], 0);

  return { calls: sum('calls'), inputTokens: sum('estimatedTokensIn'), messages: turns.filter(({ calls }) => calls).length, outputTokens: sum('calls') * TYPICAL_REPLY };
}

module.exports = { AI_SETTINGS, chatModels, estimateRound, realMode };
