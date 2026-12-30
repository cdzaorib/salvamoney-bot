'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TYPES } = require('../src/social/pending-center');
const { openPanels, withApi } = require('./helpers/api-harness');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;
const DUDA = { name: 'Duda Reis', phone: '5511944444444', tag: '444444' };
const EVA = { name: 'Eva Dias', phone: '5511955555555', tag: '555555' };
const NOW = new Date('2026-09-25T15:00:00.000Z');
const MANY = { max: 100000, windowMs: 60000 };
let counter = 0;
const key = () => {
  counter += 1;

  return `chave-de-teste-${counter}`;
};

function seedWithMore() {
  const seed = friendsSeed();

  [DUDA, EVA].forEach(({ name, phone, tag }) => {
    seed.grupos.SALVAMONEY.usuarios[tag] = { nome: name, phone, tag };
    seed.shareTags[tag] = { phone };
    seed.users[phone] = { name, phone, shareTag: tag, tag };
  });
  seed.grupos.SALVAMONEY.usuarios['222222'].cartoes = { c_dele: { apelido: 'Roxo', diaFechamento: 3, diaVencimento: 10, padrao: true } };

  return seed;
}

const world = (work, { seed = seedWithMore() } = {}) => withApi(async (api) => {
  const panels = await openPanels(api, { ana, bia, carlos });
  const idsFor = async (panel) => Object.fromEntries((await panel.get('/friends')).items.map(({ id, name }) => [name.toLowerCase(), id]));

  await work({ ...api, ...panels, who: { ana: await idsFor(panels.ana), bia: await idsFor(panels.bia), carlos: await idsFor(panels.carlos) } });
}, { harness: { now: NOW, seed }, limits: { create: MANY, session: MANY } });

// Uma conta com uma pendência de cada tipo que existe, uma por minuto.
async function everything({ ana, bia, carlos, clock, service, who }) {
  const wait = () => {
    clock.now = new Date(clock.now.getTime() + 60000);
  };
  const ask = async (from, to, amountCents, description) => {
    wait();

    return (await from.post('/charges', { description, participants: [{ amountCents, personId: to }] }, { key: key(), status: 201 })).charges[0].id;
  };
  const agreed = async (from, to, by, amountCents, description) => {
    const id = await ask(from, to, amountCents, description);

    await by.post(`/charges/${id}/accept`, { amountCents });

    return id;
  };
  const card = async (from, to, by, description) => {
    const { items: [{ id: cardId }] } = await from.get('/cards');

    wait();

    const { split } = await from.post('/splits', { description, participants: [{ personId: to }], payment: { cardId, method: 'card' }, totalCents: 8000 }, { key: key(), status: 201 });

    await by.post(`/charges/${split.participants[0].chargeId}/accept`, { amountCents: 4000 });
  };
  const [toCarlos, toBia, fromCarlos, fromBia] = [who.ana.carlos, who.ana.bia, who.carlos.ana, who.bia.ana];

  // Amizades: um convite que chegou, um enviado e um para um número sem conta.
  await service.platform.social.request({ phone: DUDA.phone, tag: DUDA.tag }, ana.user.tag, { origin: 'pin' });
  await ana.post('/friend-requests', { phone: EVA.phone }, { status: 201 });
  wait();
  await ana.post('/friend-requests', { inviteIfMissing: true, phone: '11987654321' }, { status: 201 });

  // O que espera a Ana responder.
  await ask(carlos, fromCarlos, 1100, 'Padaria');
  await carlos.post(`/charges/${await agreed(carlos, fromCarlos, ana, 1200, 'Farmácia')}/propose-value`, { amountCents: 1300 });
  await carlos.post(`/charges/${await ask(carlos, fromCarlos, 1400, 'Estacionamento')}/payments`, {}, { key: key(), status: 201 });
  await carlos.post(`/charges/${await agreed(carlos, fromCarlos, ana, 9000, 'Hotel')}/payment-plan`, { count: 3 });

  // O que espera a Ana decidir.
  await carlos.post(`/charges/${await ask(ana, toCarlos, 1500, 'Livro')}/contest`, { amountCents: 1000 });
  await carlos.post(`/charges/${await agreed(ana, toCarlos, carlos, 1600, 'Show')}/payments`, { amountCents: 600 }, { key: key(), status: 201 });

  wait();

  const { split } = await ana.post('/splits', { description: 'Jantar', participants: [{ personId: toCarlos }, { personId: toBia }], totalCents: 9000 }, { key: key(), status: 201 });

  await carlos.post(`/charges/${split.participants.find(({ person }) => person.name === 'Carlos').chargeId}/refuse`);
  await ana.post('/splits', { date: '2026-08-20', description: 'Internet', participants: [{ personId: toBia }], repeat: { dayOfMonth: 20 }, totalCents: 10000 }, { key: key(), status: 201 });

  // O que ela deve, o que tem a receber e o que ainda vai vencer.
  await agreed(carlos, fromCarlos, ana, 1700, 'Gasolina');
  await agreed(ana, toCarlos, carlos, 1800, 'Uber');
  await card(ana, toCarlos, carlos, 'Tênis');
  await card(carlos, fromCarlos, ana, 'Passagem');

  // O que espera outra pessoa.
  await ask(ana, toCarlos, 1900, 'Cinema');
  await ana.post(`/charges/${await ask(carlos, fromCarlos, 2100, 'Feira')}/contest`, { amountCents: 2000 });
  await ana.post(`/charges/${await agreed(carlos, fromCarlos, ana, 2200, 'Presente')}/payments`, {}, { key: key(), status: 201 });
  await ana.post(`/charges/${await agreed(ana, toBia, bia, 8800, 'Aluguel do carro')}/payment-plan`, { count: 2 });
  await agreed(bia, fromBia, ana, 2300, 'Mercado');
  wait();
  await ana.post('/settlements', { offsetCents: (await ana.get(`/settlements/preview?personId=${toBia}`)).preview.offsetCents, personId: toBia }, { status: 201 });

  // Só dá para ter uma proposta por vez com cada pessoa: a que chega é do Carlos.
  await carlos.post('/settlements', { offsetCents: (await carlos.get(`/settlements/preview?personId=${fromCarlos}`)).preview.offsetCents, personId: fromCarlos }, { status: 201 });
}

