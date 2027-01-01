'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveFeatureFlags } = require('../src/config');
const { parseNoticeCommand } = require('../src/bot/account-notices');
const { openPanels, withApi } = require('./helpers/api-harness');
const { ALL_FEATURES, USERS, friendsSeed } = require('./helpers/assistant-harness');

// O que acontece na conta da própria pessoa fora da conversa: o que chega no WhatsApp dela, e o que não chega.
const { ana, bia, carlos } = USERS;
const NOON = '2026-09-25T15:00:00.000Z';
const NIGHT = '2026-09-26T01:30:00.000Z'; // 22h30 em São Paulo
const MORNING = '2026-09-26T12:30:00.000Z';
let keys = 0;
const key = () => `chave-de-teste-${String(keys += 1).padStart(6, '0')}`;
const world = (work, { harness = {}, users = { ana }, ...options } = {}) => withApi(async (api) => {
  const panels = await openPanels(api, users);
  const panel = panels.ana;

  await work({
    ...api, panel, panels,
    add: async (amountCents, description, more = {}) => await panel.post('/expenses', { amountCents, description, ...more }, { key: key() }),
    // O envio não segura a resposta: espera ele terminar antes de olhar o que saiu.
    got: async (user = ana) => { await new Promise((resolve) => { setTimeout(resolve, 20); }); return api.takeSent().filter(({ phone }) => phone === user.phone).map(({ message }) => message); },
    talk: async (text) => (await panel.post('/chat/messages', { clientMessageId: key(), text })).reply,
    types: async () => (await panel.get('/notifications')).items.map(({ type }) => type),
    whatsapp: async (text) => await api.say(ana, text),
  });
}, { harness: { seed: friendsSeed(), ...harness }, ...options });

test('avisos da conta: ligar e desligar, dito de vários jeitos, sem confundir com limites e lembretes', () => {
  const all = {
    off: ['desativar avisos', 'parar avisos', 'não quero mais receber avisos', 'para de mandar avisos', 'cancelar notificações do painel', 'desligar os avisos da minha conta'],
    on: ['ativar avisos', 'Ativar notificações', 'quero receber avisos', 'quero avisos no WhatsApp', 'pode me mandar avisos', 'receber notificações do aplicativo'],
    status: ['status dos avisos', 'configurar avisos'],
  };

  Object.entries(all).forEach(([kind, texts]) => texts.forEach((text) => assert.equal(parseNoticeCommand(text), kind, text)));
  ['meus avisos', 'avisos', 'parar lembretes', 'me avise quando eu gastar mais de 300 com mercado', 'ativar fechamento semanal', 'remover alerta mercado', 'quero receber 200 do Carlos', 'avisei o Carlos']
    .forEach((text) => assert.equal(parseNoticeCommand(text), null, text));
  assert.equal(resolveFeatureFlags({}, 'production').accountNotices, true, 'só fala com quem pediu');
  assert.equal(resolveFeatureFlags({ FEATURE_ACCOUNT_NOTICES: 'false' }, 'production').accountNotices, false);
});

test('avisos da conta: sem pedir, nada chega no WhatsApp; a lista do painel mostra do mesmo jeito', async () => {
  await world(async ({ add, got, panel, talk, types, whatsapp }) => {
    await whatsapp('criar meta viagem 100 até dezembro');
    await whatsapp('me avise quando eu gastar mais de 50 no mês');
    await got();
    await talk('guardei 100 para a viagem');
    await add(9000, 'mercado');
    assert.deepEqual(await got(), []);
    assert.deepEqual(await types(), ['limit_exceeded', 'goal_reached']);

    const [limit, goal] = (await panel.get('/notifications')).items;

    assert.deepEqual([limit.text, limit.amountCents, limit.person, limit.resource], ['Você passou do limite de gastos do mês: R$ 90,00 neste mês.', 9000, null, null]);
    assert.deepEqual([goal.text, goal.amountCents], ['Você chegou na meta Viagem: R$ 100,00.', 10000]);
  });
});

