'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { changesDetail, readChange, readNotSpent, readRetold, retoldAmount, saysItIsWrong, saysNeverMind, withAmount } = require('../src/bot/value-fix');

const summary = (text) => {
  const { kind, name, value, wrong } = readChange(text) || {};

  return kind ? [kind, name, value, wrong] : null;
};

test('uma correção sem nome traz só o valor certo, e às vezes o errado', () => {
  for (const text of [
    'errei, foi 60', 'Errei! Foi 60', 'opa, foi 60', 'ops 60', 'na verdade foi 60', 'na verdade gastei 60', 'o valor certo é 60', 'valor 60', 'correção: 60', 'digo, 60',
    'foi 60', 'é 60', 'eram 60', 'deu 60', 'foi 60 na verdade', '60, não 50', 'foi R$ 60,00 e não 50', 'corrigir valor para 60', 'mudar para 60', 'desculpa, foi 60 reais',
  ]) {
    const { name, value } = readChange(text) || {};

    assert.deepEqual([name, value], ['', 60], text);
  }

  for (const text of ['não foi 50, foi 60', 'não é 50 é 60', 'não gastei 50, gastei 60', 'nao eram 50, eram 60']) {
    assert.deepEqual(summary(text), ['correcao', '', 60, 50], text);
  }
});

test('uma correção com nome diz de qual registro ela fala, e como a pessoa contou', () => {
  const expected = {
    'correção: mercado 60': ['correcao', 'mercado', 60, null],
    'errei, o mercado foi 60': ['correcao', 'mercado', 60, null],
    'na verdade gastei 60 no mercado': ['correcao', 'mercado', 60, null],
    'o mercado foi 60, não 50': ['correcao', 'mercado', 60, null],
    'não gastei 30 no uber, foi 20': ['correcao', 'uber', 20, 30],
    'mudar o aluguel para 950': ['pedido', 'aluguel', 950, null],
    'quero alterar o valor da luz para 180': ['pedido', 'luz', 180, null],
    'mudar mercado 50 para 60': ['pedido', 'mercado', 60, 50],
    'o aluguel subiu para 950': ['agora', 'aluguel', 950, null],
    'aluguel aumentou de 900 para 950': ['agora', 'aluguel', 950, null],
    'agora a netflix custa 55': ['agora', 'netflix', 55, null],
    'o aluguel é 950': ['conta', 'aluguel', 950, null],
    'a internet custa 100 por mês': ['conta', 'internet', 100, null],
    'o boleto veio 350': ['veio', 'boleto', 350, null],
    'chegou a conta de luz 210': ['veio', 'conta de luz', 210, null],
    'o mercado foi 60': ['foi', 'mercado', 60, null],
    'foi 60 no mercado': ['foi', 'mercado', 60, null],
    'opa, mercado 60': ['foi', 'mercado', 60, null],
  };

  for (const [text, reading] of Object.entries(expected)) {
    assert.deepEqual(summary(text), reading, text);
  }
});

test('o que não corrige valor nenhum continua com o significado de sempre', () => {
  for (const text of [
    'mercado 60', 'gastei 60 no mercado', 'na verdade recebo 3000', 'na verdade tenho 2500', 'errei, guardei 350', 'o aluguel vence dia 10', 'mudar o vencimento para 10',
    'foi 60?', 'o aluguel é 950?', 'quanto foi o mercado?', 'mudar mercado para lazer', '123456', 'foi 111111', '', 'troca de óleo 150', `foi 60 ${'muito '.repeat(40)}`, 'foi 60\nfoi 70',
  ]) {
    assert.equal(readChange(text), null, text);
  }
});

test('"não paguei a luz" e "não comprei o tênis" contam o que não aconteceu', () => {
  const expected = {
    'não paguei a luz': [true, 'luz', null, false],
    'ainda não paguei o boleto de 300': [true, 'boleto', 300, false],
    'não paguei a luz ainda': [true, 'luz', null, false],
    'não gastei 50 no mercado': [false, 'mercado', 50, false],
    'não comprei o tênis': [false, 'tenis', null, false],
    'não paguei': [true, '', null, false],
    'não paguei ainda': [true, '', null, false],
    'não gastei nada hoje': [false, '', null, true],
    'não comprei': [false, '', null, true],
  };

  for (const [text, [isBill, name, value, nothing]] of Object.entries(expected)) {
    assert.deepEqual(readNotSpent(text), { isBill, name, nothing, value }, text);
  }

  for (const text of ['não paguei a luz?', 'não gastei muito', 'não gastei à toa', 'não quero pagar a luz', 'paguei a luz', 'não']) {
    assert.equal(readNotSpent(text), null, text);
  }
});

