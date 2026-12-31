'use strict';

const { inPeriod } = require('../../bot/period-text');
const { betweenFriends } = require('../../social/charge-ledger');
const { balancesOf } = require('../../social/charge-view');
const { CHARGE_STATUSES } = require('./charge-json');
const { ApiError, PAGE, is, paginate, read, readChanges, readQuery } = require('./kit');
const { problemOf, tooSoon } = require('./problems');
const { PUBLIC_ID } = require('./public-ids');

// As cobranças entre amigos: ler, responder, corrigir, lembrar e cancelar. As regras são as da conversa no WhatsApp
// (src/social/charges.js), e a outra pessoa recebe os mesmos avisos.
const MAX_REASON = 140;
const MAX_PROMISE_DAYS = 365;
const PERIOD = { dateField: is.oneOf({ fallback: 'any', values: ['any', 'created', 'due', 'purchase'] }), from: is.day(), to: is.day() };
const PER = { installment: 'parcela', total: 'total' };
const reason = is.text({ max: MAX_REASON });
const per = is.oneOf({ fallback: 'total', values: Object.keys(PER) });
const cents = is.cents();
const requiredCents = is.cents({ required: true });

// Uma data combinada para pagar: de hoje até um ano.
function checkPromise(world, date, field) {
  const days = date ? Math.round((Date.parse(date) - Date.parse(world.day)) / 86400000) : 0;

  if (days < 0 || days > MAX_PROMISE_DAYS) {
    throw new ApiError(400, 'invalid_fields', { fields: { [field]: days < 0 ? 'too_small' : 'too_big' } });
  }
}

// Os itens de um pedido de lista, na página pedida e do mais novo para o mais antigo.
const newestFirst = (items, { cursor, limit }) => paginate(items, { cursor, descending: true, keyOf: ({ createdAt, id }) => [createdAt || '', id], limit });

