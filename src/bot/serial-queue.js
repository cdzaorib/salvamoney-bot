'use strict';

// Espera a promessa, mas não para sempre: uma tarefa travada não pode segurar as seguintes.
function atMost(promise, ms) {
  let timer;

  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(resolve, ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

// Uma tarefa por vez para cada chave, na ordem em que chegaram: dois "SIM" seguidos não aplicam a
// mesma coisa em paralelo. Com `maxWaitMs`, a espera pela tarefa anterior tem limite.
function createSerialQueue({ maxWaitMs = 0 } = {}) {
  const tails = new Map();

  return async function run(key, task) {
    const previous = (tails.get(key) || Promise.resolve()).catch(() => {});
    const current = (maxWaitMs ? atMost(previous, maxWaitMs) : previous).then(task);

    tails.set(key, current);

    try {
      return await current;
    } finally {
      if (tails.get(key) === current) {
        tails.delete(key);
      }
    }
  };
}

module.exports = { createSerialQueue };
