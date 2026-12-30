'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { USERS, baseSeed, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;
const me = (user) => ({ phone: user.phone, tag: user.tag });

function start(options = {}) {
  const harness = createHarness({ seed: baseSeed(), ...options });

  return Object.assign(harness, {
    invite: async (from, to) => await harness.service.platform.social.request(me(from), to.tag, { origin: 'pin' }),
    stateOf: (user, other) => harness.userValue(user, `amigos/${other.tag}/estado`) ?? null,
  });
}

test('avisos: logo depois do convite, "1", "sim", "aceito" e parecidos aceitam; "2", "não" e "recuso" recusam', async () => {
  for (const text of ['1', '1.', 'sim', 'Sim!', 'claro', 'pode', '👍', 'aceito', 'eu aceito', 'pode aceitar', 'aceitar']) {
    const world = start();

    await world.invite(ana, carlos);
    assert.match(await world.say(carlos, text), /^Pronto! Você e \*Ana\* agora são amigos/, text);
    assert.equal(world.stateOf(ana, carlos), 'ativa', text);
  }

  for (const text of ['2', 'não', 'n', 'recuso', 'não aceito', 'não conheço', 'não sei quem é']) {
    const world = start();

    await world.invite(ana, carlos);
    assert.match(await world.say(carlos, text), /^Convite de Ana recusado\./, text);
    assert.equal(world.stateOf(ana, carlos), 'recusada', text);
  }

  for (const text of ['depois', 'agora não', 'deixa pra lá']) {
    const world = start();

    await world.invite(ana, carlos);
    assert.match(await world.say(carlos, text), /o convite fica guardado/, text);
    assert.equal(world.stateOf(carlos, ana), 'convite_recebido', text);
  }
});

test('avisos: depois de outro assunto, um "sim" ou um "1" solto mostra o convite de novo em vez de aceitar', async () => {
  for (const text of ['sim', '1', 'não']) {
    const world = start();

    await world.invite(ana, carlos);
    await world.say(carlos, 'gastei 50 no mercado');

    assert.equal(await world.say(carlos, text), [
      'Você está respondendo a este aviso?', '', '*Ana* quer adicionar você como amigo no SalvaMoney.', '', '1. Aceitar', '2. Recusar',
    ].join('\n'), text);
    assert.equal(world.stateOf(carlos, ana), 'convite_recebido', text);
    // Mostrado de novo, agora a resposta curta é para ele.
    assert.match(await world.say(carlos, '1'), /agora são amigos/, text);
  }
});

test('avisos: "aceito" fala do convite mesmo mais tarde, quando só há um esperando', async () => {
  const world = start();

  await world.invite(ana, carlos);
  await world.say(carlos, 'gastei 50 no mercado');
  assert.match(await world.say(carlos, 'aceito'), /agora são amigos/);
});

test('avisos: sem nada esperando, "aceito", "1" e "sim" não são comigo', async () => {
  const world = start();

  for (const text of ['aceito', '1', 'sim', 'recuso']) {
    assert.doesNotMatch(await world.say(carlos, text) || '', /amig|convite|aviso/i, text);
  }

  assert.equal(world.userValue(carlos, 'avisosAbertos'), undefined);
});

test('avisos: dois convites sem resposta: o bot pergunta qual, e a escolha vale para a resposta que já foi dada', async () => {
  for (const [choice, accepted, waiting] of [['2', bia, ana], ['1', ana, bia], ['o da Beatriz', bia, ana]]) {
    const world = start();

    await world.invite(ana, carlos);
    await world.invite(bia, carlos);

    const which = await world.say(carlos, 'sim');

    assert.equal(which, 'Só para eu não errar: você está respondendo a qual destes?\n\n1. Convite de amizade de Ana\n2. Convite de amizade de Beatriz');
    assert.deepEqual([world.stateOf(carlos, ana), world.stateOf(carlos, bia)], ['convite_recebido', 'convite_recebido'], 'nada muda antes da escolha');
    assert.match(await world.say(carlos, choice), /agora são amigos/, choice);
    assert.deepEqual([world.stateOf(carlos, accepted), world.stateOf(carlos, waiting)], ['ativa', 'convite_recebido'], choice);
  }
});

test('avisos: responder citando a mensagem ou tocar no botão diz sozinho qual é o convite', async () => {
  let counter = 0;
  const world = start({ sendResult: () => ({ id: `wamid-${counter += 1}`, ok: true }) });

  await world.invite(ana, carlos);
  await world.invite(bia, carlos);
  assert.match(await world.say(carlos, 'recuso', { quotedId: 'wamid-1' }), /^Convite de Ana recusado/);
  assert.equal(world.stateOf(carlos, bia), 'convite_recebido');

  await world.say(carlos, 'gastei 50 no mercado');
  assert.match(await world.say(carlos, 'Aceitar', { button: `amizade:${bia.tag}:aceitar`, quotedId: 'wamid-2' }), /Você e \*Beatriz\* agora são amigos/);
  // O botão antigo continua na tela: tocar outra vez não refaz nada.
  assert.equal(await world.say(carlos, 'Aceitar', { button: `amizade:${bia.tag}:aceitar` }), 'Esse aviso já foi resolvido. 🙂');
  // Um botão inventado não age em nome de ninguém.
  assert.equal(await world.say(carlos, 'Aceitar', { button: 'amizade:999999:aceitar' }), 'Esse aviso já foi resolvido. 🙂');
});

