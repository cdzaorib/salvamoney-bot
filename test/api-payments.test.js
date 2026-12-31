'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openPanels, withApi } = require('./helpers/api-harness');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;
let counter = 0;
const key = () => {
  counter += 1;

  return `chave-de-teste-${counter}`;
};

// Os três painéis abertos. `who` são Carlos e Bia como a Ana os vê; `charge` cobra o Carlos e, com `accepted`, ele aceita.
const world = (work, { harness = {} } = {}) => withApi(async (api) => {
  const panels = await openPanels(api, { ana, bia, carlos });
  const who = Object.fromEntries((await panels.ana.get('/friends')).items.map(({ id, name }) => [name.toLowerCase(), id]));

  // Uma por minuto: contas do mesmo dia entram na ordem em que nasceram.
  async function charge(amountCents, { accepted = true, description = 'Uber' } = {}) {
    api.clock.now = new Date(api.clock.now.getTime() + 60000);

    const { charges: [{ id }] } = await panels.ana.post('/charges', { description, participants: [{ amountCents, personId: who.carlos }] }, { key: key(), status: 201 });

    if (accepted) {
      await panels.carlos.post(`/charges/${id}/accept`, { amountCents });
    }

    api.takeSent();

    return id;
  }

  await work({ ...api, ...panels, charge, who });
}, { harness: { seed: friendsSeed(), ...harness } });
const actionsOf = ({ actions }) => actions.map(({ action }) => action);

test('pagar uma parte: quem deve informa, quem recebe confirma o que chegou, e só então o saldo muda', async () => {
  await world(async ({ ana, carlos, charge, takeSent }) => {
    const id = await charge(10000);
    const { charges: [after], payment, result } = await carlos.post(`/charges/${id}/payments`, { amountCents: 4000 }, { key: key(), status: 201 });

    assert.deepEqual([result, payment.status, payment.direction, payment.amountCents, payment.actions], ['payment_reported', 'reported', 'made', 4000, []]);
    assert.deepEqual([after.status, after.paidCents, after.remainingCents, after.reportedPayments.map(({ amountCents }) => amountCents)], ['payment_reported', 0, 10000, [4000]]);
    assert.equal(takeSent().length, 1);
    assert.equal((await carlos.post(`/payments/${payment.id}/confirm`, {}, { status: 403 })).error.code, 'not_your_role', 'quem pagou não confirma o próprio pagamento');
    assert.equal((await carlos.post(`/charges/${id}/payments`, { amountCents: 100 }, { key: key(), status: 409 })).error.code, 'payment_awaiting_confirmation');
    assert.equal((await ana.post(`/charges/${id}/payments`, { amountCents: 100 }, { key: key(), status: 409 })).error.code, 'payment_awaiting_confirmation', 'anotar por cima contaria duas vezes');

    const confirmed = await ana.post(`/payments/${payment.id}/confirm`, { amountCents: 3500 });

    assert.deepEqual([confirmed.result, confirmed.payment.status, confirmed.payment.amountCents, confirmed.charges[0].paidCents, confirmed.charges[0].remainingCents], ['payment_confirmed', 'confirmed', 3500, 3500, 6500], 'chegou menos do que foi dito');
    assert.equal((await ana.post(`/payments/${payment.id}/deny`, {}, { status: 409 })).error.code, 'already_paid');
    assert.deepEqual((await ana.get(`/payments/${payment.id}`)).payment, confirmed.payment);
    assert.equal((await carlos.get(`/payments/${payment.id}`)).payment.direction, 'made');
  });
});

test('dizer que não chegou devolve a cobrança como estava, e o pagamento sai da lista', async () => {
  await world(async ({ ana, carlos, charge }) => {
    const id = await charge(5000);
    const { payment } = await carlos.post(`/charges/${id}/payments`, {}, { key: key(), status: 201 });

    assert.equal(payment.amountCents, 5000, 'sem valor, vale o que falta');

    const denied = await ana.post(`/payments/${payment.id}/deny`);

    assert.deepEqual([denied.changed, denied.result, denied.notified, denied.payment, denied.charges[0].status, denied.charges[0].remainingCents], [true, 'payment_denied', true, null, 'accepted', 5000]);
    await ana.post(`/payments/${payment.id}/confirm`, {}, { status: 404 });
    assert.deepEqual((await carlos.get(`/charges/${id}`)).charge.history.map(({ by, type }) => [by, type]), [['other', 'created'], ['you', 'accepted'], ['you', 'payment_reported'], ['other', 'payment_denied']]);
  });
});

