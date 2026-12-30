'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { situationOf } = require('../src/bot/charge-state');
const { actionsFor, historyOf } = require('../src/social/charge-view');
const { PEOPLE, chargesWorld, seedOf } = require('./helpers/charges-harness');

const DAY = '2026-12-30';
const pendingOf = (world, person) => world.expenses(person).filter((item) => item.pendente && !item.cancelado);
const paidOf = (world, person) => world.expenses(person).filter((item) => !item.pendente && !item.cancelado);
const total = (items) => items.reduce((sum, { value }) => sum + Math.round(value * 100), 0);
const onlyCharge = (world, person) => Object.values(world.value(person, 'cobrancasRecebidas') || {})[0];

// ─── DIVIDIR ──────────────────────────────────────────────
test('uma conta dividida entre três soma exatamente o total, e ninguém deve nada antes de aceitar', async () => {
  const world = chargesWorld();
  const result = await world.split('carlos', { own: 33.34, parts: { gabriel: 33.33, pedro: 33.33 }, total: 100 });

  assert.equal(result.code, 'created');
  assert.equal(result.notified, true);
  world.assertSameOnBothSides('carlos', ['gabriel', 'pedro']);

  const [own] = world.expenses('carlos');

  assert.equal(own.value, 33.34);
  assert.equal(own.valorBruto, 100);
  assert.deepEqual(world.expenses('gabriel'), []);
  assert.deepEqual(world.expenses('pedro'), []);
  assert.deepEqual(world.ledger('carlos', 'd1'), { confirmedCents: 0, ownCents: 3334, pendingCents: 6666, receivedCents: 0, returnedCents: 0, totalCents: 10000 });
  assert.deepEqual(situationOf(onlyCharge(world, 'gabriel'), DAY), { aceite: 'aguardando', estado: 'aguardando_aceite', fatura: 'sem_fatura', pagamento: 'aberto', vencida: false });

  const messages = world.takeMessages();

  assert.deepEqual(messages.map(({ to }) => to), ['gabriel', 'pedro']);
  assert.equal(messages[0].text, [
    '🧾 *Carlos* dividiu uma conta com você!',
    '',
    '🍽️ Restaurante',
    '💰 Valor total: R$ 100,00',
    '👥 Participantes: 3',
    '💳 Sua parte: R$ 33,33',
    '📅 Data: 30/12/2026',
    '',
    'Você reconhece essa despesa?',
  ].join('\n'));
  assert.deepEqual(messages[0].buttons.map(({ title }) => title), ['Aceitar', 'Recusar', 'Contestar valor']);
});

test('a mesma confirmação duas vezes não cria outra divisão nem outro aviso', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 50 }, total: 100 });
  world.takeMessages();

  const again = await world.split('carlos', { parts: { gabriel: 50 }, total: 100 });

  assert.equal(again.code, 'created_before');
  assert.deepEqual(world.takeMessages(), []);
  assert.equal(world.expenses('carlos').length, 1);
  assert.equal(Object.keys(world.value('gabriel', 'cobrancasRecebidas')).length, 1);
});

test('a conta que não fecha, a pessoa repetida e quem não é amigo não gravam nada', async () => {
  const world = chargesWorld({ strangers: [['111111', '444444']] });
  const empty = () => [world.expenses('carlos').length, world.value('carlos', 'cobrancasEnviadas')];

  assert.equal((await world.split('carlos', { own: 30, parts: { gabriel: 50 }, total: 100 })).code, 'invalid_total');
  assert.equal((await world.split('carlos', { own: 50, parts: { carlos: 50 }, total: 100 })).code, 'invalid_people');
  assert.equal((await world.split('carlos', { parts: { gabriel: 0 }, total: 100 })).code, 'invalid_value');
  assert.equal((await world.split('carlos', { parts: { gabriel: 50, pedro: 25 }, total: 100 })).code, 'not_friends');
  assert.deepEqual(empty(), [0, undefined]);
  assert.deepEqual(world.takeMessages(), []);
});

// ─── ACEITAR, RECUSAR ─────────────────────────────────────
test('aceitar coloca a parte nos gastos de quem aceitou, uma vez só', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60, pedro: 60 }, total: 180 });
  world.takeMessages();

  const id = world.requestId('d1', 'gabriel');
  const result = await world.charges.accept(world.me('gabriel'), id);

  assert.equal(result.code, 'accepted');
  world.assertSameOnBothSides('carlos', ['gabriel', 'pedro']);

  const [expense] = world.expenses('gabriel');

  assert.equal(expense.value, 60);
  assert.equal(expense.pendente, true);
  assert.equal(expense.desc, 'Restaurante', 'o nome é o que a pessoa diz: a situação fica nos campos');
  assert.deepEqual(world.ledger('carlos', 'd1'), { confirmedCents: 6000, ownCents: 6000, pendingCents: 6000, receivedCents: 0, returnedCents: 0, totalCents: 18000 });
  assert.deepEqual(world.takeMessages().map(({ text, to }) => [to, text]), [['carlos', '✅ *Gabriel* aceitou *Restaurante*: R$ 60,00.']]);

  // De novo, inclusive depois de um reinício do servidor: nada muda e ninguém é avisado outra vez.
  world.restart();
  assert.equal((await world.charges.accept(world.me('gabriel'), id)).code, 'accepted_before');
  assert.equal(world.expenses('gabriel').length, 1);
  assert.deepEqual(world.takeMessages(), []);
});

test('recusar devolve a parte para quem pagou, e a pessoa escolhe o que fazer com ela', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60, pedro: 60 }, total: 180 });
  world.takeMessages();

  const result = await world.charges.refuse(world.me('pedro'), world.requestId('d1', 'pedro'), { reason: 'eu não fui nesse dia' });

  assert.equal(result.code, 'refused');
  assert.deepEqual(world.expenses('pedro'), []);
  assert.equal(world.expenses('carlos')[0].value, 120);
  assert.deepEqual(world.ledger('carlos', 'd1'), { confirmedCents: 0, ownCents: 12000, pendingCents: 6000, receivedCents: 0, returnedCents: 6000, totalCents: 18000 });

  const [notice] = world.takeMessages();

  assert.equal(notice.to, 'carlos');
  assert.match(notice.text, /^\*Pedro\* não reconheceu \*Restaurante\* \(R\$ 60,00\)\.\nMotivo: eu não fui nesse dia\nPor enquanto, esse valor voltou para a sua parte da conta\./);
  assert.deepEqual(notice.buttons.map(({ title }) => title), ['Deixar comigo', 'Dividir entre todos', 'Cobrar outro valor']);
  assert.equal((await world.charges.refuse(world.me('pedro'), world.requestId('d1', 'pedro'))).code, 'refused_before');
  assert.equal((await world.charges.accept(world.me('pedro'), world.requestId('d1', 'pedro'))).code, 'refused_before');
  assert.equal(world.expenses('carlos')[0].value, 120);
});

