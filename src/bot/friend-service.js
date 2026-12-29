'use strict';

const { normalizeAccessTag } = require('../services/user-service');
const { firstName, normalizedCommand } = require('./finance-utils');
const { findFriendMentions, normalizeNickname } = require('./friend-matcher');
const { PHONE_TEXT, digitsOf, formatPhone, phoneEnding, phoneHash, samePhone } = require('./phone');
const { sessionTag, userPath } = require('./user-data');

const REINVITE_INTERVAL_MS = 24 * 60 * 60 * 1000;
// Convite para um número que ainda não tem conta: espera por ela até este prazo.
const WAITING_INVITE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_INVITES_PER_DAY = 15;
const WAITING_NODE = 'convitesAmizade';
const RESERVED_NICKNAMES = new Set([
  'amiga', 'amigo', 'cancelar', 'cartao', 'credito', 'debito', 'eu', 'mim', 'nao', 'ninguem',
  'pix', 'sim', 'todos', 'todo mundo', 'voce', 'padrao',
]);
const OPEN_STATES = new Set(['ativa', 'convite_enviado', 'convite_recebido']);
const HOW_TO_ADD = 'Envie *adicionar amigo* e o WhatsApp da pessoa, com DDD. Exemplo: *adicionar amigo 11 98888-7777*';

