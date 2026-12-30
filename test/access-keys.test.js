'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { BY_ID, KEY, ROOT, SCOPES, keyName } = require('../src/platform/access-keys');

const { ana, carlos } = USERS;
const READ_ALL = ['expenses:read', 'summary:read'];

function start(options = {}) {
  const chat = createHarness({ features: { conversationalAi: false }, seed: baseSeed(), ...options });
  // O banco de mentira deixa um null onde o de verdade apaga a chave.
  const live = (path) => Object.values(chat.firebase.getValue(path) || {}).filter((value) => value !== null && value !== undefined);
  const keys = chat.service.platform.accessKeys;
  const create = (user = ana, extra = {}) => keys.create({ name: 'Planilha', phone: user.phone, scopes: READ_ALL, tag: user.tag, ...extra });

  return { ...chat, ...chat.service.platform, create, keys, live };
}

test('chave: o segredo sai uma vez só, e o banco guarda apenas o resumo dele', async () => {
  const app = start();
  const created = await app.create(ana, { name: 'Meu assistente' });

  assert.match(created.token, KEY);
  assert.match(created.token, /^smk_[\w-]{43}$/);
  assert.deepEqual(created.escopos, READ_ALL);
  assert.equal(created.nome, 'Meu assistente');
  assert.equal(created.expiraEm, '2026-12-24T15:00:00.000Z', 'noventa dias, sem renovação');

  const everything = JSON.stringify(app.firebase.getValue(''));

  assert.ok(!everything.includes(created.token), 'o segredo não está em lugar nenhum do banco');
  assert.ok(!everything.includes(created.token.slice(4)), 'nem sem o prefixo');

  const [listed] = await app.keys.list(ana.tag);

  assert.deepEqual(listed, { criadoEm: '2026-09-25T15:00:00.000Z', escopos: READ_ALL, expiraEm: created.expiraEm, id: created.id, nome: 'Meu assistente', usadoEm: null, vencida: false });
  assert.ok(!JSON.stringify(app.userValue(ana, 'chavesDeAcesso')).includes('phone'), 'o que a pessoa exporta não repete o telefone');
});

test('chave: quem apresenta o segredo é reconhecido como a conta que criou, e só ela', async () => {
  const app = start();
  const mine = await app.create(ana);
  const theirs = await app.create(carlos, { scopes: ['expenses:read'] });
  const found = await app.keys.find(mine.token);

  assert.equal(found.tag, ana.tag);
  assert.equal(found.phone, ana.phone);
  assert.deepEqual(found.key.escopos, READ_ALL);
  assert.equal(found.key.id, mine.id);
  assert.equal((await app.keys.find(theirs.token)).tag, carlos.tag);
  assert.deepEqual((await app.keys.find(theirs.token)).key.escopos, ['expenses:read']);

  // Nada que não seja o segredo inteiro abre a conta.
  for (const wrong of ['', null, undefined, 'smk_', mine.id, mine.token.slice(4), mine.token.slice(0, -1), `${mine.token}a`, mine.token.toUpperCase(), `smk_${'a'.repeat(43)}`, { toString: () => mine.token }.toString().slice(1)]) {
    assert.equal(await app.keys.find(wrong), null, `não pode valer: ${String(wrong).slice(0, 12)}`);
  }
});

test('chave: só os escopos de leitura que existem, e validade de 1 a 365 dias', async () => {
  const app = start();

  assert.deepEqual(Object.keys(SCOPES).sort(), READ_ALL, 'nenhum escopo de escrita existe');

  for (const scopes of [[], undefined, 'summary:read', ['summary:write'], ['summary:read', 'tudo'], ['*'], [null], [['summary:read']], ['__proto__'], ['constructor'], ['toString']]) {
    assert.deepEqual(await app.create(ana, { scopes }), { error: 'scopes' }, JSON.stringify(scopes) ?? 'undefined');
  }

  for (const days of [0, -1, 366, 1.5, '90', NaN, Infinity, null]) {
    assert.deepEqual(await app.create(ana, { days }), { error: 'days' }, String(days));
  }

  assert.deepEqual(await app.keys.list(ana.tag), [], 'pedido recusado não deixa nada para trás');
  assert.equal((await app.create(ana, { days: 1 })).expiraEm, '2026-09-26T15:00:00.000Z');
  assert.equal((await app.create(ana, { days: 365 })).expiraEm, '2027-09-25T15:00:00.000Z');
  // Escopo repetido vira um só, e a ordem é sempre a mesma.
  assert.deepEqual((await app.create(ana, { scopes: ['summary:read', 'expenses:read', 'summary:read'] })).escopos, READ_ALL);
});

