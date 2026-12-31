'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Anthropic = require('@anthropic-ai/sdk');
const { createAiGateway } = require('../src/ai/ai-gateway');
const { createCostTracker } = require('../src/ai/cost-tracker');
const { buildModelChains, parseChain, parseEntry } = require('../src/ai/model-chain');
const { createAnthropicProvider } = require('../src/ai/providers/anthropic');
const { createOpenAiCompatibleProvider } = require('../src/ai/providers/openai-compatible');
const { messagesToOpenAi, responseFromOpenAi } = require('../src/ai/providers/openai-format');
const { runWithContext } = require('../src/ai/request-context');
const { createUsageLimits } = require('../src/ai/usage-limits');
const { createDeepseekClient } = require('../src/ai/deepseek-client');
const { createOllamaClient } = require('../src/ai/ollama-client');
const { createFakeFirebase } = require('./helpers/fake-firebase');

const TOOLS = [{
  description: 'Soma dos gastos de um mês.',
  name: 'resumo_do_mes',
  parameters: { additionalProperties: false, properties: { mes: { type: 'string' } }, type: 'object' },
}];
const TURN = [
  { content: 'Você é o assistente.', role: 'system' },
  { content: 'quanto gastei?', role: 'user' },
  { content: '', role: 'assistant', toolCalls: [{ args: { mes: '2026-09' }, id: 'c1', name: 'resumo_do_mes' }] },
  { content: '{"total":120}', name: 'resumo_do_mes', role: 'tool', toolCallId: 'c1' },
];

function fakeHttp(responses) {
  const requests = [];

  return {
    post: async (url, body, options) => {
      requests.push({ body, options, url });

      const next = responses.shift();

      if (next instanceof Error) throw next;

      return { data: next };
    },
    requests,
  };
}

function httpFailure(status) {
  return Object.assign(new Error(`falha ${status}`), { response: { status } });
}

// ----- Formato comum ---------------------------------------------------------------------

test('formato comum: a chamada de ferramenta e o resultado dela viram o formato de chat completions', () => {
  assert.deepEqual(messagesToOpenAi(TURN), [
    { content: 'Você é o assistente.', role: 'system' },
    { content: 'quanto gastei?', role: 'user' },
    {
      content: null,
      role: 'assistant',
      tool_calls: [{ function: { arguments: '{"mes":"2026-09"}', name: 'resumo_do_mes' }, id: 'c1', type: 'function' }],
    },
    { content: '{"total":120}', role: 'tool', tool_call_id: 'c1' },
  ]);
});

test('formato comum: lê o pedido de ferramenta, e argumento que não é JSON fica marcado em vez de rodar', () => {
  const parsed = responseFromOpenAi({
    choices: [{
      finish_reason: 'tool_calls',
      message: {
        content: null,
        tool_calls: [
          { function: { arguments: '{"mes":"2026-09"}', name: 'resumo_do_mes' }, id: 'a' },
          { function: { arguments: '{mes:', name: 'resumo_do_mes' } },
        ],
      },
    }],
    usage: { completion_tokens: 9, prompt_tokens: 40 },
  });

  assert.equal(parsed.stopReason, 'tool_calls');
  assert.deepEqual(parsed.toolCalls, [
    { args: { mes: '2026-09' }, id: 'a', name: 'resumo_do_mes' },
    { args: {}, id: 'call_2', invalid: true, name: 'resumo_do_mes' },
  ]);
  assert.deepEqual(parsed.usage, { inputTokens: 40, outputTokens: 9 });
});

test('formato comum: resposta cortada pelo limite não aproveita chamada pela metade; filtro de conteúdo é recusa', () => {
  const cut = responseFromOpenAi({
    choices: [{ finish_reason: 'length', message: { content: 'Você gastou', tool_calls: [{ function: { arguments: '{"mes"', name: 'resumo_do_mes' }, id: 'a' }] } }],
  });

  assert.equal(cut.stopReason, 'length');
  assert.deepEqual(cut.toolCalls, []);
  assert.equal(responseFromOpenAi({ choices: [{ finish_reason: 'content_filter', message: { content: '' } }] }).stopReason, 'refusal');
  assert.equal(responseFromOpenAi({ choices: [{ finish_reason: 'stop', message: { content: ' oi ' } }] }).text, 'oi');
});

// ----- Provedor compatível com OpenAI ----------------------------------------------------

