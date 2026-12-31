'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openPanels, withApi } = require('./helpers/api-harness');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;
const DAY = 24 * 60 * 60 * 1000;
let counter = 0;
const key = () => {
  counter += 1;

  return `chave-de-gasto-${counter}`;
};
const world = (work, { harness = {}, users = { ana, bia, carlos }, ...options } = {}) => withApi(async (api) => {
  await work({ ...api, ...await openPanels(api, users) });
}, { harness: { seed: friendsSeed(), ...harness }, ...options });
const later = (clock, days) => {
  clock.now = new Date(clock.now.getTime() + days * DAY);
};
const monthOf = (userValue, user, month) => Object.values(userValue(user, `gastos/${month}`) || {}).filter(Boolean);
const actionsOf = ({ actions }) => actions.map(({ action }) => action);
// Um botão da tela: o caminho e o método vêm da própria ação.
const press = async (panel, { actions }, name, options) => {
  const { method, path } = actions.find(({ action }) => action === name);

  return method === 'POST' ? await panel.post(path, {}, options) : await panel[method.toLowerCase()](path, options);
};
const create = async (panel, body) => (await panel.post('/expenses', body, { key: key(), status: 201 })).expense;

test('criar: o gasto do painel é igual ao da conversa, aparece nos dois lugares e "desfazer" no WhatsApp tira', async () => {
  await world(async ({ ana: panel, say, takeSent, userValue }) => {
    const made = await panel.post('/expenses', { amountCents: 4590, description: 'Mercado da esquina' }, { key: key(), status: 201 });

    assert.deepEqual([made.changed, made.result, made.notified, made.notes], [true, 'created', null, []]);

    const { expense } = made;

    assert.deepEqual([expense.cents, expense.category, expense.date, expense.description, expense.source, expense.installment, expense.paymentMethod, expense.plan], [4590, 'Alimentação', '2026-09-25', 'Mercado da esquina', 'painel', null, null, null]);
    assert.deepEqual(expense.editable, ['amountCents', 'category', 'date', 'description', 'payment']);
    assert.deepEqual(actionsOf(expense), ['edit_expense', 'delete_expense']);
    assert.deepEqual((await panel.get('/expenses')).items.map(({ id }) => id), [expense.id]);
    assert.deepEqual((await panel.get(`/expenses/${expense.id}`)).expense, expense);
    assert.match(await say(ana, 'quanto gastei esse mês?'), /45,90/);

    // O mesmo formato que a conversa grava, campo por campo.
    await say(ana, 'gastei 10 no uber');

    const [mine, said] = monthOf(userValue, ana, '2026_8');

    assert.deepEqual(Object.keys(mine).sort(), Object.keys(said).sort());
    assert.match(await say(ana, 'desfazer'), /uber/i);

    const other = await create(panel, { amountCents: 2000, description: 'Pizza' });

    assert.match(await say(ana, 'desfazer'), /\*Pizza\*/);
    await panel.get(`/expenses/${other.id}`, { status: 404 });
    assert.deepEqual(takeSent(), [], 'um gasto da pessoa não avisa ninguém');
  });
});

test('criar: dia, categoria e forma de pagamento escolhidos valem, e o mês é o do dia da compra', async () => {
  await world(async ({ ana: panel, say, userValue }) => {
    await say(ana, 'criar categoria Pets');
    assert.deepEqual((await panel.get('/categories')).items.filter(({ isCustom }) => isCustom), [{ isCustom: true, name: 'Pets' }]);

    const expense = await create(panel, { amountCents: 12000, category: 'pets', date: '2026-08-31', description: 'Uber do cachorro', payment: { cardId: 'c_nubank', method: 'card' } });

    assert.deepEqual([expense.category, expense.date, expense.paymentMethod, expense.cardId], ['Pets', '2026-08-31', 'card', 'c_nubank'], 'a escolha da pessoa vence o que o bot acharia');
    assert.deepEqual((await panel.get('/expenses?month=2026-08')).items.map(({ id }) => id), [expense.id]);
    assert.deepEqual((await panel.get('/expenses')).items, []);
    assert.deepEqual((({ cartaoId, conta }) => [cartaoId, conta])(monthOf(userValue, ana, '2026_7')[0]), ['c_nubank', 'cartao']);

    for (const method of ['cash', 'debit', 'pix']) {
      assert.deepEqual((({ cardId, paymentMethod }) => [paymentMethod, cardId])(await create(panel, { amountCents: 100, description: 'Pão', payment: { method } })), [method, null]);
    }
  });
});