test('a cobrança de outra pessoa não existe para quem pergunta, e quem deve não age como quem cobra', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });

  const id = world.requestId('d1', 'gabriel');
  const actions = ['accept', 'refuse', 'reportPayment', 'confirmPayment', 'cancel', 'approve', 'keep', 'denyPayment', 'remind', 'absorb'];

  for (const action of actions) {
    assert.equal((await world.charges[action](world.me('bia'), id)).code, 'not_found', action);
  }

  for (const action of ['confirmPayment', 'cancel', 'approve', 'keep', 'denyPayment', 'remind']) {
    assert.equal((await world.charges[action](world.me('gabriel'), id)).code, 'not_found', action);
  }

  for (const action of ['accept', 'refuse', 'reportPayment']) {
    assert.equal((await world.charges[action](world.me('carlos'), id)).code, 'not_found', action);
  }

  assert.equal(onlyCharge(world, 'gabriel').estado, 'aguardando_aceite');
});

test('dois amigos recusando ao mesmo tempo: nenhuma devolução se perde', async () => {
  const world = chargesWorld({ optimistic: true });

  await world.split('carlos', { parts: { bia: 25, gabriel: 25, pedro: 25 }, total: 100 });
  await Promise.all(['bia', 'gabriel', 'pedro'].map((person) => world.charges.refuse(world.me(person), world.requestId('d1', person))));

  assert.equal(world.expenses('carlos')[0].value, 100);
  assert.equal(world.ledger('carlos', 'd1').ownCents, 10000);
});

test('a parte recusada dividida entre todos: quem ainda não respondeu vê o novo valor, quem aceitou precisa concordar', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { bia: 30, gabriel: 30, pedro: 30 }, total: 120 });
  await world.charges.accept(world.me('gabriel'), world.requestId('d1', 'gabriel'));
  await world.charges.refuse(world.me('pedro'), world.requestId('d1', 'pedro'));
  world.takeMessages();

  const plan = await world.charges.planSharing(world.me('carlos'), world.requestId('d1', 'pedro'));

  assert.equal(plan.mineCents, 1000);
  assert.deepEqual(plan.others.map(({ addedCents, toCents }) => [addedCents, toCents]), [[1000, 4000], [1000, 4000]]);
  assert.equal((await world.charges.shareRefused(world.me('carlos'), world.requestId('d1', 'pedro'))).code, 'shared');

  // Bia ainda não tinha aceitado: o novo valor já é o dela. Gabriel já tinha: segue com 30 até concordar.
  assert.equal(Object.values(world.value('bia', 'cobrancasRecebidas'))[0].valorCobrado, 40);
  assert.equal(onlyCharge(world, 'gabriel').valorCobrado, 30);
  assert.equal(onlyCharge(world, 'gabriel').ajuste.para, 40);
  assert.equal(world.expenses('carlos')[0].value, 50);
  assert.equal(world.ledger('carlos', 'd1').ownCents, 5000);

  const texts = world.takeMessages();

  assert.match(texts.find(({ to }) => to === 'gabriel').text, /pediu para mudar a sua parte em \*Restaurante\* de R\$ 30,00 para \*R\$ 40,00\*\.\nUma das pessoas não reconheceu a despesa/);
  assert.match(texts.find(({ to }) => to === 'bia').text, /mudou a sua parte em \*Restaurante\*: de R\$ 30,00 para \*R\$ 40,00\*/);
  assert.doesNotMatch(texts.map(({ text }) => text).join('\n'), /Pedro/);

  assert.equal((await world.charges.accept(world.me('gabriel'), world.requestId('d1', 'gabriel'))).code, 'adjusted');
  assert.equal(world.expenses('gabriel')[0].value, 40);
  assert.equal(world.expenses('carlos')[0].value, 40);
  // Repetir a divisão da mesma recusa não cobra ninguém de novo.
  assert.notEqual((await world.charges.shareRefused(world.me('carlos'), world.requestId('d1', 'pedro'))).code, 'shared');
  world.assertSameOnBothSides('carlos', ['bia', 'gabriel', 'pedro']);
});

// ─── CONTESTAR ────────────────────────────────────────────
test('contestar com um valor: quem cobrou concorda, e o acordo já fica aceito', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60, pedro: 60 }, total: 180 });
  world.takeMessages();

  const id = world.requestId('d1', 'gabriel');
  const contested = await world.charges.contest(world.me('gabriel'), id, { cents: 5000, reason: 'não bebi nada' });

  assert.equal(contested.code, 'contested');
  assert.equal(situationOf(onlyCharge(world, 'gabriel'), DAY).aceite, 'contestada');
  assert.deepEqual(world.expenses('gabriel'), []);

  const [notice] = world.takeMessages();

  assert.match(notice.text, /Você pediu R\$ 60,00, e a sugestão é \*R\$ 50,00\*\.\nMotivo: não bebi nada/);
  assert.deepEqual(notice.buttons.map(({ title }) => title), ['Aceitar R$ 50,00', 'Propor outro valor', 'Manter R$ 60,00']);

  const approved = await world.charges.approve(world.me('carlos'), id);

  assert.deepEqual([approved.code, approved.cents, approved.returnedCents], ['approved', 5000, 1000]);
  assert.equal(onlyCharge(world, 'gabriel').estado, 'aceita');
  assert.equal(world.expenses('gabriel')[0].value, 50);
  assert.equal(world.expenses('carlos')[0].value, 70);
  assert.deepEqual(world.ledger('carlos', 'd1'), { confirmedCents: 5000, ownCents: 7000, pendingCents: 6000, receivedCents: 0, returnedCents: 1000, totalCents: 18000 });
  assert.equal(world.takeMessages()[0].text, '✅ *Carlos* concordou com você: a sua parte em *Restaurante* ficou em *R$ 50,00*.');
});

test('contestar sem dizer o valor pede uma correção, e o valor corrigido volta para aceite', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });

  const id = world.requestId('d1', 'gabriel');

  await world.charges.contest(world.me('gabriel'), id, { reason: 'esse valor está errado' });
  assert.equal(situationOf(onlyCharge(world, 'gabriel'), DAY).aceite, 'aguardando_correcao');
  assert.equal((await world.charges.approve(world.me('carlos'), id)).code, 'needs_value');
  world.takeMessages();

  assert.equal((await world.charges.propose(world.me('carlos'), id, { cents: 4500 })).code, 'resent');
  assert.equal(onlyCharge(world, 'gabriel').estado, 'aguardando_aceite');
  assert.equal(onlyCharge(world, 'gabriel').valorCobrado, 45);
  assert.equal(world.expenses('carlos')[0].value, 75);

  const [notice] = world.takeMessages();

  assert.match(notice.text, /^\*Carlos\* mudou a sua parte em \*Restaurante\*: de R\$ 60,00 para \*R\$ 45,00\*\.\n\n🧾/);
  assert.equal((await world.charges.accept(world.me('gabriel'), id)).code, 'accepted');
  assert.equal(world.expenses('gabriel')[0].value, 45);
});

