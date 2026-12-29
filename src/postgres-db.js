'use strict';

const { randomUUID } = require('node:crypto');

const ROOT_QUERY = 'SELECT payload FROM salvamoney_rtdb WHERE id = 1';

function createPool(connectionString) {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    options: '-c statement_timeout=12000',
  });
  pool.on('error', () => console.error('Conexão ociosa com PostgreSQL encerrada.'));
  return pool;
}

function segments(path) {
  return String(path || '').split('/').filter(Boolean);
}

function child(node, key) {
  return node && typeof node === 'object' && Object.hasOwn(node, key) ? node[key] : null;
}

// O PostgreSQL não guarda o caractere nulo em texto, e ele não aparece para ninguém.
function toJson(value) {
  return JSON.stringify(value, (_, item) => (typeof item === 'string' && item.includes('\0') ? item.replaceAll('\0', '') : item));
}

function replaceAt(root, path, value) {
  if (!path.length) return value;
  const [key, ...rest] = path;
  const nextValue = replaceAt(child(root, key), rest, value);
  if (nextValue == null && child(root, key) == null) return root;

  // Uma lista só continua lista sem buracos: em JSON o buraco vira null, que o Firebase nunca devolve.
  const canKeepArray = Array.isArray(root) && nextValue != null && /^(0|[1-9]\d{0,5})$/.test(key) && Number(key) <= root.length;
  const next = canKeepArray ? root.slice() : { ...(typeof root === 'object' && root ? root : {}) };
  if (nextValue == null) delete next[key];
  else Object.defineProperty(next, key, { value: nextValue, enumerable: true, configurable: true, writable: true });
  return Object.values(next).some((entry) => entry != null) ? next : null;
}

// A chave de um item novo: cresce com o tempo e não repete.
function pushKey() {
  return `p${Date.now().toString(36)}_${randomUUID()}`;
}

function snapshot(value) {
  return {
    val: () => value ?? null,
    exists: () => value != null,
  };
}

function createPostgresDb(pool) {
  async function change(changeRoot) {
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      const { rows } = await connection.query(ROOT_QUERY + ' FOR UPDATE');
      if (rows.length !== 1) throw new Error('Importação do Firebase ausente.');
      const { root, result } = changeRoot(rows[0].payload);
      if (root !== undefined) {
        await connection.query('UPDATE salvamoney_rtdb SET payload = $1::jsonb WHERE id = 1',
          [toJson(root ?? {})]);
      }
      await connection.query('COMMIT');
      return result;
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      connection.release();
    }
  }

  function refAt(path) {
    return {
      key: path.at(-1) ?? null,
      async once(event) {
        if (event !== 'value') throw new Error('Evento de leitura não suportado.');
        const { rows } = await pool.query(
          'SELECT payload #> $1::text[] AS value FROM salvamoney_rtdb WHERE id = 1', [path]);
        if (rows.length !== 1) throw new Error('Importação do Firebase ausente.');
        return snapshot(rows[0].value);
      },
      async set(value) {
        if (value === undefined) throw new TypeError('Valor ausente.');
        await change((root) => ({ root: replaceAt(root, path, value) }));
      },
      async update(values) {
        const entries = Object.entries(values);
        if (entries.some(([, value]) => value === undefined)) throw new TypeError('Valor ausente.');
        await change((root) => ({
          root: entries.reduce((current, [key, value]) => replaceAt(current, [...path, ...segments(key)], value), root),
        }));
      },
      push(value) {
        const ref = refAt([...path, pushKey()]);
        return value === undefined ? ref : ref.set(value).then(() => ref);
      },
      async remove() {
        await this.set(null);
      },
      async transaction(transform) {
        return await change((root) => {
          const current = path.reduce(child, root);
          const next = transform(structuredClone(current));
          if (next === undefined) return { result: { committed: false, snapshot: snapshot(current) } };
          return {
            root: replaceAt(root, path, next),
            result: { committed: true, snapshot: snapshot(next) },
          };
        });
      },
    };
  }

  return {
    ref: (path) => refAt(segments(path)),
    async verifyImported() {
      const { rows } = await pool.query('SELECT 1 FROM salvamoney_rtdb WHERE id = 1');
      if (rows.length !== 1) throw new Error('Importação do Firebase ausente.');
    },
  };
}

module.exports = { child, createPool, createPostgresDb, pushKey, replaceAt, segments, snapshot, toJson };