test('provedor compatível: monta o pedido com as ferramentas e a chave, e não grava nada além disso', async () => {
  const http = fakeHttp([{ choices: [{ finish_reason: 'stop', message: { content: 'R$ 120,00' } }], usage: { completion_tokens: 5, prompt_tokens: 30 } }]);
  const provider = createOpenAiCompatibleProvider({ apiKey: 'chave', baseUrl: 'https://api.exemplo.com/v1/', httpClient: http, name: 'openai', sendTemperature: false, tokenParam: 'max_completion_tokens' });
  const result = await provider.chat({ maxTokens: 300, messages: TURN, model: 'modelo-x', timeoutMs: 900, tools: TOOLS });
  const [{ body, options, url }] = http.requests;

  assert.equal(result.text, 'R$ 120,00');
  assert.equal(url, 'https://api.exemplo.com/v1/chat/completions');
  assert.equal(options.headers.Authorization, 'Bearer chave');
  assert.equal(options.timeout, 900);
  assert.equal(body.model, 'modelo-x');
  assert.equal(body.max_completion_tokens, 300);
  assert.equal('max_tokens' in body, false);
  assert.equal('temperature' in body, false);
  assert.equal(body.tool_choice, 'auto');
  assert.equal(body.tools[0].function.name, 'resumo_do_mes');
});

test('provedor compatível: endereço sem HTTPS fora da rede própria não é usado', async () => {
  const open = createOpenAiCompatibleProvider({ apiKey: 'chave', baseUrl: 'http://api.exemplo.com/v1', name: 'compat' });
  const local = createOpenAiCompatibleProvider({ baseUrl: 'http://localhost:8000/v1', name: 'compat', requiresKey: false });
  const noKey = createOpenAiCompatibleProvider({ baseUrl: 'https://api.exemplo.com/v1', name: 'gemini' });

  assert.equal(open.configured(), false);
  assert.equal(local.configured(), true);
  assert.equal(noKey.configured(), false);
  await assert.rejects(open.chat({ messages: [], model: 'm' }), /not_configured/);
});

test('provedor compatível: limite de uso passa a vez; erro do servidor permite nova tentativa', async () => {
  const http = fakeHttp([httpFailure(429), httpFailure(503), Object.assign(new Error('timeout of 900ms exceeded'), { code: 'ECONNABORTED' })]);
  const provider = createOpenAiCompatibleProvider({ apiKey: 'chave', baseUrl: 'https://api.exemplo.com/v1', httpClient: http, name: 'openai' });
  const errors = [];

  for (let i = 0; i < 3; i += 1) {
    errors.push(await provider.chat({ messages: [], model: 'm' }).catch((err) => err));
  }

  assert.deepEqual(errors.map((err) => [err.code, err.retryable, err.status]), [
    ['rate_limit', false, 429],
    [null, true, 503],
    ['timeout', false, null],
  ]);
});

// ----- Anthropic --------------------------------------------------------------------------

function fakeAnthropic(responses) {
  const calls = [];
  const create = (endpoint) => async (body, options) => {
    calls.push({ body, endpoint, options });

    const next = responses.shift();

    if (next instanceof Error) throw next;

    return next;
  };

  return { beta: { messages: { create: create('beta') } }, calls, messages: { create: create('messages') } };
}

const TOOL_USE_RESPONSE = {
  content: [
    { signature: 'abc', thinking: '', type: 'thinking' },
    { text: 'Vou olhar.', type: 'text' },
    { id: 'toolu_1', input: { mes: '2026-09' }, name: 'resumo_do_mes', type: 'tool_use' },
  ],
  model: 'claude-haiku-5-5',
  stop_reason: 'tool_use',
  usage: { input_tokens: 400, output_tokens: 60 },
};

test('Anthropic: instruções de sistema, ferramentas e esforço vão nos campos certos, sem temperatura', async () => {
  const client = fakeAnthropic([TOOL_USE_RESPONSE]);
  const provider = createAnthropicProvider({ client, sdk: Anthropic });
  const result = await provider.chat({ effort: 'low', maxTokens: 300, messages: TURN.slice(0, 2), model: 'claude-haiku-5-5', temperature: 0.4, timeoutMs: 7000, tools: TOOLS });
  const [{ body, endpoint, options }] = client.calls;

  assert.equal(endpoint, 'messages');
  assert.equal(options.timeout, 7000);
  assert.equal(body.system, 'Você é o assistente.');
  assert.deepEqual(body.messages, [{ content: 'quanto gastei?', role: 'user' }]);
  assert.deepEqual(body.tools, [{ description: TOOLS[0].description, input_schema: TOOLS[0].parameters, name: 'resumo_do_mes' }]);
  assert.deepEqual(body.output_config, { effort: 'low' });
  assert.equal(body.max_tokens, 4096, 'o raciocínio conta no limite, então o piso é maior que a resposta');
  assert.equal('temperature' in body, false);
  assert.equal('fallbacks' in body, false, 'este modelo não tem troca automática por recusa');
  assert.equal(result.stopReason, 'tool_calls');
  assert.equal(result.text, 'Vou olhar.');
  assert.deepEqual(result.toolCalls, [{ args: { mes: '2026-09' }, id: 'toolu_1', name: 'resumo_do_mes' }]);
  assert.deepEqual(result.usage, { inputTokens: 400, outputTokens: 60 });
});

