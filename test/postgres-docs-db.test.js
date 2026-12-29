'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMigrator } = require('../src/db/migrator');
const { init, inspect, join, normalize, split } = require('../src/db/layout');
const { createPostgresStore } = require('../src/db/postgres-store');
const { createPostgresDb, replaceAt, segments } = require('../src/postgres-db');
const { LAYOUT_CHANGED, LOCK_CLASS, assemble, collect, createPostgresDocsDb, docDepth, docKey, lockId } = require('../src/postgres-docs-db');
const { DATABASE_URL, createSchema } = require('./helpers/pg-schema');

const quiet = { log() {}, warn() {} };
const read = async (db, path = '/') => (await db.ref(path).once('value')).val();

// Um banco no formato de documentos, vazio, e outro no formato de sempre (linha única).
async function docsDb(t, options) {
  const pool = await createSchema(t, options);

  await createMigrator({ logger: quiet, pool }).up();
  await init(pool, { apply: true });

  return { db: createPostgresDocsDb(pool), pool };
}

async function singleDb(t, payload = {}) {
  const pool = await createSchema(t);

  await createMigrator({ logger: quiet, pool }).up();
  await pool.query('INSERT INTO salvamoney_rtdb VALUES (1, $1::jsonb)', [JSON.stringify(payload)]);

  return { db: createPostgresDb(pool), pool };
}

// As regras do formato, conferidas direto nas linhas.
async function assertInvariants(pool) {
  const { rows } = await pool.query('SELECT path, owner, payload FROM sm_documents ORDER BY path');
  const paths = rows.map(({ path }) => path);

  rows.forEach(({ owner, path, payload }) => {
    const key = segments(path);

    assert.ok(key.length <= docDepth(key), `linha funda demais: ${path}`);
    assert.ok(!paths.some((other) => other !== path && other.startsWith(`${path}/`)), `linha dentro de outra: ${path}`);

    if (key.length < docDepth(key)) {
      assert.ok(typeof payload !== 'object' || Array.isArray(payload), `objeto guardado acima do nível dos documentos: ${path}`);
    }

    assert.equal(owner, key[0] === 'grupos' && key[2] === 'usuarios' && key.length === 4 ? key[3] : null, `dono errado: ${path}`);
  });
}

test('formato de documentos: onde cada documento começa', () => {
  assert.deepEqual(docKey(segments('grupos/SALVAMONEY/usuarios/111111/gastos/2026_8/a')), ['grupos', 'SALVAMONEY', 'usuarios', '111111']);
  assert.deepEqual(docKey(segments('grupos/SALVAMONEY/config/limite')), ['grupos', 'SALVAMONEY', 'config']);
  assert.deepEqual(docKey(segments('bot_sessions/5511999990001/pendingAction')), ['bot_sessions', '5511999990001']);
  assert.deepEqual(docKey(segments('plataforma/sessoes/abc/usadoEm')), ['plataforma', 'sessoes', 'abc']);
  // Acima do nível dos documentos não há documento: é a soma dos de baixo.
  ['', 'users', 'grupos', 'grupos/SALVAMONEY', 'grupos/SALVAMONEY/usuarios', 'plataforma', 'plataforma/sessoes'].forEach((path) => assert.equal(docKey(segments(path)), null, path));
});

test('formato de documentos: dividir e remontar devolve o mesmo banco', () => {
  const root = {
    bot_sessions: { 5511999990001: { tag: '111111' } },
    grupos: { SALVAMONEY: { config: { limite: 5 }, usuarios: { 111111: { gastos: { '2026_8': { a: { value: 10.5 } } }, nome: 'Ana' }, 222222: { nome: 'Carlos' } } } },
    lista: [1, 2, { x: 1 }],
    plataforma: { sessoes: { h1: { tag: '111111' } } },
    users: { 5511999990001: '111111' },
    versao: 3,
  };
  const rows = collect([], root);

  assert.deepEqual(rows.map(({ owner, path }) => [path, owner]).sort(), [
    ['bot_sessions/5511999990001', null], ['grupos/SALVAMONEY/config', null], ['grupos/SALVAMONEY/usuarios/111111', '111111'],
    ['grupos/SALVAMONEY/usuarios/222222', '222222'], ['lista', null], ['plataforma/sessoes/h1', null], ['users/5511999990001', null], ['versao', null],
  ]);
  assert.deepEqual(assemble(rows, []), root);
  assert.deepEqual(assemble(rows.filter(({ path }) => path.startsWith('grupos/SALVAMONEY/usuarios/')), ['grupos', 'SALVAMONEY', 'usuarios']), root.grupos.SALVAMONEY.usuarios);
  assert.equal(assemble(rows.filter(({ path }) => path === 'lista'), ['lista', '2', 'x']), 1, 'dentro de uma lista guardada acima dos documentos');
  assert.equal(assemble([], ['users']), null);
  assert.throws(() => collect([], { users: { 'a/b': 1 } }), /Chave inválida em "users"/);
  assert.throws(() => collect([], { '': 1 }), /Chave inválida/);
  assert.throws(() => collect([], 5), /raiz do banco precisa ser um objeto/);
});

