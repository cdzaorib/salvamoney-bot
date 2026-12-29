'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { plainAmounts } = require('../src/bot/amount-text');
const { isCancelCommand, isDeleteCommand, isParcelamento } = require('../src/bot/commands');
const { parseIncome } = require('../src/bot/income-parser');
const { takeDate, takeNext, takeWhen } = require('../src/bot/relative-date');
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

test('períodos e meses também são datas: o que passou tem dia, o que vai chegar tem vencimento', () => {
  const read = (text) => {
    const { ahead, date, due, rest } = takeWhen(text, TODAY);

    return [rest, date, ahead && due];
  };

  each([
    ['gastei 200 no mercado semana passada', ['gastei 200 no mercado', '2026-09-18', false]],
    ['mês passado gastei 200 no mercado', ['gastei 200 no mercado', '2026-08-31', false]],
    ['gastei 200 no mercado em agosto', ['gastei 200 no mercado', '2026-08-31', false]],
    ['tv 1200 em julho do ano passado', ['tv 1200', '2025-07-31', false]],
    ['mercado 200 em setembro', ['mercado 200', TODAY, false]],
    ['gastei 200 no começo do mês', ['gastei 200', '2026-09-05', false]],
    ['ipva 1800 janeiro', ['ipva 1800', '2026-01-31', '2027-01-31']],
    ['dentista 300 mês que vem', ['dentista 300', null, '2026-10-31']],
    ['show 250 no fim do mês', ['show 250', null, '2026-09-30']],
    ['boleto 300 amanhã', ['boleto 300', null, '2026-09-26']],
    ['viagem 3000 em julho de 2027', ['viagem 3000', null, '2027-07-31']],
    ['paguei a luz do mês passado 100', ['paguei a luz do mês passado 100', null, false]],
    ['comprei um maiô 80', ['comprei um maiô 80', null, false]],
    ['quinta paguei 50 no mercado', ['paguei 50 no mercado', '2026-09-24', false]],
    ['mercado 50 quinta', ['mercado 50', '2026-09-24', false]],
    ['mercado quinta 50', ['mercado 50', '2026-09-24', false]],
    ['gastei 50 no mercado quinta à noite', ['gastei 50 no mercado', '2026-09-24', false]],
    ['gastei 50 no mercado na quinta de manhã', ['gastei 50 no mercado', '2026-09-24', false]],
    ['churrasco 60 nesse sábado', ['churrasco 60', '2026-09-19', false]],
    ['paguei a segunda 100', ['paguei a segunda 100', null, false]],
    ['gastei 80 no almoço de domingo', ['gastei 80 no almoço', '2026-09-20', false]],
    ['cerveja 80 para sábado', ['cerveja 80', null, '2026-09-26']],
    ['dentista 200 pra segunda', ['dentista 200', null, '2026-09-28']],
    ['uber 30 para segunda via do rg', ['uber 30 para segunda via do rg', null, false]],
  ], read);

  // Mais de um dia, ou um dia que se repete, não é a data do gasto.
  for (const text of ['gastei 50 no mercado toda sexta', 'gastei 12 na padaria todo sábado', 'gastei 200 no mercado até domingo', 'gastei 50 no bar quinta e sexta', 'gastei 50 no bar sábado e domingo']) {
    assert.deepEqual(read(text), [text, null, false], text);
  }
});

test('o vencimento de uma conta é lido antes ou depois do nome dela', () => {
  const read = (text) => {
    const { due, isDue, rest } = takeWhen(text, TODAY, { isBill: true });

    return [rest, isDue && due];
  };

  each([
    ['boleto 300 vence dia 28', ['boleto 300', '2026-09-28']],
    ['boleto 300 para dia 20', ['boleto 300', '2026-10-20']],
    ['dia 28 vence o boleto de 300', ['o boleto de 300', '2026-09-28']],
    ['sexta vence o boleto de 300', ['o boleto de 300', '2026-10-02']],
    ['boleto 300 vence hoje', ['boleto 300', TODAY]],
    ['quinta venceu o boleto de 300', ['o boleto de 300', '2026-09-24']],
    ['venceu ontem o aluguel 900', ['o aluguel 900', '2026-09-24']],
  ], read);
});

test('o dia de uma conta por vir é sempre o próximo', () => {
  const read = (text) => {
    const { due, rest } = takeNext(text, TODAY);

    return [rest.trim(), due];
  };

  each([
    ['boleto 300 dia 28', ['boleto 300', '2026-09-28']],
    ['boleto 300 dia 20', ['boleto 300', '2026-10-20']],
    ['boleto 300 dia 10/01', ['boleto 300', '2027-01-10']],
    ['boleto 300 sexta', ['boleto 300', '2026-10-02']],
    ['pizza 60 quinta que vem', ['pizza 60', '2026-10-01']],
    ['boleto 300 amanhã', ['boleto 300', '2026-09-26']],
    ['boleto 300 dia 5 do mês que vem', ['boleto 300', '2026-10-05']],
  ], read);
});

