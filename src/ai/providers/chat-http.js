'use strict';

const { responseFromOpenAi } = require('./openai-format');
const { classifyHttpError } = require('./provider-error');

// Uma chamada à API de "chat completions" com prazo de verdade. O `timeout` do axios mede só o
// silêncio da conexão, e a DeepSeek manda linhas em branco enquanto o pedido espera a vez: sem o
// sinal, a chamada abandonada continuaria aberta (e sendo cobrada) depois do prazo.
async function postChat({ apiKey, body, http, timeoutMs, url }) {
  try {
    const response = await http.post(url, body, {
      headers: {
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
      timeout: timeoutMs,
    });

    return responseFromOpenAi(response?.data || {});
  } catch (err) {
    throw classifyHttpError(err);
  }
}

module.exports = { postChat };