// Gerador com semente: o mesmo teste, as mesmas operações, sempre.
function random(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6D2B79F5) >>> 0;

    let value = Math.imul(state ^ (state >>> 15), 1 | state);

    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;

    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (list) => list[Math.floor(next() * list.length)];

  return { next, pick };
}

const BASES = [
  'users/p1', 'users/p2', 'users', 'bot_sessions/p1', 'grupos/SALVAMONEY/usuarios/t1', 'grupos/SALVAMONEY/usuarios/t2', 'grupos/SALVAMONEY/usuarios',
  'grupos/SALVAMONEY/config', 'grupos/SALVAMONEY', 'grupos', 'plataforma/sessoes/h1', 'plataforma/sessoes', 'plataforma', 'lista', 'solto', 'outro/x',
];
const KEYS = ['a', 'b', 'gastos', '0', '1', '2', 'nome'];

function randomPath({ next, pick }) {
  const extra = Array.from({ length: Math.floor(next() * 4) }, () => pick(KEYS));

  return [...segments(pick(BASES)), ...extra].join('/');
}

function randomValue(rng, depth = 0) {
  const roll = rng.next();

  if (roll < 0.12) return null;
  if (roll < 0.3) return Math.round(rng.next() * 100000) / 100;
  if (roll < 0.42) return rng.pick(['texto', 'ção', '', 'a/b', '0']);
  if (roll < 0.47) return rng.next() < 0.5;
  if (roll < 0.62 && depth < 3) return Array.from({ length: Math.floor(rng.next() * 4) }, () => randomValue(rng, depth + 1) ?? 0);
  if (depth >= 3) return 1;

  return Object.fromEntries(Array.from({ length: Math.floor(rng.next() * 4) }, () => [rng.pick(KEYS), randomValue(rng, depth + 1)]));
}

test('formato de documentos: mesmas respostas que a linha única, operação por operação', { skip: !DATABASE_URL }, async (t) => {
  const docs = await docsDb(t);
  const single = await singleDb(t);
  const compare = async (path, label) => {
    const [fromDocs, fromSingle] = [await read(docs.db, path), await read(single.db, path)];

    assert.deepEqual(normalize(fromDocs), normalize(fromSingle), `${label} · leitura de "${path}"`);
  };

  for (const seed of [1, 2, 3]) {
    const rng = random(seed);
    // O mesmo banco, só na memória: o que a linha única faz, sem o PostgreSQL no meio.
    let model = normalize(await read(single.db)) || {};

    for (let step = 0; step < 220; step += 1) {
      const path = randomPath(rng);
      const kind = rng.pick(['set', 'set', 'update', 'update', 'remove', 'transaction']);
      const label = `semente ${seed}, passo ${step}, ${kind} em "${path}"`;

      if (kind === 'set') {
        const value = randomValue(rng);

        await Promise.all([docs.db.ref(path).set(value), single.db.ref(path).set(value)]);
        model = replaceAt(model, segments(path), value) ?? {};
      } else if (kind === 'remove') {
        await Promise.all([docs.db.ref(path).remove(), single.db.ref(path).remove()]);
        model = replaceAt(model, segments(path), null) ?? {};
      } else if (kind === 'update') {
        const values = Object.fromEntries(Array.from({ length: 1 + Math.floor(rng.next() * 3) }, () => [
          Array.from({ length: 1 + Math.floor(rng.next() * 2) }, () => rng.pick(KEYS)).join('/'), randomValue(rng),
        ]));

        await Promise.all([docs.db.ref(path).update(values), single.db.ref(path).update(values)]);
        Object.entries(values).forEach(([key, value]) => {
          model = replaceAt(model, [...segments(path), ...segments(key)], value) ?? {};
        });
      } else {
        const outcome = rng.pick(['troca', 'desiste', 'apaga', 'soma']);
        const replacement = randomValue(rng);
        const transform = (current) => {
          if (outcome === 'desiste') return undefined;
          if (outcome === 'apaga') return null;
          if (outcome === 'soma') return (typeof current === 'number' ? current : 0) + 1;

          return replacement;
        };
        const [fromDocs, fromSingle] = await Promise.all([docs.db.ref(path).transaction(transform), single.db.ref(path).transaction(transform)]);

        assert.equal(fromDocs.committed, fromSingle.committed, label);
        assert.deepEqual(normalize(fromDocs.snapshot.val()), normalize(fromSingle.snapshot.val()), `${label} · valor devolvido`);

        if (fromSingle.committed) {
          model = replaceAt(model, segments(path), fromSingle.snapshot.val()) ?? {};
        }
      }

      await compare('/', label);
      await compare(path, label);
      await compare(randomPath(rng), label);
      assert.deepEqual(normalize(await read(docs.db)), normalize(model), `${label} · contra o modelo na memória`);
    }

    await assertInvariants(docs.pool);
  }
});

