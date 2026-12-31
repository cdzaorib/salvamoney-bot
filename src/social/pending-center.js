'use strict';

const { chargeTitle } = require('../bot/charge-list');
const { saldoCents, valorCobradoCents, valorPagoCents } = require('../bot/charge-state');
const { firstName, toCents } = require('../bot/finance-utils');
const { inPeriod } = require('../bot/period-text');
const { requestIdOf, sum } = require('./charge-ledger');
const { dueCents } = require('./charge-plan');
const { actionsFor, dueOf, historyOf, isInformed, isUnrecognized, linesIn, openItems, viewRequest } = require('./charge-view');
const { invitedAt } = require('./friendships');

// A central de pendências: tudo o que espera a pessoa, ou espera outra por ela, em uma lista só. Junta as solicitações
// de amizade, as cobranças, os pagamentos, as propostas e as divisões de todo mês. Só lê: quem muda alguma coisa são os
// módulos de cada assunto. O WhatsApp e o painel web partem desta mesma lista, então os dois contam a mesma coisa.
//
//   id        não muda enquanto a pendência existir
//   group     onde ela aparece (GROUPS), type o que ela é, status de quem é a vez
//   person    { tag, name } da outra pessoa; null quando são várias
//   cents     quanto está em jogo; dueNowCents, a parcela da vez de uma dívida combinada em parcelas
//   dates     { created, due, purchase }, dias no calendário da pessoa
//   actions   o que dá para fazer com ela agora
const GROUPS = ['friends', 'proposals', 'monthly', 'answer', 'decide', 'pay', 'receive', 'waiting', 'upcoming'];
const SECTION_GROUP = { decidir: 'decide', esperando: 'waiting', futuras: 'upcoming', pagar: 'pay', receber: 'receive', responder: 'answer' };
const GROUP_STATUS = {
  answer: 'awaiting_you', decide: 'awaiting_you', friends: 'awaiting_you', monthly: 'awaiting_you', pay: 'open', proposals: 'awaiting_you', receive: 'open',
  upcoming: 'upcoming', waiting: 'awaiting_other',
};
const TYPES = {
  answer: ['amount_increase', 'charge_request', 'payment_recognition'],
  decide: ['charge_contested', 'charge_refused', 'payment_confirmation'],
  friends: ['friend_request'],
  monthly: ['recurring_split'],
  pay: ['to_pay'],
  proposals: ['installment_proposal', 'settlement_proposal'],
  receive: ['to_receive'],
  upcoming: ['upcoming_payment', 'upcoming_receipt'],
  waiting: ['charge_sent', 'contest_sent', 'friend_invite', 'friend_request_sent', 'installment_proposal_sent', 'payment_sent', 'settlement_proposal_sent'],
};
const STATUSES = ['awaiting_you', 'awaiting_other', 'open', 'overdue', 'upcoming'];

function typeOf({ charges, kind, section }) {
  const isDebtor = kind === 'acerto' || kind === 'cobranca';

  switch (section) {
    case 'responder': return charges.some(({ ajuste }) => ajuste) ? 'amount_increase' : charges.every(isUnrecognized) ? 'payment_recognition' : 'charge_request';
    case 'decidir': return { contestacao: 'charge_contested', pagamento: 'payment_confirmation', recusa: 'charge_refused' }[kind];
    case 'esperando': return !isDebtor ? 'charge_sent' : charges.every(isInformed) ? 'payment_sent' : 'contest_sent';
    case 'futuras': return isDebtor ? 'upcoming_payment' : 'upcoming_receipt';
    default: return isDebtor ? 'to_pay' : 'to_receive';
  }
}

// O valor de que cada pendência fala: o que foi pedido, o que foi pago ou o que falta.
function centsOf(type, charges) {
  switch (type) {
    case 'amount_increase': return sum(charges, (charge) => (charge.ajuste ? toCents(charge.ajuste.para) : valorCobradoCents(charge)));
    case 'charge_refused': return sum(charges, valorCobradoCents);
    case 'payment_confirmation': case 'payment_sent': return sum(charges, (charge) => toCents(charge.pagamentoInformado?.valor));
    case 'payment_recognition': return sum(charges, valorPagoCents);
    default: return sum(charges, saldoCents);
  }
}

// O que aconteceu com um grupo de cobranças, em ordem. As parcelas mudam juntas, e o mesmo passo vira uma linha só.
function mergedHistory(charges) {
  const steps = new Map();

  charges.flatMap((charge) => historyOf(charge)).forEach((step) => {
    const key = [step.em, step.por, step.tipo, step.data || ''].join('|');
    const known = steps.get(key);

    steps.set(key, known ? { ...known, ...(step.valor === undefined || step.valor === null ? {} : { cents: (known.cents || 0) + toCents(step.valor) }),
      ...(step.de === undefined || step.de === null ? {} : { fromCents: (known.fromCents || 0) + toCents(step.de) }) }
      : {
        at: step.em, by: step.por || null, type: step.tipo, ...(step.valor === undefined || step.valor === null ? {} : { cents: toCents(step.valor) }),
        ...(step.de === undefined || step.de === null ? {} : { fromCents: toCents(step.de) }), ...(step.data ? { date: step.data } : {}),
      });
  });

  return [...steps.values()].sort((a, b) => a.at.localeCompare(b.at));
}

