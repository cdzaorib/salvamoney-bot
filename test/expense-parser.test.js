'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseMoney,
  parsearGasto,
  parsearParcelamento,
  parsearVariosGastos,
} = require('../src/expense-parser');

test('parseMoney supports common Brazilian money formats', () => {
  assert.equal(parseMoney('R$ 1.234,56'), 1234.56);
  assert.equal(parseMoney('45,90'), 45.9);
  assert.equal(parseMoney('35'), 35);
  assert.equal(parseMoney('valor desconhecido'), null);
});

test('parsearGasto handles value before and after description', () => {
  assert.deepEqual(parsearGasto('gastei 50 almoço'), {
    valor: 50,
    desc: 'almoço',
  });
  assert.deepEqual(parsearGasto('mercado 120,50'), {
    valor: 120.5,
    desc: 'mercado',
  });
});

test('parsearGasto ignores invalid expenses', () => {
  assert.equal(parsearGasto('gastei mercado'), null);
  assert.equal(parsearGasto('0 uber'), null);
});

test('parsearParcelamento handles amount before and after description', () => {
  assert.deepEqual(parsearParcelamento('parcelei 1200 TV em 12x'), {
    valor: 1200,
    desc: 'TV',
    parcelas: 12,
  });
  assert.deepEqual(parsearParcelamento('comprei parcelado notebook 3.000,00 em 10x'), {
    valor: 3000,
    desc: 'notebook',
    parcelas: 10,
  });
  assert.deepEqual(parsearParcelamento('gastei 120 em 3x no cartão'), {
    valor: 120,
    desc: 'cartão',
    parcelas: 3,
  });
  assert.equal(parsearParcelamento('paguei notebook a vista'), null);
});

test('parsearParcelamento entende a frase do dia a dia, com o total ou o valor da parcela', () => {
  assert.deepEqual(parsearParcelamento('comprei um tênis de 300 em 3x'), { desc: 'tênis', parcelas: 3, valor: 300 });
  assert.deepEqual(parsearParcelamento('comprei um celular por R$ 1.200,00 parcelado em 12 vezes'), { desc: 'celular', parcelas: 12, valor: 1200 });
  assert.deepEqual(parsearParcelamento('comprei uma TV em 10x de 199,90'), { desc: 'TV', parcelas: 10, valor: 1999 });
});

test('parsearGasto tira o artigo e a preposição do nome da compra', () => {
  assert.deepEqual(parsearGasto('comprei um tênis de 300'), { desc: 'tênis', valor: 300 });
  assert.deepEqual(parsearGasto('comprei uma bolsa por 89,90'), { desc: 'bolsa', valor: 89.9 });
});

test('uma interjeição antes do gasto não entra no nome', () => {
  for (const text of ['eita, mercado 60', 'ops mercado 60', 'desculpa, mercado 60', 'opa! mercado 60']) {
    assert.deepEqual(parsearGasto(text), { desc: 'mercado', valor: 60 }, text);
  }
});

test('o que a pessoa não gastou, ou só quer mudar, não vira gasto', () => {
  for (const text of [
    'não gastei 50 no mercado', 'nunca paguei 300 de luz', 'não comprei o tênis de 300', 'mudar aluguel para 950', 'alterar a luz 200', 'o aluguel subiu para 950',
    'a netflix aumentou de 40 para 55', 'corrigir mercado 60',
  ]) {
    assert.equal(parsearGasto(text), null, text);
    assert.equal(parsearVariosGastos(`${text}, uber 20`)?.some(({ desc }) => desc !== 'uber') || false, false, text);
  }

  for (const [text, desc, valor] of [
    ['troca de óleo 150', 'troca de óleo', 150], ['ajuste da calça 40', 'ajuste da calça', 40], ['troca pneu 300', 'troca pneu', 300], ['correção de redação 30', 'correção de redação', 30],
  ]) {
    assert.deepEqual(parsearGasto(text), { desc, valor }, text);
  }
});
