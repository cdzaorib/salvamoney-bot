'use strict';

// Uma tarefa por vez para cada chave: dois "SIM" seguidos não aplicam a mesma coisa em paralelo.
function createSerialQueue() {
  const tails = new Map();

  return async function run(key, task) {
    const current = (tails.get(key) || Promise.resolve()).catch(() => {}).then(task);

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
