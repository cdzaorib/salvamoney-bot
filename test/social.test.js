'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ALPHABET, createFriendPins, normalizeFriendPin, readFriendPin } = require('../src/social/friend-pin');
const { INVITE_TTL_MS, fromCopies, pairKey } = require('../src/social/friendships');
const { USERS, baseSeed, createHarness, friendsSeed } = require('./helpers/assistant-harness');
const { createFakeFirebase } = require('./helpers/fake-firebase');

const { ana, bia, carlos } = USERS;
const DAY = 24 * 60 * 60 * 1000;
const me = (user) => ({ phone: user.phone, tag: user.tag });
const PAIR = `amizades/${pairKey(ana.tag, carlos.tag)}`;

// As duas pontas (WhatsApp e painel) usam este mesmo serviço: aqui ele é chamado direto, como a API faz.
function start(options = {}) {
  const harness = createHarness({ seed: baseSeed(), ...options });

  return { ...harness, harness, social: harness.service.platform.social };
}

const stateOf = (world, user, other) => world.userValue(user, `amigos/${other.tag}/estado`) ?? null;

// ─── O PIN ────────────────────────────────────────────────
test('PIN de amizade: tem o formato combinado, é sorteado, único por pessoa e dura até ser trocado', async () => {
  const world = start();
  const pins = await Promise.all([ana, bia, carlos].map(async (user) => (await world.social.myPin(me(user))).pin));

  pins.forEach((pin) => assert.match(pin, new RegExp(`^SM-[${ALPHABET}]{6}$`)));
  assert.equal(new Set(pins).size, 3);
  assert.equal((await world.social.myPin(me(ana))).pin, pins[0], 'pedir de novo não troca');
  world.restart();
  assert.equal((await world.service.platform.social.myPin(me(ana))).pin, pins[0], 'nem reiniciar o servidor');
  // Nada da pessoa entra no PIN, e o índice guarda só de quem ele é.
  pins.forEach((pin, index) => assert.deepEqual(Object.keys(world.firebase.getValue(`pinsAmizade/${pin}`)).sort(), ['em', 'tag'], `${index}`));
  assert.doesNotMatch(pins.join(), /111111|222222|333333|1111$|2222$|3333$/);
});

test('PIN de amizade: dois pedidos ao mesmo tempo criam um só, e um sorteio repetido não toma o PIN de ninguém', async () => {
  const world = start({ firebaseOptions: { optimisticTransactions: true } });
  const [first, second] = await Promise.all([world.social.myPin(me(ana)), world.social.myPin(me(ana))]);

  assert.equal(first.pin, second.pin);
  assert.deepEqual(Object.keys(world.firebase.data.pinsAmizade).filter((pin) => world.firebase.getValue(`pinsAmizade/${pin}`)), [first.pin], 'nenhum PIN órfão');

  // O gerador repete o primeiro sorteio: a segunda pessoa precisa receber outro.
  const firebase = createFakeFirebase(baseSeed());
  const draws = [...'234BCD', ...'234BCD', ...'567FGH'].map((letter) => ALPHABET.indexOf(letter));
  const pins = createFriendPins({ db: {}, firebaseOps: firebase.ops, randomInt: () => draws.shift() });

  assert.equal((await pins.ensure(ana.tag)).pin, 'SM-234BCD');
  assert.equal((await pins.ensure(carlos.tag)).pin, 'SM-567FGH');
  assert.equal(await pins.resolve('SM-234BCD'), ana.tag);
});

test('PIN de amizade: um código que a conversa leria como dinheiro nunca é sorteado', async () => {
  // "69K" é 69 mil, e "RS2345" é "R$ 2345": quem recebesse um PIN assim não conseguiria usá-lo no WhatsApp.
  const draws = [...'5PB69K', ...'RS2345', ...'4RS567', ...'7K4P9X'].map((letter) => ALPHABET.indexOf(letter));
  const pins = createFriendPins({ db: {}, firebaseOps: createFakeFirebase(baseSeed()).ops, randomInt: () => draws.shift() });

  assert.equal((await pins.ensure(ana.tag)).pin, 'SM-7K4P9X');
});

