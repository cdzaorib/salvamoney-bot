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

// Os três painéis abertos: Ana é amiga de Carlos e de Bia. `who` são eles, como a Ana os vê.
const world = (work, { harness = {}, users = { ana, bia, carlos } } = {}) => withApi(async (api) => {
  const panels = await openPanels(api, users);
  const who = Object.fromEntries((await panels.ana.get('/friends')).items.map(({ id, name }) => [name.toLowerCase(), id]));

  await work({ ...api, ...panels, who });
}, { harness: { seed: friendsSeed(), ...harness } });
const chargeOf = async (panel, title) => (await panel.get('/charges')).items.find((charge) => !title || charge.title.startsWith(title));
const expensesOf = (userValue, user) => Object.values(userValue(user, 'gastos') || {}).flatMap((month) => Object.values(month || {})).filter(Boolean);
const statusOf = ({ participants }) => Object.fromEntries(participants.map(({ person, status }) => [person.name, status]));

test('dividir pelo painel: a prévia não grava nada e mostra os mesmos valores que são enviados depois', async () => {
  await world(async ({ ana, carlos, takeSent, userValue, who }) => {
    const body = { description: 'Pizza', participants: [{ personId: who.carlos }, { personId: who.bia }], totalCents: 10000 };
    const { preview } = await ana.post('/splits/preview', body);

    assert.deepEqual([preview.yourShareCents, preview.toReceiveCents, preview.participants.map(({ amountCents }) => amountCents)], [3334, 6666, [3333, 3333]]);
    assert.deepEqual([takeSent(), (await ana.get('/splits')).items, expensesOf(userValue, USERS.ana)], [[], [], []]);

    const created = await ana.post('/splits', body, { key: key(), status: 201 });

    assert.deepEqual([created.changed, created.result, created.notified], [true, 'created', true]);
    assert.deepEqual(created.split.ledger, { awaitingAnswerCents: 6666, receivedCents: 0, returnedCents: 0, toReceiveCents: 0, totalCents: 10000, yoursCents: 3334 });
    assert.deepEqual(statusOf(created.split), { Bia: 'awaiting_acceptance', Carlos: 'awaiting_acceptance' });
    assert.equal(takeSent().length, 2);
    assert.deepEqual(expensesOf(userValue, USERS.ana).map(({ value, valorBruto }) => [value, valorBruto]), [[33.34, 100]]);
    assert.deepEqual(expensesOf(userValue, USERS.carlos), [], 'quem ainda não aceitou não tem gasto nenhum');

    const mine = await chargeOf(carlos);

    assert.deepEqual([mine.role, mine.title, mine.amountCents, mine.toAcceptCents, mine.awaitingYou, mine.purchase], ['debtor', 'Pizza', 3333, 3333, true, { amountCents: 10000, people: 3, splitId: null }]);
    assert.deepEqual((await ana.get(`/splits/${created.split.id}`)).split, { ...(await ana.get('/splits')).items[0], charges: created.split.charges });
    await carlos.get(`/splits/${created.split.id}`, { status: 404 });
  });
});

test('o mesmo pedido enviado de novo não cria outra divisão, nem com o servidor reiniciado no meio', async () => {
  await world(async ({ ana, restartApi, takeSent, who }) => {
    const body = { description: 'Mercado', participants: [{ personId: who.carlos }], payment: { method: 'pix' }, totalCents: 5000 };
    const once = key();
    const first = await ana.post('/splits', body, { key: once, status: 201 });

    takeSent();

    const second = await ana.post('/splits', body, { key: once, status: 200 });

    assert.deepEqual([second.changed, second.result, second.split.id], [false, 'already_done', first.split.id]);
    await restartApi();
    assert.equal((await ana.post('/splits', body, { key: once, status: 200 })).split.id, first.split.id);
    assert.equal((await ana.get('/splits')).items.length, 1);
    assert.deepEqual(takeSent(), []);
    assert.equal((await ana.post('/splits', { ...body, totalCents: 9000 }, { key: once, status: 409 })).error.code, 'idempotency_conflict');
    assert.equal((await ana.post('/splits', body, { status: 400 })).error.code, 'idempotency_key_required');
    assert.deepEqual((await ana.post('/splits', body, { key: 'curta', status: 400 })).error.fields, { 'Idempotency-Key': 'invalid' });
    // Uma chave nova é outra conta: dois lanches iguais no mesmo dia são duas divisões.
    assert.notEqual((await ana.post('/splits', body, { key: key(), status: 201 })).split.id, first.split.id);
  });
});