test('avisos: quem cita outra mensagem não está respondendo ao convite que chegou por último', async () => {
  const world = start({ sendResult: () => ({ id: 'wamid-convite', ok: true }) });

  await world.invite(ana, carlos);
  assert.doesNotMatch(await world.say(carlos, 'sim', { quotedId: 'wamid-de-outra-conversa' }) || '', /agora são amigos/);
  assert.equal(world.stateOf(carlos, ana), 'convite_recebido');
});

test('avisos: no meio de outra pergunta, o convite chega com as opções em palavras e o número continua sendo da pergunta', async () => {
  const world = start({ seed: friendsSeed() });

  // Uma divisão com a pergunta do cartão aberta: o próximo "1" é dela.
  assert.match(await world.say(ana, 'dividir 90 no cartão com Bia'), /Qual cartão foi\?\n1\. /);

  const question = world.sessions[ana.phone].pendingAction.tipo;

  await world.service.platform.social.remove(me(ana), carlos.tag);
  await world.invite(carlos, ana);

  const [notice] = world.takeSent();

  assert.match(notice.message, /\n\n• Aceitar: \*aceitar amigo\*\n• Recusar: \*recusar amigo\*$/);
  assert.doesNotMatch(notice.message, /\n1\. /);
  assert.match(await world.say(ana, '1'), /Pago por: Ana, no Nubank/, 'o "1" foi para a divisão');
  assert.equal(world.stateOf(ana, carlos), 'convite_recebido');
  assert.equal(world.sessions[ana.phone].pendingAction?.tipo, question);
});

test('avisos: um "sim" que serve para a pergunta e para o convite não vale para nenhum antes da escolha', async () => {
  for (const [choice, accepted] of [['1', true], ['2', false]]) {
    const world = start({ seed: friendsSeed() });

    await world.service.platform.social.remove(me(ana), carlos.tag);
    assert.match(await world.say(ana, 'dividir 90 no pix com Bia'), /\?/);
    await world.invite(carlos, ana);
    world.takeSent();

    const which = await world.say(ana, 'sim');

    assert.match(which, /^Só para eu não errar: você está respondendo a qual destes\?\n\n1\. Convite de amizade de Carlos\n2\. A outra pergunta: /);
    assert.deepEqual([world.stateOf(ana, carlos), Object.keys(world.userValue(ana, 'cobrancasEnviadas') || {}).length], ['convite_recebido', 0]);

    const reply = await world.say(ana, choice);

    if (accepted) {
      assert.match(reply, /agora são amigos[^]*Voltando ao que eu tinha perguntado:/);
      assert.equal(Object.keys(world.userValue(ana, 'cobrancasEnviadas') || {}).length, 0);
      // A divisão continua aberta e o próximo "sim" já é dela.
      assert.match(await world.say(ana, 'sim'), /Divisão registrada/);
    } else {
      assert.match(reply, /Divisão registrada/);
      assert.equal(world.stateOf(ana, carlos), 'convite_recebido');
    }
  }
});

test('avisos: o servidor reinicia entre o convite e a resposta, e a resposta continua valendo', async () => {
  const world = start();

  await world.invite(ana, carlos);
  world.restart();
  assert.match(await world.say(carlos, '1'), /agora são amigos/);

  // Mas só enquanto o convite for a última coisa dita, mesmo que o servidor reinicie depois.
  const other = start();

  await other.invite(ana, carlos);
  await other.say(carlos, 'gastei 50 no mercado');
  other.restart();
  assert.match(await other.say(carlos, 'sim'), /^Você está respondendo a este aviso\?/);
  assert.equal(other.stateOf(carlos, ana), 'convite_recebido');
});

test('avisos: a mesma mensagem entregue duas vezes não envia dois convites nem aceita duas vezes', async () => {
  const world = start();
  const { pin } = await world.service.platform.social.myPin(me(carlos));

  await world.say(ana, `adicionar amigo ${pin}`);
  await Promise.all([world.say(ana, 'sim', { messageId: 'repetida' }), world.say(ana, 'sim', { messageId: 'repetida' })]);
  assert.equal(world.takeSent().length, 1);
  await world.say(carlos, 'aceito', { messageId: 'aceite' });
  world.restart();
  await world.say(carlos, 'aceito', { messageId: 'aceite' });
  assert.deepEqual(world.takeSent().map(({ phone }) => phone), [ana.phone]);
});

test('avisos: o aplicativo e o WhatsApp são duas telas: o "1" de uma não responde ao que só a outra mostrou', async () => {
  const world = start();

  await world.invite(ana, carlos);
  assert.match(await world.say(carlos, '1', { channel: 'app' }), /^Você está respondendo a este aviso\?/);
  assert.equal(world.stateOf(carlos, ana), 'convite_recebido');
  assert.match(await world.say(carlos, '1', { channel: 'app' }), /agora são amigos/);
});

test('avisos: conversar no aplicativo não apaga o convite que acabou de chegar no WhatsApp', async () => {
  const world = start();

  await world.invite(ana, carlos);
  await world.say(carlos, 'gastei 20 no uber', { channel: 'app' });
  assert.match(await world.say(carlos, '1'), /agora são amigos/);
});