test('manter o valor devolve a decisão para quem não tinha aceitado', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });

  const id = world.requestId('d1', 'gabriel');

  await world.charges.contest(world.me('gabriel'), id, { cents: 3000 });
  world.takeMessages();
  assert.equal((await world.charges.keep(world.me('carlos'), id)).code, 'kept');
  assert.equal(onlyCharge(world, 'gabriel').estado, 'aguardando_aceite');

  const [notice] = world.takeMessages();

  assert.match(notice.text, /manteve o valor de \*Restaurante\* em R\$ 60,00\./);
  assert.deepEqual(notice.buttons.map(({ title }) => title), ['Aceitar', 'Recusar', 'Contestar valor']);
  assert.equal((await world.charges.refuse(world.me('gabriel'), id)).code, 'refused');
});

test('valores impossíveis não entram em uma contestação', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });

  const id = world.requestId('d1', 'gabriel');
  const contest = async (cents) => (await world.charges.contest(world.me('gabriel'), id, { cents })).code;

  assert.equal(await contest(6000), 'same_value');
  assert.equal(await contest(12001), 'too_high');
  assert.equal(await contest(0), 'invalid');
  assert.equal(onlyCharge(world, 'gabriel').estado, 'aguardando_aceite');
  await world.charges.accept(world.me('gabriel'), id);
  await world.charges.confirmPayment(world.me('carlos'), id, { cents: 2000 });
  assert.equal(await contest(1000), 'below_paid');
});

test('quem já aceitou só passa a dever mais se concordar, e menos na hora', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });

  const id = world.requestId('d1', 'gabriel');

  await world.charges.accept(world.me('gabriel'), id);
  world.takeMessages();
  assert.equal((await world.charges.propose(world.me('carlos'), id, { cents: 8000, reason: 'esqueci a sobremesa' })).code, 'proposed');
  assert.equal(onlyCharge(world, 'gabriel').valorCobrado, 60);
  assert.equal(world.expenses('gabriel')[0].value, 60);
  assert.match(world.takeMessages()[0].text, /de R\$ 60,00 para \*R\$ 80,00\*\.\nMotivo: esqueci a sobremesa/);

  assert.equal((await world.charges.refuse(world.me('gabriel'), id)).code, 'kept');
  assert.equal(onlyCharge(world, 'gabriel').estado, 'aceita');
  assert.equal(onlyCharge(world, 'gabriel').ajuste, null);
  assert.equal(world.expenses('carlos')[0].value, 60);
  world.takeMessages();

  assert.equal((await world.charges.propose(world.me('carlos'), id, { cents: 4000 })).code, 'lowered');
  assert.equal(world.expenses('gabriel')[0].value, 40);
  assert.equal(world.expenses('carlos')[0].value, 80);
  assert.equal(world.takeMessages()[0].text, '*Carlos* corrigiu a sua parte em *Restaurante*: caiu de R$ 60,00 para *R$ 40,00*.');
});

test('uma recusa pode ser refeita com outro valor, e a conta de quem pagou acompanha', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });

  const id = world.requestId('d1', 'gabriel');

  for (const [round, cents] of [[1, 5000], [2, 4000], [3, 3000]]) {
    assert.equal((await world.charges.refuse(world.me('gabriel'), id)).code, 'refused', `recusa ${round}`);
    assert.equal(world.expenses('carlos')[0].value, 120);
    assert.equal((await world.charges.propose(world.me('carlos'), id, { cents })).code, 'resent', `pedido ${round}`);
    assert.equal(world.expenses('carlos')[0].value, 120 - cents / 100);
  }

  await world.charges.refuse(world.me('gabriel'), id);
  assert.equal((await world.charges.propose(world.me('carlos'), id, { cents: 2000 })).code, 'limit');
  assert.equal(world.expenses('carlos')[0].value, 120);
  assert.deepEqual(world.expenses('gabriel'), []);
});

// ─── CARTÃO E PARCELAS ────────────────────────────────────
const NUBANK = { c_nubank: { apelido: 'Nubank', diaFechamento: 3, diaVencimento: 10, id: 'c_nubank' } };

test('uma compra parcelada no cartão já pode ser aceita com a fatura aberta', async () => {
  const world = chargesWorld({ cards: NUBANK });

  await world.split('carlos', { cardId: 'c_nubank', description: 'Televisão', installments: 10, own: 1500, parts: { gabriel: 1500 }, total: 3000 });

  const [notice] = world.takeMessages();

  assert.match(notice.text, /💳 Sua parte: 10x de R\$ 150,00 \(R\$ 1\.500,00 no total\)/);
  assert.match(notice.text, /Foi no cartão: a primeira fatura fecha por volta de 03\/01, e o pagamento vence em 10\/01\. As outras seguem mês a mês\.\nAceitar agora só confirma que a despesa é sua\. Você paga quando a fatura fechar\./);
  assert.deepEqual(notice.buttons.map(({ title }) => title), ['Aceitar', 'Recusar', 'Contestar valor']);

  const charges = () => Object.values(world.value('gabriel', 'cobrancasRecebidas')).sort((a, b) => a.parcelaNum - b.parcelaNum);

  assert.equal(charges().length, 10);
  assert.ok(charges().every((charge) => situationOf(charge, DAY).aceite === 'aguardando' && situationOf(charge, DAY).fatura === 'aberta'));

  const result = await world.charges.accept(world.me('gabriel'), world.requestId('d1', 'gabriel'));

  assert.equal(result.code, 'accepted');
  assert.ok(charges().every((charge) => charge.estado === 'aguardando_fechamento' && charge.aceitaEm));
  assert.equal(world.expenses('gabriel').length, 10);
  assert.equal(total(pendingOf(world, 'gabriel')), 150000);
  assert.deepEqual(world.takeMessages().map(({ text }) => text), ['✅ *Gabriel* aceitou *Televisão*: 10x de R$ 150,00 (R$ 1.500,00 no total).']);
  world.assertSameOnBothSides('carlos', ['gabriel']);
});

test('a fatura fecha: quem aceitou pode pagar, e quem ainda não respondeu recebe o pedido de novo', async () => {
  const world = chargesWorld({ cards: NUBANK });

  await world.split('carlos', { cardId: 'c_nubank', parts: { gabriel: 60, pedro: 60 }, total: 180 });
  await world.charges.accept(world.me('gabriel'), world.requestId('d1', 'gabriel'));
  world.takeMessages();

  world.clock.now = new Date('2027-01-03T15:00:00.000Z');
  assert.deepEqual(await world.charges.closeInvoices(world.me('carlos').tag), { closed: 1 });
  assert.equal(onlyCharge(world, 'gabriel').estado, 'disponivel_pagamento');
  // Sem resposta, ninguém passa a dever porque a fatura fechou.
  assert.equal(onlyCharge(world, 'pedro').estado, 'aguardando_aceite');
  assert.deepEqual(world.expenses('pedro'), []);

  const messages = world.takeMessages();

  assert.deepEqual(messages.map(({ to }) => to), ['gabriel', 'pedro', 'carlos']);
  assert.equal(messages[0].text, '🧾 A fatura fechou. Agora dá para acertar com *Carlos* até 10/01:\n• Restaurante: R$ 60,00');
  assert.deepEqual(messages[0].buttons.map(({ title }) => title), ['Já paguei', 'Vou pagar outro dia', 'Parar de lembrar']);
  assert.match(messages[1].text, /^🔔 A fatura desta compra já fechou, e falta a sua resposta\.\n\n🧾 \*Carlos\* dividiu/);
  assert.equal(messages[2].text, '🧾 A fatura fechou, e estes acertos já podem ser pagos para você:\n• Gabriel: Restaurante: R$ 60,00');

  assert.deepEqual(await world.charges.closeInvoices(world.me('carlos').tag), { closed: 0 });
  assert.deepEqual(world.takeMessages(), []);
});

