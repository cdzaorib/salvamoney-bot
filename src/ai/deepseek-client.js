'use strict';

// Cliente da API da DeepSeek, compatível com a da OpenAI. Não registra prompts, respostas nem
// cabeçalhos; os erros carregam somente o tipo, o status e se vale repetir. O que foi conferido na
// documentação oficial, com data, está em docs/provedores-de-ia.md.

const { postChat } = require('./providers/chat-http');
const { messagesToOpenAi, toolsToOpenAi } = require('./providers/openai-format');
const { providerError } = require('./providers/provider-error');

function createDeepseekClient({ config, httpClient }) {
  const settings = config?.deepseek || {};
  const http = httpClient || require('axios');

  function isConfigured() {
    return Boolean(settings.apiKey && settings.model && settings.baseUrl);
  }

  async function chat({
    json = false,
    maxTokens = settings.maxTokens || 600,
    messages,
    model = settings.model,
    temperature = 0.2,
    timeoutMs = settings.timeoutMs || 2500,
    tools = [],
  }) {
    if (!isConfigured()) {
      throw providerError('not_configured');
    }

    return await postChat({
      apiKey: settings.apiKey,
      body: {
        model: model || settings.model,
        messages: messagesToOpenAi(messages),
        max_tokens: maxTokens,
        temperature,
        stream: false,
        // Na DeepSeek o raciocínio vem ligado. Ele conta no limite de saída, passa do tempo da conversa e,
        // com ferramentas, teria de ser guardado e devolvido em cada rodada (sem isso a API recusa o pedido).
        thinking: { type: 'disabled' },
        ...(tools.length ? { tool_choice: 'auto', tools: toolsToOpenAi(tools) } : {}),
        // Neste modo a API exige a palavra "json" em alguma mensagem.
        ...(json && !tools.length ? { response_format: { type: 'json_object' } } : {}),
      },
      http,
      timeoutMs,
      url: `${String(settings.baseUrl).replace(/\/$/, '')}/chat/completions`,
    });
  }

  return {
    chat,
    isConfigured,
  };
}

module.exports = { createDeepseekClient };
