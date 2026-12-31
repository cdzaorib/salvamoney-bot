'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAgreementCommand, readPlan, readPlanAnswer, readRecurring } = require('../src/bot/agreement-commands');
const { asksAboutBills } = require('../src/bot/charge-commands');
const { saldoCents, valorCobradoCents } = require('../src/bot/charge-state');
const { normalizedCommand } = require('../src/bot/finance-utils');
const { createProactiveScheduler } = require('../src/bot/proactive-scheduler');
const { ALL_FEATURES, USERS, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;
const TODAY = '2026-09-25';
const DAY_MS = 24 * 60 * 60 * 1000;

const later = (harness, days) => {
  harness.clock.now = new Date(harness.clock.now.getTime() + days * DAY_MS);
};
const at = (harness, iso) => {
  harness.clock.now = new Date(iso);
};
const charges = (harness, user, side = 'cobrancasEnviadas') => Object.values(harness.userValue(user, side) || {}).filter(Boolean);
const expenses = (harness, user) => Object.values(harness.userValue(user, 'gastos') || {}).flatMap((month) => Object.values(month || {})).filter(Boolean);
// O que conta como gasto de cada um: a própria parte, em centavos.
const spent = (harness, user, date) => expenses(harness, user).filter((expense) => !expense.cancelado && (!date || expense.date === date))
  .reduce((total, { value }) => total + Math.round(value * 100), 0);

function scheduler(harness) {
  return createProactiveScheduler({
    db: {},
    enabled: true,
    firebaseOps: harness.firebase.ops,
    now: () => harness.clock.now,
    obligationService: harness.service.obligationService,
    repeatService: harness.service.repeatService,
  });
}

async function say(harness, user, ...texts) {
  let reply;

  for (const text of texts) {
    reply = await harness.say(user, text);
    harness.clock.now = new Date(harness.clock.now.getTime() + 1000);
  }

  return reply;
}

// Ana tem R$ 100 a receber do Carlos, e o Carlos tem R$ 40 a receber da Ana.
async function bothWays(options) {
  const harness = createHarness(options);

  await say(harness, ana, 'dividir 200 de mercado com carlos', 'sim');
  await say(harness, carlos, '1');
  await say(harness, carlos, 'dividir 80 de pizza com ana', 'sim');
  await say(harness, ana, '1');
  harness.takeSent();

  return harness;
}

// ─── COMO AS FRASES SÃO LIDAS ─────────────────────────────
test('acordos: as frases são lidas do jeito que cada pessoa fala', () => {
  const read = (text) => {
    const command = normalizedCommand(text);

    return parseAgreementCommand(command) || readRecurring(command) || readPlan(command, TODAY);
  };

  for (const text of ['simplificar com o Carlos', 'juntar as contas com o carlos', 'compensar as dívidas com Carlos', 'ficar quite com carlos', 'quitar tudo com o Carlos', 'fazer um acerto de contas com carlos']) {
    assert.deepEqual([read(text)?.action, read(text)?.name], ['netting', 'carlos'], text);
  }

  for (const [text, about] of [['parar de repetir o aluguel', 'aluguel'], ['quero encerrar a divisão mensal da internet', 'internet'], ['parar a divisão da internet', 'internet'], ['não quero mais dividir a netflix', 'netflix'], ['cancelar divisão mensal', '']]) {
    assert.deepEqual(read(text), { about, action: 'recurring_stop' }, text);
  }

  assert.deepEqual(read('mudar o valor da divisão do aluguel para 1.600,50'), { about: 'aluguel', action: 'recurring_change', amount: 1600.5, day: null });
  assert.deepEqual(read('mudar o dia da divisão do aluguel para 5'), { about: 'aluguel', action: 'recurring_change', amount: null, day: 5 });
  assert.deepEqual(read('me lembra 2 dias antes'), { action: 'reminders', before: 2 });
  assert.deepEqual(read('repetir lembretes a cada três dias'), { action: 'reminders', repeat: 3 });
  assert.deepEqual(read('cancelar a proposta para o Carlos'), { action: 'withdraw', name: 'carlos' });
  assert.equal(read('parcelar a dívida com o Carlos em 3 vezes').count, 3);
  assert.equal(readPlanAnswer(normalizedCommand('aceito, mas em 3 vezes'), TODAY).count, 3);

  // Estas são de outros assuntos.
  for (const text of ['dividir 1200 em 3 vezes com o Carlos', 'cancelar a divisão da internet', 'juntar dinheiro', 'não dividir com a bia', 'gastei 50 no mercado', 'parar', 'me lembra de pagar a luz dia 10']) {
    assert.equal(read(text), null, text);
  }
});

test('acordos: perguntar por uma pessoa mostra só o lado que foi perguntado, e o outro em uma linha', async () => {
  const harness = await bothWays();

  for (const text of ['quanto eu devo pro Carlos?', 'eu devo algo pro carlos?', 'tô devendo pro carlos?', 'devo quanto pro Carlos']) {
    const reply = await harness.say(ana, text);

    assert.match(reply, /^💳 \*O que você deve para Carlos\*\nDo outro lado, Carlos te deve R\$ 100,00\. No fim das contas, você recebe R\$ 60,00\./, text);
    assert.match(reply, /1\. Carlos: Pizza, R\$ 40,00/, text);
    assert.doesNotMatch(reply, /Mercado/, text);
  }

  for (const text of ['quanto o Carlos me deve?', 'o carlos me deve quanto', 'o Carlos tá me devendo?', 'o que o carlos me deve']) {
    assert.match(await harness.say(ana, text), /^💸 \*O que Carlos te deve\*[^]*1\. Carlos: Mercado, R\$ 100,00/, text);
  }

  assert.match(await harness.say(ana, 'quem me deve?'), /^💸 \*O que você tem a receber\*/);
  assert.doesNotMatch(await harness.say(ana, 'quem me deve?'), /Pizza/);
  assert.match(await harness.say(ana, 'eu devo algo pra Bia?'), /^Você não deve nada para Bia por aqui ✅$/);
  // Sem um amigo com esse nome, a pergunta é sobre as dívidas em geral.
  assert.match(await harness.say(ana, 'quanto eu devo pro banco?'), /O que você ainda deve/);
  assert.equal(asksAboutBills('tô devendo pro Carlos'), false, 'sem a interrogação, é o começo de uma conta');
});

// ─── JUNTAR AS CONTAS ─────────────────────────────────────
test('juntar as contas: mostra como fica, pergunta aos dois e só então compensa, sem apagar o histórico', async () => {
  const harness = await bothWays();
  const preview = await harness.say(ana, 'juntar as contas com o Carlos');

  assert.match(preview, /Hoje você deve R\$ 40,00 para Carlos \(Pizza\) e tem R\$ 100,00 a receber \(Mercado\)\./);
  assert.match(preview, /Juntando tudo, Carlos te paga \*R\$ 60,00\*/);
  assert.equal(harness.takeSent().length, 0, 'nada sai antes do sim de quem propõe');

  assert.match(await harness.say(ana, 'sim'), /^Proposta enviada para Carlos ✅/);

  const [notice, ...others] = harness.takeSent();

  assert.equal(others.length, 0);
  assert.equal(notice.phone, carlos.phone);
  assert.match(notice.message, /você paga \*R\$ 60,00\* para Ana[^]*1\. Concordar\n2\. Agora não/);
  assert.deepEqual([charges(harness, ana)[0].valorPago || 0, charges(harness, carlos)[0].valorPago || 0], [0, 0], 'nada muda antes da resposta');

  // O servidor reinicia entre a proposta e a resposta.
  harness.restart();
  assert.match(await harness.say(carlos, 'concordo'), /Contas simplificadas ✅ R\$ 40,00 se compensaram\. Agora você deve R\$ 60,00 para Ana\. Avisei Ana\./);
  assert.match(harness.takeSent()[0].message, /Agora Carlos te deve R\$ 60,00/);

  const [market] = charges(harness, ana);
  const [pizza] = charges(harness, carlos);

  assert.equal(market.estado, 'pagamento_parcial');
  assert.equal(pizza.estado, 'paga');
  assert.deepEqual([market, pizza].map(valorCobradoCents), [10000, 4000], 'o valor de cada conta continua o mesmo');
  assert.match(await harness.say(ana, 'cobranças com carlos'), /faltam R\$ 60,00 de R\$ 100,00/);
  // Compensar não é ganhar nem gastar de novo: cada um continua com a própria parte das duas contas.
  assert.deepEqual([spent(harness, ana), spent(harness, carlos)], [14000, 14000]);
});

test('juntar as contas: a mesma mensagem duas vezes não compensa duas vezes', async () => {
  const harness = await bothWays();

  await say(harness, ana, 'juntar as contas com o Carlos', 'sim');
  await harness.say(carlos, 'concordo', { messageId: 'igual' });
  await harness.say(carlos, 'concordo', { messageId: 'igual' });
  await harness.say(carlos, 'concordo');

  assert.equal(saldoCents(charges(harness, ana)[0]), 6000);
  assert.equal(saldoCents(charges(harness, carlos)[0]), 0);
  assert.equal(harness.takeSent().filter(({ message }) => /simplificadas/.test(message)).length, 1);
});

test('juntar as contas: quem recebe pode dizer não, quem propôs pode desistir, e o que mudou no caminho invalida a proposta', async () => {
  const refused = await bothWays();

  await say(refused, ana, 'simplificar com carlos', 'sim');
  refused.takeSent();
  assert.match(await refused.say(carlos, 'agora não'), /cada conta continua como estava\. Avisei Ana/);
  assert.match(refused.takeSent()[0].message, /Carlos/);
  assert.match(await refused.say(carlos, 'pendências'), /tem 2 pendências/);

  const withdrawn = await bothWays();

  await say(withdrawn, ana, 'simplificar com carlos', 'sim');
  assert.match(await withdrawn.say(ana, 'pendências'), /Uma proposta sua espera resposta: Juntar as contas com Carlos/);
  assert.match(await withdrawn.say(carlos, 'pendências'), /🤝 \*Propostas para você responder\*\n1\. Ana quer juntar as contas/);
  assert.match(await withdrawn.say(ana, 'cancelar proposta'), /^Proposta cancelada: Juntar as contas com Carlos\./);
  assert.doesNotMatch(await withdrawn.say(carlos, 'pendências'), /Propostas/);

  const changed = await bothWays();

  await say(changed, ana, 'simplificar com carlos', 'sim');
  await say(changed, carlos, 'paguei 50 do mercado', 'sim');
  await say(changed, ana, 'recebi');
  assert.match(await changed.say(carlos, 'pendências'), /Ana quer juntar/);
  await changed.say(carlos, '1');
  assert.match(await changed.say(carlos, 'concordo'), /mudaram depois dessa proposta, então ela não vale mais, e nada foi alterado/);
});

test('juntar as contas: sem conta dos dois lados, explica e mostra o caminho; quem não é amigo não aparece', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 200 de mercado com carlos', 'sim');
  assert.match(await harness.say(ana, 'juntar as contas com carlos'), /não têm contas em aberto nos dois sentidos/);
  await say(harness, carlos, '1');
  assert.match(await harness.say(ana, 'juntar as contas com carlos'), /só há conta de um lado: Carlos te deve R\$ 100,00\. Para lembrar Carlos: \*cobrar Carlos\*/);
  assert.match(await harness.say(carlos, 'juntar as contas com ana'), /você deve R\$ 100,00 para Ana\. Quando pagar, é só me dizer: \*paguei Ana\*/);
  assert.match(await harness.say(ana, 'juntar as contas'), /precisa haver contas nos dois sentidos com a mesma pessoa/);
  assert.match(await harness.say(ana, 'simplificar com Pedro'), /Não encontrei o amigo "pedro"/);
});

