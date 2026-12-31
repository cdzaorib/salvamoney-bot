'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { init } = require('../src/db/layout');
const { createMigrator } = require('../src/db/migrator');
const { createPostgresStore } = require('../src/db/postgres-store');
const { getFirebaseOps } = require('../src/firebase-db');
const { openPanels, withApi } = require('./helpers/api-harness');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');
const { DATABASE_URL, createSchema } = require('./helpers/pg-schema');
const { slowMemoryOps } = require('./helpers/slow-memory');

// O caminho inteiro de uma conta dividida, do login à compensação, com cada pedido repetido ao mesmo tempo, em cima de
// cada banco que o bot usa.
const quiet = { log() {}, warn() {} };

async function postgresOps(t, layout) {
  const pool = await createSchema(t);

  await createMigrator({ logger: quiet, pool }).up();

  if (layout === 'documents') {
    await init(pool, { apply: true });
  } else {
    await pool.query("INSERT INTO salvamoney_rtdb VALUES (1, '{}'::jsonb)");
  }

  const db = createPostgresStore(pool, { logger: quiet });
  const { ref, ...ops } = getFirebaseOps();

  return { ...ops, ref: (_, path) => ref(db, path || '/') };
}

const BACKENDS = [
  ['na memória, com demora', () => slowMemoryOps(), {}],
  ['no PostgreSQL, em uma linha só', (t) => postgresOps(t, 'single'), { skip: !DATABASE_URL }],
  ['no PostgreSQL, um documento por conta', (t) => postgresOps(t, 'documents'), { skip: !DATABASE_URL }],
];

