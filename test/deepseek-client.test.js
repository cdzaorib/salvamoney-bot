'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeepseekClient } = require('../src/ai/deepseek-client');

function createClient(data = { choices: [{ message: { content: ' oi ' } }], usage: { completion_tokens: 3, prompt_tokens: 7 } }) {
  const requests = [];
  const client = createDeepseekClient({
    config: { deepseek: { apiKey: 'chave-de-teste', baseUrl: 'https://api.example/', model: 'modelo-de-teste' } },
    httpClient: {
      post: async (url, body, options) => {
        requests.push({ body, options, url });

        return { data };
      },
    },
  });

  return { client, requests };
}

test('a DeepSeek responde sem "pensar" antes, para caber no tempo da conversa', async () => {
  const { client, requests } = createClient();

  assert.deepEqual(await client.chat({ messages: [{ content: 'oi', role: 'user' }] }), {
    stopReason: 'end',
    text: 'oi',
    toolCalls: [],
    usage: { inputTokens: 7, outputTokens: 3 },
  });

  const [{ body, options, url }] = requests;

  assert.equal(url, 'https://api.example/chat/completions');
  assert.deepEqual(body.thinking, { type: 'disabled' });
  assert.equal(body.model, 'modelo-de-teste');
  assert.equal('response_format' in body, false);
  assert.equal(options.timeout, 2500);
});

test('o pedido em JSON avisa o formato, também sem "pensar"', async () => {
  const { client, requests } = createClient();

  await client.chat({ json: true, messages: [], timeoutMs: 900 });

  const [{ body, options }] = requests;

  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.deepEqual(body.thinking, { type: 'disabled' });
  assert.equal(options.timeout, 900);
});
