'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMessageDedupe } = require('../src/message-dedupe');
const { TYPES } = require('../src/platform/api/notice-json');
const { registerRoutes } = require('../src/routes');
const { NOTICE_TYPES, summaryOf } = require('../src/social/notice-summary');
const { createWebhookParser } = require('../src/webhook-parser');
const { openPanels, withApi } = require('./helpers/api-harness');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;
let counter = 0;
const key = () => {
  counter += 1;

  return `chave-de-teste-${counter}`;
};

const world = (work, harness = {}) => withApi(async (api) => {
  const panels = await openPanels(api, { ana, bia, carlos });
  const who = Object.fromEntries((await panels.ana.get('/friends')).items.map(({ id, name }) => [name.toLowerCase(), id]));

  await work({ ...api, ...panels, who });
}, { harness: { seed: friendsSeed(), ...harness } });
const typesOf = ({ items }) => items.map(({ type }) => type);
const pendingOf = async (panel) => (await panel.get('/pending')).items.map(({ title, type }) => [type, title]);

// ─── OS DOIS CANAIS, A MESMA CONTA ────────────────────────
test('o que se responde no WhatsApp muda as pendências do painel, e o contrário também', async () => {
  await world(async ({ ana, bia, carlos, say, takeSent, who }) => {
    await ana.post('/splits', { description: 'Pizza', participants: [{ personId: who.carlos }, { personId: who.bia }], totalCents: 9000 }, { key: key(), status: 201 });
    assert.deepEqual([await pendingOf(carlos), await pendingOf(bia)], [[['charge_request', 'Pizza']], [['charge_request', 'Pizza']]]);

    // Bia recusa pelo WhatsApp: some das pendências dela, e a Ana passa a ter uma decisão.
    await say(USERS.bia, '2');
    assert.deepEqual(await pendingOf(bia), []);
    assert.deepEqual((await pendingOf(ana)).sort(), [['charge_refused', 'Pizza'], ['charge_sent', 'Pizza']]);

    // Carlos aceita pelo painel: no WhatsApp, a Ana fica sabendo e a conta dele já aparece como dívida.
    const [request] = (await carlos.get('/pending')).items;
    const accept = request.actions.find(({ action }) => action === 'accept');

    takeSent();
    await carlos.post(accept.path, accept.body);
    assert.match(takeSent().find(({ phone }) => phone === USERS.ana.phone).message, /Carlos/);
    assert.match(await say(USERS.carlos, 'quanto eu devo pra ana?'), /30,00/);
    assert.match(await say(USERS.ana, 'quem me deve?'), /Carlos[^]*30,00/);

    // O pagamento informado no WhatsApp é confirmado no painel.
    await say(USERS.carlos, 'paguei a pizza pra ana');
    await say(USERS.carlos, 'sim');

    const waiting = (await ana.get('/pending')).items.find(({ type }) => type === 'payment_confirmation');

    await ana.post(waiting.actions.find(({ action }) => action === 'confirm_payment').path);
    assert.deepEqual(await pendingOf(carlos), []);
    assert.match(await say(USERS.carlos, 'quanto eu devo pra ana?'), /não (?:deve|tem)|nada/i);
  });
});

test('a pergunta que esperava resposta no WhatsApp some quando a pessoa responde no painel', async () => {
  await world(async ({ ana, carlos, firebase, say, who }) => {
    await ana.post('/charges', { description: 'Uber', participants: [{ amountCents: 3000, personId: who.carlos }] }, { key: key(), status: 201 });

    const [{ id, toAcceptCents }] = (await carlos.get('/charges')).items;

    await carlos.post(`/charges/${id}/accept`, { amountCents: toAcceptCents });

    const before = JSON.stringify(firebase.data.grupos.SALVAMONEY.usuarios['222222'].cobrancasRecebidas);

    // O "2" chega atrasado, para uma pergunta que já não existe: ele não pode recusar o que foi aceito.
    await say(USERS.carlos, '2');
    assert.equal(JSON.stringify(firebase.data.grupos.SALVAMONEY.usuarios['222222'].cobrancasRecebidas), before);
    assert.equal((await ana.get('/charges')).items[0].status, 'accepted');
  });
});