test('avisos da conta: ligados, a meta e o limite do painel chegam uma vez; o que foi dito na conversa não se repete', async () => {
  await world(async ({ add, got, panel, talk, types, whatsapp }) => {
    assert.match(await whatsapp('ativar avisos'), /Avisos ligados[\s\S]+No máximo 2 por dia, entre 9h e 21h\. Para parar: \*desativar avisos\*/);
    await whatsapp('criar meta viagem 100 até dezembro');
    await whatsapp('criar meta bike 50 até dezembro');
    await whatsapp('me avise quando eu gastar mais de 50 no mês');
    await got();

    // Na conversa a resposta já conta que a meta foi batida.
    assert.match(await whatsapp('guardei 50 para a bike'), /100%/);
    assert.deepEqual(await got(), []);

    await talk('guardei 100 para a viagem');

    const [goal, ...others] = await got();

    assert.match(goal, /Você chegou na meta Viagem![\s\S]+R\$ 100[\s\S]+Para parar estes avisos: \*desativar avisos\*/);
    assert.deepEqual(others, []);

    const { notes } = await add(4000, 'mercado');

    assert.deepEqual([notes, await got()], [[], []]);

    // Corrigir no painel também pode passar do limite.
    const [{ id }] = (await panel.get('/expenses')).items;

    await panel.patch(`/expenses/${id}`, { amountCents: 8000 }, { key: key() });

    const limit = await got();

    assert.equal(limit.length, 1);
    assert.match(limit[0], /passaram de R\$ 50,00[\s\S]+Total atual: R\$ 80,00/);
    await add(1000, 'pão');
    await talk('tirei 10 da viagem');
    await talk('guardei 10 para a viagem');
    assert.deepEqual(await got(), [], 'a mesma meta e o mesmo limite não avisam de novo');
    assert.deepEqual(await types(), ['limit_exceeded', 'goal_reached', 'goal_reached']);
  });
});

test('avisos da conta: à noite esperam a manhã, são no máximo dois por dia e somem quando deixam de ser verdade', async () => {
  await world(async ({ clock, got, service, talk, types, whatsapp }) => {
    const { outbox } = service.platform;

    await whatsapp('ativar avisos');

    for (const name of ['viagem', 'bike', 'casa', 'moto']) {
      await whatsapp(`criar meta ${name} 100 até dezembro`);
    }

    clock.now = new Date(NIGHT);
    await got();
    await talk('guardei 100 para a viagem');
    await talk('guardei 100 para a bike');
    await talk('guardei 100 para a casa');
    await outbox.flush();
    assert.deepEqual(await got(), [], 'ninguém é acordado');
    assert.deepEqual(await types(), ['goal_reached', 'goal_reached', 'goal_reached'], 'o painel não espera');
    // A bike deixou de estar completa antes de o aviso sair.
    await talk('tirei 30 da bike');
    clock.now = new Date(MORNING);
    await outbox.flush();

    const sent = await got();

    assert.deepEqual([sent.length, /meta Viagem/.test(sent[0])], [1, true]);
    await talk('guardei 100 para a moto');
    assert.deepEqual(await got(), [], 'os dois da manhã já contavam para hoje');
    clock.now = new Date('2026-09-27T12:30:00.000Z');
    await outbox.flush();
    assert.deepEqual(await got(), [], 'o que passou do limite do dia não vira fila');
  });
});