test('recusar uma compra parcelada devolve cada parcela para a fatura certa', async () => {
  const world = chargesWorld({ cards: NUBANK });

  await world.split('carlos', { cardId: 'c_nubank', installments: 3, own: 50, parts: { gabriel: 50 }, total: 100 });

  const own = () => world.expenses('carlos').sort((a, b) => a.parcelaNum - b.parcelaNum);

  assert.deepEqual(own().map(({ value, valorBruto }) => [value, valorBruto]), [[16.67, 33.34], [16.66, 33.33], [16.67, 33.33]]);
  // As parcelas do amigo são as mais parecidas possível, e as de quem pagou completam a fatura de cada mês.
  assert.deepEqual(Object.values(world.value('gabriel', 'cobrancasRecebidas')).sort((a, b) => a.parcelaNum - b.parcelaNum).map(({ valorCobrado }) => valorCobrado), [16.67, 16.67, 16.66]);
  await world.charges.refuse(world.me('gabriel'), world.requestId('d1', 'gabriel'));
  assert.deepEqual(own().map(({ value }) => value), [33.34, 33.33, 33.33]);
  assert.equal(world.ledger('carlos', 'd1').ownCents, 10000);
});

test('contestar uma compra parcelada: o valor pode ser de cada parcela ou do total', async () => {
  const world = chargesWorld({ cards: NUBANK });

  await world.split('carlos', { cardId: 'c_nubank', installments: 10, own: 1500, parts: { gabriel: 1500 }, total: 3000 });

  const id = world.requestId('d1', 'gabriel');

  // 100 só faz sentido como parcela, e 1.000 só como total.
  assert.equal((await world.charges.contest(world.me('gabriel'), id, { cents: 10000 })).cents, 100000);
  assert.equal((await world.charges.contest(world.me('gabriel'), id, { cents: 90000 })).cents, 90000);
  assert.equal((await world.charges.approve(world.me('carlos'), id)).code, 'approved');
  assert.equal(world.ledger('carlos', 'd1').ownCents, 210000);
  assert.equal(total(pendingOf(world, 'gabriel')), 90000);

  const small = chargesWorld({ cards: NUBANK });

  await small.split('carlos', { cardId: 'c_nubank', installments: 2, own: 100, parts: { gabriel: 100 }, total: 200 });

  const doubt = await small.charges.contest(small.me('gabriel'), small.requestId('d1', 'gabriel'), { cents: 4000 });

  assert.equal(doubt.code, 'needs_scope');
  assert.deepEqual(doubt.options, [{ cents: 8000, per: 'parcela' }, { cents: 4000, per: 'total' }]);
  assert.equal((await small.charges.contest(small.me('gabriel'), small.requestId('d1', 'gabriel'), { cents: 4000, per: 'parcela' })).cents, 8000);
});

// ─── PAGAR ────────────────────────────────────────────────
test('dizer que pagou não registra o pagamento: ele só vale quando quem recebe confirma', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 100 }, total: 200 });

  const id = world.requestId('d1', 'gabriel');

  await world.charges.accept(world.me('gabriel'), id);
  world.takeMessages();

  const reported = await world.charges.reportPayment(world.me('gabriel'), id, { cents: 3000 });

  assert.deepEqual([reported.code, reported.amountCents, reported.remainingCents], ['reported', 3000, 7000]);
  assert.equal(onlyCharge(world, 'gabriel').estado, 'pagamento_informado');
  assert.equal(onlyCharge(world, 'gabriel').valorPago, 0);
  assert.equal(total(paidOf(world, 'gabriel')), 0);
  assert.equal(world.ledger('carlos', 'd1').receivedCents, 0);

  const [notice] = world.takeMessages();

  assert.equal(notice.to, 'carlos');
  assert.equal(notice.text, '💸 *Gabriel* disse que pagou *R$ 30,00* de *Restaurante*.\nCom esse pagamento, ainda faltam R$ 70,00.\n\nO dinheiro chegou?');
  assert.equal((await world.charges.reportPayment(world.me('gabriel'), id, { cents: 3000 })).code, 'payment_waiting');

  const confirmed = await world.charges.confirmPayment(world.me('carlos'), id);

  assert.deepEqual([confirmed.code, confirmed.amountCents, confirmed.remainingCents], ['partially_paid', 3000, 7000]);
  assert.equal(onlyCharge(world, 'gabriel').estado, 'pagamento_parcial');
  assert.equal(total(paidOf(world, 'gabriel')), 3000);
  assert.equal(total(pendingOf(world, 'gabriel')), 7000);
  assert.deepEqual(world.ledger('carlos', 'd1'), { confirmedCents: 7000, ownCents: 10000, pendingCents: 0, receivedCents: 3000, returnedCents: 0, totalCents: 20000 });
  assert.equal(world.takeMessages()[0].text, '✅ *Carlos* confirmou que recebeu R$ 30,00 de *Restaurante*.\nAinda faltam R$ 70,00.');
  world.assertSameOnBothSides('carlos', ['gabriel']);
});

test('um pagamento que não chegou volta a ficar em aberto, sem mexer em nenhum gasto', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 100 }, total: 200 });

  const id = world.requestId('d1', 'gabriel');

  await world.charges.reportPayment(world.me('gabriel'), id);
  // Dizer que pagou é reconhecer a despesa.
  assert.ok(onlyCharge(world, 'gabriel').aceitaEm);
  world.takeMessages();

  assert.equal((await world.charges.denyPayment(world.me('carlos'), id)).code, 'denied');
  assert.equal(onlyCharge(world, 'gabriel').estado, 'aceita');
  assert.equal(onlyCharge(world, 'gabriel').pagamentoInformado, null);
  assert.equal(total(paidOf(world, 'gabriel')), 0);
  assert.match(world.takeMessages()[0].text, /ainda não encontrou o seu pagamento de R\$ 100,00/);
  assert.equal((await world.charges.confirmPayment(world.me('carlos'), id, { cents: 25000 })).code, 'too_high');
});

test('pagamentos parciais somam até quitar, e o recebimento nunca vira receita', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 100 }, total: 200 });

  const id = world.requestId('d1', 'gabriel');

  await world.charges.accept(world.me('gabriel'), id);

  for (const cents of [3000, 5000, 2000]) {
    await world.charges.confirmPayment(world.me('carlos'), id, { cents });
  }

  assert.equal(onlyCharge(world, 'gabriel').estado, 'paga');
  assert.equal(onlyCharge(world, 'gabriel').valorPago, 100);
  assert.equal(Object.keys(onlyCharge(world, 'gabriel').pagamentos).length, 3);
  assert.equal(total(paidOf(world, 'gabriel')), 10000);
  assert.deepEqual(pendingOf(world, 'gabriel'), []);
  assert.equal(world.expenses('carlos')[0].value, 100);
  assert.equal(world.value('carlos', 'receitas'), undefined);
  assert.equal((await world.charges.confirmPayment(world.me('carlos'), id, { cents: 100 })).code, 'paid_before');
  assert.equal(world.ledger('carlos', 'd1').receivedCents, 10000);
});

