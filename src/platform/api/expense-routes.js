'use strict';

const { createExpenseReader } = require('../expense-view');
const { METHOD, createExpenseJson } = require('./expense-json');
const { ApiError, PAGE, idempotencyKey, is, paginate, read, readChanges, readQuery } = require('./kit');
const { problemOf } = require('./problems');

// Os gastos da pessoa: ver, criar, corrigir, apagar e recuperar. As regras são as da conversa (src/bot/expense-desk.js):
// aqui só se lê o pedido e se escreve a resposta.
const MAX_INSTALLMENTS = 60;
const FIELDS = {
  amountCents: is.cents(),
  category: is.text({ max: 40 }),
  date: is.day(),
  // Pode ir parar no nome de uma conta dividida, que outra pessoa lê: um nome, sem endereço de site.
  description: is.text({ label: true, max: 100 }),
  payment: is.object({ shape: { cardId: is.text({ max: 100 }), method: is.oneOf({ required: true, values: Object.keys(METHOD) }) } }),
};
const NEW = { ...FIELDS, amountCents: is.cents({ required: true }), description: is.text({ label: true, max: 100, required: true }), installments: is.integer({ fallback: 1, max: MAX_INSTALLMENTS, min: 1 }) };

function registerExpenseRoutes({ cardsOf, categoriesOf, currentMonth, expenses, listExpenses, now, once, publicIds, route, todayIso }) {
  const wrong = (fields) => new ApiError(400, 'invalid_fields', { fields });
  const reader = createExpenseReader({ currentMonth, listExpenses, now, publicIds });
  const jsonFor = ({ ids, me }) => createExpenseJson({ ids, tag: me.tag, today: todayIso() });
  const isIt = ({ ids, me, params }) => ({ id }) => ids.expense(me.tag, id) === params.id;

  // Os cartões cadastrados, para dizer com qual a compra foi feita.
  route('get', '/cards', async ({ me }) => ({
    items: (await cardsOf(me.tag)).map(({ apelido, diaFechamento, diaVencimento, id, padrao }) => ({ id, name: apelido, closingDay: diaFechamento || null, dueDay: diaVencimento || null, isDefault: Boolean(padrao) })),
  }));

  // As prontas e as que a pessoa criou. O nome é o que vai em `category`.
  route('get', '/categories', async ({ session }) => ({ items: await categoriesOf(session) }));

  // ─── LER O PEDIDO ─────────────────────────────────────────
  // O que o pedido diz, na língua das regras. Só o que veio: o resto fica null.
  async function wantedFrom({ me, session }, { amountCents, category, date, description, payment }) {
    const problems = {};
    const known = category && (await categoriesOf(session)).find(({ name }) => name.toLowerCase() === category.toLowerCase());

    if (category && !known) {
      problems.category = 'not_found';
    }

    if (payment?.cardId && (payment.method !== 'card' || !(await cardsOf(me.tag)).some(({ id }) => id === payment.cardId))) {
      problems['payment.cardId'] = payment.method === 'card' ? 'not_found' : 'not_allowed';
    }

    if (Object.keys(problems).length) {
      throw wrong(problems);
    }

    return { category: known?.name || null, cents: amountCents, date, description, payment: payment && { cardId: payment.cardId, method: METHOD[payment.method] } };
  }

  // O que as regras não deixaram fazer, com o gasto como ele está agora.
  const FIELD_PROBLEMS = { future: { date: 'too_big' }, not_installments: { installments: 'not_allowed' } };

  function answered(context, answer) {
    if (FIELD_PROBLEMS[answer.code]) {
      throw wrong(FIELD_PROBLEMS[answer.code]);
    }

    if (answer.code) {
      throw problemOf(answer.code, answer.view ? { expense: jsonFor(context).detail(answer.view) } : {});
    }

    return answer;
  }

  // ─── VER ──────────────────────────────────────────────────
  route('get', '/expenses', async (context) => {
    const { month } = readQuery(context.req, { month: is.month() });
    const { me, session } = context;
    const [billOf, json] = [await expenses.billsOf(me.tag), jsonFor(context)];

    return await reader.month({ session, tag: me.tag }, month || '', (expense) => json.expenseJson(expense, billOf(expense)));
  });

  // O que foi apagado e ainda dá para recuperar, aqui ou pelo WhatsApp.
  route('get', '/expenses/deleted', async (context) => {
    const page = readQuery(context.req, PAGE);
    const { items, nextCursor } = paginate((await expenses.listDeleted(context.session)).map(jsonFor(context).deleted), { ...page, descending: true, keyOf: ({ deletedAt, id }) => [deletedAt, id] });

    return { items, nextCursor };
  });

  route('get', '/expenses/:id', async (context) => {
    const view = await expenses.get(context.session, isIt(context));

    if (!view) {
      throw problemOf('not_found');
    }

    return { expense: jsonFor(context).detail(view) };
  });

  // ─── CRIAR ────────────────────────────────────────────────
  route('post', '/expenses', async (context) => {
    const { ids, me, req, res, session } = context;
    const { installments, ...input } = read(req.body, NEW);
    const wanted = await wantedFrom(context, input);

    if (installments > 1 && (input.amountCents < installments || (input.payment && input.payment.method !== 'card'))) {
      throw wrong(input.amountCents < installments ? { amountCents: 'too_small' } : { installments: 'not_allowed' });
    }

    // O código interno sai da chave de repetição: o mesmo pedido, de novo, encontra o gasto que já foi criado.
    const id = ids.internal('expenses', me.tag, idempotencyKey(req, { required: true }));
    let notes = [];
    const { repeated, result } = await once(req, { required: true, route: 'expenses', tag: me.tag }, async () => {
      const answer = answered(context, await expenses.create(session, { ...wanted, id, installments }));

      ({ notes } = answer);

      return { changed: answer.changed };
    });
    const changed = !repeated && result.changed;
    const view = await expenses.get(session, expenses.isFrom(id));

    res.status(changed ? 201 : 200);

    return { changed, result: changed ? 'created' : 'already_done', notified: null, expense: view && jsonFor(context).detail(view), notes: notes.map((note) => note.replace(/\*/g, '')) };
  }, { limit: 'expenses' });

  // ─── CORRIGIR, APAGAR E RECUPERAR ─────────────────────────
  const outcome = (changed, result) => ({ changed, result: changed ? result : 'already_done', notified: null });

  route('patch', '/expenses/:id', async (context) => {
    const wanted = await wantedFrom(context, readChanges(context.req, FIELDS));
    const { changed, view } = answered(context, await expenses.change(context.session, isIt(context), wanted));

    return { ...outcome(changed, 'changed'), expense: jsonFor(context).detail(view) };
  }, { limit: 'expenses' });

  route('delete', '/expenses/:id', async (context) => {
    const { installments } = readQuery(context.req, { installments: is.oneOf({ fallback: 'one', values: ['all', 'one', 'remaining'] }) });
    const { batch, changed } = answered(context, await expenses.remove(context.session, isIt(context), installments));

    return { ...outcome(changed, 'deleted'), deleted: batch && jsonFor(context).deleted(batch) };
  }, { limit: 'expenses' });

  route('post', '/expenses/:id/restore', async (context) => {
    const { changed, view } = answered(context, await expenses.restore(context.session, isIt(context)));

    return { ...outcome(changed, 'restored'), expense: jsonFor(context).detail(view) };
  }, { limit: 'expenses' });
}

module.exports = { registerExpenseRoutes };
