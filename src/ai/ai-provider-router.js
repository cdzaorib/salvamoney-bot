'use strict';

const { redactPlainText, redactText, restorePlaceholders, sanitizeMessages } = require('./privacy');
const { isTimeout } = require('./providers/provider-error');
const { contextPrivacy, getContext } = require('./request-context');

const DEFAULT_TIMEOUT_MS = 8000;
// Mesmo teto de saída usado por groq.chamarIA; base da reserva de orçamento.
const LEGACY_MAX_OUTPUT_TOKENS = 500;

function resolveMessages({ messages, prompt }) {
  if (Array.isArray(messages)) {
    return messages;
  }

  if (prompt === undefined || prompt === null) {
    return [];
  }

  return [
    {
      role: 'user',
      content: String(prompt),
    },
  ];
}

function resolveFallback(fallback) {
  return typeof fallback === 'function' ? fallback() : fallback;
}

async function withTimeout(promise, timeoutMs = DEFAULT_TIMEOUT_MS) {
  let timeout;

  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

function parseJson(value) {
  const text = String(value || '').trim();

  if (!text || !text.startsWith('{') || !text.endsWith('}')) {
    return null;
  }

  try {
    const parsed = JSON.parse(text);

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch (_) {
    return null;
  }
}

function estimateTokens(value) {
  return Math.ceil(String(value || '').length / 4);
}

// Roteador usado pelos serviços existentes. Sem aiGateway o comportamento é o
// original (Groq). Com aiGateway, tarefas permitidas e usuários com consentimento
// usam a IA que conversa → GPT-OSS; o caminho Groq legado respeita orçamento e circuit breaker.
function createAiProviderRouter({
  aiGateway,
  circuitBreaker,
  config,
  costTracker,
  groq,
}) {
  const defaultTimeoutMs = Number(config?.aiLegacyTimeoutMs) > 0
    ? Number(config.aiLegacyTimeoutMs)
    : DEFAULT_TIMEOUT_MS;

  function hasGroq() {
    return Boolean(!config?.ollama?.baseUrl && config?.groqApiKey && groq?.chamarIA);
  }

  function inputTokensOf(messages) {
    return estimateTokens(messages.map((message) => message.content).join('\n'));
  }

  // Reserva atômica do custo estimado antes da chamada ao Groq legado.
  async function reserveLegacy(messages) {
    if (circuitBreaker && !circuitBreaker.canRequest('groq-legacy')) {
      return { allowed: false };
    }

    if (!costTracker) {
      return { allowed: true, reservation: null };
    }

    try {
      return await costTracker.reserve('groq-legacy', {
        inputTokens: inputTokensOf(messages),
        outputTokens: LEGACY_MAX_OUTPUT_TOKENS,
        requests: 1,
      });
    } catch (_) {
      return { allowed: false };
    }
  }

  // O custo real no lugar do reservado, e a chamada contada como as do gateway: no uso da pessoa e nas métricas.
  // Sem `usage`, nada foi cobrado e a reserva volta.
  async function settleLegacy({ durationMs, error = null, reservation, task, usage }) {
    const costBrl = await costTracker?.settle(reservation, usage).catch(() => 0) || 0;

    await aiGateway?.recordCall?.({ costBrl, durationMs, error, provider: 'groq-legacy', task, usage });
    aiGateway?.metrics?.request({ durationMs, ok: !error, reason: error && (isTimeout(error) ? 'timeout' : 'erro_provedor'), task });
  }

  async function generateText({
    fallback = null,
    json = false,
    messages,
    prompt,
    task,
    timeoutMs = defaultTimeoutMs,
  }) {
    const resolvedMessages = resolveMessages({ messages, prompt });

    // Usuário desativou a IA: somente respostas determinísticas.
    if (getContext()?.aiDisabled === true) {
      return resolveFallback(fallback);
    }

    let privacy = {};

    if (aiGateway?.isEnabled?.() && getContext()?.aiConsent === true) {
      try {
        privacy = await contextPrivacy();
      } catch (_) {
        // Sem saber quais nomes tirar, nada sai daqui.
        return resolveFallback(fallback);
      }
    }

    const names = Object.assign(
      privacy.names?.[0] ? { '[usuario]': privacy.names[0] } : {},
      ...resolvedMessages.map((message) => redactText(message.content, privacy).placeholders)
    );

    if (aiGateway) {
      const result = await aiGateway.complete({
        json,
        messages: resolvedMessages,
        privacy,
        task,
      });

      if (result.ok) {
        const answer = json && result.json ? JSON.stringify(result.json) : result.text;

        // Resposta vazia não pode virar "não entendi": vale a que o bot já tinha pronta.
        return String(answer || '').trim() ? restorePlaceholders(answer, names) : resolveFallback(fallback);
      }

      // A IA era elegível e falhou (ou o orçamento bloqueou): não empilha
      // uma terceira chamada externa; devolve a resposta determinística.
      if (!['feature_desativada', 'tarefa_nao_permitida', 'sem_consentimento', 'sem_provedor'].includes(result.reason)) {
        return resolveFallback(fallback);
      }
    }

    const conversational = Boolean(aiGateway?.isEnabled?.());

    // Com a IA que conversa ligada, a chamada antiga à Groq segue as mesmas regras: só com o aceite da pessoa.
    if (conversational && getContext()?.aiConsent !== true) {
      return resolveFallback(fallback);
    }

    // Sem ela, os dados calculados seguem como sempre seguiram, mas segredos, contatos, documentos e o
    // código da conta saem do texto do mesmo jeito.
    const legacyMessages = conversational
      ? sanitizeMessages(resolvedMessages, privacy)
      : resolvedMessages.map((message) => ({ ...message, content: redactPlainText(message.content, { knownTags: [getContext()?.tag] }) }));

    // O teto de uso da pessoa vale para qualquer chamada, inclusive as deste caminho.
    if (!hasGroq() || await aiGateway?.personalLimit?.()) {
      return resolveFallback(fallback);
    }

    const budget = await reserveLegacy(legacyMessages);

    if (!budget.allowed) {
      return resolveFallback(fallback);
    }

    const startedAt = Date.now();
    const usageOf = (outputTokens) => ({ inputTokens: inputTokensOf(legacyMessages), outputTokens, requests: 1 });
    let response;

    try {
      response = String(await withTimeout(groq.chamarIA(legacyMessages), timeoutMs) || '').trim();
    } catch (err) {
      circuitBreaker?.recordFailure('groq-legacy');
      // Timeout pode ter sido faturado: a estimativa reservada fica lançada.
      // Erro recusado pelo provedor devolve a reserva.
      await settleLegacy({ durationMs: Date.now() - startedAt, error: err, reservation: budget.reservation, task, usage: isTimeout(err) ? usageOf(LEGACY_MAX_OUTPUT_TOKENS) : null });

      return resolveFallback(fallback);
    }

    circuitBreaker?.recordSuccess('groq-legacy');
    await settleLegacy({ durationMs: Date.now() - startedAt, reservation: budget.reservation, task, usage: usageOf(estimateTokens(response)) });

    return response ? restorePlaceholders(response, names) : resolveFallback(fallback);
  }

  async function generateJson({
    fallback = null,
    messages,
    prompt,
    task,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }) {
    const response = await generateText({
      fallback: null,
      json: true,
      messages,
      prompt,
      task,
      timeoutMs,
    });
    const parsed = parseJson(response);

    return parsed || resolveFallback(fallback);
  }

  return {
    generateJson,
    generateText,
  };
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  createAiProviderRouter,
  parseJson,
  resolveMessages,
  withTimeout,
};