test('valor maior do que a dívida, zero ou em outra unidade não passa, e a resposta diz o limite', async () => {
  await world(async ({ carlos, charge }) => {
    const id = await charge(5000);
    const over = await carlos.post(`/charges/${id}/payments`, { amountCents: 5001 }, { key: key(), status: 422 });

    assert.deepEqual([over.error.code, over.limitCents, over.charge.remainingCents], ['amount_too_high', 5000, 5000]);
    assert.deepEqual((await carlos.post(`/charges/${id}/payments`, { amountCents: 0 }, { key: key(), status: 400 })).error.fields, { amountCents: 'too_small' });
    assert.deepEqual((await carlos.post(`/charges/${id}/payments`, { amountCents: 10.5 }, { key: key(), status: 400 })).error.fields, { amountCents: 'invalid' });
    assert.deepEqual((await carlos.post(`/charges/${id}/payments`, { installmentId: `ins_${'x'.repeat(22)}` }, { key: key(), status: 400 })).error.fields, { installmentId: 'not_found' });
    assert.equal((await carlos.post(`/charges/${id}/payments`, { amountCents: 100 }, { status: 400 })).error.code, 'idempotency_key_required');
  });
});

test('um pagamento que cobre várias contas: entra primeiro na que vence antes e é confirmado de uma vez', async () => {
  await world(async ({ ana, bia, carlos, charge, who }) => {
    const [first, second] = [await charge(3000, { description: 'Uber' }), await charge(4000, { description: 'Cinema' })];
    const { charges, payment } = await carlos.post('/payments', { amountCents: 5000, chargeIds: [second, first] }, { key: key(), status: 201 });

    assert.deepEqual([payment.amountCents, payment.charges.length, charges.length], [5000, 2, 2]);
    assert.equal(payment.charges.reduce((total, { amountCents }) => total + amountCents, 0), 5000);

    const [pending] = (await ana.get('/pending')).items.filter(({ type }) => type === 'payment_confirmation');

    assert.deepEqual([pending.amountCents, pending.resource.id, pending.chargeIds.length, actionsOf(pending)], [5000, payment.id, 2, ['confirm_payment', 'deny_payment']]);

    const { charges: after } = await ana.post(`/payments/${payment.id}/confirm`);

    assert.deepEqual(after.map(({ paidCents }) => paidCents).sort(), [2000, 3000]);

    // Contas de pessoas diferentes são pagamentos diferentes.
    const { charges: [other] } = await ana.post('/charges', { description: 'Bar', participants: [{ amountCents: 1000, personId: who.bia }] }, { key: key(), status: 201 });

    assert.equal((await ana.post('/payments', { amountCents: 1000, chargeIds: [other.id, second] }, { key: key(), status: 422 })).error.code, 'different_people');
    await bia.post('/payments', { amountCents: 1000, chargeIds: [second] }, { key: key(), status: 404 });
  });
});

test('o mesmo pagamento, com a rede falhando depois de gravar, não é contado duas vezes', async () => {
  // A resposta do primeiro pedido se perde: o banco já tem o pagamento, mas o registro da repetição ficou pela metade.
  await world(async ({ ana, carlos, charge, clock, firebase, restartApi, takeSent }) => {
    const id = await charge(10000);
    const once = key();
    const { payment } = await carlos.post(`/charges/${id}/payments`, { amountCents: 2500 }, { key: once, status: 201 });

    takeSent();
    // Apaga o que lembrava da repetição, como se o servidor tivesse caído antes de anotar que terminou.
    Object.keys(firebase.data).filter((root) => root !== 'grupos' && root !== 'plataforma' && root !== 'users').forEach((root) => {
      if (/idempot|mensag|process/i.test(root)) {
        delete firebase.data[root];
      }
    });
    await restartApi();
    clock.now = new Date(clock.now.getTime() + 600000);

    const again = await carlos.post(`/charges/${id}/payments`, { amountCents: 2500 }, { key: once, status: 200 });

    assert.deepEqual([again.changed, again.result, again.payment.id], [false, 'already_done', payment.id]);
    assert.equal((await ana.get('/payments')).items.length, 1);
    assert.deepEqual(takeSent(), [], 'ninguém é avisado de novo');
  });
});

