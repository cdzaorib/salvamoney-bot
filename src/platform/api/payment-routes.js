'use strict';

const { saldoCents } = require('../../bot/charge-state');
const { toCents } = require('../../bot/finance-utils');
const { isInformed, viewRequest } = require('../../social/charge-view');
const { MAX_PARCELS } = require('../../social/payment-plans');
const { paymentsOf } = require('../../social/payments-view');
const { EXPIRES_MS } = require('../../social/settlements');
const { ApiError, PAGE, idempotencyKey, is, paginate, read, readQuery } = require('./kit');
const { problemOf } = require('./problems');
const { PUBLIC_ID } = require('./public-ids');

// Pagar, confirmar, parcelar uma dívida e juntar as contas dos dois lados. Nenhum dinheiro passa por aqui: é o registro
// do que as pessoas acertaram entre elas, e quem recebe confirma que chegou.
const FARTHEST_PLAN = { invalid_count: 'count', invalid_date: 'firstDueDate' };
const OBSTACLES = {
  awaiting_answer: 'awaiting_acceptance', closed: 'charge_closed', in_installments: 'already_in_installments', invoice_open: 'invoice_open', payment_waiting: 'payment_awaiting_confirmation', value_open: 'amount_in_discussion',
};
const SETTLEMENT_STATUS = { aceito: 'accepted', cancelado: 'cancelled', expirado: 'expired', proposto: 'proposed', recusado: 'declined' };
const id = is.token({ pattern: PUBLIC_ID });
const requiredId = is.token({ pattern: PUBLIC_ID, required: true });
const cents = is.cents();
const PLAN = { count: is.integer({ max: MAX_PARCELS, min: 2, required: true }), firstDueDate: is.day() };