// Uma conta de R$ 30,00 que o Carlos já aceitou.
async function pizza({ ana, carlos, who }) {
  const { charges: [{ id }] } = await ana.post('/charges', { description: 'Pizza', participants: [{ amountCents: 3000, personId: who.carlos }] }, { key: key(), status: 201 });

  await carlos.post(`/charges/${id}/accept`, { amountCents: 3000 });

  return id;
}

const paidCents = async (panel, id) => (await panel.get(`/charges/${id}`)).charge.paidCents;

test('um sim atrasado no WhatsApp não anota outra vez o que já foi resolvido no painel', async () => {
  // Quem recebe pergunta no WhatsApp, anota pelo painel e só depois responde sim.
  await world(async (all) => {
    const { ana, say } = all;
    const id = await pizza(all);

    assert.match(await say(USERS.ana, 'recebi 10 do Carlos'), /saldo R\$ 30,00 → R\$ 20,00/);
    await ana.post(`/charges/${id}/payments`, { amountCents: 1000 }, { key: key(), status: 201 });
    assert.match(await say(USERS.ana, 'sim'), /^Essa conta mudou enquanto a gente conversava\. Agora ela está assim:[^]*Já pago: R\$ 10,00 · faltam R\$ 20,00/);
    assert.equal(await paidCents(ana, id), 1000);
  });

  // Quem deve pergunta no WhatsApp, avisa pelo painel, a outra pessoa confirma, e só depois ele responde sim.
  await world(async (all) => {
    const { ana, carlos, say } = all;
    const id = await pizza(all);

    assert.match(await say(USERS.carlos, 'paguei metade da pizza'), /Informar pagamento de R\$ 15,00/);

    const { payment } = await carlos.post(`/charges/${id}/payments`, { amountCents: 1500 }, { key: key(), status: 201 });

    await ana.post(`/payments/${payment.id}/confirm`);
    assert.match(await say(USERS.carlos, 'sim'), /mudou enquanto a gente conversava/);
    assert.deepEqual([await paidCents(ana, id), (await ana.get('/payments?status=reported')).items], [1500, []]);
  });
});

test('juntar as contas ou repartir a parte recusada: o sim só vale para os valores que a pessoa viu', async () => {
  await world(async (all) => {
    const { ana, bia, carlos, say, who } = all;
    const uber = await pizza(all);
    const { charges: [{ id: cinema }] } = await carlos.post('/charges', { description: 'Cinema', participants: [{ amountCents: 1000, personId: (await carlos.get('/friends')).items[0].id }] }, { key: key(), status: 201 });

    await ana.post(`/charges/${cinema}/accept`, { amountCents: 1000 });
    assert.match(await say(USERS.ana, 'juntar as contas com o Carlos'), /Carlos te paga \*R\$ 20,00\*/);
    await ana.post(`/charges/${uber}/payments`, { amountCents: 2500 }, { key: key(), status: 201 });
    assert.match(await say(USERS.ana, 'sim'), /^Essas contas mudaram enquanto a gente conversava\. Agora está assim:[^]*você paga \*R\$ 5,00\* para Carlos/);
    assert.deepEqual((await carlos.get('/settlements')).items, []);
    // Agora com os valores certos.
    assert.match(await say(USERS.ana, 'sim'), /Proposta enviada para Carlos/);
    assert.deepEqual((await carlos.get('/settlements')).items.map(({ status }) => status), ['proposed']);

    const { split } = await ana.post('/splits', { description: 'Almoço', participants: [{ personId: who.carlos }, { personId: who.bia }], totalCents: 9000 }, { key: key(), status: 201 });
    const chargeOf = (id) => split.participants.find(({ person }) => person.id === id).chargeId;

    await carlos.post(`/charges/${chargeOf(who.carlos)}/refuse`);
    assert.match(await say(USERS.ana, 'dividir entre todos'), /• Bia: de R\$ 30,00 para R\$ 45,00/);
    await bia.post(`/charges/${chargeOf(who.bia)}/contest`, { amountCents: 1000, per: 'total' });
    await say(USERS.ana, 'sim');
    assert.equal((await bia.get(`/charges/${chargeOf(who.bia)}`)).charge.amountCents, 3000);
  });
});

