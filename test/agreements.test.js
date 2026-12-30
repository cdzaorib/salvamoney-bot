'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { planOf } = require('../src/social/charge-plan');
const { PEOPLE, chargesWorld } = require('./helpers/charges-harness');

const DAY = 86400000;
const tagOf = (person) => PEOPLE[person].tag;
const chargesOf = (world, person, kind = 'Recebidas') => Object.values(world.value(person, `cobrancas${kind}`) || {});
const one = (world, person, id) => world.value(person, `cobrancasRecebidas/${id}`);
const activeExpenses = (world, person) => world.expenses(person).filter(({ cancelado }) => cancelado !== true);
const cents = (value) => Math.round(value * 100);
const totalOf = (items) => items.reduce((sum, { value }) => sum + cents(value), 0);

// O Carlos dividiu o jantar (Gabriel deve R$ 100) e o Gabriel dividiu o uber (Carlos deve R$ 40). Os dois aceitaram.
async function bothWays(options = {}) {
  const world = chargesWorld(options);

  await world.split('carlos', { description: 'Jantar', id: 'd1', parts: { gabriel: 100 }, total: 200 });
  await world.split('gabriel', { description: 'Uber', id: 'd2', parts: { carlos: 40 }, total: 80 });
  await world.charges.accept(world.me('gabriel'), world.requestId('d1', 'gabriel'));
  await world.charges.accept(world.me('carlos'), world.requestId('d2', 'carlos'));
  world.takeMessages();

  return world;
}

// ─── COMPENSAR ────────────────────────────────────────────
test('compensar: a proposta mostra a conta para a outra pessoa e não muda nada antes do sim', async () => {
  const world = await bothWays();
  const before = JSON.stringify([chargesOf(world, 'carlos'), chargesOf(world, 'gabriel')]);
  const result = await world.settlements.propose(world.me('carlos'), tagOf('gabriel'));

  assert.deepEqual([result.code, result.offsetCents, result.restCents, result.restDebtor], ['proposed', 4000, 6000, tagOf('gabriel')]);
  assert.equal(JSON.stringify([chargesOf(world, 'carlos'), chargesOf(world, 'gabriel')]), before);

  const [notice] = world.takeMessages();

  assert.equal(notice.to, 'gabriel');
  assert.match(notice.text, /\*Carlos\* quer simplificar as contas de vocês\.\n\nHoje você deve R\$ 100,00 e tem R\$ 40,00 a receber\.\nJuntando tudo, sobra um pagamento só: você paga \*R\$ 60,00\* para Carlos\.[^]*Você concorda\?/);
  // Propor de novo não manda outro aviso.
  assert.equal((await world.settlements.propose(world.me('carlos'), tagOf('gabriel'))).code, 'already_sent');
  assert.equal((await world.settlements.propose(world.me('gabriel'), tagOf('carlos'))).code, 'answer_theirs');
  assert.deepEqual(world.takeMessages(), []);
});

test('compensar: com o sim dos dois, a conta menor fecha, a maior diminui, e nada se perde do histórico', async () => {
  const world = await bothWays();
  const { id } = await world.settlements.propose(world.me('carlos'), tagOf('gabriel'));

  // Quem propôs não responde por si mesmo.
  assert.equal((await world.settlements.accept(world.me('carlos'), id)).code, 'not_found');
  world.takeMessages();
  assert.equal((await world.settlements.accept(world.me('gabriel'), id)).code, 'settled');

  const [dinner, ride] = [one(world, 'gabriel', `d1_${tagOf('gabriel')}_1`), one(world, 'carlos', `d2_${tagOf('carlos')}_1`)];

  assert.deepEqual([dinner.estado, dinner.valorCobrado, dinner.valorPago], ['pagamento_parcial', 100, 40]);
  assert.deepEqual([ride.estado, ride.valorCobrado, ride.valorPago], ['paga', 40, 40]);
  assert.deepEqual([dinner, ride].map((charge) => Object.values(charge.historico).map(({ tipo }) => tipo)), [['criada', 'aceita', 'compensada'], ['criada', 'aceita', 'compensada']]);
  assert.equal(Object.values(dinner.pagamentos)[0].acertoId, id);
  world.assertSameOnBothSides('carlos', ['gabriel']);
  world.assertSameOnBothSides('gabriel', ['carlos']);
  assert.deepEqual(world.takeMessages().map(({ text, to }) => [to, text]), [
    ['carlos', '✅ *Gabriel* concordou, e as contas de vocês foram simplificadas: R$ 40,00 se compensaram.\nAgora Gabriel te deve R$ 60,00.'],
  ]);

  // Cada um continua com o gasto que é seu: 100 + 40 do Carlos, 40 + 100 do Gabriel. Nenhuma receita aparece.
  assert.deepEqual(['carlos', 'gabriel'].map((person) => totalOf(activeExpenses(world, person))), [14000, 14000]);
  assert.deepEqual(['carlos', 'gabriel'].map((person) => world.value(person, 'receitas') ?? null), [null, null]);

  // Responder de novo não compensa duas vezes.
  assert.equal((await world.settlements.accept(world.me('gabriel'), id)).code, 'accepted_before');
  assert.equal(one(world, 'gabriel', `d1_${tagOf('gabriel')}_1`).valorPago, 40);
});

