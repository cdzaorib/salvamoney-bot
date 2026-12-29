'use strict';

const { classifyHttpError, providerError } = require('./provider-error');
const { messagesToOpenAi, responseFromOpenAi, toolsToOpenAi } = require('./openai-format');

// Um cliente para qualquer serviço que fale a API de "chat completions": OpenAI, Gemini (no
// endereço compatível do Google) e servidores próprios. Não registra o que envia nem o que recebe.
//
// `tokenParam`: nome do campo do limite de saída (os modelos novos da OpenAI só aceitam
// max_completion_tokens). `sendTemperature`: alguns modelos recusam temperatura diferente do padrão.
function createOpenAiCompatibleProvider({
  apiKey = '',
  baseUrl,
  extraBody = () => ({}),
  httpClient,
  name,
  requiresKey = true,
  sendTemperature = true,
  tokenParam = 'max_tokens',
}) {
  const http = httpClient || require('axios');
  const root = String(baseUrl || '').replace(/\/+$/, '');

  // As conversas só saem por HTTPS; HTTP vale apenas para um servidor na própria rede.
  function safeAddress() {
    try {
      const url = new URL(root);
      const privateHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.railway.internal');

      return !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && privateHost));
    } catch (_) {
      return false;
    }
  }

  function configured() {
    return Boolean(root && safeAddress() && (apiKey || !requiresKey));
  }

  async function chat({ json = false, maxTokens = 600, messages, model, temperature = 0.2, timeoutMs = 15000, tools = [] }) {
    if (!configured() || !model) {
      throw providerError('not_configured');
    }

    const body = {
      model,
      messages: messagesToOpenAi(messages),
      [tokenParam]: maxTokens,
      stream: false,
      ...(sendTemperature ? { temperature } : {}),
      ...(tools.length ? { tool_choice: 'auto', tools: toolsToOpenAi(tools) } : {}),
      ...(json && !tools.length ? { response_format: { type: 'json_object' } } : {}),
      ...extraBody(model),
    };

    try {
      const response = await http.post(`${root}/chat/completions`, body, {
        headers: {
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          'Content-Type': 'application/json',
        },
        timeout: timeoutMs,
      });

      return responseFromOpenAi(response?.data || {});
    } catch (err) {
      throw classifyHttpError(err);
    }
  }

  return {
    chat,
    configured,
    name,
  };
}

module.exports = {
  createOpenAiCompatibleProvider,
};
