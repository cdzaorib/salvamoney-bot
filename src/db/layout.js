'use strict';

const { isDeepStrictEqual } = require('node:util');
const { toJson } = require('../postgres-db');
const { assemble, collect, insertRows } = require('../postgres-docs-db');

// A passagem dos dados entre os dois formatos do PostgreSQL: a linha única (salvamoney_rtdb) e os
// documentos (sm_documents). Cada operação roda em uma transação, confere o resultado contra a
// origem antes de valer e, sem "aplicar", é desfeita no fim: serve de ensaio.

// O que o bot enxerga: sem nulos e sem objetos vazios, que o banco em árvore trata como ausentes.
function normalize(value) {
  if (Array.isArray(value)) {
    return value.map((item) => normalize(item) ?? null);
  }

  if (!value || typeof value !== 'object') {
    return value ?? null;
  }

  const entries = Object.entries(value).map(([key, item]) => [key, normalize(item)]).filter(([, item]) => item != null);

  return entries.length ? Object.fromEntries(entries) : null;
}

async function currentLayout(db) {
  const { rows: [{ found }] } = await db.query("SELECT to_regclass('sm_storage_state') IS NOT NULL AS found");

  return found ? (await db.query('SELECT layout FROM sm_storage_state WHERE id = 1')).rows[0]?.layout || null : null;
}

async function inspect(db) {
  const layout = await currentLayout(db);
  const { rows: [{ found: hasSingle }] } = await db.query("SELECT to_regclass('salvamoney_rtdb') IS NOT NULL AS found");
  const single = hasSingle ? (await db.query('SELECT pg_column_size(payload) AS bytes FROM salvamoney_rtdb WHERE id = 1')).rows[0] : null;
  const docs = layout ? (await db.query('SELECT count(*)::int AS total, count(owner)::int AS accounts, coalesce(sum(pg_column_size(payload)), 0)::bigint AS bytes, coalesce(max(pg_column_size(payload)), 0)::int AS largest FROM sm_documents')).rows[0] : null;

  return {
    documents: docs ? { accounts: docs.accounts, bytes: Number(docs.bytes), largestBytes: docs.largest, total: docs.total } : null,
    // Sem a tabela de estado, as migrações ainda não rodaram: vale a linha única.
    layout: layout || 'single',
    migrated: Boolean(layout),
    single: single ? { bytes: single.bytes } : null,
  };
}

async function inTransaction(pool, apply, work) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const layout = (await client.query('SELECT layout FROM sm_storage_state WHERE id = 1 FOR UPDATE')).rows[0]?.layout;
    const result = await work(client, layout);

    await client.query(apply ? 'COMMIT' : 'ROLLBACK');

    return { ...result, applied: Boolean(apply) };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});

    if (error?.code === '42P01') {
      throw new Error('As tabelas do formato novo ainda não existem. Rode antes: npm run db:migrate -- --aplicar');
    }

    throw error;
  } finally {
    client.release();
  }
}

// Linha única → documentos. A linha única fica como estava, parada, como cópia de segurança.
async function split(pool, { apply = false, replaceStale = false } = {}) {
  return await inTransaction(pool, apply, async (client, layout) => {
    if (layout === 'documents') {
      return { already: true };
    }

    // Segura as gravações do bot até o fim: nada muda no meio da cópia.
    const { rows } = await client.query('SELECT payload FROM salvamoney_rtdb WHERE id = 1 FOR UPDATE');

    if (rows.length !== 1) {
      throw new Error('Não há dados na linha única. Para um banco novo e vazio, use "iniciar".');
    }

    const { rows: [{ stale }] } = await client.query('SELECT count(*)::int AS stale FROM sm_documents');

    if (stale && !replaceStale) {
      throw new Error(`Há ${stale} documentos de uma divisão anterior que não vale mais. Para trocá-los pela cópia de agora, repita com --substituir-copia-antiga.`);
    }

    const documents = collect([], rows[0].payload);

    await client.query("UPDATE sm_storage_state SET layout = 'documents', changed_at = now() WHERE id = 1");
    await client.query('DELETE FROM sm_documents');
    await insertRows(client, documents);

    const copied = assemble((await client.query('SELECT path, payload FROM sm_documents')).rows, []);

    if (!isDeepStrictEqual(normalize(copied), normalize(rows[0].payload))) {
      throw new Error('A cópia em documentos ficou diferente da origem. Nada foi mudado.');
    }

    return { accounts: documents.filter(({ owner }) => owner).length, documents: documents.length };
  });
}

// Documentos → linha única: o caminho de volta. A linha única antiga é copiada antes de ser trocada.
async function join(pool, { apply = false } = {}) {
  return await inTransaction(pool, apply, async (client, layout) => {
    if (layout !== 'documents') {
      return { already: true };
    }

    // Espera as gravações em andamento e segura as próximas.
    await client.query('LOCK TABLE sm_documents IN SHARE ROW EXCLUSIVE MODE');

    const { rows } = await client.query('SELECT path, payload FROM sm_documents');
    const root = assemble(rows, []) || {};

    await client.query("INSERT INTO salvamoney_rtdb_backup (reason, payload) SELECT 'antes de juntar os documentos', payload FROM salvamoney_rtdb WHERE id = 1");
    await client.query("UPDATE sm_storage_state SET layout = 'single', changed_at = now() WHERE id = 1");
    await client.query('INSERT INTO salvamoney_rtdb (id, payload) VALUES (1, $1::jsonb) ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload', [toJson(root)]);

    const saved = (await client.query('SELECT payload FROM salvamoney_rtdb WHERE id = 1')).rows[0].payload;

    if (!isDeepStrictEqual(normalize(saved), normalize(root))) {
      throw new Error('A linha única ficou diferente dos documentos. Nada foi mudado.');
    }

    return { documents: rows.length };
  });
}

// Banco novo, sem dado nenhum: começa direto no formato de documentos.
async function init(pool, { apply = false } = {}) {
  return await inTransaction(pool, apply, async (client, layout) => {
    const { rows: [{ rowsNow, docsNow }] } = await client.query(
      'SELECT (SELECT count(*) FROM salvamoney_rtdb)::int AS "rowsNow", (SELECT count(*) FROM sm_documents)::int AS "docsNow"');

    if (rowsNow || docsNow) {
      throw new Error('Este banco já tem dados. "iniciar" só serve para um banco vazio; para os dados que existem, use "dividir".');
    }

    if (layout === 'documents') {
      return { already: true };
    }

    await client.query("UPDATE sm_storage_state SET layout = 'documents', changed_at = now() WHERE id = 1");

    return {};
  });
}

module.exports = { currentLayout, init, inspect, join, normalize, split };