test('compensar: valores iguais deixam os dois quites', async () => {
  const world = chargesWorld();

  await world.split('carlos', { description: 'Almoço', id: 'd1', parts: { gabriel: 50 }, total: 100 });
  await world.split('gabriel', { description: 'Cinema', id: 'd2', parts: { carlos: 50 }, total: 100 });
  await world.charges.accept(world.me('gabriel'), world.requestId('d1', 'gabriel'));
  await world.charges.accept(world.me('carlos'), world.requestId('d2', 'carlos'));

  const { id, restDebtor } = await world.settlements.propose(world.me('gabriel'), tagOf('carlos'));

  assert.equal(restDebtor, null);
  world.takeMessages();
  await world.settlements.accept(world.me('carlos'), id);
  assert.deepEqual([...chargesOf(world, 'carlos'), ...chargesOf(world, 'gabriel')].map(({ estado }) => estado), ['paga', 'paga']);
  assert.match(world.takeMessages()[0].text, /Vocês estão quites\.$/);
});

test('compensar: o que ninguém aceitou, o que está na fatura aberta e o pagamento informado ficam de fora', async () => {
  const card = { apelido: 'Nubank', diaFechamento: 3, diaVencimento: 10, id: 'c1' };
  const world = chargesWorld({ cards: { c1: card } });

  await world.split('carlos', { description: 'Jantar', id: 'd1', parts: { gabriel: 100 }, total: 200 });
  await world.split('gabriel', { description: 'Uber', id: 'd2', parts: { carlos: 40 }, total: 80 });
  await world.charges.accept(world.me('gabriel'), world.requestId('d1', 'gabriel'));

  // O Carlos ainda não respondeu ao uber.
  assert.equal((await world.settlements.propose(world.me('carlos'), tagOf('gabriel'))).code, 'one_way');

  // Uma compra no cartão, aceita, com a fatura ainda aberta.
  await world.split('gabriel', { cardId: 'c1', description: 'Mercado', id: 'd3', parts: { carlos: 70 }, total: 140 });
  await world.charges.accept(world.me('carlos'), world.requestId('d3', 'carlos'));
  assert.equal((await world.settlements.preview(world.me('carlos'), tagOf('gabriel'))).code, 'one_way');

  await world.charges.accept(world.me('carlos'), world.requestId('d2', 'carlos'));
  assert.equal((await world.settlements.preview(world.me('carlos'), tagOf('gabriel'))).offsetCents, 4000);
  await world.charges.reportPayment(world.me('carlos'), world.requestId('d2', 'carlos'));
  assert.equal((await world.settlements.preview(world.me('carlos'), tagOf('gabriel'))).code, 'one_way');
});

test('compensar: uma conta que mudou desde a proposta anula a proposta, sem mexer em nada', async () => {
  const world = await bothWays();
  const { id } = await world.settlements.propose(world.me('carlos'), tagOf('gabriel'));

  await world.charges.confirmPayment(world.me('carlos'), world.requestId('d1', 'gabriel'), { cents: 1000 });

  const before = JSON.stringify([chargesOf(world, 'carlos'), chargesOf(world, 'gabriel')]);

  assert.equal((await world.settlements.accept(world.me('gabriel'), id)).code, 'changed');
  assert.equal(JSON.stringify([chargesOf(world, 'carlos'), chargesOf(world, 'gabriel')]), before);
  assert.equal((await world.settlements.accept(world.me('gabriel'), id)).code, 'expired');

  // Com os valores de agora, dá para propor de novo.
  assert.equal((await world.settlements.propose(world.me('carlos'), tagOf('gabriel'))).restCents, 5000);
});

