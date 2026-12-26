'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { chatWith } = require('./helpers/finance-chat');

test('pedido pela metade: o bot pergunta só o que falta e termina o que a pessoa pediu', async () => {
  const cases = [
    ['limite mercado', /limite por mês para \*mercado\*\?/, '300', /R\$ 300/],
    ['me avise quando gastar muito com lazer', /limite por mês para \*lazer\*\?/, '200 reais', /R\$ 200/],
    ['comprei um celular em 10x', /Quanto foi \*celular\* no total\?/, '1500', /parcelado![^]*10x de R\$ 150,00/],
    ['comprei um celular em 10x', /Quanto foi \*celular\* no total\?/, '10x de 200', /Total: R\$ 2\.000,00/],
    ['tenho na conta', /Quanto você tem na conta agora\?/, '1800', /R\$ 1\.800 livres/],
    ['mudar saldo', /Quanto você tem na conta agora\?/, 'R$ 1.800', /R\$ 1\.800 livres/],
    ['guardei', /Quanto você guardou\?/, '100', /Você guardou \*R\$ 100\*/],
    ['separar para o dentista', /Quanto você quer separar para \*dentista\*\?/, '300', /Dentista[^]*R\$ 300/],
    ['despesa anual IPVA em janeiro', /Quanto é por ano\?/, '1800', /IPVA[^]*R\$ 1\.800/],
    ['quero viajar', /Quanto você quer juntar para \*Viagem\*/, '5000 até dezembro', /Meta \*Viagem\* criada: juntar \*R\$ 5\.000\*/],
    ['tenho dinheiro para investir', /Quanto é\?/, '2000', /investir|dívida|reserva/i],
  ];

  for (const [request, question, answer, result] of cases) {
    const chat = chatWith();

    assert.match(await chat.say(request), question, request);
    assert.match(await chat.say(answer), result, `${request} -> ${answer}`);
  }
});

test('"parcelei o celular" pergunta o total e depois as vezes', async () => {
  const chat = chatWith();

  assert.match(await chat.say('parcelei o celular'), /Quanto foi \*celular\* no total\?/);
  assert.match(await chat.say('1500'), /Em quantas vezes\?/);
  assert.match(await chat.say('10'), /parcelado![^]*10x de R\$ 150,00/);
  assert.equal(chat.spent().length, 10);
});

test('mudar uma conta sem dizer o valor mostra quanto está hoje; conta que não existe ensina a cadastrar', async () => {
  const chat = chatWith({ fixos: { f1: { cat: 'Moradia', desc: 'aluguel', dia: 10, value: 900 } } });

  assert.match(await chat.say('mudar aluguel'), /hoje em \*R\$ 900\*\. Qual é o novo valor\?/);
  await chat.say('950');
  assert.equal(chat.list('fixos')[0].value, 950);
  assert.match(await chatWith().say('mudar aluguel'), /Não achei \*aluguel\* nas suas contas[^]*\*aluguel 900 todo dia 10\*/);
});

test('sem dados para completar, um exemplo diz como escrever', async () => {
  const chat = chatWith();

  for (const [text, reply] of [
    ['1000 por mês', /salário ou uma conta\?/], ['adicionar conta', /\*luz 150 todo dia 10\*/], ['conta de luz', /\*paguei luz 150\*/],
    ['mover uber', /\*mover uber para Trabalho\*/], ['criar categoria', /\*criar categoria Trabalho\*/], ['mudar minha meta', /\*mudar meta Viagem para 6000\*/],
    ['quanto rende', /O que você quer simular\?/], ['limite do cartão', /é o banco que controla/], ['limite diário', /Os limites valem para o mês/],
  ]) {
    assert.match(await chat.say(text), reply, text);
  }

  assert.deepEqual([chat.spent(), chat.list('fixos'), chat.list('alertas')], [[], [], []]);
});

test('o número do modelo e o ano não são o valor da meta', async () => {
  for (const [text, name, value] of [
    ['quero juntar 5000 para um iphone 15', 'Iphone 15', 5000], ['criar meta iphone 15 5000', 'Iphone 15', 5000],
    ['criar meta viagem 5000 em 2027', 'Viagem em 2027', 5000], ['criar meta viagem de 15 dias 5000', 'Viagem de 15 dias', 5000],
  ]) {
    assert.match(await chatWith().say(text), new RegExp(`Meta \\*${name}\\* criada: juntar \\*R\\$ ${value / 1000}\\.000\\*`), text);
  }

  assert.match(await chatWith().say('quero juntar para um iphone 15'), /Quanto você quer juntar para \*Iphone 15\*/);
  assert.match(await chatWith().say('quero viajar em 2027'), /Quanto você quer juntar para \*Viagem em 2027\*/);
});
