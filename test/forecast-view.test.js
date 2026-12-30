'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { forecastView } = require('../src/bot/free-balance');
const { call, consented, createAgentHarness, say, toolResults } = require('./helpers/agent-harness');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

// A previsão até o próximo pagamento com a natureza de cada número: fato, informação ou estimativa.

const { ana } = USERS;
const balance = (fields = {}) => ({
  base: { cents: 300000, tipo: 'banco' }, contas: [], contasCents: 80000, dias: 10, livreCents: 200000, metaCents: 20000, pagamento: '2026-10-05', ritmoCents: 9000, ...fields,
});

test('cada número sai com a sua natureza, e a previsão não inventa conta nova', () => {
  assert.deepEqual(forecastView(balance()), {
    ate: '2026-10-05',
    compromissos: { contasCents: 80000, metaCents: 20000, natureza: 'informado' },
    dias: 10,
    gastoAtePagamento: { cents: 90000, diasDeHistorico: 28, natureza: 'previsto', ritmoPorDiaCents: 9000 },
    saldoDeHoje: { cents: 300000, natureza: 'observado' },
    sobraNoPagamento: { cents: 110000, natureza: 'previsto' },
  });
  // A sobra prevista é exatamente o livre menos o ritmo: a mesma conta que a conversa já fazia.
  const view = forecastView(balance({ livreCents: 50000 }));

  assert.equal(view.sobraNoPagamento.cents, 50000 - 9000 * 10);
  assert.ok(view.sobraNoPagamento.cents < 0, 'previsão de faltar dinheiro aparece como número negativo, sem maquiagem');
});

test('saldo dito pela pessoa é "informado", e o calculado pela renda é "calculado": só o banco é "observado"', () => {
  assert.equal(forecastView(balance({ base: { cents: 1, tipo: 'informado' } })).saldoDeHoje.natureza, 'informado');
  assert.equal(forecastView(balance({ base: { cents: 1, tipo: 'renda' } })).saldoDeHoje.natureza, 'calculado');
  assert.equal(forecastView(balance({ base: { cents: 1, tipo: 'qualquer' } })).saldoDeHoje.natureza, 'calculado', 'na dúvida, nunca "observado"');
});

test('sem histórico de gastos não há ritmo, e sem ritmo não há previsão', () => {
  const view = forecastView(balance({ ritmoCents: 0 }));

  assert.equal(view.gastoAtePagamento, null);
  assert.equal(view.sobraNoPagamento, null);
  assert.equal(view.saldoDeHoje.cents, 300000, 'o que é conhecido continua lá');
  assert.equal(forecastView(null), null);
});

function seeded(seed) {
  Object.assign(seed.grupos.SALVAMONEY.usuarios[ana.tag], {
    gastos: { '2026_8': Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`g${index}`, { cat: 'Alimentação', date: `2026-09-${String(index + 3).padStart(2, '0')}`, desc: 'Almoço', value: 40 }])) },
    perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 5000 },
  });

  return seed;
}

test('o painel do aplicativo traz a previsão rotulada, em centavos', async () => {
  const harness = createHarness({ seed: seeded(baseSeed()) });
  const session = { group: 'SALVAMONEY', name: 'Ana', phone: ana.phone, tag: ana.tag, user: ana.tag };
  const panel = await harness.service.panel.snapshot(session, ana.phone);
  const { previsao } = panel.livre;

  assert.equal(previsao.ate, '2026-10-05');
  assert.equal(previsao.compromissos.natureza, 'informado');
  assert.equal(previsao.saldoDeHoje.natureza, 'calculado', 'sem banco conectado, o saldo vem da renda informada');
  assert.equal(previsao.gastoAtePagamento.natureza, 'previsto');
  assert.equal(previsao.gastoAtePagamento.cents, previsao.gastoAtePagamento.ritmoPorDiaCents * previsao.dias);
  assert.equal(previsao.sobraNoPagamento.cents, panel.livre.livreCents - previsao.gastoAtePagamento.cents);
});

test('a IA recebe a mesma previsão, e um valor previsto dito como certo não passa sem estar nos dados', async () => {
  let panorama;
  const harness = createAgentHarness({
    script: [
      call('panorama'),
      (request) => {
        panorama = toolResults(request).at(-1).data;

        return say(`Pelo seu ritmo, a estimativa é sobrar uns R$ ${panorama.previsao.sobraNoPagamento.valor} até o dia do pagamento.`);
      },
    ],
    seed: seeded(consented()),
  });
  const reply = await harness.say(ana, 'do jeito que eu ando gastando, como é que eu chego no dia de receber?');
  const { previsao } = panorama;

  assert.deepEqual([previsao.saldoDeHoje.natureza, previsao.compromissos.natureza, previsao.gastoAtePagamento.natureza, previsao.sobraNoPagamento.natureza],
    ['calculado', 'informado', 'previsto', 'previsto']);
  assert.equal(previsao.gastoAtePagamento.diasDeHistorico, 28);
  assert.equal(previsao.ate, '2026-10-05');
  // O número que a IA citou é o que o motor calculou: a resposta passa inteira.
  assert.equal(reply, `Pelo seu ritmo, a estimativa é sobrar uns R$ ${previsao.sobraNoPagamento.valor} até o dia do pagamento.`);
});