const read = async (panel, query = '') => {
  const items = [];
  let cursor = '';

  do {
    const page = await panel.get(`/pending?limit=7${query}${cursor && `&cursor=${cursor}`}`);

    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);

  return items;
};

test('a central mostra cada tipo de pendência que existe, na mesma ordem do WhatsApp, em páginas que não se repetem', async () => {
  await world(async (api) => {
    await everything(api);

    const items = await read(api.ana);

    assert.deepEqual([...new Set(items.map(({ type }) => type))].sort(), Object.values(TYPES).flat().sort());
    assert.equal(new Set(items.map(({ id }) => id)).size, items.length);

    const all = await api.ana.get('/pending?limit=100');
    const inChat = (await api.service.platform.sharedBills.pendingCenter.list({ phone: ana.phone, tag: ana.tag })).items;

    assert.deepEqual(items, all.items);
    assert.deepEqual(items.map(({ group, title }) => [group, title]), inChat.map(({ group, title }) => [group, title]));
    assert.equal(all.summary.total, items.length);
    assert.equal(all.summary.awaitingYou, items.filter(({ status }) => status === 'awaiting_you').length);
    assert.deepEqual(await api.ana.get('/pending/summary'), all.summary);
    // O que espera uma resposta não é dívida: fica fora do "a pagar" e do "a receber".
    assert.deepEqual(all.summary.groups.filter(({ group }) => ['pay', 'receive'].includes(group)).map(({ amountCents }) => amountCents),
      [items, items].map((list, index) => list.filter(({ type }) => type === ['to_pay', 'to_receive'][index]).reduce((total, { amountCents }) => total + amountCents, 0)));

    for (const item of items) {
      assert.match(item.id, /^pnd_[\w-]{22}$/);
      assert.ok(item.createdAt && item.updatedAt, item.type);
      assert.ok(item.actions.length || item.type === 'payment_sent', `${item.type} sem nenhuma ação`);

      const { pending } = await api.ana.get(`/pending/${item.id}`);
      const { history, ...same } = pending;

      assert.deepEqual(same, item);
      assert.ok(history.length && history.every(({ at, by, type }) => at && ['you', 'other', null].includes(by) && /^[a-z_]+$/.test(type)), item.type);
      assert.ok(await api.ana.get(item.resource.path), 'o caminho do que ela representa existe');
    }
  });
});