test('PIN de amizade: trocar invalida o anterior na hora e não desfaz nenhuma amizade', async () => {
  const world = start({ seed: friendsSeed() });
  const old = (await world.social.myPin(me(carlos))).pin;
  const changed = await world.social.newPin(me(carlos));

  assert.equal(changed.code, 'changed');
  assert.notEqual(changed.pin, old);
  assert.deepEqual(await world.social.find(me(bia), { pin: old }), { code: 'not_found' });
  assert.equal((await world.social.find(me(bia), { pin: changed.pin })).code, 'found');
  assert.equal(stateOf(world, ana, carlos), 'ativa');

  // Há um limite de trocas por dia, e ele não mexe no PIN que está valendo.
  for (let count = 0; count < 4; count += 1) {
    assert.equal((await world.social.newPin(me(carlos))).code, 'changed');
  }

  const last = await world.social.newPin(me(carlos));

  assert.equal(last.code, 'limit');
  assert.equal((await world.social.find(me(bia), { pin: last.pin })).code, 'found');
});

test('PIN de amizade: a leitura aceita como as pessoas escrevem e não confunde com outras palavras', () => {
  for (const typed of ['SM-7K4P9X', 'sm-7k4p9x', 'SM 7K4P9X', 'sm7k4p9x', 'SM–7K4P9X', ' o pin dele é SM-7K4P9X. ']) {
    assert.deepEqual(readFriendPin(typed), { pin: 'SM-7K4P9X' }, typed);
  }

  assert.equal(normalizeFriendPin('7k4p9x'), 'SM-7K4P9X', 'sem o SM, quando já se sabe que é um PIN');
  assert.equal(readFriendPin('7k4p9x'), null, 'sem o SM, no meio da conversa, não é nada');
  for (const typed of ['smartphone', 'SMARTV 500', 'comprei no smiles', '123456', 'SM', 'resumo do mês', '12345678']) {
    assert.equal(readFriendPin(typed), null, typed);
  }

  for (const typed of ['SM-7K4P9', 'SM-7K4P9XX', 'SM-0O1I23']) {
    assert.deepEqual(readFriendPin(typed), { malformed: true }, typed);
  }
});

test('PIN de amizade: um código errado não diz se a pessoa existe, e errar demais trava a busca até o outro dia', async () => {
  const world = start();
  const right = (await world.social.myPin(me(carlos))).pin;

  assert.deepEqual(await world.social.find(me(ana), { pin: 'SM-1' }), { code: 'invalid' });
  assert.deepEqual(await world.social.find(me(ana), { pin: (await world.social.myPin(me(ana))).pin }), { code: 'self' });

  for (let count = 0; count < 10; count += 1) {
    assert.deepEqual(await world.social.find(me(ana), { pin: 'SM-222222'.replace('222222', '22222B') }), { code: 'not_found' });
  }

  assert.deepEqual(await world.social.find(me(ana), { pin: right }), { code: 'limit' }, 'nem o certo passa depois de tantos erros');
  assert.deepEqual(await world.social.find(me(ana), { tag: carlos.tag }), { code: 'limit' }, 'o código antigo de 6 números conta no mesmo limite');
  world.restart();
  assert.deepEqual(await world.service.platform.social.find(me(ana), { pin: right }), { code: 'limit' }, 'reiniciar não zera a conta');
  assert.equal((await world.social.find(me(bia), { pin: right })).code, 'found', 'o limite é de quem errou');

  world.clock.now = new Date(world.clock.now.getTime() + DAY);
  assert.equal((await world.social.find(me(ana), { pin: right })).code, 'found');
});

test('busca de pessoas: devolve só o primeiro nome, e as buscas do dia têm limite mesmo quando acertam', async () => {
  const world = start();
  const { pin } = await world.social.myPin(me(carlos));
  const found = await world.social.find(me(ana), { pin });

  assert.deepEqual(found, { code: 'found', friend: { apelido: null, primeiroNome: 'Carlos', tag: carlos.tag } });

  for (let count = 0; count < 29; count += 1) {
    assert.equal((await world.social.find(me(ana), { phone: carlos.phone })).code, 'found');
  }

  assert.deepEqual(await world.social.find(me(ana), { phone: bia.phone }), { code: 'limit' });
});