test('avisos da conta: a fatura avisa dois dias antes, uma vez, e não quando já foi paga', async () => {
  const run = async (until) => await world(async (api) => {
    await api.whatsapp('ativar avisos');
    await api.whatsapp('gastei 200 no mercado no cartão Inter');
    await until(api);
  }, { harness: { now: new Date('2026-09-15T15:00:00.000Z') } });

  await run(async ({ clock, got, panel, restart, service, types }) => {
    clock.now = new Date('2026-09-25T15:00:00.000Z');
    await service.accountNotices.runDue();
    assert.deepEqual(await got(), [], 'ainda faltam três dias');
    clock.now = new Date('2026-09-26T11:30:00.000Z');
    assert.deepEqual(await service.accountNotices.runDue(), { checked: 0 }, '8h30 ainda é cedo');
    clock.now = new Date(MORNING);
    assert.deepEqual(await service.accountNotices.runDue(), { checked: 1 });

    const sent = await got();

    assert.equal(sent.length, 1);
    assert.match(sent[0], /\*Fatura Inter\* vence em 28\/09: \*R\$ 200,00\*[\s\S]+paguei a fatura/);
    assert.deepEqual([await types(), (await panel.get('/notifications')).items[0].text], [['invoice_due'], 'Fatura Inter vence em 28/09: R$ 200,00.']);
    assert.deepEqual(await service.accountNotices.runDue(), { checked: 0 });

    const again = restart();

    assert.deepEqual(await again.accountNotices.runDue(), { checked: 0 }, 'nem depois de um reinício');
    clock.now = new Date('2026-09-27T12:30:00.000Z');
    await again.accountNotices.runDue();
    assert.deepEqual(await got(), [], 'no dia seguinte é a mesma fatura');
  });

  await run(async ({ clock, got, service, whatsapp }) => {
    clock.now = new Date('2026-09-22T15:00:00.000Z');
    await whatsapp('paguei 200 da fatura do Inter');
    clock.now = new Date(MORNING);
    await service.accountNotices.runDue();
    assert.deepEqual(await got(), []);
  });
});

test('avisos da conta: desligar vale na hora, pelos dois lados, e com o recurso desligado o bot não promete nada', async () => {
  await world(async ({ clock, got, panel, service, talk, whatsapp }) => {
    assert.deepEqual((await panel.get('/notifications/settings')).settings, { available: true, hours: { from: 9, until: 21 }, maxPerDay: 2, whatsapp: false });

    const on = await panel.patch('/notifications/settings', { whatsapp: true });

    assert.deepEqual([on.changed, on.settings.whatsapp], [true, true]);
    assert.equal((await panel.patch('/notifications/settings', { whatsapp: true })).result, 'already_done');
    await panel.patch('/notifications/settings', { whatsapp: 'talvez' }, { status: 400 });
    assert.match(await whatsapp('status dos avisos'), /estão ligados/);
    await whatsapp('criar meta viagem 100 até dezembro');
    clock.now = new Date(NIGHT);
    await talk('guardei 100 para a viagem');
    assert.match(await whatsapp('desativar avisos'), /Avisos desligados[\s\S]+quando um amigo mexe/);
    assert.equal((await panel.get('/notifications/settings')).settings.whatsapp, false);
    clock.now = new Date(MORNING);
    await got();
    await service.platform.outbox.flush();
    assert.deepEqual(await got(), [], 'o que estava na fila também não sai');
  });

  await world(async ({ got, panel, talk, whatsapp }) => {
    assert.match(await whatsapp('ativar avisos'), /desligados neste momento/);
    await whatsapp('criar meta viagem 100 até dezembro');
    await got();
    await talk('guardei 100 para a viagem');
    assert.deepEqual([await got(), (await panel.get('/notifications/settings')).settings.available], [[], false]);
  }, { features: { ...ALL_FEATURES, accountNotices: false } });
});

test('avisos da conta: se o WhatsApp falhar, o painel responde do mesmo jeito e o aviso sai depois', async () => {
  let down = false;

  await world(async ({ clock, got, service, talk, whatsapp }) => {
    await whatsapp('ativar avisos');
    await whatsapp('criar meta viagem 100 até dezembro');
    await got();
    down = true;
    assert.match(await talk('guardei 100 para a viagem'), /Meta batida/);
    assert.deepEqual(await got(), []);
    down = false;
    clock.now = new Date(Date.parse(NOON) + 15 * 60 * 1000);
    await service.platform.outbox.flush();
    assert.match((await got()).join(), /meta Viagem/);
    await service.platform.outbox.flush();
    assert.deepEqual(await got(), []);
  }, { harness: { sendResult: () => !down } });
});

