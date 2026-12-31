'use strict';

const { requestIdOf } = require('../../social/charge-ledger');
const { GROUPS, STATUSES, TYPES, countPending, orderOf, selectPending } = require('../../social/pending-center');
const { historyJson } = require('./charge-json');
const { PERIOD } = require('./charge-routes');
const { ApiError, PAGE, is, paginate, read, readQuery } = require('./kit');
const { createNoticeJson } = require('./notice-json');
const { PUBLIC_ID } = require('./public-ids');
const { recurringJson } = require('./split-json');

// A central de pendências e as notificações. A lista é a mesma do WhatsApp (src/social/pending-center.js): o que muda em
// um lado aparece no outro no pedido seguinte.
const NOTICE_ID = /^n[0-9a-z]{9,12}_[0-9a-f]{8}$/;
const MAX_NOTICES = 500;
const FILTERS = {
  ...PERIOD, group: is.several({ values: GROUPS }), personId: is.token({ pattern: PUBLIC_ID }), status: is.several({ values: STATUSES }), type: is.several({ values: Object.values(TYPES).flat() }),
};

function registerPendingRoutes({ bills, outbox, route }) {
  // ─── UMA PENDÊNCIA ────────────────────────────────────────
  // Sobre o que ela é, e o que dá para fazer. Cada ação leva direto à rota que a executa.
  function subjectOf(world, item) {
    const { ids, me } = world;
    const at = (kind, base, id) => ({ kind, id, path: `${base}/${id}` });
    const moves = (base, names) => names.map(([action, path]) => ({ action, method: 'POST', path: `${base}/${path}` }));

    switch (item.type) {
      case 'friend_request': case 'friend_invite': case 'friend_request_sent': {
        const resource = at('friend_request', '/friend-requests', ids.request(me.tag, item.friend?.id || item.hash));

        return {
          resource,
          actions: item.type === 'friend_request'
            ? [...moves(resource.path, [['accept_friend_request', 'accept'], ['decline_friend_request', 'decline']]), ...moves(`/friends/${ids.person(me.tag, item.person.tag)}`, [['block', 'block']])]
            : moves(resource.path, [['cancel_friend_request', 'cancel']]),
        };
      }
      case 'settlement_proposal': case 'settlement_proposal_sent': {
        const resource = at('settlement', '/settlements', ids.settlement(item.settlement.id));

        return { actions: moves(resource.path, item.type === 'settlement_proposal' ? [['accept_settlement', 'accept'], ['decline_settlement', 'decline']] : [['cancel_settlement', 'cancel']]), resource };
      }
      case 'recurring_split': {
        const { actions, id } = recurringJson(world, item.rule);

        return { actions, resource: at('recurring_split', '/recurring-splits', id) };
      }
      default: {
        const requests = [...new Set(item.charges.map(requestIdOf))].map((id) => world.requestBy(id));
        const isPayment = item.type === 'payment_confirmation' || item.type === 'payment_sent';
        const actions = requests.flatMap(({ charges, id }) => world.actionsOf(charges, { only: item.charges.filter((charge) => requestIdOf(charge) === id) }));
        const isPlan = item.type.startsWith('installment_proposal');
        const answers = /_payment_plan$/;

        return {
          // Um pagamento que cobriu várias contas se confirma de uma vez: aqui ficam só as respostas a ele.
          actions: isPlan ? actions.filter(({ action }) => answers.test(action))
            : requests.length > 1 ? actions.filter(({ action, path }, index) => /^(?:confirm|deny)_payment$/.test(action) && actions.findIndex((other) => other.path === path) === index)
              : actions.filter(({ action }) => !answers.test(action) || action === 'propose_payment_plan'),
          resource: isPayment ? at('payment', '/payments', ids.payment(item.entry.id)) : at('charge', '/charges', requests[0].publicId),
        };
      }
    }
  }

  function pendingJson(world, item, { detail = false } = {}) {
    const { actions, resource } = subjectOf(world, item);

    return {
      id: world.ids.pending(world.me.tag, item.id),
      group: item.group,
      type: item.type,
      status: item.status,
      person: item.person ? world.personOf(item.person.tag, item.person.name) : null,
      phoneEnding: item.ending || null,
      title: item.title,
      amountCents: item.cents,
      // A parcela da vez, quando o que falta foi combinado em parcelas.
      dueNowCents: item.dueNowCents,
      createdDate: item.dates.created,
      dueDate: item.dates.due,
      purchaseDate: item.dates.purchase,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      expiresAt: item.expiresAt || null,
      resource,
      chargeIds: item.charges ? [...new Set(item.charges.map((charge) => world.ids.charge(requestIdOf(charge))))] : [],
      actions,
      ...(detail ? { history: historyJson(item.history, world.me.tag) } : {}),
    };
  }

  const summaryJson = ({ awaitingYou, groups, overdue, total }) => ({
    total, awaitingYou, overdue, groups: groups.map(({ cents, count, group }) => ({ group, count, amountCents: cents })),
  });

  async function pendingIn({ me, req, see }) {
    const { cursor, dateField, from, group, limit, personId, status, to, type } = readQuery(req, { ...PAGE, ...FILTERS });
    const world = await see();
    const { items } = await bills.pendingCenter.list(me, { dateField, from, lists: world.lists, to });

    return { cursor, items: selectPending(items, { group, person: personId ? world.tagOf(personId) : null, status, type }), limit, world };
  }

  // `summary` fala de tudo o que combina com os filtros, e não só desta página.
  route('get', '/pending', async (context) => {
    const { cursor, items, limit, world } = await pendingIn(context);
    const page = paginate(items, { cursor, keyOf: (item) => [...orderOf(item), world.ids.pending(world.me.tag, item.id)], limit });

    return { items: page.items.map((item) => pendingJson(world, item)), nextCursor: page.nextCursor, summary: summaryJson(countPending(items)) };
  });

  route('get', '/pending/summary', async (context) => summaryJson(countPending((await pendingIn(context)).items)));

  route('get', '/pending/:id', async ({ me, params, see }) => {
    const world = await see();
    const found = (await bills.pendingCenter.list(me, { lists: world.lists })).items.find(({ id }) => world.ids.pending(me.tag, id) === params.id);

    if (!found) {
      throw new ApiError(404, 'not_found');
    }

    return { pending: pendingJson(world, found, { detail: true }) };
  });

  // ─── NOTIFICAÇÕES ─────────────────────────────────────────
  // O que outra pessoa fez, da mais nova para a mais antiga. `after` traz só o que chegou depois da última que o painel
  // já tem; `cursor` continua a lista para trás.
  route('get', '/notifications', async ({ me, req, see }) => {
    const { after, cursor, limit, unread } = readQuery(req, { after: is.token({ pattern: NOTICE_ID }), cursor: is.token({ pattern: NOTICE_ID }), limit: PAGE.limit, unread: is.bool({ fallback: false }) });
    const { items } = await outbox.list(me.tag, { limit: MAX_NOTICES });
    const world = await see();
    const toJson = createNoticeJson(world, { friendRequests: new Set(world.friends.filter(({ estado }) => ['convite_enviado', 'convite_recebido'].includes(estado)).map(({ id }) => id)) });
    const wanted = items.filter(({ id, lidaEm }) => (!after || id > after) && (!cursor || id < cursor) && (!unread || !lidaEm));
    const page = wanted.slice(0, limit);

    return {
      items: page.map(toJson).filter(Boolean), nextCursor: wanted.length > limit ? page.at(-1).id : null, latestId: items[0]?.id || null, unreadCount: items.filter(({ lidaEm }) => !lidaEm).length,
    };
  });

  route('post', '/notifications/read', async ({ me, req }) => {
    const { all, ids } = read(req.body, { all: is.bool(), ids: is.list({ max: MAX_NOTICES, min: 1, of: is.token({ pattern: NOTICE_ID, required: true }) }) });

    if (Boolean(all) === Boolean(ids)) {
      throw new ApiError(400, 'invalid_fields', { fields: { ids: ids ? 'only_one' : 'required' } });
    }

    const { read: count } = await outbox.markRead(me.tag, all ? null : ids);
    const { items } = await outbox.list(me.tag, { limit: MAX_NOTICES });

    return { changed: count > 0, result: 'read', notified: null, readCount: count, unreadCount: items.filter(({ lidaEm }) => !lidaEm).length };
  });
}

module.exports = { registerPendingRoutes };