test('criar: o mesmo pedido enviado de novo não cria outro gasto, nem ao mesmo tempo, nem com o servidor reiniciado', async () => {
  await world(async ({ ana: panel, restartApi, userValue }) => {
    const body = { amountCents: 3000, description: 'Farmácia' };
    const once = key();
    const both = await Promise.all([panel.post('/expenses', body, { key: once }), panel.post('/expenses', body, { key: once })]);

    assert.deepEqual(both.map(({ changed }) => changed).sort(), [false, true]);
    assert.equal(both[0].expense.id, both[1].expense.id);
    await restartApi();

    const again = await panel.post('/expenses', body, { key: once, status: 200 });

    assert.deepEqual([again.changed, again.result, again.expense.id, again.notes], [false, 'already_done', both[0].expense.id, []]);
    assert.equal(monthOf(userValue, ana, '2026_8').length, 1);
    assert.equal((await panel.post('/expenses', { ...body, amountCents: 3100 }, { key: once, status: 409 })).error.code, 'idempotency_conflict');
    assert.equal((await panel.post('/expenses', body, { status: 400 })).error.code, 'idempotency_key_required');

    // Dois cafés iguais no mesmo dia são dois gastos: a chave é outra.
    assert.notEqual((await create(panel, body)).id, again.expense.id);

    // Apagado depois, o pedido repetido não traz o gasto de volta.
    await press(panel, again.expense, 'delete_expense');
    assert.deepEqual((({ changed, expense }) => [changed, expense])(await panel.post('/expenses', body, { key: once, status: 200 })), [false, null]);
  });
});

test('criar: o que está errado volta com o nome de cada campo, e nada é gravado', async () => {
  await world(async ({ ana: panel, userValue }) => {
    const wrong = async (body) => (await panel.post('/expenses', body, { key: key(), status: 400 })).error.fields;
    const good = { amountCents: 100, description: 'Café' };

    assert.deepEqual(await wrong({}), { amountCents: 'required', description: 'required' });
    assert.deepEqual(await wrong({ ...good, amountCents: 0 }), { amountCents: 'too_small' });
    assert.deepEqual(await wrong({ ...good, amountCents: 10.5 }), { amountCents: 'invalid' });
    assert.deepEqual(await wrong({ ...good, date: '2026-09-26' }), { date: 'too_big' });
    assert.deepEqual(await wrong({ ...good, date: '2026-02-30' }), { date: 'invalid' });
    assert.deepEqual(await wrong({ ...good, category: 'Não existe', payment: { cardId: 'c_x', method: 'card' } }), { category: 'not_found', 'payment.cardId': 'not_found' });
    assert.deepEqual(await wrong({ ...good, payment: { cardId: 'c_do_carlos', method: 'card' } }), { 'payment.cardId': 'not_found' });
    assert.deepEqual(await wrong({ ...good, payment: { cardId: 'c_nubank', method: 'pix' } }), { 'payment.cardId': 'not_allowed' });
    assert.deepEqual(await wrong({ ...good, installments: 3, payment: { method: 'pix' } }), { installments: 'not_allowed' });
    assert.deepEqual(await wrong({ ...good, amountCents: 5, installments: 6 }), { amountCents: 'too_small' });
    assert.deepEqual(await wrong({ ...good, installments: 61 }), { installments: 'too_big' });
    assert.deepEqual(await wrong({ ...good, tag: carlos.tag, valor: 10 }), { tag: 'unknown', valor: 'unknown' });
    assert.equal(userValue(ana, 'gastos') ?? null, null);
    assert.equal(userValue(carlos, 'gastos') ?? null, null);
  });
});

