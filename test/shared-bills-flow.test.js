'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FINAL_STATES, ESTADOS, storedEstado, valorCobradoCents, valorPagoCents } = require('../src/bot/charge-state');
const { ALL_FEATURES, USERS, createHarness, friendsSeed } = require('./helpers/assistant-harness');

// As contas entre amigos do jeito que elas acontecem: três pessoas, cada uma no seu WhatsApp. Cada mensagem chega duas
// vezes (o WhatsApp repete entregas) e o servidor reinicia entre uma etapa e outra. Nada pode ser contado em dobro.
const { ana, bia, carlos } = USERS;

function everyoneFriends() {
  const seed = friendsSeed();
  const users = seed.grupos.SALVAMONEY.usuarios;

  users[carlos.tag].amigos[bia.tag] = { apelido: 'Bia', estado: 'ativa' };
  users[bia.tag].amigos[carlos.tag] = { apelido: 'Carlos', estado: 'ativa' };

  return seed;
}

const listOf = (harness, user, side) => Object.values(harness.userValue(user, side) || {}).filter(Boolean);
const sum = (items, valueOf) => items.reduce((total, item) => total + valueOf(item), 0);
const toCents = (value) => Math.round(Number(value || 0) * 100);
const expensesOf = (harness, user) => Object.values(harness.userValue(user, 'gastos') || {}).flatMap((month) => Object.values(month || {}))
  .filter((expense) => expense && !expense.cancelado);

// Onde está cada centavo da conta, lido das duas cópias.
function ledger(harness, payer, friends) {
  const sent = listOf(harness, payer, 'cobrancasEnviadas');
  const received = friends.flatMap((friend) => listOf(harness, friend, 'cobrancasRecebidas').filter(({ tagOrigem }) => tagOrigem === payer.tag));
  const isLive = (charge) => ![ESTADOS.CANCELADA, ESTADOS.RECUSADA].includes(storedEstado(charge));

  // Quem cobrou e quem deve olham para a mesma cobrança.
  assert.deepEqual(
    sent.map((charge) => [charge.id, storedEstado(charge), valorCobradoCents(charge), valorPagoCents(charge)]).sort(),
    received.map((charge) => [charge.id, storedEstado(charge), valorCobradoCents(charge), valorPagoCents(charge)]).sort(),
  );

  return {
    asked: sum(sent.filter(isLive), valorCobradoCents),
    friends: friends.map((friend) => sum(expensesOf(harness, friend), ({ value }) => toCents(value))),
    mine: sum(expensesOf(harness, payer), ({ value }) => toCents(value)),
    open: sent.filter((charge) => !FINAL_STATES.has(storedEstado(charge))).length,
    outlay: sum(expensesOf(harness, payer), ({ value, valorBruto }) => toCents(valorBruto ?? value)),
    paid: sum(sent, valorPagoCents),
  };
}

// A mesma mensagem, entregue duas vezes, com uma reinicialização no meio. Só a primeira pode ter efeito.
async function twice(harness, user, text) {
  const messageId = `${user.tag}-${text}-${harness.clock.now.getTime()}`;
  const reply = await harness.say(user, text, { messageId });

  harness.restart();
  await harness.say(user, text, { messageId });
  harness.clock.now = new Date(harness.clock.now.getTime() + 60 * 1000);

  return reply;
}

