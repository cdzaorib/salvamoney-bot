'use strict';

const { computeShares } = require('../../bot/split-parser');
const { MAX_RULES } = require('../../social/recurring-splits');
const { MAX_INSTALLMENTS, MAX_PEOPLE, settleDraft } = require('../../social/splits');
const { checkPromise, newestFirst } = require('./charge-routes');
const { ApiError, PAGE, idempotencyKey, is, paginate, read, readChanges, readQuery } = require('./kit');
const { problemOf } = require('./problems');
const { PUBLIC_ID } = require('./public-ids');
const { draftJson, recurringJson, splitJson } = require('./split-json');

// Dividir uma conta, cobrar alguém, anotar uma dívida e as divisões de todo mês. As contas são feitas aqui, pelas mesmas
// regras da conversa: o painel mostra a prévia que recebeu e não calcula nada.
const MAX_DESCRIPTION = 60;
const FARTHEST_REPEAT_MONTHS = 12;
const METHOD = { card: 'cartao', debit: 'debito', pix: 'pix' };
const SHARE = { amountCents: is.cents(), percent: is.percent() };
const personId = is.token({ pattern: PUBLIC_ID, required: true });
const description = is.text({ label: true, max: MAX_DESCRIPTION });
const people = (shape) => is.list({ max: MAX_PEOPLE, min: 1, of: is.object({ required: true, shape: { personId, ...shape } }), required: true });
const repeat = is.object({ shape: { dayOfMonth: is.integer({ max: 31, min: 1, required: true }), from: is.month() } });
const SPLIT = {
  date: is.day(),
  description,
  // Um gasto que já está anotado: o valor, o dia e o cartão são os dele, e ele passa a contar só a parte da pessoa.
  expense: is.object({ shape: { id: is.token({ pattern: PUBLIC_ID, required: true }), month: is.month({ required: true }) } }),
  includeMe: is.bool({ fallback: true }),
  installmentMode: is.oneOf({ fallback: 'per_installment', values: ['per_installment', 'total'] }),
  installments: is.integer({ max: MAX_INSTALLMENTS, min: 1 }),
  myShare: is.object({ shape: SHARE }),
  // Pessoas da conta que não estão no aplicativo: a parte delas fica com quem pagou.
  outsiders: is.integer({ fallback: 0, max: MAX_PEOPLE }),
  participants: people(SHARE),
  payment: is.object({ shape: { cardId: is.text({ max: 100 }), method: is.oneOf({ required: true, values: Object.keys(METHOD) }) } }),
  repeat,
  totalCents: is.cents(),
};

