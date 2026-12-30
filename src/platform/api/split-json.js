'use strict';

const { toCents } = require('../../bot/finance-utils');
const { requestIdOf, sum } = require('../../social/charge-ledger');
const { partsOf } = require('../../social/splits');
const { METHODS } = require('./charge-json');

// Como uma conta dividida e uma divisão de todo mês saem na API. `world` é o que a rota já leu sobre quem pediu.
const MODES = { parcela: 'per_installment', total: 'total' };

// Uma conta que a pessoa pagou e dividiu. `ledger` diz onde está cada centavo dela:
//   yours + awaitingAnswer + toReceive + received = total
function splitJson(world, split, { detail = false } = {}) {
  const { confirmedCents, ownCents, pendingCents, receivedCents, returnedCents, totalCents } = split.ledger;
  const charges = split.requests.map((list) => world.chargeJson(list));
  const shares = Object.entries(split.participantes || {});
  const outside = Number(split.pessoas) - shares.length - Number(Boolean(split.pagadorParticipa));
  const id = world.ids.split(split.id);
  // Ainda há alguém para deixar de cobrar, ou uma parte recusada esperando a decisão de quem pagou.
  const canCancel = charges.some(({ actions }) => actions.some(({ action }) => action === 'absorb' || action === 'cancel'));

  return {
    id,
    description: split.descricao,
    date: split.data,
    totalCents,
    yourShareCents: toCents(split.valorLiquidoPagador),
    includesYou: Boolean(split.pagadorParticipa),
    outsiders: Math.max(outside || 0, 0),
    paymentMethod: METHODS[split.meioPagamento] || null,
    cardId: split.cartaoId || null,
    installments: { count: Number(split.parcelas) || 1, mode: MODES[split.modoParcelamento] || null },
    ledger: { totalCents, yoursCents: ownCents, returnedCents, awaitingAnswerCents: pendingCents, toReceiveCents: confirmedCents, receivedCents },
    participants: shares.map(([tag, value]) => {
      const list = split.requests.find(([charge]) => charge.tagDestino === tag);
      const charge = list && charges.find(({ id }) => id === world.ids.charge(requestIdOf(list[0])));

      // O valor pedido no começo, e como está a cobrança dessa pessoa agora.
      return {
        person: world.personOf(tag, list?.[0].nomeDestino), originalCents: toCents(value), amountCents: charge ? charge.amountCents : toCents(value), chargeId: charge?.id || null,
        status: charge?.status || null, paidCents: charge?.paidCents || 0, remainingCents: charge?.remainingCents || 0,
      };
    }),
    createdAt: split.criadoEm || null,
    actions: canCancel ? [{ action: 'cancel', method: 'POST', path: `/splits/${id}/cancel` }] : [],
    ...(detail ? { charges } : {}),
  };
}

// Uma divisão antes de ser enviada: os mesmos números que vão ser gravados.
function draftJson(world, draft) {
  const { count, owed, own } = partsOf(draft);

  return {
    description: draft.description,
    date: draft.date,
    totalCents: draft.totalCents,
    includesYou: draft.includePayer,
    // O que fica com quem pagou: a parte dele e a de quem não está no aplicativo.
    yourShareCents: draft.payerCents - (draft.outsidersCents || 0),
    outsiders: { count: draft.outsiders || 0, amountCents: draft.outsidersCents || 0 },
    toReceiveCents: sum(draft.participants, ({ cents }) => cents),
    paymentMethod: METHODS[draft.payment.tipo] || null,
    cardId: draft.payment.cardId || null,
    installments: { count, mode: count > 1 ? MODES[draft.installmentMode] : null, yoursCents: own },
    participants: draft.participants.map(({ apelido, cents, tag }, index) => ({ person: world.personOf(tag, apelido), amountCents: cents, installmentsCents: owed[index] })),
  };
}

// Uma divisão que se repete. Ela nunca é enviada sozinha: quem paga confirma cada mês.
function recurringJson(world, rule) {
  const { description, kind, participants, payerCents, totalCents } = rule.modelo;
  const id = world.ids.recurring(rule.id);
  const total = kind === 'split' ? totalCents : sum(participants, ({ cents }) => cents);
  const path = `/recurring-splits/${id}`;

  return {
    id,
    kind,
    description,
    dayOfMonth: rule.dia,
    // O mês da próxima, e o dia dela. `isDue` quer dizer que ela já espera a confirmação de quem paga.
    month: rule.month,
    nextDate: rule.next,
    isDue: rule.isDue,
    totalCents: total,
    yourShareCents: kind === 'split' ? payerCents : 0,
    participants: participants.map(({ apelido, cents, tag }) => ({ person: world.personOf(tag, apelido), amountCents: cents })),
    createdAt: rule.criadaEm,
    actions: [
      ...(rule.isDue ? [{ action: 'send', body: { month: rule.month, totalCents: total }, method: 'POST', path: `${path}/send` },
        { action: 'skip', body: { month: rule.month }, method: 'POST', path: `${path}/skip` }] : []),
      { action: 'change', method: 'PATCH', path },
      { action: 'stop', method: 'DELETE', path },
    ],
  };
}

module.exports = { MODES, draftJson, recurringJson, splitJson };
