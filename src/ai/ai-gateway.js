'use strict';

const { getContext } = require('./request-context');
const { buildModelChains } = require('./model-chain');
const { placeholdersFor, sanitizeChatMessages, sanitizeMessages } = require('./privacy');
const { createOllamaClient } = require('./ollama-client');

// Tarefas que podem ir para a IA. Cada uma usa a fila de modelos do seu papel (`role`): `chat`
// conversa, `fast` reescreve respostas curtas e resume, `smart` faz análises. Sem fila própria,
// `fast` e `smart` usam a de conversa.
// As tarefas ligadas a descrições de transações ficam fora por regra de privacidade.
const TASK_POLICIES = {
  advisor_writer: { chat: true, maxTokens: 500 },
  agent_chat: { chat: true, maxTokens: 700, role: 'chat' },
  agent_narrate: { chat: true, maxTokens: 350, role: 'fast' },
  agent_summary: { chat: true, maxTokens: 400, role: 'fast' },
  conversation_interpret: { chat: true, json: true, maxTokens: 400 },
  conversation_reply: { chat: true, maxTokens: 400 },
  expense_category_classifier: { chat: false },
  financial_advice: { chat: true, maxTokens: 500 },
  intent_router: { chat: true, json: true, maxTokens: 200 },
  legacy_financial_text_parser: { chat: false },
  monthly_summary: { chat: true, maxTokens: 500 },
  // Só o roteiro de avaliação usa (scripts/eval-ia.js): um modelo dá nota a respostas de conversas fictícias.
  quality_eval: { chat: true, maxTokens: 400, role: 'chat' },
  savings_goal_tip: { chat: true, maxTokens: 200 },
  weekly_financial_plan: { chat: true, maxTokens: 500 },
  weekly_financial_report: { chat: true, maxTokens: 500 },
};

const MIN_ATTEMPT_MS = 250;

// Estimativa para reservar o custo antes da chamada: cerca de 4 caracteres por token, contando
// também as chamadas de ferramenta já feitas e a descrição das ferramentas oferecidas.
function estimateTokens(messages, tools = []) {
  const chars = (messages || []).reduce((total, message) =>
    total + String(message.content || '').length + (message.toolCalls?.length ? JSON.stringify(message.toolCalls).length : 0), 0);

  return Math.ceil((chars + (tools.length ? JSON.stringify(tools).length : 0)) / 4);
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
  anthropicProvider,
  circuitBreaker,
  config,
  costTracker,
  deepseekClient,
  groqClient,
  httpClient,
  logger = console,
  now = () => Date.now(),
  ollamaClient = config?.ollama?.baseUrl ? createOllamaClient({ config }) : null,
  usageLimits = null,
}) {
  const features = config?.features || {};
  const aiSettings = config?.ai || {};
  const maxRetries = Math.max(0, Math.min(1, Number(aiSettings.maxRetries ?? 1)));
  const { chains } = buildModelChains({ anthropicProvider, config, deepseekClient, groqClient, httpClient, ollamaClient });

  function chainFor(task, role) {
    return chains[role || TASK_POLICIES[task]?.role || 'chat'] || chains.chat;
  }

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

    if (!chainFor(task).some((provider) => provider.available())) {
      return 'sem_provedor';
    }

    return null;
  }

  function reservedUsage(request) {
    return {
      inputTokens: estimateTokens(request.messages, request.tools),
      outputTokens: request.maxTokens,
      requests: 1,
    };
  }

  // Reserva atômica do custo estimado antes de cada tentativa (inclusive retry).
  async function reserve(provider, request) {
    // A instância Ollama é operada pelo dono do bot. A hospedagem é cobrada fora do contador de tokens.
    if (!costTracker || provider.free) {
      return { allowed: true, reservation: null };
    }

    try {
      // Um modelo escolhido em AI_MODELS leva a própria tarifa; os de sempre usam as já configuradas.
      return provider.price
        ? await costTracker.reserve(provider.name, reservedUsage(request), { price: provider.price })
        : await costTracker.reserve(provider.name, reservedUsage(request));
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

      const budget = await reserve(provider, request);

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

        await usageLimits?.record(getContext()?.tag, {
          costBrl,
          tokens: Number(usage.inputTokens || 0) + Number(usage.outputTokens || 0),
        });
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
    const providers = chainFor(task);
    const wantsJson = json ?? Boolean(policy.json);
    const defaultDeadline = config?.ollama?.baseUrl ? providers[0].timeoutMs : aiSettings.textDeadlineMs;
    const deadline = now() + Number(deadlineMs || defaultDeadline || 3000);
    const tag = getContext()?.tag;
    const personal = await userLimit(tag);

    if (personal) {
      return { ok: false, reason: personal };
    }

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

  // Motivo pelo qual esta pessoa não pode usar a IA agora (ou null): o teto individual do dia ou do mês.
  async function userLimit(tag) {
    if (!usageLimits) {
      return null;
    }

    const result = await usageLimits.check(tag);

    return result.allowed ? null : result.reason;
  }

  // Conversa com ferramentas. O modelo recebe a conversa e a lista de ferramentas, e devolve um
  // texto ou os pedidos de chamada (`message.toolCalls`). Quem executa as ferramentas é o chamador.
  // `placeholders` devolve os apelidos que saíram trocados por PESSOA_n, para repor na resposta.
  async function chat({
    deadlineMs,
    effort,
    maxTokens,
    messages,
    privacy = {},
    role,
    task = 'agent_chat',
    temperature = 0.4,
    tools = [],
  }) {
    const reason = eligibility(task);

    if (reason) {
      return { ok: false, reason };
    }

    const tag = getContext()?.tag;
    const personal = await userLimit(tag);

    if (personal) {
      return { ok: false, reason: personal };
    }

    const policy = TASK_POLICIES[task] || {};
    const options = { ...privacy, knownTags: [...(privacy.knownTags || []), ...(tag ? [tag] : [])] };
    const deadline = now() + Number(deadlineMs || aiSettings.chatDeadlineMs || 15000);
    const request = {
      effort,
      maxTokens: maxTokens || policy.maxTokens || 600,
      messages: sanitizeChatMessages(messages, options),
      temperature,
      tools,
    };
    let lastReason = 'sem_provedor';

    for (const provider of chainFor(task, role)) {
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
      const toolCalls = Array.isArray(result?.toolCalls) ? result.toolCalls : [];
      const stopped = result?.stopReason || (toolCalls.length ? 'tool_calls' : 'end');

      // Resposta cortada, recusada ou vazia não serve: tenta o próximo modelo da fila.
      if (!['end', 'tool_calls'].includes(stopped) || (!text && !toolCalls.length)) {
        lastReason = { length: 'resposta_cortada', refusal: 'recusa_do_modelo' }[stopped] || 'resposta_vazia';
        logCall({ durationMs: 0, provider: provider.name, status: lastReason, task });
        continue;
      }

      return {
        message: { content: text, raw: result.raw, role: 'assistant', toolCalls },
        model: provider.label,
        ok: true,
        placeholders: placeholdersFor(options),
        provider: provider.name,
        usage: result.usage || {},
      };
    }

    return { ok: false, reason: lastReason };
  }

  // Quem recebe os dados em cada papel, para o aviso de privacidade e para o diagnóstico.
  function describe() {
    return Object.fromEntries(Object.entries(chains).map(([role, list]) => [
      role,
      list.filter((provider) => provider.available()).map((provider) => provider.label),
    ]));
  }

  return {
    chat,
    complete,
    describe,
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