// ─── CONVITES ─────────────────────────────────────────────
test('convites: os dois se convidam ao mesmo tempo e viram amigos uma vez só', async () => {
  for (let round = 0; round < 5; round += 1) {
    const world = start({ firebaseOptions: { optimisticTransactions: true } });
    const results = await Promise.all([
      world.social.request(me(ana), carlos.tag, { origin: 'pin' }),
      world.social.request(me(carlos), ana.tag, { origin: 'pin' }),
    ]);

    assert.deepEqual(results.map(({ code }) => code).sort(), ['accepted', 'sent']);
    assert.deepEqual([stateOf(world, ana, carlos), stateOf(world, carlos, ana)], ['ativa', 'ativa']);
    assert.equal(world.firebase.getValue(`${PAIR}/estado`), 'ativa');
    assert.deepEqual(world.firebase.getValue(`${PAIR}/historico`).map(({ acao }) => acao), ['enviada', 'aceita']);
    assert.equal(world.userValue(ana, `amigos/${carlos.tag}/id`), world.userValue(carlos, `amigos/${ana.tag}/id`), 'a amizade é uma só');
    // Um convite e um "aceitou", no máximo: ninguém recebe duas vezes o mesmo aviso.
    assert.ok(world.takeSent().length <= 2);
  }
});

test('convites: repetir o pedido, mesmo ao mesmo tempo, não cria outro convite nem outro aviso', async () => {
  const world = start({ firebaseOptions: { optimisticTransactions: true } });
  const results = await Promise.all([1, 2, 3].map(() => world.social.request(me(ana), carlos.tag)));

  assert.deepEqual(results.map(({ code }) => code).sort(), ['sent', 'sent_before', 'sent_before']);
  assert.equal(world.takeSent().length, 1);
  assert.equal((await world.social.request(me(ana), carlos.tag)).code, 'sent_before');
  assert.deepEqual(world.takeSent(), []);
  assert.equal(world.firebase.getValue(`${PAIR}/historico`).length, 1);
});

test('convites: ninguém convida a si mesmo, por nenhum caminho', async () => {
  const world = start();
  const { pin } = await world.social.myPin(me(ana));

  assert.equal((await world.social.find(me(ana), { pin })).code, 'self');
  assert.equal((await world.social.find(me(ana), { phone: ana.phone })).code, 'self');
  assert.equal((await world.social.find(me(ana), { tag: ana.tag })).code, 'self');
  assert.equal((await world.social.request(me(ana), ana.tag)).code, 'self');
  assert.equal(world.firebase.data.amizades, undefined);
  assert.match(await world.say(ana, `adicionar amigo ${pin}`), /^Esse código é o seu\. 🙂/);
});

test('convites: aceitar, recusar e cancelar mudam os dois lados; o que já foi respondido não muda de novo', async () => {
  const accepted = start();

  await accepted.social.request(me(ana), carlos.tag);
  assert.equal((await accepted.social.accept(me(ana), carlos.tag)).code, 'not_found', 'quem convidou não aceita por quem recebeu');
  assert.equal((await accepted.social.accept(me(carlos), ana.tag)).code, 'accepted');
  assert.deepEqual([stateOf(accepted, ana, carlos), stateOf(accepted, carlos, ana)], ['ativa', 'ativa']);
  assert.equal((await accepted.social.decline(me(carlos), ana.tag)).code, 'not_found');
  assert.equal((await accepted.social.cancel(me(ana), carlos.tag)).code, 'not_found');
  assert.equal(stateOf(accepted, ana, carlos), 'ativa');

  const declined = start();

  await declined.social.request(me(ana), carlos.tag);
  assert.equal((await declined.social.decline(me(carlos), ana.tag)).code, 'declined');
  assert.deepEqual([stateOf(declined, ana, carlos), stateOf(declined, carlos, ana)], ['recusada', 'recusada']);
  assert.equal((await declined.social.accept(me(carlos), ana.tag)).code, 'not_found');

  const cancelled = start();

  await cancelled.social.request(me(ana), carlos.tag);
  assert.equal((await cancelled.social.cancel(me(carlos), ana.tag)).code, 'not_found', 'só quem enviou cancela');
  assert.equal((await cancelled.social.cancel(me(ana), carlos.tag)).code, 'cancelled');
  assert.deepEqual([stateOf(cancelled, ana, carlos), stateOf(cancelled, carlos, ana)], ['cancelada', 'cancelada']);
  assert.equal((await cancelled.social.accept(me(carlos), ana.tag)).code, 'not_found');
});