test('criar: o pagamento da fatura não vira gasto, a não ser para quem conta a fatura inteira', async () => {
  await world(async ({ ana: panel, firebase, userValue }) => {
    for (const body of [{ description: 'Fatura Nubank' }, { description: 'Pagamento do cartão' }, { description: 'Nubank', payment: { method: 'card' } }]) {
      assert.equal((await panel.post('/expenses', { amountCents: 90000, ...body }, { key: key(), status: 409 })).error.code, 'card_bill', body.description);
    }

    assert.equal(userValue(ana, 'gastos') ?? null, null);
    await firebase.ops.set(firebase.ops.ref({}, `grupos/SALVAMONEY/usuarios/${ana.tag}/preferencias/faturaComoGasto`), true);
    assert.equal((await create(panel, { amountCents: 90000, description: 'Fatura Nubank' })).cents, 90000);
  });
});

test('criar: o que o bot diria no WhatsApp volta em notes, como o limite que estourou', async () => {
  await world(async ({ ana: panel, say }) => {
    await say(ana, 'alerta de 100 em alimentação');

    const { notes } = await panel.post('/expenses', { amountCents: 15000, description: 'Mercado' }, { key: key(), status: 201 });

    assert.equal(notes.length, 1);
    assert.match(notes[0], /Alimentação[\s\S]*150/);
    assert.doesNotMatch(notes[0], /\*/);
    assert.deepEqual((await panel.post('/expenses', { amountCents: 1000, description: 'Mercado' }, { key: key(), status: 201 })).notes, [], 'uma vez por mês, como na conversa');
  });
});

test('parcelas: nascem uma por mês sem perder centavo, e o nome, a categoria e o cartão mudam em todas', async () => {
  await world(async ({ ana: panel, say, userValue }) => {
    const { name, ...first } = await create(panel, { amountCents: 100000, date: '2026-08-31', description: 'Geladeira', installments: 3, payment: { cardId: 'c_inter', method: 'card' } });

    assert.deepEqual([name, first.description, first.installment, first.cents], ['Geladeira', 'Geladeira (1/3x)', { number: 1, total: 3 }, 33334]);
    assert.deepEqual([first.plan.totalCents, first.plan.items.map(({ cents, date }) => [cents, date])], [100000, [[33334, '2026-08-31'], [33333, '2026-09-30'], [33333, '2026-10-31']]]);
    assert.deepEqual(first.editable, ['category', 'description', 'payment']);
    assert.deepEqual(actionsOf(first), ['edit_expense', 'delete_expense', 'delete_remaining_installments', 'delete_all_installments']);

    const second = first.plan.items[1];
    const changed = await panel.patch(`/expenses/${second.id}`, { category: 'Moradia', description: 'Geladeira nova', payment: { cardId: 'c_nubank', method: 'card' } });

    assert.deepEqual([changed.changed, changed.expense.name, changed.expense.description], [true, 'Geladeira nova', 'Geladeira nova (2/3x)']);
    assert.deepEqual(['2026_7', '2026_8', '2026_9'].map((month) => monthOf(userValue, ana, month).map(({ cartaoId, cat, desc }) => [cartaoId, cat, desc])),
      [1, 2, 3].map((number) => [['c_nubank', 'Moradia', `Geladeira nova (${number}/3x)`]]));

    // O valor e o dia são da compra. Mandar o que já está lá não é uma mudança.
    for (const body of [{ amountCents: 5000 }, { date: '2026-09-01' }, { payment: { method: 'pix' } }]) {
      const { error, expense } = await panel.patch(`/expenses/${second.id}`, body, { status: 409 });

      assert.deepEqual([error.code, expense.id, expense.cents], ['expense_in_installments', second.id, 33333]);
    }

    assert.deepEqual((({ changed, result }) => [changed, result])(await panel.patch(`/expenses/${second.id}`, { amountCents: 33333, date: '2026-09-30', description: 'Geladeira nova' })), [false, 'already_done']);
    await say(ana, 'desfazer');
    assert.deepEqual(monthOf(userValue, ana, '2026_9').map(({ cartaoId, cat, desc }) => [cartaoId, cat, desc]), [['c_inter', first.category, 'Geladeira (3/3x)']]);
  });
});

