'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { loanReply, readLoan } = require('../src/bot/lent-money');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');
const { chatWith } = require('./helpers/finance-chat');

const { ana } = USERS;
const chatWithFriends = () => chatWith({ amigos: friendsSeed().grupos.SALVAMONEY.usuarios[ana.tag].amigos });

test('quem emprestou, quem pegou emprestado e quem deve são coisas diferentes', () => {
  const cases = [
    ['emprestei 50 pro João', 'emprestou', 'João', 50], ['emprestei R$ 1.200 para a minha irmã', 'emprestou', 'Irmã', 1200], ['emprestei para o João 50 reais', 'emprestou', 'João', 50],
    ['emprestei dinheiro pro João', 'emprestou', 'João', null], ['ontem emprestei 50', 'emprestou', '', 50],
    ['peguei 50 emprestado com o João', 'pegou', 'João', 50], ['pedi 50 emprestado pro meu pai', 'pegou', 'Pai', 50], ['João me emprestou 50', 'pegou', 'João', 50],
    ['João me deve 50', 'deve', 'João', 50], ['a Maria está me devendo 80 do almoço', 'deve', 'Maria', 80],
  ];

  cases.forEach(([text, kind, quem, valor]) => assert.deepEqual(readLoan(text), { kind, quem, valor }, text));
  ['emprestei o carro', 'quanto me devem?', 'mercado 50', 'devo 50 para o João'].forEach((text) => assert.equal(readLoan(text) && loanReply(text), null, text));
});

test('emprestar só tira o dinheiro do saldo depois do SIM, e receber de volta não vira gasto', async () => {
  const chat = chatWith();

  assert.match(await chat.say('emprestei 50 pro João'), /Anoto que R\$ 50 saíram da sua conta, como \*Empréstimo para João\*\?[^]*envie \*recebi 50 de João\*/);
  assert.deepEqual(chat.spent(), []);
  await chat.say('sim');
  assert.deepEqual(chat.spent(), ['Empréstimo para João 50 Outros']);
  assert.match(await chat.say('recebi 50 de João'), /Para esses R\$ 50 contarem/);
  assert.equal(chat.spent().length, 1);

  assert.match(await chat.talk('emprestei dinheiro pra Maria', '80'), /Anoto que R\$ 80 saíram da sua conta, como \*Empréstimo para Maria\*/);
  assert.match(await chat.say('não'), /não/i);
  assert.equal(chat.spent().length, 1);
});

test('dinheiro emprestado que entrou é para devolver; o do banco é dívida', async () => {
  const chat = chatWith();

  assert.match(await chat.say('peguei 50 emprestado com o João'), /vai devolver, então não conta como renda[^]*\*devo 50 para João dia 28\*/);
  assert.match(await chat.say('peguei 5000 emprestado no banco'), /é uma dívida[^]*\*dívida empréstimo 5000/);
  assert.match(await chat.say('João me deve 50'), /não consigo cobrar[^]*\*adicionar amigo\* e o PIN de amizade ou o WhatsApp da pessoa, com DDD/);
  assert.deepEqual(chat.spent(), []);
});

test('com o amigo cadastrado, dá para cobrar; e um pagamento a ele sem cobrança é um gasto', async () => {
  const chat = chatWithFriends();

  assert.match(await chat.say('emprestei 50 pro Carlos'), /Para cobrar por aqui: \*cobrar 50 de Carlos\*/);
  await chat.say('não');
  assert.match(await chat.say('recebi 50 de Carlos'), /Para esses R\$ 50 contarem/);
  assert.match(await chat.say('paguei 80 pro Carlos'), /✅ [^*\n]*\*Carlos\*/);
  assert.match(await chat.say('fiz um pix de 30 pra Bia'), /✅ [^*\n]*\*Bia\*/);
  assert.deepEqual(chat.spent(), ['Carlos 80 Outros', 'Bia 30 Outros']);

  await chat.talk('cobrar 50 de Carlos', 'sim');
  assert.match(await chat.say('recebi 50 de Carlos'), /Confirmar recebimento de R\$ 50,00 de Carlos\?/);
});
