'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openPanels, withApi } = require('./helpers/api-harness');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');
const { slowMemoryOps } = require('./helpers/slow-memory');

// Cada ação do painel disparada duas vezes ao mesmo tempo: dois toques no botão, dois aparelhos, a rede que repetiu. Só uma
// muda alguma coisa, a outra pessoa é avisada uma vez só, e ninguém recebe um erro que não diz o que houve.
const PIZZA = { description: 'Pizza', totalCents: 9000 };
let keys = 0;
const key = () => {
  keys += 1;

  return `toque-duplo-${keys}`;
};

// O que as ações precisam encontrar pronto. Ana é amiga do Carlos e da Bia; quem cobra é a Ana.
async function scene(api) {
  const panels = await openPanels(api, USERS);
  const { ana, bia, carlos } = panels;
  const friends = Object.fromEntries((await ana.get('/friends')).items.map(({ id, name }) => [name.toLowerCase(), id]));
  const [toAna] = (await carlos.get('/friends')).items.map(({ id }) => id);
  const created = async (panel, path, body) => await panel.post(path, body, { key: key(), status: 201 });
  const charge = async () => (await created(ana, '/charges', { description: 'Uber', participants: [{ amountCents: 3000, personId: friends.carlos }] })).charges[0].id;
  const accepted = async () => {
    const id = await charge();

    await carlos.post(`/charges/${id}/accept`, { amountCents: 3000 });

    return id;
  };
  const contested = async () => {
    const id = await charge();

    await carlos.post(`/charges/${id}/contest`, { amountCents: 1000, per: 'total' });

    return id;
  };
  // A pizza de três, com a parte do Carlos recusada.
  const refused = async () => {
    const { split } = await created(ana, '/splits', { ...PIZZA, participants: [{ personId: friends.carlos }, { personId: friends.bia }] });
    const { chargeId } = split.participants.find(({ person }) => person.id === friends.carlos);

    await carlos.post(`/charges/${chargeId}/refuse`);

    return chargeId;
  };
  const plan = async () => {
    const id = await accepted();
    const { charge: { paymentPlanProposal } } = await carlos.post(`/charges/${id}/payment-plan`, { count: 2 });

    return { id, proposalId: paymentPlanProposal.id };
  };
  const monthly = async () => (await created(ana, '/splits', { ...PIZZA, participants: [{ personId: friends.carlos }], repeat: { dayOfMonth: 28, from: '2026-09' } })).recurring;
  const settlement = async () => {
    await accepted();

    const { charges: [{ id }] } = await created(carlos, '/charges', { description: 'Cinema', participants: [{ amountCents: 1000, personId: toAna }] });

    await ana.post(`/charges/${id}/accept`, { amountCents: 1000 });

    return (await ana.post('/settlements', { offsetCents: 1000, personId: friends.carlos }, { status: 201 })).settlement.id;
  };
  const invited = async () => {
    await bia.delete(`/friends/${(await bia.get('/friends')).items[0].id}`);
    await bia.post('/friend-requests', { pin: (await ana.get('/friend-pin')).pin }, { status: 201 });
  };

  return { ...panels, accepted, api, charge, contested, created, friends, invited, monthly, plan, refused, settlement, toAna };
}

