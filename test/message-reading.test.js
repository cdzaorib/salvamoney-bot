'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { plainAmounts } = require('../src/bot/amount-text');
const { isCancelCommand, isDeleteCommand, isParcelamento } = require('../src/bot/commands');
const { parseIncome } = require('../src/bot/income-parser');
const { takeDate } = require('../src/bot/relative-date');
const {
  parsearGasto,
  parsearGastoIncompleto,
  parsearParcelamento,
  parsearVariosGastos,
} = require('../src/expense-parser');

const TODAY = '2026-09-25'; // sexta-feira

// Cada linha é uma frase e o que o bot precisa entender dela. null: não é aquilo.
function each(rows, read) {
  for (const [text, expected] of rows) {
    assert.deepEqual(read(text), expected, text);
  }
}

test('valores falados viram algarismos sem mexer no resto do texto', () => {
  each([
    ['ganho 10 mil por mês', 'ganho 10000 por mês'],
    ['recebo 2,5 mil', 'recebo 2500'],
    ['ganho 7 mil reais por mês', 'ganho 7000 reais por mês'],
    ['paguei 1,5 mil reais no conserto', 'paguei 1500 reais no conserto'],
    ['guardei 2 mil reais e gastei mil reais', 'guardei 2000 reais e gastei 1000 reais'],
    ['uns 3 mil contos', 'uns 3000 reais'],
    ['cem mil reais', '100000 reais'],
    ['gastei 2 mil e 500 no conserto', 'gastei 2500 no conserto'],
    ['gastei 5 mil e trezentos reais', 'gastei 5300 reais'],
    ['gastei 3k', 'gastei 3000'],
    ['parcelei 2 mil em 3x', 'parcelei 2000 em 3x'],
    ['parcelei 2 mil e 3x', 'parcelei 2000 e 3x'],
    ['gastei cinquenta reais no mercado', 'gastei 50 reais no mercado'],
    ['ganho três mil e quinhentos', 'ganho 3500'],
    ['recebo mil e duzentos por mês', 'recebo 1200 por mês'],
    ['guardei 200 conto hoje', 'guardei 200 reais hoje'],
    ['gastei vinte e cinco reais e cinquenta centavos no lanche', 'gastei 25,50 no lanche'],
    ['2 milkshakes por 30', '2 milkshakes por 30'],
    ['uma pizza 40', 'uma pizza 40'],
    ['mil folhas 12', 'mil folhas 12'],
    ['um milhão de reais', 'um milhão de reais'],
    ['01/12;Loja 7 Mil;10,00\n02/12;Bar;5,00', '01/12;Loja 7 Mil;10,00\n02/12;Bar;5,00'],
  ], plainAmounts);
});

test('a data citada sai da frase e o resto continua inteiro', () => {
  const read = (text) => {
    const { date, rest } = takeDate(text, TODAY);

    return [date, rest];
  };

  each([
    ['gastei 50 no mercado', [null, 'gastei 50 no mercado']],
    ['ontem gastei 50 no mercado', ['2026-09-24', 'gastei 50 no mercado']],
    ['gastei 50 no mercado anteontem à noite', ['2026-09-23', 'gastei 50 no mercado']],
    ['uber 20 dia 20', ['2026-09-20', 'uber 20']],
    ['uber 20 dia 28', ['2026-08-28', 'uber 20']],
    ['uber 20 dia 12/10', ['2025-10-12', 'uber 20']],
    ['uber 20 dia 31/12/2025', ['2025-12-31', 'uber 20']],
    ['sábado gastei 80 no bar', ['2026-09-19', 'gastei 80 no bar']],
    ['gastei 80 na sexta', ['2026-09-18', 'gastei 80']],
    ['paguei a segunda parcela 100', [null, 'paguei a segunda parcela 100']],
    ['gastei 30 na quinta da boa vista', [null, 'gastei 30 na quinta da boa vista']],
  ], read);
  assert.equal(takeDate('luz 100 dia 28', TODAY).ahead, true, 'o dia 28 ainda não chegou: pode ser um vencimento');
});

test('um gasto é lido do jeito que a pessoa escreve', () => {
  each([
    ['acabei de gastar 30 no uber', { desc: 'uber', valor: 30 }],
    ['paguei 600 de IPVA', { desc: 'IPVA', valor: 600 }],
    ['gastei uns 50 com gasolina', { desc: 'gasolina', valor: 50 }],
    ['comprei um tênis de 300', { desc: 'tênis', valor: 300 }],
    ['comprei 2 pizzas por 80', { desc: '2 pizzas', valor: 80 }],
    ['1 kg de carne 45', { desc: '1 kg de carne', valor: 45 }],
    ['ontem torrei uns 55 no boliche', { data: '2026-09-24', desc: 'boliche', valor: 55 }],
    ['passei 80 no cartão no mercado', { conta: 'cartao', desc: 'mercado', valor: 80 }],
    ['gastei 40 no pix na farmácia', { desc: 'farmácia', valor: 40 }],
    ['o uber foi 30', { desc: 'uber', valor: 30 }],
    ['foi 30 o uber', { desc: 'uber', valor: 30 }],
    ['pão 8 na padaria', { desc: 'pão na padaria', valor: 8 }],
  ], (text) => parsearGasto(text, TODAY));
});

test('frase com valor que não é um gasto não vira gasto', () => {
  for (const text of ['agora ganho 4000', 'tenho que pagar 900 de iptu', '50 reais é muito pra um almoço?', 'me lembra de pagar 100 de luz dia 10',
    'emprestei 50 pro Carlos', 'joguei 50 no lixo', 'meu saldo é 50 e a fatura 30', 'gastei 20 e 30 no lanche', '10 dias de viagem', 'viagem em 2027',
    'luz 100 dia 28', 'dei 2 voltas no parque', 'comprei 2 livros de 40', 'foi 30', 'faltou 20 no caixa']) {
    assert.equal(parsearGasto(text, TODAY), null, text);
  }
});

