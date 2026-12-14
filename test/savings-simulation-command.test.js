'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, USERS } = require('./helpers/assistant-harness');

test('WhatsApp simula três metas com valores em pt-BR sem salvar dados', async () => {
  const { say, firebase, sent } = createHarness();
  const reply = await say(USERS.ana, 'simular economia R$ 4.000,00 gastos R$ 3.500,00');

  assert.match(reply, /Sobra com os gastos informados: R\$ 500,00/);
  assert.match(reply, /Boa \(10% da renda\): R\$ 400,00 — cabe/);
  assert.match(reply, /Muito boa \(15% da renda\): R\$ 600,00 — faltam R\$ 100,00 de folga/);
  assert.match(reply, /Excelente \(20% da renda\): R\$ 800,00 — faltam R\$ 300,00 de folga/);
  assert.match(reply, /nenhuma meta foi salva/);
  // The WhatsApp entrypoint may persist identity/idempotency metadata, never a simulation.
  const writes = ['sets', 'updates', 'pushes', 'removals', 'transactions']
    .flatMap((kind) => firebase[kind]);
  assert.doesNotMatch(JSON.stringify(writes), /metasEconomia|valorMeta|400000|350000/);
  assert.equal(sent.length, 0);
});

test('WhatsApp exige despesas explícitas e rejeita valores ambíguos ou negativos', async () => {
  const { say } = createHarness();
  for (const input of [
    'simular economia',
    'simular economia 4000',
    'simular economia 4000 gastos -50',
    'simular economia 4000 gastos 40.50',
    'simular economia 90071992547410 gastos 0',
    'simular economia 0 gastos 0',
  ]) {
    const reply = await say(USERS.ana, input);
    assert.match(reply, /Exemplo: simular economia 4000 gastos 3500/, input);
  }
  assert.match(await say(USERS.ana, 'simular economia 1,25 gastos 0'), /Boa \(10% da renda\): R\$ 0,12 — cabe/);
});

test('WhatsApp avisa sobre déficit sem sugerir que uma meta cabe', async () => {
  const { say } = createHarness();
  const reply = await say(USERS.ana, 'simular economia 100 gastos 120,55');

  assert.match(reply, /Os gastos informados superam a renda em R\$ 20,55/);
  assert.equal((reply.match(/— não cabe/g) || []).length, 3);
  assert.doesNotMatch(reply, /— cabe/);
});