test('Anthropic: as instruções fixas vão marcadas para cache, e o que muda a cada pedido vem depois, sem marca', async () => {
  const client = fakeAnthropic([{
    content: [{ text: 'Oi.', type: 'text' }],
    stop_reason: 'end_turn',
    usage: { cache_creation_input_tokens: 2000, cache_read_input_tokens: 0, input_tokens: 150, output_tokens: 10 },
  }, {
    content: [{ text: 'Oi de novo.', type: 'text' }],
    stop_reason: 'end_turn',
    usage: { cache_creation_input_tokens: 0, cache_read_input_tokens: 2000, input_tokens: 150, output_tokens: 10 },
  }]);
  const provider = createAnthropicProvider({ client, sdk: Anthropic });
  const messages = [
    { cache: true, content: 'Instruções iguais para todo mundo.', role: 'system' },
    { content: 'Hoje é sexta-feira.', role: 'system' },
    { content: 'oi', role: 'user' },
  ];
  const first = await provider.chat({ messages, model: 'claude-haiku-5-5', tools: TOOLS });
  const second = await provider.chat({ messages, model: 'claude-haiku-5-5', tools: TOOLS });

  assert.deepEqual(client.calls[0].body.system, [
    { cache_control: { type: 'ephemeral' }, text: 'Instruções iguais para todo mundo.', type: 'text' },
    { text: 'Hoje é sexta-feira.', type: 'text' },
  ]);
  assert.deepEqual(client.calls[0].body.tools, client.calls[1].body.tools, 'as ferramentas vêm antes das instruções e não mudam entre pedidos');
  // O controle de custos usa uma tarifa só: gravar no cache conta 1,25 e ler dele conta 0,1.
  assert.deepEqual(first.usage, { inputTokens: 150 + 2500, outputTokens: 10 });
  assert.deepEqual(second.usage, { cachedTokens: 2000, inputTokens: 150 + 200, outputTokens: 10 });
});

test('Anthropic: na volta, o que o modelo devolveu segue intacto e os resultados vão juntos em uma mensagem', async () => {
  const client = fakeAnthropic([{ content: [{ text: 'Foram R$ 120,00.', type: 'text' }], stop_reason: 'end_turn', usage: { input_tokens: 500, output_tokens: 20 } }]);
  const provider = createAnthropicProvider({ client, sdk: Anthropic });
  const raw = { content: TOOL_USE_RESPONSE.content, provider: 'anthropic' };

  await provider.chat({
    messages: [
      ...TURN.slice(0, 2),
      { content: 'Vou olhar.', raw, role: 'assistant', toolCalls: [{ args: { mes: '2026-09' }, id: 'toolu_1', name: 'resumo_do_mes' }, { args: {}, id: 'toolu_2', name: 'resumo_do_mes' }] },
      { content: '{"total":120}', name: 'resumo_do_mes', role: 'tool', toolCallId: 'toolu_1' },
      { content: 'mês inválido', isError: true, name: 'resumo_do_mes', role: 'tool', toolCallId: 'toolu_2' },
    ],
    model: 'claude-haiku-5-5',
    tools: TOOLS,
  });

  const [{ body }] = client.calls;

  assert.equal(body.messages.length, 3);
  assert.equal(body.messages[1].content, TOOL_USE_RESPONSE.content, 'inclusive o bloco de raciocínio, sem edição');
  assert.deepEqual(body.messages[2], {
    content: [
      { content: '{"total":120}', tool_use_id: 'toolu_1', type: 'tool_result' },
      { content: 'mês inválido', is_error: true, tool_use_id: 'toolu_2', type: 'tool_result' },
    ],
    role: 'user',
  });
});

test('Anthropic: conversa vinda de outro provedor é montada do zero, e nunca começa por uma resposta', async () => {
  const client = fakeAnthropic([{ content: [{ text: 'ok', type: 'text' }], stop_reason: 'end_turn', usage: {} }]);
  const provider = createAnthropicProvider({ client, sdk: Anthropic });

  await provider.chat({
    messages: [{ content: 'resposta antiga', role: 'assistant' }, { content: '', role: 'user' }, ...TURN.slice(1)],
    model: 'claude-haiku-5-5',
  });

  assert.deepEqual(client.calls[0].body.messages, [
    { content: 'quanto gastei?', role: 'user' },
    { content: [{ id: 'c1', input: { mes: '2026-09' }, name: 'resumo_do_mes', type: 'tool_use' }], role: 'assistant' },
    { content: [{ content: '{"total":120}', tool_use_id: 'c1', type: 'tool_result' }], role: 'user' },
  ]);
});