test('a mesma mensagem entregue de novo pelo WhatsApp não aceita, não paga e não avisa duas vezes, nem depois de um reinício', async () => {
  await world(async (api) => {
    const { ana, clock, takeSent, who } = api;
    let handler = null;
    let sent = [];
    // O webhook de verdade, na frente do mesmo bot. A lista de mensagens já vistas fica na memória: some no reinício.
    const mount = () => registerRoutes({
      app: { delete() {}, get() {}, post: (path, route) => { handler = path === '/webhook' ? route : handler; } },
      botService: { processarMensagem: (...args) => api.service.processarMensagem(...args) },
      config: { dashboardToken: '', groqApiKey: '', requireRouteTokens: false, siteUrl: 'https://site.example/', webhookToken: '' },
      messageDedupe: createMessageDedupe(),
      safeLog: { logPhoneCandidates: (value) => value, logText: (value) => value, maskPhone: (value) => value },
      sendMessage: async (phone, message) => {
        sent.push({ message, phone });
      },
      sessionStore: { getSession: async () => null },
      webhookParser: createWebhookParser(),
    });
    const receive = async (user, text, id) => {
      const response = { sendStatus() { return this; }, status() { return this; }, json() { return this; } };

      await handler({ body: { data: { key: { id, remoteJid: `${user.phone}@s.whatsapp.net` }, message: { conversation: text } }, event: 'messages.upsert' }, get: () => '', query: {} }, response);
    };
    const log = console.log;

    console.log = () => {};

    try {
      mount();
      await ana.post('/charges', { description: 'Uber', participants: [{ amountCents: 3000, personId: who.carlos }] }, { key: key(), status: 201 });
      takeSent();
      await receive(USERS.carlos, '1', 'WA-ACEITE');
      await receive(USERS.carlos, '1', 'WA-ACEITE');
      await api.restartApi();
      mount();
      await receive(USERS.carlos, '1', 'WA-ACEITE');
      assert.deepEqual([takeSent().length, sent.length], [1, 2], 'um aviso para a Ana; o Carlos recebe a resposta, e depois só um "já respondi"');
      sent = [];
      await receive(USERS.carlos, 'paguei 10 do uber pra ana', 'WA-PAGOU');
      await receive(USERS.carlos, 'sim', 'WA-SIM');
      await api.restartApi();
      mount();
      await receive(USERS.carlos, 'sim', 'WA-SIM');
      clock.now = new Date(clock.now.getTime() + 60000);
      await receive(USERS.carlos, 'sim', 'WA-SIM');
    } finally {
      console.log = log;
    }

    const [charge] = (await ana.get('/charges')).items;

    assert.deepEqual([charge.reportedPayments.map(({ amountCents }) => amountCents), takeSent().filter(({ phone }) => phone === USERS.ana.phone).length], [[1000], 1]);
    assert.deepEqual((await ana.get(`/charges/${charge.id}`)).charge.history.map(({ type }) => type), ['created', 'accepted', 'payment_reported']);
  });
});

// ─── NOTIFICAÇÕES ─────────────────────────────────────────
test('todo tipo de aviso que o bot grava tem nome e texto no painel', () => {
  assert.deepEqual(Object.keys(TYPES).sort(), [...NOTICE_TYPES].sort());
  assert.equal(new Set(Object.values(TYPES)).size, NOTICE_TYPES.length, 'dois avisos diferentes não têm o mesmo nome');

  for (const tipo of NOTICE_TYPES) {
    for (const [notice, about] of [[{ tipo, valor: 12.5 }, { title: 'Pizza', who: 'Carlos' }], [{ tipo }, {}]]) {
      const text = summaryOf(notice, about);

      assert.match(text, /^[A-ZÀ-Ú][^\n]*\.$/, tipo);
      assert.doesNotMatch(text, /undefined|null|NaN|\s\s|\s[.:]/, tipo);
    }
  }

  assert.equal(summaryOf({ tipo: 'um_tipo_novo' }, { who: 'Carlos' }), null);
});

