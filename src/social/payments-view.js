'use strict';

const { ESTADOS, storedEstado, valorCobradoCents } = require('../bot/charge-state');
const { toCents } = require('../bot/finance-utils');
const { sum } = require('./charge-ledger');
const { groupBy, isInformed, paymentIdOf } = require('./charge-view');

// Os pagamentos entre a pessoa e os amigos, um por vez que alguém pagou. Um pagamento que cobriu várias cobranças é um
// só, com a parte de cada uma. Nada aqui lê ou grava no banco.
//
//   status     reported (alguém disse que pagou e falta confirmar) ou confirmed
//   direction  made (a pessoa pagou) ou received
//   netted     as contas dos dois se compensaram, sem dinheiro trocar de mão
function paymentsIn(charge) {
  const saved = Object.entries(charge.pagamentos || {}).filter(([, payment]) => payment?.confirmadoEm).map(([key, payment]) => ({
    cents: toCents(payment.valor),
    confirmedAt: payment.confirmadoEm,
    // Um acerto entre os dois quita contas dos dois lados: são dois pagamentos. Os de antes não tinham código, e cada um
    // conta sozinho.
    id: payment.acertoId ? `${payment.acertoId}_${charge.tagOrigem}` : payment.id && payment.id !== charge.id ? payment.id : `${charge.id}_${key}`,
    netted: Boolean(payment.acertoId),
    reportedAt: payment.informadoEm || null,
    status: 'confirmed',
  }));
  // A cobrança antiga, paga de uma vez, só guarda quando foi paga.
  const old = !saved.length && storedEstado(charge) === ESTADOS.PAGA && charge.paidAt
    ? [{ cents: valorCobradoCents(charge), confirmedAt: charge.paidAt, id: `${charge.id}_pago`, netted: false, reportedAt: null, status: 'confirmed' }] : [];
  const waiting = isInformed(charge) && charge.pagamentoInformado
    ? [{ cents: toCents(charge.pagamentoInformado.valor), confirmedAt: null, id: paymentIdOf(charge), netted: false, reportedAt: charge.pagamentoInformado.em, status: 'reported' }] : [];

  return [...saved, ...old, ...waiting];
}

function paymentsOf({ received = [], sent = [] }) {
  const rows = [...received.map((charge) => ({ charge, direction: 'made', other: charge.tagOrigem, otherName: charge.nomeOrigem })),
    ...sent.map((charge) => ({ charge, direction: 'received', other: charge.tagDestino, otherName: charge.nomeDestino }))]
    .flatMap((row) => paymentsIn(row.charge).map((payment) => ({ ...row, ...payment })));

  return [...groupBy(rows, ({ id }) => id)].map(([id, items]) => {
    const [{ confirmedAt, direction, netted, other, otherName, reportedAt, status }] = items;

    return {
      at: confirmedAt || reportedAt, cents: sum(items, ({ cents }) => cents), confirmedAt, direction, id, netted, other, otherName,
      parts: items.map(({ cents, charge }) => ({ cents, charge })), reportedAt, status,
    };
  }).sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

module.exports = { paymentsOf };
