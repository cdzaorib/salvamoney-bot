'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const test = require('node:test');
const { migrate } = require('../scripts/migrate-postgres');
const { createPostgresDb } = require('../src/postgres-db');

const DATABASE_URL = process.env.SALVAMONEY_TEST_DATABASE_URL;
const PAYLOAD = 'SELECT payload FROM salvamoney_rtdb WHERE id = 1';

function firebaseWith(value) {
  return { ref: () => ({ once: async () => ({ val: () => value }) }) };
}

// O Firebase devolve assim uma lista em que o item 0 foi apagado.
function listWithHole() {
  const people = [];
  people[1] = { nome: 'Ana', pago: true };
  people[2] = { nome: 'Bia', pago: false };
  return people;
}

async function withDatabase(t, run) {
  const { Pool } = require('pg');
  const schema = `salvamoney_test_${randomBytes(6).toString('hex')}`;
  const admin = new Pool({ connectionString: DATABASE_URL });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new Pool({ connectionString: DATABASE_URL, options: `-c search_path=${schema}` });
  const logs = [];
  t.mock.method(console, 'log', (line) => logs.push(line));
  try {
    await run({ logs, pool });
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
}

test('cópia do Firebase: leva tudo, conta as contas e não mostra dados no log', { skip: !DATABASE_URL }, async (t) => {
  await withDatabase(t, async ({ logs, pool }) => {
    const source = {
      bot_sessions: { 5521999990000: { tag: '111111', user: '111111' } },
      grupos: {
        SALVAMONEY: {
          usuarios: {
            111111: { gastos: { '2026_8': { '-Oa1': { cat: 'Mercado', desc: 'Feira\0 livre', value: 12.34 } } }, nome: 'Carlos' },
            222222: { contas: { c1: { participantes: listWithHole() }, c2: { participantes: [{ nome: 'Bia' }, { nome: 'Caio' }] } } },
          },
        },
      },
    };

    await migrate({ apply: true, firebase: firebaseWith(source), pool });

    const users = (await pool.query(PAYLOAD)).rows[0].payload.grupos.SALVAMONEY.usuarios;
    assert.equal(users[111111].gastos['2026_8']['-Oa1'].value, 12.34);
    assert.equal(users[111111].gastos['2026_8']['-Oa1'].desc, 'Feira livre');
    assert.deepEqual(users[222222].contas.c1.participantes, { 1: { nome: 'Ana', pago: true }, 2: { nome: 'Bia', pago: false } });
    assert.deepEqual(users[222222].contas.c2.participantes, [{ nome: 'Bia' }, { nome: 'Caio' }]);
    assert.match(logs.join('\n'), /Contas encontradas no Firebase: 2\./);
    assert.doesNotMatch(logs.join('\n'), /111111|5521999990000|Carlos|Feira|12[.,]34/);
  });
});

test('cópia do Firebase: rodar de novo mantém o que o bot já gravou no Postgres', { skip: !DATABASE_URL }, async (t) => {
  await withDatabase(t, async ({ logs, pool }) => {
    const firebase = firebaseWith({ grupos: { SALVAMONEY: { usuarios: { 111111: { nome: 'Carlos' } } } } });

    await migrate({ apply: true, firebase, pool });
    await createPostgresDb(pool).ref('grupos/SALVAMONEY/usuarios/111111/gastos/2026_11/novo').set({ value: 50 });
    const before = (await pool.query(PAYLOAD)).rows[0].payload;

    await migrate({ apply: true, firebase: firebaseWith(null), pool });

    assert.deepEqual((await pool.query(PAYLOAD)).rows[0].payload, before);
    assert.match(logs.at(-1), /já tem os dados/);
  });
});

test('cópia do Firebase: origem vazia não cria um banco vazio', { skip: !DATABASE_URL }, async (t) => {
  await withDatabase(t, async ({ pool }) => {
    await assert.rejects(migrate({ apply: true, firebase: firebaseWith(null), pool }), /vazia/);
    await assert.rejects(createPostgresDb(pool).verifyImported());
  });
});

test('Postgres: apagar um item do meio de uma lista não deixa um vazio no lugar', { skip: !DATABASE_URL }, async (t) => {
  await withDatabase(t, async ({ pool }) => {
    await migrate({ apply: true, firebase: firebaseWith({ contas: { pessoas: [{ nome: 'Ana' }, { nome: 'Bia' }, { nome: 'Caio' }] } }), pool });
    const db = createPostgresDb(pool);

    await db.ref('contas/pessoas/1').remove();
    await db.ref('contas/pessoas/0/nome').set('Ana\0 Maria');

    assert.deepEqual((await db.ref('contas/pessoas').once('value')).val(), { 0: { nome: 'Ana Maria' }, 2: { nome: 'Caio' } });
  });
});
