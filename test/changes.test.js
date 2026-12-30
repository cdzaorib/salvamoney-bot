'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AREAS, SILENT, createChangeFeed, describe } = require('../src/platform/changes');
const { createFakeFirebase } = require('./helpers/fake-firebase');

const USER = 'grupos/SALVAMONEY/usuarios/111111';
const NOW = new Date('2026-09-25T15:00:00.000Z');

function setup({ overrides = {}, ...options } = {}) {
  const firebase = createFakeFirebase({});
  const clock = { now: NOW };
  const feed = createChangeFeed({ db: {}, firebaseOps: { ...firebase.ops, ...overrides }, now: () => clock.now, settleMs: 5, ...options });
  const { ops } = feed;

  return { clock, feed, firebase, ops, write: async (path, value = { ok: true }) => await ops.set(ops.ref({}, path), value) };
}

const areasOf = ({ events }) => events.map(({ area }) => area).sort();

test('mudanças: quem nunca perguntou não ocupa memória, e a primeira pergunta manda carregar tudo', async () => {
  const { feed, write } = setup();

  await write(`${USER}/gastos/2026_8/a`);

  const first = feed.read('111111');

  assert.deepEqual([first.reset, first.events], [true, []]);
  assert.deepEqual(feed.read('111111', first.cursor), { cursor: first.cursor, events: [], reset: false });
});

test('mudanças: um gasto diz o mês dele; os números do painel mudam junto; o cursor anda', async () => {
  const { feed, write } = setup();
  const { cursor } = feed.read('111111');

  await write(`${USER}/gastos/2026_8/a`);
  await write(`${USER}/gastos/2026_11/b`);

  const news = feed.read('111111', cursor);

  assert.deepEqual(areasOf(news), ['dashboard', 'expenses']);
  assert.deepEqual(news.events.find(({ area }) => area === 'expenses').months, ['2026-09', '2026-12']);
  assert.ok(news.events.every(({ at, id }) => at === NOW.toISOString() && id));
  // Perguntar de novo com o mesmo cursor (a resposta se perdeu no caminho) traz os mesmos eventos, com os mesmos ids.
  assert.deepEqual(feed.read('111111', cursor), news);
  assert.deepEqual(feed.read('111111', news.cursor).events, []);

  await write(`${USER}/gastos/2026_11/c`);
  assert.deepEqual(feed.read('111111', news.cursor).events.find(({ area }) => area === 'expenses').months, ['2026-12']);
  // Quem ficou para trás recebe tudo o que mudou desde então, uma vez cada parte.
  assert.deepEqual(feed.read('111111', cursor).events.find(({ area }) => area === 'expenses').months, ['2026-09', '2026-12']);
});

test('mudanças: quando qualquer mês pode ter mudado, o evento não promete um mês', async () => {
  const { feed, ops, write } = setup();
  const { cursor } = feed.read('111111');

  await write(`${USER}/gastos/2026_8/a`);
  await ops.remove(ops.ref({}, `${USER}/gastos`));
  await write(`${USER}/gastos/2026_9/b`);

  const { events } = feed.read('111111', cursor);

  assert.equal('months' in events.find(({ area }) => area === 'expenses'), false);

  // A conta inteira foi apagada ou criada: tudo mudou.
  const { cursor: after } = feed.read('111111', cursor);

  await ops.update(ops.ref({}), { [USER]: null });
  assert.ok(areasOf(feed.read('111111', after)).length > 15);
});

test('mudanças: com os meses do banco começando em 1, o mês sai certo do mesmo jeito', async () => {
  const { feed, write } = setup({ monthIndexMode: 'one' });
  const { cursor } = feed.read('111111');

  await write(`${USER}/gastos/2026_9/a`);
  assert.deepEqual(feed.read('111111', cursor).events.find(({ area }) => area === 'expenses').months, ['2026-09']);
});