test('chave: vence na data marcada e some do banco no primeiro uso depois disso', async () => {
  const app = start();
  const { token } = await app.create(ana, { days: 30 });

  app.clock.now = new Date('2026-10-25T14:59:59.000Z');
  assert.ok(await app.keys.find(token), 'um segundo antes ainda vale');

  app.clock.now = new Date('2026-10-25T15:00:00.000Z');
  assert.equal(await app.keys.find(token), null, 'usar a chave não renova a validade');
  assert.deepEqual(app.live(ROOT), []);
  assert.deepEqual(app.live(BY_ID), []);
  assert.deepEqual(await app.keys.list(ana.tag), []);
});

test('chave: no máximo cinco por conta; a sexta é recusada e nenhuma sai sozinha', async () => {
  const app = start();
  const tokens = [];

  for (let index = 1; index <= 5; index += 1) {
    tokens.push((await app.create(ana, { name: `Chave ${index}` })).token);
  }

  assert.deepEqual(await app.create(ana, { name: 'Chave 6' }), { error: 'limit', max: 5 });
  assert.equal((await app.keys.list(ana.tag)).length, 5);

  for (const token of tokens) {
    assert.ok(await app.keys.find(token), 'as cinco continuam valendo');
  }

  // O limite é por conta: o Carlos não é afetado pelas chaves da Ana.
  assert.ok((await app.create(carlos)).token);

  const [first] = await app.keys.list(ana.tag);

  await app.keys.revoke(ana.tag, first.id);
  assert.ok((await app.create(ana, { name: 'Chave 6' })).token, 'revogar abre vaga');
});

test('chave: as vencidas não ocupam vaga e são apagadas ao criar outra', async () => {
  const app = start();

  for (let index = 1; index <= 5; index += 1) {
    await app.create(ana, { days: 1, name: `Curta ${index}` });
  }

  app.clock.now = new Date('2026-09-27T15:00:00.000Z');
  assert.deepEqual((await app.keys.list(ana.tag)).map(({ vencida }) => vencida), Array(5).fill(true));

  const fresh = await app.create(ana, { name: 'Nova' });

  assert.ok(fresh.token);
  assert.deepEqual((await app.keys.list(ana.tag)).map(({ nome }) => nome), ['Nova']);
  assert.equal(app.live(ROOT).length, 1, 'as vencidas saíram do banco');
  assert.equal(app.live(BY_ID).length, 1);
});

test('chave: revogar vale na hora, e ninguém revoga a chave de outra pessoa', async () => {
  const app = start();
  const mine = await app.create(ana);
  const theirs = await app.create(carlos);

  // A Ana tenta com o id da chave do Carlos e com ids que não existem.
  for (const id of [theirs.id, '', 'x', '../..', `${mine.id}0`, null, undefined, 'constructor']) {
    assert.equal(await app.keys.revoke(ana.tag, id), null);
  }

  assert.ok(await app.keys.find(theirs.token), 'a chave do Carlos continua valendo');
  assert.ok(await app.keys.find(mine.token));
  assert.equal((await app.keys.revoke(ana.tag, mine.id)).nome, 'Planilha');
  assert.equal(await app.keys.find(mine.token), null);
  assert.equal(await app.keys.revoke(ana.tag, mine.id), null, 'a segunda vez não acha nada');
  assert.equal(app.live(ROOT).length, 1, 'só a do Carlos ficou');
  assert.equal(app.live(BY_ID).length, 1);

  await app.create(carlos, { name: 'Outra' });
  assert.equal(await app.keys.revokeAll(carlos.tag), 2);
  assert.equal(await app.keys.find(theirs.token), null);
  assert.deepEqual(app.live(ROOT), []);
  assert.equal(await app.keys.revokeAll(carlos.tag), 0);
});