test('contestar: o valor sugerido só vale quando quem cobra aprova, e aprovar exige o valor que ele viu', async () => {
  await world(async ({ ana, carlos, takeSent, who }) => {
    const { split } = await ana.post('/splits', { description: 'Pizza', participants: [{ personId: who.carlos }], totalCents: 12000 }, { key: key(), status: 201 });
    const id = split.participants[0].chargeId;

    takeSent();
    assert.equal((await ana.post(`/charges/${id}/contest`, {}, { status: 403 })).error.code, 'not_your_role');
    assert.equal((await carlos.post(`/charges/${id}/contest`, { amountCents: 6000 }, { status: 409 })).error.code, 'same_amount');
    assert.equal((await carlos.post(`/charges/${id}/contest`, { amountCents: 12001 }, { status: 422 })).limitCents, 12000, 'a parte não passa da conta inteira');

    const contested = await carlos.post(`/charges/${id}/contest`, { amountCents: 5000, reason: 'Eu saí antes' });

    assert.deepEqual([contested.result, contested.charge.status, contested.charge.contest.amountCents, contested.charge.contest.reason, contested.charge.awaitingYou], ['contested', 'contested', 5000, 'Eu saí antes', false]);
    assert.deepEqual(actionsOf(contested.charge), ['accept', 'refuse', 'contest', 'mute_reminders']);
    assert.match(takeSent()[0].message, /Eu saí antes/);

    const { charge: seen } = await ana.get(`/charges/${id}`);
    const approve = seen.actions.find(({ action }) => action === 'approve_value');

    assert.deepEqual([seen.awaitingYou, approve.body], [true, { amountCents: 5000 }]);
    assert.equal((await ana.post(approve.path, { amountCents: 4000 }, { status: 409 })).error.code, 'changed');
    assert.deepEqual([(await ana.post(approve.path, approve.body)).result, (await carlos.get(`/charges/${id}`)).charge.amountCents, (await carlos.get(`/charges/${id}`)).charge.status], ['suggested_amount_approved', 5000, 'accepted']);
    assert.equal((await ana.post(approve.path, approve.body, { status: 409 })).error.code, 'nothing_to_answer');
  });
});

test('responder uma contestação com o valor sugerido é concordar com ela', async () => {
  await world(async ({ ana, carlos, charge }) => {
    const id = await charge(6000, { accepted: false });

    await carlos.post(`/charges/${id}/contest`, { amountCents: 5000 });

    const agreed = await ana.post(`/charges/${id}/propose-value`, { amountCents: 5000 });

    // Quem sugeriu 50 já concordou com 50: não precisa aceitar de novo.
    assert.deepEqual([agreed.result, agreed.changed, agreed.charge.status, agreed.charge.amountCents], ['suggested_amount_approved', true, 'accepted', 5000]);
    assert.deepEqual([(await carlos.get(`/charges/${id}`)).charge.status, (await carlos.get(`/charges/${id}`)).charge.amountCents], ['accepted', 5000]);
  });
});

