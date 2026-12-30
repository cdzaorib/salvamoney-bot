'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MAX_UNMARKED, STALE_PROCESSING_MS, createIdempotencyStore, hashKey } = require('../src/services/idempotency-store');
const { ALL_FEATURES, USERS, createHarness } = require('./helpers/assistant-harness');
const { createFakeFirebase } = require('./helpers/fake-firebase');

function expenses(harness, user) {
  return Object.values(harness.userValue(user, 'gastos') || {}).flatMap((month) => Object.values(month));
}

test('idempotência: retry do webhook com o mesmo messageId não duplica o gasto', async () => {
  const harness = createHarness();

  const first = await harness.say(USERS.ana, 'gastei 30 no mercado', { messageId: 'wamid-1' });
  const retry = await harness.say(USERS.ana, 'gastei 30 no mercado', { messageId: 'wamid-1' });
  const other = await harness.say(USERS.ana, 'gastei 30 no mercado', { messageId: 'wamid-2' });

  assert.match(first, /✅ (?:Anot|Pronto, anot)/);
  assert.match(retry, /já foi registrada/);
  assert.match(other, /✅ (?:Anot|Pronto, anot)/);
  assert.equal(expenses(harness, USERS.ana).length, 2);
});

test('idempotência: gasto duplicado após reinício do processo (nova instância) continua bloqueado', async () => {
  const harness = createHarness({ features: {} });

  await harness.say(USERS.ana, 'uber 25', { messageId: 'wamid-restart' });

  const restarted = createHarness({ features: {}, seed: JSON.parse(JSON.stringify(harness.firebase.data)) });
  const reply = await restarted.say(USERS.ana, 'uber 25', { messageId: 'wamid-restart' });

  assert.match(reply, /já foi registrada/);
  assert.equal(expenses(restarted, USERS.ana).length, 1);
});

test('idempotência: "sim" repetido após falha ao limpar a prévia grava a divisão uma única vez', async () => {
  const harness = createHarness();

  await harness.say(USERS.ana, 'dividir 90 no pix com Carlos');

  const pending = harness.sessions[USERS.ana.phone];

  await harness.say(USERS.ana, 'sim');
  harness.sessions[USERS.ana.phone] = pending;

  const again = await harness.say(USERS.ana, 'sim');

  assert.match(again, /já foi registrada/);
  assert.equal(Object.keys(harness.userValue(USERS.ana, 'cobrancasEnviadas')).length, 1);
  assert.equal(expenses(harness, USERS.ana).filter((expense) => expense.origem === 'divisao').length, 1);
});

test('idempotência: resposta duplicada do modelo não registra o gasto duas vezes', async () => {
  const aiGateway = {
    complete: async () => ({ json: { categoria: 'Lazer', confidence: 0.95, intent: 'register_expense', valor: 42 }, ok: true }),
  };
  const seed = require('./helpers/assistant-harness').friendsSeed();

  seed.grupos.SALVAMONEY.usuarios[111111].privacidade = { ia: { estado: 'aceito', versao: 'v-test' } };

  const harness = createHarness({ aiGateway, features: { ...ALL_FEATURES, conversationalAi: true }, seed });

  assert.match(await harness.say(USERS.ana, 'lá se foram 42 no cinema'), /Registrar este gasto\? cinema — R\$ 42,00 \(Lazer\)/);

  const pending = harness.sessions[USERS.ana.phone];

  await harness.say(USERS.ana, 'sim');
  harness.sessions[USERS.ana.phone] = pending;
  assert.match(await harness.say(USERS.ana, 'sim'), /já foi registrada/);
  assert.equal(expenses(harness, USERS.ana).length, 1);
});

test('idempotência: chave em processamento antigo pode ser retomada e falha libera a chave', async () => {
  const firebase = createFakeFirebase();
  let now = new Date('2026-09-25T15:00:00.000Z');
  const store = createIdempotencyStore({ db: {}, firebaseOps: firebase.ops, now: () => now });

  await assert.rejects(store.run({ execute: async () => { throw new Error('falhou'); }, key: 'k1', scope: '111111', tipo: 'x' }));

  const retry = await store.run({ execute: async () => 'ok', key: 'k1', scope: '111111', tipo: 'x' });

  assert.deepEqual(retry, { duplicate: false, result: 'ok' });

  firebase.data.grupos.SALVAMONEY.usuarios[111111].idempotencia[store.hashKey('k2')] = { em: '2026-09-25T14:00:00.000Z', estado: 'processando' };
  now = new Date('2026-09-25T15:00:00.000Z');
  assert.equal((await store.run({ execute: async () => 'retomado', key: 'k2', scope: '111111' })).result, 'retomado');
  assert.doesNotMatch(JSON.stringify(firebase.data), /k1|k2|wamid/);
});

