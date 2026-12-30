'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { byCreation, chargesIn, shareByWeight, shareOut } = require('../bot/charge-list');
const {
  ESTADOS, baseEstado, hasInvoice, isOpen, isPayable, saldoCents, storedEstado, valorCobradoCents, valorPagoCents, wasAccepted,
} = require('../bot/charge-state');
const { fromCents, toCents } = require('../bot/finance-utils');
const { userPath } = require('../bot/user-data');
const { createChargeEntries } = require('./charge-entries');
const { requestIdOf, sum } = require('./charge-ledger');
const { SUBJECT, createChargeNotices } = require('./charge-notices');
const { dueCents, nextDue, replan } = require('./charge-plan');
const { askedIn, decisions, groupBy, inOrder, isContested, isInformed, isUnrecognized, paymentIdOf, viewRequest } = require('./charge-view');

// As cobranças entre amigos, do jeito que o WhatsApp e o painel web usam: as mesmas regras e os mesmos avisos.
// Cada função devolve { code, ... } e nenhuma escreve texto para quem pediu. `me` vem sempre da sessão.
//
// Um pedido são as cobranças da mesma compra para a mesma pessoa (uma por parcela, quando há parcelas). Aceitar,
// recusar e contestar valem para o pedido inteiro; pagar e cancelar também aceitam uma parcela sozinha.
const REMINDER_MS = 24 * 60 * 60 * 1000;
const MAX_RESENDS = 3;
const MAX_REASON = 140;
const UNDECIDED = new Set(['below_paid', 'busy', 'changed', 'invalid', 'limit', 'needs_scope', 'needs_value', 'not_found', 'not_friends', 'same_value', 'too_high']);
const newPaymentId = (date) => `pag_${date.getTime().toString(36)}${randomBytes(3).toString('hex')}`;
// Este pagamento já está anotado em alguma destas cobranças, confirmado ou ainda esperando?
const hasPayment = (charges, id) => Boolean(id) && charges.some((charge) => charge.pagamentoInformado?.id === id ||
  Object.values(charge.pagamentos || {}).some((payment) => payment?.id === id));
const cleanReason = (reason) => String(reason || '').replace(/\s+/g, ' ').trim().slice(0, MAX_REASON) || null;

// Quanto voltou para o gasto de quem pagou a conta (ou saiu dele, se negativo). `created` diz que esse gasto nasceu
// agora. Null quando não há gasto para onde ir: uma cobrança direta, por exemplo.
function movedIn(steps) {
  const moves = steps.map(({ moved }) => moved).filter(Boolean);

  return moves.length ? { cents: sum(moves, ({ cents }) => cents), created: moves.some(({ created }) => created) } : null;
}

