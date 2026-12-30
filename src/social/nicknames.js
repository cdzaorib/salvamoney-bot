'use strict';

const { firstName } = require('../bot/finance-utils');
const { normalizeNickname } = require('../bot/friend-matcher');

const RESERVED_NICKNAMES = new Set([
  'amiga', 'amigo', 'cancelar', 'cartao', 'credito', 'debito', 'eu', 'mim', 'nao', 'ninguem',
  'pix', 'sim', 'todos', 'todo mundo', 'voce', 'padrao',
]);
const IN_USE = new Set(['ativa', 'convite_enviado', 'convite_recebido']);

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

// Quem já usa este apelido na lista da pessoa. Dois amigos com o mesmo nome fariam a conta de um ir para o outro.
function ownerOfNickname(friends, normalized, { except } = {}) {
  return friends.find((friend) => friend.tag !== except && IN_USE.has(friend.estado) &&
    friend.apelido && normalizeNickname(friend.apelido) === normalized) || null;
}

// O apelido já nasce com o primeiro nome. Só fica em aberto quando esse nome já é de outro amigo.
function firstNickname(friends, friendTag, name) {
  const { error, nickname, normalized } = validateNickname(firstName(name));

  return error || ownerOfNickname(friends, normalized, { except: friendTag }) ? null : nickname;
}

module.exports = { firstNickname, ownerOfNickname, validateNickname };