test('"errei" pede o valor certo, e "ignora isso" desiste do que foi anotado', () => {
  for (const text of ['errei', 'Errei o valor!', 'me enganei', 'não foi 50', 'valor errado', 'não foi isso não', 'digitei errado']) {
    assert.equal(saysItIsWrong(text), true, text);
    assert.equal(saysNeverMind(text), false, text);
  }

  for (const text of ['ignora isso', 'desconsidera', 'não era pra anotar', 'foi sem querer', 'era só um teste', 'não comprei isso', 'não anota isso']) {
    assert.equal(saysNeverMind(text), true, text);
    assert.equal(saysItIsWrong(text), false, text);
  }

  for (const text of ['errei, foi 60', 'não foi 50, foi 60', 'mercado 50', 'não gastei 50 no mercado', 'ignora o mercado']) {
    assert.equal(saysItIsWrong(text) || saysNeverMind(text), false, text);
  }
});

test('depois de "na verdade" vem uma frase inteira, do jeito que a pessoa escreveu', () => {
  assert.equal(readRetold('Na verdade tenho 2500 na Conta'), 'tenho 2500 na Conta');
  assert.equal(readRetold('errei, recebo 3500 todo dia 6'), 'recebo 3500 todo dia 6');
  assert.equal(readRetold('Na verdade, não comprei o tênis'), 'não comprei o tênis');
  assert.equal(readRetold('correção: é farmácia'), 'é farmácia');

  for (const text of ['errei', 'na verdade', 'mercado 50', 'não, foi 60', 'opa, mercado 60']) {
    assert.equal(readRetold(text), null, text);
  }

  assert.deepEqual(retoldAmount('guardei 350'), { node: 'economias', value: 350 });
  assert.deepEqual(retoldAmount('tenho 2500 reais'), { node: 'saldoInformado', value: 2500 });
  assert.equal(retoldAmount('tenho 2500 na conta'), null);
});

test('o dia, o cartão e o nome são detalhes que o bot não muda sozinho', () => {
  for (const text of [
    'foi ontem', 'foi na sexta', 'foi dia 15', 'foi no cartão', 'isso foi no nubank', 'não era mercado, era farmácia', 'errei o nome', 'o nome é farmácia', 'a data foi ontem', 'na verdade foi 60 ontem', 'na verdade é em 4x',
  ]) {
    assert.equal(changesDetail(text), true, text);
  }

  for (const text of ['foi 60', 'mercado 50', 'na verdade estou triste', 'ontem gastei 50 no mercado', 'cartão', 'obrigado']) {
    assert.equal(changesDetail(text), false, text);
  }
});

test('a frase refeita troca só o dinheiro: datas, parcelas e prazos ficam', () => {
  const expected = [
    ['posso comprar um tênis de 300?', 350, null, 'posso comprar um tênis de 350?'],
    ['simular compra 1200 em 6x', 1500, null, 'simular compra 1500 em 6x'],
    ['boleto 300 dia 28', 350, null, 'boleto 350 dia 28'],
    ['viajar em 2027 com 5000', 6000, null, 'viajar em 2027 com 6000'],
    ['mercado 50 e uber 20', 25, 20, 'mercado 50 e uber 25'],
    ['gastei R$ 1.200,50 no mercado', 1300, null, 'gastei 1300 no mercado'],
  ];

  for (const [text, value, wrong, again] of expected) {
    assert.equal(withAmount(text, value, wrong), again, text);
  }

  // Com dois valores, só a pessoa sabe qual mudou.
  assert.equal(withAmount('mercado 50 e uber 20', 25), null);
  assert.equal(withAmount('mercado 50', 60, 40), null);
  assert.equal(withAmount('quando vence o nubank?', 60), null);
});
