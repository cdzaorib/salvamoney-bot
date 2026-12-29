'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseObligationCommand } = require('../src/bot/obligation-service');
const { USERS, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;

function sentCharges(harness, user = ana) {
  return Object.values(harness.userValue(user, 'cobrancasEnviadas') || {});
}

function receivedCharges(harness, user = carlos) {
  return Object.values(harness.userValue(user, 'cobrancasRecebidas') || {});
}

// O Carlos e a Bia também são amigos: os dois podem cobrar um do outro.
function everyoneFriends() {
  const seed = friendsSeed();
  const users = seed.grupos.SALVAMONEY.usuarios;

  users[carlos.tag].amigos[bia.tag] = { apelido: 'Bia', estado: 'ativa' };
  users[bia.tag].amigos[carlos.tag] = { apelido: 'Carlos', estado: 'ativa' };

  return seed;
}

async function split(harness, text = 'dividir 150 do almoço no pix com Carlos', payer = ana) {
  await harness.say(payer, text);
  await harness.say(payer, 'sim');
  harness.takeSent();
  // Cada cobrança nasce em um minuto diferente, como na vida real: a ordem da lista não depende de sorte.
  harness.clock.now = new Date(harness.clock.now.getTime() + 60000);
}

// O andamento nas duas cópias: quem cobrou e quem deve precisam ver a mesma coisa.
function states(harness, creditor = ana, debtor = carlos) {
  return [...sentCharges(harness, creditor), ...receivedCharges(harness, debtor)].map(({ estado, status }) => `${estado}/${status}`);
}

// ─── COMANDOS CURTOS ──────────────────────────────────────
test('comandos curtos: o leitor entende as formas sem a palavra "cobrança" e sem o número', () => {
  assert.deepEqual(parseObligationCommand('aceitar 1'), { action: 'accept', index: 1 });
  assert.deepEqual(parseObligationCommand('Aceitar cobrança'), { action: 'accept', index: null });
  assert.deepEqual(parseObligationCommand('recusar 2 motivo: não fui'), { action: 'refuse', index: 2, reason: 'não fui' });
  assert.deepEqual(parseObligationCommand('recusar a cobrança'), { action: 'refuse', index: null, reason: '' });
  assert.deepEqual(parseObligationCommand('apagar cobrança 1'), { about: '', action: 'cancel', index: 1 });
  assert.deepEqual(parseObligationCommand('excluir a cobrança 3'), { about: '', action: 'cancel', index: 3 });
  assert.deepEqual(parseObligationCommand('cancelar cobrança do almoço'), { about: 'do almoco', action: 'cancel', index: null });
  assert.deepEqual(parseObligationCommand('cancelar cobrança'), { about: '', action: 'cancel', index: null });
  assert.equal(parseObligationCommand('recebi o pagamento da cobrança 1').action, 'confirm_receipt');
  assert.equal(parseObligationCommand('recebi o pagamento da cobrança 1').index, 1);
  assert.equal(parseObligationCommand('recebi o pagamento do Carlos').name, 'carlos');

  // Frases de outros assuntos continuam com quem cuida delas.
  ['aceitar ia', 'aceitar amigo 1111', 'recusar convite', 'apagar último', 'apagar almoço', 'excluir 1'].forEach((text) =>
    assert.equal(parseObligationCommand(text), null, text));
});

test('comandos curtos: "aceitar 1" e "recusar 1" mudam a cobrança nas duas cópias', async () => {
  const accepting = createHarness();

  await split(accepting);
  assert.match(await accepting.say(carlos, 'aceitar 1'), /Cobrança aceita ✅/);
  assert.deepEqual(states(accepting), ['aceita/aceita', 'aceita/aceita']);
  assert.match(await accepting.say(ana, 'cobranças'), /Almoço — R\$ 75,00 de Carlos — aceita/);

  const refusing = createHarness();

  await split(refusing);
  assert.match(await refusing.say(carlos, 'recusar 1'), /recusada/);
  assert.deepEqual(states(refusing), ['recusada/recusada', 'recusada/recusada']);
  assert.match(await refusing.say(carlos, 'cobranças'), /não tem cobranças em aberto/);
  assert.match(await refusing.say(ana, 'cobranças'), /não tem cobranças em aberto/);
});

test('comandos curtos: sem o número, uma cobrança só é respondida e várias viram lista com o comando de cada uma', async () => {
  const harness = createHarness({ seed: everyoneFriends() });

  assert.match(await harness.say(carlos, 'aceitar cobrança'), /Não encontrei/);
  await split(harness);
  assert.match(await harness.say(carlos, 'aceitar cobrança'), /Cobrança aceita ✅/);
  assert.equal(receivedCharges(harness)[0].estado, 'aceita');

  await split(harness, 'dividir 60 do cinema no pix com Carlos', bia);
  await split(harness, 'dividir 40 do uber no pix com Carlos');

  const choose = await harness.say(carlos, 'recusar cobrança');

  assert.match(choose, /Qual delas\?/);
  assert.match(choose, /Cinema — R\$ 30,00 para Bia — aguardando aceite\n {3}Envie: recusar cobrança 2/);
  assert.match(choose, /Uber — R\$ 20,00 para Ana — aguardando aceite\n {3}Envie: recusar cobrança 3/);
  assert.doesNotMatch(choose, /Almoço/, 'a cobrança já aceita não espera resposta');
  assert.deepEqual(receivedCharges(harness).map(({ estado }) => estado).sort(), ['aceita', 'aguardando_aceite', 'aguardando_aceite']);
  assert.match(await harness.say(carlos, 'recusar cobrança 2'), /recusada/);
  assert.equal(sentCharges(harness, bia)[0].estado, 'recusada');
});

test('comandos curtos: "apagar", "excluir" e "cancelar cobrança <nome>" pedem confirmação e cancelam de verdade', async () => {
  for (const text of ['apagar cobrança 1', 'excluir cobrança 1', 'cancelar cobrança almoço', 'cancelar cobrança do Carlos', 'cancelar cobrança']) {
    const harness = createHarness();

    await split(harness);
    assert.match(await harness.say(ana, text), /Cancelar a cobrança Almoço[^]*Responda SIM/, text);
    assert.deepEqual(states(harness), ['aguardando_aceite/pendente', 'aguardando_aceite/pendente'], text);
    assert.match(await harness.say(ana, 'sim'), /Cobrança cancelada/, text);
    assert.deepEqual(states(harness), ['cancelada/cancelada', 'cancelada/cancelada'], text);
    assert.match(await harness.say(carlos, 'cobranças'), /não tem cobranças em aberto/, text);
  }
});

test('comandos curtos: cancelar sem dizer qual, com mais de uma cobrança enviada, mostra o comando de cada uma', async () => {
  const harness = createHarness();

  await split(harness);
  await split(harness, 'dividir 60 do cinema no pix com Bia');

  const choose = await harness.say(ana, 'cancelar cobrança');

  assert.match(choose, /Almoço — R\$ 75,00 de Carlos — aguardando aceite\n {3}Envie: cancelar cobrança 1/);
  assert.match(choose, /Cinema — R\$ 30,00 de Bia — aguardando aceite\n {3}Envie: cancelar cobrança 2/);
  assert.match(await harness.say(ana, 'cancelar cobrança da Bia'), /Cancelar a cobrança Cinema/);
  assert.match(await harness.say(ana, 'não'), /./);
  assert.match(await harness.say(ana, 'cancelar cobrança do mercado'), /Não encontrei essa cobrança entre as que você enviou/);
  assert.deepEqual(sentCharges(harness).map(({ estado }) => estado), ['aguardando_aceite', 'aguardando_aceite']);
});

test('comandos curtos: quem recebeu a cobrança não cancela, e fica sabendo como recusar', async () => {
  const harness = createHarness();

  await split(harness);

  const reply = await harness.say(carlos, 'apagar cobrança 1');

  assert.match(reply, /^Só Ana pode cancelar essa cobrança\./);
  assert.match(reply, /recusar cobrança 1/);
  assert.match(reply, /contestar cobrança 1 valor 50/);
  assert.deepEqual(states(harness), ['aguardando_aceite/pendente', 'aguardando_aceite/pendente']);
});

test('comandos curtos: "recebi o pagamento da cobrança 1" passa pela confirmação e quita a cobrança', async () => {
  const harness = createHarness();

  await split(harness);
  await harness.say(carlos, 'aceitar cobrança 1');
  assert.match(await harness.say(ana, 'recebi o pagamento da cobrança 1'), /Confirmar recebimento de R\$ 75,00 de Carlos\?/);
  assert.deepEqual(states(harness), ['aceita/aceita', 'aceita/aceita']);
  assert.match(await harness.say(ana, 'sim'), /quitada/);
  assert.deepEqual(states(harness), ['paga/paga', 'paga/paga']);
  assert.equal(sentCharges(harness)[0].valorPago, 75);
  assert.match(await harness.say(ana, 'balanço'), /Valores a receber: R\$ 0,00 \(0\)/);
});

// ─── FLUXO ANTIGO ─────────────────────────────────────────
// Com os recursos novos desligados, quem responde é o serviço antigo de cobranças.
async function withoutNewFlow(prepare = split) {
  const harness = createHarness();

  await prepare(harness);

  const legacy = createHarness({ features: {}, seed: JSON.parse(JSON.stringify(harness.firebase.data)) });
  let count = 0;

  // A cópia do banco traz as mensagens que já foram registradas: as novas precisam de outro código.
  return { ...legacy, say: async (user, text) => await legacy.say(user, text, { messageId: `antigo-${count += 1}` }) };
}

test('fluxo antigo: cobrança criada no fluxo novo é aceita, recusada e cancelada sem ficar com o status sozinho', async () => {
  const accepting = await withoutNewFlow();

  assert.match(await accepting.say(carlos, 'aceitar cobrança 1'), /Cobrança aceita ✅ Almoço — R\$ 75,00/);
  assert.deepEqual(states(accepting), ['aceita/aceita', 'aceita/aceita']);
  assert.equal(accepting.takeSent()[0].phone, ana.phone);

  const refusing = await withoutNewFlow();

  assert.match(await refusing.say(carlos, 'recusar cobrança 1'), /recusada/);
  assert.deepEqual(states(refusing), ['recusada/recusada', 'recusada/recusada']);

  const cancelling = await withoutNewFlow();

  assert.match(await cancelling.say(ana, 'cancelar cobrança 1'), /Cobrança cancelada/);
  assert.deepEqual(states(cancelling), ['cancelada/cancelada', 'cancelada/cancelada']);
  assert.equal(cancelling.takeSent()[0].phone, carlos.phone);
});

test('fluxo antigo: "paguei" só informa o pagamento, e a cobrança fecha quando quem cobrou confirma', async () => {
  const harness = await withoutNewFlow();

  assert.match(await harness.say(carlos, 'paguei cobrança 1'), /informado/);
  assert.deepEqual(states(harness), ['pagamento_informado/aceita', 'pagamento_informado/aceita']);
  assert.equal(sentCharges(harness)[0].valorPago, 0);
  assert.match(await harness.say(ana, 'recebi cobrança 1'), /quitada/);
  assert.deepEqual(states(harness), ['paga/paga', 'paga/paga']);
  assert.equal(sentCharges(harness)[0].valorPago, 75);
  assert.match(await harness.say(ana, 'recebi cobrança 1'), /já está paga/);
});

test('fluxo antigo: cobrança antiga, sem o andamento novo, continua como era', async () => {
  const old = {
    createdAt: '2026-09-01T10:00:00.000Z', descricao: 'Almoço antigo', id: 'cob_antiga', nomeDestino: 'Carlos Lima', nomeOrigem: 'Ana Souza',
    phoneDestino: carlos.phone, phoneOrigem: ana.phone, status: 'pendente', tagDestino: carlos.tag, tagOrigem: ana.tag, valorCobrado: 40, valorTotal: 80,
  };
  const seed = friendsSeed();

  seed.grupos.SALVAMONEY.usuarios[ana.tag].cobrancasEnviadas = { cob_antiga: old };
  seed.grupos.SALVAMONEY.usuarios[carlos.tag].cobrancasRecebidas = { cob_antiga: old };

  const harness = createHarness({ features: {}, seed });

  assert.match(await harness.say(carlos, 'aceitar cobrança 1'), /Você aceitou a cobrança de R\$ 40,00/);
  assert.deepEqual(states(harness), ['undefined/aceita', 'undefined/aceita']);
  assert.match(await harness.say(carlos, 'paguei cobrança 1'), /Cobrança marcada como paga ✅/);
  assert.deepEqual(states(harness), ['undefined/paga', 'undefined/paga']);
});
