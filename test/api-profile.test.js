'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openPanels, withApi } = require('./helpers/api-harness');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');

const { ana, carlos } = USERS;
const world = (work) => withApi(async (api) => await work({ ...api, ...await openPanels(api, { ana, carlos }) }), { harness: { seed: friendsSeed() } });
const EMPTY = { income: { countedCents: null, kind: 'fixed', minimumCents: null, monthlyCents: null }, monthlyBudgetCents: null, payday: null };

test('renda: o que se conta no WhatsApp aparece no painel, o que muda no painel vale na conversa, e "desfazer" volta', async () => {
  await world(async ({ ana: panel, carlos: other, say }) => {
    assert.deepEqual((await panel.get('/profile')).profile, EMPTY);
    await say(ana, 'recebo 3000 todo dia 5');
    assert.deepEqual((await panel.get('/profile')).profile, { ...EMPTY, income: { countedCents: 300000, kind: 'fixed', minimumCents: null, monthlyCents: 300000 }, payday: 5 });

    const changed = await panel.patch('/profile', { income: { kind: 'fixed', monthlyCents: 350050 }, monthlyBudgetCents: 200000 });

    assert.deepEqual([changed.changed, changed.result, changed.profile.income.monthlyCents, changed.profile.monthlyBudgetCents, changed.profile.payday], [true, 'changed', 350050, 200000, 5]);
    assert.match(await say(ana, 'ver perfil financeiro'), /3\.500,50[\s\S]*2\.000,00/);
    assert.deepEqual((({ changed: again, result }) => [again, result])(await panel.patch('/profile', { monthlyBudgetCents: 200000, payday: 5 })), [false, 'already_done']);
    assert.match(await say(ana, 'desfazer'), /renda por mês voltou para R\$ 3\.000/i);
    assert.deepEqual((({ income, monthlyBudgetCents }) => [income.monthlyCents, monthlyBudgetCents])((await panel.get('/profile')).profile), [300000, null]);
    assert.deepEqual((await other.get('/profile')).profile, EMPTY, 'a renda de um não aparece para o outro');
  });
});

test('renda variável: o bot conta com o mês mais fraco, ou com menos do que a média, e voltar para a fixa limpa o resto', async () => {
  await world(async ({ ana: panel, userValue }) => {
    const send = async (income) => (await panel.patch('/profile', { income })).profile.income;

    assert.deepEqual(await send({ kind: 'variable', monthlyCents: 400000 }), { countedCents: 320000, kind: 'variable', minimumCents: null, monthlyCents: 400000 });
    assert.deepEqual(await send({ kind: 'variable', minimumCents: 250000, monthlyCents: 400000 }), { countedCents: 250000, kind: 'variable', minimumCents: 250000, monthlyCents: 400000 });
    assert.deepEqual(await send({ kind: 'fixed', monthlyCents: 500000 }), { countedCents: 500000, kind: 'fixed', minimumCents: null, monthlyCents: 500000 });

    // Os resumos que leem só a renda fixa nunca contam com a média inteira.
    await send({ kind: 'variable', monthlyCents: 400000 });
    assert.equal(userValue(ana, 'perfilFinanceiro/rendaMensal') ?? null, null);
    await send({ kind: 'fixed', monthlyCents: 500000 });

    const { rendaMedia, rendaMensal, rendaMinima, tipoRenda } = userValue(ana, 'perfilFinanceiro');

    assert.deepEqual([rendaMedia ?? null, rendaMensal, rendaMinima ?? null, tipoRenda], [null, 5000, null, 'fixa']);
  });
});

test('renda: o que está errado volta com o nome do campo, e a renda nova muda o livre para gastar', async () => {
  await world(async ({ ana: panel }) => {
    const wrong = async (body) => (await panel.patch('/profile', body, { status: 400 })).error.fields;

    assert.deepEqual(await wrong({}), { body: 'required' });
    assert.deepEqual(await wrong({ payday: 32 }), { payday: 'too_big' });
    assert.deepEqual(await wrong({ income: { monthlyCents: 100 } }), { 'income.kind': 'required' });
    assert.deepEqual(await wrong({ income: { kind: 'fixed', minimumCents: 50, monthlyCents: 100 } }), { 'income.minimumCents': 'not_allowed' });
    assert.deepEqual(await wrong({ income: { kind: 'variable', minimumCents: 200, monthlyCents: 100 } }), { 'income.minimumCents': 'too_big' });
    assert.deepEqual(await wrong({ rendaMensal: 100 }), { rendaMensal: 'unknown' });
    assert.equal((await panel.get('/dashboard')).painel.livre.faltaDado, true);
    await panel.patch('/profile', { income: { kind: 'fixed', monthlyCents: 300000 }, payday: 5 });
    assert.ok((await panel.get('/dashboard')).painel.livre.livreCents > 0);
  });
});
