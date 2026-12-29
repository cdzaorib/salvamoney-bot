'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { CODES, ROOT: PAIRINGS } = require('../src/platform/device-pairing');
const { BY_ID, ROOT: SESSIONS } = require('../src/platform/device-sessions');

const { ana, carlos } = USERS;
const STRANGER = { name: 'Zé', phone: '5511944444444', tag: '' };

function start(options = {}) {
  const chat = createHarness({ features: { conversationalAi: false }, seed: baseSeed(), ...options });

  // O banco de mentira deixa um null onde o de verdade apaga a chave.
  const live = (path) => Object.values(chat.firebase.getValue(path) || {}).filter((value) => value !== null && value !== undefined);

  return { ...chat, ...chat.service.platform, live };
}

// O aplicativo pede o pareamento, a pessoa manda o código pelo WhatsApp e responde sim.
async function connect(app, user = ana, device = 'iPhone de Teste') {
  const pairing = await app.devicePairing.start({ device });

  await app.say(user, pairing.code);
  await app.say(user, 'sim');

  return { ...await app.devicePairing.claim(pairing), pairing };
}

test('pareamento: o aplicativo só recebe a sessão depois do sim enviado pelo WhatsApp da pessoa', async () => {
  const app = start();
  const pairing = await app.devicePairing.start({ device: 'iPhone da Ana' });

  assert.match(pairing.code, /^APP-\d{6}$/);
  assert.match(pairing.secret, /^[\w-]{43}$/);
  assert.equal(pairing.expiresAt, '2026-09-25T15:10:00.000Z');
  assert.deepEqual(await app.devicePairing.claim(pairing), { status: 'pending' });

  const asked = await app.say(ana, `Quero entrar no aplicativo do SalvaMoney. Código ${pairing.code}`);

  assert.match(asked, /Pedido para entrar na sua conta pelo aplicativo/);
  assert.match(asked, /Aparelho: \*iPhone da Ana\*/);
  assert.match(asked, /responda \*não\*: quem entra vê todos os seus dados/);
  // Mandar o código ainda não libera nada.
  assert.deepEqual(await app.devicePairing.claim(pairing), { status: 'pending' });

  assert.match(await app.say(ana, 'sim'), /^Liberado ✅/);

  const claimed = await app.devicePairing.claim(pairing);

  assert.equal(claimed.status, 'approved');
  assert.equal(claimed.tag, ana.tag);
  assert.match(claimed.token, /^[\w-]{43}$/);
  assert.equal(claimed.session.expiresAt, '2026-10-25T15:00:00.000Z');

  const found = await app.deviceSessions.find(claimed.token);

  assert.equal(found.tag, ana.tag);
  assert.equal(found.phone, ana.phone);
  assert.equal(found.device.aparelho, 'iPhone da Ana');
  // A sessão é entregue uma vez só.
  assert.deepEqual(await app.devicePairing.claim(pairing), { status: 'unknown' });
  assert.equal(app.firebase.getValue(`${PAIRINGS}/${pairing.id}`) ?? null, null);
});

test('pareamento: o banco guarda só o resumo dos segredos', async () => {
  const app = start();
  const { pairing, token } = await connect(app);
  const stored = JSON.stringify(app.firebase.getValue(''));

  assert.ok(!stored.includes(token), 'o segredo da sessão não está no banco');
  assert.ok(!stored.includes(pairing.secret), 'o segredo do pareamento não está no banco');
  assert.ok(!stored.includes(pairing.code.slice(4)), 'o código não está no banco');
  assert.equal(app.live(SESSIONS).length, 1);
  // O que a pessoa vê e exporta: nome do aparelho e datas.
  assert.deepEqual(Object.values(app.userValue(ana, 'aparelhos')), [
    { aparelho: 'iPhone de Teste', canal: 'app', criadoEm: '2026-09-25T15:00:00.000Z', usadoEm: '2026-09-25T15:00:00.000Z' },
  ]);
});