test('convites: aceitar e cancelar no mesmo instante deixam um resultado só, igual para os dois', async () => {
  for (let round = 0; round < 5; round += 1) {
    const world = start({ firebaseOptions: { optimisticTransactions: true } });

    await world.social.request(me(ana), carlos.tag);

    const [accept, cancel] = await Promise.all([world.social.accept(me(carlos), ana.tag), world.social.cancel(me(ana), carlos.tag)]);

    assert.equal([accept.code, cancel.code].filter((code) => code === 'not_found').length, 1, `${accept.code} ${cancel.code}`);
    assert.equal(stateOf(world, ana, carlos), stateOf(world, carlos, ana));
    assert.equal(stateOf(world, ana, carlos), accept.code === 'accepted' ? 'ativa' : 'cancelada');
  }
});

test('convites: sem resposta em 30 dias, o convite vence sozinho e não pode mais ser aceito', async () => {
  const world = start();

  await world.social.request(me(ana), carlos.tag);
  world.clock.now = new Date(world.clock.now.getTime() + INVITE_TTL_MS + 1000);

  assert.equal((await world.social.accept(me(carlos), ana.tag)).code, 'expired');
  assert.deepEqual([stateOf(world, ana, carlos), stateOf(world, carlos, ana)], ['expirada', 'expirada']);

  // Também some da lista de quem enviou, sem ninguém ter mexido nele.
  const listed = start();

  await listed.social.request(me(ana), carlos.tag);
  assert.equal((await listed.social.overview(me(ana))).sent.length, 1);
  listed.clock.now = new Date(listed.clock.now.getTime() + INVITE_TTL_MS + 1000);
  assert.equal((await listed.social.overview(me(ana))).sent.length, 0);
  assert.equal(listed.firebase.getValue(`${PAIR}/estado`), 'expirada');
  assert.equal((await listed.social.request(me(ana), carlos.tag)).code, 'sent', 'e dá para convidar de novo');
});

test('convites: há um limite de avisos por dia também para quem recebe; o convite fica guardado', async () => {
  const seed = baseSeed();

  for (let index = 0; index < 12; index += 1) {
    const tag = String(500001 + index);
    const phone = `55119400000${String(index).padStart(2, '0')}`;

    seed.grupos.SALVAMONEY.usuarios[tag] = { nome: `Pessoa ${index}`, phone, tag };
    seed.users[phone] = { name: `Pessoa ${index}`, phone, shareTag: tag, tag };
  }

  const world = start({ seed });
  const results = [];

  for (let index = 0; index < 12; index += 1) {
    results.push(await world.social.request({ phone: `55119400000${String(index).padStart(2, '0')}`, tag: String(500001 + index) }, carlos.tag));
  }

  assert.deepEqual([...new Set(results.map(({ code }) => code))], ['sent']);
  assert.equal(world.takeSent().length, 10);
  assert.deepEqual(results.slice(10).map(({ notified }) => notified), [false, false]);
  assert.equal((await world.social.overview(me(carlos))).received.length, 12);
});

// ─── BLOQUEIO E REMOÇÃO ───────────────────────────────────
test('bloqueio: encerra a amizade, some da busca e nenhum convite passa, sem contar para a outra pessoa', async () => {
  const world = start({ seed: friendsSeed() });
  const { pin } = await world.social.myPin(me(ana));

  assert.equal((await world.social.block(me(ana), carlos.tag)).code, 'blocked');
  assert.deepEqual(world.takeSent(), [], 'quem foi bloqueado não é avisado');
  assert.deepEqual([stateOf(world, ana, carlos), stateOf(world, carlos, ana)], ['bloqueada', 'removida']);
  assert.equal(world.userValue(carlos, `amigos/${ana.tag}/bloqueios`) ?? null, null, 'nem descobre pelos próprios dados');
  // Para quem foi bloqueado, a resposta é a mesma de um código que não existe.
  assert.deepEqual(await world.social.find(me(carlos), { pin }), { code: 'not_found' });
  assert.deepEqual(await world.social.find(me(carlos), { phone: ana.phone }), { code: 'not_found' });
  assert.equal((await world.social.request(me(carlos), ana.tag)).code, 'unavailable');
  assert.equal((await world.social.request(me(ana), carlos.tag)).code, 'blocked_by_me');
  assert.deepEqual(world.takeSent(), []);

  // Desbloquear não refaz a amizade.
  assert.equal((await world.social.unblock(me(carlos), ana.tag)).code, 'not_blocked');
  assert.equal((await world.social.unblock(me(ana), carlos.tag)).code, 'unblocked');
  assert.equal(stateOf(world, ana, carlos), 'removida');
  assert.equal((await world.social.request(me(carlos), ana.tag)).code, 'sent');
});

