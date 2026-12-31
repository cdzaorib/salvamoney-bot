'use strict';

const { NO_METRICS } = require('./ai-metrics');
const { createAnswerCache } = require('./answer-cache');
const { buildModelChains } = require('./model-chain');
const { createOllamaClient } = require('./ollama-client');
const { placeholdersFor, sanitizeChatMessages, sanitizeMessages } = require('./privacy');
const { isTimeout, isTransient } = require('./providers/provider-error');
const { getContext } = require('./request-context');
const { DEFAULT_DEADLINES, resolveTasks } = require('./tasks');

const MIN_ATTEMPT_MS = 250;

const BROKEN_REPLIES = { interrupted: 'resposta_interrompida', length: 'resposta_cortada', refusal: 'recusa_do_modelo' };

// Por que uma resposta que chegou não serve (ou null): cortada, recusada ou vazia. O próximo modelo da fila tenta.
function replyProblem(result) {
  const stopped = result?.stopReason || 'end';
  const complete = ['end', 'tool_calls'].includes(stopped) && Boolean(String(result?.text || '').trim() || result?.toolCalls?.length);

  return BROKEN_REPLIES[stopped] || (complete ? null : 'resposta_vazia');
}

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
  metrics = NO_METRICS,
  now = () => Date.now(),
  ollamaClient = config?.ollama?.baseUrl ? createOllamaClient({ config }) : null,
  usageLimits = null,
}) {
  const features = config?.features || {};
  const aiSettings = config?.ai || {};
  const maxRetries = Math.max(0, Math.min(1, Number(aiSettings.maxRetries ?? 1)));
  const { chains } = buildModelChains({ anthropicProvider, config, deepseekClient, groqClient, httpClient, ollamaClient });
  const { tasks } = resolveTasks(aiSettings.tasks);
  const answers = createAnswerCache({ maxEntries: aiSettings.cache?.maxEntries, now, ttlMs: aiSettings.cache?.ttlMs });

  // Os modelos que podem atender a tarefa agora, na ordem de tentativa.
  function chainFor(task) {
    return chains[tasks[task]?.role || 'chat'].filter((provider) => provider.available());
  }

  // O tempo que alguém escolheu para uma chamada: o da tarefa vale mais que o do provedor.
  function chosenTime(policy, provider) {
    return policy.chosen.timeoutMs ? policy.timeoutMs : provider?.timeoutMs;
  }

  // Quanto a resposta inteira pode levar, com a troca de modelo dentro. Um tempo escolhido que passe
  // do prazo padrão estica o prazo: senão a escolha não teria efeito.
  function totalTime(policy, provider) {
    const shared = policy.deadline && (Number(aiSettings[policy.deadline]) || DEFAULT_DEADLINES[policy.deadline]);

    return Math.max(shared || policy.timeoutMs, chosenTime(policy, provider) || 0);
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
    const policy = tasks[task];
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

    if (!chainFor(task).length) {
      return 'sem_provedor';
    }

    return null;
  }

  function estimatedUsage(request, outputTokens = request.maxTokens) {
    return {
      inputTokens: estimateTokens(request.messages, request.tools),
      outputTokens,
      requests: 1,
    };
  }

  // Reserva atômica do custo estimado antes de cada tentativa (inclusive retry).
  async function reserve(provider, request) {
    // A instância Ollama é operada pelo dono do bot. A hospedagem é cobrada fora do contador de tokens.
    if (!costTracker || provider.free) {
      return { allowed: true, reservation: null };
    }

    // A reserva cobre o maior tamanho que a resposta pode ter neste modelo.
    const usage = estimatedUsage(request, Math.max(request.maxTokens, provider.minOutputTokens || 0));

    try {
      // Um modelo escolhido em AI_MODELS leva a própria tarifa; os de sempre usam as já configuradas.
      return provider.price
        ? await costTracker.reserve(provider.name, usage, { price: provider.price })
        : await costTracker.reserve(provider.name, usage);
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

  // Toda chamada que chegou a um provedor passa por aqui: registro técnico, métricas e o uso da pessoa.
  // Sem `usage`, nada foi cobrado.
  async function recordCall({ costBrl = 0, durationMs = 0, error = null, provider, task, usage = null }) {
    if (usage) {
      await usageLimits?.record(getContext()?.tag, {
        costBrl,
        tokens: Number(usage.inputTokens || 0) + Number(usage.outputTokens || 0),
      });
    }

    logCall({ costBrl, durationMs, provider, status: !error ? 'ok' : isTimeout(error) ? 'timeout' : 'error', task, usage: usage || {} });
    metrics.attempt({ costBrl, durationMs, error, model: provider, usage });
  }

  // Uma resposta que chegou, mas não serve.
  function discard(provider, task, problem) {
    logCall({ durationMs: 0, provider: provider.name, status: problem, task });
    metrics.unusable(provider.name, problem);
  }

  async function attemptProvider(provider, request, deadline, task) {
    const policy = tasks[task];
    let retries = 0;
    let lastError = null;

    while (retries <= maxRetries) {
      const remaining = deadline - now();

      // Sem tempo para outra chamada: vale a falha que já houve aqui ou, sem nenhuma, o prazo esgotado.
      if (remaining < MIN_ATTEMPT_MS) {
        return lastError ? { error: lastError, retries: retries - 1 } : { retries: 0, skipped: 'timeout' };
      }

      if (circuitBreaker && !circuitBreaker.canRequest(provider.name)) {
        metrics.attempt({ blocked: 'circuit_open', model: provider.name });

        return { retries: 0, skipped: 'circuit_open' };
      }

      const budget = await reserve(provider, request);

      if (!budget.allowed) {
        logCall({ durationMs: 0, provider: provider.name, status: `bloqueado_${budget.reason}`, task });
        metrics.attempt({ blocked: budget.reason, model: provider.name });

        return { retries: 0, skipped: budget.reason };
      }

      const timeoutMs = Math.min(chosenTime(policy, provider) || policy.timeoutMs, remaining);
      const startedAt = now();

      try {
        const result = await withTimeout(provider.call({ ...request, timeoutMs }), timeoutMs);
        const usage = result?.usage || {};
        const costBrl = await settle(budget.reservation, { ...usage, requests: 1 });

        circuitBreaker?.recordSuccess(provider.name);
        await recordCall({ costBrl, durationMs: now() - startedAt, provider: provider.name, task, usage });

        return { result, retries };
      } catch (err) {
        lastError = err;
        circuitBreaker?.recordFailure(provider.name);

        // Um pedido que estourou o tempo pode ter sido processado (e cobrado) pelo provedor: a estimativa
        // fica lançada. Um erro que o provedor devolveu não é faturável: a reserva volta.
        const usage = isTimeout(err) ? estimatedUsage(request) : null;
        const costBrl = await settle(budget.reservation, usage);

        await recordCall({ costBrl, durationMs: now() - startedAt, error: err, provider: provider.name, task, usage });

        // Retry limitado a uma nova tentativa para falhas transitórias; nunca em loop.
        if (!isTransient(err)) {
          return { error: lastError, retries };
        }
      }

      retries += 1;
    }

    return { error: lastError, retries: maxRetries };
  }

  // Passa o pedido pelos modelos da fila até um devolver algo que sirva. `problemOf` diz o que há de
  // errado com uma resposta que chegou (ou null); `maxWaitMs`, quanto o chamador ainda pode esperar.
  async function askModels({ maxWaitMs = Infinity, problemOf, request, task }) {
    const providers = chainFor(task);
    const startedAt = now();
    const deadline = startedAt + Math.min(totalTime(tasks[task], providers[0]), maxWaitMs);
    let called = false;
    let reason = 'sem_provedor';
    let retries = 0;

    for (const [position, provider] of providers.entries()) {
      const outcome = await attemptProvider(provider, request, deadline, task);

      retries += outcome.retries;

      if (outcome.skipped) {
        reason = outcome.skipped;
        continue;
      }

      called = true;

      if (outcome.error) {
        reason = isTimeout(outcome.error) ? 'timeout' : 'erro_provedor';
        continue;
      }

      const problem = problemOf(outcome.result);

      if (problem) {
        reason = problem;
        discard(provider, task, problem);
        continue;
      }

      metrics.request({ durationMs: now() - startedAt, ok: true, reserve: position > 0, retries, task });

      return { ok: true, provider, result: outcome.result };
    }

    // Sem nenhuma chamada (teto atingido, provedor fora da fila), ninguém esperou.
    metrics.request({ durationMs: called ? now() - startedAt : null, ok: false, reason, retries, task });

    return { ok: false, reason };
  }

  // Motivo pelo qual esta pessoa não pode usar a IA agora (ou null): o teto individual do dia ou do mês.
  async function personalLimit() {
    if (!usageLimits) {
      return null;
    }

    const result = await usageLimits.check(getContext()?.tag);

    return result.allowed ? null : result.reason;
  }

  // Os termos que o filtro de privacidade precisa ocultar, sempre com o código da própria pessoa.
  function privacyOptions(privacy) {
    const tag = getContext()?.tag;

    return { ...privacy, knownTags: [...(privacy.knownTags || []), ...(tag ? [tag] : [])] };
  }

  function refused(task, reason) {
    metrics.request({ ok: false, reason, task });

    return { ok: false, reason };
  }

  // Um texto (ou um objeto JSON) a partir de mensagens prontas, sem ferramentas.
  async function complete({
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

    const personal = await personalLimit();

    if (personal) {
      return refused(task, personal);
    }

    const policy = tasks[task];
    const wantsJson = json ?? Boolean(policy.json);
    const outcome = await askModels({
      problemOf: (result) => replyProblem({ ...result, toolCalls: [] }) || (wantsJson && !parseJsonObject(result.text) ? 'json_invalido' : null),
      request: {
        effort: policy.effort,
        json: wantsJson,
        maxTokens: maxTokens || policy.maxTokens,
        messages: sanitizeMessages(messages, privacyOptions(privacy)),
        temperature,
      },
      task,
    });

    if (!outcome.ok) {
      return outcome;
    }

    const text = String(outcome.result.text).trim();

    return { ...(wantsJson ? { json: parseJsonObject(text) } : {}), ok: true, provider: outcome.provider.name, text };
  }

  // Conversa com ferramentas. O modelo recebe a conversa e a lista de ferramentas, e devolve um
  // texto ou os pedidos de chamada (`message.toolCalls`). Quem executa as ferramentas é o chamador.
  // `placeholders` devolve os apelidos que saíram trocados por PESSOA_n, para repor na resposta.
  //
  // `reusable` é para uma pergunta que não depende de quem pergunta: recebe a resposta e diz se ela
  // pode ser guardada e enviada a outras pessoas (answer-cache.js confere o resto).
  async function chat({
    effort,
    maxTokens,
    maxWaitMs,
    messages,
    privacy = {},
    reusable = null,
    task = 'agent_chat',
    temperature = 0.4,
    tools = [],
  }) {
    const reason = eligibility(task);

    if (reason) {
      return { ok: false, reason };
    }

    const policy = tasks[task];
    const options = privacyOptions(privacy);
    const sent = sanitizeChatMessages(messages, options);
    const key = reusable && !tools.length
      ? answers.keyFor({ models: chainFor(task).map((provider) => provider.label), original: messages, sent })
      : null;
    const saved = key ? answers.get(key) : null;

    if (key) {
      metrics.saved(task, Boolean(saved));
    }

    if (saved) {
      return { message: { content: saved, role: 'assistant', toolCalls: [] }, ok: true, placeholders: {}, saved: true, usage: {} };
    }

    const personal = await personalLimit();

    if (personal) {
      return refused(task, personal);
    }

    const outcome = await askModels({
      maxWaitMs,
      problemOf: replyProblem,
      request: {
        effort: effort ?? policy.effort,
        maxTokens: maxTokens || policy.maxTokens,
        messages: sent,
        temperature,
        tools,
      },
      task,
    });

    if (!outcome.ok) {
      return outcome;
    }

    const { provider, result } = outcome;
    const text = String(result.text || '').trim();

    if (key && reusable(text)) {
      answers.set(key, text);
    }

    return {
      message: { content: text, raw: result.raw, role: 'assistant', toolCalls: Array.isArray(result.toolCalls) ? result.toolCalls : [] },
      model: provider.label,
      ok: true,
      placeholders: placeholdersFor(options),
      provider: provider.name,
      usage: result.usage || {},
    };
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
    metrics,
    // O resultado da conferência de uma resposta, por tarefa: é o sinal de qualidade de cada modelo.
    noteQuality: (task, ...results) => metrics.quality(task, results),
    personalLimit,
    recordCall,
  };
}

module.exports = {
  createAiGateway,
  estimateTokens,
  parseJsonObject,
};
