'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAiProviderRouter } = require('../src/ai/ai-provider-router');

function createRouter({
  apiKey = 'fake-groq-key',
  chamarIA,
} = {}) {
  return createAiProviderRouter({
    config: {
      groqApiKey: apiKey,
    },
    groq: {
      chamarIA,
    },
  });
}

test('AI provider router generateText uses Groq when available', async () => {
  const prompts = [];
  const router = createRouter({
    chamarIA: async (messages) => {
      prompts.push(messages);

      return '  resposta útil  ';
    },
  });
  const response = await router.generateText({
    task: 'test_text',
    messages: [{ role: 'user', content: 'olá' }],
    fallback: 'fallback',
  });

  assert.equal(response, 'resposta útil');
  assert.deepEqual(prompts, [[{ role: 'user', content: 'olá' }]]);
});

test('AI provider router generateText returns fallback when Groq fails', async () => {
  const router = createRouter({
    chamarIA: async () => {
      throw new Error('groq indisponível');
    },
  });
  const response = await router.generateText({
    task: 'test_failure',
    prompt: 'mensagem',
    fallback: 'fallback seguro',
  });

  assert.equal(response, 'fallback seguro');
});

test('AI provider router generateText returns fallback without configuration', async () => {
  let called = false;
  const router = createRouter({
    apiKey: '',
    chamarIA: async () => {
      called = true;

      return 'não deveria chamar';
    },
  });
  const response = await router.generateText({
    task: 'test_missing_key',
    prompt: 'mensagem',
    fallback: 'fallback seguro',
  });

  assert.equal(response, 'fallback seguro');
  assert.equal(called, false);
});

test('AI provider router generateJson parses valid JSON', async () => {
  const router = createRouter({
    chamarIA: async () => '{"intent":"financial_advice","confidence":0.92}',
  });
  const response = await router.generateJson({
    task: 'test_json',
    prompt: 'classifique',
    fallback: null,
  });

  assert.deepEqual(response, {
    intent: 'financial_advice',
    confidence: 0.92,
  });
});

test('AI provider router generateJson returns fallback for invalid JSON', async () => {
  const fallback = { intent: 'unknown' };
  const router = createRouter({
    chamarIA: async () => '```json\n{"intent":"financial_advice"}\n```',
  });
  const response = await router.generateJson({
    task: 'test_invalid_json',
    prompt: 'classifique',
    fallback,
  });

  assert.deepEqual(response, fallback);
});

test('AI provider router timeout returns fallback safely', async () => {
  const router = createRouter({
    chamarIA: async () => await new Promise(() => {}),
  });
  const response = await router.generateText({
    task: 'test_timeout',
    prompt: 'mensagem',
    timeoutMs: 5,
    fallback: 'fallback de timeout',
  });

  assert.equal(response, 'fallback de timeout');
});

test('frase de gasto vai para a IA sem o nome da pessoa e o apelido dos amigos, que voltam na resposta', async () => {
  const { runWithContext } = require('../src/ai/request-context');
  const sent = [];
  const router = createAiProviderRouter({
    aiGateway: { complete: async () => ({ ok: false, reason: 'tarefa_nao_permitida' }), isEnabled: () => true },
    config: { groqApiKey: 'chave-de-teste' },
    groq: {
      chamarIA: async (messages) => {
        sent.push(messages[0].content);
        return '{"desc":"jantar com PESSOA_1 e [usuario]"}';
      },
    },
  });
  const ask = (privacyTerms) => runWithContext({ aiConsent: true, privacyTerms, tag: '111111' }, () => router.generateJson({
    fallback: { desc: 'local' },
    prompt: 'jantar com o Carlão e a Ana, tag 222222',
    task: 'expense_category_classifier',
  }));

  assert.deepEqual(
    await ask(async () => ({ knownTags: ['111111', '222222'], names: ['Ana'], nicknames: ['Carlão'] })),
    { desc: 'jantar com Carlão e Ana' }
  );
  assert.deepEqual(sent, ['jantar com o PESSOA_1 e a [usuario], tag [tag]']);

  // Sem conseguir ler os nomes, nada sai do bot.
  assert.deepEqual(await ask(async () => { throw new Error('banco fora do ar'); }), { desc: 'local' });
  assert.equal(sent.length, 1);
});