test('bloqueio: quem bloqueia um convite recebido fecha o convite, e o bloqueio dos dois lados é independente', async () => {
  const world = start();

  await world.social.request(me(ana), carlos.tag);
  assert.equal((await world.social.block(me(carlos), ana.tag)).code, 'blocked');
  assert.deepEqual([stateOf(world, ana, carlos), stateOf(world, carlos, ana)], ['recusada', 'bloqueada']);
  assert.equal((await world.social.block(me(ana), carlos.tag)).code, 'blocked');
  assert.equal((await world.social.unblock(me(carlos), ana.tag)).code, 'unblocked');
  assert.equal(stateOf(world, ana, carlos), 'bloqueada', 'o bloqueio da Ana continua');
  assert.equal((await world.social.request(me(carlos), ana.tag)).code, 'unavailable');
});

test('amizade: remover encerra dos dois lados e pode recomeçar por um novo convite', async () => {
  const world = start({ seed: friendsSeed() });

  assert.equal((await world.social.remove(me(ana), carlos.tag)).code, 'removed');
  assert.deepEqual([stateOf(world, ana, carlos), stateOf(world, carlos, ana)], ['removida', 'removida']);
  assert.equal((await world.social.remove(me(carlos), ana.tag)).code, 'removed_before');
  assert.equal((await world.social.request(me(carlos), ana.tag)).code, 'sent');
  assert.equal((await world.social.accept(me(ana), carlos.tag)).code, 'accepted');
  assert.equal(world.userValue(ana, `amigos/${carlos.tag}/apelido`), 'Carlos', 'o apelido de antes volta junto');
});

test('apelido: vale só para quem deu, e não pode repetir o de outro amigo', async () => {
  const world = start({ seed: friendsSeed() });

  assert.equal((await world.social.rename(me(ana), carlos.tag, 'Carlão')).friend.apelido, 'Carlão');
  assert.equal(world.userValue(carlos, `amigos/${ana.tag}/apelido`), 'Ana');
  assert.equal((await world.social.rename(me(ana), bia.tag, 'carlão')).code, 'taken');
  assert.equal((await world.social.rename(me(ana), bia.tag, 'pix')).code, 'invalid');
  assert.equal((await world.social.rename(me(ana), '999999', 'Zé')).code, 'not_found');
});

// ─── O QUE JÁ EXISTIA ─────────────────────────────────────
test('amizades de antes: ganham o registro único sem ninguém ser avisado e sem mudar de situação', async () => {
  const seed = friendsSeed();

  seed.grupos.SALVAMONEY.usuarios[333333].amigos[222222] = { apelido: 'Carlos', criadoEm: '2026-09-20T10:00:00.000Z', estado: 'convite_enviado', ultimoConviteEm: '2026-09-20T10:00:00.000Z' };
  seed.grupos.SALVAMONEY.usuarios[222222].amigos[333333] = { criadoEm: '2026-09-20T10:00:00.000Z', estado: 'convite_recebido', final: '3333', primeiroNome: 'Beatriz' };

  const world = start({ seed });
  const { active, received } = await world.social.overview(me(carlos));

  assert.deepEqual(active.map(({ apelido }) => apelido), ['Ana']);
  assert.deepEqual(received.map(({ primeiroNome }) => primeiroNome), ['Beatriz']);
  assert.match(active[0].id, /^am_[0-9a-f]{20}$/);
  assert.equal(world.userValue(ana, `amigos/${carlos.tag}/id`), active[0].id);
  assert.deepEqual(world.takeSent(), []);
  assert.equal((await world.social.accept(me(carlos), bia.tag)).code, 'accepted');
  assert.equal(world.takeSent().length, 1);
});

