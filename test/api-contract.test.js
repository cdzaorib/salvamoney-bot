'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { HISTORY } = require('../src/platform/api/charge-json');
const { ApiError, MESSAGES, createOnce, is, paginate, read, readChanges, readQuery } = require('../src/platform/api/kit');
const { PROBLEMS, problemOf } = require('../src/platform/api/problems');
const { PATH, PUBLIC_ID, createPublicIds } = require('../src/platform/api/public-ids');
const { openPanels, withApi } = require('./helpers/api-harness');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');
const { createFakeFirebase } = require('./helpers/fake-firebase');

const { ana, carlos } = USERS;
const SHARED = /^\/(?:cards|charges|debts|friend|notifications|payments|pending|recurring-splits|reminder-settings|settlements|splits)/;
const sourcesOf = (folder) => readdirSync(join(__dirname, '..', folder)).filter((name) => name.endsWith('.js')).map((name) => readFileSync(join(__dirname, '..', folder, name), 'utf8'));
const errorOf = (work) => {
  try {
    work();
  } catch (error) {
    return error;
  }

  return null;
};

// ─── O QUE CHEGA EM UM PEDIDO ─────────────────────────────
test('leitura dos campos: tudo o que está errado volta de uma vez, com o caminho de cada um', () => {
  const shape = {
    amountCents: is.cents({ required: true }), date: is.day(), month: is.month(), muted: is.bool(), name: is.text({ label: true, max: 10 }), percent: is.percent(),
    people: is.list({ max: 2, of: is.object({ required: true, shape: { id: is.token({ pattern: /^\d+$/, required: true }) } }) }), state: is.oneOf({ fallback: 'on', values: ['on', 'off'] }),
  };

  assert.deepEqual(read({ amountCents: 100, people: [{ id: '1' }] }, shape), { amountCents: 100, date: null, month: null, muted: null, name: null, people: [{ id: '1' }], percent: null, state: 'on' });
  assert.deepEqual(errorOf(() => read({
    amountCents: 1.5, date: '2026-13-01', extra: 1, month: '2026-9', muted: 'sim', name: 'nome comprido demais', people: [{ id: 'x' }, { id: '2', other: 3 }], percent: 101, state: 'talvez',
  }, shape)).fields, {
    amountCents: 'invalid', date: 'invalid', extra: 'unknown', month: 'invalid', muted: 'invalid', name: 'too_long', 'people[0].id': 'invalid', 'people[1].other': 'unknown', percent: 'invalid', state: 'invalid',
  });

  for (const body of [null, [], 'texto', 7]) {
    const error = errorOf(() => read(body, { amountCents: is.cents({ required: true }) }));

    assert.ok(error instanceof ApiError && error.status === 400, JSON.stringify(body));
  }

  // Um nome herdado de todo objeto não é um campo que a pessoa mandou.
  const { fields } = errorOf(() => read(JSON.parse('{"__proto__":{"amountCents":1},"constructor":1}'), shape));

  assert.deepEqual([fields.amountCents, fields.constructor, {}.amountCents], ['required', 'unknown', undefined]);
  assert.equal(read({ name: ' Pizza\n da  *Ana* ' }, { name: is.text({ label: true }) }).name, 'Pizza da Ana', 'o nome de uma conta sai no WhatsApp de outra pessoa');
  assert.deepEqual(errorOf(() => readChanges({ body: {} }, { name: is.text() })).fields, { body: 'required' });
  assert.deepEqual(readQuery({ query: { limit: '20', utm: 'x' } }, { limit: is.integer({ max: 50 }) }), { limit: 20 }, 'no endereço, um nome desconhecido não atrapalha');
});

test('páginas: um cursor adulterado, de outra lista ou de outro formato é recusado, e nenhum item se perde', () => {
  const items = Array.from({ length: 7 }, (_, index) => ({ at: `2026-01-0${1 + (index % 3)}`, id: String(index) }));
  const keyOf = ({ at, id }) => [at, id];
  const seen = [];
  let cursor = null;

  do {
    const page = paginate(items, { cursor, descending: true, keyOf, limit: 3 });

    seen.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);

  assert.deepEqual(seen, [...items].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)));

  const code = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

  for (const bad of ['%%%', code('texto'), code([1]), code(['a']), code(['a', 2]), code({}), code([['a'], 'b'])]) {
    assert.deepEqual(errorOf(() => paginate(items, { cursor: bad, keyOf, limit: 3 }))?.fields, { cursor: 'invalid' }, bad);
  }

  assert.deepEqual(paginate([], { cursor: code(['a', 'b']), keyOf, limit: 3 }), { items: [], nextCursor: null });
});

