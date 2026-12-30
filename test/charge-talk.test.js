'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { USERS, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;
const HOUR = 3600000;

// Ana, Carlos e Bia, todos amigos entre si.
function everyoneFriends() {
  const seed = friendsSeed();
  const users = seed.grupos.SALVAMONEY.usuarios;

  users[carlos.tag].amigos[bia.tag] = { apelido: 'Bia', estado: 'ativa' };
  users[bia.tag].amigos[carlos.tag] = { apelido: 'Carlos', estado: 'ativa' };

  return seed;
}

// O Carlos aceitou três contas: almoço (R$ 75) e uber (R$ 20) com a Ana, cinema (R$ 30) com a Bia.
async function threeBills(options = {}) {
  const harness = createHarness({ seed: everyoneFriends(), ...options });

  for (const [payer, text] of [[ana, 'dividir 150 do almoço no pix com Carlos'], [bia, 'dividir 60 do cinema no pix com Carlos'], [ana, 'dividir 40 do uber no pix com Carlos']]) {
    await harness.say(payer, text);
    await harness.say(payer, 'sim');
    await harness.say(carlos, 'aceito');
    harness.clock.now = new Date(harness.clock.now.getTime() + 60000);
  }

  // Nenhum aviso está na tela: a frase precisa dizer sozinha de que conta fala.
  harness.clock.now = new Date(harness.clock.now.getTime() + 3 * HOUR);
  harness.takeSent();

  return harness;
}

const informed = (harness) => Object.fromEntries(Object.values(harness.userValue(carlos, 'cobrancasRecebidas'))
  .filter(({ pagamentoInformado }) => pagamentoInformado)
  .map(({ descricao, pagamentoInformado }) => [descricao, pagamentoInformado.valor]));
const paid = (harness) => Object.fromEntries(Object.values(harness.userValue(carlos, 'cobrancasRecebidas'))
  .filter(({ valorPago }) => valorPago > 0)
  .map(({ descricao, valorPago }) => [descricao, valorPago]));
const asksToConfirm = (reply) => /Responda SIM/.test(reply);
const expensesOf = (harness, user) => Object.values(harness.userValue(user, 'gastos') || {}).flatMap((month) => Object.values(month || {}))
  .filter(({ origem }) => !['cobranca', 'divisao'].includes(origem));

test('conversa: a pessoa diz que pagou, do jeito dela, e o aviso vai para a conta certa', async () => {
  const cases = [
    ['paguei a cobrança do almoço', { Almoço: 75 }],
    ['fiz o pix do cinema', { Cinema: 30 }],
    ['paguei o cinema pra Bia', { Cinema: 30 }],
    ['paguei minha parte do cinema', { Cinema: 30 }],
    ['acertei com a Bia', { Cinema: 30 }],
    ['paguei 20 do almoço pra Ana', { Almoço: 20 }],
    ['mandei 20 pra Ana do uber', { Uber: 20 }],
  ];

  for (const [text, expected] of cases) {
    const harness = await threeBills();
    const reply = await harness.say(carlos, text);

    if (asksToConfirm(reply)) {
      await harness.say(carlos, 'sim');
    }

    assert.deepEqual(informed(harness), expected, `"${text}": ${reply}`);
    assert.deepEqual(paid(harness), {}, `"${text}" não quita nada sozinho: quem recebe ainda vai confirmar`);
    assert.equal(expensesOf(harness, carlos).length, 0, `"${text}" não vira um gasto novo`);
  }
});

test('conversa: "paguei tudo" soma as contas com a pessoa e pede para confirmar', async () => {
  const harness = await threeBills();

  assert.match(await harness.say(carlos, 'quitei tudo com a Ana'), /95,00/);
  assert.deepEqual(informed(harness), {});
  await harness.say(carlos, 'sim');
  assert.deepEqual(informed(harness), { Almoço: 75, Uber: 20 });
});