test('vários gastos na mesma mensagem só valem se todos forem claros', () => {
  const read = (text) => parsearVariosGastos(text, TODAY)?.map(({ conta, data, desc, valor }) => [desc, valor, data, conta].filter(Boolean)) || null;

  each([
    ['gastei 20 no uber e 30 no almoço', [['uber', 20], ['almoço', 30]]],
    ['mercado 50, uber 20, farmácia 35,90', [['mercado', 50], ['uber', 20], ['farmácia', 35.9]]],
    ['mercado 50\nuber 20\nfarmácia 35', [['mercado', 50], ['uber', 20], ['farmácia', 35]]],
    ['gastos de hoje:\n- mercado 50\n- uber 20 ontem', [['mercado', 50], ['uber', 20, '2026-09-24']]],
    ['ontem gastei 20 no uber e 15 na padaria', [['uber', 20, '2026-09-24'], ['padaria', 15, '2026-09-24']]],
    ['gastei 1.250,50 no notebook e 30 no mouse', [['notebook', 1250.5], ['mouse', 30]]],
    ['mercado 50, 35 uber', [['mercado', 50], ['uber', 35]]],
    ['gastei 50 no mercado e padaria', null],
    ['comprei 2 pizzas e 1 refrigerante por 80', null],
    ['arroz e feijão 30', null],
    ['uber 20 e ganhei 50', null],
    ['dividi 50 com a Bia e 20 com o Carlos', null],
    ['05/12/2026;MERCADO;50,00\n06/12/2026;UBER;20,00', null],
    ['mercado 50', null],
  ], read);
});

test('gasto pela metade guarda o que já foi dito para perguntar só o resto', () => {
  each([
    ['gastei 50', { valor: 50 }],
    ['gastei 50 ontem no cartão', { conta: 'cartao', data: '2026-09-24', valor: 50 }],
    ['paguei a luz', { desc: 'luz' }],
    ['comprei um tênis no cartão', { conta: 'cartao', desc: 'tênis' }],
    ['gastei muito esse mês', null],
    ['comprei umas coisas', null],
    ['paguei tudo', null],
    ['paguei a luz?', null],
    ['uber', null],
  ], (text) => parsearGastoIncompleto(text, TODAY));
});

test('parcelamento aceita o total ou o valor de cada parcela', () => {
  each([
    ['parcelei TV 1200 em 12x', { desc: 'TV', parcelas: 12, valor: 1200 }],
    ['comprei um tênis de 300 em 3x', { desc: 'tênis', parcelas: 3, valor: 300 }],
    ['comprei um celular em 10x de 150', { desc: 'celular', parcelas: 10, valor: 1500 }],
    ['sofá 2000 em 10 vezes', { desc: 'sofá', parcelas: 10, valor: 2000 }],
    ['ontem parcelei 300 no mercado em 3 parcelas', { data: '2026-09-24', desc: 'mercado', parcelas: 3, valor: 300 }],
    ['parcelei em 3x', null],
    ['da pra comprar um celular de 1500 em 10x?', null],
  ], (text) => parsearParcelamento(text, TODAY));
  assert.ok(isParcelamento('comprei uma tv parcelada'));
  assert.ok(!isParcelamento('gastei 50 no mercado'));
});

test('a renda é entendida nas frases comuns, e o que não é salário não muda a renda', () => {
  const read = (text) => {
    const income = parseIncome(text);

    return income && (income.ask ? 'pergunta' : income.extra ? { extra: income.extra } : [income.value, income.day, income.received].filter(Boolean));
  };

  each([
    ['recebo 3000 todo dia 5', [3000, 5]],
    ['meu salário é 4.500,00', [4500]],
    ['tô ganhando 4000', [4000]],
    ['meu trabalho me paga 2800 por mês', [2800]],
    ['consegui um emprego de 3000', [3000]],
    ['meu salário subiu para 5000', [5000]],
    ['recebo 1500 por quinzena', [3000]],
    ['ganho 500 por semana', [2000]],
    ['ganho 60000 por ano', [5000]],
    ['recebo 3000 no quinto dia útil', [3000, 7]],
    ['caiu meu salário', [true]],
    ['recebi 3000 de salário', [3000, true]],
    ['ganhei 50', { extra: 50 }],
    ['recebi um pix de 100', { extra: 100 }],
    ['tive um aumento', 'pergunta'],
    ['ganho 200 por dia', 'pergunta'],
    ['recebo 800 de aluguel', 'pergunta'],
    ['meu salário ainda não caiu', null],
    ['meu salário acabou, gastei 500', null],
    ['gastei 50 no mercado', null],
  ], read);
});

test('só pedido de apagar apaga: cancelar, pergunta e desabafo não', () => {
  for (const text of ['apagar último', 'apaga o mercado', 'desfaz aquele gasto do mercado', 'lancei errado', 'esse gasto tá duplicado', 'já tinha pago a luz']) {
    assert.ok(isDeleteCommand(text), text);
  }

  for (const text of ['tem algo errado nos meus gastos?', 'deu tudo errado hoje', 'fui cobrado duas vezes no mercado', 'gastei errado esse mês']) {
    assert.ok(!isDeleteCommand(text), text);
  }

  assert.ok(isCancelCommand('Cancelar'));
  assert.ok(isCancelCommand('cancela.'));
  assert.ok(!isCancelCommand('cancelar cobrança 1'));
});
