'use strict';

const { ESTADOS, hasInvoice, isOpen, isPayable, saldoCents, situationOf, storedEstado, valorCobradoCents, valorPagoCents, wasAccepted } = require('../../bot/charge-state');
const { toCents } = require('../../bot/finance-utils');
const { sum } = require('../../social/charge-ledger');
const { dueCents, parcelsOf, planOf } = require('../../social/charge-plan');
const { actionsFor, askedIn, awaitsAnswer, groupBy, isContested, isFuture, isInformed, paymentIdOf, viewRequest } = require('../../social/charge-view');
const { mergedHistory } = require('../../social/pending-center');

// Como uma cobrança sai na API: nomes em inglês, valores em centavos inteiros e só o que as duas pessoas compartilham.
// O código interno de ninguém, o telefone e o cartão de quem cobrou não aparecem aqui.
//
// Campos que terminam em `Date` são dias do calendário (AAAA-MM-DD). Os que terminam em `At` são instantes em UTC.
const ACCEPTANCE = { aceita: 'accepted', aguardando: 'awaiting', aguardando_correcao: 'awaiting_correction', cancelada: 'cancelled', contestada: 'contested', recusada: 'refused' };
const PAYMENT = { aberto: 'open', informado: 'reported', pago: 'paid', parcial: 'partial' };
const KINDS = { cobranca_amigo: 'charge', divida_anotada: 'debt' };
const METHODS = { cartao: 'card', debito: 'debit', pix: 'pix' };
const RESOLUTIONS = { assumida: 'absorbed', redistribuida: 'redistributed' };
const CHARGE_STATUSES = ['awaiting_acceptance', 'contested', 'accepted', 'awaiting_invoice', 'partially_paid', 'payment_reported', 'paid', 'refused', 'cancelled'];
const HISTORY = {
  aceita: 'accepted',
  ajuste_pedido: 'amount_increase_requested',
  ajuste_recusado: 'amount_increase_refused',
  assumida: 'refusal_absorbed',
  cancelada: 'cancelled',
  compensada: 'netted',
  contestada: 'contested',
  criada: 'created',
  divida_anotada: 'debt_recorded',
  enviada: 'sent',
  fatura_fechada: 'invoice_closed',
  lembrete: 'reminded',
  mantida: 'amount_kept',
  pagamento_confirmado: 'payment_confirmed',
  pagamento_informado: 'payment_reported',
  pagamento_nao_reconhecido: 'payment_not_recognized',
  pagamento_negado: 'payment_denied',
  plano_cancelado: 'payment_plan_withdrawn',
  plano_combinado: 'payment_plan_agreed',
  plano_proposto: 'payment_plan_proposed',
  plano_recusado: 'payment_plan_declined',
  promessa: 'payment_promised',
  proposta: 'proposed',
  recusada: 'refused',
  redistribuida: 'refusal_redistributed',
  valor_alterado: 'amount_changed',
};

// O que aconteceu, em ordem. `by` diz quem fez: a própria pessoa, a outra, ou ninguém (a fatura que fechou sozinha).
function historyJson(steps, viewer) {
  return steps.map(({ at, by, cents, date, fromCents, type }) => ({
    at, by: !by ? null : by === viewer ? 'you' : 'other', type: HISTORY[type] || type,
    ...(cents === undefined ? {} : { amountCents: cents }), ...(fromCents === undefined ? {} : { fromCents }), ...(date === undefined ? {} : { date }),
  }));
}