// ─── ACERTAR EM PARCELAS ──────────────────────────────────
test('parcelas: quem deve propõe ao receber a conta, quem recebe concorda, e só a parcela do mês é cobrada', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 600 de hotel com carlos', 'sim');
  harness.takeSent();
  assert.match(await harness.say(carlos, 'posso parcelar?'), /^Em quantas vezes você quer acertar \*Hotel\*\? São R\$ 300,00/);

  const preview = await harness.say(carlos, 'em 3 vezes');

  assert.match(preview, /^Aceitar \*Hotel\*, de Ana, e propor o acerto em 3 vezes:\n• 25\/10\/2026: R\$ 100,00\n• 25\/11\/2026: R\$ 100,00\n• 25\/12\/2026: R\$ 100,00/);
  assert.match(preview, /Só vale quando Ana concordar/);
  assert.equal(charges(harness, ana)[0].estado, 'aguardando_aceite', 'a prévia não aceita nada');
  assert.match(await harness.say(carlos, 'sim'), /Cobrança aceita ✅[^]*Proposta enviada para Ana ✅/);
  assert.equal(harness.takeSent().length, 2);

  harness.restart();
  assert.match(await harness.say(ana, 'concordo'), /^Combinado ✅ \*Hotel\* fica em 3 vezes:/);

  const [charge] = charges(harness, ana);

  assert.equal(charge.vencimento, '2026-10-25');
  assert.deepEqual(Object.values(charge.plano.parcelas).map(({ valor }) => valor), [100, 100, 100]);
  assert.match(await harness.say(carlos, 'pendências'), /Hotel, parcela 1 de 3: R\$ 100,00 · vence em 25\/10 \(faltam R\$ 300,00 no total\)/);

  // Pagar a parcela do mês não encerra a conta, e a próxima passa a ser a que vence.
  await say(harness, carlos, 'paguei 100 do hotel', 'sim');
  await say(harness, ana, 'recebi');
  assert.match(await harness.say(carlos, 'pendências'), /parcela 2 de 3: R\$ 100,00 · vence em 25\/11 \(faltam R\$ 200,00 no total\)/);
});