test('um pagamento só pode quitar várias contas da mesma pessoa, da que vence antes para a última', async () => {
  const world = chargesWorld();

  await world.split('carlos', { description: 'Mercado', id: 'd1', parts: { gabriel: 40 }, total: 80 });
  world.clock.now = new Date('2026-12-31T15:00:00.000Z');
  await world.split('carlos', { description: 'Cinema', id: 'd2', parts: { gabriel: 30 }, total: 60 });

  const ids = ['d1', 'd2'].map((id) => world.requestId(id, 'gabriel'));

  await world.charges.accept(world.me('gabriel'), ids[0]);
  await world.charges.accept(world.me('gabriel'), ids[1]);
  world.takeMessages();

  assert.equal((await world.charges.reportPayment(world.me('gabriel'), ids, { cents: 5000 })).code, 'reported');

  const [notice] = world.takeMessages();

  assert.match(notice.text, /disse que pagou \*R\$ 50,00\* de 2 contas: Mercado, Cinema\./);

  const [waiting] = await world.charges.waitingOn(world.me('carlos').tag);

  assert.equal(waiting.kind, 'pagamento');
  assert.equal((await world.charges.confirmPayment(world.me('carlos'), waiting.id)).code, 'partially_paid');

  const byName = Object.fromEntries(Object.values(world.value('gabriel', 'cobrancasRecebidas')).map((charge) => [charge.descricao, charge]));

  assert.equal(byName.Mercado.estado, 'paga');
  assert.equal(byName.Cinema.valorPago, 10);
  assert.equal(byName.Cinema.estado, 'pagamento_parcial');
  assert.equal(total(paidOf(world, 'gabriel')), 5000);
  assert.equal(total(pendingOf(world, 'gabriel')), 2000);
});

test('quem cobrou diz que recebeu antes do aceite: nada entra nos gastos de quem não reconheceu', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });

  const id = world.requestId('d1', 'gabriel');

  world.takeMessages();
  assert.equal((await world.charges.confirmPayment(world.me('carlos'), id, { cents: 6000 })).code, 'paid');
  assert.deepEqual(world.expenses('gabriel'), []);

  const [notice] = world.takeMessages();

  assert.match(notice.text, /anotou que recebeu R\$ 60,00 de você por \*Restaurante\*\.\nVocê ainda não tinha respondido essa conta, então nada entrou nos seus gastos\./);
  assert.deepEqual(notice.buttons.map(({ title }) => title), ['Reconheço', 'Não reconheço']);
  assert.equal((await world.charges.accept(world.me('gabriel'), id)).code, 'recognized');
  assert.equal(total(paidOf(world, 'gabriel')), 6000);
  assert.equal(world.expenses('gabriel').length, 1);
});

test('cancelar no meio devolve só o que faltava, e o que já foi pago continua anotado', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 100 }, total: 200 });

  const id = world.requestId('d1', 'gabriel');

  await world.charges.accept(world.me('gabriel'), id);
  await world.charges.confirmPayment(world.me('carlos'), id, { cents: 3000 });
  world.takeMessages();

  assert.equal((await world.charges.cancel(world.me('carlos'), id)).code, 'cancelled_now');
  assert.equal(onlyCharge(world, 'gabriel').estado, 'cancelada');
  assert.equal(world.expenses('carlos')[0].value, 170);
  assert.equal(total(paidOf(world, 'gabriel')), 3000);
  assert.deepEqual(pendingOf(world, 'gabriel'), []);
  assert.deepEqual(world.ledger('carlos', 'd1'), { confirmedCents: 0, ownCents: 17000, pendingCents: 0, receivedCents: 3000, returnedCents: 7000, totalCents: 20000 });
  assert.match(world.takeMessages()[0].text, /cancelou a cobrança de \*Restaurante\* \(R\$ 70,00\)\. Você não precisa pagar mais nada\.\nOs R\$ 30,00 que você já pagou continuam anotados\./);
  assert.equal((await world.charges.cancel(world.me('carlos'), id)).code, 'cancelled');
  assert.equal(world.expenses('carlos')[0].value, 170);
});

// ─── O CENÁRIO COMPLETO ───────────────────────────────────
test('R$ 100,00 entre três, do pedido à quitação: cada centavo tem um lugar em todas as etapas', async () => {
  const world = chargesWorld();
  const { me } = world;

  // Todas as contas, de todos os lados, depois de cada etapa. Avisos repetidos e um reinício não mudam nada.
  async function check(step, { carlos, gabriel, ledger, pedro }) {
    world.restart();
    await world.outbox.flush();
    world.assertSameOnBothSides('carlos', ['gabriel', 'pedro']);

    const own = world.expenses('carlos');
    const books = world.ledger('carlos', 'd1');

    assert.equal(own.length, 1, `${step}: um gasto só para quem pagou`);
    assert.equal(own[0].valorBruto, 100, `${step}: o desembolso não muda`);
    assert.equal(total(own), carlos, `${step}: parte de quem pagou`);
    assert.deepEqual([total(pendingOf(world, 'gabriel')), total(paidOf(world, 'gabriel'))], gabriel, `${step}: gastos do Gabriel`);
    assert.deepEqual([total(pendingOf(world, 'pedro')), total(paidOf(world, 'pedro'))], pedro, `${step}: gastos do Pedro`);
    assert.deepEqual([books.ownCents, books.pendingCents, books.confirmedCents, books.receivedCents], ledger, `${step}: livro da divisão`);
    assert.equal(books.ownCents + books.pendingCents + books.confirmedCents + books.receivedCents, 10000, `${step}: a soma é o total`);
    assert.equal(books.ownCents, carlos, `${step}: o gasto é a parte da pessoa`);
    assert.equal(world.value('carlos', 'receitas'), undefined, `${step}: reembolso não é receita`);
  }

  await world.split('carlos', { own: 33.34, parts: { gabriel: 33.33, pedro: 33.33 }, total: 100 });
  await check('pedido', { carlos: 3334, gabriel: [0, 0], ledger: [3334, 6666, 0, 0], pedro: [0, 0] });

  const [gabriel, pedro] = [world.requestId('d1', 'gabriel'), world.requestId('d1', 'pedro')];

  await world.charges.accept(me('gabriel'), gabriel);
  await check('Gabriel aceita', { carlos: 3334, gabriel: [3333, 0], ledger: [3334, 3333, 3333, 0], pedro: [0, 0] });
  await world.charges.accept(me('gabriel'), gabriel);
  await check('Gabriel aceita de novo', { carlos: 3334, gabriel: [3333, 0], ledger: [3334, 3333, 3333, 0], pedro: [0, 0] });

  await world.charges.refuse(me('pedro'), pedro);
  await check('Pedro recusa', { carlos: 6667, gabriel: [3333, 0], ledger: [6667, 0, 3333, 0], pedro: [0, 0] });
  await world.charges.refuse(me('pedro'), pedro);
  await check('Pedro recusa de novo', { carlos: 6667, gabriel: [3333, 0], ledger: [6667, 0, 3333, 0], pedro: [0, 0] });
  await world.charges.absorb(me('carlos'), pedro);
  await check('Carlos fica com a parte', { carlos: 6667, gabriel: [3333, 0], ledger: [6667, 0, 3333, 0], pedro: [0, 0] });

  await world.charges.reportPayment(me('gabriel'), gabriel, { cents: 1333 });
  await check('Gabriel diz que pagou uma parte', { carlos: 6667, gabriel: [3333, 0], ledger: [6667, 0, 3333, 0], pedro: [0, 0] });
  await world.charges.confirmPayment(me('carlos'), gabriel);
  await check('Carlos confirma', { carlos: 6667, gabriel: [2000, 1333], ledger: [6667, 0, 2000, 1333], pedro: [0, 0] });

  await world.charges.reportPayment(me('gabriel'), gabriel);
  await world.charges.confirmPayment(me('carlos'), gabriel);
  await check('Gabriel paga o resto', { carlos: 6667, gabriel: [0, 3333], ledger: [6667, 0, 0, 3333], pedro: [0, 0] });
  assert.equal((await world.charges.confirmPayment(me('carlos'), gabriel)).code, 'paid_before');
  await check('Carlos confirma de novo', { carlos: 6667, gabriel: [0, 3333], ledger: [6667, 0, 0, 3333], pedro: [0, 0] });

  const history = Object.values(Object.values(world.value('gabriel', 'cobrancasRecebidas'))[0].historico).map(({ tipo }) => tipo);

  assert.deepEqual(history, ['criada', 'aceita', 'pagamento_informado', 'pagamento_confirmado', 'pagamento_informado', 'pagamento_confirmado']);
});