const latest = (...dates) => dates.flat().filter(Boolean).sort().at(-1) || null;

// A ordem da lista: por assunto e, dentro dele, o que vence primeiro. O que não tem dia para vencer vem antes, do mais
// antigo para o mais novo.
const orderOf = ({ createdAt, dates, entry, group, rule }) => [GROUPS.indexOf(group), entry ? dueOf(entry.charges[0]) : rule ? dates.due : '', createdAt || ''];

function byOrder(a, b) {
  const [first, second] = [[...orderOf(a), a.id], [...orderOf(b), b.id]];
  const index = first.findIndex((value, position) => value !== second[position]);

  return index < 0 ? 0 : first[index] < second[index] ? -1 : 1;
}

function createPendingCenter({ charges, dateOf, nicknamesOf, now = () => new Date(), plans, recurring, settlements, social, todayIso }) {
  const dayOf = (at) => (at ? dateOf(at) : null);
  const base = (group, type, id, fields) => ({
    actions: [], charges: null, cents: null, dueNowCents: null, group, id: `${type}:${id}`, ref: null, status: GROUP_STATUS[group], title: null, type, ...fields,
  });

  // ─── AMIZADES ─────────────────────────────────────────────
  async function friendItems(me) {
    const { received, sent, waiting } = await social.overview(me);
    const invite = (friend, group, type, actions) => {
      const at = invitedAt(friend);

      return base(group, type, `${friend.tag}_${at || ''}`, {
        actions, createdAt: at, dates: { created: dayOf(at), due: null, purchase: null }, expiresAt: friend.expiraEm || null, friend,
        history: at ? [{ at, by: group === 'friends' ? friend.tag : me.tag, type: 'enviada' }] : [],
        person: { name: social.nameOf(friend), tag: friend.tag }, ref: `amizade:${friend.tag}`, updatedAt: friend.atualizadoEm || at,
      });
    };

    return [
      ...received.map((friend) => invite(friend, 'friends', 'friend_request', ['accept', 'decline', 'block'])),
      ...sent.map((friend) => invite(friend, 'waiting', 'friend_request_sent', ['cancel'])),
      ...waiting.map(({ em, final, hash }) => base('waiting', 'friend_invite', hash, {
        actions: ['cancel'], createdAt: em, dates: { created: dayOf(em), due: null, purchase: null }, ending: final, hash, history: [{ at: em, by: me.tag, type: 'enviada' }],
        person: null, updatedAt: em,
      })),
    ];
  }

  // ─── COBRANÇAS ────────────────────────────────────────────
  function chargeItem(me, names, day, entry) {
    const { charges: list } = entry;
    const view = viewRequest(list, me.tag, day);
    const type = typeOf(entry);
    const group = SECTION_GROUP[entry.section];
    const several = new Set(list.map(requestIdOf)).size > 1;
    const due = list.map(({ vencimento }) => vencimento).filter(Boolean).sort()[0] || null;
    const cents = centsOf(type, list);
    const dueNow = ['pay', 'receive'].includes(group) ? sum(list, dueCents) : null;

    return base(group, type, entry.id, {
      actions: [...new Set(list.flatMap((charge) => actionsFor(charge, me.tag, day)))],
      cents,
      charges: list,
      createdAt: list[0].createdAt || null,
      dates: { created: dayOf(list[0].createdAt), due, purchase: view.date },
      dueNowCents: dueNow !== null && dueNow < cents ? dueNow : null,
      entry,
      history: mergedHistory(list),
      person: { name: names.get(view.other) || firstName(view.otherName) || 'Alguém', tag: view.other },
      status: ['pay', 'receive'].includes(group) && due && due < day ? 'overdue' : GROUP_STATUS[group],
      title: several ? list.map(chargeTitle).join(', ') : view.title,
      updatedAt: latest(list.map(({ updatedAt }) => updatedAt), list[0].createdAt),
    });
  }

  // ─── PROPOSTAS ────────────────────────────────────────────
  async function proposalItems(me, names) {
    const [toMe, byMe, plansToMe, plansByMe] = await Promise.all([settlements.waitingOn(me.tag), settlements.sentBy(me.tag), plans.waitingOn(me.tag), plans.sentBy(me.tag)]);
    const netting = (record, mine) => {
      const other = mine ? record.para : record.de;
      const [toPay, toReceive] = [record.deve?.[me.tag], record.deve?.[other]].map(toCents);

      return base(mine ? 'waiting' : 'proposals', mine ? 'settlement_proposal_sent' : 'settlement_proposal', record.id, {
        actions: mine ? ['cancel'] : ['accept', 'decline'], cents: Math.min(toPay, toReceive), createdAt: record.criadoEm,
        dates: { created: dayOf(record.criadoEm), due: null, purchase: null }, history: [{ at: record.criadoEm, by: record.de, type: 'proposta' }],
        person: { name: names.get(other) || firstName(mine ? record.nomePara : record.nomeDe) || 'Alguém', tag: other }, ref: `compensacao:${record.id}`,
        settlement: record, updatedAt: record.criadoEm,
      });
    };
    const parcels = ({ charge, id, parcels: rows }, mine) => {
      const [other, otherName] = charge.tagDestino === me.tag ? [charge.tagOrigem, charge.nomeOrigem] : [charge.tagDestino, charge.nomeDestino];
      const at = charge.planoProposto.em;

      return base(mine ? 'waiting' : 'proposals', mine ? 'installment_proposal_sent' : 'installment_proposal', `${id}_${at}`, {
        actions: mine ? ['cancel'] : ['accept', 'decline'], cents: sum(rows, ({ cents }) => cents), charges: [charge], createdAt: at,
        dates: { created: dayOf(at), due: rows[0]?.date || null, purchase: charge.data || null }, history: [{ at, by: charge.planoProposto.por, type: 'proposta' }],
        person: { name: names.get(other) || firstName(otherName) || 'Alguém', tag: other }, plan: rows, ref: `prazo:${id}`, title: chargeTitle(charge), updatedAt: at,
      });
    };

    return [...toMe.map((record) => netting(record, false)), ...plansToMe.map((plan) => parcels(plan, false)),
      ...byMe.map((record) => netting(record, true)), ...plansByMe.map((plan) => parcels(plan, true))];
  }

  // ─── AS DIVISÕES DO MÊS ───────────────────────────────────
  const monthlyItems = async (me) => (await recurring.waitingOn(me.tag)).map((rule) => {
    const { description, kind, participants, totalCents } = rule.modelo;

    return base('monthly', 'recurring_split', `${rule.id}_${rule.month}`, {
      actions: ['send', 'change', 'skip', 'stop'], cents: kind === 'split' ? totalCents : sum(participants, ({ cents }) => cents), createdAt: rule.criadaEm,
      dates: { created: dayOf(rule.criadaEm), due: rule.next, purchase: rule.next }, history: [{ at: rule.criadaEm, by: me.tag, type: 'criada' }], person: null,
      ref: `recorrente:${rule.id}`, rule, title: description, updatedAt: rule.criadaEm,
    });
  });

  // Tudo o que está pendente, na ordem em que importa. `lists` evita ler as cobranças de novo quando quem chama já as
  // tem. Com um período, `dateField` diz qual data vale: created, due, purchase ou any (qualquer uma delas).
  async function list(me, { dateField = 'any', from = null, lists = null, to = null } = {}) {
    const day = todayIso();
    const fits = (dates) => (!from && !to) || inPeriod(dateField === 'any' ? Object.values(dates) : dates[dateField], { from, to });
    const [names, found, friends, monthly] = await Promise.all([nicknamesOf(me.tag), lists || charges.listOf(me.tag), friendItems(me), monthlyItems(me)]);
    const others = [...friends, ...await proposalItems(me, names), ...monthly].filter(({ dates }) => fits(dates));
    const entries = linesIn(openItems(found, { day, nowMs: now().getTime() }), ({ createdAt, data, vencimento }) =>
      fits({ created: dayOf(createdAt), due: vencimento || null, purchase: data || null }));

    return { day, items: [...others, ...entries.map((entry) => chargeItem(me, names, day, entry))].sort(byOrder) };
  }

  return { list };
}

// Só as que combinam com tudo o que foi pedido. Cada filtro aceita um valor ou uma lista deles.
function selectPending(items, { group = null, person = null, status = null, type = null } = {}) {
  const has = (wanted, value) => wanted === null || [].concat(wanted).includes(value);

  return items.filter((item) => has(group, item.group) && has(type, item.type) && has(status, item.status) && has(person, item.person?.tag));
}

// Quantas há em cada grupo, e quanto elas somam. O que ainda não foi aceito nunca entra em "a pagar" nem em "a receber".
function countPending(items) {
  const groups = GROUPS.map((group) => {
    const own = items.filter((item) => item.group === group);

    return { cents: sum(own, ({ cents }) => cents || 0), count: own.length, group };
  });

  return { awaitingYou: items.filter(({ status }) => status === 'awaiting_you').length, groups, overdue: items.filter(({ status }) => status === 'overdue').length, total: items.length };
}

module.exports = { GROUPS, STATUSES, TYPES, countPending, createPendingCenter, mergedHistory, orderOf, selectPending };
