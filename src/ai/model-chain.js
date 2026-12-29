'use strict';

const { createAnthropicProvider } = require('./providers/anthropic');
const { createOpenAiCompatibleProvider } = require('./providers/openai-compatible');

// Papéis: `chat` conversa com a pessoa, `fast` reescreve respostas curtas, `smart` faz análises.
const ROLES = ['chat', 'fast', 'smart'];
const KNOWN_PROVIDERS = ['anthropic', 'compat', 'deepseek', 'gemini', 'groq', 'ollama', 'openai'];

// "provedor:modelo@entrada/saida": o preço é em dólares por milhão de tokens, com ponto decimal
// (a vírgula separa os modelos da fila), e é opcional.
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
  const [input, output] = at > 0 ? text.slice(at + 1).split('/').map((part) => (part.trim() ? Number(part.trim()) : NaN)) : [];
  const priced = Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0;

  if (!KNOWN_PROVIDERS.includes(provider) || !model || (at > 0 && !priced)) {
    return null;
  }

  return { model, price: priced ? { inputUsdPerMTok: input, outputUsdPerMTok: output } : null, provider };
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
    const base = { label, model, name: legacyName || label, price, provider };

    if (provider === 'groq') {
      return {
        ...base,
        available: hasGroq,
        call: (request) => groqClient.chatCompletion({ ...request, model }),
        timeoutMs: Number((legacyName === 'groq-fallback' ? config.groqFallbackTimeoutMs : config.groqTextTimeoutMs) || 2500),
      };
    }

    if (provider === 'deepseek') {
      return {
        ...base,
        available: () => Boolean(deepseekClient?.isConfigured?.()),
        call: (request) => deepseekClient.chat({ ...request, model }),
        timeoutMs: Number(config.deepseek?.timeoutMs || 2500),
      };
    }

    if (provider === 'ollama') {
      return {
        ...base,
        available: () => Boolean(ollamaClient),
        call: (request) => ollamaClient.chat({ ...request, model }),
        // A instância é de quem opera o bot: a hospedagem é paga fora do contador de tokens.
        free: true,
        timeoutMs: Number(config.ollama?.timeoutMs || 10000),
      };
    }

    if (provider === 'anthropic') {
      return {
        ...base,
        available: () => anthropic.configured(),
        call: (request) => anthropic.chat({ ...request, model }),
        timeoutMs: Number(config.anthropic?.timeoutMs || 20000),
      };
    }

    return {
      ...base,
      available: () => openAiLike[provider].configured(),
      call: (request) => openAiLike[provider].chat({ ...request, model }),
      timeoutMs: Number(config[provider]?.timeoutMs || 15000),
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

  // Sem fila própria, `fast` e `smart` usam a de conversa; sem nenhuma, vale a fila de sempre.
  if (!chains.chat.length) {
    chains.chat = legacyEntries(config).map(build);
  }

  chains.fast = chains.fast.length ? chains.fast : chains.chat;
  chains.smart = chains.smart.length ? chains.smart : chains.chat;

  return { chains, invalid };
}

module.exports = {
  KNOWN_PROVIDERS,
  ROLES,
  buildModelChains,
  legacyEntries,
  parseChain,
  parseEntry,
};
