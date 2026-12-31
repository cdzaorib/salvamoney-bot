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

// Erros que não mudam repetindo o mesmo pedido: a chave, o saldo da conta, o nome do modelo ou o conteúdo enviado.
const STATUS_CODES = { 400: 'bad_request', 401: 'auth', 402: 'no_balance', 403: 'auth', 404: 'model_not_found', 413: 'bad_request', 422: 'bad_request' };

// Falha de uma chamada HTTP feita com o axios. Quem cancela uma chamada é só o relógio dela (`postChat`).
function classifyHttpError(err) {
  const status = err?.response?.status || null;
  const code = err?.code || null;

  if (['ECONNABORTED', 'ERR_CANCELED', 'ETIMEDOUT'].includes(code) || /timeout/i.test(String(err?.message || ''))) {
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

  return providerError(status ? `http_${status}` : 'request_failed', { code: STATUS_CODES[status] || null, retryable: false, status });
}

// O pedido ficou sem resposta no prazo. Vale também para o erro que vem direto do SDK da Groq, que não
// traz o código comum. Com um status, houve resposta: a palavra "timeout" no texto dela não conta.
function isTimeout(err) {
  return ['ECONNABORTED', 'ETIMEDOUT', 'timeout'].includes(err?.code) || (!err?.status && /timeout|timed out/i.test(String(err?.message || '')));
}

const KIND_BY_CODE = {
  auth: 'autenticacao', bad_request: 'pedido_invalido', model_not_found: 'modelo_inexistente', network: 'rede', no_balance: 'sem_saldo', rate_limit: 'limite_de_uso',
};

// O tipo da falha em uma palavra, para contar. Nunca a mensagem do provedor, que pode repetir o que foi enviado.
function errorKind(err) {
  const status = Number(err?.status) || 0;

  if (isTimeout(err)) return 'tempo_esgotado';
  if (status >= 500) return 'servidor';
  if (status === 429) return 'limite_de_uso';

  const known = KIND_BY_CODE[err?.code] || KIND_BY_CODE[STATUS_CODES[status]];

  if (known) return known;

  return /^(?:E[A-Z_]+)$/.test(String(err?.code || '')) || /connection error|network/i.test(String(err?.message || '')) ? 'rede' : 'outro';
}

// Uma falha que pode passar sozinha: vale mais uma tentativa no mesmo modelo. Quem não marca o próprio erro
// (o SDK da Groq) é julgado pelo tipo da falha.
function isTransient(err) {
  return err?.retryable ?? ['rede', 'servidor'].includes(errorKind(err));
}

module.exports = {
  classifyHttpError,
  errorKind,
  isTimeout,
  isTransient,
  providerError,
};