// ─── AVISOS QUE NÃO SAEM ──────────────────────────────────
test('o WhatsApp fora do ar: a mudança vale, e o aviso sai mais tarde, uma vez só', async () => {
  let online = false;
  const world = chargesWorld({ delivers: () => online });
  const created = await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });

  assert.deepEqual([created.code, created.notified], ['created', false]);
  assert.equal(onlyCharge(world, 'gabriel').estado, 'aguardando_aceite');

  // Antes da hora de tentar de novo, a fila não insiste.
  await world.outbox.flush();
  online = true;
  assert.deepEqual(await world.outbox.flush(), { sent: 0 });
  world.clock.now = new Date(world.clock.now.getTime() + 11 * 60 * 1000);
  world.restart();
  assert.deepEqual(await world.outbox.flush(), { sent: 1 });
  assert.deepEqual(world.takeMessages().map(({ to }) => to), ['gabriel']);
  assert.deepEqual(await world.outbox.flush(), { sent: 0 });
  assert.equal(Object.keys(world.value('gabriel', 'cobrancasRecebidas')).length, 1);
});

test('o servidor cai logo depois de gravar: o aviso continua na fila e sai quando ele volta', async () => {
  const world = chargesWorld();
  const { deliver } = world.outbox;

  world.outbox.deliver = async () => { throw new Error('queda'); };
  await assert.rejects(world.split('carlos', { parts: { gabriel: 60 }, total: 120 }), /queda/);
  world.outbox.deliver = deliver;
  world.restart();
  world.clock.now = new Date(world.clock.now.getTime() + 3 * 60 * 1000);
  assert.deepEqual(await world.outbox.flush(), { sent: 1 });
  assert.match(world.takeMessages()[0].text, /dividiu uma conta com você/);

  // A pessoa confirma de novo porque não recebeu resposta: a divisão já existe.
  assert.equal((await world.split('carlos', { parts: { gabriel: 60 }, total: 120 })).code, 'created_before');
  assert.equal(world.expenses('carlos').length, 1);
});

test('um aviso atrasado conta a cobrança como ela está agora, ou não sai', async () => {
  let online = false;
  const world = chargesWorld({ delivers: () => online });

  await world.split('carlos', { parts: { gabriel: 60, pedro: 60 }, total: 180 });
  await world.charges.accept(world.me('gabriel'), world.requestId('d1', 'gabriel'));
  await world.charges.propose(world.me('carlos'), world.requestId('d1', 'pedro'), { cents: 4000 });
  online = true;
  world.clock.now = new Date(world.clock.now.getTime() + 11 * 60 * 1000);
  await world.outbox.flush();

  const messages = world.takeMessages();

  // Gabriel já aceitou: o pedido não chega mais. Pedro recebe o valor de agora.
  assert.deepEqual(messages.filter(({ to }) => to === 'gabriel'), []);
  assert.ok(messages.filter(({ to }) => to === 'pedro').every(({ text }) => /Sua parte: R\$ 40,00/.test(text)));
});

// ─── A JANELA DE 24 HORAS DA API OFICIAL ──────────────────
const HOUR = 60 * 60 * 1000;
const waitingIn = (world) => Object.values(world.firebase.getValue('avisosPendentes') || {}).filter(Boolean);
const advance = (world, ms) => { world.clock.now = new Date(world.clock.now.getTime() + ms); };

test('fora da janela de 24 horas: o aviso espera a pessoa escrever, sem gastar as tentativas, e sai uma vez só', async () => {
  let isOpen = false;
  let attempts = 0;
  const world = chargesWorld({ delivers: () => { attempts += 1; return isOpen || 'fora_da_janela'; } });
  const { notified } = await world.split('carlos', { parts: { gabriel: 60, pedro: 60 }, total: 180 });

  assert.equal(notified, false);

  // Três dias de silêncio. Hoje o aviso se perderia em menos de um.
  for (let minutes = 0; minutes < 3 * 24 * 60; minutes += 10) {
    advance(world, 10 * 60 * 1000);
    await world.outbox.flush();
  }

  assert.deepEqual(waitingIn(world).map(({ espera, tentativas }) => [espera, tentativas]), [[true, 0], [true, 0]]);
  assert.ok(attempts <= 2 * (1 + 72 / 6), `${attempts} tentativas`);

  // O Gabriel escreve: só o dele sai, sem esperar a próxima conferência.
  isOpen = true;
  world.outbox.heard(PEOPLE.gabriel.tag);
  assert.deepEqual(await world.outbox.flush(), { sent: 1 });
  assert.deepEqual(world.takeMessages().map(({ to }) => to), ['gabriel']);
  assert.deepEqual(await world.outbox.flush(), { sent: 0 });

  // O Pedro também escreveu, mas o servidor reiniciou antes de enviar: a conferência seguinte resolve.
  world.outbox.heard(PEOPLE.pedro.tag);
  world.restart();
  assert.deepEqual(await world.outbox.flush(), { sent: 0 });
  advance(world, 6 * HOUR);
  assert.deepEqual(await world.outbox.flush(), { sent: 1 });
  assert.deepEqual(waitingIn(world), []);
});