function registerChargeRoutes({ bills, dayOf, nowMs, once, route }) {
  const { charges } = bills;

  // ─── LER ──────────────────────────────────────────────────
  const datesOf = ({ createdAt, data, vencimento }) => ({ created: createdAt ? dayOf(createdAt) : null, due: vencimento || null, purchase: data || null });
  const isIn = ({ dateField, from, to }) => (charge) => {
    const dates = datesOf(charge);

    return (!from && !to) || inPeriod(dateField === 'any' ? Object.values(dates) : dates[dateField], { from, to });
  };

  route('get', '/charges', async ({ req, see }) => {
    const { personId, role, status, ...filters } = readQuery(req, {
      ...PAGE, ...PERIOD, personId: is.token({ pattern: PUBLIC_ID }), role: is.oneOf({ values: ['creditor', 'debtor'] }), status: is.several({ values: CHARGE_STATUSES }),
    });
    const world = await see();
    const person = personId ? world.tagOf(personId) : null;
    const items = world.requests
      .filter((request) => (!role || request.role === role) && request.charges.some(isIn(filters)) &&
        (!person || [request.charges[0].tagOrigem, request.charges[0].tagDestino].includes(person)))
      .map((request) => world.chargeJson(request.charges))
      .filter((charge) => !status || status.includes(charge.status));

    return newestFirst(items, filters);
  });

  // Quanto há em aberto. O que ninguém aceitou ainda aparece à parte: não é dívida nem dinheiro a receber.
  route('get', '/charges/summary', async ({ see }) => {
    const world = await see();
    const totals = balancesOf(world.lists, world.day);
    const json = ({ cents: amountCents, count }) => ({ amountCents, count });
    const others = [...new Set(world.requests.map(({ charges: [first] }) => (first.tagDestino === world.me.tag ? first.tagOrigem : first.tagDestino)))];

    return {
      toPay: json(totals.toPay),
      toReceive: json(totals.toReceive),
      laterToPay: json(totals.laterToPay),
      laterToReceive: json(totals.laterToReceive),
      awaitingYourAnswer: json(totals.answer.mine),
      awaitingTheirAnswer: json(totals.answer.others),
      awaitingYourConfirmation: json(totals.confirm.mine),
      awaitingTheirConfirmation: json(totals.confirm.others),
      people: others.map((tag) => {
        const between = betweenFriends({
          received: world.lists.received.filter(({ tagOrigem }) => tagOrigem === tag), sent: world.lists.sent.filter(({ tagDestino }) => tagDestino === tag),
        }, world.day);

        return {
          person: world.personOf(tag), openCharges: between.open, toPayCents: between.toPayCents, toReceiveCents: between.toReceiveCents, netCents: between.netCents,
          awaitingYouCents: between.awaitingMeCents, awaitingThemCents: between.awaitingThemCents,
        };
      }).filter(({ openCharges }) => openCharges > 0).sort((a, b) => a.person.name.localeCompare(b.person.name)),
    };
  });

  route('get', '/charges/:id', async ({ params, see }) => {
    const world = await see();

    return { charge: world.chargeJson(world.requestOf(params.id).charges, { detail: true }) };
  });

  // ─── MUDAR ────────────────────────────────────────────────
  // A cobrança como ficou. Vai também junto com um erro de estado, para a tela se corrigir sem outro pedido.
  const freshCharge = async (see, publicId) => {
    const world = await see();

    return world.chargeJson(world.requestOf(publicId).charges, { detail: true });
  };

  // Uma parcela da cobrança, pelo identificador público.
  function installmentOf(world, request, publicId) {
    const found = request.charges.find(({ id }) => world.ids.installment(id) === publicId);

    if (!found) {
      throw new ApiError(400, 'invalid_fields', { fields: { installmentId: 'not_found' } });
    }

    return found;
  }

  // O que as regras responderam vira um erro da API, com a cobrança atualizada ao lado.
  async function refusal(result, { id, see }) {
    const charge = await freshCharge(see, id);

    switch (result.code) {
      case 'too_soon': return tooSoon(result.until, nowMs(), { charge });
      case 'too_high': return problemOf('too_high', { charge, limitCents: result.limitCents ?? result.balanceCents ?? null });
      case 'below_paid': return problemOf('below_paid', { charge, paidCents: result.paidCents });
      default: return problemOf(result.code, { charge });
    }
  }

  // As respostas e correções. Em cada uma:
  //   role      quem pode
  //   body      o que o pedido leva
  //   run       a regra
  //   results   o que ela devolve quando dá certo, e o nome disso na API
  //   repeated  o que ela devolve quando já estava feito: tocar duas vezes no botão não é um erro
  const MOVES = {
    absorb: { nothing: true, results: { absorbed: 'absorbed' }, role: 'creditor', run: (me, id) => charges.absorb(me, id) },
    accept: {
      // `amountCents` é o valor que a pessoa viu. Se ele mudou enquanto ela decidia, nada é aceito.
      body: { amountCents: requiredCents, promisedDate: is.day() },
      check: (world, { promisedDate }) => checkPromise(world, promisedDate, 'promisedDate'),
      repeated: { accepted_before: 'already_accepted', paid_before: 'already_accepted', payment_waiting: 'already_accepted' },
      results: { accepted: 'accepted', adjusted: 'amount_increase_accepted', recognized: 'payment_recognized' },
      role: 'debtor',
      run: (me, id, { amountCents, promisedDate }) => charges.accept(me, id, { expected: amountCents, promised: promisedDate }),
    },
    'approve-value': {
      body: { amountCents: requiredCents },
      nothing: true,
      results: { approved: 'suggested_amount_approved' },
      role: 'creditor',
      run: (me, id, { amountCents }) => charges.approve(me, id, { expected: amountCents }),
    },
    cancel: {
      body: { installmentId: is.token({ pattern: PUBLIC_ID }) },
      repeated: { cancelled: 'already_cancelled' },
      results: { cancelled_now: 'cancelled' },
      role: 'creditor',
      run: (me, id) => charges.cancel(me, id),
    },
    contest: {
      body: { amountCents: cents, per, reason },
      repeated: { said_before: 'already_contested' },
      results: { contested: 'contested' },
      role: 'debtor',
      run: (me, id, input) => charges.contest(me, id, { cents: input.amountCents, per: PER[input.per], reason: input.reason }),
    },
    'keep-value': { nothing: true, results: { kept: 'amount_kept' }, role: 'creditor', run: (me, id) => charges.keep(me, id) },
    promise: {
      body: { date: is.day({ required: true }) },
      check: (world, { date }) => checkPromise(world, date, 'date'),
      repeated: { said_before: 'already_promised' },
      results: { promised: 'promised' },
      role: 'debtor',
      run: (me, id, { date }) => charges.promise(me, id, { accepts: false, date }),
    },
    'propose-value': {
      body: { amountCents: requiredCents, per, reason },
      repeated: { said_before: 'already_requested' },
      results: { approved: 'suggested_amount_approved', lowered: 'amount_lowered', proposed: 'amount_increase_requested', resent: 'sent_again' },
      role: 'creditor',
      run: (me, id, input) => charges.propose(me, id, { cents: input.amountCents, per: PER[input.per], reason: input.reason }),
    },
    refuse: {
      body: { reason },
      repeated: { refused_before: 'already_refused' },
      results: { kept: 'amount_increase_refused', refused: 'refused', unrecognized: 'payment_not_recognized' },
      role: 'debtor',
      run: (me, id, input) => charges.refuse(me, id, { reason: input.reason }),
    },
    remind: { results: { reminded: 'reminded' }, role: 'creditor', run: (me, id) => charges.remind(me, id) },
  };

  Object.entries(MOVES).forEach(([name, { body = {}, check = () => {}, nothing = false, repeated = {}, results, role, run }]) => route('post', `/charges/:id/${name}`, async ({ me, params, req, see }) => {
    const input = read(req.body, body);
    const world = await see();
    const request = world.requestOf(params.id);

    if (request.role !== role) {
      throw new ApiError(403, 'not_your_role');
    }

    check(world, input);

    const target = input.installmentId ? installmentOf(world, request, input.installmentId).id : request.id;
    const { result } = await once(req, { route: `charges/${params.id}/${name}`, tag: me.tag }, async () => {
      const answer = await run(me, target, input);

      if (results[answer.code] || repeated[answer.code]) {
        return answer;
      }

      // Aprovar, manter ou assumir o que não está em discussão: não há o que responder.
      throw nothing && ['accepted_before', 'awaiting_answer', 'contested', 'paid_before', 'payment_waiting', 'refused_before'].includes(answer.code)
        ? new ApiError(409, 'nothing_to_answer', { charge: await freshCharge(see, params.id) }) : await refusal(answer, { id: params.id, see });
    });

    return {
      changed: Boolean(result && results[result.code]),
      result: result ? results[result.code] || repeated[result.code] : 'already_done',
      notified: result?.notified ?? null,
      charge: await freshCharge(see, params.id),
    };
  }));

  // Calar os lembretes de uma cobrança. Ela continua nas pendências.
  [['post', true, 'muted'], ['delete', false, 'unmuted']].forEach(([method, value, result]) => route(method, '/charges/:id/mute', async ({ me, params, see }) => {
    const world = await see();
    const request = world.requestOf(params.id);

    if (request.role !== 'debtor') {
      throw new ApiError(403, 'not_your_role');
    }

    const { changed, code } = await charges.mute(me, request.id, value);

    if (code !== result) {
      throw problemOf(code);
    }

    return { changed, result, notified: null, charge: await freshCharge(see, params.id) };
  }));

  // ─── A PARTE RECUSADA ─────────────────────────────────────
  // Como ficaria a conta se a parte recusada fosse repartida entre quem ficou. `planId` muda quando qualquer valor muda.
  const planJson = (world, plan) => ({
    planId: plan.key,
    refusedCents: plan.cents,
    yourAddedCents: plan.mineCents,
    others: plan.others.map(({ addedCents, charges: list, fromCents, id, tag, toCents }) => ({
      person: world.personOf(tag, list[0].nomeDestino), chargeId: world.ids.charge(id), fromCents, toCents, addedCents,
    })),
  });

  async function sharingOf({ me, params, see }) {
    const world = await see();
    const request = world.requestOf(params.id);

    if (request.role !== 'creditor') {
      throw new ApiError(403, 'not_your_role');
    }

    return { request, world };
  }

  route('get', '/charges/:id/redistribution', async (context) => {
    const { request, world } = await sharingOf(context);
    const plan = await charges.planSharing(context.me, request.id);

    if (plan.code !== 'plan') {
      throw plan.code === 'not_found' ? new ApiError(409, 'nothing_to_answer') : problemOf(plan.code);
    }

    return { redistribution: planJson(world, plan) };
  });

  route('post', '/charges/:id/redistribute', async (context) => {
    const { me, params, req, see } = context;
    const { planId } = read(req.body, { planId: is.text({ max: 22, required: true }) });
    const { request } = await sharingOf(context);
    const { result } = await once(req, { route: `charges/${params.id}/redistribute`, tag: me.tag }, async () => {
      const answer = await charges.shareRefused(me, request.id, { key: planId });

      if (answer.code === 'shared') {
        return answer;
      }

      throw answer.code === 'not_found' ? new ApiError(409, 'nothing_to_answer', { charge: await freshCharge(see, params.id) }) : await refusal(answer, { id: params.id, see });
    });

    return { changed: Boolean(result), result: result ? 'redistributed' : 'already_done', notified: result?.notified ?? null, charge: await freshCharge(see, params.id) };
  });

  // ─── LEMBRETES ────────────────────────────────────────────
  const settingsJson = ({ before, muted, repeat }) => ({ daysBefore: before, repeatEveryDays: repeat, muted });

  route('get', '/reminder-settings', async ({ me }) => settingsJson(await charges.reminderSettings(me.tag)));

  // Zero desliga: `daysBefore` é quantos dias antes do vencimento, e `repeatEveryDays`, de quantos em quantos dias depois dele.
  route('patch', '/reminder-settings', async ({ me, req }) => {
    const { daysBefore, muted, repeatEveryDays } = readChanges(req, { daysBefore: is.integer({ max: 15 }), muted: is.bool(), repeatEveryDays: is.integer({ max: 30 }) });

    return settingsJson((await charges.setReminders(me, { before: daysBefore, muted, repeat: repeatEveryDays })).settings);
  });

  return { freshCharge, installmentOf, refusal };
}

module.exports = { PERIOD, checkPromise, newestFirst, registerChargeRoutes };