test('parcelas: dá para apagar uma, as que faltam ou a compra inteira, e o que saiu junto volta junto', async () => {
  await world(async ({ ana: panel }) => {
    const first = await create(panel, { amountCents: 60000, date: '2026-08-10', description: 'Sofá', installments: 4 });
    const months = async () => (await panel.get(`/expenses/${first.id}`)).expense.plan.items.map(({ number }) => number);

    // Hoje é 25/09: a de 10/09 já venceu, e faltam as de outubro e novembro.
    const { deleted } = await press(panel, first, 'delete_remaining_installments');

    assert.deepEqual([deleted.count, deleted.cents, deleted.description, deleted.date], [2, 30000, 'Sofá', '2026-10-10']);
    assert.deepEqual(await months(), [1, 2]);

    const none = await panel.delete(`/expenses/${first.id}?installments=remaining`);

    assert.deepEqual([none.changed, none.result, none.deleted], [false, 'already_done', null]);
    assert.deepEqual((({ changed, expense }) => [changed, expense.plan.items.length])(await press(panel, deleted, 'restore_expense')), [true, 4]);
    await press(panel, first, 'delete_expense');
    assert.deepEqual((await panel.get(`/expenses/${first.plan.items[1].id}`)).expense.plan.items.map(({ number }) => number), [2, 3, 4]);
    await panel.delete(`/expenses/${first.plan.items[1].id}?installments=all`);
    await panel.get(`/expenses/${first.plan.items[1].id}`, { status: 404 });
    assert.deepEqual((await panel.get('/expenses/deleted')).items.map(({ count }) => count).sort(), [1, 3]);

    const simple = await create(panel, { amountCents: 100, description: 'Café' });

    assert.deepEqual((await panel.delete(`/expenses/${simple.id}?installments=all`, { status: 400 })).error.fields, { installments: 'not_allowed' });
  });
});

test('corrigir: valor, nome, dia e pagamento; em outro mês o gasto muda de lista com o mesmo id, e "desfazer" traz de volta', async () => {
  await world(async ({ ana: panel, say, userValue }) => {
    await say(ana, 'gastei 50 na padaria');

    const [{ id }] = (await panel.get('/expenses')).items;
    const fixed = (await panel.patch(`/expenses/${id}`, { amountCents: 5500, description: 'Padaria do João', payment: { method: 'debit' } })).expense;

    assert.deepEqual([fixed.id, fixed.cents, fixed.description, fixed.paymentMethod], [id, 5500, 'Padaria do João', 'debit']);
    assert.match(await say(ana, 'quanto gastei esse mês?'), /55,00/);

    const before = monthOf(userValue, ana, '2026_8')[0];
    const moved = (await panel.patch(`/expenses/${id}`, { amountCents: 6000, date: '2026-07-02' })).expense;

    assert.deepEqual([moved.id, moved.cents, moved.date], [id, 6000, '2026-07-02']);
    assert.deepEqual(monthOf(userValue, ana, '2026_8'), []);
    assert.deepEqual(monthOf(userValue, ana, '2026_6'), [{ ...before, date: '2026-07-02', value: 60 }], 'o gasto muda de mês com tudo o que já tinha');
    assert.match(await say(ana, 'desfazer'), /Padaria do João\* voltou para o dia 25\/09/);
    assert.deepEqual([monthOf(userValue, ana, '2026_8'), monthOf(userValue, ana, '2026_6')], [[before], []]);
    assert.equal((await panel.get(`/expenses/${id}`)).expense.cents, 5500);

    // Nada mudou, ou nada veio no pedido.
    assert.equal((await panel.patch(`/expenses/${id}`, { amountCents: 5500, payment: { method: 'debit' } })).changed, false);
    assert.deepEqual((await panel.patch(`/expenses/${id}`, {}, { status: 400 })).error.fields, { body: 'required' });
    assert.deepEqual((await panel.patch(`/expenses/${id}`, { date: '2026-12-01' }, { status: 400 })).error.fields, { date: 'too_big' });
    assert.equal((await panel.patch(`/expenses/${id}`, { description: 'Fatura Nubank' }, { status: 409 })).error.code, 'card_bill');
  });
});