test('pareamento: o não recusa, e o aplicativo fica sabendo', async () => {
  const app = start();
  const pairing = await app.devicePairing.start({ device: 'Aparelho estranho' });

  await app.say(ana, pairing.code);

  assert.match(await app.say(ana, 'não'), /^Recusado: ninguém entrou na sua conta/);
  assert.deepEqual(await app.devicePairing.claim(pairing), { status: 'refused' });
  assert.deepEqual(app.live(SESSIONS), []);
  assert.deepEqual((await app.audit.list(ana.tag)).map(({ detalhe, tipo }) => [tipo, detalhe]), [['aparelho_recusado', 'Aparelho estranho']]);
});

test('pareamento: sem o segredo, ninguém leva a sessão de um pedido aprovado', async () => {
  const app = start();
  const pairing = await app.devicePairing.start({ device: 'Meu celular' });

  await app.say(ana, pairing.code);
  await app.say(ana, 'sim');

  assert.deepEqual(await app.devicePairing.claim({ id: pairing.id, secret: 'x'.repeat(43) }), { status: 'unknown' });
  assert.deepEqual(await app.devicePairing.claim({ id: pairing.id }), { status: 'unknown' });
  assert.deepEqual(await app.devicePairing.claim({ id: 'não-existe', secret: pairing.secret }), { status: 'unknown' });
  assert.equal((await app.devicePairing.claim(pairing)).status, 'approved');
});

test('pareamento: o aparelho entra na conta de quem mandou o código, e só nela', async () => {
  const app = start();
  const pairing = await app.devicePairing.start({ device: 'Tablet' });

  await app.say(carlos, pairing.code);
  await app.say(carlos, 'sim');

  const { tag, token } = await app.devicePairing.claim(pairing);

  assert.equal(tag, carlos.tag);
  assert.equal((await app.deviceSessions.find(token)).tag, carlos.tag);
  assert.equal(app.userValue(ana, 'aparelhos') ?? null, null);
});

test('pareamento: código vencido, inventado ou já usado não abre pergunta', async () => {
  const app = start();
  const pairing = await app.devicePairing.start({ device: 'Meu celular' });

  assert.match(await app.say(ana, 'APP-000000'), /^Esse código não vale mais/);

  app.clock.now = new Date('2026-09-25T15:11:00.000Z');

  assert.match(await app.say(ana, pairing.code), /^Esse código não vale mais/);
  assert.deepEqual(await app.devicePairing.claim(pairing), { status: 'expired' });

  // Um sim que chega depois do prazo não libera.
  const late = await app.devicePairing.start({ device: 'Meu celular' });

  await app.say(ana, late.code);
  app.clock.now = new Date('2026-09-25T15:22:00.000Z');

  assert.doesNotMatch(String(await app.say(ana, 'sim')), /Liberado/);
  assert.deepEqual(await app.devicePairing.claim(late), { status: 'expired' });
  assert.deepEqual(app.live(SESSIONS), []);
});

test('pareamento: muitas tentativas seguidas do mesmo número param de ser conferidas', async () => {
  const app = start();
  const replies = [];

  for (let attempt = 0; attempt < 6; attempt += 1) {
    replies.push(await app.say(ana, `APP-00000${attempt}`));
  }

  assert.match(replies[4], /^Esse código não vale mais/);
  assert.match(replies[5], /^Foram muitas tentativas seguidas/);

  // Nem um código verdadeiro passa enquanto o limite vale, e o limite é só desse número.
  const pairing = await app.devicePairing.start({ device: 'Meu celular' });

  assert.match(await app.say(ana, pairing.code), /^Foram muitas tentativas seguidas/);
  assert.match(await app.say(carlos, pairing.code), /Pedido para entrar na sua conta/);
});

test('pareamento: quem não tem conta é orientado a criar, e nada fica pendente', async () => {
  const app = start();
  const pairing = await app.devicePairing.start({ device: 'Meu celular' });
  const reply = await app.say(STRANGER, pairing.code);

  assert.match(reply, /este WhatsApp ainda não tem uma conta/);
  assert.match(reply, /\*criar conta\*/);
  assert.deepEqual(await app.devicePairing.claim(pairing), { status: 'pending' });
});

