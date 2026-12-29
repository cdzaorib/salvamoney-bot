'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parsearGasto, parsearGastoIncompleto } = require('../src/expense-parser');
const { chatWith } = require('./helpers/finance-chat');

const read = (text) => {
  const { desc, valor } = parsearGasto(text, '2026-10-20') || {};

  return desc ? `${desc} ${valor}` : null;
};

test('o que a pessoa fez vira o nome do gasto', () => {
  const cases = {
    'abasteci 100': 'combustível 100', 'abasteci 100 de gasolina': 'gasolina 100', 'abasteci o carro 150': 'combustível 150', 'almocei 35': 'almoço 35', 'apostei 20': 'aposta 20',
    'bebi 30 de cerveja': 'cerveja 30', 'coloquei 50 de gasolina': 'gasolina 50', 'comi fora 60': 'refeição fora 60', 'comi um lanche 25': 'lanche 25', 'consertei o carro 800': 'conserto do carro 800',
    'cortei o cabelo 40': 'corte de cabelo 40', 'enchi o tanque 250': 'combustível 250', 'estacionei 15': 'estacionamento 15', 'fiz as unhas 35': 'unhas 35', 'fiz compras no mercado 300': 'compras no mercado 300',
    'fui no mercado 120': 'mercado 120', 'fui no mercado e gastei 120': 'mercado 120', 'fui de uber 20': 'uber 20', 'jantei 60 no outback': 'jantar no outback 60', 'lavei o carro 40': 'lavagem do carro 40',
    'passei na padaria e deu 25': 'padaria 25', 'pedi 2 pizzas 80': '2 pizzas 80', 'pedi uma pizza 60': 'pizza 60', 'peguei um uber 20': 'uber 20', 'perdi 50 na aposta': 'aposta 50',
    'recarreguei o celular 20': 'recarga do celular 20', 'renovei a cnh 200': 'renovação da cnh 200', 'saquei 100': 'saque 100', 'tirei 100 da conta': 'saque da conta 100', 'tomei um café 8': 'café 8',
    'transferi 50 pro João': 'João 50', 'troquei o óleo 150': 'troca do óleo 150', 'usei 30 de uber': 'uber 30', 'viajei de ônibus 90': 'ônibus 90',
  };

  Object.entries(cases).forEach(([text, expected]) => assert.equal(read(text), expected, text));
  ['pedi 50 pro meu pai', 'pedi dinheiro pro meu pai 50', 'peguei 50 emprestado', 'coloquei 100 de lado', 'coloquei 100 na poupança', 'perdi 50 na rua', 'fiz 30 anos', 'transferi 500 para a poupança']
    .forEach((text) => assert.equal(read(text), null, text));
});

test('sem o valor, só pergunta quando a pessoa costuma pagar por aquilo', () => {
  const asks = { almocei: 'almoço', 'cortei o cabelo': 'corte de cabelo', 'fui ao médico': 'médico', 'fui no mercado': 'mercado', 'pedi uma pizza': 'pizza', 'peguei um uber': 'uber' };

  Object.entries(asks).forEach(([text, desc]) => assert.equal(parsearGastoIncompleto(text)?.desc, desc, text));
  ['cortei gastos', 'fui na casa da minha mãe', 'fui na escola', 'passei na prova', 'pedi demissão', 'peguei gripe', 'tomei banho', 'tomei remédio']
    .forEach((text) => assert.equal(parsearGastoIncompleto(text), null, text));
});

test('dinheiro que só muda de conta não é gasto; o que saiu para outra pessoa é', async () => {
  const chat = chatWith();

  for (const text of ['transferi 500 para minha conta', 'transferi 500 do nubank para o inter', 'fiz um ted de 500 para minha conta', 'passei 500 para a outra conta']) {
    assert.match(await chat.say(text), /só mudou de conta/, text);
  }

  assert.match(await chat.talk('depositei 300', '3300'), /R\$ 3\.300 livres/);
  assert.match(await chat.say('fiz um pix de 200 pra poupança'), /Você guardou \*R\$ 200\*/);
  assert.match(await chat.say('coloquei 100 de lado'), /Você guardou \*R\$ 100\*/);
  assert.deepEqual(chat.spent(), []);

  await chat.talk('fiz um pix de 50 pro João', 'transferi 80 para a conta da minha mãe');
  assert.deepEqual(chat.spent(), ['João 50 Outros', 'conta da minha mãe 80 Outros']);
});

test('valor sem o nome recebe a pergunta, seja qual for o verbo', async () => {
  for (const text of ['paguei 50', 'já paguei 50', 'mandei 50', 'transferi 50', 'fiz um pix de 50', 'passei 50 no débito', 'passei R$ 50 no débito', 'gastei 50 reais no pix']) {
    const chat = chatWith();

    assert.match(await chat.say(text), /R\$ 50,00 com o quê\?/, text);
    await chat.say('mercado');
    assert.deepEqual(chat.spent(), ['mercado 50 Alimentação'], text);
  }
});

test('vários gastos na mesma frase aceitam estes verbos', async () => {
  const chat = chatWith();

  await chat.say('almocei 35, peguei um uber 20 e abasteci 100');
  assert.deepEqual(chat.spent(), ['almoço 35 Alimentação', 'uber 20 Transporte', 'combustível 100 Transporte']);
});
