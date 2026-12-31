'use strict';

const { betweenFriends } = require('../../social/charge-ledger');
const { invitedAt } = require('../../social/friendships');
const { ApiError, PAGE, is, paginate, read, readQuery } = require('./kit');
const { tooSoon } = require('./problems');
const { PUBLIC_ID } = require('./public-ids');

// Amigos, solicitações e o PIN de amizade. Do outro lado aparece só o primeiro nome (ou o apelido que a pessoa deu) e
// as contas que são dos dois: nunca saldo, salário, gastos, cartões ou telefone.
const FOUND = { blocked: 'blocked_by_you', found: 'found', friends: 'already_friends', received: 'request_received', sent: 'request_sent' };
const TARGET = { phone: is.text({ max: 30 }), pin: is.text({ max: 20 }) };

function registerFriendRoutes({ hasBills, nowMs, route, social }) {
  // O que há em aberto entre a pessoa e um amigo. O que ninguém aceitou ainda fica separado do que se deve.
  function balanceJson(world, tag) {
    const { awaitingMeCents, awaitingThemCents, netCents, open, settled, toPayCents, toReceiveCents } = betweenFriends({
      received: world.lists.received.filter(({ tagOrigem }) => tagOrigem === tag), sent: world.lists.sent.filter(({ tagDestino }) => tagDestino === tag),
    }, world.day);

    return { awaitingThemCents, awaitingYouCents: awaitingMeCents, netCents, openCharges: open, paidCharges: settled, toPayCents, toReceiveCents };
  }

  const friendJson = (world, friend) => ({
    id: world.ids.person(world.me.tag, friend.tag),
    name: social.nameOf(friend),
    nickname: friend.apelido || null,
    firstName: friend.primeiroNome || null,
    // Só para quem foi adicionado pelo número: ajuda a saber qual dos dois Carlos é este.
    phoneEnding: friend.final || null,
    status: { ativa: 'active', bloqueada: 'blocked' }[friend.estado] || 'inactive',
    since: friend.aceitaEm || null,
    ...(hasBills ? { balance: balanceJson(world, friend.tag) } : {}),
  });

  const requestJson = (world, friend) => ({
    id: world.ids.request(world.me.tag, friend.id),
    direction: friend.estado === 'convite_recebido' ? 'received' : 'sent',
    status: 'pending',
    person: world.personOf(friend.tag, friend.primeiroNome),
    phoneEnding: friend.final || null,
    createdAt: invitedAt(friend),
    expiresAt: friend.expiraEm || null,
  });

  // Um convite para um número que ainda não tem conta: espera a pessoa chegar.
  const waitingJson = (world, { em, expiraEm, final, hash }) => ({
    id: world.ids.request(world.me.tag, hash), direction: 'sent', status: 'waiting_signup', person: null, phoneEnding: final || null, createdAt: em, expiresAt: expiraEm,
  });

  const pinJson = ({ createdAt, pin, share }) => ({ pin, createdAt, share });

  // ─── O PIN DE AMIZADE ─────────────────────────────────────
  route('get', '/friend-pin', async ({ me }) => pinJson(await social.myPin(me)));

  route('post', '/friend-pin/regenerate', async ({ me }) => {
    const { code, ...own } = await social.newPin(me);

    if (code === 'limit') {
      throw new ApiError(429, 'daily_limit');
    }

    return { changed: true, result: 'regenerated', notified: null, ...pinJson(own) };
  });

  // ─── A LISTA ──────────────────────────────────────────────
  const sameText = (text) => String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

  route('get', '/friends', async ({ me, req, see }) => {
    const { cursor, limit, q, status } = readQuery(req, { ...PAGE, q: is.text({ max: 60 }), status: is.oneOf({ fallback: 'active', values: ['active', 'blocked'] }) });
    const { active, blocked } = await social.overview(me);
    const world = await see();
    const items = (status === 'blocked' ? blocked : active).map((friend) => friendJson(world, friend))
      .filter(({ firstName, name }) => !q || [firstName, name].some((text) => sameText(text).includes(sameText(q))));

    return paginate(items, { cursor, keyOf: ({ id, name }) => [sameText(name), id], limit });
  });

  // Alguém da lista da pessoa, amigo ou não: quem ela bloqueou também está aqui.
  async function friendOf(see, personId) {
    const world = await see();
    const tag = world.tagOf(personId);

    return { friend: world.friends.find((item) => item.tag === tag) || null, tag, world };
  }

  async function fresh(see, tag) {
    const world = await see();
    const friend = world.friends.find((item) => item.tag === tag);

    return friend ? friendJson(world, friend) : null;
  }

  route('get', '/friends/:id', async ({ params, see }) => {
    const { friend, world } = await friendOf(see, params.id);

    if (!friend || !['ativa', 'bloqueada'].includes(friend.estado)) {
      throw new ApiError(404, 'person_not_found');
    }

    return { friend: friendJson(world, friend) };
  });

  route('patch', '/friends/:id', async ({ me, params, req, see }) => {
    const { nickname } = read(req.body, { nickname: is.text({ max: 60, required: true }) });
    const { tag } = await friendOf(see, params.id);
    const { code, error } = await social.rename(me, tag, nickname);

    if (code === 'invalid') {
      throw new ApiError(400, 'invalid_fields', { detail: error, fields: { nickname: 'invalid' } });
    }

    if (code !== 'renamed') {
      throw new ApiError(code === 'taken' ? 409 : 404, code === 'taken' ? 'nickname_taken' : 'person_not_found');
    }

    return { changed: true, result: 'renamed', notified: null, friend: await fresh(see, tag) };
  });

  // Desfazer a amizade não apaga nenhuma conta: `balance` mostra o que continua em aberto entre os dois.
  route('delete', '/friends/:id', async ({ me, params, see }) => {
    const { tag } = await friendOf(see, params.id);
    const { code } = await social.remove(me, tag);

    if (code === 'not_found') {
      throw new ApiError(404, 'person_not_found');
    }

    return { changed: code === 'removed', result: 'removed', notified: null, ...(hasBills ? { balance: balanceJson(await see(), tag) } : {}) };
  });

  // Quem é bloqueado não fica sabendo.
  route('post', '/friends/:id/block', async ({ me, params, see }) => {
    const { tag } = await friendOf(see, params.id);
    const { code } = await social.block(me, tag);

    if (!['blocked', 'blocked_before'].includes(code)) {
      throw new ApiError(404, 'person_not_found');
    }

    return { changed: code === 'blocked', result: 'blocked', notified: null, friend: await fresh(see, tag) };
  });

  route('delete', '/friends/:id/block', async ({ me, params, see }) => {
    const { tag } = await friendOf(see, params.id);
    const { code } = await social.unblock(me, tag);

    return { changed: code === 'unblocked', result: 'unblocked', notified: null, friend: await fresh(see, tag) };
  });

  // ─── CONVIDAR ─────────────────────────────────────────────
  // Uma pessoa só, por um caminho só.
  function targetOf(input) {
    const given = Object.keys(input).filter((name) => input[name] !== null);

    if (given.length !== 1) {
      throw new ApiError(400, 'invalid_fields', { fields: given.length ? Object.fromEntries(given.map((name) => [name, 'only_one'])) : { pin: 'required' } });
    }

    return { by: given[0], value: input[given[0]] };
  }

  // Procurar conta no limite do dia, como no WhatsApp: sem isso daria para testar códigos até achar alguém. Quem
  // bloqueou a pessoa aparece igual a um PIN que não existe.
  async function find(me, { by, value }) {
    const found = await social.find(me, { [by]: value });

    switch (found.code) {
      case 'invalid': throw new ApiError(400, 'invalid_fields', { fields: { [by]: 'invalid' } });
      case 'limit': throw new ApiError(429, 'daily_limit');
      case 'not_found': throw new ApiError(404, 'person_not_found');
      case 'self': throw new ApiError(422, 'yourself');
      default: return found;
    }
  }

  // Quem é, antes de enviar. Nada é enviado aqui.
  route('post', '/friend-requests/preview', async ({ me, req, see }) => {
    const found = await find(me, targetOf(read(req.body, TARGET)));

    if (found.code === 'no_account') {
      return { status: 'no_account', person: null, phoneEnding: found.phone.slice(-4) };
    }

    return { status: FOUND[found.code], person: (await see()).personOf(found.friend.tag, found.friend.primeiroNome), phoneEnding: null };
  });

  // O pedido de amizade com esta pessoa, como está agora.
  async function requestFor(me, see, other) {
    const { received, sent } = await social.overview(me);
    const friend = [...sent, ...received].find(({ tag }) => tag === other);

    return friend ? requestJson(await see(), friend) : null;
  }

  route('post', '/friend-requests', async ({ me, req, res, see }) => {
    const { inviteIfMissing, ...given } = read(req.body, { ...TARGET, inviteIfMissing: is.bool({ fallback: false }), personId: is.token({ pattern: PUBLIC_ID }) });
    const target = targetOf(given);
    const found = target.by === 'personId' ? { friend: { tag: (await see()).tagOf(target.value) } } : await find(me, target);

    if (found.code === 'no_account') {
      if (!inviteIfMissing) {
        throw new ApiError(404, 'no_account', { phoneEnding: found.phone.slice(-4) });
      }

      const { code, hash } = await social.requestLater(me, found.phone);

      if (code === 'limit') {
        throw new ApiError(429, 'daily_limit');
      }

      const waiting = (await social.overview(me)).waiting.find((item) => item.hash === hash);

      res.status(201);

      return { changed: true, result: 'waiting_signup', notified: null, request: waitingJson(await see(), waiting) };
    }

    const other = found.friend.tag;
    const { code, notified = null, until } = await social.request(me, other, { origin: { personId: 'conhecido', phone: 'telefone', pin: 'pin' }[target.by] });

    switch (code) {
      case 'sent':
        res.status(201);

        return { changed: true, result: 'sent', notified, request: await requestFor(me, see, other) };
      case 'sent_before': return { changed: false, result: 'already_sent', notified, request: await requestFor(me, see, other) };
      // A outra pessoa já tinha convidado: os dois querem, e a amizade começa.
      case 'accepted': return { changed: true, result: 'accepted', notified, friend: await fresh(see, other) };
      case 'friends': return { changed: false, result: 'already_friends', notified: null, friend: await fresh(see, other) };
      case 'blocked_by_me': throw new ApiError(409, 'blocked_by_you');
      case 'limit': throw new ApiError(429, 'daily_limit');
      case 'too_soon': throw tooSoon(until, nowMs());
      case 'unavailable': throw new ApiError(409, 'not_allowed');
      default: throw new ApiError(404, 'person_not_found');
    }
  }, { limit: 'create' });

  // ─── RESPONDER ────────────────────────────────────────────
  route('get', '/friend-requests', async ({ me, req, see }) => {
    const { cursor, direction, limit } = readQuery(req, { ...PAGE, direction: is.oneOf({ values: ['received', 'sent'] }) });
    const { received, sent, waiting } = await social.overview(me);
    const world = await see();
    const items = [...[...received, ...sent].map((friend) => requestJson(world, friend)), ...waiting.map((item) => waitingJson(world, item))];

    return paginate(items.filter((item) => !direction || item.direction === direction), { cursor, descending: true, keyOf: ({ createdAt, id }) => [createdAt || '', id], limit });
  });

  route('get', '/friend-requests/:id', async ({ me, params, see }) => {
    const { friend, number } = await requestOf(me, see, params.id);
    const isOpen = number || ['convite_enviado', 'convite_recebido'].includes(friend.estado);

    // Uma que já foi respondida, desfeita ou que venceu não está mais esperando ninguém.
    if (!isOpen) {
      throw new ApiError(404, 'not_found');
    }

    const world = await see();

    return { request: number ? waitingJson(world, number) : requestJson(world, friend) };
  });

  // Uma solicitação da pessoa. Também acha a que já foi respondida: tocar duas vezes no mesmo botão não é um erro.
  async function requestOf(me, see, id) {
    const { all, waiting } = await social.overview(me);
    const world = await see();
    const friend = all.find((item) => item.id && world.ids.request(me.tag, item.id) === id);
    const number = waiting.find(({ hash }) => world.ids.request(me.tag, hash) === id);

    if (!friend && !number) {
      throw new ApiError(404, 'not_found');
    }

    return { friend, number };
  }

  // O que cada resposta pode dar. O primeiro resultado é o de quem respondeu agora; o outro, o de quem já tinha respondido.
  const ANSWERS = {
    accept: { accepted: 'accepted', friends: 'already_friends' },
    cancel: { cancelled: 'cancelled' },
    decline: { declined: 'declined', declined_before: 'already_declined' },
  };

  Object.entries(ANSWERS).forEach(([answer, results]) => route('post', `/friend-requests/:id/${answer}`, async ({ me, params, see }) => {
    const { friend, number } = await requestOf(me, see, params.id);
    const side = number ? 'convite_enviado' : friend.estado;

    // Quem convidou só pode desistir, e quem foi convidado só pode aceitar ou recusar.
    if (side === (answer === 'cancel' ? 'convite_recebido' : 'convite_enviado')) {
      throw new ApiError(403, 'not_your_role');
    }

    const outcome = number ? await social.cancelWaiting(me, number.hash) : await social[answer](me, friend.tag);
    const { notified = null } = outcome;
    // Quem aceitou agora mesmo em outro aparelho já é amigo: este pedido só não mudou nada.
    const code = outcome.isNew === false ? 'friends' : outcome.code;

    if (!results[code]) {
      throw new ApiError(409, code === 'expired' ? 'expired' : 'nothing_to_answer');
    }

    return {
      changed: code === Object.keys(results)[0], result: results[code], notified, ...(answer === 'accept' ? { friend: await fresh(see, friend.tag) } : {}),
    };
  }));
}

module.exports = { registerFriendRoutes };