test('formato de documentos: gravações ao mesmo tempo não se perdem', { skip: !DATABASE_URL }, async (t) => {
  const { db, pool } = await docsDb(t, { max: 12 });
  const user = db.ref('grupos/SALVAMONEY/usuarios/111111');

  // Várias mudanças no mesmo documento, que ainda nem existe.
  await Promise.all(Array.from({ length: 12 }, (_, index) => user.update({ [`metas/${index}`]: index })));
  assert.equal(Object.keys((await read(db, 'grupos/SALVAMONEY/usuarios/111111')).metas).length, 12);

  // Uma só confirmação entre várias tentativas.
  const claims = await Promise.all(Array.from({ length: 8 }, () => db.ref('claims/evento').transaction((current) => (current ? undefined : { confirmed: true }))));

  assert.equal(claims.filter(({ committed }) => committed).length, 1);
  assert.ok(claims.every(({ snapshot }) => snapshot.val()?.confirmed));

  // Um contador somado por muitos ao mesmo tempo.
  await Promise.all(Array.from({ length: 40 }, () => db.ref('plataforma/contadores/visitas/total').transaction((current) => (current || 0) + 1)));
  assert.equal(await read(db, 'plataforma/contadores/visitas/total'), 40);

  // Documentos diferentes, mais uma gravação acima deles no meio: ninguém trava ninguém para sempre.
  await Promise.all([
    ...Array.from({ length: 20 }, (_, index) => db.ref(`users/p${index}`).set(`tag${index}`)),
    db.ref('users').update({ extra: 'x' }),
    db.ref('grupos/SALVAMONEY/usuarios').update({ '222222/nome': 'Carlos', '333333/nome': 'Bia' }),
  ]);
  assert.equal(Object.keys(await read(db, 'users')).length, 21);
  assert.deepEqual(Object.keys(await read(db, 'grupos/SALVAMONEY/usuarios')).sort(), ['111111', '222222', '333333']);

  // Uma lista acima do nível dos documentos, mexida por dois ao mesmo tempo: vale uma das duas ordens.
  for (let round = 0; round < 5; round += 1) {
    await db.ref('lista').set(['a', 'b', { bar: 2 }]);
    await Promise.all([db.ref('lista/1').remove(), db.ref('lista/2/foo').set(1)]);
    assert.deepEqual(await read(db, 'lista'), { 0: 'a', 2: { bar: 2, foo: 1 } });
  }

  const pushed = await db.ref('grupos/SALVAMONEY/usuarios/111111/gastos/2026_8').push({ value: 10 });

  assert.ok(pushed.key);
  assert.deepEqual(await read(db, `grupos/SALVAMONEY/usuarios/111111/gastos/2026_8/${pushed.key}`), { value: 10 });
  await pushed.remove();
  assert.equal((await pushed.once('value')).exists(), false);
  await assertInvariants(pool);
});