test('partes diferentes: valores, porcentagens, a própria parte e quem não está no aplicativo, sem perder centavo', async () => {
  await world(async ({ ana, who }) => {
    const preview = async (extra) => {
      const { preview: json } = await ana.post('/splits/preview', { description: 'Conta', totalCents: 10000, ...extra });

      assert.equal(json.yourShareCents + json.outsiders.amountCents + json.toReceiveCents, json.totalCents);

      return [json.yourShareCents, ...json.participants.map(({ amountCents }) => amountCents), json.outsiders.amountCents];
    };
    const [c, b] = [who.carlos, who.bia];

    assert.deepEqual(await preview({ participants: [{ amountCents: 2550, personId: c }, { personId: b }] }), [3725, 2550, 3725, 0]);
    assert.deepEqual(await preview({ participants: [{ percent: 33.3, personId: c }, { percent: 10, personId: b }] }), [5670, 3330, 1000, 0]);
    assert.deepEqual(await preview({ myShare: { amountCents: 1000 }, participants: [{ personId: c }, { personId: b }] }), [1000, 4500, 4500, 0]);
    assert.deepEqual(await preview({ includeMe: false, participants: [{ personId: c }, { personId: b }] }), [0, 5000, 5000, 0]);
    assert.deepEqual(await preview({ outsiders: 2, participants: [{ personId: c }] }), [2500, 2500, 5000]);
    assert.deepEqual(await preview({ participants: [{ personId: c }, { personId: b }], totalCents: 1000 }), [334, 333, 333, 0]);
  });
});

test('um pedido errado volta com o campo e o motivo, e nada é criado', async () => {
  await world(async ({ ana, who }) => {
    const base = { description: 'Conta', participants: [{ personId: who.carlos }], totalCents: 10000 };
    const fields = async (extra) => (await ana.post('/splits/preview', { ...base, ...extra }, { status: 400 })).error.fields;
    const shares = async (extra) => {
      const { error, reason, sumCents } = await ana.post('/splits/preview', { ...base, ...extra }, { status: 422 });

      assert.equal(error.code, 'invalid_shares');

      return [reason, sumCents];
    };

    assert.deepEqual(await fields({ totalCents: 100.5 }), { totalCents: 'invalid' }, 'só centavos inteiros');
    assert.deepEqual(await fields({ totalCents: '100,00' }), { totalCents: 'invalid' });
    assert.deepEqual(await fields({ totalCents: 0 }), { totalCents: 'too_small' });
    assert.deepEqual(await fields({ totalCents: 10_000_000_01 }), { totalCents: 'too_big' });
    assert.deepEqual(await fields({ amount: 100 }), { amount: 'unknown' });
    assert.deepEqual(await fields({ date: '2026-02-30', totalCents: -1 }), { date: 'invalid', totalCents: 'too_small' }, 'tudo o que está errado volta de uma vez');
    assert.deepEqual(await fields({ date: '2026-12-01' }), { date: 'too_big' }, 'uma compra não é no futuro');
    assert.deepEqual(await fields({ description: null, totalCents: null }), { description: 'required', totalCents: 'required' });
    assert.deepEqual(await fields({ description: 'veja https://golpe.example' }), { description: 'invalid' });
    assert.deepEqual(await fields({ participants: [] }), { participants: 'too_small' });
    assert.deepEqual(await fields({ participants: [{ personId: '222222' }] }), { 'participants[0].personId': 'invalid' });
    assert.deepEqual(await fields({ participants: [{ personId: who.carlos }, { personId: who.carlos }] }), { 'participants[1].personId': 'duplicate' });
    assert.deepEqual(await fields({ participants: [{ amountCents: 1, percent: 1, personId: who.carlos }] }), { 'participants[0].percent': 'only_one' });
    assert.deepEqual(await fields({ participants: [{ personId: `per_${'x'.repeat(22)}` }] }), { 'participants[0].personId': 'not_found' });
    assert.deepEqual(await fields({ includeMe: false, myShare: { amountCents: 10 } }), { myShare: 'not_allowed' });
    assert.deepEqual(await fields({ payment: { cardId: 'c_nubank', method: 'pix' } }), { 'payment.cardId': 'not_allowed' });
    assert.deepEqual(await fields({ payment: { cardId: 'c_de_outra_pessoa', method: 'card' } }), { 'payment.cardId': 'not_found' });
    assert.deepEqual(await fields({ installments: 3, payment: { method: 'pix' } }), { installments: 'not_allowed' });
    assert.deepEqual(await fields({ installments: 3, payment: { method: 'card' }, repeat: { dayOfMonth: 5 } }), { repeat: 'not_allowed' });
    assert.deepEqual(await shares({ participants: [{ amountCents: 10001, personId: who.carlos }] }), ['over_total', 10001]);
    assert.deepEqual(await shares({ includeMe: false, participants: [{ amountCents: 4000, personId: who.carlos }] }), ['under_total', 4000]);
    assert.equal((await shares({ participants: [{ amountCents: 5, personId: who.carlos }], installments: 12, payment: { method: 'card' } }))[0], 'installment_too_small');
    assert.deepEqual((await ana.get('/splits')).items, []);
  });
});

