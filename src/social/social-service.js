'use strict';

const { firstName } = require('../bot/finance-utils');
const { digitsOf, phoneEnding, phoneHash, samePhone } = require('../bot/phone');
const { userPath } = require('../bot/user-data');
const { normalizeAccessTag } = require('../services/user-service');
const { createDailyLimits } = require('./daily-limits');
const { createFriendPins, normalizeFriendPin } = require('./friend-pin');
const { STEPS, createFriendships, pairKey } = require('./friendships');
const { createLocks } = require('./locks');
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
  locks = createLocks({ db, firebaseOps, now }),
  // A fila de avisos: guarda o que aconteceu para o painel e tenta de novo o que o WhatsApp não recebeu. Sem ela, o
  // aviso só sai na hora.
  outbox = null,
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

  async function changePin(me) {
    if (!(await limits.spend(me.tag, 'pins'))) {
      return { code: 'limit', ...(await myPin(me)) };
    }

    const own = await pins.regenerate(me.tag);

    return { code: 'changed', ...own, share: shareOf(own.pin) };
  }

  // Dois toques no botão são uma troca só: os dois recebem o PIN que ficou valendo.
  const changingPin = new Map();

  async function newPin(me) {
    if (!changingPin.has(me.tag)) {
      changingPin.set(me.tag, changePin(me).finally(() => changingPin.delete(me.tag)));
    }

    return await changingPin.get(me.tag);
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

  // O aviso de cada momento da amizade: em que situação ele ainda faz sentido e como sai.
  const ANNOUNCE = {
    amizade_aceita: {
      estado: 'ativa',
      send: async ({ from, to }) => {
        const copy = await copyOf(to.tag, from.tag);
        const name = from.firstName || 'Seu amigo';

        return await notify.tracked(to.phone, copy?.apelido
          ? `🎉 *${name}* aceitou seu convite! Vocês já podem dividir despesas por aqui. Exemplo: *dividir 100 com ${copy.apelido}*`
          : `🎉 *${name}* aceitou seu convite!\nVocê já tem alguém com esse nome na sua lista. Como quer chamar esta pessoa? Envie, por exemplo: *apelido ${name} trabalho*`);
      },
    },
    amizade_pedida: {
      estado: 'pendente',
      // Um limite por dia também para quem recebe: o convite fica guardado, mas o WhatsApp não vira um spam. Só conta o
      // que chegou: um aviso esperando a vez é tentado várias vezes.
      send: async ({ from, pair, to }) => {
        if (!(await limits.spend(to.tag, 'recebidos'))) {
          return { ok: false };
        }

        const result = await inbox.ask(to, {
          id: from.tag, kind: KIND, options: INVITE_OPTIONS, params: { quem: from.firstName || 'Alguém' }, text: inviteText(from, BY_NUMBER.has(pair.origem)),
        });

        if (!result.ok) {
          await limits.giveBack(to.tag, 'recebidos');
        }

        return result;
      },
    },
    amizade_recusada: {
      estado: 'recusada',
      send: async ({ from, to }) => await notify.tracked(to.phone, `O convite de amizade que você enviou para ${from.firstName || 'essa pessoa'} não foi aceito.`),
    },
    // Quem foi convidado pelo número criou a conta. O convite em si apareceu nas boas-vindas dele.
    convite_entregue: {
      estado: 'pendente',
      isExtra: true,
      send: async ({ from, to }) => await notify.tracked(to.phone, `🎉 ${from.firstName || 'A pessoa que você convidou'} criou a conta no SalvaMoney e já recebeu o seu convite de amizade.`),
    },
  };

  // Escreve e envia um aviso, uma vez por mudança. Devolve o que o canal respondeu ({ ok, reason? }), ou null quando não
  // há mais o que avisar: ele já saiu, ou a situação mudou enquanto esperava na fila.
  async function sendNow({ de, para, pedido, tipo }) {
    const [pair, from, to] = await Promise.all([friendships.between(de, para), userData.getContact(de), userData.getContact(para)]);
    const { estado, isExtra, send: write } = ANNOUNCE[tipo] || {};

    if (!write || !to?.phone || !from || pair?.id !== pedido || pair.estado !== estado || (!isExtra && !friendships.isUntold(pair))) {
      return null;
    }

    const result = await write({ from, pair, to });

    if (result.ok && !isExtra) {
      await friendships.markTold(pair);
    }

    return result;
  }

  // Um aviso por vez entre as mesmas duas pessoas. Quem toca duas vezes em "aceitar" chega aqui antes de o primeiro envio
  // terminar: o segundo espera, vê que o aviso já saiu e não manda outro.
  const send = async (notice) => await locks.run(`amizade_${pairKey(notice.de, notice.para)}`, async () => await sendNow(notice));

  outbox?.register(KIND, send);

  // Outro pedido ainda está enviando este mesmo aviso: ele cuida disso.
  function whenBusy(error) {
    if (error.code !== 'busy') {
      throw error;
    }
  }

  // A outra pessoa fica sabendo do que mudou. O que acabou de acontecer (`isNew`) entra também na central de
  // notificações dela e na fila de avisos. Repetir um pedido só tenta de novo o aviso que ainda não saiu. Devolve se saiu agora,
  // ou undefined quando não havia o que avisar.
  async function announce(tipo, { from, isNew, pair, to }) {
    const notice = { de: from, para: to, pedido: pair?.id, tipo };

    if (!pair || !isNew || !outbox) {
      return pair ? (await send(notice).catch(whenBusy))?.ok : undefined;
    }

    const { changes, records: [record] } = await outbox.prepare([{ ...notice, subject: KIND }]);

    await update(ref(db), changes);

    return await outbox.deliver(record);
  }

  // As duas pessoas ficam sabendo que a amizade começou. Devolve o que quem acabou de agir precisa saber.
  async function tellAccepted(me, other, pair, isNew) {
    await inbox.close(me.tag, KIND, other);
    await inbox.close(other, KIND, me.tag);

    return { friend: await copyOf(me.tag, other), notified: await announce('amizade_aceita', { from: me.tag, isNew, pair, to: other }) };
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
      return { code, ...(await tellAccepted(me, other, pair, true)) };
    }

    const notified = ['sent', 'sent_before'].includes(code)
      ? await announce('amizade_pedida', { from: me.tag, isNew: code === 'sent', pair, to: other })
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

    return { code: 'waiting', final, hash };
  }

  // Os convites que a pessoa fez para números sem conta e que ainda valem.
  async function waitingByNumber(tag) {
    const waiting = (await userData.readChild(tag, 'convitesNumero')) || {};
    const limit = now().getTime() - WAITING_INVITE_MS;

    return Object.entries(waiting)
      .filter(([, value]) => value && Date.parse(value.em) > limit)
      .map(([hash, value]) => ({ em: value.em, expiraEm: new Date(Date.parse(value.em) + WAITING_INVITE_MS).toISOString(), final: value.final, hash }));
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
    const invited = [];

    if (!Object.keys(waiting).length) {
      return invited;
    }

    for (const [rawTag, value] of Object.entries(waiting)) {
      const tag = normalizeAccessTag(rawTag);
      const inviter = tag && tag !== me.tag && value && Date.parse(value.em) > limit ? await userData.getContact(tag) : null;
      const { code, pair } = inviter ? await change('request', { tag }, me.tag, { origin: 'espera' }) : {};

      if (code === 'sent') {
        invited.push({ ...inviter, pair });
        // O convite aparece nas boas-vindas de quem acabou de criar a conta, sem outra mensagem.
        await friendships.markTold(pair);
      }
    }

    await update(ref(db), {
      [`${WAITING_NODE}/${hash}`]: null,
      ...Object.fromEntries(Object.keys(waiting).map((tag) => [`${userPath(tag)}/convitesNumero/${hash}`, null])),
    });

    for (const { pair, tag } of invited) {
      await announce('convite_entregue', { from: me.tag, isNew: true, pair, to: tag });
    }

    return invited;
  }

  async function accept(me, other) {
    const { code, pair } = await change('accept', me, other);
    // "Já são amigos" também é a resposta de quem aceitou, viu a mensagem de falha e tentou de novo.
    const isNew = code === 'accepted';
    const isMine = isNew || (code === 'friends' && pair?.para === me.tag && friendships.isUntold(pair));

    return isMine ? { code: 'accepted', isNew, ...(await tellAccepted(me, other, pair, isNew)) } : { code, friend: await copyOf(me.tag, other) };
  }

  async function decline(me, other) {
    const friend = await copyOf(me.tag, other);
    const { code, pair } = await change('decline', me, other);

    if (code === 'not_found') {
      return { code, friend };
    }

    await inbox.close(me.tag, KIND, other);

    return { code, friend, notified: await announce('amizade_recusada', { from: me.tag, isNew: code === 'declined', pair, to: other }) };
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
