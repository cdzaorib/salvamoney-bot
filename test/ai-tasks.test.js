'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { createAiGateway } = require('../src/ai/ai-gateway');
const { buildModelChains, simpleReplyCost } = require('../src/ai/model-chain');
const { runWithContext } = require('../src/ai/request-context');
const { TASK_POLICIES, resolveTasks } = require('../src/ai/tasks');
const { featureWarnings, modelChainWarnings, taskWarnings } = require('../src/config');

const SRC = join(__dirname, '..', 'src');
const files = readdirSync(SRC, { recursive: true }).filter((file) => file.endsWith('.js')).map((file) => readFileSync(join(SRC, file), 'utf8'));
const consented = (fn) => runWithContext({ aiConsent: true, tag: '111111' }, fn);
const PRICES = { groqTextInputUsdPerMTok: 0.3, groqTextOutputUsdPerMTok: 0.6, usdBrlRate: 5 };

// Um gateway com um modelo por provedor de mentira, que guarda o que cada um recebeu.
function createGateway({ ai = {}, answers = {}, config = {} } = {}) {
  const calls = [];
  const provider = (name) => async (request) => {
    calls.push({ name, ...request });

    const answer = answers[request.model] ?? answers[name] ?? { stopReason: 'end', text: '{"ok":true}', toolCalls: [], usage: {} };

    if (answer instanceof Error) throw answer;

    return typeof answer === 'function' ? await answer(request) : answer;
  };
  const gateway = createAiGateway({
    anthropicProvider: { chat: provider('anthropic'), configured: () => true },
    config: { ai: { maxRetries: 0, ...ai }, features: { conversationalAi: true }, groqApiKey: 'x', pricing: PRICES, ...config },
    deepseekClient: { chat: provider('deepseek'), isConfigured: () => true },
    groqClient: { chatCompletion: provider('groq') },
    logger: { info() {}, warn() {} },
  });

  return { calls, gateway };
}

const ask = (gateway, task) => consented(() => gateway.complete({ messages: [{ content: 'oi', role: 'user' }], task }));

test('tarefas: toda chamada de IA do código está na tabela, com papel, limite de saída e tempo', () => {
  const used = new Set(files.flatMap((source) => [...source.matchAll(/\btask(?::| =) '([a-z_]+)'/g)].map(([, task]) => task)));

  used.delete('investment_research'); // busca na internet, sem modelo de IA

  for (const task of used) {
    assert.ok(TASK_POLICIES[task], `tarefa fora da tabela: ${task}`);
  }

  for (const [task, policy] of Object.entries(TASK_POLICIES)) {
    assert.ok(used.has(task) || task === 'quality_eval', `tarefa que ninguém usa: ${task}`);

    if (policy.chat) {
      assert.ok(['chat', 'fast', 'smart'].includes(policy.role) && policy.maxTokens >= 50 && policy.timeoutMs >= 500, task);
    }
  }
});

test('tarefas: o que é simples nunca está em um papel caro, e descrição de gasto não entra em fila nenhuma', () => {
  for (const task of ['agent_concept', 'agent_narrate', 'agent_summary', 'conversation_interpret', 'intent_router', 'savings_goal_tip']) {
    assert.equal(TASK_POLICIES[task].role, 'fast', task);
  }

  assert.equal(TASK_POLICIES.expense_category_classifier.chat, false);
  assert.equal(TASK_POLICIES.legacy_financial_text_parser.chat, false);
});

test('tarefas: papel, limite e tempo trocam por configuração; o que não dá para entender é ignorado', () => {
  const { invalid, tasks } = resolveTasks({
    maxTokens: 'agent_narrate:200, agent_chat:30',
    roles: 'financial_advice:chat, agent_chat:caro, expense_category_classifier:fast, nao_existe:fast',
    timeoutMs: 'agent_chat:20000, agent_narrate:6',
  });

  assert.equal(tasks.agent_narrate.maxTokens, 200);
  assert.equal(tasks.financial_advice.role, 'chat');
  assert.equal(tasks.agent_chat.timeoutMs, 20000);
  assert.deepEqual(tasks.agent_chat.chosen, { timeoutMs: true });
  assert.equal(tasks.agent_chat.maxTokens, TASK_POLICIES.agent_chat.maxTokens);
  assert.equal(tasks.expense_category_classifier.chat, false, 'configuração não libera uma tarefa que não pode sair');
  assert.deepEqual(invalid, [
    { entry: 'agent_chat:30', env: 'AI_TASK_MAX_TOKENS' },
    { entry: 'agent_chat:caro', env: 'AI_TASK_ROLES' },
    { entry: 'expense_category_classifier:fast', env: 'AI_TASK_ROLES' },
    { entry: 'nao_existe:fast', env: 'AI_TASK_ROLES' },
    { entry: 'agent_narrate:6', env: 'AI_TASK_TIMEOUT_MS' },
  ]);
  assert.deepEqual(resolveTasks().invalid, []);
  assert.deepEqual(resolveTasks({}).tasks.agent_chat, { ...TASK_POLICIES.agent_chat, chosen: {} });
});