test('parcelas: valor que não divide certo soma exatamente a dívida, e quem recebe pode não concordar', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 200 de show com carlos', 'sim');
  await say(harness, carlos, '1');
  harness.takeSent();
  assert.match(await harness.say(carlos, 'quero parcelar o show em 3x'), /R\$ 33,34[^]*R\$ 33,33[^]*R\$ 33,33/);
  await say(harness, carlos, 'sim');
  assert.match(await harness.say(ana, 'não concordo'), /a conta continua como estava/);
  assert.match(harness.takeSent().at(-1).message, /Ana/);
  assert.equal(charges(harness, ana)[0].plano, undefined);
  assert.match(await harness.say(carlos, 'parcelar a TV em 10x'), /^(?!.*proposta)/, 'uma compra parcelada é outro assunto');
});

// ─── TODO MÊS ─────────────────────────────────────────────
test('todo mês: a prévia diz o dia e a próxima, e só esta é enviada agora', async () => {
  const harness = createHarness();
  const preview = await harness.say(ana, 'dividir 1500 de aluguel com carlos e bia todo mês dia 10');

  assert.match(preview, /🔁 Todo mês, no dia 10\.\nEsta vai agora\. A próxima é em 10\/10, e eu pergunto antes de enviar\.\n\nPosso enviar as solicitações\?$/);
  assert.equal(harness.userValue(ana, 'divisoesRecorrentes'), undefined, 'nada é guardado antes do sim');
  assert.match(await harness.say(ana, 'sim'), /Divisão registrada ✅[^]*🔁 \*Aluguel\* se repete todo mês, no dia 10\. Em 10\/10 eu pergunto/);
  assert.equal(harness.takeSent().length, 2);
  assert.equal(charges(harness, ana).length, 2);
  assert.match(await harness.say(ana, 'divisões mensais'), /• Aluguel: R\$ 1\.500,00 com Carlos e Bia, todo dia 10\. Próxima em 10\/10/);
});