test('Anthropic: nos modelos que podem recusar, a troca automática de modelo vai ligada; dá para desligar', async () => {
  const answer = { content: [{ text: 'ok', type: 'text' }], model: 'claude-opus-5-6', stop_reason: 'end_turn', usage: {} };
  const on = fakeAnthropic([answer]);
  const off = fakeAnthropic([answer]);

  await createAnthropicProvider({ client: on, sdk: Anthropic }).chat({ messages: TURN.slice(0, 2), model: 'claude-opus-5-6' });
  await createAnthropicProvider({ client: off, refusalFallback: false, sdk: Anthropic }).chat({ messages: TURN.slice(0, 2), model: 'claude-opus-5-6' });

  assert.equal(on.calls[0].endpoint, 'beta');
  assert.equal(on.calls[0].body.fallbacks, 'default');
  assert.deepEqual(on.calls[0].body.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(off.calls[0].endpoint, 'messages');
  assert.equal('fallbacks' in off.calls[0].body, false);
});

test('Anthropic: recusa, corte pelo limite e ferramenta fora de hora não viram chamada de ferramenta', async () => {
  const toolBlock = { id: 't', input: {}, name: 'resumo_do_mes', type: 'tool_use' };
  const client = fakeAnthropic([
    { content: [], stop_reason: 'refusal', usage: {} },
    { content: [{ text: 'Você gas', type: 'text' }, toolBlock], stop_reason: 'max_tokens', usage: {} },
    { content: [toolBlock], stop_reason: 'pause_turn', usage: {} },
  ]);
  const provider = createAnthropicProvider({ client, sdk: Anthropic });
  const results = [];

  for (let i = 0; i < 3; i += 1) {
    results.push(await provider.chat({ messages: TURN.slice(0, 2), model: 'claude-haiku-5-5' }));
  }

  assert.deepEqual(results.map((item) => [item.stopReason, item.toolCalls.length]), [['refusal', 0], ['length', 0], ['other', 0]]);
});

test('Anthropic: cada erro do SDK vira o tipo certo de falha', async () => {
  const headers = new Headers();
  const failures = [
    Anthropic.APIError.generate(429, { error: { message: 'm', type: 'rate_limit_error' }, type: 'error' }, 'm', headers),
    Anthropic.APIError.generate(529, { error: { message: 'm', type: 'overloaded_error' }, type: 'error' }, 'm', headers),
    Anthropic.APIError.generate(401, { error: { message: 'm', type: 'authentication_error' }, type: 'error' }, 'm', headers),
    Anthropic.APIError.generate(404, { error: { message: 'm', type: 'not_found_error' }, type: 'error' }, 'm', headers),
    Anthropic.APIError.generate(400, { error: { message: 'm', type: 'invalid_request_error' }, type: 'error' }, 'm', headers),
    new Anthropic.APIConnectionTimeoutError(),
    new Anthropic.APIConnectionError({ message: 'sem rede' }),
  ];
  const provider = createAnthropicProvider({ client: fakeAnthropic([...failures]), sdk: Anthropic });
  const errors = [];

  for (let i = 0; i < failures.length; i += 1) {
    errors.push(await provider.chat({ messages: TURN.slice(0, 2), model: 'claude-haiku-5-5' }).catch((err) => err));
  }

  assert.deepEqual(errors.map((err) => [err.code, err.retryable]), [
    ['rate_limit', false],
    [null, true],
    ['auth', false],
    ['model_not_found', false],
    ['bad_request', false],
    ['timeout', false],
    ['network', true],
  ]);
  assert.equal(createAnthropicProvider({}).configured(), false);
});

// ----- Outros clientes com ferramentas ----------------------------------------------------

test('DeepSeek e Ollama: as ferramentas seguem no pedido e a chamada volta no formato comum', async () => {
  const http = fakeHttp([{ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ function: { arguments: '{"mes":"2026-09"}', name: 'resumo_do_mes' }, id: 'd1' }] } }] }]);
  const deepseek = createDeepseekClient({ config: { deepseek: { apiKey: 'k', baseUrl: 'https://api.exemplo', model: 'padrao' } }, httpClient: http });
  const fetched = [];
  const ollama = createOllamaClient({
    config: { ollama: { baseUrl: 'http://localhost:11434', model: 'local' } },
    fetchImpl: async (url, options) => {
      fetched.push(JSON.parse(options.body));

      return { json: async () => ({ eval_count: 4, message: { content: '', tool_calls: [{ function: { arguments: { mes: '2026-09' }, name: 'resumo_do_mes' } }] }, prompt_eval_count: 20 }), ok: true };
    },
  });
  const fromDeepseek = await deepseek.chat({ messages: TURN, model: 'outro-modelo', tools: TOOLS });
  const fromOllama = await ollama.chat({ maxTokens: 200, messages: TURN, temperature: 0.2, timeoutMs: 1000, tools: TOOLS });

  assert.equal(http.requests[0].body.model, 'outro-modelo');
  assert.equal(http.requests[0].body.tools.length, 1);
  assert.deepEqual(fromDeepseek.toolCalls, [{ args: { mes: '2026-09' }, id: 'd1', name: 'resumo_do_mes' }]);
  assert.deepEqual(fetched[0].messages[2].tool_calls, [{ function: { arguments: { mes: '2026-09' }, name: 'resumo_do_mes' } }]);
  assert.deepEqual(fetched[0].messages[3], { content: '{"total":120}', role: 'tool', tool_name: 'resumo_do_mes' });
  assert.equal('format' in fetched[0], false);
  assert.deepEqual(fromOllama.toolCalls, [{ args: { mes: '2026-09' }, id: 'call_1', name: 'resumo_do_mes' }]);
  assert.equal(fromOllama.stopReason, 'tool_calls');
});