test('formato de documentos: gravar na conta de uma pessoa não espera a gravação na conta de outra', { skip: !DATABASE_URL }, async (t) => {
  const { db, pool } = await docsDb(t);
  const holder = await pool.connect();

  await db.ref('grupos/SALVAMONEY/usuarios/111111/nome').set('Ana');
  await db.ref('grupos/SALVAMONEY/usuarios/222222/nome').set('Carlos');

  try {
    // Alguém está no meio de uma gravação na conta da Ana.
    await holder.query('BEGIN');
    await holder.query(`SELECT pg_advisory_xact_lock(${LOCK_CLASS}, ${lockId('grupos/SALVAMONEY/usuarios/111111')})`);

    let anaDone = false;
    const ana = db.ref('grupos/SALVAMONEY/usuarios/111111/nome').set('Ana Maria').then(() => {
      anaDone = true;
    });

    // A conta do Carlos grava e lê normalmente enquanto isso.
    await db.ref('grupos/SALVAMONEY/usuarios/222222/nome').set('Carlos Eduardo');
    await db.ref('bot_sessions/5511999990002').set({ tag: '222222' });
    assert.equal(await read(db, 'grupos/SALVAMONEY/usuarios/222222/nome'), 'Carlos Eduardo');
    assert.equal(await read(db, 'grupos/SALVAMONEY/usuarios/111111/nome'), 'Ana', 'ler não espera ninguém');
    assert.equal(anaDone, false, 'a segunda gravação na conta da Ana espera a primeira');

    await holder.query('COMMIT');
    await ana;
    assert.equal(await read(db, 'grupos/SALVAMONEY/usuarios/111111/nome'), 'Ana Maria');
  } finally {
    await holder.query('ROLLBACK').catch(() => {});
    holder.release();
  }
});

test('formato de documentos: valor inválido não grava nada', { skip: !DATABASE_URL }, async (t) => {
  const { db, pool } = await docsDb(t);

  await db.ref('users/p1').set('111111');
  await assert.rejects(db.ref('users').set({ 'a/b': 1, p2: '222222' }), /Chave inválida/);
  await assert.rejects(db.ref('users/p3').set(undefined), /Valor ausente/);
  await assert.rejects(db.ref('users').update({ p4: undefined }), /Valor ausente/);
  await assert.rejects(db.ref('/').set(5), /raiz do banco precisa ser um objeto/);
  await assert.rejects(db.ref('users').once('child_added'), /não suportado/);
  assert.deepEqual(await read(db), { users: { p1: '111111' } });
  // O caractere nulo, que o PostgreSQL não guarda em texto, sai sem derrubar a gravação.
  await db.ref('users/p5').set('a\0b');
  assert.equal(await read(db, 'users/p5'), 'ab');
  await assertInvariants(pool);
});

