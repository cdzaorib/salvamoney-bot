'use strict';

const { saldoCents, valorPagoCents } = require('../bot/charge-state');
const { shareByWeight } = require('../bot/charge-list');
const { fromCents, toCents } = require('../bot/finance-utils');

// Uma dívida que as duas pessoas combinaram de acertar aos poucos. A cobrança continua uma só, com o mesmo valor e o
// mesmo histórico: o plano diz quanto vence em cada data, e cada pagamento confirmado quita as parcelas na ordem.
//
//   plano           { base, em, parcelas: [{ data, valor }] }   `base` é o que já estava pago no dia do acordo
//   planoProposto   { em, parcelas, por }                       ainda espera a resposta da outra pessoa
const parcelsOf = (plan) => Object.values(plan?.parcelas || {}).map(({ data, valor }) => ({ cents: toCents(valor), date: data }));

// Em que parcela a dívida está. Null quando não há plano, ou quando ele já foi todo pago.
function planOf(charge) {
  let paid = valorPagoCents(charge || {}) - toCents(charge?.plano?.base);
  const rows = parcelsOf(charge?.plano).map((parcel) => {
    const part = Math.max(0, Math.min(paid, parcel.cents));

    paid -= part;

    return { ...parcel, leftCents: parcel.cents - part };
  });
  const at = rows.findIndex(({ leftCents }) => leftCents > 0);

  return at < 0 || !saldoCents(charge) ? null : { count: rows.length, current: rows[at], number: at + 1, rows };
}

// Quanto dá para pagar agora: a parcela da vez, ou tudo o que falta quando não há plano.
const dueCents = (charge) => planOf(charge)?.current.leftCents ?? saldoCents(charge);

// O vencimento segue a parcela da vez. Uma data nova volta a ter os seus lembretes.
function nextDue(charge, next) {
  const plan = planOf(next);

  return !plan ? {} : {
    vencimento: plan.current.date,
    ...(plan.current.date === charge.vencimento ? {} : { 'lembretes/antesEnviadoEm': null, 'lembretes/vencimentoEnviadoEm': null }),
  };
}

// O valor da cobrança mudou: as parcelas que faltam repartem o novo saldo, nas mesmas datas.
function replan(charge, cents) {
  const plan = planOf(charge);
  const left = cents - valorPagoCents(charge);

  if (!plan || left < 1) {
    return null;
  }

  const rows = plan.rows.filter(({ leftCents }) => leftCents > 0);
  const parts = shareByWeight(left, rows.map(({ leftCents }) => leftCents));

  return {
    ...charge.plano,
    base: fromCents(valorPagoCents(charge)),
    parcelas: rows.map(({ date }, index) => ({ data: date, valor: fromCents(parts[index]) })).filter(({ valor }) => valor > 0),
  };
}

module.exports = { dueCents, nextDue, parcelsOf, planOf, replan };