test('chave: sair da conta no WhatsApp e apagar a conta encerram o acesso do outro programa', async () => {
  const app = start();
  const { token } = await app.create(ana);

  await app.say(ana, 'sair da conta');
  assert.equal(await app.keys.find(token), null, 'sem o WhatsApp ligado à conta, a chave não vale');

  const app2 = start({ features: ALL_FEATURES });
  const other = await app2.create(ana);
  const asked = await app2.say(ana, 'apagar meus dados');
  const [phrase] = asked.match(/APAGAR MEUS DADOS \d{6}/);

  await app2.say(ana, phrase);

  assert.equal(await app2.keys.find(other.token), null);
  assert.deepEqual(app2.live(ROOT), [], 'a chave não fica órfã no banco');
  assert.deepEqual(app2.live(BY_ID), []);
});

test('chave: a conta que trocou de dono no mesmo número não herda a chave antiga', async () => {
  const app = start();
  const { token } = await app.create(ana);

  // O número passa a estar ligado a outra conta.
  app.sessions[ana.phone] = { ...app.sessions[carlos.phone] };
  assert.equal(await app.keys.find(token), null);
});

test('chave: criar, usar e revogar ficam na atividade da conta; o uso entra uma vez por dia', async () => {
  const app = start();
  const { id, token } = await app.create(ana, { canal: 'app', name: 'Meu assistente' });
  const types = async () => (await app.audit.list(ana.tag)).map(({ canal, detalhe, tipo }) => `${tipo}/${canal}/${detalhe}`);

  assert.deepEqual(await types(), ['chave_criada/app/Meu assistente']);

  await app.keys.find(token);
  await app.keys.find(token);
  app.clock.now = new Date('2026-09-25T23:30:00.000Z');
  await app.keys.find(token);
  assert.deepEqual((await types()).filter((line) => line.startsWith('chave_usada')), ['chave_usada/api/Meu assistente'], 'três usos no mesmo dia, um registro');
  assert.equal((await app.keys.list(ana.tag))[0].usadoEm, '2026-09-25T23:30:00.000Z', 'a hora do último uso é atualizada depois de uma hora');

  app.clock.now = new Date('2026-09-26T08:00:00.000Z');
  await app.keys.find(token);
  assert.equal((await types()).filter((line) => line.startsWith('chave_usada')).length, 2, 'no dia seguinte, outro registro');

  app.clock.now = new Date('2026-09-26T08:05:00.000Z');
  await app.keys.revoke(ana.tag, id, { canal: 'app' });
  assert.equal((await types())[0], 'chave_revogada/app/Meu assistente');
  assert.ok(!JSON.stringify(await app.audit.list(ana.tag)).includes(token.slice(4, 20)), 'o segredo não entra na atividade');
});

