'use strict';

const { currentLayout } = require('./layout');

// A cópia de segurança feita antes de cada versão nova entrar no ar, dentro do próprio banco. Serve para voltar os dados se a
// versão nova estragar algo. Não protege contra a perda do disco: para isso, só uma cópia fora do banco.
const KEEP_DAYS = 7;
const TABLE = `
  CREATE TABLE IF NOT EXISTS sm_deploy_backups (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    taken_at timestamptz NOT NULL DEFAULT now(),
    layout text NOT NULL,
    payload jsonb NOT NULL
  )`;
// Tudo o que o bot lê, em cada formato do banco.
const SOURCE = {
  documents: "SELECT jsonb_agg(jsonb_build_object('path', path, 'owner', owner, 'payload', payload) ORDER BY path) AS payload FROM sm_documents",
  single: 'SELECT payload FROM salvamoney_rtdb WHERE id = 1',
};
const LOCK = { documents: 'LOCK TABLE sm_documents IN SHARE ROW EXCLUSIVE MODE', single: 'LOCK TABLE salvamoney_rtdb IN SHARE ROW EXCLUSIVE MODE' };

async function inTransaction(pool, apply, work) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const result = await work(client, await currentLayout(client) || 'single');

    await client.query(apply ? 'COMMIT' : 'ROLLBACK');

    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function copyNow(client, layout) {
  await client.query(TABLE);
  // Ninguém grava entre copiar e conferir. Quem estiver gravando espera, por um instante.
  await client.query(LOCK[layout]);

  const { rows: [saved] } = await client.query(`INSERT INTO sm_deploy_backups (layout, payload) SELECT $1, source.payload FROM (${SOURCE[layout]}) source WHERE source.payload IS NOT NULL RETURNING id, pg_column_size(payload) AS bytes`, [layout]);
  const { rows: [check] } = saved ? await client.query(`SELECT backup.payload = source.payload AS same FROM sm_deploy_backups backup, (${SOURCE[layout]}) source WHERE backup.id = $1`, [saved.id]) : { rows: [] };

  if (!check?.same) {
    throw new Error('A cópia de segurança não ficou igual aos dados. Nada foi gravado.');
  }

  return { bytes: saved.bytes, id: Number(saved.id) };
}

const takeBackup = async (pool) => await inTransaction(pool, true, copyNow);

const hasTable = async (pool) => (await pool.query("SELECT to_regclass('sm_deploy_backups') IS NOT NULL AS found")).rows[0].found;

async function listBackups(pool) {
  return await hasTable(pool)
    ? (await pool.query('SELECT id::int AS id, taken_at AS "takenAt", layout, pg_column_size(payload) AS bytes FROM sm_deploy_backups ORDER BY id DESC')).rows : [];
}

// Apaga as cópias vencidas. Roda ao subir o bot e uma vez por dia.
async function purgeBackups(pool) {
  return await hasTable(pool) ? (await pool.query('DELETE FROM sm_deploy_backups WHERE taken_at < now() - make_interval(days => $1)', [KEEP_DAYS])).rowCount : 0;
}

// Põe os dados de volta como estavam na cópia. O que está no banco agora vira outra cópia antes: dá para desfazer.
async function restoreBackup(pool, id, { apply = false } = {}) {
  return await inTransaction(pool, apply, async (client, layout) => {
    const { rows: [backup] } = await client.query('SELECT layout FROM sm_deploy_backups WHERE id = $1', [id]);

    if (!backup) {
      throw new Error('Não existe uma cópia com esse número.');
    }

    if (backup.layout !== layout) {
      throw new Error('A cópia é de outro formato do banco. Volte o formato antes (ver docs/banco-de-dados.md).');
    }

    const before = await copyNow(client, layout);

    if (layout === 'single') {
      await client.query('UPDATE salvamoney_rtdb SET payload = (SELECT payload FROM sm_deploy_backups WHERE id = $1) WHERE id = 1', [id]);
    } else {
      await client.query('DELETE FROM sm_documents');
      await client.query('INSERT INTO sm_documents (path, owner, payload) SELECT item.path, item.owner, item.payload FROM sm_deploy_backups, jsonb_to_recordset(payload) AS item(path text, owner text, payload jsonb) WHERE id = $1', [id]);
    }

    const { rows: [check] } = await client.query(`SELECT backup.payload = source.payload AS same FROM sm_deploy_backups backup, (${SOURCE[layout]}) source WHERE backup.id = $1`, [id]);

    if (!check?.same) {
      throw new Error('Os dados não ficaram iguais aos da cópia. Nada foi mudado.');
    }

    return { before: before.id };
  });
}

module.exports = { KEEP_DAYS, listBackups, purgeBackups, restoreBackup, takeBackup };