test('fora da janela de 24 horas: quem volta recebe cada aviso uma vez, em ordem, e só o que ainda vale', async () => {
  let isOpen = false;
  const world = chargesWorld({ delivers: () => isOpen || 'fora_da_janela' });
  const id = world.requestId('d1', 'gabriel');

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });
  await world.split('carlos', { description: 'Uber', id: 'd2', parts: { gabriel: 10 }, total: 20 });
  await world.charges.propose(world.me('carlos'), id, { cents: 5000 });
  await world.charges.propose(world.me('carlos'), id, { cents: 4000 });
  await world.charges.cancel(world.me('carlos'), world.requestId('d2', 'gabriel'));
  await world.outbox.flush();
  // Dos dois avisos de valor novo, só ficou o último.
  assert.deepEqual(waitingIn(world).map(({ tipo }) => tipo), ['cobranca_nova', 'cobranca_nova', 'cobranca_novo_valor', 'cobranca_cancelada']);

  isOpen = true;
  world.outbox.heard(PEOPLE.gabriel.tag);
  await world.outbox.flush();

  const texts = world.takeMessages().map(({ text }) => text);

  assert.equal(texts.length, 3, texts.join('\n---\n'));
  assert.match(texts[0], /Restaurante[\s\S]*Sua parte: R\$ 40,00/);
  assert.match(texts[1], /para \*R\$ 40,00\*/);
  assert.match(texts[2], /cancelou a cobrança de \*Uber\*/);
  assert.deepEqual(waitingIn(world), []);
});

test('fora da janela de 24 horas: o que foi recusado ou esperou um mês sai da fila', async () => {
  const refused = chargesWorld({ delivers: () => 'recusada' });

  await refused.split('carlos', { parts: { gabriel: 60 }, total: 120 });
  assert.deepEqual(waitingIn(refused), []);

  const silent = chargesWorld({ delivers: () => 'fora_da_janela' });

  await silent.split('carlos', { parts: { gabriel: 60 }, total: 120 });
  advance(silent, 29 * 24 * HOUR);
  await silent.outbox.flush();
  assert.equal(waitingIn(silent).length, 1);
  advance(silent, 2 * 24 * HOUR);
  await silent.outbox.flush();
  assert.deepEqual(waitingIn(silent), []);
});

test('fila de avisos: quem só responde sim, não ou "não vale mais" continua sendo entendido', async () => {
  const world = chargesWorld();
  const answers = [false, false, true, null];
  const queue = async () => {
    const { changes, records } = await world.outbox.prepare([{ de: PEOPLE.carlos.tag, para: PEOPLE.gabriel.tag, pedido: 'x', subject: 'outro', tipo: 'teste' }]);

    await world.firebase.ops.update(world.firebase.ops.ref({}), changes);

    return records[0];
  };

  world.outbox.register('outro', async () => answers.shift());

  assert.equal(await world.outbox.deliver(await queue()), false);
  assert.deepEqual(waitingIn(world).map(({ espera, tentativas }) => [espera, tentativas]), [[undefined, 1]]);
  advance(world, HOUR);
  assert.deepEqual(await world.outbox.flush(), { sent: 0 });
  assert.equal(waitingIn(world).length, 1);
  advance(world, HOUR);
  assert.deepEqual(await world.outbox.flush(), { sent: 1 });
  assert.deepEqual(waitingIn(world), []);

  assert.equal(await world.outbox.deliver(await queue()), false);
  assert.deepEqual(waitingIn(world), []);
});

test('modelo aprovado: o valor e a conta só vão quando o aviso é mesmo uma conta nova, um lembrete ou um pagamento', async () => {
  const world = chargesWorld();
  const id = world.requestId('d1', 'gabriel');
  const paramsOf = () => world.takeMessages().map(({ params }) => params);

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });
  assert.deepEqual(paramsOf(), [{ conta: 'Restaurante', quem: 'Carlos', valor: 'R$ 60,00' }]);

  await world.charges.accept(world.me('gabriel'), id);
  assert.deepEqual(paramsOf(), [undefined], '"Gabriel aceitou" não tem modelo');
  await world.charges.remind(world.me('carlos'), id);
  assert.deepEqual(paramsOf(), [{ conta: 'Restaurante', quem: 'Carlos', valor: 'R$ 60,00' }]);

  // Os botões são os mesmos de uma conta nova, mas aceitar aqui é concordar com outro valor.
  await world.charges.propose(world.me('carlos'), id, { cents: 7000 });
  assert.deepEqual(paramsOf(), [{ quem: 'Carlos' }]);
  await world.charges.refuse(world.me('gabriel'), id);
  world.takeMessages();

  await world.charges.reportPayment(world.me('gabriel'), id, { cents: 2000 });
  assert.deepEqual(paramsOf(), [{ conta: 'Restaurante', quem: 'Gabriel', valor: 'R$ 20,00' }]);
});

// ─── QUEM JÁ NÃO ESTÁ ─────────────────────────────────────
test('a outra pessoa apagou a conta: nada é escrito nela, e o pagamento vale na hora', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });
  await world.charges.accept(world.me('gabriel'), world.requestId('d1', 'gabriel'));
  await world.firebase.ops.remove('grupos/SALVAMONEY/usuarios/111111');

  const result = await world.charges.reportPayment(world.me('gabriel'), world.requestId('d1', 'gabriel'));

  assert.equal(result.code, 'settled_alone');
  assert.equal(onlyCharge(world, 'gabriel').estado, 'paga');
  assert.equal(total(paidOf(world, 'gabriel')), 6000);
  assert.equal(world.firebase.getValue('grupos/SALVAMONEY/usuarios/111111'), undefined);
});

// ─── O QUE JÁ ESTAVA ANOTADO ──────────────────────────────
test('dividir uma compra que já estava anotada não cria outro gasto', async () => {
  const world = chargesWorld();

  await world.firebase.ops.update('grupos/SALVAMONEY/usuarios/111111/gastos/2026_11', { g1: { cat: 'Mercado', date: DAY, desc: 'Mercado', user: '111111', value: 90 } });

  const draft = {
    date: DAY, description: 'Mercado', expenseRefs: [{ id: 'g1', monthKey: '2026_11' }], id: 'd1', includePayer: true, installments: null,
    kind: 'split', participants: [{ apelido: 'Gabriel', cents: 4500, tag: '222222' }], payerCents: 4500, payment: null, totalCents: 9000,
  };

  assert.equal((await world.splits.create(world.me('carlos'), draft)).code, 'created');

  const [own, ...others] = world.expenses('carlos');

  assert.deepEqual(others, []);
  assert.deepEqual([own.value, own.valorBruto, own.cat, own.divisaoId], [45, 90, 'Mercado', 'd1']);
  assert.equal((await world.splits.create(world.me('carlos'), { ...draft, id: 'd2' })).code, 'expense_changed');
  await world.charges.refuse(world.me('gabriel'), world.requestId('d1', 'gabriel'));
  assert.equal(world.expenses('carlos')[0].value, 90);
});