test('só se divide com quem é amigo agora', async () => {
  await world(async ({ ana, carlos, who }) => {
    const body = { description: 'Conta', participants: [{ personId: who.carlos }], totalCents: 10000 };

    await ana.post('/splits', body, { key: key(), status: 201 });
    await ana.delete(`/friends/${who.carlos}`);

    const refused = await ana.post('/splits', body, { key: key(), status: 409 });

    assert.deepEqual([refused.error.code, refused.people.map(({ name }) => name)], ['not_friends', ['Carlos']]);
    assert.equal((await ana.post('/debts', { amountCents: 100, description: 'Café', personId: who.carlos }, { key: key(), status: 409 })).error.code, 'not_friends');
    assert.equal((await carlos.get('/charges')).items.length, 1);
  });
});

test('cartão parcelado: dá para aceitar antes da fatura fechar, e cada parcela tem a sua fatura', async () => {
  await world(async (api) => {
    const { ana, carlos, clock, userValue, who } = api;
    const { items: cards } = await ana.get('/cards');

    assert.deepEqual(cards.map(({ closingDay, dueDay, isDefault, name }) => [name, closingDay, dueDay, isDefault]), [['Nubank', 3, 10, true], ['Inter', 20, 28, false]]);
    assert.deepEqual((await carlos.get('/cards')).items, [], 'o cartão é de quem cadastrou');

    const { split } = await ana.post('/splits', {
      description: 'Passagem', installments: 3, participants: [{ personId: who.carlos }], payment: { cardId: cards[0].id, method: 'card' }, totalCents: 60000,
    }, { key: key(), status: 201 });

    assert.deepEqual([split.installments, split.participants[0].amountCents, split.paymentMethod], [{ count: 3, mode: 'per_installment' }, 30000, 'card']);

    const asked = await chargeOf(carlos);

    assert.deepEqual([asked.status, asked.toAcceptCents, asked.installments.map(({ amountCents, dueDate, invoice }) => [amountCents, dueDate, invoice.closingDate, invoice.status])], ['awaiting_acceptance', 30000, [
      [10000, '2026-10-10', '2026-10-03', 'open'], [10000, '2026-11-10', '2026-11-03', 'open'], [10000, '2026-12-10', '2026-12-03', 'open'],
    ]]);

    const { charge } = await carlos.post(`/charges/${asked.id}/accept`, { amountCents: 30000 });

    assert.deepEqual([charge.status, charge.acceptance, charge.dueNowCents, charge.nextDueDate], ['awaiting_invoice', 'accepted', 0, '2026-10-10']);
    assert.equal(expensesOf(userValue, USERS.carlos).length, 3, 'os gastos dele nascem com o aceite, um por parcela');

    // No banco, o id do gasto de quem deve leva o código interno da conta. Na API ele é outro, e não muda.
    const { items } = await carlos.get('/expenses?month=2026-10');

    assert.match(items[0].id, /^exp_[\w-]{22}$/);
    assert.deepEqual((await carlos.get('/expenses?month=2026-10')).items, items);
    assert.equal((await ana.get('/charges/summary')).toReceive.amountCents, 0, 'fatura aberta não é dinheiro a receber agora');
    assert.equal((await ana.get('/charges/summary')).laterToReceive.amountCents, 30000);
    clock.now = new Date('2026-10-04T15:00:00.000Z');
    assert.deepEqual([(await chargeOf(carlos)).status, (await chargeOf(carlos)).dueNowCents], ['accepted', 10000]);
    assert.equal((await ana.get('/charges/summary')).toReceive.amountCents, 10000);
    // Pagar só a parcela da vez deixa as outras como estavam.
    const [first] = (await chargeOf(carlos)).installments;
    const paid = await ana.post(`/charges/${asked.id}/payments`, { installmentId: first.id }, { key: key(), status: 201 });

    assert.deepEqual([paid.result, paid.payment.amountCents, paid.charges[0].installments.map(({ payment }) => payment)], ['payment_recorded', 10000, ['paid', 'open', 'open']]);
  });
});