function registerPaymentRoutes({ bills, dayOf, freshCharge, installmentOf, nowMs, once, refusal, route }) {
  const { charges, plans, settlements } = bills;
  const byMoment = ({ confirmedAt, id: own, reportedAt }) => [confirmedAt || reportedAt || '', own];

  // ─── PAGAMENTOS ───────────────────────────────────────────
  const paymentBy = (world, publicId) => paymentsOf(world.lists).find((payment) => world.ids.payment(payment.id) === publicId) || null;
  const paymentJson = (world, publicId) => {
    const found = paymentBy(world, publicId);

    return found ? world.paymentJson(found) : null;
  };

  route('get', '/payments', async ({ req, see }) => {
    const { cursor, direction, from, limit, personId, status, to } = readQuery(req, {
      ...PAGE, direction: is.oneOf({ values: ['made', 'received'] }), from: is.day(), personId: id, status: is.oneOf({ values: ['confirmed', 'reported'] }), to: is.day(),
    });
    const world = await see();
    const person = personId ? world.tagOf(personId) : null;
    const items = paymentsOf(world.lists).filter((payment) => (!direction || payment.direction === direction) && (!status || payment.status === status) &&
      (!person || payment.other === person) && (!from || (payment.at && dayOf(payment.at) >= from)) && (!to || (payment.at && dayOf(payment.at) <= to))).map(world.paymentJson);

    return paginate(items, { cursor, descending: true, keyOf: byMoment, limit });
  });

  route('get', '/payments/:id', async ({ params, see }) => {
    const payment = paymentJson(await see(), params.id);

    if (!payment) {
      throw new ApiError(404, 'not_found');
    }

    return { payment };
  });

  // Quem deve diz que pagou, e a outra pessoa confirma. Quem recebe anota o que já chegou, e isso já vale.
  async function register(context, { route: name, targetOf }) {
    const { me, req, see } = context;
    const key = idempotencyKey(req, { required: true });
    const world = await see();
    // O código do pagamento sai da chave do pedido: repetido, ele encontra o que já foi anotado.
    const as = `pag_${world.ids.internal('pagamento', me.tag, key)}`;
    const { amountCents, publicIds, target, targets } = targetOf(world);
    const isDebtor = targets[0].tagDestino === me.tag;

    const { repeated, result } = await once(req, { required: true, route: name, tag: me.tag }, async () => {
      const known = paymentBy(world, world.ids.payment(as));

      // Um pagamento que a outra pessoa já informou se confirma. Anotar outro por cima contaria o mesmo dinheiro duas vezes.
      if (!known && !isDebtor && targets.some(isInformed)) {
        throw problemOf('payment_waiting', { charge: await freshCharge(see, publicIds[0]) });
      }

      const answer = await (isDebtor ? charges.reportPayment : charges.confirmPayment)(me, target, { as, cents: amountCents });

      if (['paid', 'partially_paid', 'registered_before', 'reported', 'settled_alone'].includes(answer.code)) {
        return answer;
      }

      throw await refusal(answer, { id: publicIds[0], see });
    });
    const after = await see();
    const changed = !repeated && result.code !== 'registered_before';

    context.res.status(changed ? 201 : 200);

    return {
      changed,
      result: !changed ? 'already_done' : result.code === 'reported' ? 'payment_reported' : 'payment_recorded',
      notified: result?.notified ?? null,
      payment: paymentJson(after, after.ids.payment(result?.payment || as)),
      charges: publicIds.map((publicId) => after.chargeJson(after.requestOf(publicId).charges, { detail: publicIds.length === 1 })),
    };
  }

  // Uma cobrança só. Sem valor, vale o que está na vez de pagar: a parcela, ou o que falta.
  route('post', '/charges/:id/payments', async (context) => {
    const { params, req } = context;
    const { amountCents, installmentId } = read(req.body, { amountCents: cents, installmentId: id });

    return await register(context, {
      route: `charges/${params.id}/payments`,
      targetOf(world) {
        const request = world.requestOf(params.id);
        const targets = installmentId ? [installmentOf(world, request, installmentId)] : request.charges;

        return { amountCents, publicIds: [params.id], target: installmentId ? targets[0].id : request.id, targets };
      },
    });
  }, { limit: 'create' });

  // Várias cobranças de uma pessoa, de uma vez. O valor entra primeiro na que vence antes.
  route('post', '/payments', async (context) => {
    const { amountCents, chargeIds } = read(context.req.body, { amountCents: is.cents({ required: true }), chargeIds: is.list({ max: 100, min: 1, of: requiredId, required: true }) });

    return await register(context, {
      route: 'payments',
      targetOf(world) {
        const requests = [...new Set(chargeIds)].map((chargeId) => world.requestOf(chargeId));
        const sides = new Set(requests.map(({ charges: [first] }) => `${first.tagOrigem}|${first.tagDestino}`));

        if (sides.size > 1) {
          throw new ApiError(422, 'different_people');
        }

        return { amountCents, publicIds: requests.map(({ publicId }) => publicId), target: requests.map(({ id: requestId }) => requestId), targets: requests.flatMap((request) => request.charges) };
      },
    });
  }, { limit: 'create' });

  // A resposta de quem recebe. `amountCents` só vai quando chegou menos do que a outra pessoa disse.
  [['confirm', { amountCents: cents }, ['paid', 'partially_paid'], 'payment_confirmed'], ['deny', {}, ['denied'], 'payment_denied']].forEach(([answer, body, done, name]) => {
    route('post', `/payments/:id/${answer}`, async ({ me, params, req, see }) => {
      const input = read(req.body, body);
      const world = await see();
      const payment = paymentBy(world, params.id);

      if (!payment) {
        throw new ApiError(404, 'not_found');
      }

      if (payment.direction !== 'received') {
        throw new ApiError(403, 'not_your_role');
      }

      const publicIds = [...new Set(payment.parts.map(({ charge }) => world.ids.charge(viewRequest([charge], me.tag, world.day).id)))];
      const finish = async (changed, result, notified = null) => {
        const after = await see();

        return { changed, result, notified, payment: paymentJson(after, params.id), charges: publicIds.map((publicId) => after.chargeJson(after.requestOf(publicId).charges)) };
      };

      const alreadyConfirmed = async () => {
        if (answer === 'deny') {
          throw problemOf('paid_before', { charge: await freshCharge(see, publicIds[0]) });
        }

        return await finish(false, 'already_confirmed');
      };

      if (payment.status === 'confirmed') {
        return await alreadyConfirmed();
      }

      const { result } = await once(req, { route: `payments/${params.id}/${answer}`, tag: me.tag }, async () => {
        const outcome = await charges[answer === 'confirm' ? 'confirmPayment' : 'denyPayment'](me, payment.id, { cents: input.amountCents ?? null });

        // A pessoa respondeu por outro caminho enquanto este pedido chegava: não há mais nada esperando.
        if (['answered_before', 'not_found'].includes(outcome.code)) {
          if (paymentJson(await see(), params.id)?.status === 'confirmed') {
            return { code: 'answered_before' };
          }

          throw problemOf('answered_before', { charge: await freshCharge(see, publicIds[0]) });
        }

        if (!done.includes(outcome.code)) {
          throw await refusal(outcome, { id: publicIds[0], see });
        }

        return outcome;
      });

      if (result?.code === 'answered_before') {
        return await alreadyConfirmed();
      }

      return await finish(Boolean(result), result ? name : 'already_done', result?.notified ?? null);
    });
  });

  // ─── ACERTAR EM PARCELAS ──────────────────────────────────
  // Qualquer um dos dois propõe, e só vale quando o outro concorda. O valor da dívida não muda.
  const parcelsJson = (rows) => rows.map(({ cents: amountCents, date }, index) => ({ number: index + 1, dueDate: date, amountCents }));

  function planProblem({ closesOn = null, code }, charge) {
    if (FARTHEST_PLAN[code]) {
      return new ApiError(400, 'invalid_fields', { fields: { [FARTHEST_PLAN[code]]: 'invalid' } });
    }

    return OBSTACLES[code] ? new ApiError(409, 'installments_not_allowed', { charge, closingDate: closesOn, reason: OBSTACLES[code] }) : problemOf(code, { charge });
  }

  route('post', '/charges/:id/payment-plan/preview', async ({ me, params, req, see }) => {
    const { count, firstDueDate } = read(req.body, PLAN);
    const world = await see();
    const request = world.requestOf(params.id);
    const answer = await plans.preview(me, request.id, { count, first: firstDueDate });

    if (answer.code !== 'plan') {
      throw planProblem(answer, world.chargeJson(request.charges));
    }

    return { installments: parcelsJson(answer.parcels) };
  });

  // `body` é o que o pedido leva, `run` a regra, `results` o que ela devolve quando dá certo, e `repeated`, quando já estava feito.
  const PLAN_MOVES = {
    '': {
      body: PLAN,
      name: 'propose',
      repeated: { said_before: 'already_proposed' },
      results: { proposed: 'payment_plan_proposed' },
      run: (me, requestId, { count, firstDueDate }) => plans.propose(me, requestId, { count, first: firstDueDate }),
    },
    '/accept': { body: { proposalId: requiredId }, name: 'accept', results: { agreed: 'payment_plan_accepted' }, run: (me, requestId, input, isSame) => plans.answer(me, requestId, true, { isSame }) },
    '/cancel': { body: {}, name: 'cancel', results: { withdrawn: 'payment_plan_cancelled' }, run: (me, requestId) => plans.withdraw(me, requestId) },
    '/decline': { body: { proposalId: requiredId }, name: 'decline', results: { declined: 'payment_plan_declined' }, run: (me, requestId, input, isSame) => plans.answer(me, requestId, false, { isSame }) },
  };

  Object.entries(PLAN_MOVES).forEach(([path, { body, name, repeated = {}, results, run }]) => route('post', `/charges/:id/payment-plan${path}`, async ({ me, params, req, see }) => {
    const input = read(req.body, body);
    const world = await see();
    const request = world.requestOf(params.id);
    const { result } = await once(req, { route: `charges/${params.id}/payment-plan/${name}`, tag: me.tag }, async () => {
      const answer = await run(me, request.id, input, (charge) => world.proposalId(charge) === input.proposalId);

      if (!results[answer.code] && !repeated[answer.code]) {
        throw planProblem(answer, await freshCharge(see, params.id));
      }

      return answer;
    });

    return { changed: Boolean(result && results[result.code]), result: result ? results[result.code] || repeated[result.code] : 'already_done', notified: result?.notified ?? null, charge: await freshCharge(see, params.id) };
  }));

  // ─── JUNTAR AS CONTAS DOS DOIS LADOS ──────────────────────
  // Quando os dois se devem, a parte igual se compensa e sobra um pagamento só. Só acontece com o sim dos dois, e cada
  // conta guarda no histórico quanto foi compensado.
  const restOf = (toPayCents, toReceiveCents) => ({
    offsetCents: Math.min(toPayCents, toReceiveCents), restCents: Math.abs(toPayCents - toReceiveCents), restPaidBy: toPayCents === toReceiveCents ? null : toPayCents > toReceiveCents ? 'you' : 'other',
  });
  const expiresAt = (record) => new Date(Date.parse(record.criadoEm) + EXPIRES_MS).toISOString();

  function settlementJson(world, record) {
    const isMine = record.de === world.me.tag;
    const other = isMine ? record.para : record.de;
    const [toPay, toReceive] = [toCents(record.deve?.[world.me.tag]), toCents(record.deve?.[other])];
    const status = record.estado === 'proposto' && Date.parse(expiresAt(record)) <= nowMs() ? 'expired' : SETTLEMENT_STATUS[record.estado];
    const publicId = world.ids.settlement(record.id);
    const chargeIds = Object.keys(record.contas || {}).map((charge) => world.requests.find((request) => request.charges.some(({ id: own }) => own === charge))?.publicId).filter(Boolean);

    return {
      id: publicId, status, direction: isMine ? 'sent' : 'received', person: world.personOf(other, isMine ? record.nomePara : record.nomeDe),
      toPayCents: toPay, toReceiveCents: toReceive, ...restOf(toPay, toReceive), chargeIds: [...new Set(chargeIds)],
      createdAt: record.criadoEm, answeredAt: record.respondidoEm || null, expiresAt: expiresAt(record),
      actions: status !== 'proposed' ? [] : (isMine ? ['cancel'] : ['accept', 'decline']).map((action) => ({ action: `${action}_settlement`, method: 'POST', path: `/settlements/${publicId}/${action}` })),
    };
  }

  route('get', '/settlements', async ({ me, req, see }) => {
    const { cursor, limit, personId, status } = readQuery(req, { ...PAGE, personId: id, status: is.oneOf({ values: Object.values(SETTLEMENT_STATUS) }) });
    const world = await see();
    const person = personId ? world.tagOf(personId) : null;
    const items = (await settlements.list(me.tag)).filter(({ de, para }) => !person || [de, para].includes(person)).map((record) => settlementJson(world, record))
      .filter((item) => !status || item.status === status);

    return paginate(items, { cursor, descending: true, keyOf: ({ createdAt, id: own }) => [createdAt, own], limit });
  });

  // Como ficaria com uma pessoa. Nada é enviado. Esta rota vem antes de `/settlements/:id`.
  route('get', '/settlements/preview', async ({ me, req, see }) => {
    const { personId } = readQuery(req, { personId: requiredId });
    const world = await see();
    const other = world.tagOf(personId);
    const { code, iOwe, theyOwe, toPayCents, toReceiveCents } = await settlements.preview(me, other);

    if (code !== 'plan') {
      throw problemOf(code, { toPayCents, toReceiveCents });
    }

    const lines = (list) => list.map((charge) => {
      const view = viewRequest([charge], me.tag, world.day);

      return { chargeId: world.ids.charge(view.id), title: view.title, remainingCents: saldoCents(charge) };
    });

    return { preview: { person: world.personOf(other), toPayCents, toReceiveCents, ...restOf(toPayCents, toReceiveCents), youOwe: lines(iOwe), theyOwe: lines(theyOwe) } };
  });

  const settlementBy = async (me, world, publicId) => {
    const record = (await settlements.list(me.tag)).find((item) => world.ids.settlement(item.id) === publicId);

    if (!record) {
      throw new ApiError(404, 'not_found');
    }

    return record;
  };

  route('get', '/settlements/:id', async ({ me, params, see }) => {
    const world = await see();

    return { settlement: settlementJson(world, await settlementBy(me, world, params.id)) };
  });

  // `offsetCents` é o valor da prévia que a pessoa viu.
  route('post', '/settlements', async ({ me, req, res, see }) => {
    const { offsetCents, personId } = read(req.body, { offsetCents: is.cents({ required: true }), personId: requiredId });
    const other = (await see()).tagOf(personId);
    const { result } = await once(req, { route: 'settlements', tag: me.tag }, async () => {
      const answer = await settlements.propose(me, other, { expected: offsetCents });

      if (['already_sent', 'proposed'].includes(answer.code)) {
        return answer;
      }

      // A outra pessoa já propôs: é só responder à proposta dela.
      throw answer.code === 'answer_theirs' ? new ApiError(409, 'proposal_open', { settlement: settlementJson(await see(), answer.record) }) : problemOf(answer.code);
    });
    const world = await see();
    const record = (await settlements.list(me.tag)).find((item) => (result ? item.id === (result.id || result.record?.id) : [item.de, item.para].includes(other)));

    res.status(result?.code === 'proposed' ? 201 : 200);

    return {
      changed: result?.code === 'proposed', result: { already_sent: 'already_sent', proposed: 'settlement_proposed' }[result?.code] || 'already_done', notified: result?.notified ?? null,
      settlement: record ? settlementJson(world, record) : null,
    };
  }, { limit: 'create' });

  const SETTLEMENT_MOVES = {
    accept: { repeated: 'aceito', results: { accepted_before: 'already_accepted', settled: 'settlement_accepted' }, side: 'para' },
    cancel: { method: 'withdraw', repeated: 'cancelado', results: { withdrawn: 'settlement_cancelled' }, side: 'de' },
    decline: { repeated: 'recusado', results: { declined: 'settlement_declined' }, side: 'para' },
  };

  Object.entries(SETTLEMENT_MOVES).forEach(([answer, { method = answer, repeated, results, side }]) => route('post', `/settlements/:id/${answer}`, async ({ me, params, see }) => {
    const world = await see();
    const record = await settlementBy(me, world, params.id);

    if (record[side] !== me.tag) {
      throw new ApiError(403, 'not_your_role');
    }

    const outcome = record.estado === repeated ? null : await settlements[method](me, record.id);
    const settlement = settlementJson(await see(), await settlements.find(me.tag, record.id) || record);

    if (outcome && !results[outcome.code]) {
      throw problemOf(outcome.code, { settlement });
    }

    return { changed: Boolean(outcome) && outcome.code !== 'accepted_before', result: outcome ? results[outcome.code] : 'already_done', notified: outcome?.notified ?? null, settlement };
  }));
}

module.exports = { registerPaymentRoutes };