test('compensar: recusar deixa tudo como estava, e quem propôs fica sabendo', async () => {
  const world = await bothWays();
  const { id } = await world.settlements.propose(world.me('carlos'), tagOf('gabriel'));

  world.takeMessages();
  assert.equal((await world.settlements.decline(world.me('gabriel'), id)).code, 'declined');
  assert.match(world.takeMessages()[0].text, /^\*Gabriel\* preferiu não simplificar as contas agora\./);
  assert.equal(one(world, 'gabriel', `d1_${tagOf('gabriel')}_1`).valorPago, 0);
  assert.equal((await world.settlements.accept(world.me('gabriel'), id)).code, 'expired');
});

test('compensar: duas respostas ao mesmo tempo compensam uma vez só, e o servidor pode reiniciar no meio', async () => {
  const world = await bothWays({ optimistic: true });
  const { id } = await world.settlements.propose(world.me('carlos'), tagOf('gabriel'));

  world.restart();

  const codes = (await Promise.all([world.settlements.accept(world.me('gabriel'), id), world.settlements.accept(world.me('gabriel'), id)])).map(({ code }) => code);

  assert.deepEqual(codes.sort(), ['accepted_before', 'settled']);
  assert.equal(one(world, 'gabriel', `d1_${tagOf('gabriel')}_1`).valorPago, 40);
  assert.equal(Object.keys(one(world, 'gabriel', `d1_${tagOf('gabriel')}_1`).pagamentos).length, 1);
});

test('compensar: quem foi bloqueado não consegue propor, e a dívida continua lá', async () => {
  const strangers = [];
  const world = await bothWays({ strangers });

  // O bloqueio veio depois das contas.
  strangers.push([tagOf('carlos'), tagOf('gabriel')]);
  assert.equal((await world.settlements.propose(world.me('carlos'), tagOf('gabriel'))).code, 'not_allowed');
  assert.deepEqual(world.takeMessages(), []);
  assert.equal(one(world, 'gabriel', `d1_${tagOf('gabriel')}_1`).valorCobrado, 100);
});

// ─── PARCELAR UMA DÍVIDA ──────────────────────────────────
async function dinnerOwed(value = 100) {
  const world = chargesWorld();

  await world.split('carlos', { description: 'Jantar', id: 'd1', parts: { gabriel: value }, total: value * 2 });
  await world.charges.accept(world.me('gabriel'), world.requestId('d1', 'gabriel'));
  world.takeMessages();

  return { id: world.requestId('d1', 'gabriel'), read: () => one(world, 'gabriel', `d1_${tagOf('gabriel')}_1`), world };
}

test('parcelar: quem deve propõe, quem recebe concorda, e o total não muda nem um centavo', async () => {
  const { id, read, world } = await dinnerOwed();
  const proposed = await world.plans.propose(world.me('gabriel'), id, { count: 3, first: '2027-01-10' });

  assert.deepEqual(proposed.parcels, [{ cents: 3334, date: '2027-01-10' }, { cents: 3333, date: '2027-02-10' }, { cents: 3333, date: '2027-03-10' }]);

  const [notice] = world.takeMessages();

  assert.equal(notice.to, 'carlos');
  assert.match(notice.text, /\*Gabriel\* quer acertar \*Jantar\* em 3 vezes:\n• 10\/01\/2027: R\$ 33,34\n[^]*O total continua R\$ 100,00\. Você concorda\?/);
  assert.equal(read().plano ?? null, null, 'antes do sim nada muda');
  // Quem propôs não concorda por si mesmo.
  assert.equal((await world.plans.answer(world.me('gabriel'), id, true)).code, 'own_proposal');
  assert.equal((await world.plans.answer(world.me('carlos'), id, true)).code, 'agreed');
  assert.deepEqual([read().vencimento, read().valorCobrado, planOf(read()).number, planOf(read()).count], ['2027-01-10', 100, 1, 3]);
  assert.match(world.takeMessages()[0].text, /^✅ \*Carlos\* concordou: \*Jantar\* fica em 3 vezes\./);
  world.assertSameOnBothSides('carlos', ['gabriel']);
});