test('dividir um gasto que já estava anotado: ele vira a parte da pessoa, e só pode ser dividido uma vez', async () => {
  await world(async ({ ana, call, say, userValue, who }) => {
    await say(USERS.ana, 'gastei 80 no mercado no cartão nubank');

    const { items: [expense] } = (await call('/expenses', { token: ana.token })).json;
    const body = { expense: { id: expense.id, month: '2026-09' }, participants: [{ personId: who.carlos }] };
    const { preview } = await ana.post('/splits/preview', body);

    assert.deepEqual([preview.totalCents, preview.yourShareCents, preview.date, preview.paymentMethod, preview.cardId], [8000, 4000, '2026-09-25', 'card', 'c_nubank']);

    const stale = await ana.post('/splits', { ...body, totalCents: 7000 }, { key: key(), status: 409 });

    assert.deepEqual([stale.error.code, stale.totalCents], ['changed', 8000], 'o gasto mudou depois que a tela foi aberta');
    assert.deepEqual((await ana.post('/splits/preview', { ...body, date: '2026-09-01' }, { status: 400 })).error.fields, { date: 'not_allowed' });
    await ana.post('/splits', body, { key: key(), status: 201 });
    assert.deepEqual(expensesOf(userValue, USERS.ana).map(({ value, valorBruto }) => [value, valorBruto]), [[40, 80]], 'um gasto só, agora com a parte da Ana');
    assert.equal((await ana.post('/splits', body, { key: key(), status: 409 })).error.code, 'expense_unavailable');
    await ana.post('/splits/preview', { ...body, expense: { id: `exp_${'x'.repeat(22)}`, month: '2026-09' } }, { status: 409 });
    assert.deepEqual((await ana.post('/splits/preview', { ...body, expense: { id: 'nao-existe', month: '2026-09' } }, { status: 400 })).error.fields, { 'expense.id': 'invalid' });
  });
});

test('cobrar sem dividir e anotar uma dívida: nada entra nos gastos de quem cobra, e a dívida já nasce aceita', async () => {
  await world(async ({ ana, carlos, takeSent, userValue, who }) => {
    const once = key();
    const body = { description: 'Uber', participants: [{ amountCents: 4000, personId: who.carlos }, { amountCents: 1500, personId: who.bia }] };
    const created = await ana.post('/charges', body, { key: once, status: 201 });

    assert.deepEqual([created.result, created.charges.map(({ amountCents, kind, purchase, status }) => [kind, amountCents, purchase, status])], ['created', [['charge', 4000, null, 'awaiting_acceptance'], ['charge', 1500, null, 'awaiting_acceptance']]]);
    assert.deepEqual(expensesOf(userValue, USERS.ana), []);
    assert.equal(takeSent().length, 2);
    assert.equal((await ana.post('/charges', body, { key: once, status: 200 })).charges.length, 2);
    assert.deepEqual((await ana.get('/splits')).items, [], 'uma cobrança não é uma conta dividida');

    const anaForCarlos = (await carlos.get('/friends')).items[0].id;
    const debt = await carlos.post('/debts', { amountCents: 2500, description: 'Café', personId: anaForCarlos }, { key: key(), status: 201 });

    assert.deepEqual([debt.charge.kind, debt.charge.role, debt.charge.status, debt.charge.person.name], ['debt', 'debtor', 'accepted', 'Ana']);
    assert.equal((await ana.get('/charges/summary')).toReceive.amountCents, 2500);
    assert.equal(takeSent().length, 1);

    // Com o dia em que pretende pagar: vai no mesmo aviso e aparece na cobrança.
    const late = { amountCents: 900, description: 'Pão', personId: anaForCarlos };

    assert.deepEqual((await carlos.post('/debts', { ...late, promisedDate: '2026-09-24' }, { key: key(), status: 400 })).error.fields, { promisedDate: 'too_small' });

    const promised = await carlos.post('/debts', { ...late, promisedDate: '2026-10-05' }, { key: key(), status: 201 });

    assert.deepEqual([promised.charge.promisedDate, promised.charge.history.map(({ type }) => type)], ['2026-10-05', ['debt_recorded', 'payment_promised']]);
    assert.match(takeSent().map(({ message }) => message).join('\n'), /Disse que paga em 05\/10/);
  });
});

