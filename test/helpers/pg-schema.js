'use strict';

const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');

// Os testes de PostgreSQL só rodam com um banco de verdade indicado em SALVAMONEY_TEST_DATABASE_URL.
// Cada teste trabalha em um esquema próprio, criado e apagado por ele.
const DATABASE_URL = process.env.SALVAMONEY_TEST_DATABASE_URL;

async function createSchema(t, { max = 10 } = {}) {
  const admin = new Pool({ connectionString: DATABASE_URL, max: 1 });
  const schema = `salvamoney_test_${randomBytes(6).toString('hex')}`;

  await admin.query(`CREATE SCHEMA "${schema}"`);

  const pool = new Pool({ connectionString: DATABASE_URL, max, options: `-c search_path=${schema} -c statement_timeout=12000` });

  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  });

  return pool;
}

module.exports = { DATABASE_URL, createSchema };
