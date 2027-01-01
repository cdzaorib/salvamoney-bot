'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { toKeep, toReread } = require('../src/agent/bank-text');
const { createAgentHarness, say } = require('./helpers/agent-harness');
const { USERS } = require('./helpers/assistant-harness');
const { BANK, CARD, connectedEnv, fakePluggy, fromBank, onCard } = require('./helpers/fake-pluggy');

// As compras do banco, da lista até o "sim", com uma pergunta para a IA no meio. O aviso de consentimento promete
// que o extrato não é gravado e não vai para a IA.

const ana = USERS.ana;
const NAMES = /zenaide|quitanda/i;
const ROWS = [onCard('c', 'QUITANDA FELIZ', 77.13, '2026-12-15'), fromBank('b', 'PIX ENVIADO ZENAIDE', -731.19, '2026-12-20')];

function start({ rows = ROWS, ...options } = {}) {
  const bank = fakePluggy({ accounts: [CARD, BANK], pages: [rows] });

  return createAgentHarness({ env: connectedEnv(ana), fetchImpl: bank.fetchImpl, now: new Date('2026-12-22T15:00:00.000Z'), ...options });
}

// O que foi para o provedor, em qualquer tarefa: conversa, reescrita e resumo.
const sent = ({ model }) => JSON.stringify([...model.requests, ...model.fastRequests]);
const imported = (chat) => Object.values(chat.userValue(ana, 'gastos') || {}).flatMap((month) => Object.values(month)).filter(({ origem }) => origem === 'banco');
const QUESTION = /🏦 Lanço nos seus gastos as \*2 compras novas\* do banco \(R\$ 808,32\)\? Responda \*SIM\* para lançar ou \*NÃO\* para deixar como está\.$/;

test('uma pergunta para a IA no meio da conciliação não custa o sim: a pergunta volta por último e o sim lança', async () => {
  const chat = start({ script: [say('São as compras que o seu banco mostrou desde o mês passado.')] });

  assert.match(await chat.say(ana, 'conciliar banco'), /2 compras novas[\s\S]*Responda \*SIM\*/);

  const reply = await chat.say(ana, 'me explica o que é tudo isso aí');

  assert.match(reply, /^São as compras que o seu banco mostrou/);
  assert.match(reply, QUESTION);
  assert.match(await chat.say(ana, 'sim'), /^✅ Pronto! Lancei 2 compras/);
  assert.equal(imported(chat).length, 2);
  chat.assertScriptDone();
});

test('a pergunta da conciliação não volta para sempre: depois de alguma conversa, ela é esquecida', async () => {
  const chat = start({ script: [say('Primeira resposta para você.'), say('Segunda resposta para você.'), say('Terceira resposta para você.')] });

  await chat.say(ana, 'conciliar banco');
  assert.match(await chat.say(ana, 'me explica o que é tudo isso aí'), QUESTION);
  assert.match(await chat.say(ana, 'e por que você acha isso?'), QUESTION);
  assert.doesNotMatch(await chat.say(ana, 'entendi, mas qual é a vantagem disso?'), /Lanço nos seus gastos/);
  assert.match(await chat.say(ana, 'sim'), /Não tenho nenhuma pergunta em aberto/);
  assert.equal(imported(chat).length, 0);
});

test('privacidade: a lista do banco não fica guardada na conversa nem vai para a IA', async () => {
  for (const command of ['conciliar banco', 'extrato bancário']) {
    const chat = start({ script: [say('Posso ajudar com outra coisa também.')] });

    assert.match(await chat.say(ana, command), NAMES, 'a pessoa vê a lista');
    assert.doesNotMatch(JSON.stringify(chat.userValue(ana, 'memoria')), NAMES, `${command}: guardada na conversa`);
    assert.doesNotMatch(JSON.stringify(chat.sessions), NAMES, `${command}: guardada na sessão`);
    await chat.say(ana, 'me explica o que é tudo isso aí');
    assert.equal(chat.model.requests.length, 1);
    assert.doesNotMatch(sent(chat), NAMES, `${command}: enviada para a IA`);
    assert.match(sent(chat), /lista de movimentações do banco, que só a pessoa viu|Essa lista não fica guardada/);
  }
});

test('privacidade: depois de importadas, as compras do banco aparecem para a pessoa e seguem sem nome para a IA', async () => {
  const chat = start({
    narrator: () => say('Aqui estão os seus últimos gastos, como você pediu.'),
    script: [say('A maior parte foi de uma compra do banco.')],
  });

  await chat.say(ana, 'conciliar banco');
  await chat.say(ana, 'sim');
  assert.match(await chat.say(ana, 'últimos gastos'), NAMES);
  assert.match(await chat.say(ana, 'qual foi meu maior gasto?'), NAMES, 'sai como o bot escreveu, sem passar pela reescrita');
  assert.equal(chat.model.fastRequests.length, 0);
  await chat.say(ana, 'me explica por que esse mês saiu tão caro assim');
  assert.equal(chat.model.requests.length, 1);
  assert.doesNotMatch(sent(chat), NAMES);
});

test('privacidade: uma lista guardada antes desta regra também não vai para a IA', () => {
  const list = '🏦 *Conferi seus bancos* de 01/12 a 22/12\n\n🆕 *1 compra nova*: R$ 731,19\n• 20/12 · Zenaide · R$ 731,19 · Outros';
  const review = '✅ Pronto! Lancei 1 compra (R$ 731,19).\n\n❓ *1 de 2* · É a mesma compra?\nZenaide · R$ 731,19\n\n*1* - Sim\n*2* - Não';

  assert.doesNotMatch(toReread(list), NAMES);
  assert.doesNotMatch(toKeep(list), NAMES);
  assert.doesNotMatch(toReread('Prévia do extrato · 1 saída(s) nova(s) · R$ 731,19\n20/12/2026 · Zenaide · R$ 731,19'), NAMES);
  assert.doesNotMatch(toKeep('🧾 *Últimas movimentações*\n20/12 · −R$ 731,19 · PIX ENVIADO ZENAIDE'), NAMES);
  assert.match(toReread(review), /^✅ Pronto! Lancei 1 compra \(R\$ 731,19\)\.\n\n\[pergunta sobre um gasto/);
  assert.doesNotMatch(toReread(review), NAMES);

  for (const text of ['✅ Anotei: *mercado* — R$ 30,00', 'Qual foi o valor? *1* - 10', '']) {
    assert.equal(toReread(text), text);
    assert.equal(toKeep(text), text);
  }
});