test('manter o valor, corrigir para menos e pedir um valor maior: cada um com o seu caminho', async () => {
  await world(async ({ ana, carlos, charge }) => {
    const id = await charge(6000, { accepted: false });

    await carlos.post(`/charges/${id}/contest`, { reason: 'Não lembro disso' });

    const kept = await ana.post(`/charges/${id}/keep-value`);

    assert.deepEqual([kept.result, kept.charge.status], ['amount_kept', 'awaiting_acceptance']);

    const corrected = await ana.post(`/charges/${id}/propose-value`, { amountCents: 5200 });

    assert.deepEqual([corrected.result, corrected.charge.amountCents, corrected.charge.status], ['sent_again', 5200, 'awaiting_acceptance'], 'ninguém aceitou ainda: vai um pedido com o valor certo');
    await carlos.post(`/charges/${id}/accept`, { amountCents: 5200 });

    const lowered = await ana.post(`/charges/${id}/propose-value`, { amountCents: 5000 });

    assert.deepEqual([lowered.result, lowered.charge.amountCents, lowered.charge.status], ['amount_lowered', 5000, 'accepted']);

    const raised = await ana.post(`/charges/${id}/propose-value`, { amountCents: 5500, reason: 'Faltou a gorjeta' });

    assert.deepEqual([raised.result, raised.charge.amountCents, raised.charge.amountChange.amountCents], ['amount_increase_requested', 5000, 5500], 'um valor maior nunca passa a valer sem o sim de quem deve');
    assert.equal((await carlos.post(`/charges/${id}/refuse`)).result, 'amount_increase_refused');
    assert.deepEqual([(await carlos.get(`/charges/${id}`)).charge.amountCents, (await carlos.get(`/charges/${id}`)).charge.status], [5000, 'accepted']);
  });
});

test('lembrar, silenciar e combinar um dia para pagar', async () => {
  await world(async ({ ana, carlos, charge, takeSent }) => {
    const id = await charge(6000);
    const reminded = await ana.post(`/charges/${id}/remind`);

    assert.deepEqual([reminded.result, takeSent().length], ['reminded', 1]);

    const early = await ana.post(`/charges/${id}/remind`, {}, { status: 429 });

    assert.deepEqual([early.error.code, early.until > '2026-09-25'], ['too_soon', true]);

    const promised = await carlos.post(`/charges/${id}/promise`, { date: '2026-09-30' });

    assert.deepEqual([promised.result, promised.charge.promisedDate], ['promised', '2026-09-30']);
    assert.deepEqual((await carlos.post(`/charges/${id}/promise`, { date: '2026-09-01' }, { status: 400 })).error.fields, { date: 'too_small' });
    assert.deepEqual([(await carlos.post(`/charges/${id}/mute`)).charge.remindersMuted, (await carlos.post(`/charges/${id}/mute`)).changed], [true, false]);
    assert.equal((await ana.get(`/charges/${id}`)).charge.remindersMuted, null, 'quem cobra não vê que foi silenciado');
    assert.deepEqual([(await carlos.delete(`/charges/${id}/mute`)).result, (await carlos.get(`/charges/${id}`)).charge.remindersMuted], ['unmuted', false]);

    assert.deepEqual(await carlos.get('/reminder-settings'), { daysBefore: 0, muted: false, repeatEveryDays: 0 });
    assert.deepEqual(await carlos.patch('/reminder-settings', { daysBefore: 5 }), { daysBefore: 5, muted: false, repeatEveryDays: 0 });
    assert.deepEqual(await carlos.patch('/reminder-settings', { repeatEveryDays: 7 }), { daysBefore: 5, muted: false, repeatEveryDays: 7 });
    assert.deepEqual((await carlos.patch('/reminder-settings', { daysBefore: 16 }, { status: 400 })).error.fields, { daysBefore: 'too_big' });
    assert.deepEqual((await carlos.patch('/reminder-settings', {}, { status: 400 })).error.fields, { body: 'required' });
    assert.equal((await ana.get('/reminder-settings')).daysBefore, 0);
  });
});