test('chave: pelo WhatsApp a pessoa vê e revoga, mas não cria', async () => {
  const app = start();

  assert.match(await app.say(ana, 'chaves de acesso'), /Nenhuma chave de acesso existe na sua conta/);

  const first = await app.create(ana, { name: 'Planilha', scopes: ['expenses:read'] });
  const second = await app.create(ana, { name: 'Meu assistente' });
  const listed = await app.say(ana, 'minhas chaves de acesso');

  assert.match(listed, /Chaves de acesso da sua conta\* \(2\)/);
  assert.match(listed, /1\. Planilha · pode ler os gastos de cada mês · vale até 24\/12 · nunca usada/);
  assert.match(listed, /2\. Meu assistente · pode ler os gastos de cada mês e ler o resumo/);
  assert.ok(!listed.includes(first.token) && !listed.includes(first.token.slice(4, 16)), 'o segredo nunca aparece na conversa');

  await app.keys.find(first.token);
  assert.match(await app.say(ana, 'chaves de acesso'), /1\. Planilha .* último uso 25\/09/);

  assert.match(await app.say(ana, 'revogar chave 3'), /Não achei a chave 3/);
  assert.match(await app.say(ana, 'Revogar a chave 1.'), /a chave \*Planilha\* não vale mais/);
  assert.equal(await app.keys.find(first.token), null);
  assert.ok(await app.keys.find(second.token));

  assert.match(await app.say(ana, 'revogar todas as chaves'), /nenhuma chave de acesso vale mais/);
  assert.equal(await app.keys.find(second.token), null);
  assert.match(await app.say(ana, 'revogar todas as chaves'), /Não havia nenhuma chave de acesso/);

  // Pedir para criar pelo WhatsApp não cria nada.
  await app.say(ana, 'criar chave de acesso');
  assert.deepEqual(await app.keys.list(ana.tag), []);
});

test('chave: a lista de uma pessoa não mostra nem revoga as chaves de outra', async () => {
  const app = start();
  const theirs = await app.create(carlos, { name: 'Segredo do Carlos' });

  assert.match(await app.say(ana, 'chaves de acesso'), /Nenhuma chave de acesso existe/);
  assert.match(await app.say(ana, 'revogar chave 1'), /Não achei a chave 1/);
  assert.match(await app.say(ana, 'revogar todas as chaves'), /Não havia nenhuma/);
  assert.ok(await app.keys.find(theirs.token));
});

test('nome da chave: o que vem do aplicativo não vira formatação nem link na mensagem', async () => {
  const app = start();

  assert.equal(keyName('*Seu banco* https://golpe.example/entrar\n_urgente_'), 'Seu banco https golpe example entrar urg');
  assert.equal(keyName(''), 'Chave sem nome');
  assert.equal(keyName('   '), 'Chave sem nome');
  assert.equal(keyName(null), 'Chave sem nome');
  assert.equal(keyName('x'.repeat(200)).length, 40);

  await app.create(ana, { name: '*Seu banco* https://golpe.example/entrar\n_urgente_' });

  const listed = await app.say(ana, 'chaves de acesso');

  assert.match(listed, /1\. Seu banco https golpe example entrar urg · pode/);
  assert.doesNotMatch(listed, /https:\/\/|golpe\.example|_urgente_/);
});

test('chave: os dados que a pessoa vê e exporta mostram que a chave existe, sem o segredo', async () => {
  const app = start({ features: ALL_FEATURES });
  const { token } = await app.create(ana, { name: 'Planilha' });

  assert.match(await app.say(ana, 'meus dados'), /Chaves de acesso de outros programas: 1/);

  const exported = JSON.stringify(app.userValue(ana));

  assert.ok(exported.includes('Planilha'));
  assert.ok(!exported.includes(token) && !exported.includes(token.slice(4)));
});

test('com a IA ligada, ver e revogar chaves não passa pelo modelo', async () => {
  const { createAgentHarness } = require('./helpers/agent-harness');
  // O modelo rápido reescreveria as respostas do servidor, se elas chegassem até ele.
  const chat = createAgentHarness({ narrator: () => 'texto reescrito pela IA' });
  const { accessKeys } = chat.service.platform;
  const { token } = await accessKeys.create({ name: 'Meu assistente', phone: ana.phone, scopes: READ_ALL, tag: ana.tag });

  assert.match(await chat.say(ana, 'chaves de acesso'), /1\. Meu assistente/);
  assert.match(await chat.say(ana, 'revogar chave 1'), /Meu assistente\* não vale mais/);
  assert.equal(await accessKeys.find(token), null);
  assert.equal(chat.model.requests.length + chat.model.fastRequests.length, 0, 'nenhuma chamada ao modelo');
});