// ----- Fila de modelos ---------------------------------------------------------------------

test('fila de modelos: lê "provedor:modelo@entrada/saida" e recusa o que não entende', () => {
  assert.deepEqual(parseEntry('anthropic:claude-haiku-5-5@0.10/0.50'), {
    model: 'claude-haiku-5-5',
    price: { inputUsdPerMTok: 0.1, outputUsdPerMTok: 0.5 },
    provider: 'anthropic',
  });
  assert.deepEqual(parseEntry(' groq:qwen/qwen3.8-27b '), { model: 'qwen/qwen3.8-27b', price: null, provider: 'groq' });
  assert.deepEqual(parseEntry('ollama:qwen3.5:9b'), { model: 'qwen3.5:9b', price: null, provider: 'ollama' });
  assert.equal(parseEntry('desconhecido:modelo'), null);
  assert.equal(parseEntry('openai:'), null);
  assert.equal(parseEntry('openai:gpt@barato'), null, 'preço ilegível não vira modelo sem preço');
  // A vírgula separa os modelos da fila, então o preço usa ponto.
  assert.deepEqual(parseChain('gemini:g-1@0.3/2.5 , x , openai:o-1@1/4').invalid, ['x']);
  assert.equal(parseChain('gemini:g-1@0.3/2.5 , x , openai:o-1@1/4').entries.length, 2);
  assert.equal(parseChain('gemini:g-1@0,3/2,5').entries.length, 0, 'preço com vírgula não é aceito pela metade');
});

test('fila de modelos: o terceiro preço é o da entrada lida do cache, menos na Anthropic, que já desconta na contagem', () => {
  const cached = { cachedInputUsdPerMTok: 0.006, inputUsdPerMTok: 0.3, outputUsdPerMTok: 1.2 };

  assert.deepEqual(parseEntry('deepseek:deepseek-flash@0.30/1.20/0.006').price, cached);
  assert.deepEqual(parseEntry('anthropic:claude-haiku-5-5@0.10/0.50/0.01').price, { inputUsdPerMTok: 0.1, outputUsdPerMTok: 0.5 });
  assert.equal(parseEntry('deepseek:deepseek-flash@0.30'), null, 'um preço só não basta');
  assert.equal(parseEntry('deepseek:deepseek-flash@0.30/1.20/x'), null);
  assert.equal(parseEntry('deepseek:deepseek-flash@0.30/1.20/0.006/1'), null);
});