// Em cada ação: quem faz, o caminho, o corpo e o que o segundo pedido ouve. `key`: 'same' repete a chave do pedido, como faz
// quem reenvia; 'each' manda uma chave nova, como dois aparelhos. `told`: quantas pessoas são avisadas.
const ACTIONS = {
  'aceitar amizade': async ({ ana, invited }) => {
    await invited();

    const [{ id }] = (await ana.get('/friend-requests')).items;

    return { panel: ana, path: `/friend-requests/${id}/accept`, then: 'already_friends', told: 1 };
  },
  'recusar amizade': async ({ ana, invited }) => {
    await invited();

    const [{ id }] = (await ana.get('/friend-requests')).items;

    return { panel: ana, path: `/friend-requests/${id}/decline`, then: 'already_declined', told: 1 };
  },
  'cancelar convite': async ({ bia, invited }) => {
    await invited();

    const [{ id }] = (await bia.get('/friend-requests?direction=sent')).items;

    return { panel: bia, path: `/friend-requests/${id}/cancel`, then: 'nothing_to_answer' };
  },
  'remover amigo': async ({ ana, friends }) => ({ method: 'DELETE', panel: ana, path: `/friends/${friends.bia}`, then: 'removed' }),
  bloquear: async ({ ana, friends }) => ({ panel: ana, path: `/friends/${friends.bia}/block`, then: 'blocked' }),
  desbloquear: async ({ ana, friends }) => {
    await ana.post(`/friends/${friends.bia}/block`);

    return { method: 'DELETE', panel: ana, path: `/friends/${friends.bia}/block`, then: 'unblocked' };
  },
  'dividir uma conta': async ({ ana, friends }) => ({ body: { ...PIZZA, participants: [{ personId: friends.carlos }] }, key: 'same', panel: ana, path: '/splits', then: 'in_progress', told: 1 }),
  'dizer que deve': async ({ carlos, toAna }) => ({ body: { amountCents: 1000, description: 'Café', personId: toAna }, key: 'same', panel: carlos, path: '/debts', then: 'in_progress', told: 1 }),
  'aceitar cobrança': async ({ carlos, charge }) => ({ body: { amountCents: 3000 }, panel: carlos, path: `/charges/${await charge()}/accept`, then: 'already_accepted', told: 1 }),
  'recusar cobrança': async ({ carlos, charge }) => ({ panel: carlos, path: `/charges/${await charge()}/refuse`, then: 'already_refused', told: 1 }),
  contestar: async ({ carlos, charge }) => ({ body: { amountCents: 1000, per: 'total' }, panel: carlos, path: `/charges/${await charge()}/contest`, then: 'already_contested', told: 1 }),
  'aprovar o valor sugerido': async ({ ana, contested }) => ({ body: { amountCents: 1000 }, panel: ana, path: `/charges/${await contested()}/approve-value`, then: 'nothing_to_answer', told: 1 }),
  'manter o valor': async ({ ana, contested }) => ({ panel: ana, path: `/charges/${await contested()}/keep-value`, then: 'nothing_to_answer', told: 1 }),
  'baixar o valor': async ({ accepted, ana }) => ({ body: { amountCents: 2000 }, panel: ana, path: `/charges/${await accepted()}/propose-value`, then: 'same_amount', told: 1 }),
  'pedir um valor maior': async ({ accepted, ana }) => ({ body: { amountCents: 4000 }, panel: ana, path: `/charges/${await accepted()}/propose-value`, then: 'already_requested', told: 1 }),
  'prometer um dia': async ({ accepted, carlos }) => ({ body: { date: '2026-09-30' }, panel: carlos, path: `/charges/${await accepted()}/promise`, then: 'already_promised', told: 1 }),
  lembrar: async ({ accepted, ana }) => ({ panel: ana, path: `/charges/${await accepted()}/remind`, then: 'too_soon', told: 1 }),
  silenciar: async ({ accepted, carlos }) => ({ panel: carlos, path: `/charges/${await accepted()}/mute`, then: 'muted' }),
  'cancelar cobrança': async ({ accepted, ana }) => ({ panel: ana, path: `/charges/${await accepted()}/cancel`, then: 'already_cancelled', told: 1 }),
  'ficar com a parte recusada': async ({ ana, refused }) => ({ panel: ana, path: `/charges/${await refused()}/absorb`, then: 'nothing_to_answer' }),
  'repartir a parte recusada': async ({ ana, refused }) => {
    const path = `/charges/${await refused()}`;
    const { redistribution: { planId } } = await ana.get(`${path}/redistribution`);

    return { body: { planId }, panel: ana, path: `${path}/redistribute`, then: 'changed', told: 1 };
  },
  'dizer que pagou, no mesmo aparelho': async ({ accepted, carlos }) => ({ body: { amountCents: 1000 }, key: 'same', panel: carlos, path: `/charges/${await accepted()}/payments`, then: 'in_progress', told: 1 }),
  'dizer que pagou, em dois aparelhos': async ({ accepted, carlos }) => ({ body: { amountCents: 1000 }, key: 'each', panel: carlos, path: `/charges/${await accepted()}/payments`, then: 'payment_awaiting_confirmation', told: 1 }),
  'anotar o que recebeu, em dois aparelhos': async ({ accepted, ana }) => ({ body: { amountCents: 3000 }, key: 'each', panel: ana, path: `/charges/${await accepted()}/payments`, then: 'already_paid', told: 1 }),
  'confirmar pagamento': async ({ accepted, ana, carlos, created }) => {
    const { payment: { id } } = await created(carlos, `/charges/${await accepted()}/payments`, { amountCents: 1000 });

    return { panel: ana, path: `/payments/${id}/confirm`, then: 'already_confirmed', told: 1 };
  },
  'negar pagamento': async ({ accepted, ana, carlos, created }) => {
    const { payment: { id } } = await created(carlos, `/charges/${await accepted()}/payments`, { amountCents: 1000 });

    return { panel: ana, path: `/payments/${id}/deny`, then: 'nothing_to_answer', told: 1 };
  },
  'propor parcelas': async ({ accepted, carlos }) => ({ body: { count: 2 }, panel: carlos, path: `/charges/${await accepted()}/payment-plan`, then: 'already_proposed', told: 1 }),
  'aceitar parcelas': async ({ ana, plan }) => {
    const { id, proposalId } = await plan();

    return { body: { proposalId }, panel: ana, path: `/charges/${id}/payment-plan/accept`, then: 'nothing_to_answer', told: 1 };
  },
  'recusar parcelas': async ({ ana, plan }) => {
    const { id, proposalId } = await plan();

    return { body: { proposalId }, panel: ana, path: `/charges/${id}/payment-plan/decline`, then: 'nothing_to_answer', told: 1 };
  },
  'desistir das parcelas': async ({ carlos, plan }) => ({ panel: carlos, path: `/charges/${(await plan()).id}/payment-plan/cancel`, then: 'nothing_to_answer' }),
  'recusar compensação': async ({ carlos, settlement }) => ({ panel: carlos, path: `/settlements/${await settlement()}/decline`, then: 'expired', told: 1 }),
  'desistir da compensação': async ({ ana, settlement }) => ({ panel: ana, path: `/settlements/${await settlement()}/cancel`, then: 'expired' }),
  'enviar a divisão do mês': async ({ ana, api, monthly }) => {
    const { id, month } = await monthly();

    api.clock.now = new Date('2026-09-28T15:00:00.000Z');

    return { body: { month, totalCents: 9000 }, panel: ana, path: `/recurring-splits/${id}/send`, then: 'sent', told: 1 };
  },
  'pular a divisão do mês': async ({ ana, api, monthly }) => {
    const { id, month } = await monthly();

    api.clock.now = new Date('2026-09-28T15:00:00.000Z');

    return { body: { month }, panel: ana, path: `/recurring-splits/${id}/skip`, then: 'already_done' };
  },
  'parar a divisão do mês': async ({ ana, monthly }) => ({ method: 'DELETE', panel: ana, path: `/recurring-splits/${(await monthly()).id}`, then: 'not_found' }),
  'marcar notificações como lidas': async ({ carlos, charge }) => {
    await charge();

    return { body: { all: true }, panel: carlos, path: '/notifications/read', then: 'read' };
  },
};

