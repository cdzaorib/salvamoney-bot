'use strict';

const { ACEITE, ESTADOS, FINAL_STATES, aceiteDe, isOpen, saldoCents, storedEstado, valorPagoCents } = require('../bot/charge-state');
const { toCents } = require('../bot/finance-utils');

// Contas puras sobre cobranças: nada aqui lê ou grava no banco.

// As parcelas de uma mesma compra, para a mesma pessoa, formam um pedido só: é ele que se aceita ou recusa.
function requestIdOf(charge) {
  return charge.pedidoId || (charge.grupoParcelasId ? `${charge.grupoParcelasId}_${charge.tagDestino}` : charge.id);
}

const sum = (items, valueOf) => items.reduce((total, item) => total + valueOf(item), 0);
// Enquanto alguém contesta o valor, ele não é dinheiro certo para ninguém.
const isAgreed = (charge) => aceiteDe(charge) === ACEITE.ACEITA;

// O que ainda se espera receber de uma cobrança: nada, se ela foi recusada, cancelada ou paga.
const openCents = (charge) => (FINAL_STATES.has(storedEstado(charge)) ? 0 : saldoCents(charge));

// Para onde foi cada centavo de uma conta dividida, visto por quem pagou:
//   totalCents      o que saiu do bolso
//   ownCents        a parte dela, com o que voltou por recusa, correção ou cancelamento
//   pendingCents    pedido, sem aceite: ainda não é dinheiro a receber
//   confirmedCents  aceito e ainda não recebido
//   receivedCents   recebido, com confirmação
// ownCents + pendingCents + confirmedCents + receivedCents é sempre igual a totalCents.
function splitLedger({ valorLiquidoPagador, valorTotal }, charges) {
  const totalCents = toCents(valorTotal);
  const pendingCents = sum(charges.filter((charge) => !isAgreed(charge)), openCents);
  const confirmedCents = sum(charges.filter(isAgreed), openCents);
  const receivedCents = sum(charges, valorPagoCents);
  const ownCents = totalCents - pendingCents - confirmedCents - receivedCents;

  return {
    confirmedCents,
    ownCents,
    pendingCents,
    receivedCents,
    returnedCents: Math.max(ownCents - toCents(valorLiquidoPagador), 0),
    totalCents,
  };
}

// O que há em aberto entre duas pessoas, visto por uma delas. `sent` e `received` são só as cobranças dos dois.
// O que ninguém aceitou aparece à parte: não é dinheiro a receber nem dívida.
function betweenFriends({ received, sent }, day) {
  const open = (list) => list.filter((charge) => isOpen(charge, day));
  const accepted = (list) => open(list).filter(isAgreed);
  const waiting = (list) => open(list).filter((charge) => !isAgreed(charge));
  const requests = (list) => new Set(list.map(requestIdOf)).size;
  const toReceiveCents = sum(accepted(sent), saldoCents);
  const toPayCents = sum(accepted(received), saldoCents);

  return {
    awaitingMeCents: sum(waiting(received), saldoCents),
    awaitingThemCents: sum(waiting(sent), saldoCents),
    netCents: toReceiveCents - toPayCents,
    open: requests(open(sent)) + requests(open(received)),
    settled: [...sent, ...received].filter((charge) => storedEstado(charge) === ESTADOS.PAGA).length,
    toPayCents,
    toReceiveCents,
  };
}

module.exports = { betweenFriends, isAgreed, requestIdOf, splitLedger, sum };
