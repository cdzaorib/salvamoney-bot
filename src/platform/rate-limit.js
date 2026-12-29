'use strict';

// Limite de tentativas por chave (endereço de quem chama, aparelho), em janelas fixas e na memória
// do processo. Serve para um servidor só: com várias instâncias, cada uma conta por si, e o limite
// real fica multiplicado pelo número delas.
function createRateLimiter({ max, maxKeys = 20000, now = () => Date.now(), windowMs }) {
  const windows = new Map();

  function hit(key) {
    const at = now();
    const current = windows.get(key);

    if (!current || at - current.startedAt >= windowMs) {
      // Com chaves demais, as janelas vencidas saem; se ainda sobrar, sai a mais antiga.
      if (windows.size >= maxKeys) {
        for (const [other, { startedAt }] of windows) {
          if (at - startedAt >= windowMs) {
            windows.delete(other);
          }
        }

        if (windows.size >= maxKeys) {
          windows.delete(windows.keys().next().value);
        }
      }

      windows.set(key, { count: 1, startedAt: at });

      return { allowed: true, retryAfterSeconds: 0 };
    }

    current.count += 1;

    return current.count <= max
      ? { allowed: true, retryAfterSeconds: 0 }
      : { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((current.startedAt + windowMs - at) / 1000)) };
  }

  return { hit, size: () => windows.size };
}

module.exports = { createRateLimiter };