async function wholeStory(api, ops) {
  const { ana, bia, carlos } = await openPanels(api, USERS);
  let keys = 0;
  const key = () => `pedido-repetido-${keys += 1}`;
  // O mesmo pedido, duas vezes ao mesmo tempo: dois toques, dois aparelhos ou a rede que repetiu.
  const twice = async ({ token }, path, body = {}, repeatKey) => await Promise.all([1, 2].map(async () => {
    const { json, status } = await api.call(path, { body, key: repeatKey, token });

    return json.result || json.error?.code || status;
  }));
  const both = (answers, expected) => assert.deepEqual(answers.sort(), expected);
  // Com a mesma chave, o segundo pedido recebe a resposta do primeiro ou ouve que ele ainda está em andamento.
  const once = (answers, result) => assert.ok(answers.includes(result) && answers.every((answer) => [result, 'in_progress'].includes(answer)), String(answers));
  const spentCents = async ({ tag }) => Object.values((await ops.get(ops.ref({}, `grupos/SALVAMONEY/usuarios/${tag}/gastos`))).val() || {})
    .flatMap((month) => Object.values(month)).reduce((total, { value }) => total + Math.round(value * 100), 0);

  // O PIN de acesso entra uma vez só.
  const [accessPin] = (await api.say(USERS.ana, 'pin')).match(/\d{8}/);
  const logins = await Promise.all([1, 2].map(() => api.call('/auth/pin', { body: { device: 'Navegador', phone: USERS.ana.phone, pin: accessPin } })));

  assert.deepEqual(logins.map(({ status }) => status).sort(), [200, 401]);

  // Desfazer a amizade e pedir de novo, pelo PIN de amizade.
  await bia.delete(`/friends/${(await bia.get('/friends')).items[0].id}`);
  api.takeSent();
  both(await twice(bia, '/friend-requests', { pin: (await ana.get('/friend-pin')).pin }), ['already_sent', 'sent']);
  assert.deepEqual(api.takeSent().map(({ phone }) => phone), [USERS.ana.phone]);

  const [request] = (await ana.get('/friend-requests')).items;

  both(await twice(ana, `/friend-requests/${request.id}/accept`), ['accepted', 'already_friends']);
  assert.deepEqual(api.takeSent().map(({ phone }) => phone), [USERS.bia.phone]);

  // R$ 100 entre três: um centavo não se perde, e cada um é avisado uma vez.
  const people = Object.fromEntries((await ana.get('/friends')).items.map(({ id, name }) => [name, id]));

  once(await twice(ana, '/splits', { description: 'Pizza', participants: [{ personId: people.Carlos }, { personId: people.Bia }], totalCents: 10000 }, key()), 'created');
  assert.deepEqual(api.takeSent().map(({ phone }) => phone).sort(), [USERS.carlos.phone, USERS.bia.phone].sort());

  const [split] = (await ana.get('/splits')).items;
  const [mine] = (await carlos.get('/charges')).items;
  const [hers] = (await bia.get('/charges')).items;

  assert.equal((await ana.get('/splits')).items.length, 1);
  assert.equal(split.yourShareCents + mine.amountCents + hers.amountCents, 10000);

  // Um aceita pelo painel, a outra recusa pelo WhatsApp, e o servidor reinicia.
  both(await twice(carlos, `/charges/${mine.id}/accept`, { amountCents: mine.toAcceptCents }), ['accepted', 'already_accepted']);
  await api.say(USERS.bia, '2');
  await api.restartApi();
  assert.equal((await ana.get(`/charges/${hers.id}`)).charge.status, 'refused');
  assert.deepEqual([await spentCents(USERS.carlos), await spentCents(USERS.bia)], [mine.amountCents, 0]);

  // Um pagamento parcial e o resto, cada um confirmado por quem recebe.
  for (const amountCents of [1000, mine.amountCents - 1000]) {
    once(await twice(carlos, `/charges/${mine.id}/payments`, { amountCents }, key()), 'payment_reported');

    const { items: [payment, ...others] } = await ana.get('/payments?status=reported');

    assert.deepEqual([payment.amountCents, others], [amountCents, []]);
    both(await twice(ana, `/payments/${payment.id}/confirm`), ['already_confirmed', 'payment_confirmed']);
  }

  const { charge: paid } = await carlos.get(`/charges/${mine.id}`);

  assert.deepEqual([paid.status, paid.paidCents, paid.remainingCents], ['paid', mine.amountCents, 0]);
  // Pagar não cria outro gasto: continua sendo a parte dele, uma vez.
  assert.equal(await spentCents(USERS.carlos), mine.amountCents);

  // Uma conta de cada lado: a compensação pede o sim dos dois, e o que sobra vira duas parcelas.
  const owe = async (creditor, debtor, personId, amountCents, description) => {
    const { charges: [{ id }] } = await creditor.post('/charges', { description, participants: [{ amountCents, personId }] }, { key: key(), status: 201 });

    await debtor.post(`/charges/${id}/accept`, { amountCents });

    return id;
  };
  const uber = await owe(ana, carlos, people.Carlos, 5000, 'Uber');
  const cinema = await owe(carlos, ana, (await carlos.get('/friends')).items[0].id, 3000, 'Cinema');
  const { preview: { offsetCents } } = await ana.get(`/settlements/preview?personId=${people.Carlos}`);

  both(await twice(ana, '/settlements', { offsetCents, personId: people.Carlos }), ['already_sent', 'settlement_proposed']);

  const { items: [settlement, ...others] } = await carlos.get('/settlements?status=proposed');

  assert.deepEqual([settlement.preview?.offsetCents ?? settlement.offsetCents, others], [3000, []]);
  await twice(carlos, `/settlements/${settlement.id}/accept`);
  assert.deepEqual([(await ana.get(`/charges/${uber}`)).charge.remainingCents, (await ana.get(`/charges/${cinema}`)).charge.remainingCents], [2000, 0]);

  const { charge: { paymentPlanProposal } } = await carlos.post(`/charges/${uber}/payment-plan`, { count: 2 });

  await twice(ana, `/charges/${uber}/payment-plan/accept`, { proposalId: paymentPlanProposal.id });
  assert.deepEqual((await ana.get(`/charges/${uber}`)).charge.paymentPlan.installments.map(({ amountCents }) => amountCents), [1000, 1000]);

  // O que ficou em aberto aparece dos dois lados, e as notificações são só de cada um.
  assert.equal((await carlos.get('/charges/summary')).toPay.amountCents + (await carlos.get('/charges/summary')).laterToPay.amountCents, 2000);

  for (const panel of [ana, bia, carlos]) {
    assert.ok((await panel.get('/notifications')).items.length > 0);
    assert.equal((await panel.post('/notifications/read', { all: true })).unreadCount, 0);
  }

  assert.deepEqual(api.errors, []);
}

for (const [name, open, options] of BACKENDS) {
  test(`a história inteira de uma conta dividida, com cada pedido repetido ao mesmo tempo: ${name}`, options, async (t) => {
    const ops = await open(t);

    for (const [node, value] of Object.entries(friendsSeed())) {
      await ops.set(ops.ref({}, node), value);
    }

    await withApi(async (api) => await wholeStory(api, ops), { harness: { firebaseOpsOverrides: ops, seed: {} } });
  });
}