test('o cenário completo: R$ 100 entre três, um aceita, outro recusa, pagamentos em parte, avisos repetidos e reinício', async () => {
  await world(async ({ ana, bia, carlos, restartApi, say, takeSent, userValue, who }) => {
    const { split } = await ana.post('/splits', { description: 'Jantar', participants: [{ personId: who.carlos }, { personId: who.bia }], payment: { method: 'pix' }, totalCents: 10000 }, { key: key(), status: 201 });
    const ledger = async () => {
      const { ledger: found } = (await ana.get(`/splits/${split.id}`)).split;

      assert.equal(found.yoursCents + found.awaitingAnswerCents + found.toReceiveCents + found.receivedCents, 10000);

      return [found.yoursCents, found.awaitingAnswerCents, found.toReceiveCents, found.receivedCents];
    };
    const mine = await chargeOf(carlos);

    assert.deepEqual(await ledger(), [3334, 6666, 0, 0]);

    // Carlos aceita duas vezes: no painel e, com a mesma mensagem chegando de novo, no WhatsApp.
    await carlos.post(`/charges/${mine.id}/accept`, { amountCents: 3333 });
    assert.deepEqual([(await carlos.post(`/charges/${mine.id}/accept`, { amountCents: 3333 })).result, (await carlos.post(`/charges/${mine.id}/accept`, { amountCents: 3333 })).changed], ['already_accepted', false]);
    await restartApi();
    await say(USERS.bia, '2', { messageId: 'recusa-da-bia' });
    await say(USERS.bia, '2', { messageId: 'recusa-da-bia' });
    assert.deepEqual(await ledger(), [6667, 0, 3333, 0], 'a parte recusada volta para quem pagou');
    assert.equal((await chargeOf(bia)).status, 'refused');
    assert.deepEqual([expensesOf(userValue, USERS.carlos).length, expensesOf(userValue, USERS.bia).length, expensesOf(userValue, USERS.ana).length], [1, 0, 1]);

    // Ana precisa decidir o que fazer com a parte recusada. Ela assume.
    const refused = split.participants.find(({ person }) => person.name === 'Bia').chargeId;

    assert.deepEqual((await ana.get(`/charges/${refused}`)).charge.refusal.needsDecision, true);
    assert.equal((await ana.post(`/charges/${refused}/absorb`)).result, 'absorbed');
    assert.equal((await ana.post(`/charges/${refused}/absorb`, {}, { status: 409 })).error.code, 'nothing_to_answer');

    // Dois pagamentos em parte, cada um pedido duas vezes, com um reinício no meio.
    takeSent();

    for (const [amountCents, expected] of [[1000, [6667, 0, 2333, 1000]], [2333, [6667, 0, 0, 3333]]]) {
      const once = key();
      const { payment } = await carlos.post(`/charges/${mine.id}/payments`, { amountCents }, { key: once, status: 201 });

      assert.equal(payment.status, 'reported');
      await restartApi();
      assert.equal((await carlos.post(`/charges/${mine.id}/payments`, { amountCents }, { key: once, status: 200 })).payment.id, payment.id);
      assert.equal((await ana.post(`/payments/${payment.id}/confirm`)).result, 'payment_confirmed');
      assert.equal((await ana.post(`/payments/${payment.id}/confirm`)).result, 'already_confirmed');
      assert.deepEqual(await ledger(), expected);
    }

    assert.equal((await chargeOf(carlos)).status, 'paid');
    assert.equal(takeSent().length, 4, 'um aviso de cada pagamento e um de cada confirmação');
    assert.deepEqual([(await ana.get('/payments')).items.length, (await carlos.get('/payments')).items.length], [2, 2]);
    assert.deepEqual(expensesOf(userValue, USERS.ana).map(({ value }) => value), [66.67], 'receber o que é da divisão não é receita nem outro gasto');
    assert.equal(userValue(USERS.ana, 'receitas') || null, null);
    assert.deepEqual((await ana.get('/pending')).items, []);
  });
});

