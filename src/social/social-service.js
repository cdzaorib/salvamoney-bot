'use strict';

const { firstName } = require('../bot/finance-utils');
const { digitsOf, phoneEnding, phoneHash, samePhone } = require('../bot/phone');
const { userPath } = require('../bot/user-data');
const { normalizeAccessTag } = require('../services/user-service');
const { createDailyLimits } = require('./daily-limits');
const { createFriendPins, normalizeFriendPin } = require('./friend-pin');
const { STEPS, createFriendships } = require('./friendships');
const { firstNickname, ownerOfNickname, validateNickname } = require('./nicknames');

// Amizades, do jeito que o WhatsApp e o painel web usam: as mesmas regras, os mesmos avisos para a outra
// pessoa. Cada função devolve { code, ... } e nenhuma escreve texto para quem pediu: quem fala com a pessoa
// (o bot, a API) escolhe as palavras. `me` é sempre { tag, phone } da sessão, nunca do que foi digitado.
const KIND = 'amizade';
// Convite para um número que ainda não tem conta: espera por ela até este prazo.
const WAITING_NODE = 'convitesAmizade';
const WAITING_INVITE_MS = 30 * 24 * 60 * 60 * 1000;
// Só quem foi achado pelo número vê o final do número da outra pessoa. Pelo PIN, ninguém vê telefone.
const BY_NUMBER = new Set(['contato', 'espera', 'telefone']);
const INVITE_OPTIONS = [
  { action: 'aceitar', label: 'Aceitar', say: 'aceitar amigo' },
  { action: 'recusar', label: 'Recusar', say: 'recusar amigo' },
];
const FOUND = { bloqueada: 'blocked', convite_enviado: 'sent', convite_recebido: 'received', ativa: 'friends' };

