'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createPool, createPostgresDb } = require('../src/postgres-db');

test('PostgreSQL storage preserves nested snapshots, concurrent updates and atomic claims', {
  skip: !process.env.SALVAMONEY_TEST_DATABASE_URL,
}, async () => {
  const pool = createPool(process.env.SALVAMONEY_TEST_DATABASE_URL);
  const schema = 'salvamoney_test_' + require('node:crypto').randomBytes(6).toString('hex');
  await pool.query(`CREATE SCHEMA "${schema}"`);
  const testPool = new (require('pg').Pool)({
    connectionString: process.env.SALVAMONEY_TEST_DATABASE_URL,
    options: `-c search_path=${schema}`,
  });
  try {
    const db = createPostgresDb(testPool);
    await assert.rejects(db.verifyImported());
    await testPool.query("CREATE TABLE salvamoney_rtdb (id smallint PRIMARY KEY, payload jsonb NOT NULL)");
    await assert.rejects(db.verifyImported());
    await testPool.query("INSERT INTO salvamoney_rtdb VALUES (1, '{\"users\":{\"legacy\":{\"renda\":3000}}}')");
    await db.verifyImported();
    assert.deepEqual((await db.ref('users/legacy').once('value')).val(), { renda: 3000 });
    const account = db.ref('users/legacy');
    await Promise.all(Array.from({ length: 12 }, (_, index) => account.update({ [`metas/${index}`]: index })));
    assert.equal(Object.keys((await account.once('value')).val().metas).length, 12);
    const claim = db.ref('claims/event');
    const results = await Promise.all(Array.from({ length: 8 }, () => claim.transaction((current) =>
      current ? undefined : { confirmed: true })));
    assert.equal(results.filter(({ committed }) => committed).length, 1);
    assert.ok(results.every(({ snapshot }) => snapshot.val()?.confirmed));
    const deleted = await account.push({ value: 10 });
    assert.ok(deleted.key);
    await deleted.remove();
    assert.equal((await deleted.once('value')).exists(), false);
  } finally {
    await testPool.end();
    try {
      await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await pool.end();
    }
  }
});