test('acertar em parcelas: um propõe, o outro concorda, e o total não muda', async () => {
  await world(async ({ ana, carlos, charge }) => {
    const id = await charge(10000);
    const { installments } = await carlos.post(`/charges/${id}/payment-plan/preview`, { count: 3 });

    assert.deepEqual(installments.map(({ amountCents }) => amountCents), [3334, 3333, 3333]);

    const proposed = await carlos.post(`/charges/${id}/payment-plan`, { count: 3 });

    assert.deepEqual([proposed.result, proposed.charge.paymentPlanProposal.byYou, proposed.charge.awaitingYou], ['payment_plan_proposed', true, false]);
    assert.ok(actionsOf(proposed.charge).includes('withdraw_payment_plan'));

    const { charge: seen } = await ana.get(`/charges/${id}`);
    const accept = seen.actions.find(({ action }) => action === 'accept_payment_plan');

    assert.deepEqual([seen.awaitingYou, accept.body.proposalId], [true, seen.paymentPlanProposal.id]);
    assert.equal((await carlos.post(accept.path, accept.body, { status: 403 })).error.code, 'not_your_role', 'quem propôs não aceita a própria proposta');
    assert.equal((await ana.post(accept.path, { proposalId: `ppl_${'x'.repeat(22)}` }, { status: 409 })).error.code, 'changed');

    const agreed = await ana.post(accept.path, accept.body);

    assert.deepEqual([agreed.result, agreed.charge.amountCents, agreed.charge.paymentPlan.currentNumber, agreed.charge.paymentPlan.installments.map(({ amountCents }) => amountCents)], ['payment_plan_accepted', 10000, 1, [3334, 3333, 3333]]);

    const paid = await carlos.post(`/charges/${id}/payments`, {}, { key: key(), status: 201 });

    assert.equal(paid.payment.amountCents, 3334, 'sem valor, vale a parcela da vez');
  });
});

test('parcelar o que não pode ser parcelado diz o motivo', async () => {
  await world(async ({ ana, carlos, charge, who }) => {
    const waiting = await charge(10000, { accepted: false });
    const why = async (panel, id) => (await panel.post(`/charges/${id}/payment-plan`, { count: 2 }, { status: 409 })).reason;

    assert.equal(await why(carlos, waiting), 'awaiting_acceptance');
    await carlos.post(`/charges/${waiting}/refuse`);
    assert.equal(await why(carlos, waiting), 'charge_closed');

    const { items: [card] } = await ana.get('/cards');
    const { split } = await ana.post('/splits', { description: 'Tênis', participants: [{ personId: who.carlos }], payment: { cardId: card.id, method: 'card' }, totalCents: 20000 }, { key: key(), status: 201 });
    const { chargeId } = split.participants[0];

    await carlos.post(`/charges/${chargeId}/accept`, { amountCents: 10000 });

    const blocked = await carlos.post(`/charges/${chargeId}/payment-plan`, { count: 2 }, { status: 409 });

    assert.deepEqual([blocked.error.code, blocked.reason, blocked.closingDate], ['installments_not_allowed', 'invoice_open', '2026-10-03']);
    assert.deepEqual((await carlos.post(`/charges/${chargeId}/payment-plan`, { count: 1 }, { status: 400 })).error.fields, { count: 'too_small' });
    await ana.post(`/charges/${chargeId}/payment-plan/cancel`, {}, { status: 409 });
  });
});

