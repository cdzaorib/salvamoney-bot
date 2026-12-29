'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMigrator, readMigrations } = require('../src/db/migrator');
const { DATABASE_URL, createSchema } = require('./helpers/pg-schema');

const quiet = { log() {} };

function folder(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-migracoes-'));

  Object.entries(files).forEach(([name, sql]) => fs.writeFileSync(path.join(dir, name), sql));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));

  return dir;
}

test('migrações: os arquivos do projeto estão numerados em sequência e nenhum apaga dados', () => {
  const list = readMigrations(path.join(__dirname, '..', 'migrations'));

  assert.ok(list.length >= 2);
  assert.deepEqual(list.map(({ version }) => version), list.map((_, index) => index + 1));
  assert.deepEqual(list.filter(({ destructive }) => destructive).map(({ name }) => name), []);
});

test('migrações: nome fora do padrão, buraco e repetição na numeração são recusados antes de tocar no banco', (t) => {
  assert.throws(() => readMigrations(folder(t, { '1_curto.sql': 'SELECT 1' })), /Nome de migração inválido/);
  assert.throws(() => readMigrations(folder(t, { '0001_a.sql': 'SELECT 1', '0003_c.sql': 'SELECT 1' })), /em sequência/);
  assert.throws(() => readMigrations(folder(t, { '0001_a.sql': 'SELECT 1', '0001_b.sql': 'SELECT 1' })), /em sequência/);
});

test('migrações: o que apaga dado ou estrutura é reconhecido, e um comentário não engana', (t) => {
  const list = readMigrations(folder(t, {
    '0001_cria.sql': '-- não faz drop table nem delete from nada\nCREATE TABLE a (id int);',
    '0002_apaga_coluna.sql': 'ALTER TABLE a\n  DROP COLUMN id;',
    '0003_apaga_linhas.sql': 'DELETE FROM a;',
    '0004_esvazia.sql': 'truncate a;',
    '0005_marcada.sql': '-- destrutiva: autorizada\nDROP TABLE a;',
  }));

  assert.deepEqual(list.map(({ destructive }) => destructive), [false, true, true, true, true]);
  assert.deepEqual(list.map(({ destructiveAuthorized }) => destructiveAuthorized), [false, false, false, false, true]);
});

test('migrações: aplica em ordem, uma vez só, e anota o que rodou', { skip: !DATABASE_URL }, async (t) => {
  const pool = await createSchema(t);
  const dir = folder(t, {
    '0001_contas.sql': 'CREATE TABLE contas (id int PRIMARY KEY);',
    '0002_gastos.sql': 'CREATE TABLE gastos (id int PRIMARY KEY, conta int NOT NULL REFERENCES contas (id), centavos bigint NOT NULL CHECK (centavos >= 0));',
  });
  const migrator = createMigrator({ dir, logger: quiet, pool });

  assert.deepEqual(await migrator.status(), { applied: [], pending: [{ destructive: false, name: 'contas', version: 1 }, { destructive: false, name: 'gastos', version: 2 }] });
  assert.deepEqual(await migrator.up(), [{ name: 'contas', version: 1 }, { name: 'gastos', version: 2 }]);
  assert.deepEqual(await migrator.up(), [], 'rodar de novo não faz nada');

  const { applied, pending } = await migrator.status();

  assert.deepEqual(applied.map(({ name, version }) => [version, name]), [[1, 'contas'], [2, 'gastos']]);
  assert.deepEqual(pending, []);

  // Uma migração nova entra depois, sem repetir as anteriores.
  fs.writeFileSync(path.join(dir, '0003_indice.sql'), 'CREATE INDEX gastos_conta ON gastos (conta);');
  assert.deepEqual(await migrator.up(), [{ name: 'indice', version: 3 }]);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n, 3);
});

test('migrações: a que falha é desfeita por inteiro e as seguintes não rodam', { skip: !DATABASE_URL }, async (t) => {
  const pool = await createSchema(t);
  const dir = folder(t, {
    '0001_ok.sql': 'CREATE TABLE a (id int);',
    '0002_quebra.sql': 'CREATE TABLE b (id int); INSERT INTO b VALUES (1); SELECT 1 / 0;',
    '0003_depois.sql': 'CREATE TABLE c (id int);',
  });
  const migrator = createMigrator({ dir, logger: quiet, pool });

  await assert.rejects(migrator.up(), /migração 2 \(quebra\) falhou e foi desfeita por inteiro/);

  const tables = (await pool.query("SELECT to_regclass('a') IS NOT NULL AS a, to_regclass('b') IS NOT NULL AS b, to_regclass('c') IS NOT NULL AS c")).rows[0];

  assert.deepEqual(tables, { a: true, b: false, c: false });
  assert.deepEqual((await migrator.status()).pending.map(({ version }) => version), [2, 3]);

  // Corrigido o arquivo que ainda não tinha sido aplicado, segue de onde parou.
  fs.writeFileSync(path.join(dir, '0002_quebra.sql'), 'CREATE TABLE b (id int);');
  assert.deepEqual((await migrator.up()).map(({ version }) => version), [2, 3]);
});

