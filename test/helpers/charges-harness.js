'use strict';

const assert = require('node:assert/strict');
const { createDateUtils } = require('../../src/bot/date-utils');
const { createUserDataStore } = require('../../src/bot/user-data');
const { createCharges } = require('../../src/social/charges');
const { splitLedger } = require('../../src/social/charge-ledger');
const { createInbox } = require('../../src/social/inbox');
const { createLocks } = require('../../src/social/locks');
const { createOutbox } = require('../../src/social/outbox');
const { createPaymentPlans } = require('../../src/social/payment-plans');
const { createRecurringSplits } = require('../../src/social/recurring-splits');
const { createSettlements } = require('../../src/social/settlements');
const { createSplits } = require('../../src/social/splits');
const { createFakeFirebase } = require('./fake-firebase');

const PEOPLE = {
  bia: { name: 'Beatriz Rocha', phone: '5511933333333', tag: '333333' },
  carlos: { name: 'Carlos Lima', phone: '5511911111111', tag: '111111' },
  gabriel: { name: 'Gabriel Souza', phone: '5511922222222', tag: '222222' },
  pedro: { name: 'Pedro Alves', phone: '5511987654321', tag: '444444' },
};

const root = (person) => `grupos/SALVAMONEY/usuarios/${PEOPLE[person].tag}`;

function seedOf(extra = {}) {
  return {
    grupos: {
      SALVAMONEY: {
        usuarios: Object.fromEntries(Object.entries(PEOPLE).map(([key, { name, phone, tag }]) => [tag, { nome: name, phone, tag, ...(extra[key] || {}) }])),
      },
    },
  };
}

// As regras das cobranças, sem a conversa do WhatsApp em volta. `restart()` cria tudo de novo sobre o mesmo
// banco, como um servidor que acabou de subir.
function chargesWorld({ cards = {}, delivers = () => true, optimistic = false, seed = seedOf(), startsAt = '2026-12-30T15:00:00.000Z', strangers = [] } = {}) {
  const clock = { now: new Date(startsAt) };
  const now = () => clock.now;
  const dateUtils = createDateUtils({ monthIndexMode: 'zero', now, timeZone: 'America/Sao_Paulo' });
  const todayIso = () => dateUtils.todayIso(clock.now);
  const firebase = createFakeFirebase(seed, { optimisticTransactions: optimistic });
  const db = {};
  const firebaseOps = firebase.ops;
  const messages = [];
  let built = null;

  function build() {
    const userData = createUserDataStore({ db, firebaseOps });
    // `delivers` diz se a mensagem sai. Um texto é o motivo de ela não sair, como o canal da API oficial informa.
    const send = async (phone, text, extra = {}) => {
      const result = delivers(phone, text);

      if (result === false || typeof result === 'string') {
        return { id: null, ok: false, ...(result ? { reason: result } : {}) };
      }

      messages.push({ text, to: Object.keys(PEOPLE).find((key) => PEOPLE[key].phone === phone), ...extra });

      return { id: `m${messages.length}`, ok: true };
    };
    const notify = async (phone, text) => (await send(phone, text)).ok;

    notify.tracked = send;

    const inbox = createInbox({ db, firebaseOps, notify, now, userData });
    const outbox = createOutbox({ db, firebaseOps, logger: {}, now });
    const isFriend = async (a, b) => !strangers.some((pair) => pair.includes(a) && pair.includes(b));
    const charges = createCharges({
      dateUtils, db, firebaseOps, inbox, isFriend, locks: createLocks({ db, firebaseOps, now }), nicknamesOf: async () => new Map(), notify, now, outbox, todayIso, userData,
    });
    const splits = createSplits({ cardOf: async (tag, id) => cards[id] || null, charges, dateUtils, isFriend, now, todayIso, userData });

    const settlements = createSettlements({
      charges, db, firebaseOps, inbox, isBlocked: async (a, b) => strangers.some((pair) => pair.includes(a) && pair.includes(b)), nicknamesOf: async () => new Map(), notify, now, outbox, todayIso, userData,
    });

    built = {
      charges, inbox, outbox, plans: createPaymentPlans({ charges, todayIso }), recurring: createRecurringSplits({ dateUtils, db, firebaseOps, now, splits, todayIso, userData }),
      settlements, splits, userData,
    };
  }

  build();

  const me = (person) => ({ phone: PEOPLE[person].phone, tag: PEOPLE[person].tag });
  const value = (person, path) => firebase.getValue(`${root(person)}/${path}`);

  // Uma conta dividida, com valores em reais: { gabriel: 60, pedro: 60 }.
  async function split(payer, { cardId = null, date = todayIso(), description = 'Restaurante', id = 'd1', installments = null, mode = 'parcela', own, parts, total }) {
    const cents = (reais) => Math.round(reais * 100);
    const participants = Object.entries(parts).map(([person, reais]) => ({ apelido: PEOPLE[person].name.split(' ')[0], cents: cents(reais), tag: PEOPLE[person].tag }));
    const others = participants.reduce((sum, item) => sum + item.cents, 0);

    return await built.splits.create(me(payer), {
      date, description, id, includePayer: own === undefined || own > 0, installmentMode: installments ? mode : null, installments,
      kind: 'split', participants, payerCents: own === undefined ? cents(total) - others : cents(own),
      payment: cardId ? { cardId, tipo: 'cartao' } : null, totalCents: cents(total),
    });
  }

  const requestId = (splitId, person) => `${splitId}_${PEOPLE[person].tag}`;
  const copies = (creditor, debtor) => {
    const [sent, received] = [value(creditor, 'cobrancasEnviadas') || {}, value(debtor, 'cobrancasRecebidas') || {}];
    const ids = Object.keys(received).filter((id) => received[id].tagOrigem === PEOPLE[creditor].tag);

    return ids.map((id) => ({ id, received: received[id], sent: sent[id] }));
  };

  // As duas pessoas precisam ver sempre a mesma cobrança.
  function assertSameOnBothSides(creditor, debtors) {
    for (const debtor of debtors) {
      for (const { id, received, sent } of copies(creditor, debtor)) {
        assert.deepEqual(received, sent, `cobrança ${id} diferente entre ${creditor} e ${debtor}`);
      }
    }
  }

  const expenses = (person) => Object.values(value(person, 'gastos') || {}).flatMap((month) => Object.entries(month || {}).map(([id, item]) => ({ id, ...item })));

  function ledger(person, splitId) {
    const sent = Object.values(value(person, 'cobrancasEnviadas') || {}).filter((charge) => charge.divisaoId === splitId);

    return splitLedger(value(person, `divisoes/${splitId}`), sent);
  }

  return {
    assertSameOnBothSides,
    get charges() { return built.charges; },
    clock,
    expenses,
    firebase,
    get inbox() { return built.inbox; },
    ledger,
    me,
    get outbox() { return built.outbox; },
    get plans() { return built.plans; },
    get recurring() { return built.recurring; },
    requestId,
    restart: build,
    get settlements() { return built.settlements; },
    split,
    get splits() { return built.splits; },
    takeMessages: () => messages.splice(0),
    get userData() { return built.userData; },
    value,
  };
}

module.exports = { PEOPLE, chargesWorld, seedOf };
