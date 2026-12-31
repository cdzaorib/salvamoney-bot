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

// O que o Carlos deve, e para quem: [nome da conta, valor, estado, dia combinado].
const owedBy = (harness, user) => Object.values(harness.userValue(user, 'cobrancasRecebidas') || {})
  .map(({ descricao, estado, promessa, valorCobrado }) => [descricao, valorCobrado, estado, promessa?.data || null]).sort();

test('conversa: "devo 40 pro Carlos do uber" é uma dívida com o Carlos, e não uma conta para separar dinheiro', async () => {
  const cases = [
    ['devo 40 pro Carlos do uber', ['Uber', 40, 'aceita', null], /R\$ 40,00\* para Carlos, de \*Uber\*\?/],
    ['tô devendo 30 pra Bia do almoço de ontem', ['Almoço', 30, 'aceita', null], /de \*Almoço\* do dia 24\/09\?/],
    ['fiquei devendo 20 pro Carlos', ['Acerto', 20, 'aceita', null], /R\$ 20,00\* para Carlos\?/],
    // O dia solto é quando pretende pagar; junto do nome da compra, é quando ela foi.
    ['devo 35 pra Bia dia 28', ['Acerto', 35, 'aceita', '2026-09-28'], /para pagar em 28\/09\?/],
    ['devo 35 pra Bia dia 10', ['Acerto', 35, 'aceita', '2026-10-10'], /para pagar em 10\/10\?/],
    ['devo 35 pra Bia do almoço dia 20', ['Almoço', 35, 'aceita', null], /de \*Almoço\* do dia 20\/09\?/],
  ];

  for (const [text, expected, preview] of cases) {
    const harness = createHarness({ seed: everyoneFriends() });
    const friend = /Bia/.test(text) ? bia : carlos;

    assert.match(await harness.say(ana, text), preview, text);
    assert.deepEqual(owedBy(harness, ana), [], 'nada é anotado antes do sim');
    assert.deepEqual(harness.takeSent(), []);
    assert.match(await harness.say(ana, 'sim'), /^Anotado ✅ Você deve/);
    assert.deepEqual(owedBy(harness, ana), [expected], text);

    const [notice, ...others] = harness.takeSent();

    assert.deepEqual(others, []);
    assert.equal(notice.phone, friend.phone);
    assert.equal(/Disse que paga em/.test(notice.message), Boolean(expected[3]), notice.message);
  }
});

test('conversa: dívida com quem não é amigo, com o cartão ou em forma de pergunta não vira aviso para ninguém', async () => {
  for (const text of ['devo 50 pro João', 'devo 500 no cartão', 'quanto eu devo pro Carlos?', 'não devo 40 pro Carlos', 'devo 20 pra Bia e 30 pro Carlos']) {
    const harness = createHarness({ seed: everyoneFriends() });

    await harness.say(ana, text);
    await harness.say(ana, 'sim');
    assert.deepEqual(owedBy(harness, ana), [], text);
    assert.deepEqual(harness.takeSent(), [], text);
  }
});

test('conversa: contar uma dívida que o amigo já cobrou não cria outra', async () => {
  const charged = async () => {
    const harness = createHarness({ seed: everyoneFriends() });

    await harness.say(carlos, 'cobrar 40 da Ana pelo uber');
    await harness.say(carlos, 'sim');
    harness.takeSent();

    return harness;
  };
  const same = await charged();

  assert.match(await same.say(ana, 'devo 40 pro Carlos'), /já te cobrou R\$ 40,00, de \*Uber\*, e falta a sua resposta[^]*1\. É a mesma\n2\. É outra/);
  assert.match(await same.say(ana, '1'), /^Cobrança aceita ✅/);
  assert.deepEqual(owedBy(same, ana), [['Uber', 40, 'aceita', null]]);
  assert.match(await same.say(ana, 'devo 40 pro Carlos do uber'), /já tem R\$ 40,00 em aberto com Carlos, de \*Uber\*/);
  assert.match(await same.say(ana, 'é a mesma'), /não criei nada de novo/);
  assert.equal(owedBy(same, ana).length, 1);

  // "É outra" segue com a pergunta de sempre, e "cancelar" não anota nada.
  await same.say(ana, 'devo 40 pro Carlos');
  assert.match(await same.say(ana, 'é outra'), /^Anotar que você deve/);
  await same.say(ana, 'sim');
  assert.deepEqual(owedBy(same, ana), [['Acerto', 40, 'aceita', null], ['Uber', 40, 'aceita', null]]);

  const given = await charged();

  await given.say(ana, 'devo 40 pro Carlos');
  assert.match(await given.say(ana, 'cancelar'), /não anotei nada/);
  assert.deepEqual(owedBy(given, ana), [['Uber', 40, 'aguardando_aceite', null]]);

  // Outra coisa, com outro nome: não pergunta à toa, mas avisa que já existe uma do mesmo valor.
  assert.match(await given.say(ana, 'devo 40 pro Carlos do cinema'), /de \*Cinema\*\? Essa é além dos R\$ 40,00 de \*Uber\*, que já esperam a sua resposta/);
  // Uma dívida de outro valor não tem nada a ver com a cobrança.
  await given.say(ana, 'cancelar');
  assert.doesNotMatch(await given.say(ana, 'devo 41 pro Carlos'), /Uber/);
});