test('gateway: cada tarefa vai para a fila do papel dela, com o limite de saída dela', async () => {
  const { calls, gateway } = createGateway({
    ai: {
      models: { chat: 'anthropic:conversa@4/20', fast: 'anthropic:barato@0.1/0.5', smart: 'anthropic:analise@8/40' },
      tasks: { maxTokens: 'weekly_financial_plan:900', roles: 'monthly_summary:fast' },
    },
  });

  for (const task of ['savings_goal_tip', 'conversation_reply', 'financial_advice', 'monthly_summary', 'weekly_financial_plan']) {
    assert.equal((await ask(gateway, task)).ok, true, task);
  }

  assert.deepEqual(calls.map(({ effort, maxTokens, model }) => [model, maxTokens, effort]), [
    ['barato', 200, 'low'], ['conversa', 400, 'low'], ['analise', 500, 'medium'], ['barato', 500, 'medium'], ['analise', 900, 'medium'],
  ]);
});

test('gateway: o tempo de uma chamada é o da tarefa; o do provedor vale quando foi configurado, e o escolhido para a tarefa vence', async () => {
  const slow = { stopReason: 'end', text: 'ok', toolCalls: [], usage: {} };
  const timeOf = async ({ ai, config }, task) => {
    const { calls, gateway } = createGateway({ ai: { models: { chat: 'anthropic:conversa@4/20' }, ...ai }, answers: { anthropic: slow }, config });

    await ask(gateway, task);

    return calls[0].timeoutMs;
  };
  const near = (value, expected) => assert.ok(value <= expected && value > expected - 200, `${value} perto de ${expected}`);

  near(await timeOf({}, 'financial_advice'), 8000);
  near(await timeOf({}, 'savings_goal_tip'), 2500);
  // O tempo do provedor maior que o prazo padrão da tarefa estica o prazo: senão a escolha não teria efeito.
  near(await timeOf({ config: { anthropic: { timeoutMs: 9000 } } }, 'savings_goal_tip'), 9000);
  near(await timeOf({ config: { anthropic: { timeoutMs: 700 } } }, 'financial_advice'), 700);
  near(await timeOf({ ai: { tasks: { timeoutMs: 'financial_advice:4000' } }, config: { anthropic: { timeoutMs: 9000 } } }, 'financial_advice'), 4000);
});

test('gateway: a conversa deixa tempo para o modelo reserva, e respeita o que falta do prazo de quem chamou', async () => {
  const { calls, gateway } = createGateway({
    ai: { chatDeadlineMs: 15000, models: { chat: 'anthropic:conversa@4/20' } },
    answers: { anthropic: { stopReason: 'end', text: 'oi', toolCalls: [], usage: {} } },
  });
  const chat = (options) => consented(() => gateway.chat({ messages: [{ content: 'oi', role: 'user' }], ...options }));

  await chat({});
  await chat({ maxWaitMs: 3000 });

  assert.equal(calls[0].timeoutMs, TASK_POLICIES.agent_chat.timeoutMs);
  assert.ok(calls[0].timeoutMs < 15000, 'sobra tempo para outro modelo');
  assert.ok(calls[1].timeoutMs <= 3000);
});