function createCharges({ dateUtils, db, firebaseOps, inbox, isFriend, locks, nicknamesOf, notify, now = () => new Date(), outbox, todayIso, userData }) {
  const { ref, update } = firebaseOps;
  const entries = createChargeEntries({ dateUtils, db, firebaseOps, now, today: todayIso });
  const notices = createChargeNotices({
    canShare: async (viewer, charge) => (await shareable(viewer, charge)).length > 0,
    inbox,
    nicknamesOf,
    notify,
    today: todayIso,
    userData,
  });

  outbox.register(SUBJECT, notices.send);

  // ─── LER ──────────────────────────────────────────────────
  async function listOf(tag) {
    const [sent, received] = await Promise.all([userData.readChild(tag, 'cobrancasEnviadas'), userData.readChild(tag, 'cobrancasRecebidas')]);

    return {
      received: chargesIn(received).filter((charge) => !charge.tagDestino || charge.tagDestino === tag).sort(byCreation),
      sent: chargesIn(sent).filter((charge) => !charge.tagOrigem || charge.tagOrigem === tag).sort(byCreation),
    };
  }

  const waitingOn = async (tag) => decisions(await listOf(tag), { day: todayIso(), nowMs: now().getTime() });
  const matches = (id) => (charge) => charge.id === id || requestIdOf(charge) === id || (isInformed(charge) && paymentIdOf(charge) === id);

  // ─── MUDAR ────────────────────────────────────────────────
  // Toda mudança passa por aqui. Com a conta de quem cobrou travada, lê tudo de novo, decide e grava de uma vez
  // só. Os avisos entram na mesma gravação e saem depois, sem segurar a trava.
  const change = async (side, decide) => await changeAll([side], async ([work], tell) => await decide(work, tell));

  // Uma mudança nos dois sentidos (as contas que cada um cobrou do outro) trava as duas pessoas e grava junto.
  async function changeAll(sides, decide) {
    let prepared = { records: [] };
    let result;

    try {
      result = await locks.run(sides.map(({ creditor }) => `cobrancas_${creditor}`), async () => {
        const told = [];
        const works = [];

        for (const side of sides) {
          works.push(await entries.open(side));
        }

        const answer = await decide(works, (notice) => told.push({ subject: SUBJECT, ...notice }));

        if (told.length) {
          prepared = await outbox.prepare(told);
        }

        const [first, ...others] = works;

        await first.save(Object.assign({}, ...others.map((work) => work.changes()), answer.saves, prepared.changes));

        return { ...answer, charges: answer.charges || inOrder(works.flatMap(({ charges }) => charges)), saves: undefined };
      });
    } catch (error) {
      if (error.code === 'busy') {
        return { code: 'busy' };
      }

      throw error;
    }

    const notified = [];

    for (const record of prepared.records) {
      notified.push({ ok: await outbox.deliver(record), tag: record.para });
    }

    return { ...result, notified: notified.length ? notified.every(({ ok }) => ok) : undefined, told: notified };
  }

  // Acha o pedido (ou a parcela) do lado de quem está pedindo, e só dele: o id de outra pessoa não existe aqui.
  async function act(me, id, role, decide) {
    const { received, sent } = await listOf(me.tag);
    const found = (role === 'credor' ? sent : received).filter([].concat(id).length > 1 || Array.isArray(id)
      ? (charge) => id.some((one) => matches(one)(charge)) : matches(id));

    if (!found.length) {
      return { code: 'not_found' };
    }

    // Um acerto com duas pessoas ao mesmo tempo são dois acertos.
    const [{ tagDestino, tagOrigem }] = found;
    const same = found.filter((charge) => charge.tagOrigem === tagOrigem && charge.tagDestino === tagDestino);

    // `seen` é a conta como estava quando o pedido chegou, antes de esperar a vez dele.
    return await change({ creditor: tagOrigem, debtors: [tagDestino], ids: same.map((charge) => charge.id) }, async (work, tell) => await decide(work, tell, same));
  }

  // O pagamento que esperava resposta já foi respondido por outro caminho: dois toques, dois aparelhos, o WhatsApp e o
  // painel. O que sobra na conta é outro dinheiro, e ninguém falou dele.
  function wasAnswered(charges, seen) {
    const waiting = seen.filter(isInformed).map(paymentIdOf);

    return waiting.length > 0 && !charges.some((charge) => isInformed(charge) && waiting.includes(paymentIdOf(charge)));
  }

  // Uma linha do histórico da cobrança, para entrar junto com a mudança.
  function logged(charge, tipo, por, extra = {}) {
    const next = Object.keys(charge.historico || {}).length + 1;

    return { [`historico/h${String(next).padStart(3, '0')}`]: { em: now().toISOString(), por, tipo, ...extra } };
  }

  // O que dizer quando a cobrança já não está no ponto que a ação pede.
  function whyNot(charges) {
    const [estado] = charges.map(storedEstado);

    return {
      charges,
      code: estado === ESTADOS.CANCELADA ? 'cancelled' : estado === ESTADOS.RECUSADA ? 'refused_before'
        : estado === ESTADOS.PAGA ? 'paid_before' : estado === ESTADOS.INFORMADO ? 'payment_waiting'
          : estado === ESTADOS.CONTESTADA ? 'contested' : estado === ESTADOS.AGUARDANDO_ACEITE ? 'awaiting_answer' : 'accepted_before',
      estado,
    };
  }

  const openOf = (charges) => inOrder(charges).filter((charge) => isOpen(charge, todayIso()));

  // ─── QUEM RECEBEU O PEDIDO ────────────────────────────────
  // Aceitar vale também para uma compra no cartão com a fatura aberta: reconhecer a despesa é uma coisa, e a hora
  // de pagar é outra. É o aceite que coloca a parte da pessoa nos gastos dela.
  //
  // `expected` é o valor que a pessoa viu na tela. Se ele mudou enquanto ela decidia, o aceite era de outra conta.
  async function acceptIn(work, tell, me, { expected = null, promised = null } = {}) {
    const { at, charges } = work;
    const asked = askedIn(charges);

    if (!asked) {
      return whyNot(charges);
    }

    if (expected !== null && expected !== asked.cents) {
      return { code: 'changed' };
    }

    if (asked.isRaise) {
      const raised = asked.charges;
      const from = sum(raised, valorCobradoCents);

      for (const charge of raised) {
        await revalue(work, charge, toCents(charge.ajuste.para), me.tag, { ajuste: null });
      }

      const to = sum(charges.filter(({ id }) => raised.some((charge) => charge.id === id)), valorCobradoCents);

      tell({ dados: { de: from, lado: 'credor', para: to }, de: me.tag, para: raised[0].tagOrigem, pedido: requestIdOf(raised[0]), tipo: 'ajuste_aceito', valor: fromCents(to) });

      return { cents: to, code: 'adjusted' };
    }

    const waiting = asked.charges;
    const recognized = waiting.every(isUnrecognized);

    for (const charge of waiting) {
      const fields = {
        ...(charge.aceitaEm ? {} : { aceitaEm: at, respondedAt: at }),
        ...(isContested(charge) ? { contestacao: { ...charge.contestacao, resolvidaEm: at, resultado: 'retirada' } } : {}),
        ...(promised ? { promessa: { data: promised, em: at } } : {}),
        ...logged(charge, 'aceita', me.tag),
        estadoAnterior: null,
      };
      const estado = storedEstado(charge) === ESTADOS.PAGA ? ESTADOS.PAGA : baseEstado({ ...charge, ...fields }, todayIso());

      await work.move(charge, estado, fields);
    }

    if (!recognized) {
      tell({
        dados: { lado: 'credor', ...(promised ? { promessa: promised } : {}) },
        de: me.tag, para: waiting[0].tagOrigem, pedido: requestIdOf(waiting[0]), tipo: 'cobranca_aceita', valor: fromCents(sum(waiting, valorCobradoCents)),
      });
    }

    return { code: recognized ? 'recognized' : 'accepted', promised };
  }

  // O aviso respondido sai da fila de quem respondeu. Se nada foi decidido ainda, ele continua valendo.
  async function finish(result, me, kind) {
    if (result.charges?.length && !UNDECIDED.has(result.code)) {
      await inbox.close(me.tag, kind, requestIdOf(result.charges[0]));
    }

    return result;
  }

  const accept = async (me, id, options) => await finish(await act(me, id, 'devedor', (work, tell) => acceptIn(work, tell, me, options)), me, 'cobranca');

  // Recusar devolve a parte para quem pagou a conta. Depois de aceita, a cobrança se contesta ou se paga.
  async function refuse(me, id, { reason = null } = {}) {
    return await finish(await act(me, id, 'devedor', async (work, tell) => {
      const { at, charges } = work;
      const [first] = charges;
      const raised = charges.filter((charge) => charge.ajuste && isOpen(charge));

      if (raised.length) {
        for (const charge of raised) {
          work.charges[work.charges.indexOf(charge)] = work.editCharge(charge, { ajuste: null, ...logged(charge, 'ajuste_recusado', me.tag), updatedAt: at });
        }

        const to = sum(raised, valorCobradoCents);

        tell({ dados: { de: sum(raised, (charge) => toCents(charge.ajuste.para)), lado: 'credor', para: to }, de: me.tag, para: first.tagOrigem, pedido: requestIdOf(first), tipo: 'ajuste_recusado' });

        return { cents: to, code: 'kept' };
      }

      const unrecognized = charges.filter(isUnrecognized);

      if (unrecognized.length) {
        for (const charge of unrecognized) {
          work.charges[work.charges.indexOf(charge)] = work.editCharge(charge, { naoReconhecidaEm: at, ...logged(charge, 'pagamento_nao_reconhecido', me.tag), updatedAt: at });
        }

        tell({ dados: { lado: 'credor', valor: sum(unrecognized, valorPagoCents) }, de: me.tag, para: first.tagOrigem, pedido: requestIdOf(first), tipo: 'pagamento_nao_reconhecido' });

        return { code: 'unrecognized' };
      }

      const waiting = charges.filter((charge) => !wasAccepted(charge) && (isContested(charge) || storedEstado(charge) === ESTADOS.AGUARDANDO_ACEITE));

      if (!waiting.length) {
        return whyNot(charges);
      }

      for (const charge of waiting) {
        await work.move(charge, ESTADOS.RECUSADA, {
          motivoRecusa: cleanReason(reason),
          recusa: { decidir: work.hasCreditor(charge), em: at, motivo: cleanReason(reason) },
          respondedAt: at,
          ...logged(charge, 'recusada', me.tag),
        }, { returned: saldoCents(charge) });
      }

      tell({ dados: { lado: 'credor' }, de: me.tag, para: first.tagOrigem, pedido: requestIdOf(first), tipo: 'cobranca_recusada', valor: fromCents(sum(waiting, valorCobradoCents)) });

      return { code: 'refused' };
    }), me, 'cobranca');
  }

  // Um valor para o pedido inteiro, ou para cada parcela? "50" em 10x de R$ 60 é por parcela; "500" é o total.
  // Quando os dois fazem sentido, quem pediu escolhe.
  function readScope(open, cents, per) {
    const count = open.length;

    if (count < 2 || per === 'total') {
      return { cents };
    }

    if (per === 'parcela') {
      return { cents: cents * count };
    }

    const total = sum(open, valorCobradoCents);
    const likely = (value, reference) => value >= reference / 4 && value <= reference * 2 && value !== reference;
    const [each, all] = [likely(cents, total / count), likely(cents, total)];

    return each && all ? { options: [{ cents: cents * count, per: 'parcela' }, { cents, per: 'total' }] } : { cents: each ? cents * count : cents };
  }

  // Confere um valor novo e o reparte entre as parcelas abertas, na proporção do que cada uma vale hoje.
  function newValues(open, typed, per) {
    const { cents, options } = readScope(open, typed, per);

    if (options) {
      return { code: 'needs_scope', count: open.length, options };
    }

    const [{ divisaoId, valorTotal }] = open;
    const limit = divisaoId && valorTotal ? toCents(valorTotal) : null;

    if (!Number.isInteger(cents) || cents < open.length) {
      return { code: 'invalid' };
    }

    if (limit !== null && cents > limit) {
      return { cents, code: 'too_high', limitCents: limit };
    }

    if (cents === sum(open, valorCobradoCents)) {
      return { cents, code: 'same_value' };
    }

    if (cents < sum(open, valorPagoCents)) {
      return { cents, code: 'below_paid', paidCents: sum(open, valorPagoCents) };
    }

    const parts = shareByWeight(cents, open.map(valorCobradoCents));

    return { cents, code: null, parts };
  }

  async function contest(me, id, { cents = null, per = null, reason = null } = {}) {
    return await finish(await act(me, id, 'devedor', async (work, tell) => {
      const { at, charges } = work;
      const open = openOf(charges);

      if (!open.length || open.some(isInformed)) {
        return whyNot(open.length ? open.filter(isInformed) : charges);
      }

      const values = cents === null ? { code: null, parts: null } : newValues(open, cents, per);

      if (values.code) {
        return values;
      }

      // Dizer a mesma coisa outra vez não é outra contestação: a pessoa já foi avisada desta.
      if (open.every((charge, index) => isContested(charge) && charge.contestacao.motivo === cleanReason(reason) &&
        (values.parts ? toCents(charge.contestacao.valorSugerido) === values.parts[index] : !charge.contestacao.valorSugerido))) {
        return { charges: open, code: 'said_before' };
      }

      for (const [index, charge] of open.entries()) {
        await work.move(charge, ESTADOS.CONTESTADA, {
          ajuste: null,
          contestacao: { em: at, motivo: cleanReason(reason), valorSugerido: values.parts ? fromCents(values.parts[index]) : null },
          estadoAnterior: isContested(charge) ? charge.estadoAnterior || null : storedEstado(charge),
          ...logged(charge, 'contestada', me.tag, values.parts ? { valor: fromCents(values.parts[index]) } : {}),
        });
      }

      tell({ dados: { lado: 'credor' }, de: me.tag, para: open[0].tagOrigem, pedido: requestIdOf(open[0]), tipo: 'cobranca_contestada', valor: values.parts ? fromCents(values.cents) : null });

      return { cents: values.cents ?? null, code: 'contested' };
    }), me, 'cobranca');
  }

  // "Vou pagar amanhã": reconhece a despesa e combina um dia. O bot lembra a pessoa nesse dia. Com `accepts: false`, uma
  // conta que ainda espera resposta não é aceita junto.
  async function promise(me, id, { accepts = true, date }) {
    return await finish(await act(me, id, 'devedor', async (work, tell) => {
      const { at, charges } = work;

      if (charges.some((charge) => charge.ajuste || storedEstado(charge) === ESTADOS.AGUARDANDO_ACEITE)) {
        return accepts ? await acceptIn(work, tell, me, { promised: date }) : { code: 'awaiting_answer' };
      }

      const payable = openOf(charges).filter((charge) => isPayable(charge, todayIso()));

      if (!payable.length) {
        return whyNot(charges);
      }

      if (payable.every((charge) => charge.promessa?.data === date)) {
        return { code: 'said_before', promised: date };
      }

      for (const charge of payable) {
        work.charges[work.charges.indexOf(charge)] = work.editCharge(charge, { promessa: { data: date, em: at }, ...logged(charge, 'promessa', me.tag, { data: date }), updatedAt: at });
      }

      tell({ dados: { ids: payable.map((charge) => charge.id), lado: 'credor', promessa: date }, de: me.tag, para: payable[0].tagOrigem, pedido: requestIdOf(payable[0]), tipo: 'promessa' });

      return { code: 'promised', promised: date };
    }), me, 'cobranca');
  }

  // ─── PAGAR ────────────────────────────────────────────────
  // Reparte um pagamento entre as cobranças, da que vence primeiro para a última.
  function allocate(charges, cents) {
    let left = cents;

    return charges.map((charge) => {
      const part = Math.min(left, saldoCents(charge));

      left -= part;

      return { charge, part };
    }).filter(({ part }) => part > 0);
  }

  const byDue = (charges) => [...charges].sort((a, b) => String(a.vencimento || a.data || '').localeCompare(String(b.vencimento || b.data || '')) ||
    (Number(a.parcelaNum) || 0) - (Number(b.parcelaNum) || 0));

  // "Já paguei": quem cobrou ainda precisa confirmar que o dinheiro chegou. Sem dizer o valor, um pedido com
  // parcelas vale pela próxima; uma lista de cobranças vale por todas.
  //
  // `as` é o código que o pagamento vai ter, quando quem pede já tem um: o mesmo pedido, repetido, encontra o pagamento
  // que já anotou, mesmo depois de um reinício.
  async function reportPayment(me, id, { as = null, cents = null } = {}) {
    return await finish(await act(me, id, 'devedor', async (work, tell) => {
      const { at, charges } = work;

      if (hasPayment(charges, as)) {
        return { charges, code: 'registered_before', payment: as };
      }

      const payable = byDue(charges.filter((charge) => isPayable(charge, todayIso())));

      if (!payable.length) {
        return whyNot(charges.some((charge) => isOpen(charge)) ? charges.filter((charge) => isOpen(charge)) : charges);
      }

      const total = sum(payable, saldoCents);
      const amount = cents ?? (Array.isArray(id) ? total : dueCents(payable[0]));

      if (!(amount > 0)) {
        return { code: 'invalid' };
      }

      if (amount > total) {
        return { balanceCents: total, code: 'too_high' };
      }

      const payment = as || newPaymentId(now());
      const parts = allocate(payable, amount);
      // A outra pessoa apagou a conta dela: não há quem confirme, e o que vale é a palavra de quem pagou.
      const alone = !work.hasCreditor(payable[0]);

      for (const { charge, part } of parts) {
        const accepted = charge.aceitaEm ? {} : { aceitaEm: at, respondedAt: at };

        if (alone) {
          await settle(work, { ...charge, ...accepted }, part, { by: me.tag, fields: accepted, payment });
        } else {
          await work.move(charge, ESTADOS.INFORMADO, {
            ...accepted,
            estadoAnterior: storedEstado(charge),
            pagamentoInformado: { em: at, id: payment, valor: fromCents(part) },
            ...logged(charge, 'pagamento_informado', me.tag, { valor: fromCents(part) }),
          });
        }
      }

      if (!alone) {
        tell({
          dados: { ids: parts.map(({ charge }) => charge.id), lado: 'credor' },
          de: me.tag, para: payable[0].tagOrigem, pedido: payment, tipo: 'pagamento_informado', valor: fromCents(amount),
        });
      }

      return { amountCents: amount, code: alone ? 'settled_alone' : 'reported', paid: parts.map(({ charge }) => charge.id), payment, remainingCents: total - amount };
    }), me, 'cobranca');
  }

  // Anota um pagamento confirmado em uma cobrança. Quem ainda não aceitou não ganha gasto nenhum por isso.
  // `netted` é o acerto em que as contas dos dois lados se compensaram, sem dinheiro trocar de mão.
  async function settle(work, charge, part, { by, fields = {}, netted = null, payment }) {
    const { at } = work;
    const paid = valorPagoCents(charge) + part;
    const done = paid >= valorCobradoCents(charge);
    const number = String(Object.keys(charge.pagamentos || {}).length + 1).padStart(2, '0');
    const paymentId = `pg${number}_${now().getTime().toString(36)}`;
    const next = { ...charge, ...fields, valorPago: fromCents(paid) };

    return await work.move(charge, done ? ESTADOS.PAGA : baseEstado(next, todayIso()), {
      ...fields,
      ajuste: null,
      estadoAnterior: null,
      pagamentoInformado: null,
      ...(done ? { paidAt: at, promessa: null } : nextDue(charge, next)),
      // O que foi pago muda o saldo de que a proposta de parcelas falava.
      ...(charge.planoProposto ? { planoProposto: null } : {}),
      [`pagamentos/${paymentId}`]: {
        confirmadoEm: at, id: payment, informadoEm: charge.pagamentoInformado?.em || null, valor: fromCents(part), ...(netted ? { acertoId: netted } : {}),
      },
      valorPago: fromCents(paid),
      ...logged(charge, netted ? 'compensada' : 'pagamento_confirmado', by, { valor: fromCents(part) }),
    }, { paymentId });
  }

  // O dinheiro chegou. Sem valor, vale o que a pessoa disse que pagou (ou o que falta, se ela não disse nada).
  // Vários pagamentos parciais somam até quitar.
  async function confirmPayment(me, id, { as = null, cents = null } = {}) {
    const result = await act(me, id, 'credor', async (work, tell, seen) => {
      const { charges } = work;

      if (hasPayment(charges, as)) {
        return { charges, code: 'registered_before', payment: as };
      }

      if (wasAnswered(charges, seen)) {
        return { charges, code: 'answered_before' };
      }

      const informed = charges.filter(isInformed);
      const target = byDue(informed.length ? informed : charges.filter((charge) => isPayable(charge, todayIso())));

      if (!target.length) {
        return whyNot(charges.some((charge) => isOpen(charge)) ? charges.filter((charge) => isOpen(charge)) : charges);
      }

      const total = sum(target, saldoCents);
      const said = sum(informed, (charge) => toCents(charge.pagamentoInformado?.valor)) || (Array.isArray(id) ? total : dueCents(target[0]));
      const amount = cents ?? Math.min(said, total);

      if (!(amount > 0)) {
        return { code: 'invalid' };
      }

      if (amount > total) {
        return { balanceCents: total, code: 'too_high' };
      }

      // Cada cobrança recebe primeiro o que foi informado para ela; o que sobrar segue para as próximas.
      const payment = informed.length ? paymentIdOf(informed[0]) : as || newPaymentId(now());
      const share = new Map();
      let left = amount;

      target.forEach((charge) => {
        const part = Math.min(left, toCents(charge.pagamentoInformado?.valor) || saldoCents(charge), saldoCents(charge));

        share.set(charge.id, part);
        left -= part;
      });
      target.forEach((charge) => {
        const extra = Math.min(left, saldoCents(charge) - share.get(charge.id));

        share.set(charge.id, share.get(charge.id) + extra);
        left -= extra;
      });

      for (const charge of target) {
        if (share.get(charge.id) > 0) {
          await settle(work, charge, share.get(charge.id), { by: me.tag, payment });
        } else if (isInformed(charge)) {
          await work.move(charge, baseEstado(charge, todayIso()), { estadoAnterior: null, pagamentoInformado: null });
        }
      }

      const after = work.charges.filter((charge) => share.get(charge.id) > 0);
      const remaining = sum(after, saldoCents);

      tell({
        dados: { falta: remaining, ids: after.map((charge) => charge.id), lado: 'devedor', valor: amount },
        de: me.tag, para: target[0].tagDestino, pedido: requestIdOf(after[0]), tipo: 'pagamento_confirmado', valor: fromCents(amount),
      });

      return { amountCents: amount, charges: after, code: remaining ? 'partially_paid' : 'paid', payment, remainingCents: remaining };
    });

    if (result.payment) {
      await inbox.close(me.tag, 'pagamento', result.payment);
    }

    return result;
  }

  async function denyPayment(me, id) {
    let payment = null;
    const result = await act(me, id, 'credor', async (work, tell, seen) => {
      const informed = work.charges.filter(isInformed);

      if (wasAnswered(work.charges, seen)) {
        return { charges: work.charges, code: 'answered_before' };
      }

      if (!informed.length) {
        return whyNot(work.charges);
      }

      payment = paymentIdOf(informed[0]);

      const cents = sum(informed, (charge) => toCents(charge.pagamentoInformado?.valor));

      for (const charge of informed) {
        await work.move(charge, baseEstado(charge, todayIso()), { estadoAnterior: null, pagamentoInformado: null, ...logged(charge, 'pagamento_negado', me.tag, { valor: charge.pagamentoInformado?.valor ?? null }) });
      }

      tell({
        dados: { ids: informed.map((charge) => charge.id), lado: 'devedor', valor: cents },
        de: me.tag, para: informed[0].tagDestino, pedido: requestIdOf(informed[0]), tipo: 'pagamento_negado', valor: fromCents(cents),
      });

      return { amountCents: cents, code: 'denied' };
    });

    if (payment) {
      await inbox.close(me.tag, 'pagamento', payment);
    }

    return result;
  }

  // ─── QUEM COBROU ──────────────────────────────────────────
  // Troca o valor de uma cobrança e guarda o anterior. A diferença vai para o gasto de quem pagou, ou sai dele.
  async function revalue(work, charge, cents, by, fields = {}, estado = null) {
    const from = valorCobradoCents(charge);
    const number = String(Object.keys(charge.historicoValores || {}).length + 1).padStart(2, '0');
    const next = { ...charge, ...fields, valorCobrado: fromCents(cents) };
    const target = estado || baseEstado(next, todayIso());

    return await work.move(charge, target, {
      ajuste: null,
      estadoAnterior: null,
      ...fields,
      ...(target === ESTADOS.PAGA && !charge.paidAt ? { paidAt: work.at } : {}),
      ...(charge.plano || charge.planoProposto ? { plano: replan(charge, cents), planoProposto: null } : {}),
      [`historicoValores/h${number}_${now().getTime().toString(36)}`]: { de: fromCents(from), em: work.at, para: fromCents(cents) },
      valorCobrado: fromCents(cents),
      valorOriginal: charge.valorOriginal ?? charge.valorCobrado,
      ...logged(charge, 'valor_alterado', by, { de: fromCents(from), valor: fromCents(cents) }),
      // O que foi recusado já tinha voltado inteiro para quem pagou.
    }, { returned: storedEstado(charge) === ESTADOS.RECUSADA ? valorPagoCents(charge) - cents : from - cents });
  }

  const resolved = (charge, at, resultado) => (charge.contestacao && !charge.contestacao.resolvidaEm
    ? { contestacao: { ...charge.contestacao, resolvidaEm: at, resultado } } : {});

  const suggestedCents = (charge) => (charge.contestacao?.valorSugerido ? toCents(charge.contestacao.valorSugerido) : null);

  // Concordar com o valor sugerido fecha o acordo: quem sugeriu já disse que aquele é o valor certo.
  async function agree(work, tell, contested, me) {
    const { at } = work;
    const from = sum(contested, valorCobradoCents);
    const to = sum(contested, suggestedCents);
    const steps = [];

    for (const charge of contested) {
      steps.push(await revalue(work, charge, suggestedCents(charge), me.tag, {
        ...(charge.aceitaEm ? {} : { aceitaEm: at, respondedAt: at }), ...resolved(charge, at, 'aprovada'),
      }));
    }

    tell({ dados: { de: from, lado: 'devedor', para: to }, de: me.tag, para: contested[0].tagDestino, pedido: requestIdOf(contested[0]), tipo: 'valor_aceito', valor: fromCents(to) });

    return { cents: to, code: 'approved', fromCents: from, moved: movedIn(steps), returnedCents: from - to };
  }

  // `expected` é o valor que quem cobrou viu.
  async function approve(me, id, { expected = null } = {}) {
    return await finish(await act(me, id, 'credor', async (work, tell) => {
      const { charges } = work;
      const contested = charges.filter(isContested);

      if (!contested.length) {
        return whyNot(charges);
      }

      if (contested.some((charge) => suggestedCents(charge) === null)) {
        return { code: 'needs_value' };
      }

      const to = sum(contested, suggestedCents);

      if (expected !== null && expected !== to) {
        return { code: 'changed' };
      }

      if (to < sum(contested, valorPagoCents)) {
        return { code: 'below_paid', paidCents: sum(contested, valorPagoCents) };
      }

      return await agree(work, tell, contested, me);
    }), me, 'contestacao');
  }

  // Outro valor, dito por quem cobrou. Baixar o que a pessoa já aceitou vale na hora; aumentar, ou refazer o que
  // foi recusado, só vale quando ela aceitar.
  async function propose(me, id, { cents, per = null, reason = null } = {}) {
    const result = await act(me, id, 'credor', async (work, tell) => {
      const { at, charges } = work;
      const open = openOf(charges);
      const target = open.length ? open : inOrder(charges).filter((charge) => storedEstado(charge) === ESTADOS.RECUSADA);
      const [first] = target;

      if (!target.length || target.some(isInformed)) {
        return whyNot(target.length ? target.filter(isInformed) : charges);
      }

      const again = !open.length;

      if (again && !(await isFriend(me.tag, first.tagDestino))) {
        return { code: 'not_friends' };
      }

      if (again && (Number(first.reenvios) || 0) >= MAX_RESENDS) {
        return { code: 'limit' };
      }

      const values = newValues(target, cents, per);

      // Refazer com o mesmo valor é pedir de novo: a pessoa pode ter recusado por engano.
      if (values.code && !(again && values.code === 'same_value')) {
        return values;
      }

      const from = sum(target, valorCobradoCents);
      const parts = values.parts || target.map(valorCobradoCents);

      // Cobrar o mesmo valor que a pessoa sugeriu é concordar com ela: não há por que pedir outra resposta.
      if (target.every((charge, index) => isContested(charge) && suggestedCents(charge) === parts[index])) {
        return await agree(work, tell, target, me);
      }

      const accepted = target.every(wasAccepted);
      const pedido = requestIdOf(first);
      const notice = { de: me.tag, para: first.tagDestino, pedido, valor: fromCents(values.cents) };

      if (accepted && values.cents > from) {
        if (target.every((charge, index) => charge.ajuste && charge.ajuste.motivo === cleanReason(reason) && toCents(charge.ajuste.para) === parts[index])) {
          return { charges: target, code: 'said_before' };
        }

        for (const [index, charge] of target.entries()) {
          await work.move(charge, baseEstado(charge, todayIso()), {
            ajuste: { em: at, motivo: cleanReason(reason), para: fromCents(parts[index]) },
            estadoAnterior: null,
            ...resolved(charge, at, 'nova_proposta'),
            ...logged(charge, 'ajuste_pedido', me.tag, { valor: fromCents(parts[index]) }),
          });
        }

        tell({ ...notice, dados: { lado: 'devedor' }, tipo: 'ajuste_pedido' });

        return { cents: values.cents, code: 'proposed', fromCents: from };
      }

      const steps = [];

      for (const [index, charge] of target.entries()) {
        steps.push(await revalue(work, charge, parts[index], me.tag, {
          ...resolved(charge, at, 'nova_proposta'),
          ...(again ? { motivoRecusa: null, recusa: null, reenvios: (Number(charge.reenvios) || 0) + 1, respondedAt: null } : {}),
        }));
      }

      tell({ ...notice, dados: { de: from, lado: 'devedor', para: values.cents }, tipo: accepted ? 'cobranca_reduzida' : again && values.cents === from ? 'cobranca_nova' : 'cobranca_novo_valor' });

      return { cents: values.cents, code: accepted ? 'lowered' : 'resent', fromCents: from, moved: movedIn(steps), returnedCents: again ? 0 : from - values.cents };
    });

    await finish(result, me, 'contestacao');

    return await finish(result, me, 'recusa');
  }

  // O valor fica como está. Quem não tinha aceitado continua com a decisão de aceitar ou recusar.
  async function keep(me, id) {
    return await finish(await act(me, id, 'credor', async (work, tell) => {
      const { at, charges } = work;
      const contested = charges.filter(isContested);

      if (!contested.length) {
        return whyNot(charges);
      }

      for (const charge of contested) {
        await work.move(charge, baseEstado(charge, todayIso()), { estadoAnterior: null, ...resolved(charge, at, 'mantida'), ...logged(charge, 'mantida', me.tag) });
      }

      const cents = sum(contested, valorCobradoCents);

      tell({ dados: { lado: 'devedor' }, de: me.tag, para: contested[0].tagDestino, pedido: requestIdOf(contested[0]), tipo: 'cobranca_mantida', valor: fromCents(cents) });

      return { cents, code: 'kept' };
    }), me, 'contestacao');
  }

  async function cancel(me, id) {
    const result = await act(me, id, 'credor', async (work, tell) => {
      const { at, charges } = work;
      const open = openOf(charges);

      if (!open.length) {
        return whyNot(charges);
      }

      const balance = sum(open, saldoCents);
      const paid = sum(open, valorPagoCents);

      const steps = [];

      for (const charge of open) {
        steps.push(await work.move(charge, ESTADOS.CANCELADA, { ajuste: null, canceladaEm: at, pagamentoInformado: null, promessa: null, ...logged(charge, 'cancelada', me.tag) }, { returned: saldoCents(charge) }));
      }

      tell({
        dados: { ids: open.map((charge) => charge.id), lado: 'devedor', pago: paid, saldo: balance },
        de: me.tag, para: open[0].tagDestino, pedido: requestIdOf(open[0]), tipo: 'cobranca_cancelada', valor: fromCents(balance),
      });

      return { code: 'cancelled_now', moved: movedIn(steps), payments: open.filter(isInformed).map(paymentIdOf), paidCents: paid, returnedCents: balance };
    });

    if (result.code === 'cancelled_now') {
      const [first] = result.charges;

      await Promise.all([
        inbox.close(first.tagDestino, 'cobranca', requestIdOf(first)),
        inbox.close(me.tag, 'contestacao', requestIdOf(first)),
        ...result.payments.map((payment) => inbox.close(me.tag, 'pagamento', payment)),
      ]);
    }

    return result;
  }

  // ─── A PARTE RECUSADA ─────────────────────────────────────
  // Quem continua na mesma conta e pode dividir o que alguém recusou.
  async function shareable(tag, refused) {
    if (!refused?.divisaoId) {
      return [];
    }

    const { sent } = await listOf(tag);
    const others = sent.filter((charge) => charge.divisaoId === refused.divisaoId && charge.tagDestino !== refused.tagDestino && isOpen(charge) &&
      !isContested(charge) && !isInformed(charge) && !charge.ajuste);

    return [...groupBy(others, requestIdOf)].map(([id, charges]) => ({ charges: inOrder(charges), id, tag: charges[0].tagDestino }));
  }

  // Como ficaria a divisão se a parte recusada fosse repartida entre quem ficou. Só mostra, não muda nada.
  async function planSharing(me, id) {
    const { sent } = await listOf(me.tag);
    const refused = inOrder(sent.filter((charge) => requestIdOf(charge) === id && storedEstado(charge) === ESTADOS.RECUSADA));

    if (!refused.length) {
      return { code: 'not_found' };
    }

    const others = await shareable(me.tag, refused[0]);

    if (!others.length) {
      return { code: 'no_one', refused };
    }

    const split = await userData.readChild(me.tag, `divisoes/${refused[0].divisaoId}`);
    const cents = sum(refused, saldoCents);
    const joins = split?.pagadorParticipa !== false;
    const parts = shareOut(cents, others.length + (joins ? 1 : 0));
    const mineCents = joins ? parts[0] : 0;
    const changes = others.map((other, index) => ({
      ...other,
      addedCents: parts[index + (joins ? 1 : 0)],
      fromCents: sum(other.charges, valorCobradoCents),
      toCents: sum(other.charges, valorCobradoCents) + parts[index + (joins ? 1 : 0)],
    }));

    return {
      cents,
      code: 'plan',
      // Muda quando qualquer valor mostrado muda: quem confirma diz com qual conta concordou.
      key: createHash('sha256').update(JSON.stringify([cents, mineCents, changes.map(({ id: request, toCents }) => [request, toCents])])).digest('base64url').slice(0, 22),
      mineCents,
      others: changes,
      refused,
    };
  }

  // `key` é a conta que a pessoa viu em planSharing: se ela mudou, nada é enviado.
  async function shareRefused(me, id, { key = null } = {}) {
    const plan = await planSharing(me, id);

    if (plan.code !== 'plan') {
      return plan;
    }

    if (key && key !== plan.key) {
      return { ...plan, code: 'changed' };
    }

    const ids = [...plan.refused, ...plan.others.flatMap(({ charges }) => charges)].map((charge) => charge.id);
    const debtors = [plan.refused[0].tagDestino, ...plan.others.map(({ tag }) => tag)];
    const result = await change({ creditor: me.tag, debtors, ids }, async (work, tell) => {
      const { at } = work;
      const now_ = (charge) => work.charges.find((item) => item.id === charge.id);

      // Entre mostrar a conta e a pessoa confirmar, alguém pode ter respondido: aí a conta é outra.
      if (plan.refused.some((charge) => !now_(charge)?.recusa?.decidir) || plan.others.some(({ charges, fromCents: from }) =>
        charges.some((charge) => !isOpen(now_(charge)) || isContested(now_(charge)) || isInformed(now_(charge))) || sum(charges.map(now_), valorCobradoCents) !== from)) {
        return { code: 'changed' };
      }

      for (const other of plan.others) {
        const charges = other.charges.map(now_);
        const parts = shareByWeight(other.toCents, charges.map(valorCobradoCents));
        const accepted = charges.every(wasAccepted);

        for (const [index, charge] of charges.entries()) {
          if (accepted) {
            work.charges[work.charges.indexOf(charge)] = work.editCharge(charge, {
              ajuste: { em: at, motivo: 'redistribuicao', para: fromCents(parts[index]) }, updatedAt: at,
              ...logged(charge, 'ajuste_pedido', me.tag, { valor: fromCents(parts[index]) }),
            });
          } else {
            await revalue(work, charge, parts[index], me.tag);
          }
        }

        tell({
          dados: accepted ? { lado: 'devedor' } : { de: other.fromCents, lado: 'devedor', para: other.toCents },
          de: me.tag, para: other.tag, pedido: other.id, tipo: accepted ? 'ajuste_pedido' : 'cobranca_novo_valor', valor: fromCents(other.toCents),
        });
      }

      decided(work, plan.refused.map(now_), 'redistribuida', me.tag);

      return { code: 'shared', plan };
    });

    if (result.code === 'shared') {
      await inbox.close(me.tag, 'recusa', id);
    }

    return result;
  }

  function decided(work, charges, resultado, by) {
    charges.forEach((charge) => {
      work.charges[work.charges.indexOf(charge)] = work.editCharge(charge, {
        recusa: { ...charge.recusa, decidir: null, resolvidaEm: work.at, resultado }, updatedAt: work.at, ...logged(charge, resultado, by),
      });
    });
  }

  // "Deixa comigo": a parte recusada já está no gasto de quem pagou, e não há mais nada a decidir.
  async function absorb(me, id) {
    return await finish(await act(me, id, 'credor', async (work) => {
      const refused = work.charges.filter((charge) => charge.recusa?.decidir);

      if (!refused.length) {
        return whyNot(work.charges);
      }

      decided(work, refused, 'assumida', me.tag);

      return { cents: sum(refused, saldoCents), code: 'absorbed' };
    }), me, 'recusa');
  }

  // ─── LEMBRAR ──────────────────────────────────────────────
  const silencedBy = async (charge) => charge.lembretesSilenciados === true ||
    (await userData.readChild(charge.tagDestino, 'preferencias/lembretes'))?.silenciados === true;

  // Um lembrete por dia, no máximo. Quem ainda não respondeu recebe o pedido de novo, com as opções.
  async function remind(me, id) {
    return await act(me, id, 'credor', async (work, tell) => {
      const open = openOf(work.charges);

      if (!open.length || open.every(isInformed) || open.some(isContested)) {
        return whyNot(open.length ? open : work.charges);
      }

      if (await silencedBy(open[0])) {
        return { code: 'silenced' };
      }

      const target = open.filter((charge) => !isInformed(charge));
      const last = Math.max(...target.map((charge) => Date.parse(charge.lembretes?.ultimoManualEm) || 0));

      if (now().getTime() - last < REMINDER_MS) {
        return { code: 'too_soon', until: new Date(last + REMINDER_MS).toISOString() };
      }

      // De uma compra parcelada já aceita, lembra só o que já dá para pagar (ou a próxima parcela).
      const ready = target.filter((charge) => !wasAccepted(charge) || !hasInvoice(charge) || String(charge.fechamentoPrevisto) <= todayIso());
      const chosen = ready.length ? ready : target.slice(0, 1);

      chosen.forEach((charge) => {
        work.charges[work.charges.indexOf(charge)] = work.editCharge(charge, { 'lembretes/ultimoManualEm': work.at, ...logged(charge, 'lembrete', me.tag) });
      });
      tell({
        dados: { ids: chosen.map((charge) => charge.id), lado: 'devedor', motivo: 'manual' },
        de: me.tag, para: chosen[0].tagDestino, pedido: requestIdOf(chosen[0]), tipo: 'lembrete', valor: fromCents(sum(chosen, saldoCents)),
      });

      return { charges: chosen, code: 'reminded' };
    });
  }

  // Como a pessoa quer ser lembrada do que deve: quantos dias antes, e de quantos em quantos dias depois de vencer.
  // Zero é "não". Sem escolher nada, ela recebe só o lembrete do dia.
  async function reminderSettings(tag) {
    const saved = (await userData.readChild(tag, 'preferencias/lembretes')) || {};

    return { before: Number(saved.antes) || 0, muted: saved.silenciados === true, repeat: Number(saved.repetir) || 0 };
  }

  async function setReminders(me, { before = null, muted = null, repeat = null }) {
    const isDay = (value, max) => value === null || (Number.isInteger(value) && value >= 0 && value <= max);

    if (!isDay(before, 15) || !isDay(repeat, 30)) {
      return { code: 'invalid' };
    }

    const base = `${userPath(me.tag)}/preferencias/lembretes`;
    const changes = { ...(before === null ? {} : { [`${base}/antes`]: before }), ...(repeat === null ? {} : { [`${base}/repetir`]: repeat }) };

    if (Object.keys(changes).length) {
      await update(ref(db), changes);
    }

    if (muted !== null) {
      await mute(me, null, muted);
    }

    return { code: 'saved', settings: await reminderSettings(me.tag) };
  }

  // Várias de uma vez, uma pessoa por vez (`requests` são as parcelas de cada uma): o que está em aberto é cancelado, e a
  // parte que alguém já recusou fica com quem pagou. Se parar no meio, pedir de novo continua de onde parou.
  async function cancelEach(me, requests) {
    const results = [];

    for (const list of requests) {
      results.push(await (list.some(({ recusa }) => recusa?.decidir) ? absorb : cancel)(me, list.map(({ id }) => id)));
    }

    return results;
  }

  // Quem deve pode calar os lembretes de uma cobrança, ou de todas. A pendência continua aparecendo nas listas.
  async function mute(me, id, value) {
    if (id) {
      return await act(me, id, 'devedor', async (work) => {
        const others = work.charges.filter((charge) => Boolean(charge.lembretesSilenciados) !== value);

        others.forEach((charge) => {
          work.charges[work.charges.indexOf(charge)] = work.editCharge(charge, { lembretesSilenciados: value, updatedAt: work.at });
        });

        return { changed: others.length > 0, code: value ? 'muted' : 'unmuted' };
      });
    }

    const { received } = await listOf(me.tag);

    await update(ref(db), { [`${userPath(me.tag)}/preferencias/lembretes/silenciados`]: value });

    for (const [, charges] of groupBy(received.filter((charge) => isOpen(charge) && Boolean(charge.lembretesSilenciados) !== value), ({ tagOrigem }) => tagOrigem)) {
      await mute(me, charges.map((charge) => charge.id), value);
    }

    return { code: value ? 'muted' : 'unmuted' };
  }

  // ─── A FATURA E O CALENDÁRIO ──────────────────────────────
  // Só a cobrança já aceita vira "a pagar" quando a fatura fecha. A que ainda espera resposta ganha um lembrete.
  // `tellPeople` separa a mudança do aviso: uma consulta pode atualizar o estado antes de o aviso sair.
  async function closeInvoices(tag, { force = null, tellPeople = true } = {}) {
    const day = todayIso();
    const { sent } = await listOf(tag);
    const recent = new Date(Date.parse(`${day}T12:00:00Z`) - 3 * 86400000).toISOString().slice(0, 10);
    const isDue = (charge) => isOpen(charge) && hasInvoice(charge) && (force ? force.has(charge.id) : String(charge.fechamentoPrevisto) <= day);
    const toMove = sent.filter((charge) => isDue(charge) && storedEstado(charge) === ESTADOS.AGUARDANDO_FECHAMENTO);
    const toTell = tellPeople ? sent.filter((charge) => isDue(charge) && !charge.lembretes?.fechamentoEnviadoEm && String(charge.fechamentoPrevisto) >= recent) : [];
    const ids = [...new Set([...toMove, ...toTell].map((charge) => charge.id))];

    if (!ids.length) {
      return { closed: 0 };
    }

    const result = await change({ creditor: tag, debtors: [...new Set([...toMove, ...toTell].map((charge) => charge.tagDestino))], ids }, async (work, tell) => {
      let closed = 0;
      const told = [];

      for (const charge of [...work.charges]) {
        let current = charge;

        if (storedEstado(current) === ESTADOS.AGUARDANDO_FECHAMENTO) {
          current = (await work.move(current, ESTADOS.DISPONIVEL, logged(current, 'fatura_fechada', null))).charge;
          closed += 1;
        }

        if (tellPeople && isOpen(current) && !current.lembretes?.fechamentoEnviadoEm && toTell.some(({ id }) => id === current.id)) {
          work.charges[work.charges.findIndex(({ id }) => id === current.id)] = work.editCharge(current, { 'lembretes/fechamentoEnviadoEm': work.at });
          told.push(current);
        }
      }

      for (const [debtor, charges] of groupBy(told.filter((charge) => wasAccepted(charge) && !isInformed(charge) && !isContested(charge)), ({ tagDestino }) => tagDestino)) {
        if (!(await silencedBy(charges[0]))) {
          tell({ dados: { ids: charges.map(({ id }) => id), lado: 'devedor' }, de: tag, para: debtor, pedido: requestIdOf(charges[0]), tipo: 'fatura_fechada' });
        }
      }

      for (const [id, charges] of groupBy(told.filter((charge) => storedEstado(charge) === ESTADOS.AGUARDANDO_ACEITE), requestIdOf)) {
        tell({ dados: { lado: 'devedor', motivo: 'fatura' }, de: tag, para: charges[0].tagDestino, pedido: id, tipo: 'lembrete' });
      }

      const ready = told.filter((charge) => wasAccepted(charge) && !isInformed(charge) && !isContested(charge));

      if (ready.length) {
        tell({ dados: { ids: ready.map(({ id }) => id), lado: 'credor' }, de: tag, para: tag, pedido: requestIdOf(ready[0]), tipo: 'faturas_fechadas' });
      }

      return { closed };
    });

    return { closed: result.closed || 0 };
  }

  // Um lembrete no dia do vencimento, e outro no dia que a própria pessoa combinou. Se o servidor ficou parado
  // nesse dia, vale o seguinte. Quem quiser recebe também alguns dias antes, e de novo enquanto estiver atrasado.
  async function dueReminders(tag) {
    const day = todayIso();
    const { sent } = await listOf(tag);
    const lateness = (iso) => Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${iso}T12:00:00Z`)) / 86400000);
    const isToday = (iso) => Boolean(iso) && [0, 1].includes(lateness(iso));
    const ready = (charge) => wasAccepted(charge) && isPayable(charge, day);
    const wishes = new Map(await Promise.all([...new Set(sent.filter(ready).map(({ tagDestino }) => tagDestino))].map(async (debtor) => [debtor, await reminderSettings(debtor)])));
    const isEarly = (charge) => {
      const { before } = wishes.get(charge.tagDestino);

      return Boolean(before && charge.vencimento) && lateness(charge.vencimento) < 0 && lateness(charge.vencimento) >= -before && !charge.lembretes?.antesEnviadoEm;
    };
    const isLate = (charge) => {
      const { repeat } = wishes.get(charge.tagDestino);
      const last = Math.max(...['atrasoEnviadoEm', 'vencimentoEnviadoEm', 'ultimoManualEm'].map((field) => Date.parse(charge.lembretes?.[field]) || 0));

      return Boolean(repeat && charge.vencimento) && lateness(charge.vencimento) > 1 && !(charge.promessa?.data >= day) &&
        now().getTime() - last > repeat * REMINDER_MS - 12 * 60 * 60 * 1000;
    };
    let count = 0;

    for (const [field, motivo, fits] of [
      ['vencimentoEnviadoEm', 'vencimento', (charge) => isToday(charge.vencimento) && !charge.lembretes?.vencimentoEnviadoEm],
      ['promessaEnviadaEm', 'promessa', (charge) => isToday(charge.promessa?.data) && !charge.lembretes?.promessaEnviadaEm],
      ['antesEnviadoEm', 'antes', isEarly],
      ['atrasoEnviadoEm', 'atraso', isLate],
    ]) {
      const due = sent.filter((charge) => ready(charge) && fits(charge));

      for (const [debtor, charges] of groupBy(due, ({ tagDestino }) => tagDestino)) {
        const result = await change({ creditor: tag, debtors: [debtor], ids: charges.map(({ id }) => id) }, async (work, tell) => {
          const chosen = work.charges.filter((charge) => ready(charge) && fits(charge));

          if (!chosen.length || await silencedBy(chosen[0])) {
            return { code: 'skipped' };
          }

          chosen.forEach((charge) => {
            work.charges[work.charges.indexOf(charge)] = work.editCharge(charge, { [`lembretes/${field}`]: work.at });
          });
          tell({ dados: { ids: chosen.map(({ id }) => id), lado: 'devedor', motivo }, de: tag, para: debtor, pedido: requestIdOf(chosen[0]), tipo: 'lembrete' });

          return { code: 'reminded' };
        });

        count += result.code === 'reminded' ? 1 : 0;
      }
    }

    return { sent: count };
  }

  // A data real de fechamento da fatura, dita por quem tem o cartão: move o ciclo que estava para fechar.
  async function reschedule(tag, dates) {
    const { sent } = await listOf(tag);
    const targets = sent.filter((charge) => dates.has(charge.id));

    if (!targets.length) {
      return { code: 'not_found' };
    }

    return await change({ creditor: tag, debtors: [...new Set(targets.map((charge) => charge.tagDestino))], ids: targets.map((charge) => charge.id) }, async (work) => {
      work.charges.forEach((charge, index) => {
        work.charges[index] = work.editCharge(charge, { ...dates.get(charge.id), updatedAt: work.at });
      });

      return { code: 'rescheduled' };
    });
  }

  return {
    absorb,
    accept,
    approve,
    cancel,
    cancelEach,
    change,
    changeAll,
    closeInvoices,
    confirmPayment,
    contest,
    denyPayment,
    describe: notices.describe,
    dueReminders,
    entries,
    keep,
    listOf,
    logged,
    mute,
    planSharing,
    promise,
    propose,
    refuse,
    remind,
    reminderSettings,
    reportPayment,
    reschedule,
    setReminders,
    settle,
    shareRefused,
    view: (charges, viewer) => viewRequest(charges, viewer, todayIso()),
    waitingOn,
  };
}

module.exports = { MAX_RESENDS, createCharges };