test('parcelar: "já paguei" vale a parcela da vez, e a próxima passa a ser a que vence', async () => {
  const { id, read, world } = await dinnerOwed();

  await world.plans.propose(world.me('carlos'), id, { count: 3, first: '2027-01-10' });
  assert.match(world.takeMessages()[0].text, /\*Carlos\* propôs que você acerte \*Jantar\* em 3 vezes:/);
  await world.plans.answer(world.me('gabriel'), id, true);

  for (const [amount, due, number] of [[3334, '2027-02-10', 2], [3333, '2027-03-10', 3]]) {
    assert.equal((await world.charges.reportPayment(world.me('gabriel'), id)).amountCents, amount);
    await world.charges.confirmPayment(world.me('carlos'), id);
    assert.deepEqual([read().vencimento, planOf(read()).number], [due, number]);
  }

  assert.equal((await world.charges.reportPayment(world.me('gabriel'), id)).amountCents, 3333);
  await world.charges.confirmPayment(world.me('carlos'), id);
  assert.deepEqual([read().estado, read().valorPago], ['paga', 100]);
  assert.equal(totalOf(activeExpenses(world, 'gabriel')), 10000);
  world.assertSameOnBothSides('carlos', ['gabriel']);
});

test('parcelar: pagar mais do que a parcela adianta as próximas, e o valor corrigido se reparte entre as que faltam', async () => {
  const { id, read, world } = await dinnerOwed(90);

  await world.plans.propose(world.me('gabriel'), id, { count: 3, first: '2027-01-10' });
  await world.plans.answer(world.me('carlos'), id, true);
  await world.charges.confirmPayment(world.me('carlos'), id, { cents: 4500 });
  assert.deepEqual([planOf(read()).number, planOf(read()).current.leftCents, read().vencimento], [2, 1500, '2027-02-10']);

  // O valor baixou para R$ 75: faltam 30, repartidos na proporção do que faltava em cada parcela (15 e 30).
  await world.charges.propose(world.me('carlos'), id, { cents: 7500 });
  assert.deepEqual(planOf(read()).rows.map(({ date, leftCents }) => [date, leftCents]), [['2027-02-10', 1000], ['2027-03-10', 2000]]);
});

test('parcelar: só uma dívida já aceita, fechada e sem outra conversa em aberto pode ser parcelada', async () => {
  const card = { apelido: 'Nubank', diaFechamento: 3, diaVencimento: 10, id: 'c1' };
  const world = chargesWorld({ cards: { c1: card } });
  const propose = (splitId, person = 'gabriel', options = { count: 2 }) => world.plans.propose(world.me(person), world.requestId(splitId, 'gabriel'), options);

  await world.split('carlos', { description: 'Jantar', id: 'd1', parts: { gabriel: 100 }, total: 200 });
  assert.equal((await propose('d1')).code, 'awaiting_answer');
  await world.charges.accept(world.me('gabriel'), world.requestId('d1', 'gabriel'));
  assert.equal((await propose('d1', 'gabriel', { count: 1 })).code, 'invalid_count');
  assert.equal((await propose('d1', 'gabriel', { count: 2.5 })).code, 'invalid_count');
  assert.equal((await propose('d1', 'gabriel', { count: 2, first: '2026-12-01' })).code, 'invalid_date');
  assert.equal((await propose('d1', 'bia')).code, 'not_found', 'a dívida dos outros não existe para a Bia');

  await world.split('carlos', { cardId: 'c1', description: 'Mercado', id: 'd2', parts: { gabriel: 50 }, total: 100 });
  await world.charges.accept(world.me('gabriel'), world.requestId('d2', 'gabriel'));
  assert.equal((await propose('d2')).code, 'invoice_open');

  await world.split('carlos', { cardId: 'c1', description: 'TV', id: 'd3', installments: 10, parts: { gabriel: 500 }, total: 1000 });
  await world.charges.accept(world.me('gabriel'), world.requestId('d3', 'gabriel'));
  assert.equal((await propose('d3')).code, 'in_installments');
});

test('parcelar: um pagamento no meio da conversa anula a proposta antiga', async () => {
  const { id, read, world } = await dinnerOwed();

  await world.plans.propose(world.me('gabriel'), id, { count: 2 });
  await world.charges.confirmPayment(world.me('carlos'), id, { cents: 5000 });
  assert.equal(read().planoProposto ?? null, null);
  assert.equal((await world.plans.answer(world.me('carlos'), id, true)).code, 'no_proposal');
});