test('conversa: a conta que o amigo pagou e já cobrou não é anotada em dobro', async () => {
  const harness = createHarness({ seed: everyoneFriends() });

  await harness.say(carlos, 'cobrar 45 da Ana pelo almoço');
  await harness.say(carlos, 'sim');
  assert.match(await harness.say(ana, 'o Carlos pagou 90 do almoço, divide entre nós'), /já te cobrou R\$ 45,00, de \*Almoço\*/);
  await harness.say(ana, 'é a mesma');
  assert.deepEqual(owedBy(harness, ana), [['Almoço', 45, 'aceita', null]]);
});

test('conversa: dívida "todo mês" anota a de agora e diz quem pode repetir', async () => {
  const harness = createHarness({ seed: everyoneFriends() });

  assert.match(await harness.say(ana, 'devo 40 pro Carlos da internet todo mês'), /Anoto só a de agora: para repetir todo mês, Carlos é quem cria/);
  await harness.say(ana, 'sim');
  assert.deepEqual(owedBy(harness, ana), [['Internet', 40, 'aceita', null]]);
});

test('conversa: "paguei 40" maior que a última cobrança fala das outras contas em aberto', async () => {
  const owing = async (other) => {
    const harness = createHarness({ seed: everyoneFriends() });

    await harness.say(carlos, 'cobrar 80 da Ana pelo hotel');
    await harness.say(carlos, 'sim');
    await harness.say(ana, 'aceito');
    await harness.say(other, 'cobrar 25 da Ana pelo café');
    await harness.say(other, 'sim');
    harness.takeSent();

    return harness;
  };

  // A mesma pessoa cobrou as duas: o valor cobre a menor e parte da outra, e o bot mostra a conta antes.
  const same = await owing(carlos);

  assert.match(await same.say(ana, 'paguei R$ 40'), /R\$ 40,00 para Carlos\?[^]*Café: R\$ 25,00[^]*Hotel: R\$ 15,00 de R\$ 80,00/);
  assert.deepEqual(same.takeSent(), [], 'ninguém é avisado antes do sim');

  // Cobranças de pessoas diferentes: só cabe na do Carlos.
  const others = await owing(bia);

  assert.match(await others.say(ana, 'paguei 40'), /R\$ 40,00 em \*Hotel\* — para Carlos/);
  // Não cabe em nenhuma: continua dizendo o limite.
  assert.match(await (await owing(bia)).say(ana, 'paguei 400'), /Informe um valor até esse limite/);
  // Cabe na que acabou de chegar: é dela.
  assert.match(await (await owing(bia)).say(ana, 'paguei 20'), /Pagamento de R\$ 20,00 informado ✅ \*Café\*/);
});

test('conversa: "vou pagar dia 30", sem dizer a quem, confirma antes de avisar o amigo', async () => {
  const owing = async (...debts) => {
    const harness = createHarness({ seed: everyoneFriends() });

    for (const debt of debts) {
      await harness.say(ana, debt);
      await harness.say(ana, 'sim');
    }

    harness.takeSent();

    return harness;
  };

  for (const text of ['vou pagar dia 30', 'pago dia 30', 'só consigo pagar dia 30', 'vou pagar o cinema dia 30']) {
    const harness = await owing('devo 40 pro Carlos do cinema');

    assert.match(await harness.say(ana, text), /^Posso avisar Carlos que você paga \*Cinema\* em 30\/09\?/, text);
    assert.deepEqual(harness.takeSent(), [], 'ninguém é avisado antes do sim');
    await harness.say(ana, 'sim');
    assert.deepEqual(owedBy(harness, ana), [['Cinema', 40, 'aceita', '2026-09-30']]);
    assert.deepEqual(harness.takeSent().map(({ phone }) => phone), [carlos.phone]);
    // O mesmo dia, de novo: já está combinado, e ninguém é avisado outra vez.
    await harness.say(ana, text);
    assert.deepEqual(harness.takeSent(), []);
  }

  const two = await owing('devo 40 pro Carlos do cinema', 'devo 25 pra Bia do lanche');
  const question = await two.say(ana, 'vou pagar dia 30');

  assert.match(question, /^Qual destas você vai pagar em 30\/09\?/);
  await two.say(ana, question.split('\n').find((line) => /Lanche/.test(line)).match(/^(\d)/)[1]);
  assert.deepEqual(owedBy(two, ana), [['Cinema', 40, 'aceita', null], ['Lanche', 25, 'aceita', '2026-09-30']]);

  // Uma conta antiga não é o assunto: a frase pode ser sobre qualquer outra coisa.
  const old = await owing('devo 40 pro Carlos do cinema');

  old.clock.now = new Date(old.clock.now.getTime() + 4 * 24 * HOUR);
  await old.say(ana, 'vou pagar dia 30');
  await old.say(ana, 'sim');
  assert.deepEqual(owedBy(old, ana), [['Cinema', 40, 'aceita', null]]);
});

test('conversa: pedir a lista duas vezes não estraga a escolha, e o número vale para a última que apareceu', async () => {
  const harness = await threeBills();

  assert.match(await harness.say(carlos, 'pendentes'), /Responda com o número\.$/);
  assert.match(await harness.say(carlos, 'pendentes'), /Responda com o número\.$/);

  const list = await harness.say(carlos, 'quanto eu devo pra Bia?');

  assert.match(list, /1\. Bia: Cinema|1\. Cinema/);
  assert.match(await harness.say(carlos, '1'), /Cinema/);
});