test('amizades de antes: um convite cancelado, que ficava como "removida", não vira amizade desfeita', () => {
  const people = { me: ana.tag, other: carlos.tag };

  assert.equal(fromCopies(null, null, people), null);
  assert.equal(fromCopies({ estado: 'removida', ultimoConviteEm: '2026-09-01T00:00:00.000Z' }, { estado: 'removida' }, people).estado, 'cancelada');
  assert.equal(fromCopies({ aceitaEm: '2026-08-01T00:00:00.000Z', estado: 'removida' }, { estado: 'removida' }, people).estado, 'removida');
  // Uma queda no meio de uma gravação antiga: só um lado virou amigo. Continua um convite, não uma amizade.
  const half = fromCopies({ estado: 'convite_enviado', ultimoConviteEm: '2026-09-01T00:00:00.000Z' }, { estado: 'ativa' }, people);

  assert.deepEqual([half.estado, half.de, half.para], ['pendente', ana.tag, carlos.tag]);
});

// ─── QUEDAS ───────────────────────────────────────────────
test('aviso que não saiu: o convite vale, quem convidou fica sabendo, e pedir de novo avisa sem criar outro', async () => {
  let online = false;
  const world = start({ sendResult: () => online });
  const { pin } = await world.social.myPin(me(carlos));

  await world.say(ana, `adicionar amigo ${pin}`);
  assert.equal(await world.say(ana, 'sim'), 'O convite para *Carlos* ficou registrado, mas o aviso no WhatsApp não saiu agora. Ele vai assim que for possível, e o convite também aparece em *meus convites* para Carlos.');
  assert.equal(stateOf(world, carlos, ana), 'convite_recebido');
  assert.match(await world.say(carlos, 'meus convites'), /Convites que você recebeu\*\n• Ana: \*aceitar amigo\* ou \*recusar amigo\*/);

  online = true;
  assert.equal((await world.social.request(me(ana), carlos.tag)).code, 'sent_before');
  assert.equal(world.takeSent().length, 1, 'agora o aviso saiu');
  await world.social.request(me(ana), carlos.tag);
  assert.deepEqual(world.takeSent(), [], 'e não se repete');
  assert.equal(world.firebase.getValue(`${PAIR}/historico`).length, 1);
});

test('aviso que não saiu: a fila tenta de novo sozinha, uma vez só, e desiste do que já não vale', async () => {
  let online = false;
  const world = start({ sendResult: () => online });
  const { outbox } = world.service.platform;
  const later = (minutes) => { world.clock.now = new Date(world.clock.now.getTime() + minutes * 60 * 1000); };

  assert.equal((await world.social.request(me(ana), carlos.tag)).notified, false);
  assert.deepEqual([await outbox.flush(), world.takeSent()], [{ sent: 0 }, []], 'ainda não é hora de repetir');
  online = true;
  later(11);
  assert.deepEqual(await outbox.flush(), { sent: 1 });
  assert.match(world.takeSent()[0].message, /\*Ana\* quer adicionar você como amigo/);
  later(60);
  assert.deepEqual([await outbox.flush(), world.takeSent()], [{ sent: 0 }, []]);

  // Desta vez quem convidou repete o pedido antes da fila: o aviso sai uma vez só.
  online = false;
  assert.equal((await world.social.request(me(bia), carlos.tag)).notified, false);
  online = true;
  assert.equal((await world.social.request(me(bia), carlos.tag)).notified, true);
  later(11);
  assert.deepEqual([await outbox.flush(), world.takeSent().length], [{ sent: 0 }, 1]);

  // E um convite cancelado antes de o aviso sair não é mais anunciado.
  online = false;
  await world.social.request(me(ana), bia.tag);
  await world.social.cancel(me(ana), bia.tag);
  online = true;
  later(11);
  assert.deepEqual([await outbox.flush(), world.takeSent()], [{ sent: 0 }, []]);
  assert.deepEqual(Object.values(world.firebase.data.avisosPendentes || {}).filter(Boolean), [], 'a fila fica vazia');
});

test('aviso que não saiu: na API oficial, o convite espera a pessoa escrever, e as tentativas não gastam o limite dela', async () => {
  let isOpen = false;
  const world = start({ sendResult: () => (isOpen ? { id: 'wamid', ok: true } : { ok: false, reason: 'fora_da_janela' }) });
  const { outbox } = world.service.platform;
  const later = (hours) => { world.clock.now = new Date(world.clock.now.getTime() + hours * 60 * 60 * 1000); };
  const used = () => Number(world.userValue(carlos, 'usoAmizade')?.recebidos) || 0;

  assert.equal((await world.social.request(me(ana), carlos.tag)).notified, false);

  // Durante três dias, o servidor confere de vez em quando. Nada sai e nada é descartado.
  for (let hours = 0; hours < 72; hours += 1) {
    later(1);
    await outbox.flush();
  }

  assert.deepEqual([world.takeSent(), used()], [[], 0]);

  // Outra pessoa escrever não muda nada. Quando é o Carlos, o convite sai na passada seguinte, sem esperar a próxima conferência.
  isOpen = true;
  await world.harness.say(bia, 'oi');
  world.takeSent();
  assert.deepEqual(await outbox.flush(), { sent: 0 });
  await world.harness.say(carlos, 'oi');
  world.takeSent();
  assert.deepEqual(await outbox.flush(), { sent: 1 });
  assert.match(world.takeSent()[0].message, /\*Ana\* quer adicionar você como amigo/);
  assert.equal(used(), 1);
});

