'use strict';

require('dotenv').config();

const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { config } = require('../src/config');
const { KEEP_DAYS, takeBackup } = require('../src/db/deploy-backup');
const { errorSummary } = require('../src/error-summary');
const { createFirebaseDb, get, ref } = require('../src/firebase-db');
const { createPool, createPostgresDb, toJson } = require('../src/postgres-db');

// O Firebase devolve como lista tudo que tem chaves 0, 1, 2… Se um item do meio foi apagado, sobra um
// buraco, que em JSON vira null. Nesse caso a lista vira objeto, com as mesmas chaves.
function withoutHoles(value) {
  if (!value || typeof value !== 'object') return value;

  const entries = Object.entries(value).filter(([, item]) => item != null).map(([key, item]) => [key, withoutHoles(item)]);

  return Array.isArray(value) && entries.length === value.length ? entries.map(([, item]) => item) : Object.fromEntries(entries);
}

function countAccounts(root) {
  return Object.values(root.grupos || {}).reduce((total, group) => total + Object.keys(group?.usuarios || {}).length, 0);
}

async function migrate({ firebase, pool, apply }) {
  if (apply && await hasImport(pool)) {
    // Este comando roda antes de cada versão nova: sem a cópia de segurança, o Railway não troca a versão.
    const { bytes, id } = await takeBackup(pool);

    console.log(`Cópia de segurança ${id} feita e conferida: ${Math.ceil(bytes / 1024)} KB. Fica guardada por ${KEEP_DAYS} dias.`);
    console.log('O Postgres já tem os dados do bot. Nada foi copiado.');
    return;
  }

  const root = (await get(ref(firebase, '/'))).val();
  assert.ok(root && typeof root === 'object' && !Array.isArray(root), 'Origem Firebase vazia ou inválida.');
  const source = JSON.parse(toJson(withoutHoles(root)));
  console.log(`Contas encontradas no Firebase: ${countAccounts(source)}. Tamanho: ${Math.ceil(JSON.stringify(source).length / 1024)} KB.`);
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
    if (!isDeepStrictEqual(rows[0]?.payload, source)) {
      throw new Error('A cópia ficou diferente da origem. Nada foi gravado.');
    }
    await connection.query('COMMIT');
  } catch (error) {
    await connection.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
  await createPostgresDb(pool).verifyImported();
  console.log('Cópia concluída e conferida com o Firebase. O Firebase continua como estava.');
}

async function hasImport(pool) {
  const { rows } = await pool.query("SELECT to_regclass('salvamoney_rtdb') IS NOT NULL AS found");

  return rows[0].found && (await pool.query('SELECT 1 FROM salvamoney_rtdb WHERE id = 1')).rows.length === 1;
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
  // Com endereço ou credencial errada, o Firebase tenta para sempre em vez de responder com erro.
  setTimeout(() => {
    console.error('O Firebase não respondeu em 60 segundos. Nada foi copiado.');
    process.exit(1);
  }, 60000);

  main().then(() => process.exit(0), (error) => {
    console.error('Não foi possível copiar e validar os dados. Confira as credenciais, a origem e o estado do destino.');
    console.error('Erro:', errorSummary(error));
    process.exit(1);
  });
}

module.exports = { migrate };