test('filtrar por assunto, tipo, vez de quem, pessoa e período', async () => {
  await world(async (api) => {
    await everything(api);

    const { ana, who } = api;
    const all = await read(ana);

    for (const group of Object.keys(TYPES)) {
      assert.deepEqual(await read(ana, `&group=${group}`), all.filter((item) => item.group === group), group);
    }

    assert.deepEqual(await read(ana, '&type=to_pay,to_receive'), all.filter(({ type }) => ['to_pay', 'to_receive'].includes(type)));
    assert.deepEqual(await read(ana, '&status=awaiting_you'), all.filter(({ status }) => status === 'awaiting_you'));

    const withBia = await read(ana, `&personId=${who.ana.bia}`);

    assert.ok(withBia.length > 0 && withBia.every(({ person }) => person.name === 'Bia'));
    assert.equal(withBia.length, all.filter(({ person }) => person?.name === 'Bia').length);
    assert.deepEqual((await read(ana, '&from=2026-10-01&to=2026-10-31&dateField=due')).map(({ title }) => title).sort(), ['Aluguel do carro', 'Hotel', 'Passagem', 'Tênis']);
    assert.deepEqual((await ana.get('/pending?group=cobrancas', { status: 400 })).error.fields, { group: 'invalid' });
    await ana.get('/pending/pnd_xxxxxxxxxxxxxxxxxxxxxx', { status: 404 });
    await api.carlos.get(`/pending/${all[0].id}`, { status: 404 });
  });
});

// O que cada ação ainda precisa saber da pessoa. As outras vão só com o que já vem em `body`.
const ANSWERS = {
  change: () => ({ dayOfMonth: 7 }),
  promise: () => ({ date: '2026-09-28' }),
  propose_payment_plan: () => ({ count: 2 }),
  propose_value: () => ({ amountCents: 1 }),
  redistribute: async (panel, path) => ({ planId: (await panel.get(path.replace('redistribute', 'redistribution'))).redistribution.planId }),
};

test('toda ação oferecida funciona como está escrita: nas pendências e em cada cobrança, dos dois lados', async () => {
  await world(async (api) => {
    await everything(api);

    // Cada ação roda sobre a mesma conta, que volta a ser como era antes da próxima.
    const { data } = api.firebase;
    const before = structuredClone(data);
    const reset = () => {
      Object.keys(data).forEach((name) => delete data[name]);
      Object.assign(data, structuredClone(before));
    };
    const seen = new Set();

    for (const name of ['ana', 'carlos']) {
      const panel = api[name];
      const offers = [...(await read(panel)).map((item) => [`pending ${item.type}`, item.actions]), ...(await panel.get('/charges?limit=100')).items.map((item) => [`charge ${item.role} ${item.status}`, item.actions]),
        ...(await panel.get('/payments')).items.map((item) => [`payment ${item.status}`, item.actions]), ...(await panel.get('/settlements')).items.map((item) => [`settlement ${item.direction}`, item.actions])];

      for (const [from, actions] of offers) {
        for (const { action, body = {}, method, path } of actions) {
          const input = ANSWERS[action] ? await ANSWERS[action](panel, path) : {};
          const { json, status } = await api.call(path, { body: method === 'DELETE' ? undefined : { ...body, ...input }, key: key(), method, token: panel.token });

          assert.ok(status < 300 && json.changed !== false, `${name}: ${from} → ${action} ${method} ${path} ${status} ${JSON.stringify(json).slice(0, 400)}`);
          seen.add(action);
          reset();
        }
      }
    }

    // Se uma ação nova aparecer, ela precisa passar por aqui.
    assert.deepEqual([...seen].sort(), [
      'absorb', 'accept', 'accept_friend_request', 'accept_payment_plan', 'accept_settlement', 'approve_value', 'block', 'cancel', 'cancel_friend_request', 'cancel_settlement', 'change', 'confirm_payment',
      'contest', 'decline_friend_request', 'decline_payment_plan', 'decline_settlement', 'deny_payment', 'keep_value', 'mute_reminders', 'promise', 'propose_payment_plan', 'propose_value', 'record_payment', 'redistribute',
      'refuse', 'remind', 'report_payment', 'send', 'skip', 'stop', 'withdraw_payment_plan',
    ]);
  });
});
