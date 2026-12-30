'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ALPHABET } = require('../src/social/friend-pin');
const { openPanels, withApi } = require('./helpers/api-harness');
const { ALL_FEATURES, USERS, baseSeed, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;

// O servidor com os três painéis abertos. Sem dizer nada, ninguém é amigo de ninguém.
const world = (work, { features = {}, seed = baseSeed(), users = { ana, bia, carlos } } = {}) => withApi(async (api) => await work({ ...api, ...await openPanels(api, users) }), {
  features, harness: { seed },
});
const names = ({ items }) => items.map(({ name }) => name);

test('PIN de amizade: é sempre o mesmo até a pessoa trocar, e o antigo para de funcionar', async () => {
  await world(async ({ ana, bia }) => {
    const { createdAt, pin, share } = await ana.get('/friend-pin');

    assert.match(pin, /^SM-[2-9A-HJKMNP-Z]{6}$/);
    assert.ok(createdAt);
    assert.match(share.text, new RegExp(pin));
    assert.equal((await ana.get('/friend-pin')).pin, pin);
    assert.equal((await bia.post('/friend-requests/preview', { pin })).person.name, 'Ana');

    const changed = await ana.post('/friend-pin/regenerate');

    assert.equal(changed.result, 'regenerated');
    assert.notEqual(changed.pin, pin);
    assert.equal((await bia.post('/friend-requests/preview', { pin }, { status: 404 })).error.code, 'person_not_found');
    // Minúsculas, espaços e sem o traço: é o que as pessoas digitam.
    assert.equal((await bia.post('/friend-requests/preview', { pin: changed.pin.toLowerCase().replace('-', ' ') })).status, 'found');
  });
});

test('trocar o PIN sem parar tem limite por dia', async () => {
  await world(async ({ ana }) => {
    const before = [];

    for (let turn = 0; turn < 5; turn += 1) {
      before.push((await ana.post('/friend-pin/regenerate')).pin);
    }

    assert.equal(new Set(before).size, 5);
    assert.equal((await ana.post('/friend-pin/regenerate', {}, { status: 429 })).error.code, 'daily_limit');
    assert.equal((await ana.get('/friend-pin')).pin, before.at(-1));
  });
});

test('convite pelo painel: a prévia não envia nada, e o convite chega no WhatsApp para ser respondido lá', async () => {
  await world(async ({ ana, carlos, say, takeSent }) => {
    const { pin } = await carlos.get('/friend-pin');
    const preview = await ana.post('/friend-requests/preview', { pin });

    assert.deepEqual([preview.status, preview.person.name, preview.person.isFriend, preview.phoneEnding], ['found', 'Carlos', false, null]);
    assert.deepEqual(takeSent(), []);
    assert.deepEqual((await ana.get('/friend-requests')).items, []);

    const sent = await ana.post('/friend-requests', { pin }, { status: 201 });

    assert.deepEqual([sent.changed, sent.result, sent.notified, sent.request.direction, sent.request.status, sent.request.person.name], [true, 'sent', true, 'sent', 'pending', 'Carlos']);
    assert.ok(sent.request.expiresAt > sent.request.createdAt);
    assert.equal(takeSent().filter(({ phone }) => phone === carlos.user.phone).length, 1);

    // O mesmo convite de novo não vira outro, nem outro aviso.
    const again = await ana.post('/friend-requests', { pin }, { status: 200 });

    assert.deepEqual([again.changed, again.result, again.request.id], [false, 'already_sent', sent.request.id]);
    assert.deepEqual(takeSent(), []);

    const [received] = (await carlos.get('/friend-requests?direction=received')).items;

    assert.deepEqual([received.direction, received.person.name], ['received', 'Ana']);
    assert.deepEqual((await carlos.get('/friend-requests?direction=sent')).items, []);
    await say(carlos.user, '1');
    assert.deepEqual(names(await ana.get('/friends')), ['Carlos']);
    assert.deepEqual(names(await carlos.get('/friends')), ['Ana']);
    assert.deepEqual((await ana.get('/friend-requests')).items, []);
    assert.equal((await ana.post('/friend-requests/preview', { pin })).status, 'already_friends');
    assert.equal((await ana.post('/friend-requests', { pin })).result, 'already_friends');
  });
});

test('aceitar no painel: a amizade vale na hora nos dois lados e quem convidou é avisado no WhatsApp', async () => {
  await world(async ({ ana, carlos, say, takeSent }) => {
    await say(ana.user, `adicionar amigo ${(await carlos.get('/friend-pin')).pin}`);
    await say(ana.user, 'sim');
    takeSent();

    const [request] = (await carlos.get('/friend-requests')).items;
    const opened = await carlos.get(`/friend-requests/${request.id}`);

    assert.deepEqual(opened.request, request);

    // Quem convidou não aceita no lugar do outro, e quem foi convidado não "desfaz" o convite que não é dele.
    const [mine] = (await ana.get('/friend-requests')).items;

    assert.notEqual(mine.id, request.id, 'cada um vê o pedido com um identificador próprio');
    assert.equal((await ana.post(`/friend-requests/${mine.id}/accept`, {}, { status: 403 })).error.code, 'not_your_role');
    assert.equal((await carlos.post(`/friend-requests/${request.id}/cancel`, {}, { status: 403 })).error.code, 'not_your_role');
    assert.equal((await ana.post(`/friend-requests/${request.id}/accept`, {}, { status: 404 })).error.code, 'not_found');

    const accepted = await carlos.post(`/friend-requests/${request.id}/accept`);

    assert.deepEqual([accepted.changed, accepted.result, accepted.notified, accepted.friend.name, accepted.friend.status], [true, 'accepted', true, 'Ana', 'active']);
    assert.match(takeSent().find(({ phone }) => phone === ana.user.phone).message, /Carlos/);

    const again = await carlos.post(`/friend-requests/${request.id}/accept`);

    assert.deepEqual([again.changed, again.result], [false, 'already_friends']);
    assert.deepEqual(takeSent(), [], 'tocar duas vezes no botão não avisa duas vezes');
    assert.match(await say(ana.user, 'meus amigos'), /Carlos/);
  });
});

test('recusar e desistir do convite: tocar de novo não é um erro, e o convite some dos dois lados', async () => {
  await world(async ({ ana, bia, carlos }) => {
    const { pin } = await ana.get('/friend-pin');

    await bia.post('/friend-requests', { pin });
    await carlos.post('/friend-requests', { pin });

    const [fromCarlos, fromBia] = [(await ana.get('/friend-requests')).items].map((items) => ['Carlos', 'Beatriz'].map((name) => items.find(({ person }) => person.name === name)))[0];

    assert.deepEqual([(await ana.post(`/friend-requests/${fromBia.id}/decline`)).result, (await ana.post(`/friend-requests/${fromBia.id}/decline`)).result], ['declined', 'already_declined']);
    assert.deepEqual((await bia.get('/friend-requests')).items, []);

    const [own] = (await carlos.get('/friend-requests')).items;

    assert.equal((await carlos.post(`/friend-requests/${own.id}/cancel`)).result, 'cancelled');
    assert.equal((await carlos.post(`/friend-requests/${own.id}/cancel`, {}, { status: 409 })).error.code, 'nothing_to_answer');
    assert.equal((await ana.post(`/friend-requests/${fromCarlos.id}/accept`, {}, { status: 409 })).error.code, 'nothing_to_answer', 'o convite foi desfeito antes');
    assert.equal((await ana.get(`/friend-requests/${fromCarlos.id}`, { status: 404 })).error.code, 'not_found');
    assert.deepEqual((await ana.get('/friend-requests')).items, []);
    assert.deepEqual((await ana.get('/friends')).items, []);
  });
});

test('dois convites cruzados viram amizade, e um convite que venceu não é mais aceito', async () => {
  await world(async (api) => {
    const { ana, bia, carlos, clock } = api;

    await ana.post('/friend-requests', { pin: (await carlos.get('/friend-pin')).pin });

    const crossed = await carlos.post('/friend-requests', { pin: (await ana.get('/friend-pin')).pin });

    assert.deepEqual([crossed.changed, crossed.result, crossed.friend.name], [true, 'accepted', 'Ana']);

    await bia.post('/friend-requests', { pin: (await ana.get('/friend-pin')).pin });

    const [late] = (await ana.get('/friend-requests')).items;

    clock.now = new Date(Date.parse(late.expiresAt) + 1000);

    const { ana: later } = await openPanels(api, { ana: ana.user });

    assert.equal((await later.post(`/friend-requests/${late.id}/accept`, {}, { status: 409 })).error.code, 'expired');
    assert.deepEqual((await later.get('/friend-requests')).items, []);
  });
});

test('convite para um número sem conta: só sai se a pessoa pedir, e espera quem ainda vai chegar', async () => {
  await world(async ({ ana, sent }) => {
    const preview = await ana.post('/friend-requests/preview', { phone: '(11) 98765-4321' });

    assert.deepEqual(preview, { person: null, phoneEnding: '4321', status: 'no_account' });

    const refused = await ana.post('/friend-requests', { phone: '(11) 98765-4321' }, { status: 404 });

    assert.deepEqual([refused.error.code, refused.phoneEnding], ['no_account', '4321']);

    const waiting = await ana.post('/friend-requests', { inviteIfMissing: true, phone: '(11) 98765-4321' }, { status: 201 });

    assert.deepEqual([waiting.result, waiting.notified, waiting.request.status, waiting.request.person, waiting.request.phoneEnding], ['waiting_signup', null, 'waiting_signup', null, '4321']);
    assert.ok(!sent.some(({ phone }) => phone.endsWith('987654321')), 'quem não tem conta não recebe mensagem do robô');
    assert.equal((await ana.get('/friend-requests')).items[0].id, waiting.request.id);
    assert.equal((await ana.post(`/friend-requests/${waiting.request.id}/cancel`)).result, 'cancelled');
    assert.deepEqual((await ana.get('/friend-requests')).items, []);
  });
});

test('PIN inválido, desconhecido ou da própria pessoa: cada um com a sua resposta, e procurar tem limite', async () => {
  await world(async ({ ana, call }) => {
    const { pin } = await ana.get('/friend-pin');
    const errorOf = async (body, status) => (await ana.post('/friend-requests/preview', body, { status })).error;

    assert.equal((await errorOf({ pin }, 422)).code, 'yourself');
    assert.equal((await errorOf({ phone: ana.user.phone }, 422)).code, 'yourself');
    assert.deepEqual((await errorOf({ pin: 'SM-1' }, 400)).fields, { pin: 'invalid' });
    assert.deepEqual((await errorOf({ phone: '123' }, 400)).fields, { phone: 'invalid' });
    assert.deepEqual((await errorOf({}, 400)).fields, { pin: 'required' });
    assert.deepEqual((await errorOf({ phone: '11987654321', pin }, 400)).fields, { phone: 'only_one', pin: 'only_one' });
    assert.deepEqual((await errorOf({ tag: '222222' }, 400)).fields, { tag: 'unknown' }, 'o código interno de uma conta não é um jeito de achar ninguém');

    // Testar PINs até achar alguém não funciona: depois de alguns erros, só no dia seguinte.
    const answers = [];

    for (let turn = 0; turn < 31; turn += 1) {
      const { json, status } = await call('/friend-requests/preview', { body: { pin: `SM-${ALPHABET[turn % ALPHABET.length]}K7P9X` }, token: ana.token });

      answers.push(`${status} ${json.error.code}`);
    }

    assert.deepEqual([...new Set(answers)], ['404 person_not_found', '429 daily_limit']);
    assert.ok(answers.indexOf('429 daily_limit') <= 10, 'o limite vem cedo');
  });
});

test('bloquear: a outra pessoa não fica sabendo e não acha mais quem a bloqueou', async () => {
  await world(async ({ ana, carlos, takeSent }) => {
    const pin = (await ana.get('/friend-pin')).pin;
    const [friend] = (await ana.get('/friends')).items.filter(({ name }) => name === 'Carlos');

    takeSent();

    const blocked = await ana.post(`/friends/${friend.id}/block`);

    assert.deepEqual([blocked.changed, blocked.result, blocked.friend.status], [true, 'blocked', 'blocked']);
    assert.equal((await ana.post(`/friends/${friend.id}/block`)).changed, false);
    assert.deepEqual(takeSent(), []);
    assert.deepEqual([names(await ana.get('/friends')), names(await ana.get('/friends?status=blocked'))], [['Bia'], ['Carlos']]);
    assert.deepEqual((await carlos.get('/friends')).items, []);
    assert.equal((await carlos.post('/friend-requests', { pin }, { status: 404 })).error.code, 'person_not_found', 'igual a um PIN que não existe');
    assert.equal((await ana.post('/friend-requests', { personId: friend.id }, { status: 409 })).error.code, 'blocked_by_you');
    assert.equal((await ana.delete(`/friends/${friend.id}/block`)).result, 'unblocked');
    assert.equal((await ana.delete(`/friends/${friend.id}/block`)).changed, false);
    assert.deepEqual(names(await ana.get('/friends?status=blocked')), []);
    assert.equal((await ana.post('/friend-requests', { personId: friend.id }, { status: 201 })).result, 'sent');
  }, { seed: friendsSeed() });
});

test('perfil do amigo: o apelido é de quem deu, e nada da vida financeira dele aparece', async () => {
  const seed = friendsSeed();

  Object.assign(seed.grupos.SALVAMONEY.usuarios['222222'], {
    cartoes: { c1: { apelido: 'Cartão secreto', diaFechamento: 1, diaVencimento: 8 } }, gastos: { '2026_8': { g1: { cat: 'Lazer', date: '2026-09-20', desc: 'segredo', value: 77 } } },
    perfilFinanceiro: { rendaMensal: 9999 }, saldo: 12345,
  });

  await world(async ({ ana, carlos }) => {
    const [bia, friend] = (await ana.get('/friends')).items;

    assert.deepEqual(Object.keys(friend), ['id', 'name', 'nickname', 'firstName', 'phoneEnding', 'status', 'since', 'balance']);
    assert.deepEqual(friend.balance, { awaitingThemCents: 0, awaitingYouCents: 0, netCents: 0, openCharges: 0, paidCharges: 0, toPayCents: 0, toReceiveCents: 0 });
    assert.doesNotMatch(JSON.stringify([friend, await ana.get(`/friends/${friend.id}`)]), /9999|12345|segredo|secreto|Lima|phone":/i);

    const renamed = await ana.patch(`/friends/${friend.id}`, { nickname: 'carlos trabalho' });

    assert.deepEqual([renamed.result, renamed.friend.name, renamed.friend.firstName], ['renamed', 'Carlos Trabalho', 'Carlos']);
    assert.equal((await ana.patch(`/friends/${bia.id}`, { nickname: 'Carlos Trabalho' }, { status: 409 })).error.code, 'nickname_taken');

    const invalid = await ana.patch(`/friends/${bia.id}`, { nickname: 'pix' }, { status: 400 });

    assert.deepEqual([invalid.error.fields, invalid.detail], [{ nickname: 'invalid' }, '"pix" é uma palavra reservada. Escolha outro apelido.']);
    assert.equal((await carlos.get('/friends')).items[0].name, 'Ana', 'o apelido não muda nada do outro lado');
    assert.deepEqual(names(await ana.get('/friends?q=TRABÁLHO')), ['Carlos Trabalho']);
    assert.deepEqual(names(await ana.get('/friends?q=beatriz')), ['Bia'], 'também acha pelo nome');
  }, { seed });
});

test('cada pessoa tem identificadores só dela: o que um vê não serve na conta do outro', async () => {
  await world(async ({ ana, bia, carlos }) => {
    const seenByAna = (await ana.get('/friends')).items;
    const [anaForBia] = (await bia.get('/friends')).items;
    const [anaForCarlos] = (await carlos.get('/friends')).items;

    assert.notEqual(anaForBia.id, anaForCarlos.id, 'comparando as telas, os dois não descobrem que conhecem a mesma pessoa');

    for (const { id } of seenByAna) {
      assert.equal((await carlos.get(`/friends/${id}`, { status: 404 })).error.code, 'person_not_found');
      await carlos.patch(`/friends/${id}`, { nickname: 'Novo' }, { status: 404 });
      await carlos.delete(`/friends/${id}`, { status: 404 });
      await carlos.post(`/friends/${id}/block`, {}, { status: 404 });
      await carlos.post('/friend-requests', { personId: id }, { status: 404 });
    }
  }, { seed: friendsSeed() });
});

test('desfazer a amizade não apaga as contas: o painel mostra o que continua em aberto', async () => {
  await world(async ({ ana, carlos, say }) => {
    await say(ana.user, 'dividir pizza de 100 com Carlos no pix');
    await say(ana.user, 'sim');
    await say(carlos.user, '1');

    const friend = (await ana.get('/friends')).items.find(({ name }) => name === 'Carlos');

    assert.deepEqual([friend.balance.toReceiveCents, friend.balance.netCents, friend.balance.openCharges], [5000, 5000, 1]);

    const removed = await ana.delete(`/friends/${friend.id}`);

    assert.deepEqual([removed.changed, removed.result, removed.balance.toReceiveCents], [true, 'removed', 5000]);
    assert.equal((await ana.delete(`/friends/${friend.id}`)).changed, false);
    assert.deepEqual((await carlos.get('/friends')).items, []);

    const [charge] = (await carlos.get('/charges')).items;

    assert.deepEqual([charge.remainingCents, charge.person.isFriend], [5000, false]);
    await carlos.post(`/charges/${charge.id}/payments`, {}, { key: 'pagar-ex-amigo', status: 201 });
    assert.equal((await ana.get('/payments')).items[0].amountCents, 5000, 'a dívida ainda pode ser paga');
  }, { seed: friendsSeed() });
});

test('com a parte de amigos desligada no servidor, as rotas não existem; sem as divisões, só as de amigos', async () => {
  const paths = ['/friend-pin', '/friends', '/friend-requests'];
  const shared = ['/splits', '/charges', '/charges/summary', '/payments', '/pending', '/pending/summary', '/notifications', '/settlements', '/recurring-splits', '/cards', '/reminder-settings'];

  await world(async ({ ana }) => {
    for (const path of [...paths, ...shared]) {
      assert.equal((await ana.get(path, { status: 404 })).error.code, 'not_found', path);
    }
  }, { features: { ...ALL_FEATURES, friends: false }, users: { ana } });
  await world(async ({ ana }) => {
    assert.equal((await ana.get('/friends')).items[0].balance, undefined);

    for (const path of shared) {
      await ana.get(path, { status: 404 });
    }
  }, { features: { ...ALL_FEATURES, splits: false }, seed: friendsSeed(), users: { ana } });
});