test('quem deve pode anotar a própria dívida: ela já nasce aceita, e quem vai receber é avisado', async () => {
  const world = chargesWorld();
  const debt = { cents: 4500, description: 'Jantar', id: 'dv1', to: '111111' };

  assert.equal((await world.splits.declareDebt(world.me('gabriel'), debt)).code, 'created');
  assert.equal(onlyCharge(world, 'gabriel').estado, 'aceita');
  assert.equal(total(pendingOf(world, 'gabriel')), 4500);
  assert.deepEqual(world.expenses('carlos'), []);
  assert.match(world.takeMessages()[0].text, /^🤝 \*Gabriel\* anotou que deve \*R\$ 45,00\* para você: \*Jantar\*\./);
  assert.equal((await world.splits.declareDebt(world.me('gabriel'), debt)).code, 'created_before');
  assert.equal((await world.charges.confirmPayment(world.me('carlos'), world.requestId('dv1', 'gabriel'))).code, 'paid');
  assert.equal(total(paidOf(world, 'gabriel')), 4500);
  world.assertSameOnBothSides('carlos', ['gabriel']);
});

// ─── LEMBRAR ──────────────────────────────────────────────
test('o lembrete é um por dia, respeita quem pediu silêncio e pergunta de novo a quem não respondeu', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });
  world.takeMessages();

  const id = world.requestId('d1', 'gabriel');

  assert.equal((await world.charges.remind(world.me('carlos'), id)).code, 'reminded');

  const [notice] = world.takeMessages();

  assert.match(notice.text, /^🔔 \*Carlos\* ainda espera a sua resposta\.\n\n🧾/);
  assert.equal((await world.charges.remind(world.me('carlos'), id)).code, 'too_soon');
  world.clock.now = new Date(world.clock.now.getTime() + 25 * 60 * 60 * 1000);
  await world.charges.accept(world.me('gabriel'), id);
  world.takeMessages();
  assert.equal((await world.charges.remind(world.me('carlos'), id)).code, 'reminded');
  assert.equal(world.takeMessages()[0].text, '🔔 *Carlos* pediu para lembrar:\n• Restaurante: R$ 60,00');

  world.clock.now = new Date(world.clock.now.getTime() + 25 * 60 * 60 * 1000);
  await world.charges.mute(world.me('gabriel'), id, true);
  assert.equal((await world.charges.remind(world.me('carlos'), id)).code, 'silenced');
  assert.deepEqual(world.takeMessages(), []);
});

test('"vou pagar amanhã" aceita a despesa, avisa quem cobrou e lembra no dia combinado', async () => {
  const world = chargesWorld();

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });
  world.takeMessages();

  const id = world.requestId('d1', 'gabriel');
  const result = await world.charges.promise(world.me('gabriel'), id, { date: '2026-12-31' });

  assert.deepEqual([result.code, result.promised], ['accepted', '2026-12-31']);
  assert.equal(total(pendingOf(world, 'gabriel')), 6000);
  assert.equal(world.takeMessages()[0].text, '✅ *Gabriel* aceitou *Restaurante*: R$ 60,00.\nDisse que paga em 31/12.');
  assert.deepEqual(await world.charges.dueReminders('111111'), { sent: 0 });

  world.clock.now = new Date('2026-12-31T15:00:00.000Z');
  assert.deepEqual(await world.charges.dueReminders('111111'), { sent: 1 });
  assert.match(world.takeMessages()[0].text, /^📅 Você combinou de pagar hoje para \*Carlos\*:/);
  assert.deepEqual(await world.charges.dueReminders('111111'), { sent: 0 });
});

// ─── COBRANÇAS DE ANTES ───────────────────────────────────
test('uma cobrança no cartão criada antes desta versão ganha aceite, sem duplicar o gasto que já existia', async () => {
  const old = {
    cartaoId: 'c_nubank', createdAt: '2026-12-01T12:00:00.000Z', data: '2026-12-01', descricao: 'Mercado', divisaoId: 'velha', estado: 'aguardando_fechamento',
    fechamentoPrevisto: '2027-01-03', id: 'velha_222222_1', modelo: 2, nomeDestino: 'Gabriel', nomeOrigem: 'Carlos', origem: 'divisao', pendenteGastoId: 'cob_velha_222222_1',
    pendenteGastoMes: '2026_11', status: 'aceita', tagDestino: '222222', tagOrigem: '111111', valorCobrado: 50, valorPago: 0, valorTotal: 100, vencimento: '2027-01-10',
  };
  const world = chargesWorld({
    seed: seedOf({
      carlos: { cobrancasEnviadas: { [old.id]: old } },
      gabriel: {
        cobrancasRecebidas: { [old.id]: old },
        gastos: { '2026_11': { 'cob_velha_222222_1': { cat: 'Mercado', cobrancaId: old.id, cobrancaStatus: 'aceita', date: '2026-12-01', desc: 'Cobrança pendente - Mercado', origem: 'cobranca', pendente: true, value: 50 } } },
      },
    }),
  });

  assert.equal(situationOf(onlyCharge(world, 'gabriel'), DAY).aceite, 'aguardando');
  assert.equal((await world.charges.accept(world.me('gabriel'), old.id)).code, 'accepted');
  assert.equal(onlyCharge(world, 'gabriel').estado, 'aguardando_fechamento');
  assert.equal(world.expenses('gabriel').length, 1);
  assert.equal(total(pendingOf(world, 'gabriel')), 5000);
  world.assertSameOnBothSides('carlos', ['gabriel']);
});

test('tudo o que uma cobrança mostra na tela sai das mesmas regras: decisões e ações de cada lado', async () => {
  const world = chargesWorld();
  const view = (person) => Object.values(world.value(person, person === 'carlos' ? 'cobrancasEnviadas' : 'cobrancasRecebidas'))[0];
  const actions = (person) => actionsFor(view(person), world.me(person).tag, DAY);

  await world.split('carlos', { parts: { gabriel: 60 }, total: 120 });

  const id = world.requestId('d1', 'gabriel');

  assert.deepEqual(actions('gabriel'), ['accept', 'refuse', 'contest', 'report_payment', 'promise', 'mute_reminders']);
  assert.deepEqual(actions('carlos'), ['confirm_payment', 'propose_value', 'remind', 'cancel']);
  await world.charges.contest(world.me('gabriel'), id, { cents: 5000 });
  assert.deepEqual(actions('carlos'), ['approve_value', 'keep_value', 'propose_value', 'cancel']);
  assert.deepEqual(actions('gabriel'), ['accept', 'refuse', 'contest', 'mute_reminders'], 'quem contestou ainda pode mudar de ideia; pagar vem depois que o valor for combinado');
  await world.charges.approve(world.me('carlos'), id);
  assert.deepEqual(actions('gabriel'), ['contest', 'report_payment', 'promise', 'mute_reminders']);
  await world.charges.reportPayment(world.me('gabriel'), id);
  assert.deepEqual(actions('gabriel'), ['mute_reminders']);
  assert.deepEqual(actions('carlos'), ['confirm_payment', 'deny_payment', 'cancel']);
  await world.charges.confirmPayment(world.me('carlos'), id);
  assert.deepEqual([actions('gabriel'), actions('carlos')], [[], []]);
  assert.deepEqual(historyOf(view('carlos')).map(({ tipo }) => tipo), ['criada', 'contestada', 'valor_alterado', 'pagamento_informado', 'pagamento_confirmado']);
});