test('migrações: arquivo já aplicado não pode ser editado nem sumir', { skip: !DATABASE_URL }, async (t) => {
  const pool = await createSchema(t);
  const dir = folder(t, { '0001_a.sql': 'CREATE TABLE a (id int);', '0002_b.sql': 'CREATE TABLE b (id int);' });
  const migrator = createMigrator({ dir, logger: quiet, pool });

  await migrator.up();
  fs.writeFileSync(path.join(dir, '0001_a.sql'), 'CREATE TABLE a (id bigint);');
  await assert.rejects(migrator.up(), /migração 1 \(a\) já foi aplicada e o arquivo mudou/);
  await assert.rejects(migrator.status(), /arquivo mudou/);

  fs.writeFileSync(path.join(dir, '0001_a.sql'), 'CREATE TABLE a (id int);');
  fs.rmSync(path.join(dir, '0002_b.sql'));
  await assert.rejects(migrator.up(), /migração 2 \(b\) foi aplicada neste banco, mas o arquivo não existe mais/);
});

test('migrações: a que apaga dados só roda com a marca no arquivo e a opção na chamada', { skip: !DATABASE_URL }, async (t) => {
  const pool = await createSchema(t);
  const dir = folder(t, { '0001_a.sql': 'CREATE TABLE a (id int); INSERT INTO a VALUES (1);', '0002_apaga.sql': 'DROP TABLE a;' });
  const migrator = createMigrator({ dir, logger: quiet, pool });

  await assert.rejects(migrator.up(), /apaga dados ou estrutura/);
  await assert.rejects(migrator.up({ allowDestructive: true }), /apaga dados ou estrutura/, 'a opção sozinha não basta');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM a')).rows[0].n, 1, 'a tabela continua lá');

  fs.writeFileSync(path.join(dir, '0002_apaga.sql'), '-- destrutiva: autorizada\nDROP TABLE a;');
  await assert.rejects(migrator.up(), /apaga dados ou estrutura/, 'a marca sozinha também não');
  assert.deepEqual(await migrator.up({ allowDestructive: true }), [{ name: 'apaga', version: 2 }]);
});

test('migrações: dois processos subindo juntos aplicam cada migração uma vez', { skip: !DATABASE_URL }, async (t) => {
  const pool = await createSchema(t);
  const dir = folder(t, { '0001_a.sql': 'CREATE TABLE a (id int); SELECT pg_sleep(0.3);', '0002_b.sql': 'CREATE TABLE b (id int);' });
  const results = await Promise.all([1, 2, 3].map(() => createMigrator({ dir, logger: quiet, pool }).up()));

  assert.deepEqual(results.map((ran) => ran.length).sort(), [0, 0, 2]);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n, 2);
});

test('migrações do projeto: rodam em um banco vazio e também em um que já tem a linha única', { skip: !DATABASE_URL }, async (t) => {
  const fresh = await createSchema(t);

  assert.ok((await createMigrator({ logger: quiet, pool: fresh }).up()).length >= 2);
  assert.deepEqual((await fresh.query('SELECT layout FROM sm_storage_state')).rows, [{ layout: 'single' }]);

  // Produção hoje: a tabela foi criada pela cópia do Firebase e já tem dados.
  const existing = await createSchema(t);

  await existing.query("CREATE TABLE salvamoney_rtdb (id smallint PRIMARY KEY CHECK (id = 1), payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'))");
  await existing.query("INSERT INTO salvamoney_rtdb VALUES (1, '{\"users\":{\"5511999990001\":\"111111\"}}')");
  await createMigrator({ logger: quiet, pool: existing }).up();

  assert.deepEqual((await existing.query('SELECT payload FROM salvamoney_rtdb')).rows, [{ payload: { users: { 5511999990001: '111111' } } }], 'os dados continuam intactos');
  assert.equal((await existing.query('SELECT count(*)::int AS n FROM sm_documents')).rows[0].n, 0, 'nada é movido pela migração');
});
