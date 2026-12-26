'use strict';

const { providerError } = require('./deepseek-client');

function createOllamaClient({ config, fetchImpl = fetch }) {
  const { apiKey, baseUrl, model } = config.ollama;
  const endpoint = new URL(`${String(baseUrl).replace(/\/$/, '')}/api/chat`);
  const privateHost = endpoint.hostname === 'localhost' || endpoint.hostname === '127.0.0.1' ||
    endpoint.hostname === '[::1]' || endpoint.hostname.endsWith('.railway.internal');

  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && privateHost))) {
    throw new Error('OLLAMA_BASE_URL precisa usar HTTPS ou apontar para uma instância Ollama privada.');
  }

  async function chat({ json, maxTokens, messages, temperature, timeoutMs }) {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model,
          messages,
          think: false,
          stream: false,
          ...(json ? { format: 'json' } : {}),
          options: { num_predict: maxTokens, temperature },
        }),
      });
      if (!response.ok) throw providerError(`http_${response.status}`, { status: response.status });
      const body = await response.json();
      return {
        text: typeof body.message?.content === 'string' ? body.message.content.trim() : '',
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