function createChargeJson({ day, ids, personOf, planObstacle = () => 'off', viewer }) {
  const open = (charge) => isOpen(charge, day);
  const first = (items, valueOf) => (items.length ? valueOf(items[0]) : null);

  // Em que ponto ela está, em uma palavra. O que pede uma decisão vem antes do que só espera o tempo passar.
  function statusOf({ charges, next, open: standing, paidCents }) {
    if (!standing.length) {
      const states = charges.map(storedEstado);

      return states.includes(ESTADOS.PAGA) ? 'paid' : states.includes(ESTADOS.RECUSADA) ? 'refused' : 'cancelled';
    }

    return standing.some(isContested) ? 'contested'
      : standing.some((charge) => storedEstado(charge) === ESTADOS.AGUARDANDO_ACEITE) ? 'awaiting_acceptance'
        : standing.some(isInformed) ? 'payment_reported'
          : hasInvoice(next) && String(next.fechamentoPrevisto) > day ? 'awaiting_invoice'
            : paidCents > 0 ? 'partially_paid' : 'accepted';
  }

  const states = (charge) => {
    const { aceite, pagamento, vencida } = situationOf(charge, day);

    return { acceptance: ACCEPTANCE[aceite], overdue: vencida && open(charge), payment: PAYMENT[pagamento] };
  };

  const installmentJson = (charge) => ({
    id: ids.installment(charge.id),
    number: Number(charge.parcelaNum) || 1,
    count: Number(charge.parcelaTotal) || 1,
    ...states(charge),
    amountCents: valorCobradoCents(charge),
    paidCents: valorPagoCents(charge),
    remainingCents: open(charge) ? saldoCents(charge) : 0,
    dueDate: charge.vencimento || null,
    invoice: hasInvoice(charge) ? { closingDate: charge.fechamentoPrevisto, status: String(charge.fechamentoPrevisto) <= day ? 'closed' : 'open' } : null,
  });

  const proposalId = (charge) => ids.plan(charge.id, charge.planoProposto.em);
  const parcelsJson = (rows) => rows.map(({ cents, date, leftCents }, index) => ({ number: index + 1, dueDate: date, amountCents: cents, ...(leftCents === undefined ? {} : { remainingCents: leftCents }) }));

  // ─── O QUE DÁ PARA FAZER ──────────────────────────────────
  // Cada ação já diz o caminho. `body` são os campos que ela precisa mandar como estão: o valor que a pessoa viu, por
  // exemplo. O painel mostra só o que está aqui, e não precisa repetir nenhuma regra. `only` são as parcelas de que uma
  // pendência fala, quando ela não é sobre a cobrança inteira.
  function actionsOf(charges, { only = charges } = {}) {
    const view = viewRequest(charges, viewer, day);
    const base = `/charges/${ids.charge(view.id)}`;
    const to = (action, path, body = null, method = 'POST') => ({ action, ...(body ? { body } : {}), method, path });
    const asked = view.role === 'devedor' ? askedIn(charges) : null;
    const part = only.length === 1 && charges.length > 1 ? { installmentId: ids.installment(only[0].id) } : null;
    const reported = [...groupBy(only.filter((charge) => open(charge) && isInformed(charge)), paymentIdOf).keys()].map((id) => `/payments/${ids.payment(id)}`);
    const suggested = sum(charges.filter(isContested), ({ contestacao }) => toCents(contestacao?.valorSugerido));
    const plan = charges.find((charge) => open(charge) && charge.planoProposto);
    const routes = {
      absorb: () => to('absorb', `${base}/absorb`),
      accept: () => to('accept', `${base}/accept`, { amountCents: asked.cents }),
      approve_value: () => to('approve_value', `${base}/approve-value`, { amountCents: suggested }),
      cancel: () => to('cancel', `${base}/cancel`, part),
      confirm_payment: () => (reported.length ? reported.map((path) => to('confirm_payment', `${path}/confirm`)) : to('record_payment', `${base}/payments`, part)),
      contest: () => to('contest', `${base}/contest`),
      deny_payment: () => reported.map((path) => to('deny_payment', `${path}/deny`)),
      keep_value: () => to('keep_value', `${base}/keep-value`),
      mute_reminders: () => (charges.some(({ lembretesSilenciados }) => lembretesSilenciados)
        ? to('unmute_reminders', `${base}/mute`, null, 'DELETE') : to('mute_reminders', `${base}/mute`)),
      promise: () => to('promise', `${base}/promise`),
      propose_value: () => to('propose_value', `${base}/propose-value`),
      redistribute: () => to('redistribute', `${base}/redistribute`),
      refuse: () => to('refuse', `${base}/refuse`),
      remind: () => to('remind', `${base}/remind`),
      report_payment: () => to('report_payment', `${base}/payments`, part),
    };
    const allowed = new Set(only.flatMap((charge) => actionsFor(charge, viewer, day)));
    // Combinar um dia para pagar vem depois do aceite. O aceite já pode levar a data junto.
    const names = [...allowed].filter((name) => name !== 'promise' || !asked);

    return [
      ...names.flatMap((name) => routes[name]()),
      ...(plan ? (plan.planoProposto.por === viewer ? [to('withdraw_payment_plan', `${base}/payment-plan/cancel`)]
        : ['accept', 'decline'].map((answer) => to(`${answer}_payment_plan`, `${base}/payment-plan/${answer}`, { proposalId: proposalId(plan) }))) : []),
      ...(!plan && !planObstacle(charges) ? [to('propose_payment_plan', `${base}/payment-plan`)] : []),
    ];
  }

  // ─── A COBRANÇA ───────────────────────────────────────────
  function chargeJson(list, { detail = false } = {}) {
    const view = viewRequest(list, viewer, day);
    const { charges, next, open: standing, role } = view;
    const [one] = charges;
    const isDebtor = role === 'devedor';
    const asked = isDebtor ? askedIn(charges) : null;
    const contested = standing.filter(isContested);
    const refused = charges.filter((charge) => storedEstado(charge) === ESTADOS.RECUSADA);
    const raised = charges.filter((charge) => charge.ajuste && open(charge));
    const informed = [...groupBy(standing.filter(isInformed), paymentIdOf)];
    const planned = standing.find((charge) => planOf(charge));
    const proposed = standing.find((charge) => charge.planoProposto);
    const needsDecision = !isDebtor && refused.some(({ recusa }) => recusa?.decidir === true);
    const current = states(next);

    return {
      id: ids.charge(view.id),
      kind: one.divisaoId ? 'split' : KINDS[one.origem] || 'charge',
      role: isDebtor ? 'debtor' : 'creditor',
      person: personOf(view.other, view.otherName),
      title: view.title,
      description: view.description,
      purchaseDate: view.date,
      // A conta inteira de que isto é uma parte. Quem deve vê o total e em quantas pessoas ela foi dividida, e não quem são.
      purchase: one.divisaoId ? { amountCents: view.purchaseCents, people: view.people, splitId: isDebtor ? null : ids.split(one.divisaoId) } : null,
      paymentMethod: METHODS[one.meioPagamento] || null,
      status: statusOf(view),
      acceptance: current.acceptance,
      payment: standing.some(isInformed) ? 'reported' : !standing.length ? current.payment : view.paidCents > 0 ? 'partial' : 'open',
      overdue: standing.some((charge) => states(charge).overdue),
      amountCents: sum(view.values, (cents) => cents),
      paidCents: view.paidCents,
      remainingCents: view.remainingCents,
      dueNowCents: sum(standing.filter((charge) => wasAccepted(charge) && !isContested(charge) && isPayable(charge, day) && !isFuture(charge, day)), dueCents),
      nextDueDate: standing.length ? next.vencimento || null : null,
      // O valor que a pessoa confirma ao aceitar agora. Null quando não há nada para aceitar.
      toAcceptCents: asked ? asked.cents : null,
      awaitingYou: Boolean((isDebtor ? charges.some(awaitsAnswer) : contested.length || informed.length || needsDecision) || (proposed && proposed.planoProposto.por !== viewer)),
      contest: first(contested, ({ contestacao }) => ({
        at: contestacao?.em || null, reason: contestacao?.motivo || null,
        amountCents: contested.every((charge) => charge.contestacao?.valorSugerido) ? sum(contested, (charge) => toCents(charge.contestacao.valorSugerido)) : null,
      })),
      refusal: first(refused, (charge) => ({
        at: charge.recusa?.em || charge.respondedAt || null, reason: charge.recusa?.motivo || charge.motivoRecusa || null, needsDecision, resolution: RESOLUTIONS[charge.recusa?.resultado] || null,
      })),
      // Um valor maior, que só vale quando quem deve aceitar.
      amountChange: first(raised, ({ ajuste }) => ({
        at: ajuste.em, amountCents: sum(raised, (charge) => toCents(charge.ajuste.para)), fromCents: sum(raised, valorCobradoCents),
        reason: ajuste.motivo === 'redistribuicao' ? null : ajuste.motivo || null, source: ajuste.motivo === 'redistribuicao' ? 'redistribution' : 'correction',
      })),
      promisedDate: standing.map(({ promessa }) => promessa?.data).filter(Boolean).sort()[0] || null,
      reportedPayments: informed.map(([id, parts]) => ({
        id: ids.payment(id), amountCents: sum(parts, ({ pagamentoInformado }) => toCents(pagamentoInformado?.valor)), reportedAt: parts[0].pagamentoInformado?.em || null,
      })),
      paymentPlan: planned ? { currentNumber: planOf(planned).number, installments: parcelsJson(planOf(planned).rows) } : null,
      paymentPlanProposal: proposed ? {
        id: proposalId(proposed), at: proposed.planoProposto.em, byYou: proposed.planoProposto.por === viewer, installments: parcelsJson(parcelsOf(proposed.planoProposto)),
      } : null,
      remindersMuted: isDebtor ? charges.some(({ lembretesSilenciados }) => lembretesSilenciados === true) : null,
      installments: charges.map(installmentJson),
      actions: actionsOf(charges),
      createdAt: charges.map(({ createdAt }) => createdAt).filter(Boolean).sort()[0] || null,
      updatedAt: charges.flatMap(({ createdAt, updatedAt }) => [createdAt, updatedAt]).filter(Boolean).sort().at(-1) || null,
      ...(detail ? { history: historyJson(mergedHistory(charges), viewer) } : {}),
    };
  }

  const paymentJson = ({ cents, confirmedAt, direction, id, netted, other, otherName, parts, reportedAt, status }) => ({
    id: ids.payment(id),
    status,
    direction,
    person: personOf(other, otherName),
    amountCents: cents,
    reportedAt,
    confirmedAt,
    // As contas dos dois se compensaram: nenhum dinheiro trocou de mão.
    netted,
    charges: [...groupBy(parts, ({ charge }) => viewRequest([charge], viewer, day).id)].map(([request, items]) => ({
      id: ids.charge(request), title: items.length > 1 ? items[0].charge.descricao || 'Cobrança' : viewRequest([items[0].charge], viewer, day).title,
      amountCents: sum(items, (item) => item.cents), installmentIds: items.map(({ charge }) => ids.installment(charge.id)),
    })),
    actions: status === 'reported' && direction === 'received'
      ? ['confirm', 'deny'].map((answer) => ({ action: `${answer}_payment`, method: 'POST', path: `/payments/${ids.payment(id)}/${answer}` })) : [],
  });

  return { actionsOf, chargeJson, paymentJson, proposalId };
}

module.exports = { CHARGE_STATUSES, HISTORY, METHODS, createChargeJson, historyJson };