test('aparelhos: a pessoa vê quem está conectado e remove pelo WhatsApp', async () => {
  const app = start();
  const first = await connect(app, ana, 'iPhone da Ana');

  app.clock.now = new Date('2026-09-26T15:00:00.000Z');

  const second = await connect(app, ana, 'Navegador do trabalho');
  const list = await app.say(ana, 'meus aparelhos');

  assert.match(list, /Aparelhos conectados à sua conta\* \(2\)/);
  assert.match(list, /1\. iPhone da Ana · desde 25\/09 · último uso 25\/09/);
  assert.match(list, /2\. Navegador do trabalho · desde 26\/09/);

  assert.equal(await app.say(ana, 'desconectar aparelho 1'), 'Pronto, *iPhone da Ana* não acessa mais a sua conta.');
  assert.equal(await app.deviceSessions.find(first.token), null);
  assert.equal((await app.deviceSessions.find(second.token)).tag, ana.tag);
  assert.match(await app.say(ana, 'desconectar aparelho 7'), /^Não achei o aparelho 7/);

  assert.match(await app.say(ana, 'desconectar todos os aparelhos'), /^Pronto: nenhum aparelho está mais conectado/);
  assert.equal(await app.deviceSessions.find(second.token), null);
  assert.deepEqual(app.live(SESSIONS), []);
  assert.deepEqual(app.live(BY_ID), []);
  assert.equal(await app.say(ana, 'meus aparelhos'), 'Nenhum aparelho está conectado à sua conta. Só este WhatsApp.');
  assert.deepEqual((await app.audit.list(ana.tag)).map(({ tipo }) => tipo).sort(), ['aparelho_conectado', 'aparelho_conectado', 'aparelho_removido', 'aparelhos_removidos']);
});

test('sessão: vence por falta de uso, e o uso renova até o limite total', async () => {
  const app = start();
  const { token } = await connect(app);
  const at = (iso) => { app.clock.now = new Date(iso); };

  at('2026-10-20T15:00:00.000Z');
  assert.ok(await app.deviceSessions.find(token), 'usada dentro de 30 dias, continua valendo');
  at('2026-11-18T15:00:00.000Z');
  assert.ok(await app.deviceSessions.find(token), 'o uso anterior renovou o prazo');
  at('2026-12-19T15:00:00.000Z');
  assert.equal(await app.deviceSessions.find(token), null, '31 dias sem uso: venceu');
  assert.deepEqual(app.live(SESSIONS), [], 'a sessão vencida foi apagada');

  // Mesmo com uso todo mês, a sessão termina em 180 dias e a pessoa pareia de novo.
  const app2 = start();
  const again = await connect(app2);

  for (const iso of ['2026-10-20', '2026-11-15', '2026-12-10', '2027-01-05', '2027-01-30', '2027-02-25', '2027-03-20']) {
    app2.clock.now = new Date(`${iso}T15:00:00.000Z`);
    assert.ok(await app2.deviceSessions.find(again.token), iso);
  }

  app2.clock.now = new Date('2027-03-25T15:00:00.000Z');
  assert.equal(await app2.deviceSessions.find(again.token), null);
});

test('sessão: sair da conta no WhatsApp e apagar a conta encerram o acesso do aplicativo', async () => {
  const app = start();
  const { token } = await connect(app);

  await app.say(ana, 'sair da conta');
  assert.equal(await app.deviceSessions.find(token), null, 'sem o WhatsApp ligado à conta, o aparelho não entra');

  const app2 = start({ features: ALL_FEATURES });
  const other = await connect(app2);
  const asked = await app2.say(ana, 'apagar meus dados');
  const [phrase] = asked.match(/APAGAR MEUS DADOS \d{6}/);

  await app2.say(ana, phrase);

  assert.equal(await app2.deviceSessions.find(other.token), null);
  assert.deepEqual(app2.live(SESSIONS), [], 'a sessão não fica órfã no banco');
  assert.deepEqual(app2.live(BY_ID), []);
});