test('todo mês: dá para corrigir a repetição antes de enviar, começar depois ou desistir dela', async () => {
  const harness = createHarness();

  assert.match(await harness.say(ana, 'dividir 120 de internet com carlos todo mês'), /Todo mês, no dia 25/);
  assert.match(await harness.say(ana, 'todo dia 5'), /no dia 5\.\nEsta vai agora\. A próxima é em 05\/10/);
  assert.match(await harness.say(ana, 'só a partir de janeiro'), /Agora não envio nada\. A primeira é em 05\/01[^]*Posso deixar combinado\?$/);
  assert.match(await harness.say(ana, 'sim'), /^Combinado ✅ \*Internet\* todo mês, no dia 5\. Nada foi enviado agora\. Em 05\/01 eu pergunto se já posso enviar a primeira/);
  assert.equal(harness.takeSent().length, 0);
  assert.equal(charges(harness, ana).length, 0);
  assert.equal(expenses(harness, ana).length, 0, 'a conta de janeiro ainda não é gasto');

  assert.match(await harness.say(ana, 'dividir 60 da netflix com carlos todo dia 15'), /Todo mês, no dia 15/);
  assert.doesNotMatch(await harness.say(ana, 'só dessa vez'), /Todo mês/);
  await harness.say(ana, 'sim');
  assert.equal(Object.keys(harness.userValue(ana, 'divisoesRecorrentes')).length, 1, 'só a internet se repete');
  assert.match(await harness.say(ana, 'dividir 200 de feira com carlos toda semana'), /^Por enquanto só repito uma vez por mês, então esta vai uma vez só[^]*\*Feira\*/);
});

