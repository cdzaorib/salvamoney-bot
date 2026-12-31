'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { fillCommand } = require('../src/bot/missing-piece');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');
const { chatWith } = require('./helpers/finance-chat');

const { ana } = USERS;
const FRIENDS = [{ apelido: 'Bia', tag: USERS.bia.tag }, { apelido: 'Carlos', tag: USERS.carlos.tag }];
const fill = (command, answer, friends = FRIENDS) => fillCommand(command, answer, { friends, today: '2026-10-20' });

function chatWithFriends() {
  const { amigos } = friendsSeed().grupos.SALVAMONEY.usuarios[ana.tag];

  return chatWith({ amigos });
}

test('a resposta entra no lugar que falta, do jeito que a pessoa escrever', () => {
  const cases = [
    ['posso comprar tv de {preço}?', ['1500', 'R$ 1.500', 'custa 1500', 'uns 1500 reais', '1500 à vista', '1500 no pix'], 'posso comprar tv de 1500?'],
    ['posso comprar tv de {preço}?', ['1500 em 10x', '10x de 150', '10 parcelas de R$ 150', 'em 10x de 150 sem juros'], 'posso comprar tv de 1500 em 10x?'],
    ['comprei tv {valor} em 10x', ['1500', '1500 no total', '10x de 150', 'a parcela é 150', '150 cada', '150 por mês'], 'comprei tv 1500 em 10x'],
    ['adicionar cartão Inter vence dia {dia}', ['10', 'dia 10', 'todo dia 10', 'vence dia 10'], 'adicionar cartão Inter vence dia 10'],
    ['adicionar cartão Inter vence dia {dia}', ['vence dia 10 e fecha dia 3', 'fecha dia 3 e vence dia 10'], 'adicionar cartão Inter vence dia 10 fecha dia 3'],
    ['dividir 80 com {amigo}', ['Carlos', 'com o Carlos', 'só o carlos'], 'dividir 80 com Carlos'],
    ['dividir 80 com {amigo}', ['Carlos e Bia', 'com o Carlos e a Bia'], 'dividir 80 com Carlos e Bia'],
    ['dívida cartão {valor e detalhes}', ['2000 com juros de 12%', 'uns 2000 com juros de 12%'], 'dívida cartão 2000 com juros de 12%'],
    ['limite de {valor} para mercado', ['300', 'R$ 300', 'uns 300 reais'], 'limite de 300 para mercado'],
  ];

  cases.forEach(([command, answers, expected]) => {
    answers.forEach((answer) => assert.deepEqual(fill(command, answer), { command: expected, question: null }, `${command} <- ${answer}`));
  });
});

test('se ainda falta algo, vem mais uma pergunta; outro assunto não vira resposta', () => {
  assert.match(fill('dividir {valor} com {amigo}', '80').question, /Com quem você quer dividir\? Quem você tem por aqui: \*Bia\* e \*Carlos\*/);
  assert.match(fill('cobrar {valor} de {amigo}', '80', []).question, /De quem você quer cobrar\? Você ainda não tem amigos por aqui/);
  assert.match(fill('comprei tv {valor} em {vezes}x', '1500').question, /Em quantas vezes\?/);
  assert.equal(fill('comprei tv 1500 em {vezes}x', '12').command, 'comprei tv 1500 em 12x');
  assert.equal(fill('comprei tv {valor} em {vezes}x', '12x de 100').command, 'comprei tv 1200 em 12x');

  for (const [command, answer] of [
    ['posso comprar tv de {preço}?', 'mercado 50'], ['limite de {valor} para mercado', 'gastei 50 no uber'], ['adicionar cartão Inter vence dia {dia}', '32'],
    ['adicionar cartão Inter vence dia {dia}', 'uber 20'], ['comprei tv 1500 em {vezes}x', '100'], ['dividir 80 com {amigo}', 'uber 20'], ['dívida cartão {valor e detalhes}', '50 no mercado'],
  ]) {
    assert.equal(fill(command, answer), null, `${command} <- ${answer}`);
  }
});

test('nome que não está entre os amigos é avisado, sem perder o pedido', () => {
  assert.match(fill('dividir 80 com {amigo}', 'com o João').message, /Não encontrei \*João\* entre seus amigos\. Quem você tem por aqui: \*Bia\* e \*Carlos\*/);
  assert.match(fill('dividir 80 com {amigo}', '654321').message, /convide essa pessoa primeiro: \*adicionar amigo 654321\*/);
  assert.match(fill('cobrar 80 de {amigo}', 'Carlos e Bia').message, /Uma pessoa por vez/);
  assert.equal(fill('cobrar 80 de {amigo}', '654321').command, 'cobrar 80 de 654321');
});

test('dividir e cobrar perguntam o que falta e terminam o pedido', async () => {
  const split = chatWithFriends();

  assert.match(await split.say('dividir a pizza'), /Qual foi o valor total\?/);
  assert.match(await split.say('80'), /Com quem você quer dividir\? Quem você tem por aqui/);
  assert.match(await split.say('com o Carlos'), /\*Pizza\*[^]*Total: R\$ 80,00[^]*Carlos: R\$ 40,00[^]*Posso enviar a solicitação\?$/);

  const charge = chatWithFriends();

  assert.match(await charge.say('cobrar o Carlos'), /Quanto você quer cobrar de \*Carlos\*\?/);
  assert.match(await charge.say('50'), /Carlos: R\$ 50,00\n\nNada entra nos seus gastos: é só a cobrança\.\n\nPosso enviar a solicitação\?$/);
  assert.match(await charge.say('sim'), /Cobrança criada ✅ Carlos: R\$ 50,00\.\n\nEnviei a solicitação para Carlos/);
});

test('cartão, dívida e preço também são completados pela resposta', async () => {
  const chat = chatWith();

  assert.match(await chat.say('adicionar cartão Inter'), /Que dia vence a fatura do \*Inter\*\? Responda só o dia/);
  assert.match(await chat.say('10'), /Cartão Inter cadastrado ✅[^]*Vencimento: dia 10/);
  assert.match(await chat.say('tenho dívida no cartão'), /Quanto falta pagar no \*cartão\*\?/);
  assert.match(await chat.say('2000 com juros de 12% ao mês'), /Dívida registrada ✅ cartão/);
  assert.match(await chat.say('quero comprar um iphone 15'), /Quanto custa\?[^]*\*criar meta Iphone 15 1500 até/);
  assert.match(await chat.say('5000 em 10x'), /10x de R\$ 500/);
  assert.match(await chat.say('posso comprar uma tv?'), /Quanto custa\?/);
  assert.match(await chat.say('3000'), /Cabe, mas aperta\.\*[^]*São R\$ 0 por dia para todo o resto/);
  assert.deepEqual(chat.spent(), []);
});