test('corrigir: no que veio do banco só a categoria muda, e dá para apagar o que não existe', async () => {
  const seed = friendsSeed();

  seed.grupos.SALVAMONEY.usuarios[ana.tag].gastos = {
    '2026_8': { b1: { bancoId: 'm1', cat: 'Outros', createdAt: '2026-09-20T12:00:00.000Z', date: '2026-09-20', desc: 'PAG*LOJA 22', origem: 'banco', user: ana.tag, value: 80 } },
  };
  await world(async ({ ana: panel }) => {
    const { items: [expense] } = await panel.get('/expenses');

    assert.deepEqual(expense.editable, ['category']);
    assert.equal((await panel.patch(`/expenses/${expense.id}`, { amountCents: 100 }, { status: 409 })).error.code, 'expense_imported');
    assert.equal((await panel.patch(`/expenses/${expense.id}`, { category: 'Lazer' })).expense.category, 'Lazer');
    assert.equal((await press(panel, expense, 'delete_expense')).changed, true);
  }, { harness: { seed } });
});

test('conta dividida: o gasto leva à cobrança ou à divisão, não muda de valor nem sai sozinho, e volta a ser livre depois', async () => {
  await world(async ({ ana: panel, bia: stranger, carlos: friend, say }) => {
    await say(ana, 'dividir 100 do mercado no pix com Carlos', 'sim');
    await say(ana, 'sim');
    await say(carlos, 'aceito');

    const { items: [payer] } = await panel.get('/expenses');
    const { items: [debtor] } = await friend.get('/expenses');

    assert.deepEqual([payer.cents, payer.billCents, payer.resource.kind, payer.editable, actionsOf(payer)], [5000, 10000, 'split', ['category'], ['edit_expense']]);
    assert.deepEqual([debtor.pending, debtor.resource.kind, debtor.editable, actionsOf(debtor)], [true, 'charge', ['category'], ['edit_expense']]);
    assert.equal((await panel.get(payer.resource.path)).split.id, payer.resource.id);
    assert.equal((await friend.get(debtor.resource.path)).charge.id, debtor.resource.id);
    await stranger.get(payer.resource.path, { status: 404 });

    for (const [who, { id }] of [[panel, payer], [friend, debtor]]) {
      assert.equal((await who.patch(`/expenses/${id}`, { amountCents: 100 }, { status: 409 })).error.code, 'expense_shared');
      assert.equal((await who.delete(`/expenses/${id}`, { status: 409 })).expense.id, id);
      assert.equal((await who.patch(`/expenses/${id}`, { category: 'Lazer' })).expense.category, 'Lazer');
    }

    await panel.post(`/splits/${payer.resource.id}/cancel`);

    const free = (await panel.get(`/expenses/${payer.id}`)).expense;

    assert.deepEqual([free.cents, free.editable.length, actionsOf(free)], [10000, 5, ['edit_expense', 'delete_expense']], 'a compra voltou inteira para quem pagou');
    assert.equal((await panel.patch(`/expenses/${payer.id}`, { amountCents: 9000 })).expense.cents, 9000);
    assert.equal((await press(panel, free, 'delete_expense')).changed, true);
  });
});

