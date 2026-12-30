'use strict';

const { getContext } = require('../ai/request-context');
const { createInbox } = require('../social/inbox');
const { validateNickname } = require('../social/nicknames');
const { INVITE_OPTIONS, KIND, createSocialService } = require('../social/social-service');
const { firstName, formatDateBr, joinNames, normalizedCommand } = require('./finance-utils');
const { parseFriendCommand, readFriendAnswer, readPhoneAnswer } = require('./friend-commands');
const { findFriendMentions, normalizeNickname } = require('./friend-matcher');
const { digitsOf, formatPhone, phoneEnding, samePhone } = require('./phone');
const { sessionTag } = require('./user-data');

// A conversa sobre amizades no WhatsApp. As regras (quem pode convidar quem, limites, avisos) ficam em
// src/social, que o painel web também usa: aqui só se entende o que a pessoa disse e se escolhem as palavras.
const HOW_TO_ADD = 'Envie *adicionar amigo* e o PIN de amizade ou o WhatsApp da pessoa, com DDD. Exemplos: *adicionar amigo SM-7K4P9X* ou *adicionar amigo 11 98888-7777*';
const TOO_MANY = 'Você já procurou muita gente hoje. Por segurança, essa parte volta amanhã.';
const PIN_NOT_FOUND = 'Não encontrei ninguém disponível com esse código. Confira se está igual ao que a pessoa te mandou: quando alguém troca de PIN, o antigo para de funcionar.';
const PIN_FORMAT = 'Esse PIN está incompleto ou tem alguma letra trocada. Ele tem *SM-* e mais 6 letras ou números, como *SM-7K4P9X*, sem 0, 1, O, I ou L.';
const PICKS = {
  accept: { ask: 'Você tem mais de um convite. Quer aceitar o de quem?', none: 'Não encontrei convite de amizade esperando por você.', state: 'convite_recebido' },
  block: { ask: 'Quem você quer bloquear?', none: 'Não encontrei essa pessoa entre os seus amigos e convites. Para bloquear alguém, envie *bloquear* e o nome, o PIN de amizade ou o WhatsApp da pessoa.', state: null },
  cancel_invite: { ask: 'Você tem mais de um convite enviado. Quer cancelar o de quem?', none: 'Não encontrei convite enviado esperando resposta.', state: 'convite_enviado' },
  decline: { ask: 'Você tem mais de um convite. Quer recusar o de quem?', none: 'Não encontrei convite de amizade esperando por você.', state: 'convite_recebido' },
  remove: { ask: 'Quem você quer remover?', none: 'Você ainda não tem amigos por aqui.', state: 'ativa' },
  rename_help: { ask: 'De quem você quer mudar o apelido?', none: 'Você ainda não tem amigos por aqui.', state: 'ativa' },
  unblock: { ask: 'Quem você quer desbloquear?', none: 'Você não tem ninguém bloqueado.', state: 'bloqueada' },
};
const MAX_SHOWN = 15;

