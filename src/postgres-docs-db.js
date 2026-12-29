'use strict';

const { createHash } = require('node:crypto');
const { child, pushKey, replaceAt, segments, snapshot, toJson } = require('./postgres-db');

// O mesmo banco em árvore de sempre, guardado em várias linhas em vez de uma só: cada conta, cada
// sessão e cada vínculo é um documento (tabela sm_documents). Gravar no documento de uma pessoa
// trava e reescreve só aquele documento, e não o banco inteiro.
//
// Regras do formato:
// - nenhuma linha fica "dentro" de outra: ou existe a linha de um caminho, ou linhas abaixo dele;
// - objetos acima do nível dos documentos não viram linha, são a soma das linhas de baixo;
// - um valor simples ou uma lista acima desse nível fica em uma linha própria (folha rasa).
const LAYOUT_CHANGED = 'SM001';
const LOCK_CLASS = 731201;
const MAX_PLANS = 6;
const CHUNK = 500;

// Em que profundidade começa o documento de um caminho.
function docDepth(path) {
  if (path[0] === 'grupos') {
    // grupos/{grupo}/usuarios/{conta} é um documento por conta; o resto do grupo, um por chave.
    return path[2] === 'usuarios' || path.length < 3 ? 4 : 3;
  }

  // plataforma/{coleção}/{id}: sessões de aparelho, pareamentos, códigos. O resto: {coleção}/{id}.
  return path[0] === 'plataforma' ? 3 : 2;
}

const docKey = (path) => (path.length >= docDepth(path) ? path.slice(0, docDepth(path)) : null);
const ownerOf = (key) => (key.length === 4 && key[0] === 'grupos' && key[2] === 'usuarios' ? key[3] : null);
const text = (path) => path.join('/');
// Todos os começos de um caminho, do primeiro pedaço até ele mesmo.
const prefixesOf = (path) => path.map((_, index) => text(path.slice(0, index + 1)));
// A raiz (caminho vazio) cobre tudo.
const covers = (ancestor, descendant) => !ancestor || descendant === ancestor || descendant.startsWith(`${ancestor}/`);

function validKey(key, at) {
  if (!key || key.includes('/')) {
    throw new TypeError(`Chave inválida em "${text(at)}": uma chave não pode ser vazia nem conter barra.`);
  }
}

// Divide um valor nas linhas que o guardam, a partir do caminho dado.
function collect(key, value, out = []) {
  if (value == null) {
    return out;
  }

  if (key.length && key.length >= docDepth(key)) {
    out.push({ owner: ownerOf(key), path: text(key), payload: value });
  } else if (typeof value === 'object' && !Array.isArray(value)) {
    Object.entries(value).forEach(([name, item]) => {
      validKey(name, key);
      collect([...key, name], item, out);
    });
  } else if (key.length) {
    out.push({ owner: null, path: text(key), payload: value });
  } else {
    throw new TypeError('A raiz do banco precisa ser um objeto.');
  }

  return out;
}

// Monta o valor de um caminho a partir das linhas que o tocam: a linha dele ou de cima, ou as de baixo.
function assemble(rows, path) {
  let result = null;

  for (const { path: rowPath, payload } of rows) {
    const row = segments(rowPath);

    if (row.length <= path.length) {
      return path.slice(row.length).reduce(child, payload) ?? null;
    }

    result = result || {};

    let node = result;

    row.slice(path.length, -1).forEach((key) => {
      if (!Object.hasOwn(node, key)) {
        Object.defineProperty(node, key, { configurable: true, enumerable: true, value: {}, writable: true });
      }

      node = node[key];
    });
    Object.defineProperty(node, row.at(-1), { configurable: true, enumerable: true, value: payload, writable: true });
  }

  return result;
}

// Trava por caminho, sem depender de a linha existir. O número sai do próprio caminho; dois caminhos
// com o mesmo número só esperam um pelo outro sem necessidade, nunca gravam errado.
const lockId = (key) => createHash('sha256').update(key).digest().readInt32BE(0);