test('R$ 100,00 entre três, na conversa: um aceita, o outro recusa, o pagamento vem em duas partes, e nada se repete', async () => {
  const harness = createHarness({ seed: everyoneFriends() });
  const state = () => ledger(harness, carlos, [ana, bia]);
  const noticesTo = (user) => harness.takeSent().filter(({ phone }) => phone === user.phone);

  // 1. Carlos paga a conta e divide.
  const preview = await twice(harness, carlos, 'paguei 100 de churrasco e quero dividir com Ana e Bia');

  assert.match(preview, /Total: R\$ 100,00[^]*Sua parte: R\$ 33,3[34]\nAna: R\$ 33,3[34]\nBia: R\$ 33,3[34]/);
  assert.deepEqual(state(), { asked: 0, friends: [0, 0], mine: 0, open: 0, outlay: 0, paid: 0 }, 'a prévia não grava nada');
  await twice(harness, carlos, 'sim');

  const asked = state();

  assert.equal(asked.asked + asked.mine, 10000, 'as três partes somam a conta inteira');
  assert.deepEqual([asked.friends, asked.open, asked.outlay, asked.paid], [[0, 0], 2, 10000, 0], 'ninguém deve nada antes de aceitar');
  assert.equal(harness.takeSent().length, 2, 'um pedido para cada pessoa');
  assert.match(await harness.say(carlos, 'quem me deve?'), /Esperando aceite: R\$ 66,6[67]\. Só conta como certo depois da resposta/);

  // 2. Ana aceita.
  await twice(harness, ana, 'aceito');

  const [anaPart] = state().friends;

  assert.ok(anaPart === 3333 || anaPart === 3334);
  assert.deepEqual(state(), { ...asked, friends: [anaPart, 0] }, 'a parte da Ana entra nos gastos dela, uma vez só');
  assert.equal(noticesTo(carlos).length, 1);

  // 3. Bia não reconhece: a parte dela volta para quem pagou.
  await twice(harness, bia, 'recuso');
  assert.deepEqual(state(), { asked: anaPart, friends: [anaPart, 0], mine: 10000 - anaPart, open: 1, outlay: 10000, paid: 0 });
  assert.equal(noticesTo(carlos).length, 1);

  // 4. Ana paga uma parte. Dizer que pagou não registra o pagamento: falta o Carlos confirmar.
  await twice(harness, ana, 'paguei 20 do churrasco');
  await twice(harness, ana, 'sim');
  assert.equal(state().paid, 0);
  assert.equal(noticesTo(carlos).length, 1);
  await twice(harness, carlos, 'recebi');
  assert.deepEqual([state().paid, state().open, state().mine], [2000, 1, 10000 - anaPart]);
  assert.match(await harness.say(ana, 'quanto eu devo pro Carlos?'), /Churrasco, faltam R\$ 13,3[34] de R\$ 33,3[34]/);

  // 5. Ana paga o resto.
  await twice(harness, ana, 'paguei o resto do churrasco');
  await twice(harness, ana, 'sim');
  await twice(harness, carlos, 'recebi');

  const settled = { asked: anaPart, friends: [anaPart, 0], mine: 10000 - anaPart, open: 0, outlay: 10000, paid: anaPart };

  assert.deepEqual(state(), settled);
  assert.match(await harness.say(carlos, 'pendências'), /Bia não reconheceu Churrasco/, 'falta só decidir o que fazer com a parte recusada');
  await twice(harness, carlos, '1');

  // 6. O histórico conta as duas partes, e o dinheiro devolvido não é renda do Carlos.
  const history = await harness.say(carlos, 'histórico de pagamentos');

  assert.match(history, /Você recebeu R\$ 33,3[34]\./);
  assert.match(history, /Ana pagou R\$ 13,3[34] para você \(Churrasco\)[^]*Ana pagou R\$ 20,00 para você \(Churrasco\)/);
  assert.match(await harness.say(ana, 'histórico de pagamentos'), /Você pagou R\$ 33,3[34]\./);
  assert.equal(harness.userValue(carlos, 'receitas'), undefined);

  // 7. O servidor volta, repete os avisos que ficaram na fila e recebe tudo de novo: nada muda.
  harness.takeSent();
  harness.restart();
  await harness.service.platform.sharedBills.outbox.flush();
  await harness.say(ana, 'aceito');
  await harness.say(carlos, 'recebi');
  assert.deepEqual(state(), settled);
  assert.equal(harness.takeSent().length, 0);
});

test('a amizade acaba e a dívida fica: as duas pessoas ainda veem, pagam e confirmam', async () => {
  const harness = createHarness();
  const state = () => ledger(harness, ana, [carlos]);

  await harness.say(ana, 'dividir 200 de hotel com Carlos');
  await harness.say(ana, 'sim');
  await harness.say(carlos, 'aceito');
  await harness.say(carlos, 'remover amigo Ana');
  assert.match(await harness.say(carlos, 'sim'), /amizade|removi|amigos/i);
  harness.takeSent();
  assert.deepEqual([state().asked, state().open], [10000, 1], 'desfazer a amizade não apaga a conta');

  // Nada novo pode ser dividido, mas o que existe segue até o fim.
  assert.doesNotMatch(await harness.say(ana, 'dividir 50 de pizza com Carlos'), /Posso enviar/);
  assert.match(await harness.say(ana, 'cobranças'), /Carlos: Hotel, R\$ 100,00/);
  assert.match(await harness.say(carlos, 'cobranças'), /Ana: Hotel, R\$ 100,00/);
  await harness.say(carlos, 'paguei 100 do hotel');
  await harness.say(carlos, 'sim');
  assert.match(harness.takeSent()[0].message, /Carlos/);
  await harness.say(ana, 'recebi');
  assert.deepEqual([state().paid, state().open], [10000, 0]);
});

