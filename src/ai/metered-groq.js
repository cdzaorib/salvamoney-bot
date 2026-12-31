'use strict';

const { NO_METRICS } = require('./ai-metrics');
const { isTimeout } = require('./providers/provider-error');
const { getContext } = require('./request-context');

function blockedError(reason) {
  const error = new Error(`chamada externa bloqueada: ${reason}`);

  error.code = 'external_call_blocked';
  error.reason = reason;

  return error;
}

// WhatsApp envia áudio em Opus (~16 kbps ≈ 2 KB/s); usar 1,5 KB/s superestima a
// duração e deixa a checagem prévia do orçamento do lado seguro.
const ESTIMATED_AUDIO_BYTES_PER_SECOND = 1500;

function estimateAudioSeconds(base64Audio) {
  const clean = String(base64Audio || '').replace(/^data:.*?;base64,/, '');
  const bytes = Math.floor(clean.length * 3 / 4);

  return Math.max(10, Math.ceil(bytes / ESTIMATED_AUDIO_BYTES_PER_SECOND));
}

// Envolve o cliente Groq para que áudio e imagem respeitem orçamento, circuit
// breaker e a escolha do usuário de desativar a IA. A interface é a mesma do cliente.
function createMeteredGroq({
  circuitBreaker,
  costTracker,
  groq,
  logger = console,
  metrics = NO_METRICS,
  now = () => Date.now(),
}) {
  function record({ costBrl, durationMs, error = null, provider, task }) {
    logger.info?.('[ai]', { costBrl, durationMs, provider, status: !error ? 'ok' : isTimeout(error) ? 'timeout' : 'error', task, tokensIn: 0, tokensOut: 0 });
    metrics.attempt({ costBrl, durationMs, error, model: provider, usage: costBrl ? {} : null });
    metrics.request({ durationMs, ok: !error, reason: error && (isTimeout(error) ? 'timeout' : 'erro_provedor'), task });
  }

  function blocked(provider, task, reason) {
    metrics.attempt({ blocked: reason, model: provider });
    metrics.request({ ok: false, reason, task });

    return blockedError(reason);
  }

  async function guarded(provider, task, estimatedUsage, fn) {
    if (getContext()?.aiDisabled === true) {
      throw blockedError('ia_desativada_pelo_usuario');
    }

    if (circuitBreaker && !circuitBreaker.canRequest(provider)) {
      throw blocked(provider, task, 'circuit_open');
    }

    let reservation = null;

    // Reserva atômica do custo estimado antes da chamada.
    if (costTracker) {
      const budget = await costTracker.reserve(provider, { requests: 1, ...estimatedUsage })
        .catch(() => ({ allowed: false, reason: 'controle_indisponivel' }));

      if (!budget.allowed) {
        throw blocked(provider, task, budget.reason);
      }

      reservation = budget.reservation;
    }

    const startedAt = now();

    try {
      const { result, usage } = await fn();
      const costBrl = reservation ? await costTracker.settle(reservation, { requests: 1, ...usage }).catch(() => 0) : 0;

      circuitBreaker?.recordSuccess(provider);
      record({ costBrl, durationMs: now() - startedAt, provider, task });

      return result;
    } catch (err) {
      circuitBreaker?.recordFailure(provider);

      // Timeout pode ter sido processado (e cobrado): mantém a estimativa. Outros erros devolvem a reserva.
      const costBrl = reservation
        ? await costTracker.settle(reservation, isTimeout(err) ? { requests: 1, ...estimatedUsage } : null).catch(() => 0)
        : 0;

      record({ costBrl, durationMs: now() - startedAt, error: err, provider, task });
      throw err;
    }
  }

  async function transcreverAudio(base64Audio, mimeType) {
    const estimatedSeconds = estimateAudioSeconds(base64Audio);

    return await guarded('groq-audio', 'audio_transcription', { audioSeconds: estimatedSeconds }, async () => {
      if (typeof groq.transcreverAudioDetalhado === 'function') {
        const detailed = await groq.transcreverAudioDetalhado(base64Audio, mimeType);

        return {
          result: detailed.text,
          usage: { audioSeconds: detailed.durationSeconds ?? estimatedSeconds },
        };
      }

      return {
        result: await groq.transcreverAudio(base64Audio, mimeType),
        usage: { audioSeconds: estimatedSeconds },
      };
    });
  }

  // A variante detalhada fica fora da interface pública para não haver chamada sem medição.
  const { transcreverAudioDetalhado: _unmetered, ...publicGroq } = groq;

  return {
    ...publicGroq,
    analisarImagem: (...args) => guarded('groq-vision', 'image_reader', { requests: 1 }, async () => ({
      result: await groq.analisarImagem(...args),
      usage: {},
    })),
    transcreverAudio,
  };
}

module.exports = {
  createMeteredGroq,
  estimateAudioSeconds,
};