function createFriendService({
  botPhone = '',
  dateOf = (iso) => String(iso || '').slice(0, 10),
  db,
  firebaseOps,
  // Diz se a pessoa está no meio de outra pergunta do bot, para o aviso não disputar o "1" com ela.
  hasOpenQuestion,
  // O PIN de acesso do painel existe neste servidor? Só então vale a pena explicar a diferença entre os dois.
  hasAccessPin = false,
  logger = console,
  notify,
  now = () => new Date(),
  outbox = null,
  // O que há em aberto entre a pessoa e um amigo, para o perfil da amizade. Quem sabe é a parte das cobranças.
  relationship = async () => null,
  remember = async () => {},
  todayIso = () => new Date().toISOString().slice(0, 10),
  userData,
}) {
  const inbox = createInbox({ db, firebaseOps, hasOpenQuestion, notify, now, userData });
  const social = createSocialService({ botPhone, db, firebaseOps, inbox, logger, notify, now, outbox, todayIso, userData });
  const { active: activeFriends, list: listFriends, nameOf } = social;
  const meOf = (session) => ({ phone: session.phone, tag: sessionTag(session) });
  const withEnding = (friend) => `${nameOf(friend)}${friend.final ? ` (final ${friend.final})` : ''}`;
  const day = (iso) => formatDateBr(dateOf(iso));

  async function findActiveFriendByTag(tag, friendTag) {
    return (await listFriends(tag)).find((friend) => friend.tag === friendTag && friend.estado === 'ativa') || null;
  }

  // Como a pessoa chama cada amigo. Vale também para quem já não é amigo mas ainda tem uma conta em aberto com ela.
  async function nicknamesOf(tag) {
    return new Map((await listFriends(tag)).filter(({ apelido }) => apelido).map(({ apelido, tag: friendTag }) => [friendTag, apelido]));
  }

  const exampleWith = (friend) => `Para dividir uma conta: *dividir 100 com ${friend.apelido}*`;

  // ─── O PIN DE AMIZADE ─────────────────────────────────────
  async function pinMessage(session) {
    const { pin, share } = await social.myPin(meOf(session));

    return [
      `Seu PIN de amizade é *${pin}*`,
      '',
      'Passe para quem você quer ter como amigo aqui. Ele só serve para isso: não abre a sua conta nem mostra seus gastos.',
      '',
      'Se quiser, encaminhe assim:',
      '',
      share.text,
    ].join('\n');
  }

  async function askNewPin(session) {
    const { pin } = await social.myPin(meOf(session));

    return {
      message: `Se eu trocar, o PIN *${pin}* para de funcionar na hora. Quem já é seu amigo continua sendo.\n\nQuer trocar o seu PIN de amizade?`,
      pendingAction: { tipo: 'friend_pin_new' },
    };
  }

  async function newPin(session) {
    const { code, pin, share } = await social.newPin(meOf(session));

    return code === 'limit'
      ? `Você já trocou o PIN várias vezes hoje. O que está valendo é *${pin}*.`
      : `Pronto! Seu novo PIN de amizade é *${pin}*. O anterior não funciona mais.\n\nPara encaminhar:\n\n${share.text}`;
  }

  // ─── CONVIDAR ─────────────────────────────────────────────
  function inviteText() {
    const own = digitsOf(typeof botPhone === 'function' ? botPhone() : botPhone);
    const link = own ? `https://wa.me/${own}?text=oi` : '';

    // O endereço fica por último e sem nada colado nele, para o link não quebrar ao ser encaminhado.
    return [
      'Para chamar, encaminhe esta mensagem para a pessoa:',
      '',
      `Oi! Estou usando o SalvaMoney para organizar meus gastos e dividir contas. Cria a sua conta também: é só mandar um "oi" ${link ? `aqui: ${link}` : 'para o SalvaMoney no WhatsApp.'}`,
    ].join('\n');
  }

  async function inviteLater(session, phone) {
    const { code, final } = await social.requestLater(meOf(session), phone);

    return code === 'limit' ? 'Você já enviou muitos convites hoje. Tente de novo amanhã.' : [
      `O número com final ${final} ainda não tem conta no SalvaMoney.`,
      'Deixei o convite guardado: assim que a pessoa criar a conta, ele aparece para ela.',
      '',
      inviteText(),
    ].join('\n');
  }

  // O que dizer quando a pessoa procurada já tem alguma relação com quem pediu, ou não foi achada.
  async function foundMessage(session, { code, friend }, { byNumber }) {
    const name = friend?.apelido || friend?.primeiroNome;

    switch (code) {
      case 'self': return byNumber ? 'Esse é o seu próprio número. 🙂' : 'Esse código é o seu. 🙂 Passe para a pessoa que quer te adicionar.';
      case 'invalid': return byNumber ? null : PIN_FORMAT;
      case 'limit': return TOO_MANY;
      case 'not_found': return byNumber ? 'Não consigo enviar um convite para esse número agora.' : PIN_NOT_FOUND;
      case 'friends': return friend.apelido ? `Você e *${name}* já são amigos por aqui. ${exampleWith(friend)}` : `Vocês já são amigos. Falta só um apelido para eu saber de quem você está falando: *apelido ${name} trabalho*`;
      case 'sent': return `Seu convite para *${name}* já foi enviado. Agora é só esperar a resposta.`;
      case 'blocked': return `Você bloqueou ${name}. Para convidar, desbloqueie antes: *desbloquear ${name}*`;
      case 'received': return await acceptOf(session, friend.tag);
      default: return null;
    }
  }

  // Procura a pessoa e mostra quem é antes de enviar qualquer coisa.
  async function offer(session, target) {
    if (target.malformed) {
      return PIN_FORMAT;
    }

    const byNumber = target.phone !== undefined;
    const found = await social.find(meOf(session), target);

    if (found.code === 'invalid' && byNumber) {
      return [
        /\d/.test(String(target.phone))
          ? 'Preciso do número completo, com DDD. Só o final não serve, porque mais de uma pessoa pode ter o mesmo final.'
          : 'Para adicionar, eu preciso do PIN de amizade ou do número de WhatsApp da pessoa.',
        'Exemplos: *adicionar amigo SM-7K4P9X* ou *adicionar amigo 11 98888-7777*',
        'Se preferir, compartilhe o contato dela aqui comigo.',
      ].join('\n');
    }

    if (found.code === 'no_account') {
      return await inviteLater(session, found.phone);
    }

    if (found.code !== 'found') {
      return await foundMessage(session, found, { byNumber });
    }

    return {
      message: `Encontrei *${found.friend.primeiroNome}*! Quer enviar uma solicitação de amizade?`,
      pendingAction: { alvo: found.friend.tag, origem: byNumber ? 'telefone' : target.pin ? 'pin' : 'codigo', tipo: 'friend_invite' },
    };
  }

  // O convite, depois do "sim".
  async function send(session, friendTag, origin) {
    const { code, declined, friend, notified, until } = await social.request(meOf(session), friendTag, { origin });
    const name = nameOf(friend);

    switch (code) {
      case 'sent': return notified
        ? `Pronto, enviei o convite. Assim que *${name}* aceitar, vocês já poderão dividir despesas por aqui.`
        : `O convite para *${name}* ficou registrado, mas o aviso no WhatsApp não saiu agora. Ele vai assim que for possível, e o convite também aparece em *meus convites* para ${name}.`;
      case 'accepted': return acceptedText(friend);
      case 'too_soon': return `${declined ? `${name} não aceitou o seu último convite` : `Você convidou ${name} há pouco tempo`}. Dá para tentar de novo a partir de *${day(until)}*.`;
      case 'limit': return 'Você já enviou muitos convites hoje. Tente de novo amanhã.';
      case 'friends': return `Você e *${name}* já são amigos por aqui.`;
      case 'sent_before': return notified
        ? `Pronto, enviei o convite. Assim que *${name}* aceitar, vocês já poderão dividir despesas por aqui.`
        : `Seu convite para *${name}* já foi enviado. Agora é só esperar a resposta.`;
      case 'blocked_by_me': return `Você bloqueou ${name}. Para convidar, desbloqueie antes: *desbloquear ${name}*`;
      default: return 'Não consigo enviar um convite para essa pessoa agora.';
    }
  }

  // Um número já confirmado (o contato compartilhado): vai direto, sem perguntar outra vez.
  async function inviteByPhone(session, phone, { origin = 'contato' } = {}) {
    const found = await social.find(meOf(session), { phone });

    return found.code === 'found' ? await send(session, found.friend.tag, origin) : await offer(session, { phone });
  }

  function askWho() {
    return {
      message: [
        'Claro! Me mande o PIN de amizade da pessoa, como *SM-7K4P9X*, ou o WhatsApp dela com DDD, como *11 98888-7777*.',
        'Se preferir, compartilhe o contato aqui na conversa.',
        '',
        'Quem ainda não tem conta no SalvaMoney recebe o convite quando criar a sua.',
      ].join('\n'),
      pendingAction: { tipo: 'friend_number' },
    };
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

  // ─── RESPONDER ────────────────────────────────────────────
  function acceptedText(friend) {
    return friend?.apelido
      ? `Pronto! Você e *${friend.apelido}* agora são amigos por aqui. ${exampleWith(friend)}`
      : [
        'Pronto, agora vocês são amigos.',
        `Você já tem alguém chamado ${friend?.primeiroNome}. Como quer chamar esta pessoa? Envie, por exemplo: *apelido ${friend?.primeiroNome} trabalho*`,
      ].join('\n');
  }

  async function acceptOf(session, friendTag) {
    const { code, friend } = await social.accept(meOf(session), friendTag);

    switch (code) {
      case 'accepted': return acceptedText(friend);
      case 'friends': return `Você e *${nameOf(friend)}* já são amigos por aqui.`;
      case 'expired': return `Esse convite venceu. Para retomar, é só convidar ${nameOf(friend)}: *adicionar amigo* e o PIN de amizade ou o WhatsApp da pessoa.`;
      default: return PICKS.accept.none;
    }
  }

  async function declineOf(session, friendTag) {
    const { code, friend } = await social.decline(meOf(session), friendTag);

    return code === 'not_found'
      ? PICKS.decline.none
      : `Convite de ${nameOf(friend)} recusado. Se não quiser receber outro dessa pessoa: *bloquear ${nameOf(friend)}*`;
  }

  // "Quem é?" e "bloquear", ditos para um convite que está esperando resposta.
  async function inviteFrom(session, friendTag) {
    return (await social.pendingInvites(sessionTag(session))).find(({ tag }) => tag === friendTag) || null;
  }

  async function explainInvite(session, friendTag) {
    const friend = await inviteFrom(session, friendTag);

    if (!friend) {
      return PICKS.accept.none;
    }

    // O convite apareceu de novo: a próxima resposta curta é para ele.
    await inbox.shown(sessionTag(session), getContext()?.canal, KIND, friendTag, INVITE_OPTIONS);

    return [
      `É *${withEnding(friend)}*, que também usa o SalvaMoney. Esse é o nome que a própria pessoa cadastrou: na dúvida, fale com ela antes de aceitar.`,
      'Se você aceitar, vocês podem dividir contas. Nenhum dos dois vê o saldo, a renda nem os gastos do outro.',
      '',
      ...INVITE_OPTIONS.map(({ label }, index) => `${index + 1}. ${label}`),
      '',
      'Se não conhece essa pessoa, responda *bloquear*.',
    ].join('\n');
  }

  async function cancelOf(session, friendTag) {
    const { code } = await social.cancel(meOf(session), friendTag);

    if (code === 'cancelled') {
      await remember(session, [], { isNew: true });
    }

    return code === 'cancelled' ? 'Convite cancelado.' : PICKS.cancel_invite.none;
  }

  // ─── ESCOLHER A PESSOA ────────────────────────────────────
  // De quem a pessoa está falando: pelo código, pelo final do número, pelo apelido ou pelo primeiro nome.
  function pick(friends, who) {
    if (!who) {
      return friends;
    }

    const name = who.name ? normalizeNickname(who.name) : '';
    const exact = friends.filter((friend) => (who.tag && friend.tag === who.tag) || (who.ending && friend.final === who.ending) ||
      (name && normalizeNickname(friend.apelido) === name));

    return exact.length || !name ? exact : friends.filter((friend) => normalizeNickname(firstName(friend.primeiroNome)) === normalizeNickname(firstName(who.name)));
  }

  function askWhich(action, options, { lead } = {}) {
    const shown = options.slice(0, MAX_SHOWN);

    return {
      message: [lead || PICKS[action].ask, '', ...shown.map((friend, index) => `${index + 1}. ${friend.hash ? `número com final ${friend.final}` : withEnding(friend)}`)].join('\n'),
      pendingAction: { acao: action, opcoes: shown.map((friend) => (friend.hash ? { hash: friend.hash } : { tag: friend.tag })), tipo: 'friend_pick' },
    };
  }

  const ACTIONS = {
    accept: acceptOf,
    block: askBlock,
    cancel_invite: cancelOf,
    decline: declineOf,
    remove: askRemoval,
    rename_help: askNickname,
    unblock: unblockOf,
  };

  // Faz o que foi pedido com a pessoa certa, ou pergunta qual é quando há mais de uma.
  async function withPerson(session, { action, loose, who }) {
    const { ask, none, state } = PICKS[action];
    const { all } = await social.overview(meOf(session));
    const friends = all.filter((friend) => (state ? friend.estado === state : friend.estado !== 'bloqueada'));
    const matches = pick(friends, who);

    // Bloquear quem já está bloqueado, ou desbloquear quem não está: já é assim.
    if (!matches.length && ['block', 'unblock'].includes(action)) {
      const [settled, ...others] = pick(all, who);

      if (settled && !others.length) {
        return action === 'block' ? `${nameOf(settled)} já está na sua lista de bloqueio. Para desfazer: *desbloquear ${nameOf(settled)}*` : `${nameOf(settled)} não está na sua lista de bloqueio.`;
      }
    }

    // "Aceitar Fulano" e "bloquear Fulano" só são comigo quando existe essa pessoa.
    if (loose && !matches.length) {
      return null;
    }

    if (matches.length === 1 && (who || !['block', 'remove', 'rename_help', 'unblock'].includes(action))) {
      return await ACTIONS[action](session, matches[0].tag, matches[0]);
    }

    if (matches.length) {
      return askWhich(action, matches);
    }

    if (who?.pin || who?.phone) {
      return await byCode(session, action, who);
    }

    return friends.length && who
      ? askWhich(action, friends, { lead: `Não achei essa pessoa. ${ask}` })
      : none;
  }

  // "Bloquear SM-…" ou "bloquear 11 98888-7777": alguém que ainda não está em nenhuma lista.
  async function byCode(session, action, who) {
    const found = action === 'block' ? await social.find(meOf(session), who) : {};

    return found.friend ? await askBlock(session, found.friend.tag, found.friend) : found.code === 'limit' ? TOO_MANY : PICKS[action].none;
  }

  async function cancelInvite(session, who) {
    const { sent, waiting } = await social.overview(meOf(session));
    const matches = pick(sent, who);
    const numbers = who?.ending ? waiting.filter(({ final }) => final === who.ending) : who ? [] : waiting;
    const options = [...matches, ...numbers];

    if (options.length > 1) {
      return askWhich('cancel_invite', options);
    }

    if (numbers.length === 1) {
      await social.cancelWaiting(meOf(session), numbers[0].hash);

      return 'Convite cancelado.';
    }

    return matches.length ? await cancelOf(session, matches[0].tag) : PICKS.cancel_invite.none;
  }

  // ─── APELIDO, REMOÇÃO E BLOQUEIO ──────────────────────────
  async function renameTo(session, friendTag, nickname) {
    const { code, error, friend, nickname: tried } = await social.rename(meOf(session), friendTag, nickname);

    if (code === 'taken') {
      return `Você já tem um amigo chamado ${friend.apelido}.\nEscolha um apelido diferente, por exemplo: ${tried} trabalho`;
    }

    if (code !== 'renamed') {
      return error || 'Essa pessoa não está entre os seus amigos. Veja a lista: *meus amigos*';
    }

    return `Pronto! Vou chamar essa pessoa de *${friend.apelido}*. ${exampleWith(friend)}`;
  }

  async function askNickname(session, friendTag, friend) {
    return {
      message: `Como você quer chamar *${nameOf(friend)}*? Responda só o novo apelido.`,
      pendingAction: { alvo: friendTag, tipo: 'friend_rename' },
    };
  }

  async function setNickname(session, command) {
    const tag = sessionTag(session);
    const validation = validateNickname(command.nickname);

    if (validation.error && !command.loose) {
      return validation.error;
    }

    const friends = (await listFriends(tag)).filter((friend) => friend.estado === 'ativa');
    let target = null;

    if (command.from) {
      const matches = pick(friends, { name: command.from });

      if (matches.length !== 1) {
        return command.loose ? null : matches.length ? askWhich('rename_help', matches) : `Não encontrei o amigo "${command.from}".`;
      }

      [target] = matches;
    } else if (command.tag) {
      target = friends.find((friend) => friend.tag === command.tag) || null;

      if (!target) {
        return 'Esse código não está entre os seus amigos. Veja a lista: *meus amigos*';
      }
    } else {
      const withoutNickname = friends.filter((friend) => !friend.apelido);

      if (withoutNickname.length !== 1) {
        return withoutNickname.length > 1
          ? askWhich('rename_help', withoutNickname, { lead: 'Tem mais de um amigo sem apelido. Qual deles vai se chamar assim?' })
          : 'Para mudar o nome de um amigo, envie: *renomear Carlos para Carlos trabalho*';
      }

      [target] = withoutNickname;
    }

    await remember(session, [`amigos/${target.tag}/apelido`]);

    return await renameTo(session, target.tag, command.nickname);
  }

  async function askRemoval(session, friendTag, friend) {
    return {
      message: [
        `Remover a amizade com ${nameOf(friend)}?`,
        'O histórico e as contas em aberto entre vocês continuam valendo: nada financeiro é apagado.',
        'Só não dá para criar novas divisões e cobranças com essa pessoa.',
        '',
        'Responda SIM para confirmar ou CANCELAR.',
      ].join('\n'),
      pendingAction: { friendTag, tipo: 'friend_remove' },
    };
  }

  async function requestRemoval(session, name) {
    const friends = await listFriends(sessionTag(session));

    // Quem ainda não aceitou não é amigo: o que dá para desfazer é o convite.
    if (name && !pick(friends.filter((friend) => friend.estado === 'ativa'), { name }).length) {
      const [invited] = pick(friends.filter((friend) => friend.estado === 'convite_enviado'), { name });

      return invited
        ? `${invited.primeiroNome} ainda não aceitou o seu convite. Para cancelar o convite: *cancelar convite ${invited.primeiroNome}*`
        : `Não encontrei *${String(name).trim()}* entre os seus amigos. Para ver a lista: *meus amigos*`;
    }

    return await withPerson(session, { action: 'remove', who: name ? { name } : null });
  }

  async function confirmRemoval(session, friendTag) {
    const { code, friend } = await social.remove(meOf(session), friendTag);

    return ['removed', 'removed_before'].includes(code)
      ? `Amizade com ${nameOf(friend)} removida. O histórico e as contas em aberto entre vocês continuam aqui.`
      : 'Essa amizade já não está ativa.';
  }

  async function askBlock(session, friendTag, friend) {
    return {
      message: [
        `Bloquear ${nameOf(friend)}?`,
        'Vocês deixam de ser amigos, e essa pessoa não consegue mais te enviar convites, divisões nem cobranças. Ela não é avisada.',
        'O que já estava em aberto entre vocês continua valendo.',
        '',
        'Responda SIM para confirmar ou CANCELAR.',
      ].join('\n'),
      pendingAction: { friendTag, tipo: 'friend_block' },
    };
  }

  async function confirmBlock(session, friendTag) {
    const { code, friend } = await social.block(meOf(session), friendTag);

    return ['blocked', 'blocked_before'].includes(code)
      ? `Pronto, bloqueei ${nameOf(friend)}. Para desfazer: *desbloquear ${nameOf(friend)}*`
      : 'Não encontrei essa pessoa para bloquear.';
  }

  async function unblockOf(session, friendTag) {
    const { code, friend } = await social.unblock(meOf(session), friendTag);

    return code === 'unblocked'
      ? `Pronto, ${nameOf(friend)} não está mais na lista de bloqueio. A amizade não volta sozinha: para isso, envie um convite.`
      : 'Essa pessoa não estava bloqueada.';
  }

  // ─── VER ──────────────────────────────────────────────────
  const receivedLines = (received) => received.map((friend) => `• ${withEnding(friend)}${received.length === 1
    ? ': *aceitar amigo* ou *recusar amigo*' : `: *aceitar amigo ${friend.final || nameOf(friend)}*`}`);
  const sentLines = (sent, waiting) => [
    ...sent.map((friend) => `• ${withEnding(friend)}${friend.ultimoConviteEm ? `, desde ${day(friend.ultimoConviteEm)}` : ''}`),
    ...waiting.map(({ final }) => `• número com final ${final} (ainda sem conta)`),
  ];

  async function requestsMessage(session, only) {
    const { received, sent, waiting } = await social.overview(meOf(session));
    const showsReceived = only !== 'sent' && received.length;
    const showsSent = only !== 'received' && (sent.length || waiting.length);

    if (!showsReceived && !showsSent) {
      return only === 'sent' ? 'Você não tem convite enviado esperando resposta.'
        : only === 'received' ? 'Nenhum convite de amizade esperando por você.' : 'Nenhum convite de amizade em aberto, nem recebido nem enviado.';
    }

    return [
      ...(showsReceived ? ['👋 *Convites que você recebeu*', ...receivedLines(received)] : []),
      ...(showsReceived && showsSent ? [''] : []),
      ...(showsSent ? ['⏳ *Convites que você enviou*', ...sentLines(sent, waiting), '', 'Para desistir de um deles: *cancelar convite*'] : []),
    ].join('\n');
  }

  async function listMessage(session) {
    const { active, received, sent, waiting } = await social.overview(meOf(session));

    if (!active.length && !received.length && !sent.length && !waiting.length) {
      return [
        'Você ainda não tem amigos por aqui.',
        `Para adicionar alguém: ${HOW_TO_ADD[0].toLowerCase()}${HOW_TO_ADD.slice(1)}`,
        'Também dá para compartilhar o contato da pessoa aqui na conversa, ou passar o seu PIN para ela: *meu PIN de amizade*',
      ].join('\n');
    }

    const named = active.filter((friend) => friend.apelido);
    const unnamed = active.filter((friend) => !friend.apelido);

    return [
      ...(active.length ? ['👥 *Seus amigos*', ...named.map((friend, index) => `${index + 1}. ${friend.apelido}`),
        ...unnamed.map((friend, index) => `${named.length + index + 1}. ${withEnding(friend)}, ainda sem apelido: *apelido ${friend.tag} ${friend.primeiroNome || 'Nome'} trabalho*`)] : []),
      ...(received.length ? ['', '👋 *Convites que você recebeu*', ...receivedLines(received)] : []),
      ...(sent.length || waiting.length ? ['', '⏳ *Convites que você enviou*', ...sentLines(sent, waiting)] : []),
      '',
      ...(named.length ? [`Para ver as contas de vocês: *perfil de ${named[0].apelido}*`] : []),
      'Para adicionar alguém: *adicionar amigo* e o PIN de amizade ou o WhatsApp da pessoa.',
    ].join('\n').trim();
  }

  async function blockedMessage(session) {
    const { blocked } = await social.overview(meOf(session));

    return blocked.length
      ? ['🚫 *Pessoas bloqueadas*', ...blocked.map((friend) => `• ${withEnding(friend)}: *desbloquear ${nameOf(friend)}*`)].join('\n')
      : PICKS.unblock.none;
  }

  // O perfil da amizade: só o que é dos dois. Saldo, salário, cartões e gastos do amigo nunca passam por aqui.
  async function profileMessage(session, name) {
    const tag = sessionTag(session);
    const matches = pick((await listFriends(tag)).filter((friend) => friend.estado === 'ativa'), { name });

    if (matches.length !== 1) {
      return null;
    }

    const [friend] = matches;
    const shared = await relationship(tag, friend.tag);

    return [
      `👤 *${nameOf(friend)}*`,
      ...(friend.aceitaEm ? [`🤝 Amigos desde ${day(friend.aceitaEm)}`] : ['🤝 Amigos por aqui']),
      ...(shared ? ['', ...shared.lines] : []),
      '',
      `Para dividir algo: *dividir 100 com ${nameOf(friend)}*`,
      `Para mudar o apelido: *mudar apelido de ${nameOf(friend)}* · Para desfazer a amizade: *remover amigo ${nameOf(friend)}*`,
    ].join('\n');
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

  // A conta acabou de ser criada: mostra os convites que estavam esperando por este número.
  async function claimWaitingInvites(session) {
    const invited = await social.claimWaiting(meOf(session));

    await social.ensurePin(sessionTag(session));

    if (!invited.length) {
      return '';
    }

    return invited.length === 1
      ? `👋 ${invited[0].firstName} (WhatsApp com final ${phoneEnding(invited[0].phone)}) já tinha te convidado para ser amigo aqui. Para aceitar: *aceitar amigo*`
      : [
        '👋 Você já tem convites de amizade esperando:',
        ...invited.map((inviter) => `- ${inviter.firstName} (final ${phoneEnding(inviter.phone)}): *aceitar amigo ${phoneEnding(inviter.phone)}*`),
      ].join('\n');
  }

  async function process(session, text) {
    const command = parseFriendCommand(text);

    switch (command?.action) {
      case undefined: return await privacyGuard(session, text);
      case 'accept':
      case 'block':
      case 'decline':
      case 'unblock': return await withPerson(session, command);
      case 'blocked': return await blockedMessage(session);
      case 'cancel_invite': return await cancelInvite(session, command.who);
      case 'invite': return await offer(session, command);
      case 'invite_help': return askWho();
      case 'list': return await listMessage(session);
      case 'nickname':
      case 'rename': return await setNickname(session, command);
      case 'pin': return { literal: true, message: await pinMessage(session) };
      case 'pin_new': return { literal: true, ...(await askNewPin(session)) };
      case 'pin_which': return hasAccessPin
        ? 'São dois PINs diferentes. O de *amizade* serve para te adicionarem: para trocar, envie *regenerar PIN de amizade*. O de *acesso* ao painel já é novo a cada pedido: envie só *PIN*.'
        : { literal: true, ...(await askNewPin(session)) };
      case 'profile': return await profileMessage(session, command.name) ?? await privacyGuard(session, text);
      case 'received':
      case 'requests':
      case 'sent': return await requestsMessage(session, command.action);
      case 'remove': return await requestRemoval(session, command.name);
      case 'rename_help': return await withPerson(session, { action: 'rename_help', who: command.from ? { name: command.from } : null });
      case 'shared_wallet': return [
        'Carteira compartilhada é uma permissão diferente de amizade e não está ativa.',
        'Amigos só veem as divisões e cobranças em que participam.',
      ].join('\n');
      default: return null;
    }
  }

  // ─── AS PERGUNTAS QUE ESTA PARTE ABRE ─────────────────────
  // Devolve o que responder, { keep: true } para deixar a pergunta aberta, ou null quando não é resposta a ela.
  async function answer(session, pending, { no, text, yes }) {
    if (pending.tipo === 'friend_number') {
      const target = readFriendAnswer(text);

      return target ? await offer(session, target) : no ? `Tudo bem, deixei para depois. Quando quiser: *adicionar amigo*` : null;
    }

    if (pending.tipo === 'friend_pick') {
      const option = pickOption(pending, text);

      if (!option) {
        return no ? 'Tudo bem, não mudei nada.' : null;
      }

      if (option.hash) {
        await social.cancelWaiting(meOf(session), option.hash);

        return 'Convite cancelado.';
      }

      const friend = (await listFriends(sessionTag(session))).find(({ tag }) => tag === option.tag);

      return friend ? await ACTIONS[pending.acao](session, option.tag, friend) : PICKS[pending.acao].none;
    }

    if (pending.tipo === 'friend_rename') {
      return no ? 'Tudo bem, o apelido continua o mesmo.' : looksLikeName(text) ? await renameTo(session, pending.alvo, text) : null;
    }

    if (!yes && !no) {
      return null;
    }

    if (no) {
      return pending.tipo === 'friend_invite' ? 'Tudo bem, não enviei nada.' : 'Tudo bem, não mudei nada.';
    }

    switch (pending.tipo) {
      case 'friend_block': return await confirmBlock(session, pending.friendTag);
      case 'friend_invite': return pending.numero ? await inviteByPhone(session, pending.numero) : await send(session, pending.alvo, pending.origem);
      case 'friend_pin_new': return { literal: true, message: await newPin(session) };
      case 'friend_remove': return await confirmRemoval(session, pending.friendTag);
      default: return null;
    }
  }

  function pickOption({ opcoes = [] }, text) {
    const [, number] = normalizedCommand(text).match(/^(?:(?:o|a|numero|opcao) )*(\d{1,2})[ªº]?$/) || [];

    return number ? opcoes[Number(number) - 1] || null : null;
  }

  // Um apelido curto, e não outro pedido que chegou enquanto a pergunta estava aberta.
  const looksLikeName = (text) => {
    const { error } = validateNickname(text);

    return !error && String(text).trim().split(/\s+/).length <= 3 && !/\d/.test(text) && !parseFriendCommand(text);
  };

  // ─── A RESPOSTA A UM AVISO ────────────────────────────────
  // O que a mesa de avisos (notice-desk.js) precisa saber para "1", "sim" ou "recuso" chegarem ao convite certo.
  const notice = {
    kind: KIND,

    read(text, { later, leave, no, yes }) {
      const command = normalizedCommand(text);

      if (/^[12]$/.test(command)) {
        return { action: command === '1' ? 'aceitar' : 'recusar', strength: 'bare' };
      }

      if (/^(?:sim )?(?:eu )?(?:aceito|aceitar|aceita|aceitei|pode aceitar|quero aceitar)(?: sim)?$/.test(command)) {
        return { action: 'aceitar', strength: 'said' };
      }

      if (/^(?:pode |quero )?(?:me )?adicion(?:ar?|e|o)(?: (?:sim|ai|ele|ela))*$/.test(command)) {
        return { action: 'aceitar', strength: 'loose' };
      }

      if (/^(?:quero |pode )?bloque(?:ar|ia|io)(?: (?:ele|ela|sim|ess[ea] (?:pessoa|numero|contato)))?$/.test(command)) {
        return { action: 'bloquear', strength: 'loose' };
      }

      // "Quem é?", "que convite é esse?"
      if (/^(?:(?:mas )?quem (?:e|eh|seria|foi)(?: (?:ess[ea](?: (?:pessoa|numero|contato))?|ele|ela|voce))?|(?:que|qual) convite(?: (?:e|eh))?(?: esse)?|(?:o )?que (?:e|eh) isso|como assim|de quem (?:e|eh)(?: isso)?)$/.test(command)) {
        return { action: 'detalhes', strength: 'loose' };
      }

      if (/^(?:eu )?(?:recuso|recusar|recusa|rejeito|nao aceito|nao quero aceitar)$/.test(command)) {
        return { action: 'recusar', strength: 'said' };
      }

      if (/^(?:nao|nem) (?:conheco|sei quem (?:e|eh))(?: (?:ess[ea]|est[ea]|ele|ela|a|o)(?: pessoa| numero| cara| menina| contato)?)?$/.test(command)) {
        return { action: 'recusar', strength: 'loose' };
      }

      return later || leave || no || yes ? { action: later || leave ? 'adiar' : yes ? 'aceitar' : 'recusar', strength: 'bare' } : null;
    },

    async waiting(session) {
      return (await social.pendingInvites(sessionTag(session))).map((friend) => ({
        id: friend.tag,
        label: `Convite de amizade de ${withEnding(friend)}`,
        options: INVITE_OPTIONS,
        text: `*${withEnding(friend)}* quer adicionar você como amigo no SalvaMoney.`,
      }));
    },

    async answer(session, { id }, { action }) {
      switch (action) {
        case 'aceitar': return await acceptOf(session, id);
        case 'adiar': return 'Sem problema, o convite fica guardado. Quando quiser responder: *meus convites*';
        case 'bloquear': return await askBlock(session, id, await inviteFrom(session, id));
        case 'detalhes': return await explainInvite(session, id);
        default: return await declineOf(session, id);
      }
    },
  };

  return {
    activeFriends,
    answer,
    claimWaitingInvites,
    confirmRemoval,
    findActiveFriendByTag,
    inbox,
    inviteByPhone,
    joinNames,
    listFriends,
    nicknamesOf,
    notice,
    offerContact,
    process,
    social,
    withEnding,
  };
}

module.exports = {
  createFriendService,
  parseFriendCommand,
  readPhoneAnswer,
  validateNickname,
};