// Quem grava em um documento trava o documento e avisa (trava compartilhada) cada nível acima;
// quem grava acima do nível dos documentos trava o nível inteiro. As travas saem sempre na mesma
// ordem, a dos números, e por isso duas gravações nunca ficam esperando uma pela outra em círculo.
function lockSql(targets) {
  const locks = new Map();

  targets.forEach((target) => {
    locks.set(lockId(text(target)), true);

    if (target.length) {
      ['', ...prefixesOf(target.slice(0, -1))].map(lockId).filter((id) => !locks.get(id)).forEach((id) => locks.set(id, false));
    }
  });

  return [...locks].sort(([a], [b]) => a - b)
    .map(([id, exclusive]) => `SELECT pg_advisory_xact_lock${exclusive ? '' : '_shared'}(${LOCK_CLASS}, ${id});`).join(' ');
}

async function readAt(db, path) {
  if (!path.length) {
    return assemble((await db.query('SELECT path, payload FROM sm_documents')).rows, path);
  }

  const key = docKey(path);

  if (key) {
    // Dentro de um documento, o banco devolve só o pedaço pedido.
    const { rows } = await db.query(
      'SELECT path, CASE WHEN path = $1 THEN payload #> $2::text[] ELSE payload END AS payload FROM sm_documents WHERE path = ANY($3::text[])',
      [text(key), path.slice(key.length), prefixesOf(key)]);
    const doc = rows.find((row) => row.path === text(key));

    return doc ? doc.payload ?? null : assemble(rows, path);
  }

  const base = text(path);
  // Tudo o que começa com "caminho/": na ordenação byte a byte, fica entre "caminho/" e "caminho0".
  const { rows } = await db.query(
    'SELECT path, payload FROM sm_documents WHERE path = ANY($1::text[]) OR (path > $2 AND path < $3)',
    [prefixesOf(path), `${base}/`, `${base}0`]);

  return assemble(rows, path);
}

async function insertRows(db, rows) {
  for (let start = 0; start < rows.length; start += CHUNK) {
    const chunk = rows.slice(start, start + CHUNK);

    await db.query(
      `INSERT INTO sm_documents (path, owner, payload)
       SELECT p, o, j::jsonb FROM unnest($1::text[], $2::text[], $3::text[]) AS t(p, o, j)
       ON CONFLICT (path) DO UPDATE SET owner = EXCLUDED.owner, payload = EXCLUDED.payload, updated_at = now()`,
      [chunk.map(({ path }) => path), chunk.map(({ owner }) => owner), chunk.map(({ payload }) => toJson(payload))]);
  }
}