// ─── LEMBRETES ────────────────────────────────────────────
test('lembretes: dias antes, no dia e de novo depois do atraso, do jeito que a pessoa escolheu', async () => {
  const { id, world } = await dinnerOwed();
  const walk = async (days) => {
    const texts = [];

    for (let day = 0; day < days; day += 1) {
      world.clock.now = new Date(world.clock.now.getTime() + DAY);
      await world.charges.dueReminders(tagOf('carlos'));
      texts.push(...world.takeMessages().map(({ text, to }) => [world.clock.now.toISOString().slice(0, 10), to, text.split('\n')[0]]));
    }

    return texts;
  };

  await world.plans.propose(world.me('gabriel'), id, { count: 2, first: '2027-01-10' });
  await world.plans.answer(world.me('carlos'), id, true);
  assert.equal((await world.charges.setReminders(world.me('gabriel'), { before: 2, repeat: 3 })).code, 'saved');
  assert.equal((await world.charges.setReminders(world.me('gabriel'), { before: 99 })).code, 'invalid');
  world.takeMessages();

  assert.deepEqual(await walk(17), [
    ['2027-01-08', 'gabriel', '📅 O acerto com *Carlos* vence em 10/01:'],
    ['2027-01-10', 'gabriel', '📅 Hoje vence o acerto com *Carlos*:'],
    ['2027-01-13', 'gabriel', '📅 O acerto com *Carlos* venceu em 10/01 e continua em aberto:'],
    ['2027-01-16', 'gabriel', '📅 O acerto com *Carlos* venceu em 10/01 e continua em aberto:'],
  ]);

  // Pagou a primeira: a segunda tem os seus próprios lembretes.
  await world.charges.confirmPayment(world.me('carlos'), id);
  world.takeMessages();
  assert.deepEqual((await walk(26)).map(([date, , text]) => [date, text]), [
    ['2027-02-08', '📅 O acerto com *Carlos* vence em 10/02:'],
    ['2027-02-10', '📅 Hoje vence o acerto com *Carlos*:'],
  ]);
});

test('lembretes: sem escolher nada, só o do dia; e quem pediu silêncio não recebe nenhum', async () => {
  for (const [muted, expected] of [[false, 1], [true, 0]]) {
    const { id, world } = await dinnerOwed();

    await world.plans.propose(world.me('gabriel'), id, { count: 2, first: '2027-01-02' });
    await world.plans.answer(world.me('carlos'), id, true);

    if (muted) {
      await world.charges.setReminders(world.me('gabriel'), { muted: true });
    }

    world.takeMessages();

    for (let day = 0; day < 10; day += 1) {
      world.clock.now = new Date(world.clock.now.getTime() + DAY);
      await world.charges.dueReminders(tagOf('carlos'));
    }

    assert.equal(world.takeMessages().length, expected);
  }
});

// ─── TODO MÊS ─────────────────────────────────────────────
const rent = (extra = {}) => ({
  date: '2026-12-10', description: 'Aluguel', id: 'aluguel1', includePayer: true, kind: 'split', participants: [{ apelido: 'Gabriel', cents: 50000, tag: tagOf('gabriel') }, { apelido: 'Bia', cents: 50000, tag: tagOf('bia') }],
  payerCents: 50000, payment: { tipo: 'pix' }, totalCents: 150000, ...extra,
});

test('todo mês: no dia combinado a divisão espera o sim de quem paga, e nada é enviado sozinho', async () => {
  const world = chargesWorld({ startsAt: '2026-12-10T15:00:00.000Z' });
  const { rule } = await world.recurring.create(world.me('carlos'), { day: 10, draft: rent() });

  assert.deepEqual([rule.next, rule.isDue], ['2027-01-10', false]);
  assert.deepEqual(await world.recurring.waitingOn(tagOf('carlos')), []);
  assert.equal((await world.recurring.send(world.me('carlos'), rule.id)).code, 'not_due');

  world.clock.now = new Date('2027-01-10T15:00:00.000Z');
  assert.deepEqual((await world.recurring.waitingOn(tagOf('carlos'))).map(({ id }) => id), [rule.id]);
  assert.deepEqual(world.takeMessages(), []);
  assert.deepEqual(chargesOf(world, 'gabriel'), []);

  assert.equal((await world.recurring.send(world.me('carlos'), rule.id)).code, 'created');
  assert.deepEqual(world.takeMessages().map(({ to }) => to).sort(), ['bia', 'gabriel']);
  assert.deepEqual(chargesOf(world, 'gabriel').map(({ data, descricao, valorCobrado }) => [data, descricao, valorCobrado]), [['2027-01-10', 'Aluguel', 500]]);
  // O mesmo mês não sai duas vezes, nem com o servidor reiniciado.
  world.restart();
  assert.equal((await world.recurring.send(world.me('carlos'), rule.id)).code, 'not_due');
  assert.equal(chargesOf(world, 'gabriel').length, 1);
  assert.equal((await world.recurring.get(tagOf('carlos'), rule.id)).next, '2027-02-10');
});

