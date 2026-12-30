'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inPeriod, takePeriod } = require('../src/bot/period-text');

// Sexta-feira.
const TODAY = '2026-09-25';
const read = (text, today = TODAY) => {
  const { period, rest } = takePeriod(text, today);

  return period ? [period.from, period.to, rest] : null;
};

test('período: a frase vira o primeiro dia, o último e o resto dela', () => {
  [
    ['cobranças de outubro', '2026-10-01', '2026-10-31', 'cobranças'],
    ['contas com a Bia em outubro', '2026-10-01', '2026-10-31', 'contas com a Bia'],
    ['quanto eu devo esse mês?', '2026-09-01', '2026-09-30', 'quanto eu devo?'],
    ['pendências deste mês', '2026-09-01', '2026-09-30', 'pendências'],
    ['o que falta receber no mês que vem', '2026-10-01', '2026-10-31', 'o que falta receber'],
    ['histórico de pagamentos do mês passado', '2026-08-01', '2026-08-31', 'histórico de pagamentos'],
    ['cobranças da semana', '2026-09-21', '2026-09-27', 'cobranças'],
    ['cobranças da semana que vem', '2026-09-28', '2026-10-04', 'cobranças'],
    ['pagamentos da semana passada', '2026-09-14', '2026-09-20', 'pagamentos'],
    ['cobranças de hoje', '2026-09-25', '2026-09-25', 'cobranças'],
    ['pagamentos de ontem', '2026-09-24', '2026-09-24', 'pagamentos'],
    ['cobranças dos próximos 7 dias', '2026-09-25', '2026-10-02', 'cobranças'],
    ['pagamentos dos últimos 30 dias', '2026-08-27', '2026-09-25', 'pagamentos'],
    ['cobranças das próximas duas semanas', '2026-09-25', '2026-10-09', 'cobranças'],
    ['cobranças até sexta', null, '2026-10-02', 'cobranças'],
    ['cobranças até segunda', null, '2026-09-28', 'cobranças'],
    ['cobranças até dia 10', null, '2026-10-10', 'cobranças'],
    ['cobranças até 10/01', null, '2027-01-10', 'cobranças'],
    ['cobranças até o fim do mês', null, '2026-09-30', 'cobranças'],
    ['histórico de pagamentos deste ano', '2026-01-01', '2026-12-31', 'histórico de pagamentos'],
    ['histórico de pagamentos do ano passado', '2025-01-01', '2025-12-31', 'histórico de pagamentos'],
    ['contas que dividi em março de 2025', '2025-03-01', '2025-03-31', 'contas que dividi'],
  ].forEach(([text, from, to, rest]) => assert.deepEqual(read(text), [from, to, rest], text));
});

test('período: uma palavra parecida não é um período', () => {
  ['cobranças do almoço', 'contas com a Maia', 'cobranças vencidas', 'cobrança da maionese', 'contas com o Julio', 'a parte do Carlos é 50', 'cobranças do hotel', '']
    .forEach((text) => assert.deepEqual(takePeriod(text, TODAY), { period: null, rest: text }, text));
});

test('período: o mês sem ano é o mais perto de hoje, para trás ou para a frente', () => {
  assert.deepEqual(read('cobranças de dezembro', '2027-01-05').slice(0, 2), ['2026-12-01', '2026-12-31']);
  assert.deepEqual(read('cobranças de janeiro', '2026-12-28').slice(0, 2), ['2027-01-01', '2027-01-31']);
  assert.deepEqual(read('cobranças de março', '2026-12-28').slice(0, 2), ['2027-03-01', '2027-03-31']);
  assert.deepEqual(read('cobranças de fevereiro', '2026-02-10').slice(0, 2), ['2026-02-01', '2026-02-28']);
  // Com o ano dito, vale o que foi dito.
  assert.deepEqual(read('cobranças de dezembro do ano passado', '2026-12-28').slice(0, 2), ['2025-12-01', '2025-12-31']);
  assert.equal(takePeriod('cobranças de dezembro', '2027-01-05').period.name, 'dezembro de 2026');
});

test('período: o nome serve de título e completa uma frase', () => {
  const wordsOf = (text) => {
    const { name, when } = takePeriod(text, TODAY).period;

    return [name, when];
  };

  assert.deepEqual(wordsOf('cobranças de outubro'), ['outubro', 'em outubro']);
  assert.deepEqual(wordsOf('cobranças desse mês'), ['este mês', 'neste mês']);
  assert.deepEqual(wordsOf('cobranças até sexta'), ['até sexta', 'até sexta']);
  assert.deepEqual(wordsOf('cobranças dos próximos 7 dias'), ['próximos 7 dias', 'nos próximos 7 dias']);
});

test('período: vale quando qualquer uma das datas cai nele, e um lado pode ficar aberto', () => {
  const october = { from: '2026-10-01', to: '2026-10-31' };

  assert.equal(inPeriod(['2026-09-25', '2026-10-10'], october), true);
  assert.equal(inPeriod(['2026-09-25', null], october), false);
  assert.equal(inPeriod('2026-10-31', october), true);
  assert.equal(inPeriod('2026-11-01', october), false);
  assert.equal(inPeriod('2020-01-01', { from: null, to: '2026-10-31' }), true);
  assert.equal(inPeriod([], october), false);
});
