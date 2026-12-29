'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSerialQueue } = require('../src/bot/serial-queue');

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('fila: uma tarefa por vez para a mesma chave, na ordem de chegada; chaves diferentes não esperam', async () => {
  const run = createSerialQueue();
  const seen = [];
  const slow = run('ana', async () => { await tick(20); seen.push('ana-1'); return 1; });
  const next = run('ana', async () => { seen.push('ana-2'); return 2; });
  const other = run('bia', async () => { seen.push('bia-1'); return 3; });

  assert.deepEqual(await Promise.all([slow, next, other]), [1, 2, 3]);
  assert.deepEqual(seen, ['bia-1', 'ana-1', 'ana-2']);
});

test('fila: a falha de uma tarefa não trava a seguinte nem muda o erro de quem falhou', async () => {
  const run = createSerialQueue();
  const failed = run('ana', async () => { throw new Error('caiu'); });
  const next = run('ana', async () => 'segue');

  await assert.rejects(failed, /caiu/);
  assert.equal(await next, 'segue');
});

test('fila: com limite de espera, uma tarefa travada não segura as próximas para sempre', async () => {
  const run = createSerialQueue({ maxWaitMs: 15 });
  // O relógio da fila não segura o processo aberto (no servidor, quem segura é o próprio Express).
  const keepAlive = setTimeout(() => {}, 2000);
  let release;
  const stuck = run('ana', () => new Promise((resolve) => { release = resolve; }));
  const startedAt = Date.now();

  try {
    assert.equal(await run('ana', async () => 'andou'), 'andou');
    assert.ok(Date.now() - startedAt < 500, 'não esperou a tarefa travada terminar');
    release('fim');
    assert.equal(await stuck, 'fim');
  } finally {
    clearTimeout(keepAlive);
  }
});