test('conversa: "paguei metade" com mais de uma conta pergunta de qual e cobra só a metade', async () => {
  const harness = await threeBills();
  const reply = await harness.say(carlos, 'paguei metade');

  assert.match(reply, /^Metade de qual delas\?/);

  const number = reply.split('\n').find((line) => /Almoço/.test(line)).match(/^(\d)/)[1];

  assert.match(await harness.say(carlos, number), /R\$ 37,50/);
  await harness.say(carlos, 'sim');
  assert.deepEqual(informed(harness), { Almoço: 37.5 });
});

test('conversa: quem cobrou conta que recebeu, e só essa conta muda', async () => {
  const cases = [
    ['o Carlos me pagou 20 do almoço', { Almoço: 20 }],
    ['recebi 30 do Carlos do almoço', { Almoço: 30 }],
    ['o Carlos já me devolveu os 20 do uber', { Uber: 20 }],
    ['o Carlos me pagou 30 daqueles 75', { Almoço: 30 }],
  ];

  for (const [text, expected] of cases) {
    const harness = await threeBills();
    const reply = await harness.say(ana, text);

    if (asksToConfirm(reply)) {
      await harness.say(ana, 'sim');
    }

    assert.deepEqual(paid(harness), expected, `"${text}": ${reply}`);
    assert.equal(expensesOf(harness, ana).length, 0, `"${text}" não vira gasto nem receita`);
    assert.equal(harness.userValue(ana, 'receitas') ?? null, null);
  }
});

test('conversa: um gasto continua sendo um gasto, mesmo com contas em aberto', async () => {
  for (const [text, value] of [['paguei 50 de mercado', 50], ['paguei 90 pro mercado', 90], ['gastei 20 no uber', 20]]) {
    const harness = await threeBills();

    assert.match(await harness.say(carlos, text), /Anotei/);
    assert.deepEqual(expensesOf(harness, carlos).map((item) => item.value), [value]);
    assert.deepEqual(informed(harness), {});
  }
});

test('conversa: com duas contas esperando resposta, "aceito" pergunta qual, e a escolha vale só para ela', async () => {
  const harness = createHarness({ seed: everyoneFriends() });

  for (const [payer, text] of [[ana, 'dividir 150 do almoço no pix com Carlos'], [bia, 'dividir 60 do cinema no pix com Carlos']]) {
    await harness.say(payer, text);
    await harness.say(payer, 'sim');
  }

  const states = () => Object.fromEntries(Object.values(harness.userValue(carlos, 'cobrancasRecebidas')).map(({ descricao, estado }) => [descricao, estado]));
  const question = await harness.say(carlos, 'aceito');

  assert.match(question, /Almoço/);
  assert.match(question, /Cinema/);
  assert.equal(new Set(Object.values(states())).size, 1, 'nenhuma cobrança foi aceita sem saber qual');

  const number = question.split('\n').find((line) => /Cinema/.test(line)).match(/^(\d)/)[1];

  await harness.say(carlos, number);
  assert.equal(states().Cinema, 'aceita');
  assert.notEqual(states().Almoço, 'aceita');
});

test('conversa: responder citando o aviso escolhe a conta, mesmo que ele seja o mais antigo', async () => {
  const ids = [];
  const harness = createHarness({
    seed: everyoneFriends(),
    sendResult: (phone, message) => {
      ids.push({ id: `wamid-${ids.length + 1}`, message, phone });

      return { id: ids.at(-1).id, ok: true };
    },
  });

  for (const [payer, text] of [[ana, 'dividir 150 do almoço no pix com Carlos'], [bia, 'dividir 60 do cinema no pix com Carlos']]) {
    await harness.say(payer, text);
    await harness.say(payer, 'sim');
  }

  await harness.say(carlos, '2', { quotedId: ids.find(({ message, phone }) => phone === carlos.phone && /Almoço/.test(message)).id });

  const states = Object.fromEntries(Object.values(harness.userValue(carlos, 'cobrancasRecebidas')).map(({ descricao, estado }) => [descricao, estado]));

  assert.equal(states.Almoço, 'recusada');
  assert.notEqual(states.Cinema, 'recusada');
});
