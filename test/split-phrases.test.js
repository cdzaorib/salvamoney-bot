'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSplitMessage, personReferences } = require('../src/bot/split-parser');
const { ALL_FEATURES, USERS, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const NOT_A_FRIEND = 'Para dividir, a pessoa precisa ser sua amiga aqui. Envie *adicionar amigo* com o PIN de amizade ou o WhatsApp dela, com DDD.';
const FRIENDS = [
  { apelido: 'Carlos', estado: 'ativa', tag: '222222' },
  { apelido: 'Bia', estado: 'ativa', tag: '333333' },
];

function sentCharges(harness, user = USERS.ana) {
  return Object.values(harness.userValue(user, 'cobrancasEnviadas') || {});
}

function allExpenses(harness, user) {
  return Object.values(harness.userValue(user, 'gastos') || {}).flatMap((month) => Object.values(month)).filter(Boolean);
}

// Tudo o que uma divisão ou cobrança deixaria gravado, de qualquer pessoa, e os avisos enviados.
function written(harness) {
  return [
    ...Object.values(USERS).flatMap((user) => [
      ...sentCharges(harness, user),
      ...Object.values(harness.userValue(user, 'cobrancasRecebidas') || {}),
      ...allExpenses(harness, user),
      ...Object.values(harness.userValue(user, 'divisoes') || {}),
    ]),
    ...harness.sent,
  ];
}

// Quanto cada amigo ficou devendo, por código: { 222222: 75 }.
function owedByFriend(harness, user = USERS.ana) {
  return Object.fromEntries(sentCharges(harness, user).map((charge) => [charge.tagDestino, charge.valorCobrado]));
}

function payerExpense(harness, user = USERS.ana) {
  return allExpenses(harness, user).find((expense) => expense.origem === 'divisao');
}

// Manda a frase, escolhe Pix se o bot perguntar como foi pago e devolve a prévia.
async function previewOf(harness, text, user = USERS.ana) {
  const reply = await harness.say(user, text);

  return /^Como você pagou/.test(reply) ? await harness.say(user, '1') : reply;
}

function shares(text, options = {}) {
  const { draft } = parseSplitMessage(text, { friends: FRIENDS, ...options });

  return {
    ...Object.fromEntries(draft.participants.map((person) => [person.apelido, person.cents])),
    payer: draft.payerCents,
  };
}

// --- O único valor da frase, dito depois do nome, é a conta inteira ---

test('frases: "dividir com Carlos 150 no pix" divide a conta ao meio sem perguntar o total', async () => {
  const harness = createHarness();
  const preview = await harness.say(USERS.ana, 'dividir com Carlos 150 no pix');

  assert.doesNotMatch(preview, /Qual foi o valor total/);
  assert.match(preview, /Divisão — total R\$ 150,00/);
  assert.match(preview, /Você: R\$ 75,00 \(sua parte\)/);
  assert.match(preview, /Carlos: R\$ 75,00 a cobrar\n/);
  assert.deepEqual(written(harness), []);

  assert.match(await harness.say(USERS.ana, 'sim'), /Divisão registrada/);
  assert.deepEqual(owedByFriend(harness), { 222222: 75 });
  assert.equal(payerExpense(harness).value, 75);
  assert.equal(payerExpense(harness).valorBruto, 150);
});

test('frases: valor depois do nome com o nome da compra e com dois amigos', async () => {
  const pizza = createHarness();
  const three = createHarness();

  assert.match(await pizza.say(USERS.ana, 'dividi com o Carlos 80 da pizza no pix'), /Pizza — total R\$ 80,00[\s\S]*Carlos: R\$ 40,00 a cobrar\n/);
  await pizza.say(USERS.ana, 'sim');
  assert.deepEqual(owedByFriend(pizza), { 222222: 40 });
  assert.equal(payerExpense(pizza).value, 40);

  assert.match(await three.say(USERS.ana, 'dividir com Carlos e Bia 90 no pix'), /total R\$ 90,00[\s\S]*Você: R\$ 30,00 \(sua parte\)/);
  await three.say(USERS.ana, 'sim');
  assert.deepEqual(owedByFriend(three), { 222222: 30, 333333: 30 });
  assert.equal(payerExpense(three).value, 30);
});

test('frases: "rachei com a Bia 60 do uber" pergunta só como foi pago e divide 30 para cada', async () => {
  const harness = createHarness();

  assert.match(await harness.say(USERS.ana, 'rachei com a Bia 60 do uber'), /^Como você pagou R\$ 60,00\?/);

  const preview = await harness.say(USERS.ana, '1');

  assert.match(preview, /Uber — total R\$ 60,00/);
  assert.match(preview, /Bia: R\$ 30,00 a cobrar\n/);
  await harness.say(USERS.ana, 'sim');
  assert.deepEqual(owedByFriend(harness), { 333333: 30 });
  assert.equal(payerExpense(harness).value, 30);
});

test('frases: a parte dita para cada amigo continua valendo', () => {
  assert.deepEqual(shares('dividir 100 no pix com Carlos 70 e Bia 20'), { Bia: 2000, Carlos: 7000, payer: 1000 });
  assert.deepEqual(shares('dividir 300 no pix com Carlos, eu pago 200 e ele 100'), { Carlos: 10000, payer: 20000 });
  assert.deepEqual(shares('dividir 300 no pix com Carlos, ele paga 100'), { Carlos: 10000, payer: 20000 });
  assert.deepEqual(shares('dividir 300 no pix com Carlos e Bia, cada um paga 100'), { Bia: 10000, Carlos: 10000, payer: 10000 });
  assert.deepEqual(shares('dividir 150 no pix com Carlos e Bia, 50 cada'), { Bia: 5000, Carlos: 5000, payer: 5000 });
  assert.deepEqual(shares('dividir 100 no pix com Carlos, ele paga 30%'), { Carlos: 3000, payer: 7000 });
  assert.deepEqual(shares('dividir 100 no pix com Carlos e Bia, Carlos paga metade'), { Bia: 2500, Carlos: 5000, payer: 2500 });
  assert.deepEqual(shares('dividir 100 no pix com Carlos, ele paga um quarto'), { Carlos: 2500, payer: 7500 });
  assert.deepEqual(shares('dividi 100 no pix com Carlos, ele pagou 30'), { Carlos: 3000, payer: 7000 });
  // O único valor é a conta; a parte do amigo está em outro ponto da frase.
  assert.deepEqual(shares('dividir com Carlos 150 no pix, ele paga 30%'), { Carlos: 4500, payer: 10500 });
  // Dois valores sem total: o bot continua perguntando quanto foi a conta.
  assert.match(parseSplitMessage('dividir com Carlos 50 e Bia 30', { friends: FRIENDS }).error, /Qual foi o valor total/);
});

test('frases: "cobrar Carlos 50" e "Carlos me deve 150" continuam sendo o valor do amigo', () => {
  for (const [text, cents] of [['cobrar Carlos 50', 5000], ['cobrar 50 do Carlos', 5000], ['Carlos me deve 150', 15000]]) {
    const { draft } = parseSplitMessage(text, { friends: FRIENDS });

    assert.equal(draft.kind, 'charge', text);
    assert.deepEqual(draft.participants.map((person) => person.cents), [cents], text);
  }
});

// --- Quem pagou a conta foi o amigo ---

test('frases: quando o amigo pagou a conta, nada é gravado e a resposta diz quem registra', async () => {
  const cases = [
    ['a Ana pagou 100 no pix e rachamos', '*dividir 100 com Carlos*', '*gastei 50 no almoço*'],
    ['Ana pagou 80 da pizza, rachei com ela no pix', '*dividir 80 de pizza com Carlos*', '*gastei 40 com pizza*'],
    ['a Ana pagou 100, dividir comigo no pix', '*dividir 100 com Carlos*', '*gastei 50 no almoço*'],
    ['dividir 100 com a Ana, ela pagou no pix', '*dividir 100 com Carlos*', '*gastei 50 no almoço*'],
    ['quem pagou foi a Ana, rachamos 100', '*dividir 100 com Carlos*', '*gastei 50 no almoço*'],
  ];

  for (const [text, command, expense] of cases) {
    const harness = createHarness();
    const reply = await harness.say(USERS.carlos, text);

    assert.equal(reply, [
      'Quem pagou a conta é quem registra a divisão.',
      `Peça para Ana enviar: ${command}`,
      `Para anotar só a sua parte como gasto: ${expense}`,
    ].join('\n'), text);
    // Não fica pergunta em aberto: um "sim" depois não grava cobrança contra quem pagou.
    await harness.say(USERS.carlos, 'sim');
    assert.deepEqual(written(harness), [], text);
  }
});

test('frases: os dois comandos sugeridos a quem não pagou funcionam', async () => {
  const harness = createHarness();

  await harness.say(USERS.carlos, 'Ana pagou 80 da pizza, rachei com ela no pix');
  assert.match(await previewOf(harness, 'dividir 80 de pizza com Carlos'), /Pizza — total R\$ 80,00[\s\S]*Carlos: R\$ 40,00 a cobrar\n/);
  await harness.say(USERS.ana, 'sim');
  await harness.say(USERS.carlos, 'gastei 40 com pizza');

  // A cobrança sai de quem pagou (Ana) para quem não pagou (Carlos), nunca ao contrário.
  assert.deepEqual(owedByFriend(harness, USERS.ana), { 222222: 40 });
  assert.deepEqual(sentCharges(harness, USERS.carlos), []);
  assert.deepEqual(allExpenses(harness, USERS.carlos).filter((expense) => expense.origem !== 'cobranca').map((expense) => expense.value), [40]);
});

test('frases: "eu paguei" e "paguei ... e dividi" continuam criando a divisão de quem fala', async () => {
  for (const text of ['paguei 120 no jantar e dividi com Carlos no pix', 'eu paguei 120 no pix e rachamos com o Carlos',
    'quem pagou fui eu, dividir 120 com Carlos no pix']) {
    const harness = createHarness();

    assert.match(await harness.say(USERS.ana, text), /total R\$ 120,00[\s\S]*Carlos: R\$ 60,00 a cobrar\n/, text);
    await harness.say(USERS.ana, 'sim');
    assert.deepEqual(owedByFriend(harness), { 222222: 60 }, text);
  }
});

test('frases: "o Carlos pagou e dividiu comigo" e "a Bia rachou comigo" recebem a resposta de quando o amigo pagou', async () => {
  // Cada frase na terceira pessoa responde igual à frase que o bot já entendia, e nada é gravado.
  const cases = [
    ['o Carlos pagou 100 do almoço e dividiu comigo', 'Carlos pagou 100 do almoço e dividimos', { apelido: 'Carlos', shareCents: 5000, totalCents: 10000 }],
    ['Carlos dividiu 100 do almoço comigo', 'Carlos pagou 100 do almoço e dividimos', { apelido: 'Carlos', shareCents: 5000, totalCents: 10000 }],
    ['a Bia rachou o uber de 60 comigo', 'a Bia pagou o uber de 60 e rachamos', { apelido: 'Bia', shareCents: 3000, totalCents: 6000 }],
  ];

  for (const [text, known, bill] of cases) {
    const harness = createHarness();
    const { paidBy } = parseSplitMessage(text, { friends: FRIENDS });

    assert.deepEqual({ apelido: paidBy.apelido, shareCents: paidBy.shareCents, totalCents: paidBy.totalCents }, bill, text);
    assert.equal(await harness.say(USERS.ana, text), await createHarness().say(USERS.ana, known), text);
    await harness.say(USERS.ana, 'sim');
    assert.deepEqual(written(harness), [], text);
  }

  // "Com a gente" não diz quantos eram: a conta é do amigo, e a parte de quem fala fica em aberto.
  assert.deepEqual(parseSplitMessage('Carlos pagou 90 da pizza e dividiu com a gente', { friends: FRIENDS }).paidBy,
    { apelido: 'Carlos', description: 'Pizza', others: [], shareCents: null, tag: '222222', totalCents: 9000 });

  // Sem saber a parte de quem fala, a resposta mostra exemplos, e não um valor que parece certo.
  const unknown = await createHarness().say(USERS.ana, 'Carlos pagou 90 da pizza e dividiu com a gente');

  assert.equal(unknown, [
    'Quem pagou a conta é quem registra a divisão.',
    'Peça para Carlos enviar o valor e com quem dividiu. Exemplo: *dividir 90 de pizza com Ana*',
    'Para anotar só a sua parte como gasto, envie o valor dela. Exemplo: *gastei 30 com pizza*',
  ].join('\n'));
});

test('frases: "o Carlos dividiu comigo" não vira divisão quando a frase não é sobre quem fala ou não diz quantos eram', async () => {
  // Estas frases continuam fora da divisão: seguem para onde sempre seguiram.
  for (const text of ['a gente dividiu 100 com o Carlos', 'Carlos dividiu 100 com a Bia', 'paguei 90 da pizza e o Carlos dividiu com a gente',
    'paguei 100 do almoço e meu irmão dividiu comigo']) {
    assert.equal(parseSplitMessage(text, { friends: FRIENDS }), null, text);
  }
});

test('frases: "paguei 100 e o Carlos dividiu comigo" é a divisão de quem pagou, com prévia e SIM', async () => {
  for (const text of ['paguei 100 do almoço e o Carlos dividiu comigo', 'gastei 100 no almoço e o Carlos rachou comigo',
    'paguei 100 do almoço no pix, o Carlos dividiu comigo']) {
    assert.deepEqual(shares(text), { Carlos: 5000, payer: 5000 }, text);
    assert.equal(parseSplitMessage(text, { friends: FRIENDS }).draft.description, 'Almoço', text);
  }

  // Sem o valor, o bot pergunta o total em vez de anotar um gasto com o nome errado.
  assert.match(parseSplitMessage('quem pagou fui eu e o Carlos dividiu comigo', { friends: FRIENDS }).error, /^Qual foi o valor total\?/);

  const harness = createHarness();
  const preview = await previewOf(harness, 'paguei 100 do almoço e o Carlos dividiu comigo');

  assert.match(preview, /^🧾 Almoço — total R\$ 100,00\n/);
  assert.match(preview, /Carlos: R\$ 50,00 a cobrar/);
  assert.deepEqual(written(harness), []);
  await harness.say(USERS.ana, 'sim');
  assert.deepEqual(allExpenses(harness, USERS.ana).map((expense) => expense.value), [50]);
  assert.deepEqual(owedByFriend(harness), { 222222: 50 });
});

test('frases: "comprei 2 pizzas por 80" divide os R$ 80, e não a quantidade', () => {
  for (const text of ['comprei 2 pizzas por 80 e dividi com Carlos no pix', 'dividir 2 pizzas por 80 com Carlos', 'paguei 3 cervejas por 45, rachei com Carlos']) {
    const { draft } = parseSplitMessage(text, { friends: FRIENDS });

    assert.equal(draft.totalCents, text.includes('45') ? 4500 : 8000, text);
    assert.equal(draft.participants[0].cents, draft.totalCents / 2, text);
  }

  assert.equal(parseSplitMessage('comprei 2 pizzas por 80 e dividi com Carlos no pix', { friends: FRIENDS }).draft.description, 'Pizzas');
  // O número de pessoas e o valor por unidade continuam como estavam.
  assert.deepEqual(shares('dividir 150 da pizza por 3 com Carlos e Bia'), { Bia: 5000, Carlos: 5000, payer: 5000 });
  assert.deepEqual(shares('dividir 200 por 4 com Carlos'), { Carlos: 5000, payer: 15000 });
  // "Cada" depois do preço multiplica pela quantidade.
  assert.equal(parseSplitMessage('dividir 2 ingressos por 150 cada com Carlos', { friends: FRIENDS }).draft.totalCents, 30000);
  assert.deepEqual(shares('comprei 3 pizzas por 40 cada e dividi com Carlos e Bia'), { Bia: 4000, Carlos: 4000, payer: 4000 });
});

test('frases: o pedido depois da vírgula não é lido como nome de pessoa', () => {
  assert.deepEqual(shares('almocei com a Bia, rachei 60 com ela'), { Bia: 3000, payer: 3000 });
  assert.deepEqual(shares('jantei com o Carlos, dividi 80 com ele'), { Carlos: 4000, payer: 4000 });
});

test('frases: amigo que já acertou a parte dele não é confundido com quem pagou a conta', () => {
  for (const text of ['dividi 100 com Carlos no pix, ele já me pagou', 'dividi 100 com Carlos no pix e ele já pagou a parte dele',
    'dividi 100 com Carlos no pix, ele ainda não pagou']) {
    assert.deepEqual(shares(text), { Carlos: 5000, payer: 5000 }, text);
  }
});

// --- Quantas pessoas dividiram a conta ---

test('frases: "por 4" com dois amigos cobra um quarto de cada e o resto fica com quem pagou', async () => {
  const harness = createHarness();
  const preview = await harness.say(USERS.ana, 'dividir 200 por 4 com Carlos e Bia no pix');

  assert.match(preview, /Quem divide: você, Carlos, Bia, mais 1 pessoa/);
  assert.match(preview, /Você: R\$ 50,00 \(sua parte\)/);
  assert.match(preview, /Carlos: R\$ 50,00 a cobrar\n/);
  assert.match(preview, /Bia: R\$ 50,00 a cobrar\n/);
  assert.match(preview, /• Outra pessoa não está aqui: a parte dela \(R\$ 50,00\) fica com você/);
  assert.match(preview, /O seu gasto fica em R\$ 100,00/);

  assert.match(await harness.say(USERS.ana, 'sim'), /O seu gasto ficou em R\$ 100,00, e você tem R\$ 100,00 a receber\./);
  assert.deepEqual(owedByFriend(harness), { 222222: 50, 333333: 50 });
  assert.equal(payerExpense(harness).value, 100);
  assert.equal(payerExpense(harness).valorBruto, 200);
  assert.equal(Object.values(harness.userValue(USERS.ana, 'divisoes'))[0].valorLiquidoPagador, 100);
});

test('frases: "e mais 2 pessoas" entra na conta e não vira o nome da compra', async () => {
  const harness = createHarness();
  const preview = await harness.say(USERS.ana, 'dividir 100 no pix com Carlos e mais 2 pessoas');

  assert.match(preview, /Divisão — total R\$ 100,00/);
  assert.doesNotMatch(preview, /Pessoas —/);
  assert.match(preview, /Você: R\$ 25,00 \(sua parte\)/);
  assert.match(preview, /Carlos: R\$ 25,00 a cobrar\n/);
  assert.match(preview, /• Outras 2 pessoas não estão aqui: a parte delas \(R\$ 50,00\) fica com você/);
  assert.match(preview, /O seu gasto fica em R\$ 75,00/);

  await harness.say(USERS.ana, 'sim');
  assert.deepEqual(owedByFriend(harness), { 222222: 25 });
  assert.equal(payerExpense(harness).value, 75);
  assert.equal(payerExpense(harness).desc, 'Divisão');
});

test('frases: outras formas de dizer quantas pessoas dividiram', () => {
  const four = { Bia: 5000, Carlos: 5000, payer: 10000 };

  for (const text of ['dividir 200 em 4 pessoas com Carlos e Bia no pix', 'dividir 200 entre 4 com Carlos e Bia no pix',
    'dividir 200 entre 4 pessoas com Carlos e Bia no pix', 'dividir 200 com Carlos e Bia no pix, éramos 4',
    'dividir 200 do jantar por 4 com Carlos e Bia no pix', 'dividir 200 no pix com Carlos, Bia e mais uma pessoa']) {
    assert.deepEqual(shares(text), four, text);
    assert.doesNotMatch(parseSplitMessage(text, { friends: FRIENDS }).draft.description, /pessoa|ramos/i, text);
  }

  assert.deepEqual(shares('dividir 100 no pix com Carlos e mais 2'), { Carlos: 2500, payer: 7500 });
  assert.deepEqual(shares('dividir 100 no pix com Carlos e 2 amigos'), { Carlos: 2500, payer: 7500 });
});

test('frases: número de pessoas igual ao de nomes continua dividindo por igual', async () => {
  for (const text of ['dividir 90 por 3 com Carlos e Bia no pix', 'dividir 90 em 3 com Carlos e Bia no pix']) {
    const harness = createHarness();
    const preview = await harness.say(USERS.ana, text);

    assert.match(preview, /Você: R\$ 30,00 \(sua parte\)/, text);
    assert.doesNotMatch(preview, /não est/, text);
    await harness.say(USERS.ana, 'sim');
    assert.deepEqual(owedByFriend(harness), { 222222: 30, 333333: 30 }, text);
  }
});

test('frases: preço ou quantidade com "por" não vira número de pessoas', () => {
  assert.deepEqual(shares('comprei um presente por 80 e dividi com Carlos no pix'), { Carlos: 4000, payer: 4000 });
  assert.deepEqual(shares('paguei 60 por 2 ingressos e dividi com Carlos no pix'), { Carlos: 3000, payer: 3000 });
  assert.deepEqual(shares('rachei o presente por 80 com Carlos no pix'), { Carlos: 4000, payer: 4000 });
  assert.deepEqual(shares('dividi o ingresso que saiu por 60 com a Bia no pix'), { Bia: 3000, payer: 3000 });
});

test('frases: "dividir a conta por 2" sem valor pergunta o total em vez de dividir R$ 2,00', async () => {
  const harness = createHarness();

  assert.match(await harness.say(USERS.ana, 'dividir a conta por 2 com Carlos no pix'), /^Qual foi o valor total\?/);
  assert.match(await harness.say(USERS.ana, '150'), /total R\$ 150,00[\s\S]*Carlos: R\$ 75,00 a cobrar\n/);
});

test('frases: menos pessoas do que nomes citados pede para conferir e não grava nada', async () => {
  const harness = createHarness();
  const reply = await harness.say(USERS.ana, 'dividir 100 por 2 com Carlos e Bia no pix');

  assert.match(reply, /^Você falou em 2 pessoas, mas contei 3: você, Carlos e Bia\. Confira e envie de novo\./);
  await harness.say(USERS.ana, 'sim');
  assert.deepEqual(written(harness), []);
  // A saída que a resposta ensina funciona.
  assert.deepEqual(shares('dividir 100 por 2 com Carlos e Bia no pix sem mim'), { Bia: 5000, Carlos: 5000, payer: 0 });
});

// --- A parte de quem pagou, quando ela é dita ---

test('frases: a parte de quem pagou sai do total e os amigos dividem o resto', async () => {
  for (const text of ['dividir 100 com Carlos e Bia no pix, eu pago 50', 'dividir 100 com Carlos e Bia no pix, minha parte é 50',
    'dividir 100 com Carlos e Bia no pix, eu fico com 50']) {
    const harness = createHarness();
    const preview = await harness.say(USERS.ana, text);

    assert.match(preview, /Divisão — total R\$ 100,00/, text);
    assert.match(preview, /Você: R\$ 50,00 \(sua parte\)/, text);
    assert.match(preview, /Carlos: R\$ 25,00 a cobrar\n/, text);
    assert.match(preview, /Bia: R\$ 25,00 a cobrar\n/, text);
    await harness.say(USERS.ana, 'sim');
    assert.deepEqual(owedByFriend(harness), { 222222: 25, 333333: 25 }, text);
    assert.equal(payerExpense(harness).value, 50, text);
    assert.equal(payerExpense(harness).desc, 'Divisão', text);
  }
});

test('frases: parte de quem pagou que não fecha com o total não grava nada', async () => {
  const harness = createHarness();

  assert.match(await harness.say(USERS.ana, 'dividir 100 no pix com Carlos, eu pago 150'), /somam R\$ 150,00, mais que o total/);
  assert.match(await harness.say(USERS.ana, 'dividir 100 no pix com Carlos, eu pago 50 e ele 30'), /somam R\$ 80,00, menos que o total/);
  assert.match(await harness.say(USERS.ana, 'dividir 100 no pix com Carlos, eu pago 100'), /a parte de alguém ficou zerada/);
  await harness.say(USERS.ana, 'sim');
  assert.deepEqual(written(harness), []);
  // Dita antes do pedido, "eu pago 100" é a conta inteira.
  assert.deepEqual(shares('eu pago 100 e divido com Carlos no pix'), { Carlos: 5000, payer: 5000 });
});

// --- Nome que não é de um amigo ---

test('frases: nome desconhecido depois de "entre eu" recebe a mesma resposta de qualquer nome desconhecido', async () => {
  const harness = createHarness();
  const reply = await harness.say(USERS.ana, 'dividir 100 no pix entre eu, Carlos e João');

  assert.match(reply, /^Não encontrei João entre seus amigos/);
  assert.equal(reply, await harness.say(USERS.ana, 'dividir 100 no pix com Carlos, Bia e João'));
  await harness.say(USERS.ana, 'sim');
  assert.deepEqual(written(harness), []);
  // Sem nome estranho na lista, "entre eu e Carlos" segue igual.
  assert.deepEqual(shares('dividir 100 no pix entre eu e Carlos'), { Carlos: 5000, payer: 5000 });
});

// --- Seis dígitos: valor, código de amigo ou WhatsApp ---

test('frases: seis dígitos só são uma pessoa depois de "tag", "código", "com", "de" ou "para" com outro valor na frase', () => {
  const found = (text) => personReferences(text).map(({ phone, tag }) => tag || phone);

  assert.deepEqual(found('dividir 123456 no pix com Carlos'), []);
  assert.deepEqual(found('dividir 999999,99 no pix com Carlos e Bia'), []);
  assert.deepEqual(found('dividir 1.234.567,89 no pix com Carlos'), []);
  assert.deepEqual(found('dividir a conta de 123456 com Carlos'), []);
  assert.deepEqual(found('dividir com 222222'), []);
  assert.deepEqual(found('dividir 100 do almoço com 222222'), ['222222']);
  assert.deepEqual(found('dividir 100 com 222222 e 333333'), ['222222', '333333']);
  assert.deepEqual(found('cobrar 80 de 222222'), ['222222']);
  assert.deepEqual(found('dividir 150 tag 222222'), ['222222']);
  assert.deepEqual(found('cobrar 80 do código 222222 pelo almoço'), ['222222']);
  assert.deepEqual(found('dividir 100 com 11 92222-2222'), ['11 92222-2222']);
  assert.deepEqual(found('dividir 100 com 5511922222222 no pix'), ['5511922222222']);
  // O jeito antigo de cobrar: o código logo depois de "cobrar", com o valor em seguida.
  assert.deepEqual(found('cobrar 222222 80 jantar'), ['222222']);
  assert.deepEqual(found('cobrar 123456 do Carlos'), []);
  // O número de parcelas não é outro valor, e a chave Pix de quem fala não é a pessoa da conta.
  assert.deepEqual(found('dividir a conta de 150000 com Carlos em 10 vezes no Nubank'), []);
  assert.deepEqual(found('cobrar 300 de 222222 em 3 vezes'), ['222222']);
  assert.deepEqual(found('cobrar 50 do Carlos, pix 11999998888'), []);
  assert.deepEqual(found('dividir 100 com Carlos, meu pix é 11 99999-8888'), []);
  assert.deepEqual(found('dividir 100 no pix com 11 92222-2222'), ['11 92222-2222']);
});

test('frases: valor de seis dígitos é dividido como qualquer valor', async () => {
  const cases = [
    ['dividir 123456 no pix com Carlos', 'R$ 123.456,00', { 222222: 61728 }],
    ['dividir 100000 no pix com Carlos', 'R$ 100.000,00', { 222222: 50000 }],
    ['dividir 999999,99 no pix com Carlos e Bia', 'R$ 999.999,99', { 222222: 333333.33, 333333: 333333.33 }],
  ];

  for (const [text, total, owed] of cases) {
    const harness = createHarness();

    assert.ok((await harness.say(USERS.ana, text)).includes(`Divisão — total ${total}`), text);
    await harness.say(USERS.ana, 'sim');
    assert.deepEqual(owedByFriend(harness), owed, text);
  }
});

test('frases: código de um amigo vale como o apelido, com prévia, SIM e divisão por igual', async () => {
  for (const text of ['dividir 100 do almoço com 222222', 'gastei 100 no almoço, dividir com 222222']) {
    const harness = createHarness();
    const preview = await previewOf(harness, text);

    assert.match(preview, /Almoço — total R\$ 100,00/, text);
    assert.match(preview, /Carlos: R\$ 50,00 a cobrar\n/, text);
    assert.match(preview, /Está certo\? Responda \*SIM\* para eu \S[^\n]*, ou \*CANCELAR\*\.$/, text);
    assert.deepEqual(written(harness), [], text);

    await harness.say(USERS.ana, 'sim');
    // Cada lado fica com a metade, nunca com os R$ 100 inteiros.
    assert.deepEqual(owedByFriend(harness), { 222222: 50 }, text);
    assert.deepEqual(allExpenses(harness, USERS.ana).map((expense) => expense.value), [50], text);
    assert.deepEqual(allExpenses(harness, USERS.carlos).map((expense) => expense.value), [50], text);
  }
});

test('frases: cobrança pelo código de um amigo passa pela prévia antes de gravar', async () => {
  for (const text of ['cobrar 50 de 222222 pelo almoço', 'cobrar 50 do código 222222 pelo almoço', 'cobrar 222222 50 almoço']) {
    const harness = createHarness();
    const preview = await harness.say(USERS.ana, text);

    assert.match(preview, /Almoço — cobrança direta\n• Carlos: R\$ 50,00 a cobrar/, text);
    assert.deepEqual(written(harness), [], text);
    await harness.say(USERS.ana, 'sim');
    assert.deepEqual(owedByFriend(harness), { 222222: 50 }, text);
  }
});

test('frases: o código de um amigo também responde à pergunta "com quem você quer dividir?"', async () => {
  const harness = createHarness();

  assert.match(await harness.say(USERS.ana, 'dividir 80 da pizza'), /^Com quem você quer dividir\?/);
  assert.match(await harness.say(USERS.ana, '222222'), /^Como você pagou R\$ 80,00\?/);
  assert.match(await harness.say(USERS.ana, '1'), /Pizza — total R\$ 80,00[\s\S]*Carlos: R\$ 40,00 a cobrar\n/);
  await harness.say(USERS.ana, 'sim');
  assert.deepEqual(owedByFriend(harness), { 222222: 40 });
});

test('frases: seis dígitos depois de "cobrar" são o valor quando a frase cita o amigo pelo apelido', () => {
  for (const text of ['cobrar 150000 do Carlos em 2 vezes', 'cobrar 123456 do Carlos']) {
    const { draft } = parseSplitMessage(text, { friends: FRIENDS });

    assert.equal(draft.kind, 'charge', text);
    assert.deepEqual(draft.participants.map((person) => [person.apelido, person.cents]), [['Carlos', Number(text.match(/\d{6}/)[0]) * 100]], text);
  }
});

test('frases: WhatsApp de um amigo vale como o apelido dele', async () => {
  for (const text of ['dividir 100 no pix com 11 92222-2222', 'dividir 100 no pix com 5511922222222', 'dividir 100 no pix com o número (11) 92222-2222']) {
    const harness = createHarness();

    assert.match(await harness.say(USERS.ana, text), /Divisão — total R\$ 100,00[\s\S]*Carlos: R\$ 50,00 a cobrar\n/, text);
    await harness.say(USERS.ana, 'sim');
    assert.deepEqual(owedByFriend(harness), { 222222: 50 }, text);
  }
});

test('frases: código ou WhatsApp de quem não é amigo ativo não grava nada e ensina a adicionar', async () => {
  const seed = friendsSeed();

  // A Bia existe, mas o convite ainda não foi aceito.
  seed.grupos.SALVAMONEY.usuarios['111111'].amigos['333333'].estado = 'convite_enviado';

  const harness = createHarness({ seed });

  for (const text of ['dividir 150 tag 123456', 'dividir 100 no pix com 333333', 'dividir 100 no pix com 11 93333-3333',
    'dividir 100 no pix com 11 98888-7777', 'gastei 100 no almoço, dividir com 333333']) {
    assert.equal(await harness.say(USERS.ana, text), NOT_A_FRIEND, text);
  }

  for (const text of ['cobrar 80 de 333333', 'cobrar 333333 80 jantar', 'cobrar 123456 80 jantar']) {
    assert.equal(await harness.say(USERS.ana, text), NOT_A_FRIEND.replace('Para dividir', 'Para cobrar'), text);
  }

  assert.doesNotMatch(NOT_A_FRIEND, /tag/i);
  await harness.say(USERS.ana, 'sim');
  assert.deepEqual(written(harness), []);
});

test('frases: com as divisões desligadas, cobrança por código segue o fluxo antigo', async () => {
  const harness = createHarness({ features: { ...ALL_FEATURES, splits: false } });

  assert.match(await harness.say(USERS.ana, 'cobrar 80 de 222222 pelo almoço'), /Cobrança criada/);
  assert.deepEqual(owedByFriend(harness), { 222222: 80 });
});

// --- Parcelas ---

test('frases: mais de 24 parcelas é recusado em vez de virar 24', async () => {
  const harness = createHarness();

  for (const text of ['dividir 3000 em 36x no Nubank com Carlos', 'dividir 3000 em 36 vezes no Nubank com Carlos', 'dividir 3000 em 25x com Carlos']) {
    assert.match(await harness.say(USERS.ana, text), /^Consigo dividir em até 24 parcelas\./, text);
  }

  await harness.say(USERS.ana, 'sim');
  assert.deepEqual(written(harness), []);
  assert.match(await harness.say(USERS.ana, 'dividir 3000 em 24x no Nubank com Carlos'), /^Compra parcelada em 24x\./);
});

test('frases: parcela de amigo abaixo de R$ 0,01 é recusada e nada é gravado', async () => {
  const harness = createHarness();

  for (const text of ['dividir 0,05 em 3x no Nubank com Carlos', 'dividir 100 em 12x no Nubank com Carlos, Carlos 0,10']) {
    const reply = await harness.say(USERS.ana, text);

    assert.match(reply, /^O valor é pequeno demais para \d+ parcelas/, text);
    assert.match(reply, /menos de R\$ 0,01 por parcela/, text);
    await harness.say(USERS.ana, '1');
    await harness.say(USERS.ana, 'sim');
  }

  assert.deepEqual(written(harness), []);
  // Sem parcelar, o mesmo valor segue normalmente.
  assert.match(await harness.say(USERS.ana, 'dividir 0,05 no Nubank com Carlos'), /total R\$ 0,05/);
});