function registerSplitRoutes({ bills, cardsOf, once, route, todayIso }) {
  const { charges, recurring, source, splits } = bills;
  const wrong = (fields) => new ApiError(400, 'invalid_fields', { fields });

  // ─── CARTÕES ──────────────────────────────────────────────
  route('get', '/cards', async ({ me }) => ({
    items: (await cardsOf(me.tag)).map(({ apelido, diaFechamento, diaVencimento, id, padrao }) => ({ id, name: apelido, closingDay: diaFechamento || null, dueDay: diaVencimento || null, isDefault: Boolean(padrao) })),
  }));

  // ─── LER O PEDIDO ─────────────────────────────────────────
  // De quem são os identificadores. Só vale quem é amigo agora: não se cobra ninguém de fora.
  function friendsIn(world, participants) {
    const problems = {};
    const seen = new Set();
    const found = participants.map((participant, index) => {
      const friend = world.friends.find(({ tag }) => world.ids.person(world.me.tag, tag) === participant.personId);

      if (!friend || seen.has(participant.personId)) {
        problems[`participants[${index}].personId`] = friend ? 'duplicate' : 'not_found';
      }

      if (participant.amountCents && participant.percent) {
        problems[`participants[${index}].percent`] = 'only_one';
      }

      seen.add(participant.personId);

      return { friend, participant };
    });

    if (Object.keys(problems).length) {
      throw wrong(problems);
    }

    const strangers = found.filter(({ friend }) => friend.estado !== 'ativa');

    if (strangers.length) {
      throw new ApiError(409, 'not_friends', { people: strangers.map(({ friend }) => world.personOf(friend.tag)) });
    }

    return found.map(({ friend, participant }) => ({ apelido: world.personOf(friend.tag).name, participant, tag: friend.tag }));
  }

  function checkRepeat({ from }, { hasExpense, isParceled }) {
    if (isParceled) {
      throw wrong({ repeat: 'not_allowed' });
    }

    if (from) {
      const current = todayIso().slice(0, 7);
      const farthest = new Date(Date.UTC(Number(current.slice(0, 4)), Number(current.slice(5)) - 1 + FARTHEST_REPEAT_MONTHS, 1)).toISOString().slice(0, 7);

      if (hasExpense || from < current || from > farthest) {
        throw wrong({ 'repeat.from': hasExpense ? 'not_allowed' : from < current ? 'too_small' : 'too_big' });
      }
    }
  }

  const checkDate = (date) => {
    if (date && date > todayIso()) {
      throw wrong({ date: 'too_big' });
    }

    return date || todayIso();
  };

  // O gasto escolhido, com o que ele já diz sobre a compra. O total enviado confere se ele ainda é o que a pessoa viu.
  async function boughtWith(world, input) {
    const extra = ['date', 'installments', 'payment'].filter((name) => input[name] !== null);

    if (extra.length) {
      throw wrong(Object.fromEntries(extra.map((name) => [name, 'not_allowed'])));
    }

    const { id, month } = input.expense;
    const found = await source.fromExpense(world.me.tag, { isIt: (own) => world.ids.expense(world.me.tag, own) === id, month });

    if (!found) {
      throw problemOf('expense_changed');
    }

    if (input.totalCents && input.totalCents !== found.cents) {
      throw new ApiError(409, 'changed', { totalCents: found.cents });
    }

    return {
      date: found.date, description: input.description || found.description || 'Divisão', expenseRefs: found.ref, installments: found.installments,
      payment: { cardId: found.cardId, tipo: found.cardId ? 'cartao' : Object.values(METHOD).includes(found.paymentType) ? found.paymentType : null }, totalCents: found.cents,
    };
  }

  // Uma compra nova, contada no próprio pedido.
  async function boughtNow({ me }, input) {
    const { cardId = null, method = null } = input.payment || {};
    const missing = Object.fromEntries(['description', 'totalCents'].filter((name) => !input[name]).map((name) => [name, 'required']));
    const installments = input.installments > 1 ? input.installments : null;

    if (Object.keys(missing).length) {
      throw wrong(missing);
    }

    if (cardId && (method !== 'card' || !(await cardsOf(me.tag)).some(({ id }) => id === cardId))) {
      throw wrong({ 'payment.cardId': method === 'card' ? 'not_found' : 'not_allowed' });
    }

    if (installments && method && method !== 'card') {
      throw wrong({ installments: 'not_allowed' });
    }

    return { date: checkDate(input.date), description: input.description, installments, payment: { cardId, tipo: METHOD[method] || null }, totalCents: input.totalCents };
  }

  const ruleOf = ({ amountCents, percent } = {}) => ({ ...(amountCents ? { explicitCents: amountCents } : {}), ...(percent ? { percent } : {}) });

  // O rascunho da divisão, pronto para mostrar ou para gravar.
  async function draftFrom({ req, see }) {
    const input = read(req.body, SPLIT);
    const world = await see();
    const participants = friendsIn(world, input.participants);

    if (input.myShare && (!input.includeMe || Boolean(input.myShare.amountCents) === Boolean(input.myShare.percent))) {
      throw wrong({ myShare: input.includeMe ? 'invalid' : 'not_allowed' });
    }

    const purchase = await (input.expense ? boughtWith : boughtNow)(world, input);
    const { error, fixedSum, ...shares } = computeShares({
      includePayer: input.includeMe,
      outsiders: input.outsiders,
      own: input.myShare ? ruleOf(input.myShare) : null,
      people: participants.map(({ apelido, participant, tag }) => ({ apelido, tag, ...ruleOf(participant) })),
      totalCents: purchase.totalCents,
    });

    if (error) {
      throw new ApiError(422, 'invalid_shares', { reason: error, ...(fixedSum === undefined ? {} : { sumCents: fixedSum, totalCents: purchase.totalCents }) });
    }

    const { draft, small } = settleDraft({
      ...purchase,
      includePayer: shares.includePayer,
      installmentMode: input.installmentMode === 'total' ? 'total' : 'parcela',
      kind: 'split',
      outsiders: shares.outsiders,
      outsidersCents: shares.outsidersCents,
      participants: participants.map(({ apelido, tag }) => ({ apelido, cents: shares.participants.find((person) => person.tag === tag).cents, tag })),
      payerCents: shares.payerCents,
    });

    if (small) {
      throw new ApiError(422, 'invalid_shares', { person: world.personOf(small.tag), reason: 'installment_too_small' });
    }

    if (input.repeat) {
      checkRepeat(input.repeat, { hasExpense: Boolean(input.expense), isParceled: Boolean(draft.installments) });
    }

    return { draft, repeats: input.repeat, world };
  }

  // ─── DIVIDIR ──────────────────────────────────────────────
  const firstDateOf = (repeats, draft) => (repeats ? recurring.firstAfter({ day: repeats.dayOfMonth, from: repeats.from }, draft.date) : null);

  // Como ficaria. Nada é gravado nem enviado. `sameAs` é a mesma conta, já enviada: quase sempre um pedido repetido.
  route('post', '/splits/preview', async (context) => {
    const { draft, repeats, world } = await draftFrom(context);
    const twin = await splits.sameSplit(context.me, draft);

    return {
      preview: {
        ...draftJson(world, draft),
        repeat: repeats ? { ...repeats, nextDate: firstDateOf(repeats, draft) } : null,
        sameAs: twin ? { createdAt: twin.at, splitId: twin.splitId ? world.ids.split(twin.splitId) : null } : null,
      },
    };
  });

  // Grava, avisa e, se for o caso, combina a repetição. O código interno sai da chave de repetição do pedido: enviar o
  // mesmo pedido de novo encontra o que já foi criado, mesmo depois de um reinício.
  async function create({ me, req, see }, { draft, name, repeats }) {
    const world = await see();
    const id = world.ids.internal(name, me.tag, idempotencyKey(req, { required: true }));

    if (repeats && !(await recurring.get(me.tag, `rec_${id}`)) && (await recurring.list(me.tag)).length >= MAX_RULES) {
      throw problemOf('limit');
    }

    const { repeated, result } = await once(req, { required: true, route: name, tag: me.tag }, async () => {
      const answer = repeats?.from ? { code: 'scheduled' } : await splits.create(me, { ...draft, id });

      if (!['created', 'created_before', 'scheduled'].includes(answer.code)) {
        throw answer.code === 'not_friends' ? new ApiError(409, 'not_friends', { people: answer.people.map(({ apelido, tag }) => world.personOf(tag, apelido)) }) : problemOf(answer.code);
      }

      if (repeats) {
        await recurring.create(me, { day: repeats.dayOfMonth, draft: { ...draft, id }, from: repeats.from });
      }

      return answer;
    });

    return { after: await see(), changed: !repeated && result.code !== 'created_before', id, notified: result?.notified ?? null, rule: await recurring.get(me.tag, `rec_${id}`) };
  }

  route('post', '/splits', async (context) => {
    const { draft, repeats } = await draftFrom(context);
    const { after, changed, id, notified, rule } = await create(context, { draft, name: 'splits', repeats });
    const split = await splits.get(context.me, id);

    context.res.status(changed ? 201 : 200);

    return {
      changed, result: !changed ? 'already_done' : split ? 'created' : 'scheduled', notified,
      split: split ? splitJson(after, split, { detail: true }) : null, recurring: rule ? recurringJson(after, rule) : null,
    };
  }, { limit: 'create' });

  route('get', '/splits', async ({ me, req, see }) => {
    const { personId: person, ...page } = readQuery(req, { ...PAGE, from: is.day(), personId: is.token({ pattern: PUBLIC_ID }), to: is.day() });
    const world = await see();
    const tag = person ? world.tagOf(person) : null;
    const items = (await splits.list(me))
      .filter(({ data, participantes = {} }) => (!page.from || data >= page.from) && (!page.to || data <= page.to) && (!tag || Object.hasOwn(participantes, tag)))
      .map((split) => splitJson(world, split));

    return newestFirst(items, page);
  });

  async function splitBy({ me, params, see }) {
    const world = await see();
    const split = (await splits.list(me)).find(({ id }) => world.ids.split(id) === params.id);

    if (!split) {
      throw new ApiError(404, 'not_found');
    }

    return { split, world };
  }

  route('get', '/splits/:id', async (context) => {
    const { split, world } = await splitBy(context);

    return { split: splitJson(world, split, { detail: true }) };
  });

  // Desistir da conta inteira: ninguém mais deve nada dela. O que já foi pago continua valendo e no histórico.
  route('post', '/splits/:id/cancel', async (context) => {
    const { me, params, req } = context;
    const { split } = await splitBy(context);
    const { repeated, result } = await once(req, { route: `splits/${params.id}/cancel`, tag: me.tag }, async () => {
      const answers = await charges.cancelEach(me, split.requests);
      const told = answers.map(({ notified }) => notified).filter((notified) => notified !== undefined);

      // Todo mundo já pagou: não há o que cancelar.
      if (answers.length && answers.every(({ code }) => code === 'paid_before')) {
        throw problemOf('paid_before');
      }

      return { changed: answers.some(({ code }) => ['absorbed', 'cancelled_now'].includes(code)), notified: told.length ? told.every(Boolean) : null };
    });
    const { split: after, world } = await splitBy(context);
    const changed = !repeated && result.changed;

    return { changed, result: changed ? 'cancelled' : 'already_cancelled', notified: result?.notified ?? null, split: splitJson(world, after, { detail: true }) };
  });

  // ─── COBRAR E ANOTAR UMA DÍVIDA ───────────────────────────
  // Uma cobrança sem conta dividida: "me deve 40 do Uber". Nada entra nos gastos de quem cobra.
  route('post', '/charges', async (context) => {
    const input = read(context.req.body, { date: is.day(), description: is.text({ label: true, max: MAX_DESCRIPTION, required: true }), participants: people({ amountCents: is.cents({ required: true }) }), repeat });
    const participants = friendsIn(await context.see(), input.participants);
    const { draft } = settleDraft({
      date: checkDate(input.date), description: input.description, includePayer: true, kind: 'charge', payerCents: null, payment: {}, totalCents: null,
      participants: participants.map(({ apelido, participant, tag }) => ({ apelido, cents: participant.amountCents, tag })),
    });

    if (input.repeat) {
      checkRepeat(input.repeat, { hasExpense: false, isParceled: false });
    }

    const { after, changed, id, notified, rule } = await create(context, { draft, name: 'charges', repeats: input.repeat });
    const created = participants.map(({ tag }) => after.requestBy(`${id}_${tag}`)).filter(Boolean);

    context.res.status(changed ? 201 : 200);

    return {
      changed, result: !changed ? 'already_done' : created.length ? 'created' : 'scheduled', notified,
      charges: created.map(({ charges }) => after.chargeJson(charges)), recurring: rule ? recurringJson(after, rule) : null,
    };
  }, { limit: 'create' });

  // O contrário: a pessoa anota que deve. Quem vai receber fica sabendo, e a dívida já nasce aceita.
  route('post', '/debts', async ({ me, req, res, see }) => {
    const input = read(req.body, {
      amountCents: is.cents({ required: true }), date: is.day(), description: is.text({ label: true, max: MAX_DESCRIPTION, required: true }), personId, promisedDate: is.day(),
    });
    const world = await see();
    const to = world.tagOf(input.personId);

    checkPromise(world, input.promisedDate, 'promisedDate');

    const id = world.ids.internal('debts', me.tag, idempotencyKey(req, { required: true }));
    const { repeated, result } = await once(req, { required: true, route: 'debts', tag: me.tag }, async () => {
      const answer = await splits.declareDebt(me, { cents: input.amountCents, date: checkDate(input.date), description: input.description, id, promised: input.promisedDate, to });

      if (!['created', 'created_before'].includes(answer.code)) {
        throw answer.code === 'not_friends' ? new ApiError(409, 'not_friends', { people: [world.personOf(to)] }) : problemOf(answer.code);
      }

      return answer;
    });
    const after = await see();
    const changed = !repeated && result.code === 'created';

    res.status(changed ? 201 : 200);

    return { changed, result: changed ? 'created' : 'already_done', notified: result?.notified ?? null, charge: after.chargeJson(after.requestBy(`${id}_${me.tag}`).charges, { detail: true }) };
  }, { limit: 'create' });

  // ─── AS DIVISÕES DE TODO MÊS ──────────────────────────────
  async function ruleBy({ me, params, see }) {
    const world = await see();
    const rule = (await recurring.list(me.tag)).find(({ id }) => world.ids.recurring(id) === params.id);

    if (!rule) {
      throw new ApiError(404, 'not_found');
    }

    return { rule, world };
  }

  route('get', '/recurring-splits', async ({ me, req, see }) => {
    const { cursor, limit } = readQuery(req, PAGE);
    const world = await see();

    return paginate((await recurring.list(me.tag)).map((rule) => recurringJson(world, rule)), { cursor, keyOf: ({ id, nextDate }) => [nextDate, id], limit });
  });

  route('get', '/recurring-splits/:id', async (context) => {
    const { rule, world } = await ruleBy(context);

    return { recurring: recurringJson(world, rule) };
  });

  // Muda o dia ou o total das próximas: cada parte acompanha o total. O que já foi enviado não muda.
  route('patch', '/recurring-splits/:id', async (context) => {
    const { me, req } = context;
    const { dayOfMonth, totalCents } = readChanges(req, { dayOfMonth: is.integer({ max: 31, min: 1 }), totalCents: is.cents() });
    const { rule, world } = await ruleBy(context);
    const { code, rule: changed } = await recurring.change(me, rule.id, { day: dayOfMonth, totalCents });

    if (code !== 'changed') {
      throw problemOf(code);
    }

    return { changed: true, result: 'changed', notified: null, recurring: recurringJson(world, changed) };
  });

  route('delete', '/recurring-splits/:id', async (context) => {
    const { rule } = await ruleBy(context);
    const { code } = await recurring.stop(context.me, rule.id);

    if (code !== 'stopped') {
      throw problemOf(code);
    }

    return { changed: true, result: 'stopped', notified: null };
  });

  // O mês que a pessoa viu. Um mês que já passou da vez foi enviado ou pulado: não há nada para repetir.
  function isTurnOf(rule, month) {
    if (month > rule.month || (month === rule.month && !rule.isDue)) {
      throw problemOf('not_due');
    }

    return month === rule.month;
  }

  route('post', '/recurring-splits/:id/send', async (context) => {
    const { me, req, see } = context;
    const { month, totalCents } = read(req.body, { month: is.month({ required: true }), totalCents: is.cents({ required: true }) });
    const { rule, world } = await ruleBy(context);

    if (!isTurnOf(rule, month)) {
      return { changed: false, result: 'already_done', notified: null, split: null, charges: [], recurring: recurringJson(world, rule) };
    }

    const { code, notified = null, people: strangers = [], reused = false } = await recurring.send(me, rule.id, { totalCents });

    if (!['created', 'created_before'].includes(code)) {
      throw code === 'not_friends' ? new ApiError(409, 'not_friends', { people: strangers.map(({ apelido, tag }) => world.personOf(tag, apelido)) }) : problemOf(code);
    }

    const after = await see();
    const id = `${rule.id}_${rule.month.replace('-', '')}`;
    const split = await splits.get(me, id);
    const next = await recurring.get(me.tag, rule.id);

    return {
      changed: code === 'created', result: 'sent', notified,
      // Verdade quando a conta deste mês já estava anotada nos gastos: ela foi aproveitada, e não entrou de novo.
      expenseReused: reused,
      split: split ? splitJson(after, split, { detail: true }) : null,
      charges: rule.modelo.participants.map(({ tag }) => after.requestBy(`${id}_${tag}`)).filter(Boolean).map(({ charges }) => after.chargeJson(charges)),
      recurring: next ? recurringJson(after, next) : null,
    };
  }, { limit: 'create' });

  route('post', '/recurring-splits/:id/skip', async (context) => {
    const { month } = read(context.req.body, { month: is.month({ required: true }) });
    const { rule, world } = await ruleBy(context);

    if (!isTurnOf(rule, month)) {
      return { changed: false, result: 'already_done', notified: null, recurring: recurringJson(world, rule) };
    }

    const { changed, code, rule: next } = await recurring.skip(context.me, rule.id);

    if (code !== 'skipped') {
      throw problemOf(code);
    }

    return { changed, result: changed ? 'skipped' : 'already_done', notified: null, recurring: recurringJson(world, next) };
  });
}

module.exports = { registerSplitRoutes };