test('notificações: o convite, o aceite e a recusa aparecem na lista de quem precisa saber', async () => {
  const world = start();
  const { outbox } = world.service.platform;
  const typesOf = async (user) => (await outbox.list(user.tag)).items.map(({ de, tipo }) => [tipo, de]);

  await world.social.request(me(ana), carlos.tag);
  await world.social.request(me(ana), carlos.tag);
  assert.deepEqual(await typesOf(carlos), [['amizade_pedida', ana.tag]], 'repetir o pedido não repete a notificação');
  await world.social.accept(me(carlos), ana.tag);
  await world.social.request(me(bia), ana.tag);
  await world.social.decline(me(ana), bia.tag);
  assert.deepEqual(await typesOf(ana), [['amizade_pedida', bia.tag], ['amizade_aceita', carlos.tag]]);
  assert.deepEqual(await typesOf(bia), [['amizade_recusada', ana.tag]]);
  // Bloquear e desfazer não contam nada para a outra pessoa.
  await world.social.remove(me(ana), carlos.tag);
  await world.social.block(me(ana), carlos.tag);
  assert.deepEqual(await typesOf(carlos), [['amizade_pedida', ana.tag]]);
});

test('queda no meio da gravação: as cópias dos dois lados são refeitas a partir do registro', async () => {
  const world = start();

  await world.social.request(me(ana), carlos.tag);
  // O registro único mudou e o banco parou antes de as cópias serem escritas.
  await world.firebase.ops.transaction(PAIR, (pair) => ({ ...pair, aceitaEm: world.clock.now.toISOString(), estado: 'ativa', versao: pair.versao + 1 }));
  assert.equal(stateOf(world, ana, carlos), 'convite_enviado', 'a cópia ficou para trás');

  assert.deepEqual((await world.social.overview(me(ana))).active.map(({ tag }) => tag), [carlos.tag]);
  assert.deepEqual([stateOf(world, ana, carlos), stateOf(world, carlos, ana)], ['ativa', 'ativa']);
});

test('queda antes do aviso: quem aceitou, viu a falha e tentou de novo não deixa quem convidou sem saber', async () => {
  let online = true;
  const world = start({ sendResult: () => online });

  await world.social.request(me(ana), carlos.tag);
  world.takeSent();
  online = false;
  assert.equal((await world.social.accept(me(carlos), ana.tag)).code, 'accepted');
  online = true;
  assert.equal((await world.social.accept(me(carlos), ana.tag)).code, 'accepted');
  assert.deepEqual(world.takeSent().map(({ phone }) => phone), [ana.phone]);
  assert.equal((await world.social.accept(me(carlos), ana.tag)).code, 'friends');
  assert.deepEqual(world.takeSent(), []);
});

test('conta apagada: o PIN, os convites e o registro das amizades saem junto', async () => {
  const world = start({ seed: friendsSeed() });
  const { pin } = await world.social.myPin(me(ana));

  await world.social.overview(me(ana));
  await world.social.requestLater(me(ana), '5511988887777');
  await world.say(ana, 'apagar meus dados');
  assert.match(await world.say(ana, `APAGAR MEUS DADOS ${ana.tag}`), /^Seus dados foram apagados/);

  assert.equal(world.firebase.getValue(`pinsAmizade/${pin}`) ?? null, null);
  assert.equal(world.firebase.getValue(PAIR) ?? null, null);
  assert.deepEqual(Object.values(world.firebase.data.convitesAmizade).flatMap((invites) => Object.values(invites)).filter(Boolean), []);
  assert.equal(stateOf(world, carlos, ana), 'removida');
  assert.deepEqual(await world.social.find(me(bia), { pin }), { code: 'not_found' });
});