test('o WhatsApp falha na hora do aviso: a resposta não promete o que não fez, e o aviso sai uma vez quando ele volta', async () => {
  let isDown = false;
  const harness = createHarness({ sendResult: () => !isDown });

  await harness.say(ana, 'dividir 200 de hotel com Carlos');
  await harness.say(ana, 'sim');
  harness.takeSent();
  isDown = true;

  const reply = await harness.say(carlos, 'aceito');

  assert.match(reply, /Cobrança aceita ✅/);
  assert.doesNotMatch(reply, /[Aa]visei Ana/);
  assert.equal(harness.takeSent().length, 0);

  isDown = false;
  harness.restart();
  harness.clock.now = new Date(harness.clock.now.getTime() + 15 * 60 * 1000);
  await harness.service.platform.sharedBills.outbox.flush();
  await harness.service.platform.sharedBills.outbox.flush();

  const late = harness.takeSent();

  assert.equal(late.length, 1);
  assert.equal(late[0].phone, ana.phone);
  assert.match(late[0].message, /Carlos\* aceitou \*Hotel\*: R\$ 100,00/);
});

test('a IA fora do ar: dividir, aceitar, contestar, pagar e ver as pendências continuam funcionando', async () => {
  const broken = async () => {
    throw new Error('IA indisponível');
  };
  const harness = createHarness({
    aiGateway: { chat: broken, generate: broken, isAvailable: () => true },
    features: { ...ALL_FEATURES, conversationalAi: true },
    seed: everyoneFriends(),
  });

  await harness.say(ana, 'ativar IA');
  await harness.say(ana, 'aceito');
  assert.match(await harness.say(ana, 'dividir 90 de pizza com Carlos e Bia'), /Posso enviar as solicitações\?/);
  assert.match(await harness.say(ana, 'sim'), /Divisão registrada ✅/);
  assert.match(await harness.say(carlos, '1'), /Cobrança aceita ✅/);
  assert.match(await harness.say(bia, 'minha parte era 20'), /20,00/);
  assert.match(await harness.say(ana, 'pendências'), /Bia contestou Pizza: sugere R\$ 20,00 no lugar de R\$ 30,00/);
  await harness.say(carlos, 'paguei 30 da pizza');
  assert.match(await harness.say(carlos, 'sim'), /Ana/);
  assert.match(await harness.say(ana, 'recebi 30 do Carlos'), /./);
  assert.equal(ledger(harness, ana, [carlos, bia]).asked + ledger(harness, ana, [carlos, bia]).mine, 9000);
});

test('cada pessoa só mexe no que é dela: a conta de outras duas pessoas não aparece nem responde', async () => {
  const harness = createHarness({ seed: everyoneFriends() });

  await harness.say(ana, 'dividir 200 de hotel com Carlos');
  await harness.say(ana, 'sim');
  harness.takeSent();

  const bills = () => JSON.stringify([ana, carlos].flatMap((user) => ['cobrancasEnviadas', 'cobrancasRecebidas', 'divisoes', 'gastos'].map((part) => harness.userValue(user, part) ?? null)));
  const before = bills();

  for (const text of ['pendências', 'cobranças', 'aceitar cobrança 1', 'recusar cobrança 1', 'quanto o Carlos deve pra Ana?', 'contas com Ana', 'histórico de pagamentos com Ana']) {
    assert.doesNotMatch(await harness.say(bia, text), /Hotel|100,00/i, text);
    await harness.say(bia, 'cancelar');
  }

  // Para a Bia, isto é um gasto dela: não existe conta nenhuma que ela conheça com esse nome.
  assert.match(await harness.say(bia, 'paguei 100 do hotel'), /Anotei: \*hotel\* — R\$ 100,00/);

  assert.ok(bills() === before, 'nada mudou nas contas dos outros dois');
  assert.equal(harness.takeSent().length, 0);
});
