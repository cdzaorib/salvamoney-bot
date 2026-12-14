'use strict';

require('dotenv').config();

const assert = require('node:assert/strict');
const { config } = require('../src/config');
const { createFirebaseDb, get, ref } = require('../src/firebase-db');
const { createPool, createPostgresDb } = require('../src/postgres-db');

async function migrate({ firebase, pool, apply }) {
  const source = (await get(ref(firebase, '/'))).val();
  assert.ok(source && typeof source === 'object' && !Array.isArray(source), 'Origem Firebase vazia ou inválida.');
  console.log('Raízes encontradas:', Object.keys(source).length);
  if (!apply) return;

  const connection = await pool.connect();
  try {
    await connection.query('BEGIN');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS salvamoney_rtdb (
        id smallint PRIMARY KEY CHECK (id = 1),
        payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object')
      )
    `);
    await connection.query(
      'INSERT INTO salvamoney_rtdb (id, payload) VALUES (1, $1::jsonb) ON CONFLICT (id) DO NOTHING',
      [JSON.stringify(source)]);
    const { rows } = await connection.query('SELECT payload FROM salvamoney_rtdb WHERE id = 1 FOR UPDATE');
    if (!require('node:util').isDeepStrictEqual(rows[0]?.payload, source)) {
      throw new Error('O destino já tem dados diferentes. A importação preservou o estado existente.');
    }
    await connection.query('COMMIT');
  } catch (error) {
    await connection.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
  await createPostgresDb(pool).verifyImported();
  console.log('Importação concluída. Conteúdo conferido com o snapshot do Firebase.');
}

async function main() {
  const apply = process.argv.slice(2).includes('--apply');
  if (!config.firebase.databaseURL || (apply && !config.databaseUrl)) {
    throw new Error('Configure FIREBASE_DB_URL e, para importar, DATABASE_URL.');
  }
  const firebase = createFirebaseDb(config.firebase);
  const pool = apply ? createPool(config.databaseUrl) : null;
  try {
    await migrate({ firebase, pool, apply });
  } finally {
    await pool?.end();
    firebase.goOffline();
  }
}

if (require.main === module) {
  main().catch(() => {
    console.error('Não foi possível copiar e validar os dados. Confira as credenciais, a origem e o estado do destino.');
    process.exitCode = 1;
  });
}

module.exports = { migrate };