test('juntar as contas dos dois lados: só com o sim dos dois, e cada conta guarda quanto foi compensado', async () => {
  await world(async ({ ana, bia, carlos, charge, takeSent, who }) => {
    const hers = await charge(10000, { description: 'Hotel' });
    const anaForCarlos = (await carlos.get('/friends')).items[0].id;
    const { charges: [{ id: his }] } = await carlos.post('/charges', { description: 'Gasolina', participants: [{ amountCents: 4000, personId: anaForCarlos }] }, { key: key(), status: 201 });

    assert.equal((await ana.get(`/settlements/preview?personId=${who.carlos}`, { status: 409 })).error.code, 'nothing_to_settle', 'o que ninguém aceitou não entra na conta');
    await ana.post(`/charges/${his}/accept`, { amountCents: 4000 });
    takeSent();

    const { preview } = await ana.get(`/settlements/preview?personId=${who.carlos}`);

    assert.deepEqual([preview.toPayCents, preview.toReceiveCents, preview.offsetCents, preview.restCents, preview.restPaidBy], [4000, 10000, 4000, 6000, 'other']);
    assert.deepEqual([preview.youOwe.map(({ title }) => title), preview.theyOwe.map(({ title }) => title)], [['Gasolina'], ['Hotel']]);
    assert.equal((await ana.post('/settlements', { offsetCents: 3999, personId: who.carlos }, { status: 409 })).error.code, 'changed');
    assert.equal((await ana.post('/settlements', { offsetCents: 1, personId: who.bia }, { status: 409 })).error.code, 'nothing_to_settle');

    const sent = await ana.post('/settlements', { offsetCents: 4000, personId: who.carlos }, { status: 201 });

    assert.deepEqual([sent.result, sent.settlement.status, sent.settlement.direction, actionsOf(sent.settlement)], ['settlement_proposed', 'proposed', 'sent', ['cancel_settlement']]);
    assert.deepEqual([(await ana.get(`/charges/${hers}`)).charge.remainingCents, takeSent().length], [10000, 1], 'uma proposta não muda nada');
    assert.equal((await ana.post(`/settlements/${sent.settlement.id}/accept`, {}, { status: 403 })).error.code, 'not_your_role');
    await bia.get(`/settlements/${sent.settlement.id}`, { status: 404 });

    const theirs = await carlos.post('/settlements', { offsetCents: 4000, personId: anaForCarlos }, { status: 409 });

    assert.deepEqual([theirs.error.code, theirs.settlement.direction], ['proposal_open', 'received']);

    const settled = await carlos.post(`/settlements/${sent.settlement.id}/accept`);

    assert.deepEqual([settled.result, settled.settlement.status], ['settlement_accepted', 'accepted']);
    assert.equal((await carlos.post(`/settlements/${sent.settlement.id}/accept`)).changed, false);

    const [after, other] = [(await ana.get(`/charges/${hers}`)).charge, (await ana.get(`/charges/${his}`)).charge];

    assert.deepEqual([after.paidCents, after.remainingCents, other.status, other.amountCents], [4000, 6000, 'paid', 4000], 'as contas originais continuam lá, com o valor que tinham');
    assert.ok(after.history.some(({ type }) => type === 'netted'));
    assert.deepEqual((await ana.get('/payments')).items.map(({ amountCents, netted }) => [amountCents, netted]), [[4000, true], [4000, true]]);
  });
});

test('recusar ou desistir de juntar as contas não muda nada', async () => {
  await world(async ({ ana, carlos, charge, who }) => {
    await charge(10000);

    const anaForCarlos = (await carlos.get('/friends')).items[0].id;

    await carlos.post('/debts', { amountCents: 100, description: 'Bala', personId: anaForCarlos }, { key: key(), status: 201 });

    const { charges: [{ id: his }] } = await carlos.post('/charges', { description: 'Gasolina', participants: [{ amountCents: 4000, personId: anaForCarlos }] }, { key: key(), status: 201 });

    await ana.post(`/charges/${his}/accept`, { amountCents: 4000 });

    for (const [panel, answer, result, status] of [[carlos, 'decline', 'settlement_declined', 'declined'], [ana, 'cancel', 'settlement_cancelled', 'cancelled']]) {
      const { settlement } = await ana.post('/settlements', { offsetCents: 4000, personId: who.carlos }, { status: 201 });
      const done = await panel.post(`/settlements/${settlement.id}/${answer}`);

      assert.deepEqual([done.changed, done.result, done.settlement.status, (await panel.post(`/settlements/${settlement.id}/${answer}`)).changed], [true, result, status, false]);
    }

    assert.equal((await ana.get('/charges/summary')).toReceive.amountCents, 10100);
    assert.deepEqual((await ana.get('/settlements')).items.map(({ status }) => status).sort(), ['cancelled', 'declined']);
    assert.equal((await ana.get('/settlements?status=declined')).items.length, 1);
  });
});