test('mudanças: uma gravação em vários lugares marca cada um, e a conta de um não aparece para o outro', async () => {
  const { feed, ops } = setup();
  const ana = feed.read('111111').cursor;
  const carlos = feed.read('222222').cursor;
  const bia = feed.read('333333').cursor;

  await ops.update(ops.ref({}), {
    'grupos/SALVAMONEY/usuarios/111111/cobrancasEnviadas/x': { a: 1 },
    'grupos/SALVAMONEY/usuarios/222222/cobrancasRecebidas/x': { a: 1 },
    'notificacoes/222222/n1': { a: 1 },
  });

  assert.deepEqual(areasOf(feed.read('111111', ana)), ['charges', 'dashboard', 'pending']);
  assert.deepEqual(areasOf(feed.read('222222', carlos)), ['charges', 'dashboard', 'notifications', 'pending']);
  assert.deepEqual(feed.read('333333', bia).events, []);
});

test('mudanças: o que falhou ou desistiu de gravar não vira novidade', async () => {
  const { feed, ops } = setup({ overrides: { set: async () => Promise.reject(new Error('banco fora do ar')) } });
  const { cursor } = feed.read('111111');

  await assert.rejects(ops.set(ops.ref({}, `${USER}/metas/a`), 1), /fora do ar/);
  await ops.transaction(ops.ref({}, `${USER}/metas/a`), () => undefined);
  assert.deepEqual(feed.read('111111', cursor).events, []);

  await ops.transaction(ops.ref({}, `${USER}/metas/a`), () => 'ativa');
  assert.deepEqual(areasOf(feed.read('111111', cursor)), ['dashboard', 'goals']);
});

test('mudanças: o que é de várias pessoas avisa todas que participam, e só elas', async () => {
  const { feed, ops, write } = setup();

  await write('metasCompartilhadas/m1', { nome: 'Viagem', participantes: { 111111: { estado: 'ativa' }, 222222: { estado: 'convite' } } });

  const cursors = Object.fromEntries(['111111', '222222', '333333'].map((tag) => [tag, feed.read(tag).cursor]));

  await ops.update(ops.ref({}, 'metasCompartilhadas/m1'), { alvo: 6000 });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(['111111', '222222', '333333'].map((tag) => areasOf(feed.read(tag, cursors[tag]))), [['dashboard', 'goals'], ['dashboard', 'goals'], []]);
});

test('mudanças: funciona com o endereço em objeto, como no Firebase e no PostgreSQL', async () => {
  const written = [];
  const feed = createChangeFeed({
    db: {},
    firebaseOps: { ref: (db, path) => ({ toString: () => `banco/${path}` }), set: async (reference, value) => written.push([String(reference), value]) },
  });
  const { cursor } = feed.read('111111');

  await feed.ops.set(feed.ops.ref({}, `${USER}/cartoes/c1`), { apelido: 'Nubank' });
  assert.deepEqual(written, [[`banco/${USER}/cartoes/c1`, { apelido: 'Nubank' }]]);
  assert.deepEqual(areasOf(feed.read('111111', cursor)), ['cards', 'dashboard']);
  // O que o banco não oferece continua não existindo: quem confere isso antes de usar segue funcionando.
  assert.equal(feed.ops.transaction, undefined);
});

test('esperar: responde assim que algo muda, junta o que mudou logo em seguida e, sem novidade, responde no prazo', async () => {
  const { feed, write } = setup({ settleMs: 40 });
  const { cursor } = feed.read('111111');
  const startedAt = Date.now();
  const waiting = feed.wait('111111', cursor, { ms: 5000 });

  setTimeout(() => write(`${USER}/metas/a`), 20);
  setTimeout(() => write(`${USER}/cartoes/a`), 30);

  const news = await waiting;

  assert.ok(Date.now() - startedAt < 2000);
  assert.deepEqual([areasOf(news), news.held], [['cards', 'dashboard', 'goals'], true]);

  const quiet = await feed.wait('111111', news.cursor, { ms: 30 });

  assert.deepEqual([quiet.events, quiet.cursor, quiet.held], [[], news.cursor, true]);
  // Quem já tem novidade para receber, ou não tem cursor, não espera.
  assert.deepEqual([areasOf(await feed.wait('111111', cursor, { ms: 5000 })), (await feed.wait('111111', null, { ms: 5000 })).reset], [['cards', 'dashboard', 'goals'], true]);
});