const CHAIN_CONFIG = {
  ai: { models: {}, textProvider: 'groq' },
  anthropic: { apiKey: 'k' },
  deepseek: { model: 'ds' },
  gemini: { apiKey: 'k', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  groqApiKey: 'k',
  groqFallbackModel: 'reserva',
  groqTextModel: 'conversa',
  openai: { apiKey: '', baseUrl: 'https://api.openai.com/v1' },
};

test('fila de modelos: sem AI_MODELS vale a fila de sempre, com os nomes que o controle de custos já conhece', () => {
  const groqClient = { chatCompletion: async () => ({}) };
  const { chains } = buildModelChains({ config: CHAIN_CONFIG, groqClient });

  assert.deepEqual(chains.chat.map((item) => item.name), ['groq-text', 'groq-fallback']);
  assert.equal(chains.fast, chains.chat);
  assert.equal(chains.smart, chains.chat);

  const ollama = buildModelChains({ config: { ...CHAIN_CONFIG, ollama: { baseUrl: 'http://localhost:11434', model: 'local' } }, ollamaClient: { chat: async () => ({}) } });

  assert.deepEqual(ollama.chains.chat.map((item) => [item.name, item.free]), [['ollama', true]]);
});

test('fila de modelos: cada papel tem a sua fila, e só entra quem tem chave configurada', () => {
  const config = {
    ...CHAIN_CONFIG,
    ai: { models: { chat: 'anthropic:claude-opus-5-6@4/20, groq:conversa, openai:o-1@1/4', fast: 'gemini:g-1@0.3/2.5, zzz' }, textProvider: 'groq' },
  };
  const { chains, invalid } = buildModelChains({ config, groqClient: { chatCompletion: async () => ({}) } });

  assert.deepEqual(invalid, ['zzz']);
  assert.deepEqual(chains.chat.map((item) => [item.name, item.available()]), [
    ['anthropic:claude-opus-5-6', true],
    ['groq-text', true],
    ['openai:o-1', false],
  ]);
  assert.deepEqual(chains.chat[0].price, { inputUsdPerMTok: 4, outputUsdPerMTok: 20 });
  assert.deepEqual(chains.fast.map((item) => item.name), ['gemini:g-1']);
  assert.equal(chains.smart, chains.chat);
});

// ----- Custos por modelo -------------------------------------------------------------------

function createTracker(seed = {}) {
  const firebase = createFakeFirebase(seed);
  const tracker = createCostTracker({
    config: { budget: { monthlyBrl: 60, textBrl: 35 }, pricing: { usdBrlRate: 5 }, timeZone: 'America/Sao_Paulo' },
    db: {},
    firebaseOps: firebase.ops,
    logger: { warn() {} },
    now: () => new Date('2026-09-25T15:00:00.000Z'),
  });

  return { firebase, tracker };
}

test('custos: modelo escolhido na configuração usa a própria tarifa e aparece no uso por modelo', async () => {
  const { firebase, tracker } = createTracker();
  const price = { inputUsdPerMTok: 4, outputUsdPerMTok: 20 };
  const reserved = await tracker.reserve('anthropic:claude-opus-5-6', { inputTokens: 1000, outputTokens: 500 }, { price });

  assert.equal(reserved.allowed, true);
  // (1000 × 4 + 500 × 20) / 1e6 × 5 = 0,07
  assert.equal(reserved.reservation.amount, 0.07);

  const cost = await tracker.settle(reserved.reservation, { inputTokens: 2000, outputTokens: 100, requests: 1 });
  const ledger = firebase.getValue('sistema/custosIA/2026-09');

  assert.equal(cost, 0.05);
  assert.equal(ledger.total, 0.05);
  assert.equal(ledger.reservasAbertas, 0);
  assert.deepEqual(ledger.modelos['anthropic_claude-opus-5-6'], { chamadas: 1, custo: 0.05, entrada: 2000, saida: 100 });
});

test('custos: modelo sem tarifa não roda, e o teto mensal vale para qualquer modelo', async () => {
  const { tracker } = createTracker({ sistema: { custosIA: { '2026-09': { buckets: { texto: { chamadas: 9, custo: 34.99 } }, total: 59.99 } } } });
  const price = { inputUsdPerMTok: 4, outputUsdPerMTok: 20 };

  assert.deepEqual(await tracker.reserve('openai:o-1', { inputTokens: 10, outputTokens: 10 }), { allowed: false, reason: 'tarifa_nao_configurada' });
  assert.deepEqual(await tracker.reserve('openai:o-1', { inputTokens: 10, outputTokens: 10 }, { price: { inputUsdPerMTok: 1 } }), { allowed: false, reason: 'tarifa_nao_configurada' });
  assert.deepEqual(await tracker.reserve('anthropic:claude-opus-5-6', { inputTokens: 1000, outputTokens: 500 }, { price }), { allowed: false, reason: 'limite_mensal' });
});

// ----- Limite por pessoa -------------------------------------------------------------------

function createLimits({ limits = { dailyCalls: 3, dailyTokens: 1000, monthlyBrl: 1 }, opsOverrides = {}, seed = {} } = {}) {
  const firebase = createFakeFirebase(seed);
  const clock = { now: new Date('2026-09-25T15:00:00.000Z') };
  const usage = createUsageLimits({
    config: { ai: { userLimits: limits }, timeZone: 'America/Sao_Paulo' },
    db: {},
    firebaseOps: { ...firebase.ops, ...opsOverrides },
    logger: { warn() {} },
    now: () => clock.now,
  });

  return { clock, firebase, usage };
}

test('limite por pessoa: conta chamadas e tokens do dia e o custo do mês, sem guardar conteúdo', async () => {
  const { clock, firebase, usage } = createLimits();

  assert.deepEqual(await usage.check('111111'), { allowed: true });
  await usage.record('111111', { costBrl: 0.2, tokens: 400 });
  await usage.record('111111', { costBrl: 0.3, tokens: 500 });
  assert.deepEqual(firebase.getValue('grupos/SALVAMONEY/usuarios/111111/usoIA/2026-09'), {
    chamadas: 2,
    custo: 0.5,
    dias: { 25: { chamadas: 2, tokens: 900 } },
    tokens: 900,
  });
  assert.deepEqual(await usage.check('111111'), { allowed: true });
  await usage.record('111111', { costBrl: 0.1, tokens: 200 });
  assert.deepEqual(await usage.check('111111'), { allowed: false, reason: 'limite_diario_usuario' });
  assert.deepEqual(await usage.check('222222'), { allowed: true }, 'o limite de uma pessoa não pesa na outra');

  clock.now = new Date('2026-09-26T15:00:00.000Z');
  assert.deepEqual(await usage.check('111111'), { allowed: true }, 'no dia seguinte o contador do dia recomeça');
  await usage.record('111111', { costBrl: 0.5, tokens: 10 });
  assert.deepEqual(await usage.check('111111'), { allowed: false, reason: 'limite_mensal_usuario' });

  clock.now = new Date('2026-10-01T15:00:00.000Z');
  assert.deepEqual(await usage.check('111111'), { allowed: true }, 'no mês seguinte o custo recomeça');
});

test('limite por pessoa: zero desliga o teto; sem conseguir ler o contador, a IA não é chamada', async () => {
  const free = createLimits({ limits: { dailyCalls: 0, dailyTokens: 0, monthlyBrl: 0 } });

  await free.usage.record('111111', { costBrl: 50, tokens: 9e6 });
  assert.deepEqual(await free.usage.check('111111'), { allowed: true });
  assert.deepEqual(await free.usage.check(''), { allowed: true }, 'tarefa do sistema, sem conta');

  const broken = createLimits({ opsOverrides: { get: async () => { throw new Error('banco fora'); } } });

  assert.deepEqual(await broken.usage.check('111111'), { allowed: false, reason: 'controle_indisponivel' });
});

// ----- Conversa com ferramentas pelo gateway -----------------------------------------------

function chatGateway({ anthropic, costTracker = null, groq, models = 'anthropic:claude-haiku-5-5@0.1/0.5, groq:conversa', usageLimits = null } = {}) {
  return createAiGateway({
    anthropicProvider: anthropic,
    config: {
      ...CHAIN_CONFIG,
      ai: { maxRetries: 1, models: { chat: models }, textProvider: 'groq' },
      features: { conversationalAi: true },
      groqTextTimeoutMs: 300,
    },
    costTracker,
    groqClient: groq,
    logger: { info() {}, warn() {} },
    usageLimits,
  });
}

function fakeChatProvider(responses, name = 'anthropic') {
  const calls = [];

  return {
    calls,
    chat: async (request) => {
      calls.push(request);

      const next = responses.shift();

      if (next instanceof Error) throw next;

      return next;
    },
    chatCompletion: async (request) => {
      calls.push(request);

      const next = responses.shift();

      if (next instanceof Error) throw next;

      return next;
    },
    configured: () => true,
    name,
  };
}

const CONSENTED = { aiConsent: true, tag: '111111' };

test('gateway: a conversa com ferramentas devolve o pedido de chamada do primeiro modelo da fila', async () => {
  const anthropic = fakeChatProvider([{ raw: { content: [], provider: 'anthropic' }, stopReason: 'tool_calls', text: '', toolCalls: [{ args: { mes: '2026-09' }, id: 't1', name: 'resumo_do_mes' }], usage: { inputTokens: 300, outputTokens: 20 } }]);
  const reserved = [];
  const costTracker = {
    reserve: async (...args) => { reserved.push(args); return { allowed: true, reservation: { id: 1 } }; },
    settle: async () => 0.01,
  };
  const recorded = [];
  const usageLimits = { check: async () => ({ allowed: true }), record: async (...args) => recorded.push(args) };
  const gateway = chatGateway({ anthropic, costTracker, groq: fakeChatProvider([]), usageLimits });
  const result = await runWithContext(CONSENTED, () => gateway.chat({ effort: 'low', messages: TURN.slice(0, 2), tools: TOOLS }));

  assert.equal(result.ok, true);
  assert.equal(result.provider, 'anthropic:claude-haiku-5-5');
  assert.deepEqual(result.message.toolCalls, [{ args: { mes: '2026-09' }, id: 't1', name: 'resumo_do_mes' }]);
  assert.equal(anthropic.calls[0].model, 'claude-haiku-5-5');
  assert.equal(anthropic.calls[0].effort, 'low');
  assert.deepEqual(anthropic.calls[0].tools, TOOLS);
  assert.equal(reserved[0][0], 'anthropic:claude-haiku-5-5');
  assert.deepEqual(reserved[0][2], { price: { inputUsdPerMTok: 0.1, outputUsdPerMTok: 0.5 } });
  assert.deepEqual(recorded, [['111111', { costBrl: 0.01, tokens: 320 }]]);
});

test('gateway: falha, recusa ou resposta cortada no primeiro modelo passam a conversa para o próximo', async () => {
  for (const bad of [
    Object.assign(new Error('http_429'), { code: 'rate_limit', retryable: false }),
    { stopReason: 'refusal', text: '', toolCalls: [], usage: {} },
    { stopReason: 'length', text: 'Você gas', toolCalls: [], usage: {} },
    { stopReason: 'interrupted', text: 'Você gas', toolCalls: [], usage: {} },
    { stopReason: 'end', text: '   ', toolCalls: [], usage: {} },
  ]) {
    const anthropic = fakeChatProvider([bad]);
    const groq = fakeChatProvider([{ stopReason: 'end', text: 'Foram R$ 120,00.', toolCalls: [], usage: {} }]);
    const result = await runWithContext(CONSENTED, () => chatGateway({ anthropic, groq }).chat({ messages: TURN, tools: TOOLS }));

    assert.equal(result.ok, true);
    assert.equal(result.provider, 'groq-text');
    assert.equal(result.message.content, 'Foram R$ 120,00.');
    assert.equal(groq.calls[0].model, 'conversa');
    assert.equal(groq.calls[0].messages.length, 4, 'a conversa inteira segue para o próximo modelo');
  }
});

test('gateway: sem consentimento, com o teto da pessoa atingido ou sem tarifa, nenhum modelo é chamado', async () => {
  const anthropic = fakeChatProvider([]);
  const groq = fakeChatProvider([]);
  const blocked = { check: async () => ({ allowed: false, reason: 'limite_diario_usuario' }), record: async () => {} };
  const noPrice = { reserve: async () => ({ allowed: false, reason: 'tarifa_nao_configurada' }), settle: async () => 0 };

  assert.deepEqual(await runWithContext({ aiConsent: false, tag: '111111' }, () => chatGateway({ anthropic, groq }).chat({ messages: TURN })), { ok: false, reason: 'sem_consentimento' });
  assert.deepEqual(await runWithContext(CONSENTED, () => chatGateway({ anthropic, groq, usageLimits: blocked }).chat({ messages: TURN })), { ok: false, reason: 'limite_diario_usuario' });
  assert.deepEqual(await runWithContext(CONSENTED, () => chatGateway({ anthropic, costTracker: noPrice, groq }).chat({ messages: TURN })), { ok: false, reason: 'tarifa_nao_configurada' });
  assert.equal(anthropic.calls.length + groq.calls.length, 0);
});

test('gateway: apelidos saem trocados, campos proibidos do resultado da ferramenta não saem, e os nomes voltam', async () => {
  const anthropic = fakeChatProvider([{ stopReason: 'end', text: 'PESSOA_1 te deve R$ 30,00.', toolCalls: [], usage: {} }]);
  const gateway = chatGateway({ anthropic, groq: fakeChatProvider([]) });
  const result = await runWithContext(CONSENTED, () => gateway.chat({
    messages: [
      { content: 'quanto o Carlos me deve? meu código é 111111', role: 'user' },
      { content: '', role: 'assistant', toolCalls: [{ args: { amigo: 'PESSOA_1' }, id: 't1', name: 'saldo_com_amigo' }] },
      { content: JSON.stringify({ amigo: 'Carlos', devendo: 30, phone: '5511922222222', tag: '222222' }), name: 'saldo_com_amigo', role: 'tool', toolCallId: 't1' },
    ],
    privacy: { nicknames: ['Carlos', 'Bia'] },
  }));
  const [sent] = anthropic.calls;

  assert.equal(sent.messages[0].content, 'quanto o PESSOA_1 me deve? meu código é [tag]');
  assert.deepEqual(sent.messages[1].toolCalls, [{ args: { amigo: 'PESSOA_1' }, id: 't1', name: 'saldo_com_amigo' }]);
  assert.deepEqual(JSON.parse(sent.messages[2].content), { amigo: 'PESSOA_1', devendo: 30 });
  assert.equal(sent.messages[2].toolCallId, 't1');
  assert.deepEqual(result.placeholders, { PESSOA_1: 'Carlos', PESSOA_2: 'Bia' });
  assert.deepEqual(gateway.describe().chat, ['anthropic:claude-haiku-5-5', 'groq:conversa']);
});

// ----- Avisos de configuração --------------------------------------------------------------

test('configuração: avisa de modelo sem chave, sem preço, sem câmbio ou fora do formato, sem mostrar segredos', () => {
  const { modelChainWarnings } = require('../src/config');
  const warnings = modelChainWarnings({
    ai: { models: { chat: 'anthropic:claude-opus-5-6, openai:o-1@1/4, zzz', fast: 'groq:conversa' } },
    features: { conversationalAi: true },
    groqApiKey: 'k',
    groqTextModel: 'conversa',
    openai: { apiKey: 'segredo-da-openai' },
    pricing: { usdBrlRate: null },
  });

  assert.deepEqual(warnings, [
    '⚠️ AI_MODELS tem 1 entrada(s) fora do formato provedor:modelo@entrada/saida. Elas foram ignoradas.',
    '⚠️ AI_MODELS usa anthropic sem ANTHROPIC_API_KEY. Os modelos desse provedor serão pulados.',
    '⚠️ AI_MODELS tem modelo sem preço (@entrada/saida). Sem preço, o controle de custos bloqueia as chamadas dele.',
    '⚠️ AI_MODELS tem preços em dólar, mas falta USD_BRL_RATE. As chamadas ficam bloqueadas até configurar.',
  ]);
  assert.doesNotMatch(warnings.join(), /segredo/);
  assert.deepEqual(modelChainWarnings({ ai: { models: {} }, features: {} }), []);
  assert.match(modelChainWarnings({ ai: { models: { chat: 'ollama:local' } }, features: {}, ollama: { baseUrl: 'http://localhost:11434' } }).join(), /FEATURE_CONVERSATIONAL_AI=true/);
});