test('notificações: da mais nova para a mais antiga, só as novas quando o painel pede, e lidas quando a pessoa vê', async () => {
  await world(async ({ ana, carlos, who }) => {
    const { charges: [{ id }] } = await ana.post('/charges', { description: 'Uber', participants: [{ amountCents: 3000, personId: who.carlos }] }, { key: key(), status: 201 });

    await carlos.post(`/charges/${id}/accept`, { amountCents: 3000 });

    const first = await ana.get('/notifications');

    assert.deepEqual([typesOf(first), first.unreadCount, first.latestId === first.items[0].id], [['charge_accepted'], 1, true]);
    assert.deepEqual([first.items[0].text, first.items[0].person.name, first.items[0].amountCents, first.items[0].resource], ['Carlos aceitou Uber: R$ 30,00.', 'Carlos', 3000, { id, kind: 'charge', path: `/charges/${id}` }]);

    const { payment } = await carlos.post(`/charges/${id}/payments`, { amountCents: 1000 }, { key: key(), status: 201 });
    const news = await ana.get(`/notifications?after=${first.latestId}`);

    assert.deepEqual([typesOf(news), news.unreadCount, news.items[0].resource.id], [['payment_reported'], 2, payment.id]);
    assert.deepEqual((await ana.get(`/notifications?after=${news.latestId}`)).items, []);

    const page = await ana.get('/notifications?limit=1');

    assert.equal(page.nextCursor, page.items[0].id);
    assert.deepEqual(typesOf(await ana.get(`/notifications?limit=1&cursor=${page.nextCursor}`)), ['charge_accepted']);
    assert.deepEqual(await ana.post('/notifications/read', { ids: [first.latestId] }), { changed: true, notified: null, readCount: 1, result: 'read', unreadCount: 1 });
    assert.equal((await ana.post('/notifications/read', { ids: [first.latestId] })).changed, false);
    assert.deepEqual(typesOf(await ana.get('/notifications?unread=true')), ['payment_reported']);
    assert.ok((await ana.get('/notifications')).items.at(-1).readAt);
    assert.equal((await ana.post('/notifications/read', { all: true })).unreadCount, 0);
    assert.deepEqual((await ana.post('/notifications/read', {}, { status: 400 })).error.fields, { ids: 'required' });
    assert.deepEqual((await ana.post('/notifications/read', { all: true, ids: [first.latestId] }, { status: 400 })).error.fields, { ids: 'only_one' });
    await ana.get('/notifications?after=2026-09-25', { status: 400 });
    // Ler as próprias notificações não mexe nas de mais ninguém.
    assert.equal((await carlos.get('/notifications')).unreadCount, 1);
  });
});

test('a notificação leva a pessoa para o lugar certo, mesmo depois de as coisas mudarem', async () => {
  await world(async ({ ana, bia, carlos, who }) => {
    await bia.delete(`/friends/${(await bia.get('/friends')).items[0].id}`);
    await bia.post('/friend-requests', { pin: (await ana.get('/friend-pin')).pin }, { status: 201 });

    const invited = (await ana.get('/notifications')).items[0];

    assert.deepEqual([invited.type, invited.resource.kind], ['friend_request_received', 'friend_request']);
    await ana.post(`/friend-requests/${invited.resource.id}/accept`);

    const after = (await ana.get('/notifications')).items[0];

    assert.deepEqual([after.id, after.resource.kind], [invited.id, 'friend'], 'o convite aceito abre a amizade');
    assert.ok((await ana.get(after.resource.path)).friend);
    assert.equal((await bia.get('/notifications')).items[0].type, 'friend_request_accepted');

    const { charges: [{ id }] } = await ana.post('/charges', { description: 'Uber', participants: [{ amountCents: 3000, personId: who.carlos }] }, { key: key(), status: 201 });

    await carlos.post(`/charges/${id}/accept`, { amountCents: 3000 });

    const { payment } = await carlos.post(`/charges/${id}/payments`, {}, { key: key(), status: 201 });

    await ana.post(`/payments/${payment.id}/deny`);

    const reported = (await ana.get('/notifications')).items.find(({ type }) => type === 'payment_reported');

    assert.deepEqual([reported.text, reported.resource], ['Carlos disse que pagou R$ 30,00 de uma conta.', null], 'o pagamento negado não existe mais');
  });
});