function validateNickname(raw) {
  const nickname = String(raw || '')
    .replace(/[“”"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const normalized = normalizeNickname(nickname);

  if (nickname.length < 2 || nickname.length > 30) {
    return { error: 'O apelido precisa ter entre 2 e 30 caracteres.' };
  }

  if (!/[\p{L}]/u.test(nickname) || !/^[\p{L}\p{N}' -]+$/u.test(nickname)) {
    return { error: 'Use só letras, números e espaços no apelido. Exemplo: Carlos trabalho' };
  }

  if (RESERVED_NICKNAMES.has(normalized)) {
    return { error: `"${nickname}" é uma palavra reservada. Escolha outro apelido.` };
  }

  return {
    nickname: nickname.split(' ').map((word) => `${word[0].toUpperCase()}${word.slice(1)}`).join(' '),
    normalized,
  };
}

const ADD = '(?:adicionar|adiciona|adicione|add|convidar|convida|convide)';
const A_FRIEND = '(?:(?:um|uma|o|a|meu|minha|como|de|novo|nova|outro|outra|mais)\\s+)*amig[oa]s?';
const BY = '(?:(?:a|o|da|do|de|com|pel[oa]|para|pra)\\s+)?(?:(?:tag|n[uú]mero|whats(?:app)?|zap|telefone|celular|contato)\\s+)?';
// "Adicionar amigo 11 98888-7777", "adicionar 11988887777" ou, como antes, "adicionar amigo 123456".
const INVITE_WITH_WORD = new RegExp(`^${ADD}\\s+${A_FRIEND}\\s+${BY}(.+)$`, 'i');
const INVITE_BY_PHONE = new RegExp(`^${ADD}\\s+${BY}(${PHONE_TEXT})$`, 'i');
const INVITE_ALONE = new RegExp(`^(?:${ADD}\\s+(?:${A_FRIEND}|algu[eé]m|(?:uma\\s+)?pessoas?)|como (?:(?:eu )?(?:fa[cç]o|fazer|posso|consigo) (?:(?:para|pra) )?|eu )?(?:adicionar|adiciono|convidar|convido|chamar|chamo) (?:um |uma |meu |minha )?(?:amig[oa]s?|algu[eé]m|(?:uma )?pessoa))$`, 'i');
const WHO = '(?:\\s+(?:(?:de|da|do|o|a)\\s+)?(?:tag\\s+)?(.+))?';
// A resposta de "qual é o WhatsApp da pessoa?": só o número, ou "o número dela é 11 98888-7777".
const PHONE_ANSWER = new RegExp(`^([^\\d+(]{0,40}?)(${PHONE_TEXT})[\\s.!]*$`);

function readPhoneAnswer(text) {
  const [, , phone] = String(text || '').trim().match(PHONE_ANSWER) || [];

  return phone || null;
}

// A pessoa de um convite: os 6 dígitos de antes, o final do número ou o primeiro nome.
function whoFrom(raw) {
  const text = String(raw || '').trim();

  if (!text) {
    return null;
  }

  const digits = digitsOf(text);

  if (digits && !/\p{L}/u.test(text)) {
    return digits.length === 6 ? { tag: digits } : digits.length === 4 ? { ending: digits } : { phone: text };
  }

  return { name: text };
}

// "Quero adicionar um amigo" e "pode aceitar o convite" são o mesmo pedido, dito com educação.
const ASKING = /^(?:(?:eu\s+)?(?:quero|queria|gostaria\s+de|preciso|posso|pode|poderia|consegue|d[aá]\s+(?:para|pra)|vamos|bora)\s+(?:me\s+)?)(?=(?:adicionar|add|convidar|aceitar|recusar|remover|cancelar)\b)/i;

function parseFriendCommand(text) {
  const original = String(text || '').trim().replace(/[?!.]+$/, '').replace(ASKING, '');
  const command = normalizedCommand(original);
  let match = original.match(INVITE_BY_PHONE) || original.match(INVITE_WITH_WORD);

  if (match) {
    const target = match[1].trim();
    const tag = /^\d{6}$/.test(target) ? target : null;

    return tag ? { action: 'invite', tag } : { action: 'invite', phone: target };
  }

  // O código de 6 dígitos de antes continua valendo.
  match = command.match(/^(?:adicionar|adiciona|add|convidar)\s+(?:tag\s+)?(\d{6})$/);

  if (match) {
    return { action: 'invite', tag: match[1] };
  }

  if (INVITE_ALONE.test(original.replace(/[?!.]+$/, ''))) {
    return { action: 'invite_help' };
  }

  match = command.match(new RegExp(`^aceit(?:ar|o)\\s+(?:o\\s+|a\\s+)?(?:amig[oa]|amizade|convite)${WHO}$`));

  if (match) {
    return { action: 'accept', who: whoFrom(match[1]) };
  }

  match = command.match(new RegExp(`^recus(?:ar|o)\\s+(?:o\\s+|a\\s+)?(?:amig[oa]|amizade|convite)${WHO}$`));

  if (match) {
    return { action: 'decline', who: whoFrom(match[1]) };
  }

  // Só "aceitar" ou "recusar": vale para o convite de amizade que estiver esperando, se houver um.
  match = command.match(/^(?:(aceit)(?:ar|o)|recus(?:ar|o))$/);

  if (match) {
    return { action: match[1] ? 'accept' : 'decline', bare: true, who: null };
  }

  match = command.match(new RegExp(`^cancelar\\s+convite(?:\\s+de\\s+amizade)?(?:\\s+(?:para|pra))?${WHO}$`));

  if (match) {
    return { action: 'cancel_invite', who: whoFrom(match[1]) };
  }

  if (/^(meus amigos|minhas amigas|amigos|listar amigos|ver amigos|lista de amigos|convites|convites de amizade|meus convites)$/.test(command)) {
    return { action: 'list' };
  }

  match = original.match(/^apelido\s+(?:(\d{6})\s+)?(.+)$/i);

  if (match) {
    return { action: 'nickname', nickname: match[2], tag: match[1] || null };
  }

  match = original.match(/^(?:apelidar|chamar)\s+(?:o\s+|a\s+)?(?:amig[oa]\s+)?(?:tag\s+)?(\d{6})\s+(?:como|de)\s+(.+)$/i);

  if (match) {
    return { action: 'nickname', nickname: match[2], tag: match[1] };
  }

  match = original.match(/^renomear\s+(?:amig[oa]\s+)?(.+?)\s+para\s+(.+)$/i);

  if (match) {
    return { action: 'rename', from: match[1], nickname: match[2] };
  }

  match = original.match(/^(?:remover|excluir|apagar)\s+amig[oa]\s+(.+)$/i) ||
    original.match(/^desfazer\s+amizade\s+(?:com\s+)?(.+)$/i);

  if (match) {
    return { action: 'remove', name: match[1] };
  }

  if (/\bcarteira\s+compartilhada\b/.test(command)) {
    return { action: 'shared_wallet' };
  }

  return null;
}

function createFriendService({
  botPhone = '',
  db,
  firebaseOps,
  notify,
  now = () => new Date(),
  remember = async () => {},
  todayIso = () => new Date().toISOString().slice(0, 10),
  userData,
}) {
  const { ref, update } = firebaseOps;

  async function listFriends(tag) {
    const amigos = (await userData.readChild(tag, 'amigos')) || {};

    return Object.entries(amigos)
      .map(([friendTag, value]) => ({
        ...(value || {}),
        tag: normalizeAccessTag(friendTag),
      }))
      .filter((friend) => friend.tag)
      .sort((a, b) => String(a.apelido || a.primeiroNome || '').localeCompare(String(b.apelido || b.primeiroNome || '')));
  }

  async function activeFriends(tag) {
    return (await listFriends(tag)).filter((friend) => friend.estado === 'ativa' && friend.apelido);
  }

  async function findActiveFriendByTag(tag, friendTag) {
    return (await listFriends(tag)).find((friend) => friend.tag === friendTag && friend.estado === 'ativa') || null;
  }

  function friendPath(ownerTag, friendTag) {
    return `${userPath(ownerTag)}/amigos/${friendTag}`;
  }

  function fieldsUpdate(ownerTag, friendTag, fields) {
    return Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [`${friendPath(ownerTag, friendTag)}/${key}`, value])
    );
  }

  const nameOf = (friend) => friend.apelido || friend.primeiroNome || 'Alguém';
  const withEnding = (friend) => `${nameOf(friend)}${friend.final ? ` (final ${friend.final})` : ''}`;

  // O apelido já nasce com o primeiro nome. Só fica em aberto quando esse nome já é de outro amigo.
  function firstNickname(friends, friendTag, name) {
    const { error, nickname, normalized } = validateNickname(firstName(name));
    const taken = friends.some((friend) => friend.tag !== friendTag && OPEN_STATES.has(friend.estado) &&
      friend.apelido && normalizeNickname(friend.apelido) === normalized);

    return error || taken ? null : nickname;
  }

  // Um limite por dia evita que alguém saia testando números.
  async function overDailyLimit(tag) {
    const today = todayIso();
    const count = await userData.readChild(tag, 'convitesDia');
    const total = count?.dia === today ? Number(count.total) || 0 : 0;

    if (total >= MAX_INVITES_PER_DAY) {
      return true;
    }

    await userData.updateChild(tag, 'convitesDia', { dia: today, total: total + 1 });

    return false;
  }

  function inviteText() {
    const own = digitsOf(typeof botPhone === 'function' ? botPhone() : botPhone);
    const link = own ? `https://wa.me/${own}?text=oi` : '';

    return [
      'Para chamar, encaminhe esta mensagem para a pessoa:',
      `_Oi! Estou usando o SalvaMoney para organizar meus gastos e dividir contas. Cria a sua conta também: ${link ? `é só mandar um "oi" aqui ${link}` : 'é só mandar um "oi" para o SalvaMoney no WhatsApp'}._`,
    ].join('\n');
  }

  // O número ainda não tem conta: o convite fica guardado e aparece quando a conta for criada.
  async function inviteLater(tag, phone) {
    const hash = phoneHash(phone);
    const timestamp = now().toISOString();
    const ending = phoneEnding(phone);

    await update(ref(db), {
      [`${WAITING_NODE}/${hash}/${tag}`]: { em: timestamp },
      [`${userPath(tag)}/convitesNumero/${hash}`]: { em: timestamp, final: ending },
    });

    return [
      `O número com final ${ending} ainda não tem conta no SalvaMoney.`,
      'Deixei o convite guardado: assim que a pessoa criar a conta, ele aparece para ela.',
      '',
      inviteText(),
    ].join('\n');
  }

  async function inviteByPhone(session, typed) {
    const tag = sessionTag(session);
    const { contact, error, variants } = await userData.getContactByPhone(typed, { ownerPhone: session.phone });

    if (error) {
      return [
        /\d/.test(String(typed))
          ? 'Preciso do número completo, com DDD. Só o final não serve, porque mais de uma pessoa pode ter o mesmo final.'
          : 'Para adicionar, eu preciso do número de WhatsApp da pessoa.',
        'Exemplo: *adicionar amigo 11 98888-7777*',
        'Se preferir, compartilhe o contato dela aqui comigo.',
      ].join('\n');
    }

    if (contact?.tag === tag || variants.some((phone) => samePhone(phone, session.phone))) {
      return 'Esse é o seu próprio número. 🙂';
    }

    if (await overDailyLimit(tag)) {
      return 'Você já enviou muitos convites hoje. Tente de novo amanhã.';
    }

    return contact ? await invite(session, contact.tag, { counted: true }) : await inviteLater(tag, variants[0]);
  }

  function inviteNotice(me, tag) {
    return [
      `👋 *${me?.firstName || 'Alguém'}*${me?.phone ? ` (WhatsApp com final ${phoneEnding(me.phone)})` : ''} quer te adicionar como amigo no SalvaMoney.`,
      'Amigos dividem contas e cobram um ao outro. Cada um só vê o que é dos dois: os seus gastos continuam só seus.',
      '',
      'Para aceitar, responda: *aceitar amigo*',
      'Se não conhece, responda: *recusar amigo*',
      // Com mais de um convite, o final do número diz qual é.
      ...(me?.phone ? [] : [`(código: ${tag})`]),
    ].join('\n');
  }

  async function invite(session, targetTag, { counted = false } = {}) {
    const tag = sessionTag(session);
    const friendTag = normalizeAccessTag(targetTag);

    if (!friendTag) {
      return HOW_TO_ADD;
    }

    if (friendTag === tag) {
      return 'Esse código é o seu. 🙂';
    }

    const contact = await userData.getContact(friendTag);

    if (!contact) {
      return `Não encontrei ninguém com esse código. ${HOW_TO_ADD}`;
    }

    const friends = await listFriends(tag);
    const existing = friends.find((friend) => friend.tag === friendTag);

    if (existing?.estado === 'ativa') {
      return `Vocês já são amigos${existing.apelido ? ` (${existing.apelido})` : ''}. Para dividir uma conta: *dividir 100 com ${existing.apelido || contact.firstName}*`;
    }

    if (existing?.estado === 'convite_enviado') {
      return `O convite para ${contact.firstName} já foi enviado. Agora é só esperar a resposta.`;
    }

    if (existing?.estado === 'convite_recebido') {
      return await accept(session, { tag: friendTag });
    }

    const lastInvite = new Date(existing?.ultimoConviteEm || 0).getTime();

    if (existing && now().getTime() - lastInvite < REINVITE_INTERVAL_MS) {
      return 'Você já convidou essa pessoa há pouco tempo. Tente de novo depois de 24 horas.';
    }

    if (!counted && await overDailyLimit(tag)) {
      return 'Você já enviou muitos convites hoje. Tente de novo amanhã.';
    }

    const me = await userData.getContact(tag);
    const timestamp = now().toISOString();

    await update(ref(db), {
      ...fieldsUpdate(tag, friendTag, {
        atualizadoEm: timestamp,
        criadoEm: existing?.criadoEm || timestamp,
        estado: 'convite_enviado',
        final: phoneEnding(contact.phone) || null,
        primeiroNome: contact.firstName,
        ultimoConviteEm: timestamp,
      }),
      ...fieldsUpdate(friendTag, tag, {
        atualizadoEm: timestamp,
        criadoEm: timestamp,
        estado: 'convite_recebido',
        final: phoneEnding(me?.phone) || null,
        primeiroNome: me?.firstName || 'Alguém',
      }),
    });

    await notify(contact.phone, inviteNotice(me, tag));

    return `Convite enviado para ${contact.firstName} ✅ Assim que aceitar, vocês já podem dividir contas.`;
  }

  // Escolhe o convite de que a pessoa está falando: pelo código, pelo final do número ou pelo nome.
  async function pickInvite(tag, who, estado) {
    const invites = (await listFriends(tag)).filter((friend) => friend.estado === estado);
    const name = who?.name ? normalizeNickname(firstName(who.name)) : '';
    const matches = !who ? invites : invites.filter((friend) => (who.tag && friend.tag === who.tag) ||
      (who.ending && friend.final === who.ending) ||
      (name && normalizeNickname(firstName(friend.primeiroNome)) === name));

    return { invite: matches.length === 1 ? matches[0] : null, invites, matches };
  }

  const inviteOptions = (invites, verb) => invites.map((friend) =>
    `- ${withEnding(friend)}: *${verb} amigo ${friend.final || friend.tag}*`);

  async function accept(session, who) {
    const tag = sessionTag(session);
    const { invite: selected, invites } = await pickInvite(tag, who, 'convite_recebido');

    if (!selected) {
      return invites.length > 1
        ? ['Você tem mais de um convite. Qual deles?', ...inviteOptions(invites, 'aceitar')].join('\n')
        : invites.length === 1 && who
          ? `Não achei esse convite. O que está esperando é o de ${withEnding(invites[0])}: *aceitar amigo*`
          : 'Não encontrei convite de amizade esperando por você.';
    }

    const timestamp = now().toISOString();
    const [me, contact, myFriends, theirFriends] = await Promise.all([
      userData.getContact(tag), userData.getContact(selected.tag), listFriends(tag), listFriends(selected.tag),
    ]);
    const myNickname = firstNickname(myFriends, selected.tag, contact?.firstName || selected.primeiroNome);
    const theirNickname = firstNickname(theirFriends, tag, me?.firstName);
    const active = { aceitaEm: timestamp, atualizadoEm: timestamp, estado: 'ativa' };

    await update(ref(db), {
      ...fieldsUpdate(tag, selected.tag, { ...active, ...(myNickname ? { apelido: myNickname } : {}) }),
      ...fieldsUpdate(selected.tag, tag, { ...active, ...(theirNickname ? { apelido: theirNickname } : {}) }),
    });

    await notify(contact?.phone, theirNickname
      ? `✅ ${me?.firstName || 'Seu amigo'} aceitou seu convite! Já dá para dividir contas: *dividir 100 com ${theirNickname}*`
      : [
        `✅ ${me?.firstName || 'Seu amigo'} aceitou seu convite!`,
        `Você já tem alguém com esse nome. Como quer chamar esta pessoa? Envie: *apelido ${me?.firstName || 'Nome'} trabalho*`,
      ].join('\n'));

    const friendName = contact?.firstName || selected.primeiroNome || 'essa pessoa';

    return myNickname
      ? [
        `Agora vocês são amigos ✅ Vou chamar essa pessoa de *${myNickname}*.`,
        `Para dividir uma conta: *dividir 100 com ${myNickname}*`,
        `Para chamar de outro jeito: *renomear ${myNickname} para ${myNickname} trabalho*`,
      ].join('\n')
      : [
        'Agora vocês são amigos ✅',
        `Você já tem alguém chamado ${friendName}. Como quer chamar esta pessoa? Envie: *apelido ${friendName} trabalho*`,
      ].join('\n');
  }

  async function decline(session, who) {
    const tag = sessionTag(session);
    const { invite: selected, invites } = await pickInvite(tag, who, 'convite_recebido');

    if (!selected) {
      return invites.length > 1
        ? ['Você tem mais de um convite. Qual deles?', ...inviteOptions(invites, 'recusar')].join('\n')
        : 'Não encontrei convite de amizade esperando por você.';
    }

    const timestamp = now().toISOString();
    const [me, contact] = await Promise.all([userData.getContact(tag), userData.getContact(selected.tag)]);

    await update(ref(db), {
      ...fieldsUpdate(tag, selected.tag, { atualizadoEm: timestamp, estado: 'recusada' }),
      ...fieldsUpdate(selected.tag, tag, { atualizadoEm: timestamp, estado: 'recusada' }),
    });
    await notify(contact?.phone, `O convite de amizade que você enviou para ${me?.firstName || 'essa pessoa'} não foi aceito.`);

    return 'Convite recusado. A pessoa foi avisada.';
  }

  async function waitingByNumber(tag) {
    const waiting = (await userData.readChild(tag, 'convitesNumero')) || {};
    const limit = now().getTime() - WAITING_INVITE_MS;

    return Object.entries(waiting)
      .filter(([, value]) => value && Date.parse(value.em) > limit)
      .map(([hash, value]) => ({ final: value.final, hash }));
  }

  async function cancelInvite(session, who) {
    const tag = sessionTag(session);
    const { invite: selected, invites } = await pickInvite(tag, who, 'convite_enviado');
    const byNumber = await waitingByNumber(tag);
    const numberMatch = who?.ending ? byNumber.filter(({ final }) => final === who.ending) : !who && !invites.length ? byNumber : [];
    const timestamp = now().toISOString();

    if (!selected && numberMatch.length === 1) {
      await update(ref(db), {
        [`${WAITING_NODE}/${numberMatch[0].hash}/${tag}`]: null,
        [`${userPath(tag)}/convitesNumero/${numberMatch[0].hash}`]: null,
      });

      return 'Convite cancelado.';
    }

    if (!selected) {
      return invites.length + byNumber.length > 1
        ? [
          'Você tem mais de um convite enviado. Qual deles?',
          ...inviteOptions(invites, 'cancelar convite').map((line) => line.replace('cancelar convite amigo', 'cancelar convite')),
          ...byNumber.map(({ final }) => `- número com final ${final}: *cancelar convite ${final}*`),
        ].join('\n')
        : 'Não encontrei convite enviado esperando resposta.';
    }

    await update(ref(db), {
      ...fieldsUpdate(tag, selected.tag, { atualizadoEm: timestamp, estado: 'removida' }),
      ...fieldsUpdate(selected.tag, tag, { atualizadoEm: timestamp, estado: 'removida' }),
    });
    await remember(session, [], { isNew: true });

    return 'Convite cancelado.';
  }

  // A conta acabou de ser criada: mostra os convites que estavam esperando por este número.
  async function claimWaitingInvites(session) {
    const tag = sessionTag(session);
    const hash = phoneHash(session.phone);
    const waiting = (await userData.read(`${WAITING_NODE}/${hash}`)) || {};
    const limit = now().getTime() - WAITING_INVITE_MS;
    const me = await userData.getContact(tag);
    const timestamp = now().toISOString();
    const names = [];
    const changes = { [`${WAITING_NODE}/${hash}`]: null };

    for (const [rawTag, value] of Object.entries(waiting)) {
      const inviterTag = normalizeAccessTag(rawTag);
      const inviter = inviterTag && inviterTag !== tag && value && Date.parse(value.em) > limit ? await userData.getContact(inviterTag) : null;

      changes[`${userPath(rawTag)}/convitesNumero/${hash}`] = null;

      if (!inviter) {
        continue;
      }

      Object.assign(changes, fieldsUpdate(inviterTag, tag, {
        atualizadoEm: timestamp,
        criadoEm: value.em,
        estado: 'convite_enviado',
        final: phoneEnding(me?.phone) || null,
        primeiroNome: me?.firstName || 'Alguém',
        ultimoConviteEm: value.em,
      }), fieldsUpdate(tag, inviterTag, {
        atualizadoEm: timestamp,
        criadoEm: timestamp,
        estado: 'convite_recebido',
        final: phoneEnding(inviter.phone) || null,
        primeiroNome: inviter.firstName,
      }));
      names.push(inviter);
    }

    if (Object.keys(waiting).length) {
      await update(ref(db), changes);
    }

    for (const inviter of names) {
      await notify(inviter.phone, `🎉 ${me?.firstName || 'A pessoa que você convidou'} criou a conta no SalvaMoney e já recebeu o seu convite de amizade.`);
    }

    if (!names.length) {
      return '';
    }

    return names.length === 1
      ? `👋 ${names[0].firstName} (WhatsApp com final ${phoneEnding(names[0].phone)}) já tinha te convidado para ser amigo aqui. Para aceitar: *aceitar amigo*`
      : [
        '👋 Você já tem convites de amizade esperando:',
        ...names.map((inviter) => `- ${inviter.firstName} (final ${phoneEnding(inviter.phone)}): *aceitar amigo ${phoneEnding(inviter.phone)}*`),
      ].join('\n');
  }

  // Um contato compartilhado na conversa vira uma pergunta: adicionar essa pessoa?
  function offerContact(session, contacts = []) {
    const [contact] = contacts.filter(({ phone }) => phone && !samePhone(phone, session.phone));

    if (!contact) {
      return 'Não consegui ler o número desse contato. Envie assim: *adicionar amigo 11 98888-7777*';
    }

    const name = firstName(contact.name);

    return {
      message: [
        `Quer adicionar ${name ? `*${name}*` : 'esse contato'} (${formatPhone(contact.phone) || `final ${phoneEnding(contact.phone)}`}) como amigo?`,
        ...(contacts.length > 1 ? ['Recebi mais de um contato. Vou adicionar um por vez, começando por este.'] : []),
        'Responda *sim* para eu enviar o convite.',
      ].join('\n'),
      pendingAction: { numero: digitsOf(contact.phone), tipo: 'friend_invite' },
    };
  }

  async function setNickname(session, command) {
    const tag = sessionTag(session);
    const validation = validateNickname(command.nickname);

    if (validation.error) {
      return validation.error;
    }

    const friends = await listFriends(tag);
    let target = null;

    if (command.from) {
      const from = normalizeNickname(command.from);

      target = friends.find((friend) => friend.estado === 'ativa' && normalizeNickname(friend.apelido) === from) || null;

      if (!target) {
        return `Não encontrei o amigo "${command.from}".`;
      }
    } else if (command.tag) {
      target = friends.find((friend) => friend.tag === command.tag && friend.estado === 'ativa') || null;

      if (!target) {
        return 'Esse código não está entre os seus amigos. Veja a lista: *meus amigos*';
      }
    } else {
      const withoutNickname = friends.filter((friend) => friend.estado === 'ativa' && !friend.apelido);

      if (withoutNickname.length !== 1) {
        return withoutNickname.length > 1
          ? [
            'Tem mais de um amigo sem apelido. Escolha um nome para cada um:',
            ...withoutNickname.map((friend) => `- ${withEnding(friend)}: *apelido ${friend.tag} ${friend.primeiroNome || 'Nome'} trabalho*`),
          ].join('\n')
          : 'Para mudar o nome de um amigo, envie: *renomear Carlos para Carlos trabalho*';
      }

      [target] = withoutNickname;
    }

    const duplicate = friends.find((friend) =>
      friend.tag !== target.tag &&
      OPEN_STATES.has(friend.estado) &&
      friend.apelido &&
      normalizeNickname(friend.apelido) === validation.normalized
    );

    if (duplicate) {
      return [
        `Você já tem um amigo chamado ${duplicate.apelido}.`,
        `Escolha um apelido diferente, por exemplo: ${validation.nickname} trabalho`,
      ].join('\n');
    }

    await remember(session, [`amigos/${target.tag}/apelido`]);
    await update(ref(db), fieldsUpdate(tag, target.tag, {
      apelido: validation.nickname,
      atualizadoEm: now().toISOString(),
    }));

    return `Pronto! Vou chamar essa pessoa de ${validation.nickname} ✅ Para dividir uma conta: *dividir 100 com ${validation.nickname}*`;
  }

  async function listMessage(session) {
    const tag = sessionTag(session);
    const [friends, byNumber] = await Promise.all([listFriends(tag), waitingByNumber(tag)]);
    const active = friends.filter((friend) => friend.estado === 'ativa');
    const received = friends.filter((friend) => friend.estado === 'convite_recebido');
    const sent = friends.filter((friend) => friend.estado === 'convite_enviado');

    if (!active.length && !received.length && !sent.length && !byNumber.length) {
      return [
        'Você ainda não tem amigos por aqui.',
        `Para adicionar alguém que já tem conta: ${HOW_TO_ADD[0].toLowerCase()}${HOW_TO_ADD.slice(1)}`,
        'Também dá para compartilhar o contato da pessoa aqui na conversa.',
      ].join('\n');
    }

    const lines = [];

    if (active.length) {
      lines.push('👥 Seus amigos:', ...active.map((friend, index) => friend.apelido
        ? `${index + 1}. ${friend.apelido}`
        : `${index + 1}. ${withEnding(friend)}, ainda sem apelido. Envie: *apelido ${friend.tag} ${friend.primeiroNome || 'Nome'} trabalho*`));
    }

    if (received.length) {
      lines.push('', 'Convites que você recebeu:', ...(received.length === 1
        ? [`- ${withEnding(received[0])}: *aceitar amigo* ou *recusar amigo*`]
        : inviteOptions(received, 'aceitar')));
    }

    if (sent.length || byNumber.length) {
      lines.push('', 'Convites que você enviou (esperando resposta):',
        ...sent.map((friend) => `- ${withEnding(friend)}`),
        ...byNumber.map(({ final }) => `- número com final ${final} (ainda sem conta)`));
    }

    if (active.some((friend) => friend.apelido)) {
      lines.push('', `Para dividir uma conta: *dividir 100 com ${active.find((friend) => friend.apelido).apelido}*`);
    }

    lines.push(`Para adicionar mais alguém: *adicionar amigo* e o WhatsApp da pessoa, com DDD.`);

    return lines.join('\n').trim();
  }

  async function requestRemoval(session, name) {
    const tag = sessionTag(session);
    const normalized = normalizeNickname(name);
    const friends = await listFriends(tag);
    const friend = friends.find((item) =>
      item.estado === 'ativa' && item.apelido && normalizeNickname(item.apelido) === normalized);

    if (!friend) {
      // Quem ainda não aceitou não é amigo: o que dá para desfazer é o convite.
      const invited = friends.find((item) => item.estado === 'convite_enviado' && normalizeNickname(firstName(item.primeiroNome)) === normalized);

      return invited
        ? `${invited.primeiroNome} ainda não aceitou o seu convite. Para cancelar o convite: *cancelar convite ${invited.primeiroNome}*`
        : `Não encontrei *${String(name).trim()}* entre os seus amigos. Para ver a lista: *meus amigos*`;
    }

    return {
      message: [
        `Remover a amizade com ${friend.apelido}?`,
        'O histórico e as pendências continuam visíveis; nada financeiro é apagado.',
        'Novas divisões e cobranças com essa pessoa ficam bloqueadas.',
        '',
        'Responda SIM para confirmar ou CANCELAR.',
      ].join('\n'),
      pendingAction: {
        friendTag: friend.tag,
        tipo: 'friend_remove',
      },
    };
  }

  async function confirmRemoval(session, friendTag) {
    const tag = sessionTag(session);
    const friend = await findActiveFriendByTag(tag, friendTag);

    if (!friend) {
      return 'Essa amizade já não está ativa.';
    }

    const timestamp = now().toISOString();

    await update(ref(db), {
      ...fieldsUpdate(tag, friendTag, { atualizadoEm: timestamp, estado: 'removida', removidaEm: timestamp }),
      ...fieldsUpdate(friendTag, tag, { atualizadoEm: timestamp, estado: 'removida', removidaEm: timestamp }),
    });

    return `Amizade com ${friend.apelido} removida. Histórico e pendências foram preservados.`;
  }

  // Perguntas sobre gastos de um amigo: amigos só veem operações em comum.
  async function privacyGuard(session, text) {
    const command = normalizedCommand(text);

    if (!/\b(gast|extrato|resumo|saldo|fatura|salario|renda|orcamento)\w*\b/.test(command)) {
      return null;
    }

    // "gastei com Carlos" / "dividir entre" são operações, não consultas sobre o amigo.
    if (/\b(com|entre|c)\b/.test(command) || /^(gastei|paguei|comprei|dividir|rachar|cobrar)\b/.test(command)) {
      return null;
    }

    const friends = (await listFriends(sessionTag(session))).filter((friend) => friend.apelido);
    const { matches } = findFriendMentions(text, friends, { requireVerb: false });

    if (!matches.length) {
      return null;
    }

    const friend = matches[0].friend;

    return [
      `🔒 Não mostro os gastos pessoais de ${friend.apelido}.`,
      'Amigos veem somente as operações em que os dois participam.',
      `Para ver o que há entre vocês: cobranças com ${friend.apelido}`,
    ].join('\n');
  }

  async function process(session, text) {
    const command = parseFriendCommand(text);

    if (!command) {
      return await privacyGuard(session, text);
    }

    if (command.action === 'invite') {
      return command.tag ? await invite(session, command.tag) : await inviteByPhone(session, command.phone);
    }

    if (command.action === 'invite_help') {
      // A resposta seguinte, só com o número ou com o contato compartilhado, já vira o convite.
      return {
        message: [
          'Claro! Qual é o WhatsApp da pessoa? Me mande o número com DDD, assim: *11 98888-7777*',
          'Se preferir, compartilhe o contato dela aqui na conversa.',
          '',
          'Se ela ainda não tiver conta no SalvaMoney, eu te passo um convite para encaminhar.',
        ].join('\n'),
        pendingAction: { tipo: 'friend_number' },
      };
    }

    // "Aceitar", sem dizer o quê, só é comigo quando há um convite de amizade esperando.
    if (command.bare && !(await listFriends(sessionTag(session))).some((friend) => friend.estado === 'convite_recebido')) {
      return null;
    }

    if (command.action === 'accept') {
      return await accept(session, command.who);
    }

    if (command.action === 'decline') {
      return await decline(session, command.who);
    }

    if (command.action === 'cancel_invite') {
      return await cancelInvite(session, command.who);
    }

    if (command.action === 'list') {
      return await listMessage(session);
    }

    if (command.action === 'nickname' || command.action === 'rename') {
      return await setNickname(session, command);
    }

    if (command.action === 'remove') {
      return await requestRemoval(session, command.name);
    }

    if (command.action === 'shared_wallet') {
      return [
        'Carteira compartilhada é uma permissão diferente de amizade e não está ativa.',
        'Amigos só veem as divisões e cobranças em que participam.',
      ].join('\n');
    }

    return null;
  }

  return {
    activeFriends,
    claimWaitingInvites,
    confirmRemoval,
    findActiveFriendByTag,
    inviteByPhone,
    listFriends,
    offerContact,
    process,
  };
}

module.exports = {
  createFriendService,
  parseFriendCommand,
  readPhoneAnswer,
  validateNickname,
};
