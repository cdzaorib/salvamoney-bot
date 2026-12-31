'use strict';

const { PROVIDERS } = require('./cost-tracker');
const { createAnthropicProvider } = require('./providers/anthropic');
const { createOpenAiCompatibleProvider } = require('./providers/openai-compatible');

// Papéis: `chat` conversa com a pessoa, `fast` faz as tarefas simples, `smart` faz análises. Qual
// tarefa usa qual papel está em tasks.js.
const ROLES = ['chat', 'fast', 'smart'];
const KNOWN_PROVIDERS = ['anthropic', 'compat', 'deepseek', 'gemini', 'groq', 'ollama', 'openai'];

// "provedor:modelo@entrada/saida" ou "...@entrada/saida/cache": os preços são em dólares por milhão
// de tokens, com ponto decimal (a vírgula separa os modelos da fila), e são opcionais. O terceiro é
// o da entrada que o provedor já tinha guardada; sem ele, toda a entrada conta pelo preço cheio.
// Só o primeiro ":" separa o provedor: nomes de modelo podem ter ":" e "/".
function parseEntry(raw) {
  const text = String(raw || '').trim();
  const at = text.lastIndexOf('@');
  const head = at > 0 ? text.slice(0, at) : text;
  const colon = head.indexOf(':');

  if (colon <= 0) {
    return null;
  }

  const provider = head.slice(0, colon).trim().toLowerCase();
  const model = head.slice(colon + 1).trim();
  const prices = at > 0 ? text.slice(at + 1).split('/').map((part) => (part.trim() ? Number(part.trim()) : NaN)) : [];
  const priced = [2, 3].includes(prices.length) && prices.every((value) => Number.isFinite(value) && value >= 0);

  if (!KNOWN_PROVIDERS.includes(provider) || !model || (at > 0 && !priced)) {
    return null;
  }

  const [input, output, cached] = prices;

  return {
    model,
    price: priced ? {
      // Na Anthropic o desconto do cache já entra na contagem dos tokens (providers/anthropic.js).
      ...(cached !== undefined && provider !== 'anthropic' ? { cachedInputUsdPerMTok: cached } : {}),
      inputUsdPerMTok: input,
      outputUsdPerMTok: output,
    } : null,
    provider,
  };
}

function parseChain(value) {
  const parts = String(value || '').split(',').map((part) => part.trim()).filter(Boolean);
  const entries = parts.map(parseEntry);

  return { entries: entries.filter(Boolean), invalid: parts.filter((_, index) => !entries[index]) };
}

// A fila que valia antes de existir AI_MODELS: o Ollama sozinho quando configurado; senão quem
// conversa (Groq ou DeepSeek) e depois a reserva da Groq.
function legacyEntries(config) {
  if (config?.ollama?.baseUrl) {
    return [{ legacyName: 'ollama', model: config.ollama.model, price: null, provider: 'ollama' }];
  }

  return [
    config?.ai?.textProvider === 'groq'
      ? { legacyName: 'groq-text', model: config?.groqTextModel, price: null, provider: 'groq' }
      : { legacyName: 'deepseek', model: config?.deepseek?.model, price: null, provider: 'deepseek' },
    { legacyName: 'groq-fallback', model: config?.groqFallbackModel, price: null, provider: 'groq' },
  ];
}

// Uma entrada sem preço que aponta para um modelo já configurado usa a tarifa que ele já tem.
function legacyNameFor({ model, price, provider }, config) {
  if (price || !model) return null;
  if (provider === 'groq' && model === config.groqTextModel) return 'groq-text';
  if (provider === 'groq' && model === config.groqFallbackModel) return 'groq-fallback';
  if (provider === 'deepseek' && model === config.deepseek?.model) return 'deepseek';
  if (provider === 'ollama' && model === config.ollama?.model) return 'ollama';

  return null;
}

// Uma resposta curta típica, só para comparar modelos: mil tokens de entrada e duzentos de saída.
const SIMPLE_REPLY = { input: 1000, output: 200 };
const CHEAP_FACTOR = 3;

// Quanto custam mil respostas curtas neste modelo, em dólares. Sem tarifa conhecida, Infinity: o
// controle de custos não deixa esse modelo rodar.
function simpleReplyCost(entry, config = {}) {
  if (entry.provider === 'ollama') {
    return 0;
  }

  const meta = PROVIDERS[legacyNameFor(entry, config)];
  const [input, output] = entry.price
    ? [entry.price.inputUsdPerMTok, entry.price.outputUsdPerMTok]
    : [config.pricing?.[meta?.inputKey], config.pricing?.[meta?.outputKey]];

  return Number.isFinite(input) && Number.isFinite(output) ? (input * SIMPLE_REPLY.input + output * SIMPLE_REPLY.output) / 1000 : Infinity;
}

