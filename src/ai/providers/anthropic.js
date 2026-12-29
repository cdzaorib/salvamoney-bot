'use strict';

const { providerError } = require('./provider-error');

// Modelos em que a Anthropic pode recusar um pedido por segurança e refazê-lo sozinha em outro
// modelo. Nos demais o parâmetro não existe ou não tem efeito, então não é enviado.
const SERVER_FALLBACK_MODELS = new Set([
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-opus-5-6',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-6',
  'claude-sonnet-5-5',
]);
const SERVER_FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

function textBlock(text) {
  return { type: 'text', text: String(text) };
}

// Da conversa interna para o formato da Anthropic: as instruções de sistema vão em um campo
// próprio, e todos os resultados de ferramentas de uma rodada voltam juntos em uma mensagem.
function toAnthropicMessages(messages = [], { fallbackBlocks = true } = {}) {
  const system = [];
  const out = [];

  messages.forEach((message) => {
    if (message.role === 'system') {
      const text = String(message.content ?? '');

      if (text) {
        // `cache` marca o fim da parte que não muda entre pedidos (ferramentas e instruções fixas):
        // a Anthropic guarda esse começo e cobra bem menos por ele nos pedidos seguintes.
        system.push({ type: 'text', text, ...(message.cache ? { cache_control: { type: 'ephemeral' } } : {}) });
      }

      return;
    }

    if (message.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content: String(message.content ?? ''),
        ...(message.isError ? { is_error: true } : {}),
      };
      const last = out[out.length - 1];

      if (last?.role === 'user' && Array.isArray(last.content) && last.content.every((item) => item.type === 'tool_result')) {
        last.content.push(block);
      } else {
        out.push({ role: 'user', content: [block] });
      }

      return;
    }

    if (message.role === 'assistant') {
      // O que a própria Anthropic devolveu volta exatamente como veio (inclusive os blocos de
      // raciocínio): editar esse conteúdo faz a API recusar a continuação.
      // O bloco que marca a troca de modelo por recusa só é aceito em pedidos que usam esse recurso.
      const raw = message.raw?.provider === 'anthropic' && Array.isArray(message.raw.content) ? message.raw.content : null;

      if (raw && (fallbackBlocks || !raw.some((block) => block.type === 'fallback'))) {
        out.push({ role: 'assistant', content: raw });
        return;
      }

      const blocks = [
        ...(message.content ? [textBlock(message.content)] : []),
        ...(message.toolCalls || []).map((call) => ({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: call.args || {},
        })),
      ];

      if (blocks.length) {
        out.push({ role: 'assistant', content: blocks });
      }

      return;
    }

    // A API recusa mensagem de texto vazia.
    if (String(message.content ?? '').trim()) {
      out.push({ role: 'user', content: String(message.content) });
    }
  });

  // A conversa enviada precisa começar por uma mensagem da pessoa.
  while (out[0]?.role === 'assistant') {
    out.shift();
  }

  // Sem marca de cache, o texto segue junto, como sempre foi.
  return { messages: out, system: system.some((block) => block.cache_control) ? system : system.map((block) => block.text).join('\n\n') };
}

function toAnthropicTools(tools = []) {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters || { type: 'object', properties: {} },
  }));
}

// O que foi lido do cache custa cerca de um décimo e o que foi gravado nele custa um quarto a mais.
// A conta vira "tokens de entrada equivalentes", para o controle de custos seguir com uma tarifa só.
// Em modelos com leitura ainda mais barata, isso erra para cima, que é o lado seguro do teto.
const CACHE_WRITE = 1.25;
const CACHE_READ = 0.1;

function billedUsage(usage = {}) {
  const written = Number(usage?.cache_creation_input_tokens || 0);
  const read = Number(usage?.cache_read_input_tokens || 0);

  return {
    ...(read ? { cachedTokens: read } : {}),
    inputTokens: Number(usage?.input_tokens || 0) + Math.ceil(written * CACHE_WRITE) + Math.ceil(read * CACHE_READ),
    outputTokens: Number(usage?.output_tokens || 0),
  };
}