test('dividir de novo a parte recusada: só vale o plano que a pessoa viu, e quem ficou precisa aceitar o valor maior', async () => {
  await world(async ({ ana, bia, carlos, who }) => {
    const { split } = await ana.post('/splits', { description: 'Casa', participants: [{ personId: who.carlos }, { personId: who.bia }], totalCents: 9000 }, { key: key(), status: 201 });
    const refused = split.participants.find(({ person }) => person.name === 'Bia').chargeId;
    const mine = await chargeOf(carlos);

    await carlos.post(`/charges/${mine.id}/accept`, { amountCents: 3000 });
    assert.equal((await ana.get(`/charges/${refused}/redistribution`, { status: 409 })).error.code, 'nothing_to_answer');
    await bia.post(`/charges/${(await chargeOf(bia)).id}/refuse`, { reason: 'Não fui' });
    assert.deepEqual((await ana.get(`/charges/${refused}`)).charge.refusal, { at: '2026-09-25T15:00:00.000Z', needsDecision: true, reason: 'Não fui', resolution: null });

    const { redistribution } = await ana.get(`/charges/${refused}/redistribution`);

    assert.deepEqual([redistribution.refusedCents, redistribution.yourAddedCents, redistribution.others.map(({ addedCents, fromCents, toCents }) => [fromCents, toCents, addedCents])], [3000, 1500, [[3000, 4500, 1500]]]);
    assert.equal((await ana.post(`/charges/${refused}/redistribute`, { planId: 'outro-plano' }, { status: 409 })).error.code, 'changed');
    assert.equal((await ana.post(`/charges/${refused}/redistribute`, { planId: redistribution.planId })).charge.refusal.resolution, 'redistributed');

    const raised = await chargeOf(carlos);

    assert.deepEqual([raised.amountCents, raised.amountChange.amountCents, raised.amountChange.source, raised.toAcceptCents, raised.awaitingYou], [3000, 4500, 'redistribution', 4500, true], 'o valor antigo vale até ele aceitar o novo');
    assert.equal((await carlos.post(`/charges/${mine.id}/accept`, { amountCents: 3000 }, { status: 409 })).error.code, 'changed');
    assert.deepEqual([(await carlos.post(`/charges/${mine.id}/accept`, { amountCents: 4500 })).result, (await chargeOf(carlos)).amountCents], ['amount_increase_accepted', 4500]);
  });
});

test('contas de todo mês: nunca são enviadas sozinhas, e o mesmo mês não sai duas vezes', async () => {
  await world(async (api) => {
    const { ana, carlos, clock, takeSent, who } = api;
    const created = await ana.post('/splits', {
      date: '2026-09-05', description: 'Aluguel', participants: [{ personId: who.carlos }], payment: { method: 'pix' }, repeat: { dayOfMonth: 5 }, totalCents: 200000,
    }, { key: key(), status: 201 });

    assert.deepEqual([created.result, created.recurring.month, created.recurring.nextDate, created.recurring.isDue, created.recurring.participants[0].amountCents], ['created', '2026-10', '2026-10-05', false, 100000]);
    assert.deepEqual(created.recurring.actions.map(({ action }) => action), ['change', 'stop']);

    const path = `/recurring-splits/${created.recurring.id}`;

    assert.equal((await ana.post(`${path}/send`, { month: '2026-10', totalCents: 200000 }, { status: 409 })).error.code, 'not_due');
    assert.deepEqual((await ana.patch(path, {}, { status: 400 })).error.fields, { body: 'required' });
    assert.deepEqual([(await ana.patch(path, { totalCents: 220000 })).recurring.participants[0].amountCents, (await ana.patch(path, { dayOfMonth: 6 })).recurring.nextDate], [110000, '2026-10-06']);
    takeSent();
    clock.now = new Date('2026-10-06T15:00:00.000Z');
    assert.deepEqual([takeSent(), (await carlos.get('/charges')).items.length], [[], 1], 'chegar o dia não cobra ninguém');

    const due = (await ana.get(path)).recurring;
    const send = due.actions.find(({ action }) => action === 'send');

    assert.equal(due.isDue, true);

    const sent = await ana.post(send.path, { ...send.body, totalCents: 230000 }, { status: 200 });

    assert.deepEqual([sent.changed, sent.result, sent.split.totalCents, sent.charges.map(({ amountCents }) => amountCents), sent.recurring.month], [true, 'sent', 230000, [115000], '2026-11']);
    assert.equal((await ana.post(send.path, send.body)).changed, false, 'outubro já foi');
    assert.equal((await carlos.get('/charges')).items.length, 2);
    assert.equal((await ana.get(path)).recurring.totalCents, 230000, 'o total deste mês é o ponto de partida do próximo');
    clock.now = new Date('2026-11-06T15:00:00.000Z');

    const { ana: later } = await openPanels(api, { ana: USERS.ana });

    assert.deepEqual([(await later.post(`${path}/skip`, { month: '2026-11' })).recurring.month, (await later.post(`${path}/skip`, { month: '2026-11' })).changed], ['2026-12', false]);
    assert.equal((await later.delete(path)).result, 'stopped');
    assert.deepEqual((await later.get('/recurring-splits')).items, []);
    await later.get(path, { status: 404 });
  });
});