test('idempotência: chaves com mais de 7 dias são limpas ocasionalmente', async () => {
  const firebase = createFakeFirebase({
    grupos: { SALVAMONEY: { usuarios: { 111111: { idempotencia: {
      antiga: { concluidoEm: '2026-09-01T00:00:00.000Z', estado: 'concluido' },
      recente: { concluidoEm: '2026-09-24T00:00:00.000Z', estado: 'concluido' },
    } } } } },
  });
  const store = createIdempotencyStore({
    db: {},
    firebaseOps: firebase.ops,
    now: () => new Date('2026-09-25T15:00:00.000Z'),
    random: () => 0,
  });

  await store.run({ execute: async () => 'ok', key: 'nova', scope: '111111' });

  const keys = firebase.getValue('grupos/SALVAMONEY/usuarios/111111/idempotencia');

  assert.equal(keys.antiga, null);
  assert.ok(keys.recente);
  assert.equal(Object.values(keys).filter(Boolean).length, 2);
});

test('idempotência: tentativa que ainda consta em andamento é diferente de tentativa concluída', async () => {
  // Uma tentativa anterior parou no meio há um minuto (o servidor caiu, por exemplo).
  const firebase = createFakeFirebase({
    grupos: { SALVAMONEY: { usuarios: { 111111: { idempotencia: {
      [hashKey('parada')]: { em: '2026-09-25T14:59:00.000Z', estado: 'processando' },
    } } } } },
  });
  let now = new Date('2026-09-25T15:00:00.000Z');
  const store = createIdempotencyStore({ db: {}, firebaseOps: firebase.ops, now: () => now });
  let runs = 0;
  const execute = async () => {
    runs += 1;

    return 'feito';
  };

  // Dentro do prazo, não roda de novo, e avisa que NÃO dá para dizer que foi feita.
  assert.deepEqual(await store.run({ execute, key: 'parada', scope: '111111' }), { duplicate: true, result: null, unfinished: true });
  assert.equal(runs, 0);

  // Vencido o prazo, a tentativa é dada como interrompida e a ação roda.
  now = new Date(new Date('2026-09-25T14:59:00.000Z').getTime() + STALE_PROCESSING_MS);
  assert.deepEqual(await store.run({ execute, key: 'parada', scope: '111111' }), { duplicate: false, result: 'feito' });
  assert.equal(runs, 1);

  // Agora está concluída: a repetição é só uma repetição.
  assert.deepEqual(await store.run({ execute, key: 'parada', scope: '111111' }), { duplicate: true, result: null, unfinished: false });
  assert.equal(runs, 1);
});

test('idempotência: a ação terminou mas a conclusão não pôde ser gravada; o mesmo processo não repete, e grava quando o banco volta', async () => {
  const firebase = createFakeFirebase();
  let now = new Date('2026-09-25T15:00:00.000Z');
  let down = false;
  const transaction = (...args) => (down ? Promise.reject(new Error('banco fora do ar')) : firebase.ops.transaction(...args));
  const store = createIdempotencyStore({ db: {}, firebaseOps: { ...firebase.ops, transaction }, now: () => now });
  const record = () => firebase.getValue(`grupos/SALVAMONEY/usuarios/111111/idempotencia/${store.hashKey('gasto')}`);
  let runs = 0;
  // A ação grava o que tinha de gravar e, logo depois, o banco cai.
  const execute = async () => {
    runs += 1;
    down = true;

    return 'anotado';
  };

  assert.deepEqual(await store.run({ execute, key: 'gasto', scope: '111111' }), { duplicate: false, result: 'anotado' });
  assert.equal(record().estado, 'processando', 'a conclusão não chegou ao banco');

  // Com o banco ainda fora, e muito depois do prazo: a ação NÃO roda de novo.
  now = new Date('2026-09-25T15:30:00.000Z');
  assert.deepEqual(await store.run({ execute, key: 'gasto', scope: '111111' }), { duplicate: true, result: null, unfinished: false });
  assert.equal(runs, 1);
  assert.equal(record().estado, 'processando');

  // O banco volta: a próxima repetição aproveita para gravar a conclusão, com a hora em que terminou.
  down = false;
  assert.deepEqual(await store.run({ execute, key: 'gasto', scope: '111111' }), { duplicate: true, result: null, unfinished: false });
  assert.deepEqual(record(), { concluidoEm: '2026-09-25T15:00:00.000Z', estado: 'concluido', tipo: 'acao' });
  assert.equal(runs, 1);

  // Um processo novo já encontra a conclusão no banco.
  const restarted = createIdempotencyStore({ db: {}, firebaseOps: firebase.ops, now: () => now });

  assert.deepEqual(await restarted.run({ execute, key: 'gasto', scope: '111111' }), { duplicate: true, result: null, unfinished: false });
  assert.equal(runs, 1);
});