test('todo mês: no dia, o servidor pergunta uma vez, em horário de gente acordada, e o valor pode mudar', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 1500 de aluguel com carlos e bia todo mês dia 10', 'sim');
  await say(harness, carlos, 'aceito');
  harness.takeSent();

  at(harness, '2026-10-09T13:00:00.000Z');
  assert.equal((await scheduler(harness).runOnce()).asked, 0, 'na véspera, nada');
  at(harness, '2026-10-10T05:00:00.000Z');
  assert.equal((await scheduler(harness).runOnce()).reason, 'fora_do_horario');
  at(harness, '2026-10-10T13:00:00.000Z');
  assert.equal((await scheduler(harness).runOnce()).asked, 1);

  const [question, ...others] = harness.takeSent();

  assert.deepEqual([question.phone, others.length], [ana.phone, 0], 'só quem paga recebe a pergunta: ninguém é cobrado ainda');
  assert.match(question.message, /\*Aluguel\* de outubro: já posso dividir\?[^]*Total: R\$ 1\.500,00[^]*1\. Enviar\n2\. Pular este mês\n3\. Parar de repetir/);

  harness.restart();
  assert.equal((await scheduler(harness).runOnce()).asked, 0, 'a mesma pergunta não chega duas vezes');
  assert.match(await harness.say(ana, 'foi 1600'), /fica assim:[^]*Total: R\$ 1\.600,00[^]*Posso enviar\?/);
  assert.equal(harness.takeSent().length, 0, 'o valor novo é mostrado antes de sair');
  assert.match(await harness.say(ana, 'sim', { messageId: 'sim-1' }), /\*Aluguel\* de outubro enviado ✅ R\$ 1\.600,00 com Carlos e Bia/);
  await harness.say(ana, 'sim', { messageId: 'sim-1' });
  assert.equal(harness.takeSent().filter(({ message }) => /dividiu uma conta/.test(message)).length, 2);

  const october = charges(harness, ana).filter(({ data }) => data === '2026-10-10');

  assert.equal(october.length, 2);
  assert.equal(october.reduce((total, charge) => total + valorCobradoCents(charge), 0) + spent(harness, ana, '2026-10-10'), 160000, 'as partes somam a conta inteira');
  assert.match(await harness.say(ana, 'divisões mensais'), /Aluguel: R\$ 1\.600,00[^]*Próxima em 10\/11/);
});

test('todo mês: sem resposta, fica nas pendências; dá para pular o mês e encerrar', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 100 de internet com carlos todo mês dia 5', 'sim');
  at(harness, '2026-10-05T13:00:00.000Z');
  await scheduler(harness).runOnce();
  harness.takeSent();
  assert.match(await harness.say(ana, 'agora não'), /fica guardado em \*pendências\*/);
  later(harness, 3);
  assert.match(await harness.say(ana, 'pendências'), /🔁 \*Divisões do mês para você enviar\*\n1\. Internet de outubro: R\$ 100,00 com Carlos/);
  await harness.say(ana, '1');
  assert.match(await harness.say(ana, '2'), /\*Internet\* de outubro fica de fora\. A próxima é em 05\/11/);
  assert.equal(harness.takeSent().length, 0);
  assert.equal(charges(harness, ana).length, 1, 'só a primeira, de setembro');
  assert.match(await harness.say(ana, 'mudar o valor da divisão da internet para 130'), /passa a ser assim, a partir de 05\/11:[^]*Total: R\$ 130,00\nCom você: R\$ 65,00\nCarlos: R\$ 65,00/);
  assert.match(await harness.say(ana, 'parar de repetir a internet'), /não se repete mais\. O que já foi enviado continua valendo/);
  at(harness, '2026-11-05T13:00:00.000Z');
  assert.equal((await scheduler(harness).runOnce()).asked, 0);
});

