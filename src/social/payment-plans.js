'use strict';

const { addMonthsIso } = require('../bot/card-cycle');
const { shareOut } = require('../bot/charge-list');
const { hasInvoice, isOpen, saldoCents, storedEstado, valorPagoCents, wasAccepted } = require('../bot/charge-state');
const { fromCents } = require('../bot/finance-utils');
const { requestIdOf, sum } = require('./charge-ledger');
const { parcelsOf } = require('./charge-plan');
const { isContested, isInformed } = require('./charge-view');

// Combinar de pagar uma dívida em parcelas. Qualquer um dos dois propõe, e só vale quando o outro concorda.
// O valor da dívida não muda: as regras do plano estão em charge-plan.js.
const MAX_PARCELS = 24;
const FARTHEST_MONTHS = 12;

function createPaymentPlans({ charges, todayIso }) {
  // As parcelas de um saldo, uma por mês, somando exatamente o que falta pagar.
  const parcelsFor = (cents, count, first) => shareOut(cents, count).map((part, index) => ({ data: addMonthsIso(first, index), valor: fromCents(part) }));

  // Acha a dívida entre as da pessoa, de um lado ou do outro. O id de uma conta de outra gente não existe aqui.
  async function act(me, id, decide) {
    const { received, sent } = await charges.listOf(me.tag);
    const found = [...received, ...sent].filter((charge) => charge.id === id || requestIdOf(charge) === id);

    if (!found.length) {
      return { code: 'not_found' };
    }

    const [{ tagDestino, tagOrigem }] = found;

    return await charges.change({ creditor: tagOrigem, debtors: [tagDestino], ids: found.map((charge) => charge.id) }, async (work, tell) => {
      const open = work.charges.filter((charge) => isOpen(charge, todayIso()));
      const other = tagDestino === me.tag ? { lado: 'credor', tag: tagOrigem } : { lado: 'devedor', tag: tagDestino };

      return await decide({ open, other, tell, work });
    });
  }

  // Por que essa dívida não pode ser parcelada agora. Null quando pode.
  function obstacle(open) {
    const [charge] = open;

    return !charge ? 'closed'
      // Uma compra em parcelas já tem uma data para cada uma.
      : open.length > 1 || Number(charge.parcelaTotal) > 1 ? 'in_installments'
        : isContested(charge) || charge.ajuste ? 'value_open'
          : !wasAccepted(charge) ? 'awaiting_answer'
            : isInformed(charge) ? 'payment_waiting'
              : hasInvoice(charge) && String(charge.fechamentoPrevisto) > todayIso() ? 'invoice_open' : null;
  }

  function put(work, charge, fields) {
    work.charges[work.charges.indexOf(charge)] = work.editCharge(charge, { ...fields, updatedAt: work.at });
  }

  // `first` é o dia da primeira parcela. Sem ele, ela vence daqui a um mês.
  async function propose(me, id, { count, first = null }) {
    return await act(me, id, async ({ open, other, tell, work }) => {
      const code = obstacle(open);
      const [charge] = open;
      const day = todayIso();
      const start = first || addMonthsIso(day, 1);

      if (code) {
        return { charges: open.length ? open : work.charges, code, estado: open.length ? storedEstado(charge) : null };
      }

      if (!Number.isInteger(count) || count < 2 || count > MAX_PARCELS || saldoCents(charge) < count) {
        return { code: 'invalid_count', max: MAX_PARCELS };
      }

      if (start < day || start > addMonthsIso(day, FARTHEST_MONTHS)) {
        return { code: 'invalid_date' };
      }

      // A outra pessoa apagou a conta dela: não há com quem combinar.
      if (!(other.lado === 'credor' ? work.hasCreditor(charge) : work.hasDebtor(charge))) {
        return { code: 'alone' };
      }

      const parcelas = parcelsFor(saldoCents(charge), count, start);

      put(work, charge, { planoProposto: { em: work.at, parcelas, por: me.tag }, ...charges.logged(charge, 'plano_proposto', me.tag, { parcelas: count }) });
      tell({ dados: { lado: other.lado }, de: me.tag, para: other.tag, pedido: requestIdOf(charge), tipo: 'plano_proposto', valor: fromCents(saldoCents(charge)) });

      return { code: 'proposed', parcels: parcelsOf({ parcelas }) };
    });
  }

  // A resposta de quem recebeu a proposta. Quem propôs não responde por ele.
  async function answer(me, id, agreed) {
    return await act(me, id, async ({ open, other, tell, work }) => {
      const charge = open.find(({ planoProposto }) => planoProposto && planoProposto.por !== me.tag);

      if (!charge) {
        return { charges: work.charges, code: open.some(({ planoProposto }) => planoProposto) ? 'own_proposal' : 'no_proposal' };
      }

      const notice = { dados: { lado: other.lado }, de: me.tag, para: other.tag, pedido: requestIdOf(charge) };

      if (!agreed) {
        put(work, charge, { planoProposto: null, ...charges.logged(charge, 'plano_recusado', me.tag) });
        tell({ ...notice, tipo: 'plano_recusado' });

        return { code: 'declined' };
      }

      const parcels = parcelsOf(charge.planoProposto);

      if (obstacle(open) || sum(parcels, ({ cents }) => cents) !== saldoCents(charge)) {
        put(work, charge, { planoProposto: null });

        return { code: 'changed' };
      }

      // Uma resposta que demorou não faz a primeira parcela já nascer vencida.
      const parcelas = parcels.map(({ cents, date }) => ({ data: date < todayIso() ? todayIso() : date, valor: fromCents(cents) }));

      put(work, charge, {
        'lembretes/antesEnviadoEm': null,
        'lembretes/vencimentoEnviadoEm': null,
        plano: { base: fromCents(valorPagoCents(charge)), em: work.at, parcelas },
        planoProposto: null,
        promessa: null,
        vencimento: parcelas[0].data,
        ...charges.logged(charge, 'plano_combinado', me.tag, { parcelas: parcelas.length }),
      });
      tell({ ...notice, tipo: 'plano_combinado' });

      return { code: 'agreed', parcels: parcelsOf({ parcelas }) };
    });
  }

  // As propostas de parcelas que esperam a resposta desta pessoa.
  async function waitingOn(tag) {
    const { received, sent } = await charges.listOf(tag);

    return [...received, ...sent].filter((charge) => isOpen(charge, todayIso()) && charge.planoProposto && charge.planoProposto.por !== tag)
      .map((charge) => ({ at: charge.planoProposto.em, charge, id: requestIdOf(charge), parcels: parcelsOf(charge.planoProposto) }));
  }

  return { answer, propose, waitingOn };
}

module.exports = { MAX_PARCELS, createPaymentPlans };