test('um gasto é lido do jeito que a pessoa escreve', () => {
  each([
    ['comprei cerveja para sexta 80', { desc: 'cerveja', valor: 80 }],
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
    ['gastamos 200 no mercado', { desc: 'mercado', valor: 200 }],
    ['quitei o carnê 300', { desc: 'carnê', valor: 300 }],
    ['gastei 200 no mercado em agosto', { data: '2026-08-31', desc: 'mercado', valor: 200 }],
    ['paguei 1200 de ipva em janeiro', { data: '2026-01-31', desc: 'ipva', valor: 1200 }],
    ['anotar uber 20', { desc: 'uber', valor: 20 }],
    ['bota 20 de uber aí', { desc: 'uber', valor: 20 }],
    ['coloca aí mercado 50', { desc: 'mercado', valor: 50 }],
    ['renda para vestido 30', { desc: 'renda para vestido', valor: 30 }],
    ['reservei 300 no hotel', { desc: 'hotel', valor: 300 }],
  ], (text) => parsearGasto(text, TODAY));
});

test('frase com valor que não é um gasto não vira gasto', () => {
  for (const text of ['agora ganho 4000', 'tenho que pagar 900 de iptu', '50 reais é muito pra um almoço?', 'me lembra de pagar 100 de luz dia 10',
    'emprestei 50 pro Carlos', 'joguei 50 no lixo', 'meu saldo é 50 e a fatura 30', 'gastei 20 e 30 no lanche', '10 dias de viagem', 'viagem em 2027',
    'luz 100 dia 28', 'ipva 1200 em janeiro', 'dentista 300 mês que vem', 'vou gastar 300 com dentista semana que vem', 'show 250 no fim do mês',
    'minha fatura veio 1200', 'a fatura está em 1200', 'chegou a conta de luz 120', 'dei 2 voltas no parque', 'comprei 2 livros de 40', 'foi 30', 'faltou 20 no caixa',
    'coloca 300 na poupança', 'adicionar 100 na reserva', 'separei 300 reais', 'marcar dentista 200', 'tem 300 na conta', 'mudar salário para 3500', 'renda 3000', 'novo saldo 500',
    'dia 28 vence o boleto de 300', 'venceu o boleto de 300', 'vou pagar a fatura de 900 dia 28']) {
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

    return income && (income.ask ? 'pergunta' : income.extra ? { extra: income.extra } : income.coming ? { coming: income.coming }
      : [income.value, income.day, income.received].filter(Boolean));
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
    ['mudar salário para 3500', [3500]],
    ['atualizar minha renda para 3500', [3500]],
    ['novo salário 3500', [3500]],
    ['informar renda 3000', [3000]],
    ['renda 3000', [3000]],
    ['cadastrar salário líquido de 3000 todo dia 5', [3000, 5]],
    ['mudar meu salário pra 3500', [3500]],
    ['mudar meu salário', 'pergunta'],
    ['anotar que recebi 3000 de salário', [3000, true]],
    ['caiu meu salário', [true]],
    ['recebi 3000 de salário', [3000, true]],
    ['ganhei 50', { extra: 50 }],
    ['recebi um pix de 100', { extra: 100 }],
    ['recebo 500 hoje', { extra: 500 }],
    ['anotar que recebi 500', { extra: 500 }],
    ['adicionar 13º de 3000', { extra: 3000 }],
    ['cadastrar renda extra 500', { extra: 500 }],
    ['minha renda extra foi 500', { extra: 500 }],
    ['tive um bônus de 500 esse mês', { extra: 500 }],
    ['pix recebido do João 500', { extra: 500 }],
    ['registrar entrada de 500', { extra: 500 }],
    ['receita 500', { extra: 500 }],
    ['recebo 500 semana que vem', { coming: 500 }],
    ['vou receber 1500 de décimo terceiro', { coming: 1500 }],
    ['em janeiro vou passar a ganhar 4000', { coming: 4000 }],
    ['vou receber 5000 por mês', [5000]],
    ['recebo 800 dia 20 e 2200 dia 5', 'pergunta'],
    ['tive um aumento', 'pergunta'],
    ['ganho 200 por dia', 'pergunta'],
    ['recebo 800 de aluguel', 'pergunta'],
    ['tenho uma renda extra de 500 por mês', 'pergunta'],
    ['meu salário ainda não caiu', null],
    ['meu salário acabou, gastei 500', null],
    ['cadastrar salário da minha esposa 3000', null],
    ['colocar salário na poupança', null],
    ['colocar renda fixa 500', null],
    ['entrada do carro 5000', null],
    ['receita federal 200', null],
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