function createPostgresDocsDb(pool) {
  // Uma gravação: as travas, a conferência de que nenhuma folha rasa ficou de fora e o trabalho.
  async function change(paths, work) {
    const leaves = new Set();

    for (let attempt = 0; attempt < MAX_PLANS; attempt += 1) {
      const client = await pool.connect();

      try {
        // O que cada caminho trava: o documento dele, o próprio caminho (acima dos documentos) ou
        // a folha rasa que já se sabe existir acima.
        const targets = paths.map((path) => {
          const own = docKey(path) || path;
          const leaf = own.length ? [...leaves].find((candidate) => covers(candidate, text(own))) : undefined;

          return leaf === undefined ? own : segments(leaf);
        });

        await client.query(`BEGIN; ${lockSql(targets)}`);

        const wanted = [...new Set(targets.flatMap(prefixesOf))];
        const rows = wanted.length ? (await client.query('SELECT path, payload FROM sm_documents WHERE path = ANY($1::text[])', [wanted])).rows : [];
        const held = targets.map(text);
        const uncovered = rows.filter(({ path }) => !held.some((key) => covers(key, path)));

        // Uma folha rasa no caminho muda o que precisa ser travado: recomeça, agora travando a folha.
        if (uncovered.length) {
          await client.query('ROLLBACK');
          uncovered.forEach(({ path }) => leaves.add(path));
          continue;
        }

        const tx = transactionOn(client);

        // Os documentos já vieram na conferência: quem grava neles não precisa ler de novo.
        paths.forEach((path, index) => {
          const key = docKey(path);

          if (key && text(targets[index]) === text(key) && !rows.some((row) => row.path !== text(key) && covers(row.path, text(key)))) {
            tx.seed(key, rows.find((row) => row.path === text(key))?.payload ?? null);
          }
        });

        const result = await work(tx);

        await client.query('COMMIT');

        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    throw new Error('Não foi possível travar os documentos para gravar.');
  }

  function transactionOn(client) {
    // Os documentos lidos nesta gravação: várias mudanças no mesmo documento viram uma leitura e uma escrita.
    const docs = new Map();

    async function flush() {
      const dirty = [...docs].filter(([, doc]) => doc.dirty);
      const gone = dirty.filter(([, { payload }]) => payload == null).map(([path]) => path);

      docs.clear();
      await insertRows(client, dirty.filter(([, { payload }]) => payload != null).map(([path, { owner, payload }]) => ({ owner, path, payload })));

      if (gone.length) {
        await client.query('DELETE FROM sm_documents WHERE path = ANY($1::text[])', [gone]);
      }
    }

    // Troca tudo o que existe em um caminho (a linha dele e as de baixo) pelo valor novo.
    async function replaceTree(path, value) {
      const rows = collect(path, value);

      await flush();

      if (path.length) {
        await client.query('DELETE FROM sm_documents WHERE path = $1 OR (path > $2 AND path < $3)', [text(path), `${text(path)}/`, `${text(path)}0`]);
      } else {
        await client.query('DELETE FROM sm_documents');
      }

      await insertRows(client, rows);
    }

    async function write(path, value) {
      const key = docKey(path);
      const cached = key && docs.get(text(key));

      if (cached) {
        cached.payload = replaceAt(cached.payload, path.slice(key.length), value);
        cached.dirty = true;

        return;
      }

      const upTo = key || path.slice(0, -1);
      const { rows } = upTo.length
        ? await client.query('SELECT path, payload FROM sm_documents WHERE path = ANY($1::text[])', [prefixesOf(upTo)])
        : { rows: [] };
      const leaf = rows.find((row) => !key || row.path !== text(key));

      // Um valor simples ou uma lista acima do caminho: a mudança é nele, e o resultado é guardado de novo.
      if (leaf) {
        const at = segments(leaf.path);

        return await replaceTree(at, replaceAt(leaf.payload, path.slice(at.length), value));
      }

      if (!key) {
        return await replaceTree(path, value);
      }

      docs.set(text(key), { dirty: true, owner: ownerOf(key), payload: replaceAt(rows[0]?.payload ?? null, path.slice(key.length), value) });
    }

    return {
      flush,
      read: async (path) => {
        const key = docKey(path);

        if (key && docs.has(text(key))) {
          return path.slice(key.length).reduce(child, docs.get(text(key)).payload) ?? null;
        }

        await flush();

        return await readAt(client, path);
      },
      seed: (key, payload) => docs.set(text(key), { dirty: false, owner: ownerOf(key), payload }),
      write,
    };
  }

  function refAt(path) {
    return {
      key: path.at(-1) ?? null,
      async once(event) {
        if (event !== 'value') throw new Error('Evento de leitura não suportado.');

        return snapshot(await readAt(pool, path));
      },
      async set(value) {
        if (value === undefined) throw new TypeError('Valor ausente.');

        await change([path], async (tx) => {
          await tx.write(path, value);
          await tx.flush();
        });
      },
      async update(values) {
        const entries = Object.entries(values).map(([key, value]) => [[...path, ...segments(key)], value]);

        if (entries.some(([, value]) => value === undefined)) throw new TypeError('Valor ausente.');
        if (!entries.length) return;

        await change(entries.map(([target]) => target), async (tx) => {
          for (const [target, value] of entries) {
            await tx.write(target, value);
          }

          await tx.flush();
        });
      },
      push(value) {
        const ref = refAt([...path, pushKey()]);

        return value === undefined ? ref : ref.set(value).then(() => ref);
      },
      async remove() {
        await this.set(null);
      },
      async transaction(transform) {
        return await change([path], async (tx) => {
          const current = await tx.read(path);
          const next = transform(structuredClone(current));

          if (next === undefined) {
            return { committed: false, snapshot: snapshot(current) };
          }

          await tx.write(path, next);
          await tx.flush();

          return { committed: true, snapshot: snapshot(next) };
        });
      },
    };
  }

  return {
    ref: (path) => refAt(segments(path)),
    async verifyImported() {
      const { rows } = await pool.query('SELECT layout FROM sm_storage_state WHERE id = 1');

      if (rows[0]?.layout !== 'documents') throw new Error('Os dados não estão no formato de documentos.');
    },
  };
}

module.exports = { LAYOUT_CHANGED, LOCK_CLASS, assemble, collect, createPostgresDocsDb, docDepth, docKey, insertRows, lockId, readAt };