// Sem AI_MODELS_FAST, as tarefas simples ficam com os modelos baratos de AI_MODELS, do mais barato
// para o mais caro. Quem custa mais de três vezes o mais barato fica de fora: se os baratos falharem,
// vale o texto do servidor, e não uma chamada cara que ninguém escolheu.
function cheapModels(entries, config) {
  const priced = entries.map((entry) => ({ cost: simpleReplyCost(entry, config), entry }));
  const ceiling = Math.min(...priced.map(({ cost }) => cost)) * CHEAP_FACTOR;

  return priced.filter(({ cost }) => cost <= ceiling).sort((a, b) => (a.cost === b.cost ? 0 : a.cost - b.cost)).map(({ entry }) => entry);
}

function buildModelChains({
  anthropicProvider,
  config = {},
  deepseekClient,
  groqClient,
  httpClient,
  ollamaClient,
}) {
  const hasGroq = () => Boolean(config.groqApiKey && typeof groqClient?.chatCompletion === 'function');
  const anthropic = anthropicProvider || createAnthropicProvider({
    apiKey: config.anthropic?.apiKey,
    effort: config.anthropic?.effort,
    maxTokensFloor: config.anthropic?.maxTokens || 4096,
    refusalFallback: config.anthropic?.refusalFallback !== false,
  });
  const openAiLike = {
    compat: createOpenAiCompatibleProvider({ ...config.compat, httpClient, name: 'compat', requiresKey: false }),
    gemini: createOpenAiCompatibleProvider({ ...config.gemini, httpClient, name: 'gemini' }),
    // Os modelos atuais da OpenAI só aceitam max_completion_tokens e a temperatura padrão.
    openai: createOpenAiCompatibleProvider({
      ...config.openai,
      httpClient,
      name: 'openai',
      sendTemperature: config.openai?.sendTemperature === true,
      tokenParam: 'max_completion_tokens',
    }),
  };

  function build(entry) {
    const { model, price, provider } = entry;
    const label = `${provider}:${model || 'padrao'}`;
    const legacyName = entry.legacyName || legacyNameFor(entry, config);
    // `timeoutMs` só existe quando o tempo do provedor foi configurado; sem ele vale o tempo da tarefa.
    const base = { label, model, name: legacyName || label, price, provider, timeoutMs: Number(config[provider]?.timeoutMs) || null };

    if (provider === 'groq') {
      return {
        ...base,
        available: hasGroq,
        call: (request) => groqClient.chatCompletion({ ...request, model }),
        timeoutMs: Number(legacyName === 'groq-fallback' ? config.groqFallbackTimeoutMs : config.groqTextTimeoutMs) || null,
      };
    }

    if (provider === 'deepseek') {
      return {
        ...base,
        available: () => Boolean(deepseekClient?.isConfigured?.()),
        call: (request) => deepseekClient.chat({ ...request, model }),
      };
    }

    if (provider === 'ollama') {
      return {
        ...base,
        available: () => Boolean(ollamaClient),
        call: (request) => ollamaClient.chat({ ...request, model }),
        // A instância é de quem opera o bot: a hospedagem é paga fora do contador de tokens. Ela costuma
        // ser mais lenta que um serviço pago, por isso tem um tempo próprio mesmo sem configuração.
        free: true,
        timeoutMs: Number(config.ollama?.timeoutMs || 10000),
      };
    }

    if (provider === 'anthropic') {
      return {
        ...base,
        available: () => anthropic.configured(),
        call: (request) => anthropic.chat({ ...request, model }),
        // O raciocínio conta no limite de saída: a resposta pode chegar a este tamanho, e não ao da tarefa.
        minOutputTokens: Number(config.anthropic?.maxTokens || 4096),
      };
    }

    return {
      ...base,
      available: () => openAiLike[provider].configured(),
      call: (request) => openAiLike[provider].chat({ ...request, model }),
    };
  }

  const configured = config.ai?.models || {};
  const invalid = [];
  const chains = {};

  ROLES.forEach((role) => {
    const parsed = parseChain(configured[role]);

    invalid.push(...parsed.invalid);
    chains[role] = parsed.entries.map(build);
  });

  const usual = !chains.chat.length;

  // Sem AI_MODELS vale a fila de sempre, a mesma para todos os papéis.
  if (usual) {
    chains.chat = legacyEntries(config).map(build);
  }

  if (!chains.fast.length) {
    const working = chains.chat.filter((item) => item.available());

    chains.fast = usual ? chains.chat : cheapModels(working.length ? working : chains.chat, config);
  }

  chains.smart = chains.smart.length ? chains.smart : chains.chat;

  return { chains, invalid };
}

module.exports = {
  KNOWN_PROVIDERS,
  ROLES,
  buildModelChains,
  cheapModels,
  parseChain,
  parseEntry,
  simpleReplyCost,
};
