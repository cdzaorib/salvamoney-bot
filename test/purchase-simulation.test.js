'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { baseSeed, createHarness, USERS } = require('./helpers/assistant-harness');

const DATE = new Date('2026-12-14T14:30:00Z');

test('simula parcelas em centavos, mostra mês apertado e compara com o custo à vista', async () => {
  const { firebase, say } = createHarness({
    now: DATE,
    seed: baseSeed({
      [USERS.ana.tag]: {
        perfilFinanceiro: { rendaMensal: 3000, orcamentoMensal: 2600 },
        metasEconomia: { '2026_11': { ativo: true, valorMeta: 500 } },
        gastos: {
          '2026_11': { mercado: { value: 300 }, celular: { value: 400, parcelaId: 'celular' } },
          '2027_0': { celular: { value: 400, parcelaId: 'celular' } },
        },
      },
    }),
  });

  const reply = await say(USERS.ana, 'simular compra R$ 1.000,00 em 3x gastos 1900 ou à vista 900');
  assert.match(reply, /Dezembro\/2026: \+R\$ 333,34 · sobra de R\$ 366,66 · faltam R\$ 133,34 para a meta · R\$ 33,34 acima do orçamento/);
  assert.match(reply, /Janeiro\/2027: \+R\$ 333,33 · sobra de R\$ 366,67/);
  assert.match(reply, /Fevereiro\/2027: \+R\$ 333,33 · sobra de R\$ 766,67/);
  assert.match(reply, /À vista em Dezembro\/2026: R\$ 900,00 · R\$ 100,00 a menos no total · déficit de R\$ 200,00/);
  assert.equal(firebase.sets.length + firebase.updates.length + firebase.pushes.length, 0);
});

test('usa somente meses fechados do titular e separa parcelas da média de gastos', async () => {
  const { say } = createHarness({
    now: DATE,
    seed: baseSeed({
      [USERS.ana.tag]: {
        perfilFinanceiro: { rendaMensal: 3000 },
        gastos: {
          '2026_9': { a: { value: 1000 }, b: { value: 500, parcelaId: 'antiga' } },
          '2026_10': { a: { value: 1400 } },
          '2026_11': { a: { value: 2000 } },
        },
      },
      [USERS.carlos.tag]: { perfilFinanceiro: { rendaMensal: 2000 } },
    }),
  });

  const reply = await say(USERS.ana, 'posso comprar 600 em 2x mês que vem guardando 500?');
  assert.match(reply, /R\$ 1\.200,00 \(média de 2 meses fechados com registros\)/);
  assert.match(reply, /Janeiro\/2027: \+R\$ 300,00 · sobra de R\$ 1\.500,00 · meta cabe/);
  assert.doesNotMatch(reply, /Dezembro\/2026/);
  assert.match(await say(USERS.carlos, 'simular compra 600 em 2x'), /Preciso dos seus gastos habituais/);
});

test('pede a renda ou o formato correto e bloqueia consulta sem sessão', async () => {
  const { say, sessions } = createHarness({ now: DATE });
  assert.match(await say(USERS.ana, 'simular compra 0,02 em 3x'), /pelo menos R\$ 0,01/);
  assert.match(await say(USERS.ana, 'simular compra 50 em 99x'), /1 a 12 parcelas/);
  assert.match(await say(USERS.ana, 'simular compra 600 em 2x gastos 0'), /Cadastre sua renda líquida/);
  delete sessions[USERS.ana.phone];
  assert.match(await say(USERS.ana, 'simular compra 600 em 2x gastos 0'), /Entre na sua conta/);
});