test('troca de formato: dividir confere, não mexe na linha única, e o bot troca sozinho', { skip: !DATABASE_URL }, async (t) => {
  const seed = {
    bot_sessions: { 5511999990001: { tag: '111111' } },
    grupos: { SALVAMONEY: { usuarios: { 111111: { gastos: { '2026_8': { a: { value: 10.5 }, b: { value: 0.1 } } }, nome: 'Ana' }, 222222: { nome: 'Carlos' } } } },
    lista: ['a', 'b'],
    users: { 5511999990001: '111111', 5511999990002: '222222' },
    versao: 3,
  };
  const { pool } = await singleDb(t, seed);
  const warnings = [];
  const store = createPostgresStore(pool, { logger: { warn: (message) => warnings.push(message) } });

  await store.verifyImported();
  assert.equal(await store.layout(), 'single');
  await store.ref('users/5511999990003').set('333333');

  // O ensaio faz tudo, confere e desfaz.
  assert.deepEqual(await split(pool), { accounts: 2, applied: false, documents: 8 });
  assert.equal((await inspect(pool)).layout, 'single');
  assert.equal((await inspect(pool)).documents.total, 0);

  assert.deepEqual(await split(pool, { apply: true }), { accounts: 2, applied: true, documents: 8 });
  assert.deepEqual(await split(pool, { apply: true }), { already: true, applied: true });

  const after = await inspect(pool);

  assert.equal(after.layout, 'documents');
  assert.deepEqual([after.documents.total, after.documents.accounts], [8, 2]);

  // A linha única fica como estava, e ninguém mais grava nela.
  const frozen = (await pool.query('SELECT payload FROM salvamoney_rtdb WHERE id = 1')).rows[0].payload;

  assert.deepEqual(frozen, { ...seed, users: { ...seed.users, 5511999990003: '333333' } });
  await assert.rejects(createPostgresDb(pool).ref('users/x').set('y'), (error) => error.code === LAYOUT_CHANGED);

  // O bot que já estava no ar: a gravação seguinte cai no formato novo, sem reinício.
  await store.ref('grupos/SALVAMONEY/usuarios/111111/gastos/2026_8/c').set({ value: 7 });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /formato dos dados mudou para "documents"/);
  assert.equal(await store.layout(), 'documents');
  assert.deepEqual(await read(store, 'grupos/SALVAMONEY/usuarios/111111/gastos/2026_8'), { a: { value: 10.5 }, b: { value: 0.1 }, c: { value: 7 } });
  assert.deepEqual(await read(store, 'users'), { 5511999990001: '111111', 5511999990002: '222222', 5511999990003: '333333' });
  assert.deepEqual((await pool.query('SELECT payload FROM salvamoney_rtdb WHERE id = 1')).rows[0].payload, frozen, 'a linha única não mudou');

  const pushed = await store.ref('lista').push('c');

  assert.equal(await read(store, `lista/${pushed.key}`), 'c');

  // Um bot novo já sobe no formato certo.
  const restarted = createPostgresStore(pool, { logger: quiet });

  await restarted.verifyImported();
  assert.equal(await restarted.layout(), 'documents');
  assert.equal(await read(restarted, 'grupos/SALVAMONEY/usuarios/222222/nome'), 'Carlos');
});

test('troca de formato: o caminho de volta junta tudo, guarda a linha antiga e o bot volta sozinho', { skip: !DATABASE_URL }, async (t) => {
  const { pool } = await singleDb(t, { users: { p1: '111111' }, versao: 1 });
  const store = createPostgresStore(pool, { logger: quiet });

  await split(pool, { apply: true });
  await store.ref('users/p2').set('222222');
  await store.ref('grupos/SALVAMONEY/usuarios/111111').set({ nome: 'Ana' });

  assert.deepEqual(await join(pool), { applied: false, documents: 4 }, 'ensaio');
  assert.equal((await inspect(pool)).layout, 'documents');
  assert.deepEqual(await join(pool, { apply: true }), { applied: true, documents: 4 });
  assert.deepEqual(await join(pool, { apply: true }), { already: true, applied: true });

  const expected = { grupos: { SALVAMONEY: { usuarios: { 111111: { nome: 'Ana' } } } }, users: { p1: '111111', p2: '222222' }, versao: 1 };

  assert.deepEqual((await pool.query('SELECT payload FROM salvamoney_rtdb WHERE id = 1')).rows[0].payload, expected);
  assert.deepEqual((await pool.query('SELECT reason, payload FROM salvamoney_rtdb_backup')).rows, [{ payload: { users: { p1: '111111' }, versao: 1 }, reason: 'antes de juntar os documentos' }]);

  // Quem estava gravando em documentos passa para a linha única na gravação seguinte.
  await store.ref('users/p3').set('333333');
  assert.equal(await store.layout(), 'single');
  assert.deepEqual(await read(store, 'users'), { p1: '111111', p2: '222222', p3: '333333' });
  await assert.rejects(createPostgresDocsDb(pool).ref('users/x').set('y'), (error) => error.code === LAYOUT_CHANGED);

  // Dividir de novo: os documentos antigos não valem mais, e só saem com a confirmação.
  await assert.rejects(split(pool, { apply: true }), /documentos de uma divisão anterior/);
  assert.deepEqual(await split(pool, { apply: true, replaceStale: true }), { accounts: 1, applied: true, documents: 5 });
  assert.deepEqual(await read(createPostgresDocsDb(pool), 'users'), { p1: '111111', p2: '222222', p3: '333333' });
});