test('avisos da conta: o aviso do próprio limite não impede "desfazer"', async () => {
  await world(async ({ add, got, panel, talk, whatsapp }) => {
    await whatsapp('ativar avisos');
    await whatsapp('me avise quando eu gastar mais de 50 no mês');
    await add(1000, 'pão');
    await got();
    await talk('gastei 90 no mercado');
    assert.equal((await got()).length, 1);
    await talk('desfazer');
    assert.deepEqual((await panel.get('/expenses')).items.map(({ description }) => description), ['pão']);
  });
});

test('avisos entre pessoas: de madrugada esperam a manhã, ou a pessoa escrever; quem está acordado recebe na hora', async () => {
  await world(async ({ clock, got, panels, say, service }) => {
    const { outbox } = service.platform;
    const people = (await panels.ana.get('/friends')).items;
    const idOf = (name) => people.find((person) => person.name === name).id;
    const charge = async (name, description) => await panels.ana.post('/charges', { description, participants: [{ amountCents: 3000, personId: idOf(name) }] }, { key: key(), status: 201 });

    // 22h30: entre pessoas, ainda é hora.
    clock.now = new Date(NIGHT);
    await got(carlos);
    assert.equal((await charge('Carlos', 'Pizza')).notified, true);
    assert.equal((await got(carlos)).length, 1);

    clock.now = new Date('2026-09-26T05:30:00.000Z'); // 2h30
    assert.equal((await charge('Carlos', 'Uber')).notified, false);
    assert.equal((await charge('Bia', 'Bar')).notified, false);
    await outbox.flush();
    assert.deepEqual(await got(carlos), []);
    // A Bia escreveu: está acordada, e recebe o que esperava e o que vier em seguida.
    await say(bia, 'oi');
    await outbox.flush();
    assert.match((await got(bia)).join(), /Bar/);
    assert.equal((await charge('Bia', 'Táxi')).notified, true);
    await got(bia);
    clock.now = new Date(MORNING);
    await outbox.flush();
    assert.match((await got(carlos)).join(), /Uber/);
    await outbox.flush();
    assert.deepEqual([await got(carlos), await got(bia)], [[], []]);
  }, { users: { ana, bia, carlos } });
});

test('avisos da conta: o convite para ligar vai uma vez só, junto com o aviso de que alguém entrou com o PIN', async () => {
  await world(async ({ call, clock, got, whatsapp }) => {
    const enter = async () => {
      const [pin] = (await whatsapp('pin')).match(/(?<!\d)\d{8}(?!\d)/);

      assert.equal((await call('/auth/pin', { body: { device: 'Navegador', phone: ana.phone, pin } })).status, 200);
      clock.now = new Date(+clock.now + 2 * 60 * 1000);

      return (await got()).join('\n');
    };

    await got();
    assert.match(await enter(), /Entraram na sua conta pelo painel[\s\S]+desconectar todos os aparelhos[\s\S]+Envie \*ativar avisos\*/);

    const second = await enter();

    assert.match(second, /Entraram na sua conta/);
    assert.doesNotMatch(second, /ativar avisos/);
  });
});

test('avisos da conta: na API oficial, fora das 24 horas o aviso espera a pessoa escrever, e só sai se ainda for verdade', async () => {
  let isOpen = true;

  await world(async ({ clock, got, service, talk, whatsapp }) => {
    const { outbox } = service.platform;

    await whatsapp('ativar avisos');
    await whatsapp('criar meta viagem 100 até dezembro');
    await whatsapp('criar meta bike 100 até dezembro');
    await got();
    isOpen = false;
    await talk('guardei 100 para a viagem');
    await talk('guardei 100 para a bike');
    await talk('tirei 50 da bike');
    clock.now = new Date(Date.parse(NOON) + 60 * 60 * 1000);
    await outbox.flush();
    assert.deepEqual(await got(), []);
    isOpen = true;
    await whatsapp('oi');
    await outbox.flush();

    const sent = await got();

    assert.equal(sent.length, 1);
    assert.match(sent[0], /meta Viagem/);
  }, { harness: { sendResult: () => (isOpen ? true : { id: null, ok: false, reason: 'fora_da_janela' }) } });
});
