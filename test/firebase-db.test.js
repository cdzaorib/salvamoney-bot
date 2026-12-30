'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getFirebaseOps, guarded } = require('../src/firebase-db');

// Um pedaço do Firebase com o comportamento que importa aqui: a função de uma gravação protegida roda primeiro com o que
// este processo tem na memória (nada, antes da primeira leitura) e só depois com o valor do servidor. Devolver
// `undefined` encerra na hora, sem perguntar ao servidor.
function createServer(seed) {
  const values = { ...seed };

  function connect() {
    const local = {};
    const snapshot = (value) => ({ exists: () => value !== null, val: () => value });

    return {
      ref: (path) => ({
        once: async () => snapshot(local[path] ?? values[path] ?? null),
        async transaction(change, onComplete, applyLocally) {
          for (let current = null; ; current = values[path] ?? null) {
            const next = change(current);

            if (next === undefined) {
              return { committed: false, snapshot: snapshot(current) };
            }

            // Sem `applyLocally: false`, quem lê neste processo vê a proposta antes de o servidor aceitar.
            local[path] = applyLocally === false ? undefined : next;
            await new Promise(setImmediate);
            local[path] = undefined;

            if (JSON.stringify(values[path] ?? null) === JSON.stringify(current)) {
              values[path] = next;

              return { committed: true, snapshot: snapshot(next) };
            }
          }
        },
      }),
    };
  }

  return { connect, values };
}

const { get, ref, transaction } = getFirebaseOps();
const redeem = (value) => (value === 'aprovado' ? 'entregue' : undefined);

test('gravação protegida no Firebase: quem desiste de um valor que ainda não chegou espera o servidor responder', async () => {
  const server = createServer({ pin: 'aprovado' });
  const seen = [];
  const { committed, snapshot } = await transaction(ref(guarded(server.connect()), 'pin'), (value) => {
    seen.push(value);

    return redeem(value);
  });

  assert.deepEqual([committed, snapshot.val(), server.values.pin, seen], [true, 'entregue', 'entregue', [null, 'aprovado']]);

  // Direto na biblioteca, o mesmo pedido nem chega ao servidor.
  const raw = createServer({ pin: 'aprovado' });

  assert.equal((await raw.connect().ref('pin').transaction(redeem)).committed, false);
  assert.equal(raw.values.pin, 'aprovado');
});

test('gravação protegida no Firebase: desistir de verdade não grava nada e devolve o valor que está lá', async () => {
  const server = createServer({ pin: 'entregue' });
  const db = guarded(server.connect());

  for (const [path, value] of [['pin', 'entregue'], ['outro', null]]) {
    const { committed, snapshot } = await transaction(ref(db, path), redeem);

    assert.deepEqual([committed, snapshot.val(), server.values[path] ?? null], [false, value, value], path);
  }
});

test('gravação protegida no Firebase: de vários pedidos ao mesmo tempo, um só leva', async () => {
  const server = createServer({ pin: 'aprovado' });
  const answers = await Promise.all(Array.from({ length: 6 }, async () => await transaction(ref(guarded(server.connect()), 'pin'), redeem)));

  assert.equal(answers.filter(({ committed }) => committed).length, 1);
  assert.equal(server.values.pin, 'entregue');
});

test('gravação protegida no Firebase: ninguém lê a proposta antes de o servidor aceitar', async () => {
  const server = createServer({ saldo: 10 });
  const db = guarded(server.connect());
  const change = transaction(ref(db, 'saldo'), (value) => (value === null ? undefined : value + 1));
  const during = (await get(ref(db, 'saldo'))).val();

  await change;
  assert.deepEqual([during, (await get(ref(db, 'saldo'))).val()], [10, 11]);
});
