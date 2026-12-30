'use strict';

// Circuit breaker simples por provedor: após falhas consecutivas, bloqueia chamadas
// durante o cooldown e depois libera uma única tentativa (half-open).
function createCircuitBreaker({
  cooldownMs = 60000,
  failureThreshold = 3,
  now = () => Date.now(),
} = {}) {
  const states = new Map();

  function stateFor(key) {
    if (!states.has(key)) {
      states.set(key, { failures: 0, openedAt: null, trialAt: null });
    }

    return states.get(key);
  }

  function canRequest(key) {
    const state = stateFor(key);

    if (state.openedAt === null) {
      return true;
    }

    // A tentativa liberada pode ficar sem desfecho: o controle de custos recusa a reserva, e a chamada nem
    // sai. Por isso ela só segura a fila por mais um intervalo, e não para sempre.
    if (now() - Math.max(state.openedAt, state.trialAt ?? 0) < cooldownMs) {
      return false;
    }

    state.trialAt = now();

    return true;
  }

  function recordSuccess(key) {
    states.set(key, { failures: 0, openedAt: null, trialAt: null });
  }

  function recordFailure(key) {
    const state = stateFor(key);
    const wasHalfOpen = state.trialAt !== null;

    state.failures += 1;
    state.trialAt = null;

    if (wasHalfOpen || state.failures >= failureThreshold) {
      state.openedAt = now();
    }
  }

  function status(key) {
    const state = stateFor(key);

    if (state.openedAt === null) {
      return 'closed';
    }

    return now() - state.openedAt < cooldownMs ? 'open' : 'half_open';
  }

  return {
    canRequest,
    recordFailure,
    recordSuccess,
    status,
  };
}

module.exports = {
  createCircuitBreaker,
};
