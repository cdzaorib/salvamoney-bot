'use strict';

const { getContext } = require('./request-context');
const { sanitizeMessages } = require('./privacy');
const { createOllamaClient } = require('./ollama-client');

// Tarefas que podem ir para a IA que conversa (Qwen na Groq ou DeepSeek) e para a reserva, o GPT-OSS.
// As ligadas a descrições de transações ficam fora dela por regra de privacidade.
const TASK_POLICIES = {
  advisor_writer: { chat: true, maxTokens: 500 },
  conversation_interpret: { chat: true, json: true, maxTokens: 400 },
  conversation_reply: { chat: true, maxTokens: 400 },
  expense_category_classifier: { chat: false },
  financial_advice: { chat: true, maxTokens: 500 },
  intent_router: { chat: true, json: true, maxTokens: 200 },
  legacy_financial_text_parser: { chat: false },
  monthly_summary: { chat: true, maxTokens: 500 },
  savings_goal_tip: { chat: true, maxTokens: 200 },
  weekly_financial_plan: { chat: true, maxTokens: 500 },
  weekly_financial_report: { chat: true, maxTokens: 500 },
};

const MIN_ATTEMPT_MS = 250;

function estimateTokens(messages) {
  const chars = (messages || []).reduce((total, message) => total + String(message.content || '').length, 0);

  return Math.ceil(chars / 4);
}