test('todo mês: com as mensagens automáticas desligadas, o bot não promete perguntar', async () => {
  const harness = createHarness({ features: { ...ALL_FEATURES, proactive: false } });

  assert.match(await harness.say(ana, 'dividir 100 de internet com carlos todo mês dia 5'), /A próxima é em 05\/10, e ela aparece em \*pendências\* para você confirmar/);
  assert.match(await harness.say(ana, 'sim'), /vai aparecer em \*pendências\*/);
  at(harness, '2026-10-05T13:00:00.000Z');
  assert.match(await harness.say(ana, 'pendências'), /Internet de outubro/);
  assert.match(await harness.say(ana, 'me lembra 2 dias antes'), /os lembretes automáticos estão desligados por aqui\. A sua escolha fica guardada/);
});

test('todo mês: amizade desfeita não vira cobrança', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 100 de internet com carlos todo mês dia 5', 'sim');
  await say(harness, ana, 'remover amigo Carlos', 'sim');
  harness.takeSent();
  at(harness, '2026-10-05T13:00:00.000Z');
  await harness.say(ana, 'pendências');
  await harness.say(ana, '1');
  assert.match(await harness.say(ana, '1'), /não são mais amigos por aqui, então nada foi enviado\. Para encerrar: \*parar de repetir internet\*/);
  assert.equal(charges(harness, ana).length, 1, 'a conta de setembro continua');
  assert.equal(harness.takeSent().filter(({ phone }) => phone === carlos.phone).length, 0);
});

// ─── LEMBRETES ────────────────────────────────────────────
test('lembretes: cada pessoa escolhe quantos dias antes e de quanto em quanto tempo quer ser lembrada', async () => {
  const harness = createHarness();

  assert.match(await harness.say(carlos, 'me lembra 2 dias antes'), /Combinado 🔔[^]*Antes de vencer: 2 dias antes/);
  assert.match(await harness.say(carlos, 'repetir lembretes a cada 3 dias'), /Antes de vencer: 2 dias antes[^]*Se atrasar: a cada 3 dias/);
  assert.match(await harness.say(carlos, 'me lembra 90 dias antes'), /até 15 dias antes/);

  await say(harness, ana, 'dividir 150 no Nubank com Carlos', 'sim');
  await say(harness, carlos, 'aceito');
  harness.takeSent();
  at(harness, '2026-10-08T13:00:00.000Z');
  await scheduler(harness).runOnce();

  const early = harness.takeSent().filter(({ phone }) => phone === carlos.phone);

  assert.ok(early.some(({ message }) => /10\/10/.test(message)), 'dois dias antes do vencimento');
  await harness.say(carlos, 'cobranças');
  assert.match(await harness.say(carlos, 'parar de lembrar'), /Lembretes silenciados 🔕 para suas cobranças/);
  assert.match(await harness.say(carlos, 'lembretes das cobranças'), /estão desligados/);
  at(harness, '2026-10-10T13:00:00.000Z');
  await scheduler(harness).runOnce();
  assert.equal(harness.takeSent().filter(({ phone }) => phone === carlos.phone).length, 0);
});

// ─── CONTA APAGADA ────────────────────────────────────────
test('conta apagada: a proposta em aberto sai também da conta da outra pessoa', async () => {
  const harness = await bothWays();

  await say(harness, ana, 'simplificar com carlos', 'sim');
  assert.match(await harness.say(carlos, 'pendências'), /Ana quer juntar/);
  await say(harness, ana, 'apagar meus dados', 'APAGAR MEUS DADOS 111111');
  assert.equal(harness.userValue(ana), null);
  assert.doesNotMatch(await harness.say(carlos, 'pendências'), /quer juntar/);
});

test('com a divisão desligada, nenhuma dessas frases muda o que o bot já fazia', async () => {
  const harness = createHarness({ features: { ...ALL_FEATURES, friends: false, splits: false }, seed: friendsSeed() });

  assert.equal(harness.service.repeatService, null);

  for (const text of ['juntar as contas com carlos', 'divisões mensais', 'parcelar a dívida com o Carlos em 3 vezes', 'quanto eu devo pro Carlos?']) {
    assert.doesNotMatch(await harness.say(ana, text) || '', /proposta|Posso mandar|não se repete/, text);
  }

  assert.ok(bia.tag);
});
