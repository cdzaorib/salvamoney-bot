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