test('idempotência: a ação que falhou não é lembrada como feita, e a lembrança de conclusões tem tamanho máximo', async () => {
  const firebase = createFakeFirebase();
  let now = new Date('2026-09-25T15:00:00.000Z');
  let down = false;
  const transaction = (...args) => (down ? Promise.reject(new Error('banco fora do ar')) : firebase.ops.transaction(...args));
  const store = createIdempotencyStore({ db: {}, firebaseOps: { ...firebase.ops, transaction }, now: () => now });
  let runs = 0;

  // Falhou no meio, com o banco fora: nem liberar a chave deu.
  await assert.rejects(store.run({
    execute: async () => {
      down = true;
      throw new Error('queda');
    },
    key: 'falhou',
    scope: '111111',
  }));
  down = false;
  assert.equal((await store.run({ execute: async () => 'x', key: 'falhou', scope: '111111' })).unfinished, true);
  // Passado o prazo, roda: falha não é conclusão.
  now = new Date(now.getTime() + STALE_PROCESSING_MS);
  assert.deepEqual(await store.run({ execute: async () => 'agora foi', key: 'falhou', scope: '111111' }), { duplicate: false, result: 'agora foi' });

  // Muitas conclusões sem gravar: as mais antigas saem da lembrança, as recentes ficam.
  for (let index = 0; index <= MAX_UNMARKED; index += 1) {
    down = false;
    await store.run({
      execute: async () => {
        down = true;
      },
      key: `acao-${index}`,
      scope: '111111',
    });
  }

  down = false;
  now = new Date(now.getTime() + STALE_PROCESSING_MS);

  const again = async (key) => await store.run({
    execute: async () => {
      runs += 1;
    },
    key,
    scope: '111111',
  });

  assert.equal((await again(`acao-${MAX_UNMARKED}`)).duplicate, true, 'a mais recente continua lembrada');
  assert.equal((await again('acao-1')).duplicate, true);
  assert.equal(runs, 0);
  assert.equal((await again('acao-0')).duplicate, false, 'a mais antiga saiu da lembrança e, vencido o prazo, roda de novo');
  assert.equal(runs, 1);
});

test('idempotência: a ação que avisa que não aconteceu não fica marcada como concluída', async () => {
  const firebase = createFakeFirebase();
  const store = createIdempotencyStore({ db: {}, firebaseOps: firebase.ops, now: () => new Date('2026-09-25T15:00:00.000Z') });
  const record = () => firebase.getValue(`grupos/SALVAMONEY/usuarios/111111/idempotencia/${store.hashKey('mensagem')}`);
  const finished = (result) => result !== 'esbarrou';
  let runs = 0;
  const execute = async () => {
    runs += 1;

    return runs === 1 ? 'esbarrou' : 'feito';
  };

  // A primeira vez devolve o aviso e solta a chave.
  assert.deepEqual(await store.run({ execute, finished, key: 'mensagem', scope: '111111' }), { duplicate: false, result: 'esbarrou' });
  assert.equal(record(), null);

  // A segunda roda de verdade e conclui; a terceira é só repetição.
  assert.deepEqual(await store.run({ execute, finished, key: 'mensagem', scope: '111111' }), { duplicate: false, result: 'feito' });
  assert.equal(record().estado, 'concluido');
  assert.deepEqual(await store.run({ execute, finished, key: 'mensagem', scope: '111111' }), { duplicate: true, result: null, unfinished: false });
  assert.equal(runs, 2);
});