test('começar uma divisão mensal no futuro não cobra nada agora', async () => {
  await world(async ({ ana, carlos, who }) => {
    const body = { description: 'Internet', participants: [{ personId: who.carlos }], repeat: { dayOfMonth: 10, from: '2026-11' }, totalCents: 12000 };
    const once = key();
    const scheduled = await ana.post('/splits', body, { key: once, status: 201 });

    assert.deepEqual([scheduled.result, scheduled.split, scheduled.recurring.nextDate], ['scheduled', null, '2026-11-10']);
    assert.equal((await ana.post('/splits', body, { key: once, status: 200 })).result, 'already_done');
    assert.equal((await ana.get('/recurring-splits')).items.length, 1);
    assert.deepEqual((await carlos.get('/charges')).items, []);
    assert.equal((await ana.post('/splits/preview', body)).preview.repeat.nextDate, '2026-11-10');
    assert.deepEqual((await ana.post('/splits/preview', { ...body, repeat: { dayOfMonth: 10, from: '2026-08' } }, { status: 400 })).error.fields, { 'repeat.from': 'too_small' });

    const mensal = await ana.post('/charges', { description: 'Streaming', participants: [{ amountCents: 1500, personId: who.bia }], repeat: { dayOfMonth: 25 } }, { key: key(), status: 201 });

    assert.deepEqual([mensal.recurring.kind, mensal.recurring.totalCents, mensal.recurring.yourShareCents, mensal.charges.length], ['charge', 1500, 0, 1]);
  });
});

test('gastos no painel: a parte aceita e ainda não paga vem marcada, fora do total, também na planilha', async () => {
  await world(async ({ ana, call, carlos, who }) => {
    await ana.post('/splits', { description: 'Mercado', participants: [{ personId: who.carlos }], payment: { method: 'pix' }, totalCents: 20000 }, { key: key(), status: 201 });

    const shown = async () => {
      const { items, pendingCents, totalCents } = await carlos.get('/expenses');

      return { items: items.map(({ cents, description, pending }) => [description, cents, pending]), pendingCents, totalCents };
    };
    const { id } = await chargeOf(carlos);

    assert.deepEqual(await shown(), { items: [], pendingCents: 0, totalCents: 0 }, 'sem a resposta, não há gasto nem dívida');
    await carlos.post(`/charges/${id}/accept`, { amountCents: 10000 });
    assert.deepEqual(await shown(), { items: [['Mercado', 10000, true]], pendingCents: 10000, totalCents: 0 });

    const sheet = async () => (await call('/expenses/export?month=2026-09', { token: carlos.token })).text.trim().split('\r\n').slice(1);

    assert.deepEqual(await sheet(), ['25/09/2026;Mercado;Alimentação;100,00;anotado;a pagar']);
    await carlos.post(`/charges/${id}/payments`, { amountCents: 4000 }, { key: key() });
    assert.deepEqual((await shown()).totalCents, 0, 'dizer que pagou ainda não é pagamento confirmado');

    const [payment] = (await ana.get(`/charges/${id}`)).charge.reportedPayments;

    await ana.post(`/payments/${payment.id}/confirm`);

    const after = await shown();

    assert.deepEqual([after.totalCents, after.pendingCents], [4000, 6000]);
    assert.deepEqual(after.items.map(([, cents, pending]) => [cents, pending]).sort(([a], [b]) => a - b), [[4000, false], [6000, true]]);
    assert.deepEqual((await sheet()).map((line) => line.split(';').slice(3)).sort(), [['40,00', 'anotado', 'pago'], ['60,00', 'anotado', 'a pagar']]);
    assert.deepEqual((({ pendingCents, totalCents }) => [totalCents, pendingCents])(await ana.get('/expenses')), [10000, 0], 'quem pagou a conta gastou só a própria parte');
  });
});

test('prévia: a mesma conta já enviada aparece em sameAs, com a divisão que já existe', async () => {
  await world(async ({ ana, clock, who }) => {
    const body = { description: 'Mercado', participants: [{ personId: who.carlos }], payment: { method: 'pix' }, totalCents: 20000 };
    const sameAs = async (extra = {}) => (await ana.post('/splits/preview', { ...body, ...extra })).preview.sameAs;

    assert.equal(await sameAs(), null);

    const at = clock.now.toISOString();
    const { split } = await ana.post('/splits', body, { key: key(), status: 201 });

    clock.now = new Date(clock.now.getTime() + 60000);
    assert.deepEqual(await sameAs(), { createdAt: at, splitId: split.id });
    assert.deepEqual(await sameAs({ description: 'mercado' }), { createdAt: at, splitId: split.id });

    // Mudou a pessoa, o valor, o nome ou o dia: é outra conta.
    for (const extra of [{ participants: [{ personId: who.bia }] }, { totalCents: 21000 }, { description: 'Farmácia' }, { date: '2026-09-20' }]) {
      assert.equal(await sameAs(extra), null, JSON.stringify(extra));
    }

    await ana.post(`/splits/${split.id}/cancel`);
    assert.equal(await sameAs(), null, 'a divisão cancelada não conta como já enviada');
  });
});