test('esperar: a janela que fechou solta o lugar, e janelas demais da mesma pessoa não ficam presas no servidor', async () => {
  const { feed, write } = setup();
  const { cursor } = feed.read('111111');
  const closed = new AbortController();
  const gone = feed.wait('111111', cursor, { ms: 5000, signal: closed.signal });

  closed.abort();
  assert.deepEqual((await gone).events, []);
  assert.equal((await feed.wait('111111', cursor, { ms: 5000, signal: closed.signal })).held, false, 'já tinha ido embora');

  const waiting = Array.from({ length: 6 }, () => feed.wait('111111', cursor, { ms: 5000 }));
  const extra = await feed.wait('111111', cursor, { ms: 5000 });

  assert.deepEqual([extra.held, extra.events], [false, []]);

  await write(`${USER}/metas/a`);
  assert.deepEqual((await Promise.all(waiting)).map(areasOf), Array(6).fill(['dashboard', 'goals']));
  // Os lugares voltaram.
  assert.equal((await feed.wait('111111', feed.read('111111', cursor).cursor, { ms: 5 })).held, true);
});

test('mudanças: um cursor de outro servidor, inventado ou do futuro manda recarregar tudo', async () => {
  const { feed, write } = setup();
  const { cursor } = feed.read('111111');

  await write(`${USER}/metas/a`);

  const other = setup().feed.read('111111').cursor;
  const [epoch] = cursor.split('.');

  for (const strange of [other, 'qualquer coisa', '', `${epoch}.999`, `${epoch}.-1`, feed.read('222222').cursor]) {
    const { events, reset } = feed.read('111111', strange);

    assert.deepEqual([reset, events], [true, []], strange);
  }
});

test('mudanças: quem sumiu há mais tempo sai da memória, e recebe a ordem de recarregar se voltar', async () => {
  const { clock, feed, write } = setup({ maxAccounts: 2 });
  const ana = feed.read('111111').cursor;

  clock.now = new Date(NOW.getTime() + 1000);

  const carlos = feed.read('222222').cursor;

  clock.now = new Date(NOW.getTime() + 2000);
  feed.read('333333');
  assert.equal(feed.read('222222', carlos).reset, false);
  assert.equal(feed.read('111111', ana).reset, true);

  // Parado há horas também sai, mesmo com lugar sobrando.
  const roomy = setup();
  const old = roomy.feed.read('111111').cursor;

  roomy.clock.now = new Date(NOW.getTime() + 3 * 60 * 60 * 1000);
  await write(`${USER}/metas/a`);
  roomy.feed.read('222222');
  assert.equal(roomy.feed.read('111111', old).reset, true);
});

test('mapa das mudanças: cada lugar tem uma decisão só, e um lugar novo aparece como "other"', () => {
  assert.deepEqual(Object.keys(AREAS).filter((name) => SILENT.has(name)), []);
  assert.deepEqual(describe(`${USER}/novidade/x`).areas, ['other']);
  assert.deepEqual(describe(`${USER}/idempotencia/x`).areas, []);
  assert.deepEqual([describe('users/5511911111111'), describe('plataforma/sessoes/x'), describe('')], [null, null, null]);
  assert.deepEqual([describe(`${USER}/memoria/conversa`).areas, describe(`${USER}/memoria/resumo`).areas, describe(`${USER}/memoria`).areas.sort()], [['chat'], [], ['chat', 'memory']]);
});