test('todo mês: o valor pode mudar, e as partes continuam somando exatamente o total', async () => {
  const world = chargesWorld({ startsAt: '2026-12-10T15:00:00.000Z' });
  const { rule } = await world.recurring.create(world.me('carlos'), { day: 10, draft: rent() });

  world.clock.now = new Date('2027-01-11T15:00:00.000Z');
  assert.equal((await world.recurring.send(world.me('carlos'), rule.id, { totalCents: 10000 })).code, 'created');

  const parts = [...chargesOf(world, 'gabriel'), ...chargesOf(world, 'bia')].map(({ valorCobrado }) => cents(valorCobrado));

  assert.equal(parts.reduce((sum, part) => sum + part, 0) + totalOf(activeExpenses(world, 'carlos')), 10000);
  assert.equal((await world.recurring.get(tagOf('carlos'), rule.id)).modelo.totalCents, 10000, 'o novo valor vale para os próximos meses');
  assert.equal((await world.recurring.change(world.me('carlos'), rule.id, { totalCents: 1 })).code, 'invalid_value');
});

test('todo mês: pular passa para o mês seguinte, parar encerra, e o dia 31 cai no último dia do mês', async () => {
  const world = chargesWorld({ startsAt: '2027-01-31T15:00:00.000Z' });
  const { rule } = await world.recurring.create(world.me('carlos'), { day: 31, draft: rent({ date: '2027-01-31' }) });

  assert.equal(rule.next, '2027-02-28');
  world.clock.now = new Date('2027-02-28T15:00:00.000Z');
  assert.equal((await world.recurring.skip(world.me('carlos'), rule.id)).rule.next, '2027-03-31');
  assert.deepEqual(chargesOf(world, 'gabriel'), []);
  assert.equal((await world.recurring.stop(world.me('carlos'), rule.id)).code, 'stopped');
  assert.deepEqual(await world.recurring.list(tagOf('carlos')), []);
  assert.equal((await world.recurring.send(world.me('carlos'), rule.id)).code, 'not_found');
  // A regra de uma pessoa não existe para outra.
  assert.equal((await world.recurring.stop(world.me('gabriel'), rule.id)).code, 'not_found');
});

test('todo mês: dois toques em "enviar" ao mesmo tempo abrem uma divisão só', async () => {
  const world = chargesWorld({ startsAt: '2026-12-10T15:00:00.000Z' });
  const { rule } = await world.recurring.create(world.me('carlos'), { day: 10, draft: rent() });

  world.clock.now = new Date('2027-01-10T15:00:00.000Z');
  await Promise.all([world.recurring.send(world.me('carlos'), rule.id), world.recurring.send(world.me('carlos'), rule.id)]);
  assert.equal(chargesOf(world, 'gabriel').length, 1);
  assert.equal(chargesOf(world, 'carlos', 'Enviadas').length, 2);
  assert.equal(world.takeMessages().length, 2);
});

test('todo mês: a conta que quem paga já tinha anotado passa a mostrar só a parte dele, sem entrar duas vezes', async () => {
  const world = chargesWorld({ startsAt: '2026-12-10T15:00:00.000Z' });
  const { rule } = await world.recurring.create(world.me('carlos'), { day: 10, draft: rent() });

  world.clock.now = new Date('2027-01-10T15:00:00.000Z');
  await world.firebase.ops.set(`grupos/SALVAMONEY/usuarios/${tagOf('carlos')}/gastos/2027_0/g1`, { cat: 'Moradia', date: '2027-01-08', desc: 'aluguel', user: tagOf('carlos'), value: 1500 });

  const result = await world.recurring.send(world.me('carlos'), rule.id);

  assert.deepEqual([result.code, result.reused], ['created', true]);
  assert.deepEqual(activeExpenses(world, 'carlos').map(({ desc, value, valorBruto }) => [desc, value, valorBruto]), [['aluguel', 500, 1500]]);
});

test('todo mês: guardar a mesma repetição de novo não cria outra', async () => {
  const world = chargesWorld({ startsAt: '2026-12-10T15:00:00.000Z' });

  assert.equal((await world.recurring.create(world.me('carlos'), { day: 10, draft: rent() })).code, 'created');
  assert.equal((await world.recurring.create(world.me('carlos'), { day: 10, draft: rent() })).code, 'created_before');
  assert.equal((await world.recurring.list(tagOf('carlos'))).length, 1);
});