function parseJsonObject(value) {
  const text = String(value || '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');

  if (start < 0 || end <= start) {
    return null;
  }

  try {
    const parsed = JSON.parse(text.slice(start, end + 1));

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function withTimeout(promise, timeoutMs) {
  let timer;

  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error('timeout');

        error.code = 'timeout';
        error.retryable = false;
        reject(error);
      }, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

function createAiGateway({
  circuitBreaker,
  config,
  costTracker,
  deepseekClient,
  groqClient,
  logger = console,
  now = () => Date.now(),
  ollamaClient = config?.ollama?.baseUrl ? createOllamaClient({ config }) : null,
}) {
  const features = config?.features || {};
  const aiSettings = config?.ai || {};
  const maxRetries = Math.max(0, Math.min(1, Number(aiSettings.maxRetries ?? 1)));

  const hasGroq = () => Boolean(config?.groqApiKey && typeof groqClient?.chatCompletion === 'function');
  const providers = config?.ollama?.baseUrl ? [
    {
      name: 'ollama',
      available: () => Boolean(ollamaClient),
      call: (request) => ollamaClient.chat(request),
      timeoutMs: Number(config.ollama.timeoutMs || 10000),
    },
  ] : [
    aiSettings.textProvider === 'groq' ? {
      name: 'groq-text',
      available: hasGroq,
      call: (request) => groqClient.chatCompletion({ ...request, model: config.groqTextModel }),
      timeoutMs: Number(config?.groqTextTimeoutMs || 2500),
    } : {
      name: 'deepseek',
      available: () => Boolean(deepseekClient?.isConfigured?.()),
      call: (request) => deepseekClient.chat(request),
      timeoutMs: Number(config?.deepseek?.timeoutMs || 2500),
    },
    {
      name: 'groq-fallback',
      available: hasGroq,
      call: (request) => groqClient.chatCompletion(request),
      timeoutMs: Number(config?.groqFallbackTimeoutMs || 2500),
    },
  ];

  function logCall({ durationMs, provider, status, task, usage = {}, costBrl = 0 }) {
    // Somente metadados técnicos: nunca conteúdo, telefone, tag ou valores do usuário.
    logger.info?.('[ai]', {
      costBrl: Math.round(Number(costBrl || 0) * 1e6) / 1e6,
      durationMs,
      provider,
      status,
      task,
      tokensIn: Number(usage.inputTokens || 0),
      tokensOut: Number(usage.outputTokens || 0),
    });
  }

  function isEnabled() {
    return Boolean(features.conversationalAi);
  }

  // Motivo pelo qual a tarefa não pode usar a IA neste contexto (ou null).
  function eligibility(task, { requireConsent = true } = {}) {
    const policy = TASK_POLICIES[task];
    const context = getContext();

    if (!isEnabled()) {
      return 'feature_desativada';
    }

    if (!policy?.chat) {
      return 'tarefa_nao_permitida';
    }

    if (context?.aiDisabled || ((requireConsent || config?.ollama?.baseUrl) && context?.aiConsent !== true)) {
      return 'sem_consentimento';
    }

    if (!providers.some((provider) => provider.available())) {
      return 'sem_provedor';
    }

    return null;
  }

  function reservedUsage(request) {
    return {
      inputTokens: estimateTokens(request.messages),
      outputTokens: request.maxTokens,
      requests: 1,
    };
  }

  // Reserva atômica do custo estimado antes de cada tentativa (inclusive retry).
  async function reserve(provider, request) {
    // A instância Ollama é operada pelo dono do bot. A hospedagem é cobrada fora do contador de tokens.
    if (!costTracker || provider === 'ollama') {
      return { allowed: true, reservation: null };
    }

    try {
      return await costTracker.reserve(provider, reservedUsage(request));
    } catch (_) {
      return { allowed: false, reason: 'controle_indisponivel' };
    }
  }

  async function settle(reservation, usage) {
    if (!costTracker || !reservation) {
      return 0;
    }

    try {
      return await costTracker.settle(reservation, usage);
    } catch (_) {
      logger.warn?.('[ai] falha ao registrar custo.');
      return 0;
    }
  }

  async function attemptProvider(provider, request, deadline, task) {
    let attempt = 0;
    let lastError = null;

    while (attempt <= maxRetries) {
      const remaining = deadline - now();

      if (remaining < MIN_ATTEMPT_MS) {
        return { error: lastError || new Error('deadline') };
      }

      if (circuitBreaker && !circuitBreaker.canRequest(provider.name)) {
        return { error: new Error('circuit_open'), skipped: 'circuit_open' };
      }

      const budget = await reserve(provider.name, request);

      if (!budget.allowed) {
        logCall({ durationMs: 0, provider: provider.name, status: `bloqueado_${budget.reason}`, task });

        return { error: lastError || new Error(budget.reason), skipped: budget.reason };
      }

      const timeoutMs = Math.min(provider.timeoutMs, remaining);
      const startedAt = now();

      try {
        const result = await withTimeout(provider.call({ ...request, timeoutMs }), timeoutMs);
        const usage = result?.usage || {};
        const costBrl = await settle(budget.reservation, { ...usage, requests: 1 });

        circuitBreaker?.recordSuccess(provider.name);
        logCall({ costBrl, durationMs: now() - startedAt, provider: provider.name, status: 'ok', task, usage });

        return { result };
      } catch (err) {
        lastError = err;
        circuitBreaker?.recordFailure(provider.name);

        // Timeout pode ter sido processado (e cobrado) pelo provedor: a estimativa
        // reservada fica lançada. Erro recusado pelo provedor não é faturável: a reserva é devolvida.
        const usage = err?.code === 'timeout' ? reservedUsage(request) : null;
        const costBrl = await settle(budget.reservation, usage);

        logCall({
          costBrl,
          durationMs: now() - startedAt,
          provider: provider.name,
          status: err?.code === 'timeout' ? 'timeout' : 'error',
          task,
          usage: usage || {},
        });

        // Retry limitado a uma nova tentativa para falhas transitórias; nunca em loop.
        if (!err?.retryable) {
          break;
        }
      }

      attempt += 1;
    }

    return { error: lastError };
  }

  async function complete({
    deadlineMs,
    json,
    maxTokens,
    messages,
    privacy = {},
    requireConsent = true,
    task,
    temperature = 0.2,
  }) {
    const reason = eligibility(task, { requireConsent });

    if (reason) {
      return { ok: false, reason };
    }

    const policy = TASK_POLICIES[task] || {};
    const wantsJson = json ?? Boolean(policy.json);
    const defaultDeadline = config?.ollama?.baseUrl ? providers[0].timeoutMs : aiSettings.textDeadlineMs;
    const deadline = now() + Number(deadlineMs || defaultDeadline || 3000);
    const tag = getContext()?.tag;
    const sanitized = sanitizeMessages(messages, {
      ...privacy,
      knownTags: [...(privacy.knownTags || []), ...(tag ? [tag] : [])],
    });
    const request = {
      json: wantsJson,
      maxTokens: maxTokens || policy.maxTokens || 500,
      messages: sanitized,
      temperature,
    };
    let lastReason = 'sem_provedor';

    for (const provider of providers) {
      if (!provider.available()) {
        continue;
      }

      const { error, result, skipped } = await attemptProvider(provider, request, deadline, task);

      if (skipped) {
        lastReason = skipped;
        continue;
      }

      if (error) {
        lastReason = error.code === 'timeout' ? 'timeout' : 'erro_provedor';
        continue;
      }

      const text = String(result?.text || '').trim();

      if (!text) {
        lastReason = 'resposta_vazia';
        continue;
      }

      if (wantsJson) {
        const parsed = parseJsonObject(text);

        if (!parsed) {
          lastReason = 'json_invalido';
          logCall({ durationMs: 0, provider: provider.name, status: 'json_invalido', task });
          continue;
        }

        return { json: parsed, ok: true, provider: provider.name, text };
      }

      return { ok: true, provider: provider.name, text };
    }

    return { ok: false, reason: lastReason };
  }

  return {
    complete,
    eligibility,
    isEnabled,
  };
}

module.exports = {
  TASK_POLICIES,
  createAiGateway,
  estimateTokens,
  parseJsonObject,
};