test('fila simples: sem AI_MODELS_FAST, só entram os modelos baratos de AI_MODELS, do mais barato para o mais caro', async () => {
  const { calls, gateway } = createGateway({
    ai: { models: { chat: 'anthropic:caro@4/20, deepseek:barato@0.15/0.60, groq:reserva@0.2/0.7' } },
    answers: { barato: Object.assign(new Error('x'), { code: 'rate_limit', status: 429 }), reserva: Object.assign(new Error('x'), { status: 500 }) },
  });
  const result = await ask(gateway, 'savings_goal_tip');

  assert.deepEqual(result, { ok: false, reason: 'erro_provedor' });
  assert.deepEqual(calls.map(({ model }) => model), ['barato', 'reserva'], 'os baratos falharam e o caro não foi chamado no lugar deles');
  assert.deepEqual(gateway.describe().chat, ['anthropic:caro', 'deepseek:barato', 'groq:reserva'], 'a conversa segue com a ordem escolhida');
});

test('fila simples: com um modelo só, é ele que atende; escolhida, vale a fila escolhida', () => {
  const clients = { deepseekClient: { isConfigured: () => true }, groqClient: { chatCompletion() {} } };
  const chainOf = (models) => buildModelChains({ config: { ai: { models }, anthropic: { apiKey: 'x' }, groqApiKey: 'x', pricing: PRICES }, ...clients }).chains.fast.map(({ label }) => label);

  assert.deepEqual(chainOf({ chat: 'anthropic:caro@4/20' }), ['anthropic:caro']);
  assert.deepEqual(chainOf({ chat: 'anthropic:caro@4/20', fast: 'anthropic:caro@4/20' }), ['anthropic:caro'], 'quem opera o bot decide');
  assert.deepEqual(chainOf({ chat: 'openai:sem-chave@0.01/0.02, anthropic:caro@4/20' }), ['anthropic:caro'], 'modelo sem chave não define o que é barato');
});

test('fila simples: o custo de comparação usa a tarifa do modelo, a que já estava configurada ou zero no servidor próprio', () => {
  const config = { groqTextModel: 'qwen', pricing: PRICES };

  assert.equal(simpleReplyCost({ model: 'x', price: { inputUsdPerMTok: 4, outputUsdPerMTok: 20 }, provider: 'anthropic' }, config), 8);
  assert.equal(simpleReplyCost({ model: 'qwen', price: null, provider: 'groq' }, config), 0.42);
  assert.equal(simpleReplyCost({ model: 'local', price: null, provider: 'ollama' }, config), 0);
  assert.equal(simpleReplyCost({ model: 'sem-preco', price: null, provider: 'openai' }, config), Infinity);
});

test('avisos: tarefa simples em modelo caro, troca inválida e tempo curto demais aparecem no log de quem sobe o bot', () => {
  const base = {
    ai: { agent: true, models: { chat: 'anthropic:caro@4/20', fast: '' }, tasks: {}, textProvider: 'groq' },
    anthropic: { apiKey: 'segredo' },
    features: { conversationalAi: true },
    ollama: {},
    pricing: { usdBrlRate: 5 },
  };

  assert.deepEqual(modelChainWarnings(base), [
    '⚠️ AI_MODELS_FAST vazia: as tarefas simples usam anthropic:caro, o mais barato de AI_MODELS, a cerca de US$ 8,00 por mil respostas curtas. Um modelo barato em AI_MODELS_FAST reduz esse gasto.',
  ]);
  assert.deepEqual(modelChainWarnings({ ...base, ai: { ...base.ai, models: { chat: 'anthropic:caro@4/20', fast: 'anthropic:barato@0.1/0.5' } } }), []);
  assert.deepEqual(modelChainWarnings({ ...base, ai: { ...base.ai, models: { chat: 'anthropic:barato@0.1/0.5' } } }), []);

  assert.deepEqual(taskWarnings(base), []);
  assert.match(taskWarnings({ ...base, ai: { ...base.ai, tasks: { roles: 'agent_chat:caro' } } })[0], /AI_TASK_ROLES tem 1 item\(ns\) fora do formato/);

  const groq = { ...base, ai: { ...base.ai, models: {} }, groqTextTimeoutMs: 2500 };

  assert.match(taskWarnings(groq)[0], /GROQ_TEXT_TIMEOUT_MS=2500 limita também a conversa/);
  assert.deepEqual(taskWarnings({ ...groq, groqTextTimeoutMs: 6000 }), []);
  assert.deepEqual(taskWarnings({ ...groq, groqTextTimeoutMs: null }), []);
  assert.ok(featureWarnings(groq).some((line) => line.includes('GROQ_TEXT_TIMEOUT_MS')), 'o aviso sai junto dos outros, na subida do servidor');
});
