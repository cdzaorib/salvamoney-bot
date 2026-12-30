'use strict';

const { randomUUID } = require('node:crypto');
const { createSerialQueue } = require('../bot/serial-queue');

// Uma cobrança mexe nos dados de duas pessoas, e isso não cabe em uma transação do banco. A trava faz essas
// mudanças andarem uma de cada vez: dentro do servidor, por uma fila; entre dois servidores (enquanto uma versão
// nova sobe, por exemplo), por um registro com prazo. Se o servidor cair no meio, o prazo vence e a vida segue.
const ROOT = 'travas';
const LEASE_MS = 30 * 1000;
const WAIT_MS = 8 * 1000;
const STEP_MS = 120;

class BusyError extends Error {
  constructor() {
    super('outra mudança ainda está em andamento');
    this.code = 'busy';
  }
}

function createLocks({
  db,
  firebaseOps,
  leaseMs = LEASE_MS,
  now = () => new Date(),
  sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  waitMs = WAIT_MS,
}) {
  const { ref, transaction } = firebaseOps;
  const inOrder = createSerialQueue({ maxWaitMs: waitMs });
  const at = (name) => ref(db, `${ROOT}/${name}`);

  async function take(name) {
    const por = randomUUID();
    const { committed } = await transaction(at(name), (current) => (
      current && Date.parse(current.ate) > now().getTime()
        ? undefined
        : { ate: new Date(now().getTime() + leaseMs).toISOString(), por }));

    return committed ? por : null;
  }

  // Só solta quem pegou: depois do prazo, a trava pode já ser de outro servidor.
  async function release(name, por) {
    await transaction(at(name), (current) => (current?.por === por ? null : current ?? null));
  }

  async function wait(name) {
    for (let waited = 0; ; waited += STEP_MS) {
      const token = await take(name);

      if (token) {
        return token;
      }

      if (waited >= waitMs) {
        throw new BusyError();
      }

      await sleep(STEP_MS);
    }
  }

  // Várias travas são sempre pegas na mesma ordem: duas mudanças nunca ficam uma esperando a outra.
  async function run(names, task) {
    const [name, ...rest] = [...new Set([].concat(names))].sort();

    return await inOrder(name, async () => {
      const token = await wait(name);

      try {
        return rest.length ? await run(rest, task) : await task();
      } finally {
        await release(name, token).catch(() => {});
      }
    });
  }

  return { run };
}

module.exports = { BusyError, ROOT, createLocks };
