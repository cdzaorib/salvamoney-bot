'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, USERS } = require('./helpers/assistant-harness');

const { ana } = USERS;

test('a simulação usa as mesmas faixas de "quanto devo guardar?" e não salva nada', async () => {
  const { firebase, say, sent } = createHarness();
  const reply = await say(ana, 'simular economia R$ 4.000,00 gastos R$ 3.500,00');

  assert.match(reply, /Com R\$ 4\.000 por mês e R\$ 3\.500 de gastos, sobram R\$ 500\./);
  assert.match(reply, /guardar R\$ 250 é \*bom\*: cabe/);
  assert.match(reply, /guardar R\$ 450 é \*muito bom\*: cabe/);
  assert.match(reply, /guardar R\$ 650 é \*excelente\*: faltam R\$ 150/);
  assert.match(reply, /\*guardar 450 por mês\*[^]*não mudei nada/);
  // O WhatsApp pode gravar de quem é a mensagem, nunca a simulação.
  const writes = ['sets', 'updates', 'pushes', 'removals', 'transactions'].flatMap((kind) => firebase[kind]);
  assert.doesNotMatch(JSON.stringify(writes), /metasEconomia|valorMeta|400000|350000/);
  assert.equal(sent.length, 0);

  const advice = await say(ana, 'quanto guardar ganhando 4000?');

  ['R$ 250 é *bom*', 'R$ 450 é *muito bom*', 'R$ 650 é *excelente*'].forEach((line) => assert.ok(advice.includes(line), line));
});

test('pede as despesas e rejeita valores ambíguos ou negativos', async () => {
  const { say } = createHarness();
  for (const input of [
    'simular economia',
    'simular economia 4000',
    'simular economia 4000 gastos -50',
    'simular economia 4000 gastos 40.50',
    'simular economia 90071992547410 gastos 0',
    'simular economia 0 gastos 0',
    'simular economia 1,25 gastos 0',
  ]) {
    assert.match(await say(ana, input), /Exemplo: simular economia 4000 gastos 3500/, input);
  }
});

test('sem folga, não diz que uma faixa cabe', async () => {
  const { say } = createHarness();
  const reply = await say(ana, 'simular economia 100 gastos 120,55');

  assert.match(reply, /faltam R\$ 20,55\. Ainda não dá para guardar/);
  assert.doesNotMatch(reply, /cabe/);
  assert.match(await say(ana, 'simular economia 3000 gastos 2900'), /é \*bom\*: faltam R\$ 50[^]*Dá para começar com menos: \*guardar 50 por mês\*/);
});
