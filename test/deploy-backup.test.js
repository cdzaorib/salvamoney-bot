'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { migrate } = require('../scripts/migrate-postgres');
const { listBackups, purgeBackups, restoreBackup, takeBackup } = require('../src/db/deploy-backup');
const { split } = require('../src/db/layout');
const { createMigrator } = require('../src/db/migrator');
const { createPostgresStore } = require('../src/db/postgres-store');
const { DATABASE_URL, createSchema } = require('./helpers/pg-schema');

const SOURCE = { grupos: { SALVAMONEY: { usuarios: { 111111: { gastos: { '2026_11': { g1: { desc: 'Feira', value: 12.34 } } }, nome: 'Carlos' }, 222222: { nome: 'Bia' } } } }, users: { 5521999990000: { tag: '111111' } } };
const NAME = 'grupos/SALVAMONEY/usuarios/111111/nome';
const never = { ref: () => { throw new Error('a origem antiga não pode ser lida'); } };

async function world(t, { migrated = false } = {}) {
  const pool = await createSchema(t);
  const logs = [];

  t.mock.method(console, 'log', (line) => logs.push(line));

  if (migrated) {
    await createMigrator({ logger: { error() {}, log() {}, warn() {} }, pool }).up();
  }

  await migrate({ apply: true, firebase: { ref: () => ({ once: async () => ({ val: () => SOURCE }) }) }, pool });

  const db = createPostgresStore(pool, { logger: { warn() {} } });
  const nameOf = async () => (await db.ref(NAME).once('value')).val();

  return { db, logs, nameOf, pool };
}

test('antes de cada versão nova: copia tudo, confere, não mexe nos dados nem mostra nada de ninguém', { skip: !DATABASE_URL }, async (t) => {
  const { db, logs, nameOf, pool } = await world(t);

  assert.deepEqual(await listBackups(pool), [], 'a primeira importação já é uma cópia do Firebase');
  assert.equal(await purgeBackups(pool), 0, 'sem a tabela, a limpeza não reclama');
  await db.ref(NAME).set('Carlos Souza');
  await migrate({ apply: true, firebase: never, pool });

  const [backup] = await listBackups(pool);

  assert.equal((await pool.query('SELECT payload FROM sm_deploy_backups WHERE id = $1', [backup.id])).rows[0].payload.grupos.SALVAMONEY.usuarios[111111].nome, 'Carlos Souza');
  assert.equal(await nameOf(), 'Carlos Souza');
  assert.match(logs.join('\n'), /Cópia de segurança 1 feita e conferida: 1 KB\. Fica guardada por 7 dias\.\nO Postgres já tem os dados/);
  assert.doesNotMatch(logs.join('\n'), /111111|5521999990000|Carlos|Feira|12[.,]34/);
});

// O comando inteiro, como o Railway roda. Um erro no fim dele, mesmo com a cópia feita, impede a versão nova de entrar.
test('o comando que roda antes de cada versão nova termina bem quando os dados já estão no banco', { skip: !DATABASE_URL }, async (t) => {
  const { pool } = await world(t);
  const { rows: [{ schema }] } = await pool.query('SELECT current_schema() AS schema');
  const url = new URL(DATABASE_URL);

  url.searchParams.set('options', `-c search_path=${schema}`);

  const root = path.join(__dirname, '..');
  const { status, stderr, stdout } = spawnSync(process.execPath, ['scripts/migrate-postgres.js', '--apply'], {
    cwd: root, encoding: 'utf8', env: { DATABASE_URL: url.toString().replaceAll('+', '%20'), FIREBASE_DB_URL: 'https://exemplo-default-rtdb.firebaseio.com', HOME: process.env.HOME, PATH: process.env.PATH, STORAGE_BACKEND: 'postgres' }, timeout: 30000,
  });

  assert.equal(status, 0, stderr);
  assert.match(stdout, /Cópia de segurança 1 feita e conferida/);
  assert.equal((await listBackups(pool)).length, 1);
});

test('sem conseguir copiar, o comando falha e a versão nova não entra', { skip: !DATABASE_URL }, async (t) => {
  const { nameOf, pool } = await world(t);

  await pool.query('CREATE TABLE sm_deploy_backups (id int, outro text)');
  await assert.rejects(migrate({ apply: true, firebase: never, pool }));
  assert.equal(await nameOf(), 'Carlos');
});

for (const layout of ['single', 'documents']) {
  test(`voltar uma cópia (${layout}): o ensaio não muda nada, e o que estava no banco fica guardado`, { skip: !DATABASE_URL }, async (t) => {
    const { db, nameOf, pool } = await world(t, { migrated: layout === 'documents' });

    if (layout === 'documents') {
      await split(pool, { apply: true });
    }

    const { id } = await takeBackup(pool);
    const accounts = async () => (await db.ref('grupos/SALVAMONEY/usuarios').once('value')).val();
    const before = await accounts();

    await db.ref(NAME).set('Estragado');
    await db.ref('grupos/SALVAMONEY/usuarios/222222').remove();
    await db.ref('grupos/SALVAMONEY/usuarios/333333/nome').set('Nova');

    const broken = await accounts();

    await restoreBackup(pool, id);
    assert.deepEqual([await accounts(), (await listBackups(pool)).length], [broken, 1], 'o ensaio é desfeito');

    const undo = await restoreBackup(pool, id, { apply: true });

    assert.deepEqual(await accounts(), before);
    await db.ref(NAME).set('Carlos Souza');
    assert.equal(await nameOf(), 'Carlos Souza', 'o bot continua gravando depois');
    await restoreBackup(pool, undo.before, { apply: true });
    assert.deepEqual(await accounts(), broken);

    if (layout === 'documents') {
      assert.deepEqual((await pool.query('SELECT owner FROM sm_documents WHERE owner IS NOT NULL ORDER BY owner')).rows.map(({ owner }) => owner), ['111111', '333333']);
    }

    await assert.rejects(restoreBackup(pool, 999, { apply: true }), /Não existe uma cópia/);
  });
}

test('uma cópia de outro formato do banco não volta, e a vencida é apagada', { skip: !DATABASE_URL }, async (t) => {
  const { pool } = await world(t, { migrated: true });
  const { id } = await takeBackup(pool);

  await split(pool, { apply: true });
  await assert.rejects(restoreBackup(pool, id, { apply: true }), /outro formato/);
  await takeBackup(pool);
  await pool.query("UPDATE sm_deploy_backups SET taken_at = now() - interval '6 days 23 hours'");
  assert.equal(await purgeBackups(pool), 0);
  await pool.query("UPDATE sm_deploy_backups SET taken_at = now() - interval '7 days 1 minute' WHERE id = $1", [id]);
  assert.equal(await purgeBackups(pool), 1);
  assert.equal((await listBackups(pool)).length, 1);
});