test('desistir da conta inteira pelo painel: cancela o que está em aberto, guarda o que já foi pago e avisa cada um uma vez', async () => {
  await world(async ({ ana, bia, carlos, clock, takeSent, userValue, who }) => {
    const { split } = await ana.post('/splits', {
      description: 'Hotel', participants: [{ personId: who.carlos }, { personId: who.bia }], payment: { method: 'pix' }, totalCents: 30000,
    }, { key: key(), status: 201 });
    const path = `/splits/${split.id}/cancel`;

    assert.deepEqual(split.actions, [{ action: 'cancel', method: 'POST', path }]);

    const mine = await chargeOf(carlos);

    await carlos.post(`/charges/${mine.id}/accept`, { amountCents: 10000 });
    await carlos.post(`/charges/${mine.id}/payments`, { amountCents: 4000 }, { key: key() });

    const [payment] = (await ana.get(`/charges/${mine.id}`)).charge.reportedPayments;

    await ana.post(`/payments/${payment.id}/confirm`);
    clock.now = new Date(clock.now.getTime() + 60000);
    takeSent();

    // Quem deve não cancela, nem descobre que a divisão existe.
    await carlos.post(path, {}, { status: 404 });

    const cancelled = await ana.post(path);

    assert.deepEqual([cancelled.changed, cancelled.result, cancelled.notified], [true, 'cancelled', true]);
    assert.deepEqual(cancelled.split.ledger, { awaitingAnswerCents: 0, receivedCents: 4000, returnedCents: 16000, toReceiveCents: 0, totalCents: 30000, yoursCents: 26000 });
    assert.deepEqual([statusOf(cancelled.split), cancelled.split.actions], [{ Bia: 'cancelled', Carlos: 'cancelled' }, []]);
    assert.deepEqual(takeSent().map(({ phone }) => phone).sort(), [USERS.bia.phone, USERS.carlos.phone].sort());
    assert.deepEqual(expensesOf(userValue, USERS.ana).map(({ value }) => value), [260]);
    assert.deepEqual(expensesOf(userValue, USERS.carlos).filter(({ cancelado }) => !cancelado).map(({ pendente, value }) => [value, Boolean(pendente)]), [[40, false]]);
    assert.deepEqual((await bia.get('/pending')).items, []);

    // De novo, com ou sem a mesma chave: nada muda e ninguém recebe outro aviso.
    const once = key();

    for (const options of [{}, { key: once }, { key: once }]) {
      const again = await ana.post(path, {}, options);

      assert.deepEqual([again.changed, again.result, again.split.ledger.yoursCents], [false, 'already_cancelled', 26000]);
    }

    assert.deepEqual(takeSent(), []);
  });
});

test('desistir da conta inteira: a parte recusada fica com quem pagou, e uma conta já paga não tem o que cancelar', async () => {
  await world(async ({ ana, bia, carlos, who }) => {
    const divide = async (description, people) => (await ana.post('/splits', {
      description, participants: people.map((personId) => ({ personId })), payment: { method: 'pix' }, totalCents: 6000,
    }, { key: key(), status: 201 })).split;
    const refused = await divide('Pizza', [who.carlos, who.bia]);

    await bia.post(`/charges/${(await chargeOf(bia, 'Pizza')).id}/refuse`);

    const { split } = await ana.post(`/splits/${refused.id}/cancel`);

    assert.deepEqual([statusOf(split), split.ledger.yoursCents, split.actions], [{ Bia: 'refused', Carlos: 'cancelled' }, 6000, []]);
    assert.deepEqual((await ana.get('/pending')).items, [], 'a parte recusada não fica esperando uma decisão');

    const paid = await divide('Uber', [who.carlos]);
    const { id } = await chargeOf(carlos, 'Uber');

    await carlos.post(`/charges/${id}/accept`, { amountCents: 3000 });
    await carlos.post(`/charges/${id}/payments`, { amountCents: 3000 }, { key: key() });
    await ana.post(`/payments/${(await ana.get(`/charges/${id}`)).charge.reportedPayments[0].id}/confirm`);
    assert.deepEqual((await ana.get(`/splits/${paid.id}`)).split.actions, []);
    assert.equal((await ana.post(`/splits/${paid.id}/cancel`, {}, { status: 409 })).error.code, 'already_paid');
    await ana.post('/splits/spl_nao-existe/cancel', {}, { status: 404 });
  });
});