test('sessão: no máximo dez aparelhos, e sai o que está há mais tempo sem uso', async () => {
  const app = start();
  const tokens = [];

  for (let index = 1; index <= 11; index += 1) {
    app.clock.now = new Date(`2026-09-25T15:${String(index).padStart(2, '0')}:00.000Z`);
    tokens.push((await app.deviceSessions.create({ device: `Aparelho ${index}`, phone: ana.phone, tag: ana.tag })).token);
  }

  assert.equal((await app.deviceSessions.list(ana.tag)).length, 10);
  assert.equal(await app.deviceSessions.find(tokens[0]), null);
  assert.ok(await app.deviceSessions.find(tokens[10]));
});

test('pareamento: pedidos vencidos são apagados quando chega um novo', async () => {
  const app = start();

  await app.devicePairing.start({ device: 'A' });
  await app.devicePairing.start({ device: 'B' });
  app.clock.now = new Date('2026-09-25T15:30:00.000Z');

  const fresh = await app.devicePairing.start({ device: 'C' });

  assert.deepEqual(Object.keys(app.firebase.getValue(PAIRINGS)).filter((id) => app.firebase.getValue(`${PAIRINGS}/${id}`)), [fresh.id]);
  assert.equal(app.live(CODES).length, 1);
});

test('identidade: cada conta ganha um id global, criado uma vez só', async () => {
  const app = start();
  const uid = await app.identity.ensureUid(ana.tag);

  assert.match(uid, /^[0-9a-f-]{36}$/);
  assert.equal(await app.identity.ensureUid(ana.tag), uid);
  assert.equal(await app.identity.tagOf(uid), ana.tag);
  assert.notEqual(await app.identity.ensureUid(carlos.tag), uid);
  assert.equal(await app.identity.tagOf('00000000-0000-4000-8000-000000000000'), null);
  assert.equal(await app.identity.ensureUid(''), null);
});

test('nome do aparelho: o que vem do aplicativo não vira formatação nem link na mensagem', async () => {
  const app = start();
  const pairing = await app.devicePairing.start({ device: '*Seu banco* https://golpe.example/entrar\n_urgente_' });
  const asked = await app.say(ana, pairing.code);

  assert.match(asked, /Aparelho: \*Seu banco https golpe example entrar urg\*/);
  assert.doesNotMatch(asked, /https:\/\/|golpe\.example|_urgente_/);
});

test('com a IA ligada, o pareamento e a lista de aparelhos não passam pelo modelo', async () => {
  const { createAgentHarness, everythingSent } = require('./helpers/agent-harness');
  // O modelo rápido reescreveria as respostas do servidor, se elas chegassem até ele.
  const chat = createAgentHarness({ narrator: () => 'texto reescrito pela IA' });
  const { devicePairing, deviceSessions } = chat.service.platform;
  const pairing = await devicePairing.start({ device: 'iPhone da Ana' });

  assert.match(await chat.say(ana, `quero entrar no app, código ${pairing.code}`), /Pedido para entrar na sua conta pelo aplicativo/);
  assert.match(await chat.say(ana, 'sim'), /^Liberado ✅/);
  // O aparelho só aparece na lista quando o aplicativo busca a sessão.
  assert.equal((await devicePairing.claim(pairing)).status, 'approved');
  assert.match(await chat.say(ana, 'meus aparelhos'), /1\. iPhone da Ana/);
  assert.match(await chat.say(ana, 'desconectar aparelho 1'), /iPhone da Ana\* não acessa mais/);
  assert.deepEqual(await deviceSessions.list(ana.tag), []);
  assert.equal(chat.model.requests.length + chat.model.fastRequests.length, 0, 'nenhuma chamada ao modelo');
  assert.ok(!everythingSent(chat.model).includes(pairing.code.slice(4)));
  // O código não fica na conversa guardada para a IA.
  assert.ok(!JSON.stringify(chat.userValue(ana, 'memoria') || {}).includes(pairing.code.slice(4)));
});