test('troca de formato: banco novo começa em documentos; banco com dados não é reiniciado', { skip: !DATABASE_URL }, async (t) => {
  const empty = await createSchema(t);

  await assert.rejects(init(empty, { apply: true }), /Rode antes: npm run db:migrate/);
  await assert.rejects(split(empty, { apply: true }), /Rode antes: npm run db:migrate/);
  assert.deepEqual(await inspect(empty), { documents: null, layout: 'single', migrated: false, single: null });

  await createMigrator({ logger: quiet, pool: empty }).up();
  await assert.rejects(createPostgresStore(empty, { logger: quiet }).verifyImported(), /Importação do Firebase ausente/);
  await assert.rejects(split(empty, { apply: true }), /Não há dados na linha única/);
  assert.deepEqual(await init(empty), { applied: false });
  assert.deepEqual(await init(empty, { apply: true }), { applied: true });
  assert.deepEqual(await init(empty, { apply: true }), { already: true, applied: true });

  const store = createPostgresStore(empty, { logger: quiet });

  await store.verifyImported();
  assert.equal(await read(store), null);
  await store.ref('users/p1').set('111111');
  assert.deepEqual(await read(store), { users: { p1: '111111' } });
  await assert.rejects(init(empty, { apply: true }), /já tem dados/);

  const { pool: withData } = await singleDb(t, { users: { p1: '111111' } });

  await assert.rejects(init(withData, { apply: true }), /já tem dados/);
  assert.equal((await inspect(withData)).layout, 'single');
});

test('o bot inteiro sobre o formato de documentos: conta, gasto, resumo, aparelho e exclusão', { skip: !DATABASE_URL }, async (t) => {
  const { getFirebaseOps } = require('../src/firebase-db');
  const { USERS, baseSeed, createHarness, ALL_FEATURES } = require('./helpers/assistant-harness');
  const { ana, carlos } = USERS;
  const { db, pool } = await docsDb(t);

  await db.ref('/').set(baseSeed());

  // O bot de sempre, com o PostgreSQL de verdade no lugar do banco de mentira dos outros testes.
  const chat = createHarness({ features: { ...ALL_FEATURES, conversationalAi: false }, firebaseOpsOverrides: { ...getFirebaseOps(), ref: (_, path) => db.ref(path) } });
  const { devicePairing, deviceSessions } = chat.service.platform;

  assert.match(await chat.say(ana, 'mercado 120,50'), /Anotei: \*mercado\* — R\$ 120,50/i);
  assert.match(await chat.say(ana, 'uber 30'), /R\$ 30,00/);
  assert.match(await chat.say(carlos, 'pizza 60'), /R\$ 60,00/);
  assert.match(await chat.say(ana, 'quanto gastei esse mês?'), /R\$ 150,50/);
  assert.match(await chat.say(carlos, 'quanto gastei esse mês?'), /R\$ 60,00/);

  // Cada conta é uma linha, com o dono anotado.
  const { rows } = await pool.query("SELECT owner, jsonb_object_keys(payload -> 'gastos') AS mes FROM sm_documents WHERE owner IS NOT NULL AND payload ? 'gastos' ORDER BY owner");

  assert.deepEqual(rows.map(({ owner }) => owner), [ana.tag, carlos.tag]);

  // Entrar pelo aplicativo e remover o aparelho.
  const pairing = await devicePairing.start({ device: 'iPhone da Ana' });

  await chat.say(ana, pairing.code);
  assert.match(await chat.say(ana, 'sim'), /^Liberado/);

  const claimed = await devicePairing.claim(pairing);

  assert.equal(claimed.status, 'approved');
  assert.equal((await deviceSessions.find(claimed.token)).tag, ana.tag);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM sm_documents WHERE path LIKE 'plataforma/sessoes/%'")).rows[0].n, 1);
  assert.match(await chat.say(ana, 'desconectar aparelho 1'), /não acessa mais/);
  assert.equal(await deviceSessions.find(claimed.token), null);

  // Apagar a conta tira o documento dela e deixa o do outro intacto.
  const asked = await chat.say(ana, 'apagar meus dados');

  await chat.say(ana, asked.match(/APAGAR MEUS DADOS \d{6}/)[0]);
  assert.deepEqual((await pool.query('SELECT owner FROM sm_documents WHERE owner IS NOT NULL ORDER BY owner')).rows.map(({ owner }) => owner).filter((owner) => [ana.tag, carlos.tag].includes(owner)), [carlos.tag]);
  assert.match(await chat.say(carlos, 'quanto gastei esse mês?'), /R\$ 60,00/);
  await assertInvariants(pool);
});