function createSocialService({
  botPhone = '',
  daily,
  db,
  firebaseOps,
  inbox,
  logger = console,
  notify,
  now = () => new Date(),
  randomInt,
  todayIso = () => new Date().toISOString().slice(0, 10),
  userData,
}) {
  const { ref, update } = firebaseOps;
  const friendships = createFriendships({ db, firebaseOps, logger, now, userData });
  const limits = createDailyLimits({ ...(daily ? { daily } : {}), db, firebaseOps, todayIso });
  const pins = createFriendPins({ db, firebaseOps, now, ...(randomInt ? { randomInt } : {}) });
  const { list } = friendships;
  const nameOf = (friend) => friend?.apelido || friend?.primeiroNome || 'Alguém';

  // O que entra na cópia de cada um: o primeiro nome da outra pessoa e, quando a amizade começa, o apelido.
  async function fieldsFor(owner, other, pair) {
    const [contact, friends] = await Promise.all([userData.getContact(other), list(owner)]);
    const copy = friends.find((friend) => friend.tag === other);
    const nickname = pair.estado === 'ativa' && !copy?.apelido ? firstNickname(friends, other, contact?.firstName || copy?.primeiroNome) : null;

    return {
      ...(contact ? { primeiroNome: contact.firstName } : {}),
      ...(pair.origem ? { final: BY_NUMBER.has(pair.origem) ? phoneEnding(contact?.phone) || null : null } : {}),
      ...(nickname ? { apelido: nickname } : {}),
    };
  }

  const change = async (step, me, other, extra = {}) => await friendships.change(step, { by: me.tag, fieldsFor, other, ...extra });
  const copyOf = async (tag, other) => (await list(tag)).find((friend) => friend.tag === other) || null;
  const active = async (tag) => (await list(tag)).filter((friend) => friend.estado === 'ativa' && friend.apelido);

  // ─── PIN DE AMIZADE ───────────────────────────────────────
  function shareOf(pin) {
    const own = digitsOf(typeof botPhone === 'function' ? botPhone() : botPhone);
    // Abre a conversa com o bot já com o pedido escrito. O mesmo endereço serve para um QR code.
    const link = own ? `https://wa.me/${own}?text=${encodeURIComponent(`adicionar amigo ${pin}`)}` : null;

    return { link, text: `Me adiciona no SalvaMoney para a gente dividir as contas: ${pin}${link ? `\n${link}` : ''}` };
  }

  async function myPin(me) {
    const own = await pins.ensure(me.tag);

    return { ...own, share: shareOf(own.pin) };
  }

  async function newPin(me) {
    if (!(await limits.spend(me.tag, 'pins'))) {
      return { code: 'limit', ...(await myPin(me)) };
    }

    const own = await pins.regenerate(me.tag);

    return { code: 'changed', ...own, share: shareOf(own.pin) };
  }

  // ─── ACHAR UMA PESSOA ─────────────────────────────────────
  // Pelo PIN, pelo WhatsApp ou pelo código de 6 dígitos de antes. Só o primeiro nome volta, cada busca conta
  // no limite do dia, e quem bloqueou a pessoa aparece igual a um PIN que não existe.
  async function find(me, { phone, pin, tag }) {
    const code = pin === undefined ? null : normalizeFriendPin(pin);
    const oldTag = normalizeAccessTag(tag);

    if (pin !== undefined && !code) {
      return { code: 'invalid' };
    }

    if (code ? (await pins.ensure(me.tag)).pin === code : oldTag === me.tag) {
      return { code: 'self' };
    }

    const byNumber = phone === undefined ? null : await userData.getContactByPhone(phone, { ownerPhone: me.phone });

    if (byNumber?.error) {
      return { code: 'invalid' };
    }

    if (byNumber && (byNumber.contact?.tag === me.tag || byNumber.variants.some((variant) => samePhone(variant, me.phone)))) {
      return { code: 'self' };
    }

    if (await limits.isOver(me.tag, 'erros') || !(await limits.spend(me.tag, 'buscas'))) {
      return { code: 'limit' };
    }

    const contact = byNumber ? byNumber.contact : await userData.getContact(code ? await pins.resolve(code) : oldTag);

    if (!contact && byNumber) {
      return { code: 'no_account', phone: byNumber.variants[0] };
    }

    const pair = contact ? await friendships.between(me.tag, contact.tag) : null;

    if (!contact || pair?.bloqueios?.[contact.tag]) {
      // Um número que a pessoa já tinha não é uma tentativa de adivinhar: só o código errado conta.
      if (!byNumber) {
        await limits.spend(me.tag, 'erros');
      }

      return { code: 'not_found' };
    }

    const copy = await copyOf(me.tag, contact.tag);
    const state = pair?.bloqueios?.[me.tag] ? 'bloqueada' : pair?.estado === 'pendente' ? (pair.de === me.tag ? 'convite_enviado' : 'convite_recebido') : pair?.estado;

    return { code: FOUND[state] || 'found', friend: { apelido: copy?.apelido || null, primeiroNome: contact.firstName, tag: contact.tag } };
  }

  // ─── CONVITES ─────────────────────────────────────────────
  function inviteText(me, byNumber) {
    return [
      `👋 *${me?.firstName || 'Alguém'}*${byNumber && me?.phone ? ` (WhatsApp com final ${phoneEnding(me.phone)})` : ''} quer adicionar você como amigo no SalvaMoney.`,
      '',
      'Com isso, vocês poderão dividir despesas e acompanhar pagamentos entre vocês. Os gastos de cada um continuam só de cada um.',
    ].join('\n');
  }

  async function tellInvite(from, to, origin) {
    // Um limite por dia também para quem recebe: o convite fica guardado, mas o WhatsApp não vira um spam.
    if (!(await limits.spend(to.tag, 'recebidos'))) {
      return false;
    }

    return await inbox.ask(to, { id: from.tag, kind: KIND, options: INVITE_OPTIONS, text: inviteText(from, BY_NUMBER.has(origin)) });
  }

  // Avisa a outra pessoa uma vez por mudança. Se o aviso não saiu, a próxima tentativa de quem pediu avisa.
  // Devolve se saiu agora, ou undefined quando não havia o que avisar.
  async function tellOnce(pair, send) {
    if (!pair || !friendships.isUntold(pair)) {
      return undefined;
    }

    const sent = await send();

    if (sent) {
      await friendships.markTold(pair);
    }

    return sent;
  }

  // As duas pessoas ficam sabendo que a amizade começou. Devolve o que quem acabou de agir precisa saber.
  async function tellAccepted(me, other, pair) {
    const [mine, theirs, who, contact] = await Promise.all([
      copyOf(me.tag, other), copyOf(other, me.tag), userData.getContact(me.tag), userData.getContact(other),
    ]);
    const name = who?.firstName || 'Seu amigo';

    await inbox.close(me.tag, KIND, other);
    await inbox.close(other, KIND, me.tag);

    return {
      friend: mine,
      notified: await tellOnce(pair, async () => await notify(contact?.phone, theirs?.apelido
        ? `🎉 *${name}* aceitou seu convite! Vocês já podem dividir despesas por aqui. Exemplo: *dividir 100 com ${theirs.apelido}*`
        : `🎉 *${name}* aceitou seu convite!\nVocê já tem alguém com esse nome na sua lista. Como quer chamar esta pessoa? Envie, por exemplo: *apelido ${name} trabalho*`)),
    };
  }

  // Pede a amizade de alguém que já foi encontrado. Repetir o pedido não manda dois convites.
  async function request(me, other, { origin = 'pin' } = {}) {
    const input = { at: now().toISOString(), by: me.tag, origin, other };
    const contact = other === me.tag ? null : await userData.getContact(other);

    if (!contact) {
      return { code: other === me.tag ? 'self' : 'not_found' };
    }

    // Só um convite novo gasta o limite do dia.
    if (STEPS.request(await friendships.between(me.tag, other), input).code === 'sent' && !(await limits.spend(me.tag, 'convites'))) {
      return { code: 'limit' };
    }

    const { code, pair, until } = await change('request', me, other, { origin });

    if (code === 'accepted') {
      return { code, ...(await tellAccepted(me, other, pair)) };
    }

    const notified = ['sent', 'sent_before'].includes(code)
      ? await tellOnce(pair, async () => await tellInvite(await userData.getContact(me.tag), contact, pair.origem))
      : undefined;

    return {
      code,
      declined: pair?.estado === 'recusada',
      friend: await copyOf(me.tag, other) || { primeiroNome: contact.firstName, tag: other },
      notified,
      until,
    };
  }

  // O número ainda não tem conta: o convite fica guardado e aparece quando a conta for criada.
  async function requestLater(me, phone) {
    if (!(await limits.spend(me.tag, 'convites'))) {
      return { code: 'limit' };
    }

    const hash = phoneHash(phone);
    const em = now().toISOString();
    const final = phoneEnding(phone);

    await update(ref(db), {
      [`${WAITING_NODE}/${hash}/${me.tag}`]: { em },
      [`${userPath(me.tag)}/convitesNumero/${hash}`]: { em, final },
    });

    return { code: 'waiting', final };
  }

  // Os convites que a pessoa fez para números sem conta e que ainda valem.
  async function waitingByNumber(tag) {
    const waiting = (await userData.readChild(tag, 'convitesNumero')) || {};
    const limit = now().getTime() - WAITING_INVITE_MS;

    return Object.entries(waiting)
      .filter(([, value]) => value && Date.parse(value.em) > limit)
      .map(([hash, value]) => ({ em: value.em, final: value.final, hash }));
  }

  async function cancelWaiting(me, hash) {
    await update(ref(db), {
      [`${WAITING_NODE}/${hash}/${me.tag}`]: null,
      [`${userPath(me.tag)}/convitesNumero/${hash}`]: null,
    });

    return { code: 'cancelled' };
  }

  // A conta acabou de ser criada: os convites que esperavam por este número viram convites de verdade.
  async function claimWaiting(me) {
    const hash = phoneHash(me.phone);
    const waiting = (await userData.read(`${WAITING_NODE}/${hash}`)) || {};
    const limit = now().getTime() - WAITING_INVITE_MS;
    const who = await userData.getContact(me.tag);
    const invited = [];

    if (!Object.keys(waiting).length) {
      return invited;
    }

    for (const [rawTag, value] of Object.entries(waiting)) {
      const tag = normalizeAccessTag(rawTag);
      const inviter = tag && tag !== me.tag && value && Date.parse(value.em) > limit ? await userData.getContact(tag) : null;
      const { code, pair } = inviter ? await change('request', { tag }, me.tag, { origin: 'espera' }) : {};

      if (code === 'sent') {
        invited.push(inviter);
        // O convite aparece nas boas-vindas de quem acabou de criar a conta, sem outra mensagem.
        await friendships.markTold(pair);
      }
    }

    await update(ref(db), {
      [`${WAITING_NODE}/${hash}`]: null,
      ...Object.fromEntries(Object.keys(waiting).map((tag) => [`${userPath(tag)}/convitesNumero/${hash}`, null])),
    });

    for (const inviter of invited) {
      await notify(inviter.phone, `🎉 ${who?.firstName || 'A pessoa que você convidou'} criou a conta no SalvaMoney e já recebeu o seu convite de amizade.`);
    }

    return invited;
  }

  async function accept(me, other) {
    const { code, pair } = await change('accept', me, other);
    // "Já são amigos" também é a resposta de quem aceitou, viu a mensagem de falha e tentou de novo.
    const isMine = code === 'accepted' || (code === 'friends' && pair?.para === me.tag && friendships.isUntold(pair));

    return isMine ? { code: 'accepted', ...(await tellAccepted(me, other, pair)) } : { code, friend: await copyOf(me.tag, other) };
  }

  async function decline(me, other) {
    const friend = await copyOf(me.tag, other);
    const { code, pair } = await change('decline', me, other);

    if (code === 'not_found') {
      return { code, friend };
    }

    const [who, contact] = await Promise.all([userData.getContact(me.tag), userData.getContact(other)]);

    await inbox.close(me.tag, KIND, other);

    return {
      code,
      friend,
      notified: await tellOnce(pair, async () => await notify(contact?.phone, `O convite de amizade que você enviou para ${who?.firstName || 'essa pessoa'} não foi aceito.`)),
    };
  }

  async function cancel(me, other) {
    const friend = await copyOf(me.tag, other);
    const { code } = await change('cancel', me, other);

    if (code === 'cancelled') {
      await inbox.close(other, KIND, me.tag);
    }

    return { code, friend };
  }

  // ─── A AMIZADE ────────────────────────────────────────────
  // Desfazer a amizade não mexe em nenhuma conta aberta: as cobranças entre os dois continuam onde estão.
  async function remove(me, other) {
    const friend = await copyOf(me.tag, other);

    return { ...(await change('remove', me, other)), friend, pair: undefined };
  }

  async function block(me, other) {
    const [friend, contact] = await Promise.all([copyOf(me.tag, other), userData.getContact(other)]);

    if (!contact || other === me.tag) {
      return { code: other === me.tag ? 'self' : 'not_found' };
    }

    const { code } = await change('block', me, other);

    await Promise.all([inbox.close(me.tag, KIND, other), inbox.close(other, KIND, me.tag)]);

    return { code, friend: friend || { primeiroNome: contact.firstName, tag: other } };
  }

  async function unblock(me, other) {
    const friend = await copyOf(me.tag, other);
    const { code } = await change('unblock', me, other);

    return { code, friend };
  }

  async function rename(me, other, typed) {
    const { error, nickname, normalized } = validateNickname(typed);

    if (error) {
      return { code: 'invalid', error };
    }

    const friends = await list(me.tag);
    const friend = friends.find((item) => item.tag === other && item.estado === 'ativa');

    if (!friend) {
      return { code: 'not_found' };
    }

    const taken = ownerOfNickname(friends, normalized, { except: other });

    if (taken) {
      return { code: 'taken', friend: taken, nickname };
    }

    await update(ref(db, `${userPath(me.tag)}/amigos/${other}`), { apelido: nickname, atualizadoEm: now().toISOString() });

    return { code: 'renamed', friend: { ...friend, apelido: nickname } };
  }

  // Os convites que esperam a resposta da pessoa. Só lê: isto roda a cada "sim" e a cada "1" da conversa.
  async function pendingInvites(tag) {
    return (await list(tag)).filter((friend) => friend.estado === 'convite_recebido' && !(Date.parse(friend.expiraEm) <= now().getTime()));
  }

  // A lista para mostrar. Antes, confere os convites em aberto: um convite vencido sai daqui, e uma cópia que
  // ficou para trás numa queda é refeita. Quem ainda não tem o registro único ganha o seu.
  async function overview(me) {
    const friends = await list(me.tag);
    const stale = friends.filter((friend) => !friend.id || ['convite_enviado', 'convite_recebido'].includes(friend.estado));

    for (const friend of stale) {
      await change('look', me, friend.tag);
    }

    const fresh = stale.length ? await list(me.tag) : friends;
    const only = (estado) => fresh.filter((friend) => friend.estado === estado);

    return {
      active: only('ativa'),
      all: fresh,
      blocked: only('bloqueada'),
      received: only('convite_recebido'),
      sent: only('convite_enviado'),
      waiting: await waitingByNumber(me.tag),
    };
  }

  // Um dos dois bloqueou o outro? Quem pergunta não fica sabendo qual.
  const isBlocked = async (tag, other) => Object.keys((await friendships.between(tag, other))?.bloqueios || {}).length > 0;

  // Tudo o que as amizades guardam fora dos dados da pessoa, para apagar junto com a conta dela.
  async function deletionPaths(tag) {
    const waiting = Object.keys((await userData.readChild(tag, 'convitesNumero')) || {});

    return {
      ...(await pins.deletionPaths(tag)),
      ...(await friendships.deletionPaths(tag)),
      ...Object.fromEntries(waiting.map((hash) => [`${WAITING_NODE}/${hash}/${normalizeAccessTag(tag)}`, null])),
    };
  }

  return {
    accept,
    active,
    block,
    cancel,
    cancelWaiting,
    claimWaiting,
    decline,
    deletionPaths,
    ensurePin: async (tag) => await pins.ensure(tag),
    find,
    firstNameOf: async (tag) => firstName((await userData.getContact(tag))?.firstName) || '',
    isBlocked,
    list,
    myPin,
    nameOf,
    newPin,
    overview,
    pendingInvites,
    remove,
    rename,
    request,
    requestLater,
    unblock,
  };
}

module.exports = { INVITE_OPTIONS, KIND, createSocialService };
