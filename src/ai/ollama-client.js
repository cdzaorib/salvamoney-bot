'use strict';

const { toolCallsFromOpenAi, toolsToOpenAi } = require('./providers/openai-format');
const { providerError } = require('./providers/provider-error');

// O Ollama recebe os argumentos de uma chamada como objeto (não como texto) e liga o resultado à
// ferramenta pelo nome.
function messagesToOllama(messages = []) {
  return messages.map((message) => {
    if (message.role === 'tool') {
      return { role: 'tool', content: String(message.content ?? ''), tool_name: message.name };
    }

    if (message.role === 'assistant' && message.toolCalls?.length) {
      return {
        role: 'assistant',
        content: String(message.content || ''),
        tool_calls: message.toolCalls.map((call) => ({ function: { name: call.name, arguments: call.args || {} } })),
      };
    }

    return { role: message.role, content: String(message.content ?? '') };
  });
}

function createOllamaClient({ config, fetchImpl = fetch }) {
  const { apiKey, baseUrl, model } = config.ollama;
  const endpoint = new URL(`${String(baseUrl).replace(/\/$/, '')}/api/chat`);
  const privateHost = endpoint.hostname === 'localhost' || endpoint.hostname === '127.0.0.1' ||
    endpoint.hostname === '[::1]' || endpoint.hostname.endsWith('.railway.internal');

  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && privateHost))) {
    throw new Error('OLLAMA_BASE_URL precisa usar HTTPS ou apontar para uma instância Ollama privada.');
  }

  async function chat({ json, maxTokens, messages, model: wanted, temperature, timeoutMs, tools = [] }) {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: wanted || model,
          messages: messagesToOllama(messages),
          think: false,
          stream: false,
          ...(tools.length ? { tools: toolsToOpenAi(tools) } : {}),
          ...(json && !tools.length ? { format: 'json' } : {}),
          options: { num_predict: maxTokens, temperature },
        }),
      });
      if (!response.ok) throw providerError(`http_${response.status}`, { status: response.status });
      const body = await response.json();
      const cut = body.done_reason === 'length';
      const toolCalls = cut ? [] : toolCallsFromOpenAi(body.message?.tool_calls);
      return {
        stopReason: cut ? 'length' : (toolCalls.length ? 'tool_calls' : 'end'),
        text: typeof body.message?.content === 'string' ? body.message.content.trim() : '',
        toolCalls,
        usage: {
          inputTokens: Number(body.prompt_eval_count || 0),
          outputTokens: Number(body.eval_count || 0),
        },
      };
    } catch (error) {
      if (error.name === 'TimeoutError') throw providerError('timeout', { code: 'timeout' });
      if (error.status) throw error;
      throw providerError('request_failed');
    }
  }

  return { chat };
}

module.exports = { createOllamaClient };