test('um aviso que falhou é repetido de manhã, e não de madrugada; a notificação do painel não espera por ele', async () => {
  let down = true;

  await world(async ({ ana, carlos, clock, service, takeSent, who }) => {
    clock.now = new Date('2026-09-26T04:30:00.000Z'); // 1h30 da manhã em São Paulo
    down = true;

    const sent = await ana.post('/charges', { description: 'Uber', participants: [{ amountCents: 3000, personId: who.carlos }] }, { key: key(), status: 201 });

    assert.equal(sent.notified, false, 'o painel diz que o aviso ainda não saiu');
    assert.deepEqual(typesOf(await carlos.get('/notifications')), ['charge_received']);
    down = false;
    clock.now = new Date('2026-09-26T05:30:00.000Z');
    assert.deepEqual([await service.platform.outbox.flush(), takeSent()], [{ sent: 0 }, []], 'ninguém acorda com uma cobrança');
    clock.now = new Date('2026-09-26T12:30:00.000Z');
    assert.deepEqual(await service.platform.outbox.flush(), { sent: 1 });
    assert.deepEqual(takeSent().map(({ phone }) => phone), [USERS.carlos.phone]);
    assert.deepEqual(await service.platform.outbox.flush(), { sent: 0 });
  }, { sendResult: () => !down });
});

test('quanto há em aberto: cada centavo aparece em um lugar só', async () => {
  await world(async ({ ana, carlos, who }) => {
    const totals = async (panel) => {
      const { people: _people, ...summary } = await panel.get('/charges/summary');

      return Object.fromEntries(Object.entries(summary).filter(([, { count }]) => count).map(([name, { amountCents }]) => [name, amountCents]));
    };
    const { charges: [{ id }] } = await ana.post('/charges', { description: 'Hotel', participants: [{ amountCents: 10000, personId: who.carlos }] }, { key: key(), status: 201 });

    assert.deepEqual([await totals(ana), await totals(carlos)], [{ awaitingTheirAnswer: 10000 }, { awaitingYourAnswer: 10000 }]);
    await carlos.post(`/charges/${id}/contest`, { amountCents: 9000 });
    assert.deepEqual([await totals(ana), await totals(carlos)], [{ awaitingYourAnswer: 10000 }, { awaitingTheirAnswer: 10000 }], 'contestada, a vez é de quem cobrou');
    await ana.post(`/charges/${id}/approve-value`, { amountCents: 9000 });
    assert.deepEqual([await totals(ana), await totals(carlos)], [{ toReceive: 9000 }, { toPay: 9000 }]);

    const { payment } = await carlos.post(`/charges/${id}/payments`, { amountCents: 4000 }, { key: key(), status: 201 });

    assert.deepEqual([await totals(ana), await totals(carlos)], [{ awaitingYourConfirmation: 4000, toReceive: 5000 }, { awaitingTheirConfirmation: 4000, toPay: 5000 }]);
    await ana.post(`/payments/${payment.id}/confirm`);
    assert.deepEqual([await totals(ana), await totals(carlos)], [{ toReceive: 5000 }, { toPay: 5000 }]);

    const [{ awaitingThemCents, netCents, person, toReceiveCents }] = (await ana.get('/charges/summary')).people;

    assert.deepEqual([person.name, netCents, toReceiveCents, awaitingThemCents], ['Carlos', 5000, 5000, 0]);
  });
});