test('apagar e recuperar: pelo painel ou pelo WhatsApp, o gasto fica 30 dias guardado e volta como estava', async () => {
  await world(async ({ ana: panel, clock, say, service, userValue }) => {
    await say(ana, 'gastei 80 no cinema');

    const before = userValue(ana, 'gastos/2026_8');
    const [{ id }] = (await panel.get('/expenses')).items;

    // Pelo WhatsApp.
    assert.match(await say(ana, 'apagar último gasto'), /cinema/i);

    const { items: [gone], nextCursor } = await panel.get('/expenses/deleted');

    assert.deepEqual([gone.id, gone.cents, gone.count, gone.restoreUntil, nextCursor], [id, 8000, 1, '2026-10-25T15:00:00.000Z', null]);
    assert.equal((await panel.get('/expenses')).totalCents, 0);

    const back = await press(panel, gone, 'restore_expense');

    assert.deepEqual([back.changed, back.result, back.expense.id], [true, 'restored', id]);
    assert.deepEqual(userValue(ana, 'gastos/2026_8'), before);
    assert.deepEqual((await panel.get('/expenses/deleted')).items, []);
    assert.deepEqual((({ changed, result }) => [changed, result])(await panel.post(`/expenses/${id}/restore`)), [false, 'already_done']);

    // Pelo painel, com o segundo toque. "Desfazer" no WhatsApp também traz de volta, e tira da lista dos apagados.
    const first = await panel.delete(`/expenses/${id}`);
    const twice = await panel.delete(`/expenses/${id}`);

    assert.deepEqual([first.changed, twice.changed, twice.result, twice.deleted], [true, false, 'already_done', first.deleted]);
    assert.match(await say(ana, 'desfazer'), /Trouxe de volta o gasto \*cinema\*/i);
    assert.deepEqual([userValue(ana, 'gastos/2026_8'), (await panel.get('/expenses/deleted')).items], [before, []]);

    // Voltou por "desfazer" depois de apagado no WhatsApp e mudou de mês: já existe, então não há o que recuperar.
    await say(ana, 'apagar último gasto');
    await say(ana, 'desfazer');
    await panel.patch(`/expenses/${id}`, { date: '2026-08-10' });
    assert.deepEqual((await panel.get('/expenses/deleted')).items, []);
    assert.equal((await panel.post(`/expenses/${id}/restore`)).changed, false);
    assert.deepEqual([monthOf(userValue, ana, '2026_8').length, monthOf(userValue, ana, '2026_7').length], [0, 1]);

    // Depois do prazo, não aparece nem volta, e a limpeza de todo dia apaga de verdade.
    await panel.delete(`/expenses/${id}`);
    later(clock, 29);
    assert.equal((await panel.get('/expenses/deleted')).items.length, 1);
    assert.equal(await service.platform.expenses.purgeDeleted(), 0);
    later(clock, 2);
    assert.deepEqual((await panel.get('/expenses/deleted')).items, []);
    await panel.post(`/expenses/${id}/restore`, {}, { status: 404 });
    assert.equal(await service.platform.expenses.purgeDeleted(), 1);
    assert.doesNotMatch(JSON.stringify(userValue(ana, 'gastosApagados') ?? null), /cinema/i);
  });
});

test('cada pessoa só mexe no que é dela, e sem amigos ligados os gastos continuam funcionando', async () => {
  await world(async ({ ana: panel, carlos: other, userValue }) => {
    const mine = await create(panel, { amountCents: 7000, description: 'Livro' });
    const before = userValue(ana, 'gastos');

    await other.get(`/expenses/${mine.id}`, { status: 404 });
    await other.patch(`/expenses/${mine.id}`, { amountCents: 1 }, { status: 404 });
    await other.delete(`/expenses/${mine.id}`, { status: 404 });
    assert.deepEqual(userValue(ana, 'gastos'), before);
    await panel.delete(`/expenses/${mine.id}`);
    await other.post(`/expenses/${mine.id}/restore`, {}, { status: 404 });
    assert.deepEqual((await other.get('/expenses/deleted')).items, []);
  });
  await world(async ({ ana: panel }) => {
    const made = await create(panel, { amountCents: 7000, description: 'Livro' });

    assert.equal((await panel.patch(`/expenses/${made.id}`, { amountCents: 6500 })).expense.cents, 6500);
    assert.equal((await panel.get('/cards')).items.length, 2);
    await panel.get('/friends', { status: 404 });
  }, { features: { friends: false, splits: false }, users: { ana } });
});

test('o painel aberto em outro aparelho fica sabendo na hora do que foi criado, corrigido e apagado', async () => {
  await world(async ({ ana: panel, call }) => {
    const sync = async (cursor) => (await call(`/sync${cursor ? `?cursor=${cursor}` : ''}`, { token: panel.token })).json;
    let { cursor } = await sync();
    const news = async () => {
      const answer = await sync(cursor);

      ({ cursor } = answer);

      return answer.events.filter(({ area }) => area !== 'dashboard').map(({ area, months }) => [area, months]);
    };
    const { id } = await create(panel, { amountCents: 7000, date: '2026-08-02', description: 'Livro' });

    assert.deepEqual(await news(), [['expenses', ['2026-08']]]);
    await panel.patch(`/expenses/${id}`, { date: '2026-09-02' });
    assert.deepEqual(await news(), [['expenses', ['2026-08', '2026-09']]]);
    await panel.delete(`/expenses/${id}`);
    assert.deepEqual(await news(), [['expenses', ['2026-09']]]);
    await panel.post(`/expenses/${id}/restore`);
    assert.deepEqual(await news(), [['expenses', ['2026-09']]]);
  });
});
