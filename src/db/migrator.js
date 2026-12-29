'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Migrações do PostgreSQL: arquivos SQL numerados em migrations/, aplicados em ordem, cada um em
// uma transação, e anotados em schema_migrations com o resumo do conteúdo. Só andam para a frente.
// Não há "desfazer" automático: voltar atrás é outra migração, escrita e revisada como as demais.
const FILE = /^(\d{4})_([a-z0-9_]+)\.sql$/;
const LOCK_ID = 731200;
// O que apaga dado ou estrutura não passa sem uma marca no arquivo e uma opção na linha de comando.
const DESTRUCTIVE = /\b(drop\s+(table|column|schema|database|index|type|function|trigger)|truncate|delete\s+from|alter\s+table[^;]*\bdrop\b)/i;
const DESTRUCTIVE_MARK = /^--\s*destrutiva:\s*autorizada\b/im;

const checksum = (sql) => createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
// Comentários não contam: um aviso escrito em português não pode travar a migração.
const withoutComments = (sql) => sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

function readMigrations(dir) {
  const names = fs.readdirSync(dir).filter((name) => name.endsWith('.sql')).sort();
  const list = names.map((name) => {
    const match = FILE.exec(name);

    if (!match) {
      throw new Error(`Nome de migração inválido: ${name}. Use 0001_nome_em_minusculas.sql.`);
    }

    const sql = fs.readFileSync(path.join(dir, name), 'utf8');

    return {
      checksum: checksum(sql),
      destructive: DESTRUCTIVE.test(withoutComments(sql)),
      destructiveAuthorized: DESTRUCTIVE_MARK.test(sql),
      name: match[2],
      sql,
      version: Number(match[1]),
    };
  });

  list.forEach(({ version }, index) => {
    if (version !== index + 1) {
      throw new Error(`As migrações precisam ser numeradas em sequência, sem buracos nem repetições. Esperado ${String(index + 1).padStart(4, '0')}.`);
    }
  });

  return list;
}

function createMigrator({ dir = path.join(__dirname, '..', '..', 'migrations'), logger = console, pool }) {
  async function applied(client) {
    const { rows: [{ found }] } = await client.query("SELECT to_regclass('schema_migrations') IS NOT NULL AS found");

    return found ? (await client.query('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version')).rows : [];
  }

  // O que já rodou precisa bater com os arquivos: uma migração aplicada não pode ser editada nem sumir.
  function plan(done, files) {
    done.forEach(({ checksum: saved, name, version }) => {
      const file = files[version - 1];

      if (!file) {
        throw new Error(`A migração ${version} (${name}) foi aplicada neste banco, mas o arquivo não existe mais.`);
      }

      if (file.checksum !== saved) {
        throw new Error(`A migração ${version} (${name}) já foi aplicada e o arquivo mudou depois. Crie uma migração nova em vez de editar.`);
      }
    });

    return files.slice(done.length);
  }

  async function status() {
    const files = readMigrations(dir);
    const done = await applied(pool);

    return { applied: done.map(({ applied_at: at, name, version }) => ({ appliedAt: at, name, version })), pending: plan(done, files).map(({ destructive, name, version }) => ({ destructive, name, version })) };
  }

  async function up({ allowDestructive = false } = {}) {
    const files = readMigrations(dir);
    const client = await pool.connect();
    const ran = [];

    try {
      // Dois processos subindo juntos: um espera o outro terminar e então não encontra nada a fazer.
      await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version integer PRIMARY KEY CHECK (version > 0),
          name text NOT NULL,
          checksum text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT now(),
          duration_ms integer NOT NULL
        )
      `);

      for (const migration of plan(await applied(client), files)) {
        if (migration.destructive && !(allowDestructive && migration.destructiveAuthorized)) {
          throw new Error(`A migração ${migration.version} (${migration.name}) apaga dados ou estrutura. Ela só roda com a marca "-- destrutiva: autorizada" no arquivo e a opção --permitir-destrutiva.`);
        }

        const startedAt = Date.now();

        try {
          await client.query('BEGIN');
          await client.query(migration.sql);
          await client.query('INSERT INTO schema_migrations (version, name, checksum, duration_ms) VALUES ($1, $2, $3, $4)',
            [migration.version, migration.name, migration.checksum, Date.now() - startedAt]);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {});
          throw Object.assign(new Error(`A migração ${migration.version} (${migration.name}) falhou e foi desfeita por inteiro: ${error.message}`), { cause: error });
        }

        ran.push({ name: migration.name, version: migration.version });
        logger.log(`✅ ${String(migration.version).padStart(4, '0')} ${migration.name}`);
      }

      return ran;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {});
      client.release();
    }
  }

  return { status, up };
}

module.exports = { checksum, createMigrator, readMigrations };
