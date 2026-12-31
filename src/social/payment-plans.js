'use strict';

const { addMonthsIso } = require('../bot/card-cycle');
const { shareOut } = require('../bot/charge-list');
const { hasInvoice, isOpen, saldoCents, valorPagoCents, wasAccepted } = require('../bot/charge-state');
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

  // Por que essa dívida não pode ser parcelada agora. Null quando pode. `accepting` é a conta que a pessoa ainda vai
  // aceitar, junto com o pedido de parcelar.
  function obstacle(open, { accepting = false } = {}) {
    const [charge] = open;

    return !charge ? 'closed'
      // Uma compra em parcelas já tem uma data para cada uma.
      : open.length > 1 || Number(charge.parcelaTotal) > 1 ? 'in_installments'
        : isContested(charge) || charge.ajuste ? 'value_open'
          : !wasAccepted(charge) && !accepting ? 'awaiting_answer'
            : isInformed(charge) ? 'payment_waiting'
              : hasInvoice(charge) && String(charge.fechamentoPrevisto) > todayIso() ? 'invoice_open' : null;
  }

  function put(work, charge, fields) {
    work.charges[work.charges.indexOf(charge)] = work.editCharge(charge, { ...fields, updatedAt: work.at });
  }

  // As parcelas que sairiam, ou por que não dá. `first` é o dia da primeira. Sem ele, ela vence daqui a um mês.
  function planned(open, { accepting = false, count, first = null }) {
    const [charge] = open;
    const day = todayIso();
    const start = first || addMonthsIso(day, 1);
    const code = obstacle(open, { accepting }) ||
      (!Number.isInteger(count) || count < 2 || count > MAX_PARCELS || saldoCents(charge) < count ? 'invalid_count'
        : start < day || start > addMonthsIso(day, FARTHEST_MONTHS) ? 'invalid_date' : null);

    return code ? { closesOn: code === 'invoice_open' ? charge.fechamentoPrevisto : null, code, max: MAX_PARCELS } : { code: 'plan', parcelas: parcelsFor(saldoCents(charge), count, start) };
  }

  // Como ficaria. Só mostra, não muda nada.
  async function preview(me, id, options) {
    const { received, sent } = await charges.listOf(me.tag);
    const found = [...received, ...sent].filter((charge) => charge.id === id || requestIdOf(charge) === id);
    const { parcelas, ...result } = found.length ? planned(found.filter((charge) => isOpen(charge, todayIso())), options) : { code: 'not_found' };

    return { charges: found, ...result, ...(parcelas ? { parcels: parcelsOf({ parcelas }) } : {}) };
  }

  async function propose(me, id, { count, first = null }) {
    return await act(me, id, async ({ open, other, tell, work }) => {
      const { parcelas, ...problem } = planned(open, { count, first });
      const [charge] = open;

      if (!parcelas) {
        return { ...problem, charges: open.length ? open : work.charges };
      }

      // A outra pessoa apagou a conta dela: não há com quem combinar.
      if (!(other.lado === 'credor' ? work.hasCreditor(charge) : work.hasDebtor(charge))) {
        return { code: 'alone' };
      }

      const { planoProposto: open_ } = charge;

      // A mesma proposta outra vez: a pessoa já foi avisada dela.
      if (open_?.por === me.tag && JSON.stringify(parcelsOf(open_)) === JSON.stringify(parcelsOf({ parcelas }))) {
        return { charges: open, code: 'said_before', parcels: parcelsOf({ parcelas }) };
      }

      put(work, charge, { planoProposto: { em: work.at, parcelas, por: me.tag }, ...charges.logged(charge, 'plano_proposto', me.tag, { parcelas: count }) });
      tell({ dados: { lado: other.lado }, de: me.tag, para: other.tag, pedido: requestIdOf(charge), tipo: 'plano_proposto', valor: fromCents(saldoCents(charge)) });

      return { code: 'proposed', parcels: parcelsOf({ parcelas }) };
    });
  }

  // A resposta de quem recebeu a proposta. Quem propôs não responde por ele. `isSame` confere se a proposta ainda é a que
  // a pessoa viu.
  async function answer(me, id, agreed, { isSame = () => true } = {}) {
    return await act(me, id, async ({ open, other, tell, work }) => {
      const charge = open.find(({ planoProposto }) => planoProposto && planoProposto.por !== me.tag);

      if (!charge) {
        return { charges: work.charges, code: open.some(({ planoProposto }) => planoProposto) ? 'own_proposal' : 'no_proposal' };
      }

      if (!isSame(charge)) {
        return { charges: work.charges, code: 'changed' };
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

  // Quem propôs desiste antes da resposta.
  async function withdraw(me, id) {
    return await act(me, id, async ({ open, work }) => {
      const charge = open.find(({ planoProposto }) => planoProposto?.por === me.tag);

      if (!charge) {
        return { charges: work.charges, code: 'no_proposal' };
      }

      put(work, charge, { planoProposto: null, ...charges.logged(charge, 'plano_cancelado', me.tag) });

      return { code: 'withdrawn' };
    });
  }

  async function proposals(tag, fits) {
    const { received, sent } = await charges.listOf(tag);

    return [...received, ...sent].filter((charge) => isOpen(charge, todayIso()) && charge.planoProposto && fits(charge.planoProposto.por))
      .map((charge) => ({ at: charge.planoProposto.em, charge, id: requestIdOf(charge), parcels: parcelsOf(charge.planoProposto) }));
  }

  return {
    answer,
    // Por que uma dívida não pode ser parcelada agora, ou null. O painel usa isto para saber se mostra o botão.
    obstacle: (list) => obstacle(list.filter((charge) => isOpen(charge, todayIso()))),
    preview,
    propose,
    // As propostas que esta pessoa fez, e as que esperam a resposta dela.
    sentBy: async (tag) => await proposals(tag, (by) => by === tag),
    waitingOn: async (tag) => await proposals(tag, (by) => by !== tag),
    withdraw,
  };
}

module.exports = { MAX_PARCELS, createPaymentPlans };