const inNewWorld = async (work) => await withApi(async (api) => await work(await scene(api)), { harness: { firebaseOpsOverrides: slowMemoryOps(friendsSeed()), seed: {} } });

for (const [name, prepare] of Object.entries(ACTIONS)) {
  test(`dois toques ao mesmo tempo: ${name}`, async () => {
    await inNewWorld(async (world) => {
      const { api } = world;
      const { body = {}, key: repeats, method = 'POST', panel, path, then, told = 0 } = await prepare(world);
      const same = key();

      api.takeSent();

      const answers = await Promise.all([1, 2].map(async () => await api.call(path, {
        body: method === 'POST' ? body : undefined, key: repeats && (repeats === 'same' ? same : key()), method, token: panel.token,
      })));
      const [first, ...others] = answers.filter(({ json }) => json.changed);
      const [second] = answers.filter((answer) => answer !== first);
      const said = answers.map(({ json, status }) => [status, json.result || json.error.code]);

      assert.ok(first && !others.length, `só um dos dois muda alguma coisa: ${JSON.stringify(said)}`);
      assert.equal(second.json.result || second.json.error.code, then, JSON.stringify(said));
      assert.equal(api.takeSent().length, told, 'cada pessoa é avisada uma vez');
      assert.deepEqual(api.errors, []);
    });
  });
}

test('dois toques ao mesmo tempo: trocar o PIN de amizade devolve o mesmo PIN, e só ele funciona', async () => {
  await inNewWorld(async ({ ana, api, bia }) => {
    const old = (await ana.get('/friend-pin')).pin;
    const [one, two] = await Promise.all([1, 2].map(async () => await ana.post('/friend-pin/regenerate')));

    assert.equal(one.pin, two.pin);
    assert.equal((await ana.get('/friend-pin')).pin, one.pin);
    assert.equal((await bia.post('/friend-requests/preview', { pin: old }, { status: 404 })).error.code, 'person_not_found');
    assert.equal((await bia.post('/friend-requests/preview', { pin: one.pin })).status, 'already_friends');
    assert.deepEqual(api.errors, []);
  });
});