test('cancelar uma cobrança: some das contas dos dois, continua no histórico, e repetir não é um erro', async () => {
  await world(async ({ ana, carlos, charge }) => {
    const id = await charge(5000);

    assert.equal((await carlos.post(`/charges/${id}/cancel`, {}, { status: 403 })).error.code, 'not_your_role');
    assert.deepEqual([(await ana.post(`/charges/${id}/cancel`)).result, (await ana.post(`/charges/${id}/cancel`)).result], ['cancelled', 'already_cancelled']);
    assert.equal((await carlos.post(`/charges/${id}/payments`, {}, { key: key(), status: 409 })).error.code, 'charge_cancelled');
    assert.deepEqual([(await carlos.get('/charges/summary')).toPay.amountCents, (await carlos.get('/charges?status=cancelled')).items.length], [0, 1]);
    assert.deepEqual((await carlos.get(`/charges/${id}`)).charge.actions, []);
  });
});

test('filtros e páginas: nada se repete nem some, mesmo com cobranças novas chegando no meio', async () => {
  await world(async ({ ana, charge, clock, who }) => {
    const ids = [];

    for (let turn = 0; turn < 5; turn += 1) {
      clock.now = new Date(clock.now.getTime() + 60000);
      ids.push(await charge(1000 * (turn + 1), { accepted: turn < 2, description: `Conta ${turn}` }));
    }

    const first = await ana.get('/charges?limit=2');

    assert.deepEqual(first.items.map(({ title }) => title), ['Conta 4', 'Conta 3']);
    clock.now = new Date(clock.now.getTime() + 60000);
    await charge(99, { description: 'Nova' });

    const second = await ana.get(`/charges?limit=2&cursor=${first.nextCursor}`);
    const third = await ana.get(`/charges?limit=2&cursor=${second.nextCursor}`);

    assert.deepEqual([...second.items, ...third.items].map(({ title }) => title), ['Conta 2', 'Conta 1', 'Conta 0']);
    assert.equal(third.nextCursor, null);
    assert.equal((await ana.get('/charges?status=accepted')).items.length, 3);
    assert.equal((await ana.get('/charges?status=accepted,awaiting_acceptance&role=creditor')).items.length, 6);
    assert.equal((await ana.get('/charges?role=debtor')).items.length, 0);
    assert.equal((await ana.get(`/charges?personId=${who.bia}`)).items.length, 0);
    assert.equal((await ana.get('/charges?from=2026-09-26')).items.length, 0);
    assert.equal((await ana.get('/charges?from=2026-09-25&to=2026-09-25&dateField=created')).items.length, 6);

    for (const [query, field] of [['cursor=lixo', 'cursor'], ['limit=0', 'limit'], ['limit=1000', 'limit'], ['status=pago', 'status'], ['personId=222222', 'personId'], ['from=25/09/2026', 'from']]) {
      assert.ok((await ana.get(`/charges?${query}`, { status: 400 })).error.fields[field], query);
    }
  });
});

test('cada pessoa só mexe nas próprias contas: o identificador de outra não abre nada', async () => {
  await world(async ({ ana, bia, carlos, charge }) => {
    const id = await charge(5000);
    const { payment } = await carlos.post(`/charges/${id}/payments`, {}, { key: key(), status: 201 });

    for (const [method, path, body] of [
      ['get', `/charges/${id}`], ['post', `/charges/${id}/accept`, { amountCents: 5000 }], ['post', `/charges/${id}/refuse`], ['post', `/charges/${id}/contest`], ['post', `/charges/${id}/cancel`], ['post', `/charges/${id}/remind`],
      ['post', `/charges/${id}/mute`], ['get', `/charges/${id}/redistribution`], ['post', `/charges/${id}/payment-plan`, { count: 2 }], ['get', `/payments/${payment.id}`], ['post', `/payments/${payment.id}/confirm`], ['post', `/payments/${payment.id}/deny`],
    ]) {
      const { error } = method === 'get' ? await bia.get(path, { status: 404 }) : await bia.post(path, body, { status: 404 });

      assert.equal(error.code, 'not_found', path);
    }

    await bia.post(`/charges/${id}/payments`, {}, { key: key(), status: 404 });
    assert.equal((await ana.get(`/charges/${id}`)).charge.status, 'payment_reported');
  });
});
