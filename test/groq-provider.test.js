'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { File } = require('node:buffer');

test('groq provider polyfills global File before using SDK file uploads', () => {
  const providerPath = require.resolve('../src/providers/groq');
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'File');

  delete require.cache[providerPath];
  delete globalThis.File;

  try {
    assert.equal(globalThis.File, undefined);

    const { createGroqClient } = require('../src/providers/groq');

    assert.equal(typeof createGroqClient, 'function');
    assert.equal(globalThis.File, File);
  } finally {
    delete require.cache[providerPath];

    if (originalDescriptor) {
      Object.defineProperty(globalThis, 'File', originalDescriptor);
    } else {
      delete globalThis.File;
    }
  }
});

// Chama a Groq com a rede trocada por uma resposta pronta e devolve o que foi pedido a ela.
async function callGroq(settings, run) {
  const originalFetch = globalThis.fetch;
  const requests = [];

  globalThis.fetch = async (url, options) => {
    requests.push({ body: JSON.parse(options.body), url: String(url) });

    return new Response(JSON.stringify({ choices: [{ message: { content: ' {"encontrou_gasto":false} ' } }] }), {
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const { createGroqClient } = require('../src/providers/groq');
    const answer = await run(createGroqClient({ groqApiKey: 'chave-de-teste', groqMaxRetries: 0, ...settings }));

    return { answer, ...requests[0], total: requests.length };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const readPhoto = (model, ...args) => callGroq({ groqVisionModel: model }, (client) => client.analisarImagem('QUJD', ...args));

test('photo reading uses the configured model without the slow thinking step', async () => {
  const { answer, body, total, url } = await readPhoto('qwen/qwen3.8-27b', 'image/png', '2026-10-20');
  const [system, user] = body.messages;

  assert.equal(answer, '{"encontrou_gasto":false}');
  assert.equal(total, 1);
  assert.match(url, /\/chat\/completions$/);
  assert.equal(body.model, 'qwen/qwen3.8-27b');
  assert.equal(body.reasoning_effort, 'none');
  assert.equal(user.content[1].image_url.url, 'data:image/png;base64,QUJD');
  assert.match(system.content, /Hoje é 2026-10-20\./);
  assert.match(system.content, /Dinheiro recebido[^]*não são gasto/);
});

test('photo reading leaves the thinking option out for models that may not accept it', async () => {
  const { body } = await readPhoto('outra/imagem', undefined);

  assert.equal(body.model, 'outra/imagem');
  assert.equal('reasoning_effort' in body, false);
  assert.match(body.messages[0].content, /Hoje é \d{4}-\d{2}-\d{2}\./);
});

test('text answers skip the slow thinking step, each model with the option it accepts', async () => {
  const chat = (model, json) => callGroq({ groqFallbackModel: 'openai/gpt-oss-20b' }, (client) => client.chatCompletion({ json, messages: [], model }));
  const qwen = await chat('qwen/qwen3.8-27b', true);

  assert.equal(qwen.body.model, 'qwen/qwen3.8-27b');
  assert.equal(qwen.body.reasoning_effort, 'none');
  assert.deepEqual(qwen.body.response_format, { type: 'json_object' });
  assert.equal((await chat(undefined)).body.model, 'openai/gpt-oss-20b');
  assert.equal((await chat(undefined)).body.reasoning_effort, 'low');
  assert.equal('reasoning_effort' in (await chat('outro/modelo')).body, false);
});