test('repetição: a chave vale por pessoa, por rota e pelo que foi pedido, e um erro a libera', async () => {
  const runs = [];
  const store = { async run({ content, execute, key, scope }) {
    const id = `${scope}/${key}`;
    const known = runs.find((item) => item.id === id);

    if (known) {
      return { duplicate: true, mismatch: known.content !== content, result: null };
    }

    const result = await execute();

    runs.push({ content, id });

    return { duplicate: false, result };
  } };
  const once = createOnce(store);
  const request = (key, body = { a: 1 }) => ({ body, get: () => key });
  let count = 0;
  const work = async () => {
    count += 1;

    return count;
  };

  assert.deepEqual(await once(request('chave-123'), { route: 'x', tag: '1' }, work), { repeated: false, result: 1 });
  assert.deepEqual(await once(request('chave-123'), { route: 'x', tag: '1' }, work), { repeated: true, result: null });
  assert.equal((await once(request('chave-123'), { route: 'y', tag: '1' }, work)).result, 2, 'outra rota');
  assert.equal((await once(request('chave-123'), { route: 'x', tag: '2' }, work)).result, 3, 'outra pessoa');
  await assert.rejects(once(request('chave-123', { a: 2 }), { route: 'x', tag: '1' }, work), { code: 'idempotency_conflict', status: 409 });
  await assert.rejects(once(request('chave-456'), { route: 'x', tag: '1' }, async () => {
    throw new ApiError(422, 'invalid_amount');
  }), { code: 'invalid_amount' });
  assert.equal((await once(request('chave-456'), { route: 'x', tag: '1' }, work)).result, 4, 'o que deu errado pode ser corrigido e repetido');
  assert.equal((await once(request(null), { route: 'x', tag: '1' }, work)).result, 5, 'sem chave, cada pedido é um pedido');
  await assert.rejects(once(request(null), { required: true, route: 'x', tag: '1' }, work), { code: 'idempotency_key_required', status: 400 });
});

// ─── NADA FICA SEM NOME ───────────────────────────────────
test('todo erro das regras tem um status, um código e uma mensagem em português', () => {
  for (const [code, [status, name]] of Object.entries(PROBLEMS)) {
    assert.ok(status >= 400 && status < 600 && MESSAGES[name], code);
    assert.equal(problemOf(code).message, MESSAGES[name]);
  }

  assert.throws(() => problemOf('um_codigo_novo'), /sem tradução/);

  const used = sourcesOf('src/platform/api').flatMap((source) => [...source.matchAll(/new ApiError\(([^\n]*)/g)].flatMap(([, rest]) => [...rest.matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)].map(([, name]) => name)))
    .filter((name) => name.includes('_') && !['not_found', 'installment_too_small'].includes(name));

  assert.ok(used.length > 20);
  used.forEach((name) => assert.ok(MESSAGES[name] || /^(?:only_one|not_allowed|too_\w+|friend_request)$/.test(name), name));
});

