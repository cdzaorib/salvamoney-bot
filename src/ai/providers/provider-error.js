'use strict';

// Erro de um provedor de IA sem nada do que foi enviado ou recebido: só o tipo da falha, o
// status e se vale tentar de novo no mesmo provedor.
function providerError(message, { code = null, retryable = false, status = null } = {}) {
  const error = new Error(message);

  error.code = code;
  error.retryable = retryable;
  error.status = status;

  return error;
}

// Falha de uma chamada HTTP feita com o axios.
function classifyHttpError(err) {
  const status = err?.response?.status || null;
  const code = err?.code || null;

  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || /timeout/i.test(String(err?.message || ''))) {
    return providerError('timeout', { code: 'timeout', retryable: false, status });
  }

  // Limite de uso não melhora em segundos: a próxima opção da fila atende mais rápido.
  if (status === 429) {
    return providerError('http_429', { code: 'rate_limit', retryable: false, status });
  }

  if (status !== null && status >= 500) {
    return providerError(`http_${status}`, { retryable: true, status });
  }

  if (!status && ['ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'].includes(code)) {
    return providerError('network', { code, retryable: true });
  }

  return providerError(status ? `http_${status}` : 'request_failed', { retryable: false, status });
}

module.exports = {
  classifyHttpError,
  providerError,
};