function fromAnthropicResponse(response = {}) {
  const content = Array.isArray(response.content) ? response.content : [];
  const stopped = response.stop_reason;
  const text = content.filter((block) => block.type === 'text').map((block) => block.text).join('\n').trim();
  // Chamadas de ferramenta só valem quando a resposta parou para chamá-las.
  const toolCalls = stopped === 'tool_use'
    ? content.filter((block) => block.type === 'tool_use').map((block) => ({
      args: block.input && typeof block.input === 'object' ? block.input : {},
      id: block.id,
      name: block.name,
    }))
    : [];
  const stopReason = {
    end_turn: 'end',
    max_tokens: 'length',
    refusal: 'refusal',
    stop_sequence: 'end',
    tool_use: toolCalls.length ? 'tool_calls' : 'other',
  }[stopped] || 'other';

  return {
    raw: { content, provider: 'anthropic' },
    servedModel: response.model,
    stopReason,
    text,
    toolCalls,
    usage: billedUsage(response.usage),
  };
}

// Do erro tipado do SDK para o erro comum dos provedores. Da classe mais específica para a geral.
function classifyAnthropicError(err, Anthropic) {
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return providerError('timeout', { code: 'timeout', retryable: false });
  }

  if (err instanceof Anthropic.RateLimitError) {
    return providerError('http_429', { code: 'rate_limit', retryable: false, status: 429 });
  }

  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return providerError(`http_${err.status}`, { code: 'auth', retryable: false, status: err.status });
  }

  if (err instanceof Anthropic.NotFoundError) {
    return providerError('http_404', { code: 'model_not_found', retryable: false, status: 404 });
  }

  if (err instanceof Anthropic.BadRequestError) {
    return providerError('http_400', { code: 'bad_request', retryable: false, status: 400 });
  }

  if (err instanceof Anthropic.OverloadedError || err instanceof Anthropic.InternalServerError) {
    return providerError(`http_${err.status || 500}`, { retryable: true, status: err.status || 500 });
  }

  if (err instanceof Anthropic.APIConnectionError) {
    return providerError('network', { code: 'network', retryable: true });
  }

  if (err instanceof Anthropic.APIError) {
    return providerError(`http_${err.status || 'erro'}`, { retryable: false, status: err.status || null });
  }

  return providerError('request_failed');
}

// Cliente da Anthropic pelo SDK oficial. As tentativas repetidas ficam com a fila de provedores
// do bot (que reserva o custo e respeita o prazo da resposta), por isso o SDK não repete sozinho.
function createAnthropicProvider({ apiKey = '', client: providedClient, effort = '', maxTokensFloor = 4096, refusalFallback = true, sdk } = {}) {
  let client = providedClient || null;
  let Anthropic = sdk || null;

  function configured() {
    return Boolean(apiKey || providedClient);
  }

  function load() {
    Anthropic = Anthropic || require('@anthropic-ai/sdk');
    client = client || new Anthropic({ apiKey, maxRetries: 0 });

    return client;
  }

  async function chat({ effort: wanted, maxTokens = 600, messages, model, timeoutMs = 20000, tools = [] }) {
    if (!configured() || !model) {
      throw providerError('not_configured');
    }

    const api = load();
    const level = effort === 'off' ? '' : (EFFORTS.has(effort) ? effort : wanted);
    const useFallback = refusalFallback && SERVER_FALLBACK_MODELS.has(model);
    const converted = toAnthropicMessages(messages, { fallbackBlocks: useFallback });
    const body = {
      model,
      // Estes modelos raciocinam antes de responder, e o raciocínio conta no limite de saída.
      max_tokens: Math.max(Number(maxTokens) || 0, maxTokensFloor),
      messages: converted.messages,
      ...(converted.system ? { system: converted.system } : {}),
      ...(tools.length ? { tools: toAnthropicTools(tools) } : {}),
      ...(EFFORTS.has(level) ? { output_config: { effort: level } } : {}),
    };

    try {
      const response = useFallback
        ? await api.beta.messages.create({ ...body, betas: [SERVER_FALLBACK_BETA], fallbacks: 'default' }, { timeout: timeoutMs })
        : await api.messages.create(body, { timeout: timeoutMs });

      return fromAnthropicResponse(response);
    } catch (err) {
      throw classifyAnthropicError(err, Anthropic);
    }
  }

  return {
    chat,
    configured,
    name: 'anthropic',
  };
}

module.exports = {
  SERVER_FALLBACK_MODELS,
  classifyAnthropicError,
  createAnthropicProvider,
  fromAnthropicResponse,
  toAnthropicMessages,
  toAnthropicTools,
};