test('todo passo que entra no histórico de uma cobrança tem nome na API', () => {
  const steps = new Set(sourcesOf('src/social').flatMap((source) => [...source.matchAll(/logged\([\w.]+, '([a-z_]+)'/g), ...source.matchAll(/h001: \{[^}]*tipo: '([a-z_]+)'/g)].map(([, name]) => name)));

  assert.ok(steps.size > 15, [...steps].join(', '));
  steps.forEach((name) => assert.ok(HISTORY[name], name));
  assert.equal(new Set(Object.values(HISTORY)).size, Object.keys(HISTORY).length);
});

// ─── IDENTIFICADORES ──────────────────────────────────────
test('identificadores: não mudam, não dizem nada sobre ninguém, e dois servidores que começam juntos ficam com a mesma chave', async () => {
  const firebase = createFakeFirebase({}, { optimisticTransactions: true });
  const [first, second] = [createPublicIds({ db: {}, firebaseOps: firebase.ops }), createPublicIds({ db: {}, firebaseOps: firebase.ops })];
  const [a, b] = await Promise.all([first.load(), second.load()]);

  assert.equal(a.charge('d1_222222'), b.charge('d1_222222'));
  assert.equal((await createPublicIds({ db: {}, firebaseOps: firebase.ops }).load()).charge('d1_222222'), a.charge('d1_222222'), 'depois de um reinício');
  assert.match(a.charge('d1_222222'), PUBLIC_ID);
  assert.notEqual(a.charge('x'), a.payment('x').replace('pay_', 'chg_'), 'o mesmo código em dois assuntos dá identificadores sem relação');
  assert.notEqual(a.person('111111', '333333'), a.person('222222', '333333'));
  assert.match(a.internal('splits', '111111', 'chave-123'), /^\w{22}$/, 'serve de caminho no banco');
  assert.ok(firebase.getValue(PATH).sal.length > 40);
  assert.notEqual((await createPublicIds({ db: {}, firebaseOps: createFakeFirebase({}).ops }).load()).charge('d1_222222'), a.charge('d1_222222'), 'cada instalação tem a sua');
});

// ─── TODAS AS ROTAS ───────────────────────────────────────
test('nenhuma rota responde sem sessão, e um identificador inventado nunca vira erro interno', async () => {
  await withApi(async (api) => {
    const { call, errors, routes } = api;
    const { ana: panel } = await openPanels(api, { ana });
    const shared = routes().filter(([, path]) => SHARED.test(path));

    assert.ok(shared.length > 60, `${shared.length} rotas`);

    for (const [method, path] of shared) {
      const url = path.replace(':id', `chg_${'x'.repeat(22)}`);
      const body = ['PATCH', 'POST'].includes(method) ? {} : undefined;

      assert.equal((await call(url, { body, method })).status, 401, `${method} ${path} sem sessão`);

      for (const id of [`chg_${'x'.repeat(22)}`, '222222', '..%2F..%2Fusers', '%00', 'a'.repeat(3000)]) {
        const { json, status } = await call(path.replace(':id', id), { body, key: 'chave-qualquer', method, token: panel.token });

        assert.ok(status < 500 && (status < 300 || json?.error?.code), `${method} ${path} (${id.slice(0, 20)}) → ${status}`);
        assert.ok(!json?.error || json.error.message, `${method} ${path} sem mensagem`);
      }
    }

    assert.deepEqual(errors, []);
  }, { harness: { seed: friendsSeed() }, limits: { authFailures: { max: 1000, windowMs: 60000 }, create: { max: 1000, windowMs: 60000 }, session: { max: 10000, windowMs: 60000 } } });
});

test('criar tem limite: um painel com defeito não enche os amigos de avisos', async () => {
  await withApi(async (api) => {
    const { ana: panel } = await openPanels(api, { ana });
    const who = (await panel.get('/friends')).items[0].id;
    const body = { description: 'Uber', participants: [{ amountCents: 100, personId: who }] };

    await panel.post('/charges', body, { key: 'primeira-1', status: 201 });
    await panel.post('/charges', body, { key: 'segunda-22', status: 201 });

    const { headers, json, status } = await api.call('/charges', { body, key: 'terceira-3', token: panel.token });

    assert.deepEqual([status, json.error.code, Number(headers.get('retry-after')) > 0], [429, 'too_many_requests', true]);
    assert.equal((await panel.get('/charges')).items.length, 2, 'ler continua funcionando');
  }, { harness: { seed: friendsSeed() }, limits: { create: { max: 2, windowMs: 60000 } } });
});

// ─── QUEDAS E DISPUTAS ────────────────────────────────────
test('o banco cai no meio do pedido: nada fica pela metade, e o mesmo pedido repetido termina o serviço uma vez só', async () => {
  for (const dieOn of ['update', 'transaction', 'set']) {
    const faults = {};

    await withApi(async (api) => {
      const { clock, errors, firebase } = api;
      const panels = await openPanels(api, { ana, carlos });
      const who = (await panels.ana.get('/friends')).items.find(({ name }) => name === 'Carlos').id;
      const send = () => api.call('/splits', { body: { description: 'Pizza', participants: [{ personId: who }], totalCents: 10000 }, key: 'pizza-de-sexta', token: panels.ana.token });

      faults.dieOn = dieOn;

      const broken = await send();

      if (faults.down) {
        assert.deepEqual([broken.status, broken.json.error.code], [500, 'internal'], dieOn);
        assert.ok(errors.length > 0 && !errors.join(' ').includes(ana.tag));
      }

      Object.assign(faults, { dieOn: null, down: false });

      const charges = Object.values(firebase.getValue('grupos/SALVAMONEY/usuarios/222222/cobrancasRecebidas') || {}).filter(Boolean);
      const splits = Object.values(firebase.getValue('grupos/SALVAMONEY/usuarios/111111/divisoes') || {}).filter(Boolean);

      assert.equal(charges.length, splits.length, 'ou os dois lados têm a conta, ou nenhum');
      // O registro do pedido que caiu deixa de valer depois de alguns minutos.
      clock.now = new Date(clock.now.getTime() + 10 * 60000);

      const again = await send();

      assert.ok([200, 201].includes(again.status), `${dieOn}: ${again.status} ${again.text.slice(0, 300)}`);
      assert.deepEqual([(await panels.ana.get('/splits')).items.length, (await panels.carlos.get('/charges')).items.length], [1, 1], dieOn);
    }, { faults, harness: { seed: friendsSeed() } });
  }
});

test('dois pedidos iguais ao mesmo tempo, e dois aparelhos pagando a mesma conta: o dinheiro só é contado uma vez', async () => {
  await withApi(async (api) => {
    const { call, takeSent } = api;
    const panels = await openPanels(api, { ana, carlos });
    const other = (await openPanels(api, { carlos })).carlos;
    const who = (await panels.ana.get('/friends')).items.find(({ name }) => name === 'Carlos').id;
    const both = async (path, body, [first, second], [keyA, keyB]) => (await Promise.all([
      call(path, { body, key: keyA, token: first.token }), call(path, { body, key: keyB, token: second.token }),
    ])).map(({ json, status }) => [status, json.error?.code || json.result]);

    const created = await both('/charges', { description: 'Uber', participants: [{ amountCents: 5000, personId: who }] }, [panels.ana, panels.ana], ['uber-da-ana', 'uber-da-ana']);

    assert.equal(created.filter(([status]) => status === 201).length, 1, JSON.stringify(created));
    assert.ok(created.every(([status, result]) => [200, 201].includes(status) || (status === 503 && result === 'in_progress')), JSON.stringify(created));
    assert.equal(takeSent().length, 1);

    const [{ id }] = (await panels.carlos.get('/charges')).items;
    const accepted = await both(`/charges/${id}/accept`, { amountCents: 5000 }, [panels.carlos, other], [null, null]);

    assert.deepEqual(accepted.map(([, result]) => result).sort(), ['accepted', 'already_accepted']);
    assert.equal(takeSent().length, 1);

    // Dois aparelhos, duas chaves: são dois pedidos de verdade, e o segundo esbarra no pagamento que já espera resposta.
    const paid = await both(`/charges/${id}/payments`, { amountCents: 5000 }, [panels.carlos, other], ['celular-1', 'computador-1']);

    assert.deepEqual(paid.sort(), [[201, 'payment_reported'], [409, 'payment_awaiting_confirmation']]);

    const { payment } = (await panels.ana.get('/payments')).items.map((item) => ({ payment: item }))[0];
    const confirmed = await both(`/payments/${payment.id}/confirm`, {}, [panels.ana, panels.ana], [null, null]);

    assert.ok(confirmed.some(([, result]) => result === 'payment_confirmed'), JSON.stringify(confirmed));
    assert.deepEqual([(await panels.ana.get(`/charges/${id}`)).charge.paidCents, (await panels.ana.get('/payments')).items.length], [5000, 1]);
  }, { harness: { firebaseOptions: { optimisticTransactions: true }, seed: friendsSeed() } });
});
