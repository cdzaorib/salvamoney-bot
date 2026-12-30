'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('default site link points to the current SalvaMoney site', () => {
  const configPath = require.resolve('../src/config');
  const previousSiteUrl = process.env.SITE_URL;

  try {
    delete process.env.SITE_URL;
    delete require.cache[configPath];

    const { config } = require('../src/config');

    assert.equal(config.siteUrl, 'https://cdzaorib.github.io/Salvamoney-site/');
  } finally {
    if (previousSiteUrl === undefined) {
      delete process.env.SITE_URL;
    } else {
      process.env.SITE_URL = previousSiteUrl;
    }

    delete require.cache[configPath];
  }
});

test('weekly report scheduler is enabled by default and can be disabled without becoming mandatory', () => {
  const configPath = require.resolve('../src/config');
  const previousValue = process.env.WEEKLY_REPORT_SCHEDULER_ENABLED;

  try {
    delete process.env.WEEKLY_REPORT_SCHEDULER_ENABLED;
    delete require.cache[configPath];
    assert.equal(require('../src/config').config.weeklyReportSchedulerEnabled, true);

    process.env.WEEKLY_REPORT_SCHEDULER_ENABLED = 'false';
    delete require.cache[configPath];
    assert.equal(require('../src/config').config.weeklyReportSchedulerEnabled, false);
  } finally {
    if (previousValue === undefined) {
      delete process.env.WEEKLY_REPORT_SCHEDULER_ENABLED;
    } else {
      process.env.WEEKLY_REPORT_SCHEDULER_ENABLED = previousValue;
    }

    delete require.cache[configPath];
  }
});

test('route tokens are mandatory by default and flexible only in explicit local or test environments', () => {
  const configPath = require.resolve('../src/config');
  const previousValue = process.env.NODE_ENV;

  try {
    delete process.env.NODE_ENV;
    delete require.cache[configPath];
    assert.equal(require('../src/config').config.requireRouteTokens, true);

    process.env.NODE_ENV = 'production';
    delete require.cache[configPath];
    assert.equal(require('../src/config').config.requireRouteTokens, true);

    process.env.NODE_ENV = 'test';
    delete require.cache[configPath];
    assert.equal(require('../src/config').config.requireRouteTokens, false);
  } finally {
    if (previousValue === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = previousValue;
    }

    delete require.cache[configPath];
  }
});

test('retired Groq models are replaced, with a warning that shows only the variable and the new model', () => {
  const { resolveGroqModel, retiredModelWarnings } = require('../src/config');
  const env = {
    GROQ_FALLBACK_MODEL: 'openai/gpt-oss-20b',
    GROQ_MODEL: ' llama-3.1-8b-instant ',
    GROQ_VISION_MODEL: 'meta-llama/llama-4-scout-17b-16e-instruct',
  };

  assert.equal(resolveGroqModel('GROQ_MODEL', 'padrao', env), 'openai/gpt-oss-20b');
  assert.equal(resolveGroqModel('GROQ_VISION_MODEL', 'padrao', env), 'qwen/qwen3.8-27b');
  assert.equal(resolveGroqModel('GROQ_VISION_MODEL', 'padrao', { GROQ_VISION_MODEL: 'outro/modelo' }), 'outro/modelo');
  assert.equal(resolveGroqModel('GROQ_VISION_MODEL', 'padrao', { GROQ_VISION_MODEL: ' ' }), 'padrao');
  assert.equal(resolveGroqModel('GROQ_VISION_MODEL', 'padrao', {}), 'padrao');
  assert.deepEqual(retiredModelWarnings(env), [
    '⚠️ GROQ_MODEL tem um modelo que a Groq desligou. Usando openai/gpt-oss-20b.',
    '⚠️ GROQ_VISION_MODEL tem um modelo que a Groq desligou. Usando qwen/qwen3.8-27b.',
  ]);
  assert.deepEqual(retiredModelWarnings({}), []);
});

test('Qwen na Groq conversa por padrão, e mudar quem recebe os dados pede novo aceite', () => {
  const { defaultConsentVersion, resolveTextProvider } = require('../src/config');

  assert.equal(resolveTextProvider({}), 'groq');
  assert.equal(resolveTextProvider({ AI_TEXT_PROVIDER: ' DeepSeek ' }), 'deepseek');
  assert.equal(resolveTextProvider({ DEEPSEEK_API_KEY: 'x' }), 'groq');

  const versions = [{}, { AI_TEXT_PROVIDER: 'deepseek' }, { OLLAMA_BASE_URL: 'http://localhost:11434' }].map(defaultConsentVersion);
  assert.equal(new Set(versions).size, 3);
});

test('o log avisa o que falta para o Qwen responder, sem pedir nada da DeepSeek', () => {
  const { featureWarnings } = require('../src/config');
  const prices = Object.fromEntries([
    'groqTextInputUsdPerMTok', 'groqTextOutputUsdPerMTok', 'groqFallbackInputUsdPerMTok', 'groqFallbackOutputUsdPerMTok',
    'groqLegacyInputUsdPerMTok', 'groqLegacyOutputUsdPerMTok', 'groqAudioUsdPerHour', 'groqVisionUsdPerRequest', 'usdBrlRate',
  ].map((key) => [key, 1]));
  const base = { ai: { textProvider: 'groq' }, features: { conversationalAi: true }, groqApiKey: 'x', pricing: { ...prices, deepseekInputUsdPerMTok: null } };

  assert.deepEqual(featureWarnings(base), []);
  assert.match(featureWarnings({ ...base, groqApiKey: '' }).join(), /sem GROQ_API_KEY/);
  assert.match(featureWarnings({ ...base, pricing: { ...prices, groqTextInputUsdPerMTok: null } }).join(), /Tarifas da Groq incompletas/);
  assert.deepEqual(featureWarnings({ ...base, features: {}, pricing: { ...prices, groqTextInputUsdPerMTok: null } }), []);
  assert.match(featureWarnings({ ...base, ai: { textProvider: 'deepseek' } }).join(), /sem DEEPSEEK_API_KEY/);
});

test('com a fila de modelos escolhida, o log não diz que a IA ficou sem resposta por falta da Groq ou da DeepSeek', () => {
  const { featureWarnings } = require('../src/config');
  const base = { features: { conversationalAi: true }, groqApiKey: '', pricing: { usdBrlRate: 5 } };
  const chain = { models: { chat: 'compat:modelo-proprio@1/2' } };

  // Sem a fila, o aviso continua valendo: ninguém responderia.
  assert.match(featureWarnings({ ...base, ai: { textProvider: 'groq' } }).join(), /sem GROQ_API_KEY\. A IA conversacional usará somente regras locais/);
  assert.match(featureWarnings({ ...base, ai: { textProvider: 'deepseek' } }).join(), /sem DEEPSEEK_API_KEY/);

  // Com a fila apontando para outro provedor, quem responde é ele: nada de "somente regras locais".
  for (const textProvider of ['groq', 'deepseek']) {
    const warnings = featureWarnings({ ...base, ai: { ...chain, textProvider } }).join();

    assert.doesNotMatch(warnings, /regras locais/);
    assert.doesNotMatch(warnings, /Tarifas da DeepSeek/);
  }

  // Uma fila só com espaços não conta como escolhida.
  assert.match(featureWarnings({ ...base, ai: { models: { chat: '   ' }, textProvider: 'groq' } }).join(), /regras locais/);
});
