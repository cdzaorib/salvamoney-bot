'use strict';

const { createFakeFirebase } = require('./fake-firebase');

// O banco de mentira dos testes responde na hora, e dois pedidos ao mesmo tempo acabam andando em fila. Aqui cada leitura e
// cada gravação demora um pouco, como em um banco de verdade: os pedidos se cruzam, e o que não está protegido aparece.
function slowMemoryOps(seed = {}) {
  const { ref, ...ops } = createFakeFirebase(seed, { optimisticTransactions: true }).ops;
  const later = (work) => async (...args) => {
    await new Promise(setImmediate);

    const result = await work(...args);

    await new Promise(setImmediate);

    return result;
  };

  return { ...Object.fromEntries(Object.entries(ops).map(([name, work]) => [name, later(work)])), ref };
}

module.exports = { slowMemoryOps };
