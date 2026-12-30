'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const axios = require('axios');
const { createDeepseekClient } = require('../src/ai/deepseek-client');
const { errorKind } = require('../src/ai/providers/provider-error');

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

test('resposta que parou no meio não é aproveitada, e cada motivo da DeepSeek tem o seu nome', async () => {
  const reply = (finish_reason, content = 'texto') => ({
    choices: [{ finish_reason, message: { content, tool_calls: [{ function: { arguments: '{}', name: 'panorama' }, id: 'a' }] } }],
    usage: { completion_tokens: 3, prompt_tokens: 7 },
  });

  for (const [finish, stopReason, toolCalls] of [
    ['tool_calls', 'tool_calls', 1],
    ['length', 'length', 0],
    ['insufficient_system_resource', 'interrupted', 0],
    ['aborted', 'interrupted', 0],
  ]) {
    const result = await createClient(reply(finish)).client.chat({ messages: [] });

    assert.deepEqual([result.stopReason, result.toolCalls.length], [stopReason, toolCalls], finish);
  }

  const filtered = await createClient({ choices: [{ finish_reason: 'content_filter', message: { content: '' } }] }).client.chat({ messages: [] });

  assert.equal(filtered.stopReason, 'refusal');
});

test('o que veio do cache da DeepSeek aparece separado, sem mudar o total de entrada', async () => {
  const usageOf = async (usage) => (await createClient({ choices: [{ message: { content: 'oi' } }], usage }).client.chat({ messages: [] })).usage;

  assert.deepEqual(
    await usageOf({ completion_tokens: 20, prompt_cache_hit_tokens: 2944, prompt_cache_miss_tokens: 56, prompt_tokens: 3000 }),
    { cachedTokens: 2944, inputTokens: 3000, outputTokens: 20 }
  );
  assert.deepEqual(await usageOf({ completion_tokens: 20, prompt_cache_hit_tokens: 0, prompt_tokens: 3000 }), { inputTokens: 3000, outputTokens: 20 });
});

test('cada erro da DeepSeek vira o tipo certo: sem saldo e pedido inválido não se repetem, limite de uso passa a vez', async () => {
  const failing = (status) => createDeepseekClient({
    config: { deepseek: { apiKey: 'x', baseUrl: 'https://api.example', model: 'm' } },
    httpClient: { post: async () => { throw Object.assign(new Error('texto do provedor'), { response: { status } }); } },
  });

  for (const [status, kind, retryable] of [
    [400, 'pedido_invalido', false], [401, 'autenticacao', false], [402, 'sem_saldo', false], [422, 'pedido_invalido', false],
    [429, 'limite_de_uso', false], [500, 'servidor', true], [503, 'servidor', true],
  ]) {
    await assert.rejects(failing(status).chat({ messages: [] }), (error) => {
      assert.deepEqual([errorKind(error), error.retryable, error.message], [kind, retryable, `http_${status}`]);

      return true;
    });
  }
});

test('enquanto o pedido espera a vez, a DeepSeek manda linhas em branco: o prazo vale mesmo assim, e a conexão fecha', async (t) => {
  let closed;
  const dropped = new Promise((resolve) => { closed = resolve; });
  const server = createServer((req, res) => {
    const beat = setInterval(() => res.write('\n'), 20);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.on('close', () => { clearInterval(beat); closed(true); });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const client = createDeepseekClient({
    config: { deepseek: { apiKey: 'x', baseUrl: `http://127.0.0.1:${server.address().port}`, model: 'm' } },
    httpClient: axios.create({ proxy: false }),
  });
  const startedAt = Date.now();

  await assert.rejects(client.chat({ messages: [], timeoutMs: 300 }), { code: 'timeout', retryable: false });
  assert.ok(Date.now() - startedAt < 2000);
  assert.equal(await dropped, true, 'a chamada abandonada não continua aberta');
});
