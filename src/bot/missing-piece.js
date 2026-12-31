'use strict';

const { VALUE_SLOT } = require('./command-builder');
const { MONEY_TEXT, normalizedCommand, parsePositiveMoney, plainValue, roundMoney } = require('./finance-utils');
const { findFriendMentions, normalizeNickname } = require('./friend-matcher');
const { parseAmountAnswer } = require('./goals');
const { titleCase } = require('./text-utils');

// O bot monta o comando e deixa um lugar para cada coisa que falta: "dividir {valor} de pizza com {amigo}".
// A resposta entra no primeiro lugar vazio. Se sobrar outro, vem mais uma pergunta.
const DAY_SLOT = '{dia}';
const DETAIL_SLOT = '{valor e detalhes}';
const FRIEND_SLOT = '{amigo}';
const PRICE_SLOT = '{preço}';
const TIMES_SLOT = '{vezes}';
const ANY_SLOT = /\{(?:amigo|dia|preço|valor(?: e detalhes)?|vezes)\}/;
const IN_TIMES = / em (?:\{vezes\}|(\d{1,2}))x/;

const MAX_TIMES = 72;
const MAX_FRIENDS_SHOWN = 8;

const LEAD = '(?:(?:foi|foram|deu|[eé]|s[aã]o|custa|custou|ficou|fica|sai|saiu|por|uns|umas|cerca de|mais ou menos|por volta de|acho que|no total)\\s+)*';
const MONEY = `(${MONEY_TEXT})(?: reais)?`;
const TIMES = '(\\d{1,2}) ?(?:x|vezes|parcelas)';
const HOW_PAID = '(?:,? (?:a vista|sem juros|n[oa] (?:pix|debito|credito|cartao|dinheiro)(?: de (?:credito|debito))?))*';
const TOTAL = new RegExp(`^${LEAD}${MONEY}(?: no total)?(?:,? (?:parcelad[oa] )?(?:(?:em|de|por) )?${TIMES}(?: de ${MONEY_TEXT}(?: reais)?)?)?${HOW_PAID}$`, 'i');
const EACH = [
  new RegExp(`^${LEAD}(?:em )?(?:${TIMES}|(?:(?:a|as|cada) )?parcelas?) (?:(?:de|e|foi|sao|ficou(?: em)?|deu) )*${MONEY}${HOW_PAID}$`, 'i'),
  new RegExp(`^${LEAD}()${MONEY} (?:cada(?: uma| parcela| mes| vez)?|(?:por|ao) mes|(?:a|de|por) parcela|mensais)$`, 'i'),
];
// "500 de freela" e "2000 com juros de 12%". Em "50 no mercado" já é outra conversa.
const DETAILED = new RegExp(`^${LEAD}${MONEY}((?:,? (?:d[eoa]s?|por|pel[oa]s?|com|a|em|juros)\\s.{1,60})?)$`, 'i');
const DAY = /^(?:(?:e|todo|no|vence|vencimento|cai) )*(?:dia )?(\d{1,2})[oº]?(?:,? (?:e )?fecha(?: no)? dia (\d{1,2}))?$/;
const CLOSING_FIRST = /^fecha(?: no)? dia (\d{1,2}),?(?: e)? vence(?: no)? dia (\d{1,2})$/;
const COUNT = /^(?:(?:em|foi|foram|por|de) )*(\d{1,2}) ?(?:x|vezes|parcelas)?(?: sem juros)?$/;
const TAG = /^(?:(?:com|d[eoa]|pr[ao]|para|a|o|tag) )*(\d{6})$/;
const SAYS_WHO = /^(?:com|d[eoa]|pr[ao]|para) /;
const NOT_A_FRIEND = new Set(['a', 'amiga', 'amigo', 'as', 'com', 'da', 'de', 'do', 'e', 'entre', 'eu', 'mais', 'meu', 'mim', 'minha', 'o', 'os', 'para', 'pra', 'pro', 'so']);

const plainOf = (text) => normalizedCommand(text).replace(/[,.]$/, '');
const joinE = (items) => [items.slice(0, -1).join(', '), items[items.length - 1]].filter(Boolean).join(' e ');

// "1500", "1500 em 10x", "10x de 150" ou só o valor da parcela, "150 cada".
function readPrice(text) {
  const plain = plainOf(text);
  const [, total, times] = plain.match(TOTAL) || [];

  if (total) {
    return { times: Number(times) || null, total: parsePositiveMoney(total) };
  }

  const [, count, each] = EACH.map((pattern) => plain.match(pattern)).find(Boolean) || [];

  return each ? { each: parsePositiveMoney(each), times: Number(count) || null } : null;
}

function fillPrice(command, text, slot) {
  const { each = null, times = null, total = null } = readPrice(text) || {};
  const known = command.match(IN_TIMES);
  const count = times || Number(known?.[1]) || null;
  const value = total || (each && count && roundMoney(each * count));

  if (!value || count > MAX_TIMES) {
    return null;
  }

  // "Comprei celular em 10x" já diz as vezes. "Posso comprar celular?" só diz se a pessoa contar agora.
  return known
    ? command.replace(slot, plainValue(value)).replace(IN_TIMES, (current) => (count ? ` em ${count}x` : current))
    : command.replace(slot, `${plainValue(value)}${count > 1 ? ` em ${count}x` : ''}`);
}

function friendsText(friends) {
  const names = friends.map(({ apelido }) => `*${apelido}*`);

  return names.length > MAX_FRIENDS_SHOWN ? `${names.slice(0, MAX_FRIENDS_SHOWN).join(', ')}…` : joinE(names);
}

const INVITE = 'Para adicionar alguém: *adicionar amigo* e o PIN de amizade ou o WhatsApp da pessoa, com DDD.';

function askFriend(command, friends) {
  return `${/^cobr/i.test(command) ? 'De quem você quer cobrar?' : 'Com quem você quer dividir?'} ${friends.length
    ? `Quem você tem por aqui: ${friendsText(friends)}.`
    : `Você ainda não tem amigos por aqui. ${INVITE}`}`;
}

// "Carlos", "com o Carlos e a Bia" ou uma tag. Volta { message } quando a pessoa diz um nome que não está na lista.
function readFriend(command, text, friends) {
  const plain = plainOf(text);
  const isCharge = /^cobr/i.test(command);
  const [, tag] = plain.match(TAG) || [];

  if (tag) {
    // O código de quem já é amigo vale como o apelido.
    return isCharge || friends.some((friend) => friend.tag === tag)
      ? { piece: tag }
      : { message: `Para dividir, convide essa pessoa primeiro: *adicionar amigo ${tag}*.` };
  }

  const { ambiguous, matches } = findFriendMentions(text, friends, { requireVerb: false });
  const words = String(text).normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const others = words.filter((word, index) => !NOT_A_FRIEND.has(normalizeNickname(word)) && !matches.some(({ end, start }) => index >= start && index <= end));

  if (ambiguous.length) {
    return { message: `Qual deles? ${ambiguous[0].options.map(({ apelido }) => `*${apelido}*`).join(' ou ')}. Responda o apelido completo.` };
  }

  if (others.length) {
    return others.length <= 3 && !/\d/.test(plain) && (matches.length || SAYS_WHO.test(plain))
      ? { message: `Não encontrei *${titleCase(others.join(' '))}* entre seus amigos. ${friends.length ? `Quem você tem por aqui: ${friendsText(friends)}. ` : ''}${INVITE}` }
      : null;
  }

  if (matches.length > 1 && isCharge) {
    return { message: 'Uma pessoa por vez: responda só um nome.' };
  }

  return matches.length ? { piece: joinE([...matches].sort((a, b) => a.start - b.start).map(({ friend }) => friend.apelido)) } : null;
}

function readDay(text) {
  const plain = plainOf(text);
  const [, closingFirst, dueLast] = plain.match(CLOSING_FIRST) || [];
  const [, due = dueLast, closing = closingFirst] = plain.match(DAY) || [];
  const isDay = (day) => Number(day) >= 1 && Number(day) <= 31;

  return isDay(due) && (!closing || isDay(closing)) ? `${Number(due)}${closing ? ` fecha dia ${Number(closing)}` : ''}` : null;
}

function readDetailed(text) {
  const [, amount, detail = ''] = String(text || '').normalize('NFC').trim().replace(/[?!.]+$/, '').match(DETAILED) || [];
  const value = amount && parsePositiveMoney(amount);

  return value ? `${plainValue(value)}${detail.replace(/^,/, '')}` : null;
}

function readTimes(text) {
  const count = Number((plainOf(text).match(COUNT) || [])[1]);

  return count >= 2 && count <= MAX_TIMES ? String(count) : null;
}

function readValue(text, today) {
  const { valor } = parseAmountAnswer(text, today) || {};

  return valor ? plainValue(valor) : null;
}

const READERS = {
  [DAY_SLOT]: readDay,
  [DETAIL_SLOT]: readDetailed,
  [TIMES_SLOT]: readTimes,
  [VALUE_SLOT]: readValue,
};

// Volta o comando com a resposta no lugar, { message } quando a resposta não serve, ou null quando a
// pessoa fala de outra coisa. `question` é a próxima pergunta, se ainda faltar algo.
function fillCommand(command, text, { friends = [], today } = {}) {
  const [slot] = String(command || '').match(ANY_SLOT) || [];
  const isPrice = slot === PRICE_SLOT || (slot === VALUE_SLOT && IN_TIMES.test(command));
  const friend = slot === FRIEND_SLOT ? readFriend(command, text, friends) : null;
  const piece = friend ? friend.piece : READERS[slot]?.(text, today);
  const filled = isPrice ? fillPrice(command, text, slot) : piece && command.replace(slot, piece);

  if (!filled) {
    return friend?.message ? { message: friend.message } : null;
  }

  const [next] = filled.match(ANY_SLOT) || [];

  return {
    command: filled,
    question: next === FRIEND_SLOT ? askFriend(filled, friends) : next ? 'Em quantas vezes? Responda só o número, como *10*.' : null,
  };
}

module.exports = { DAY_SLOT, DETAIL_SLOT, FRIEND_SLOT, INVITE, PRICE_SLOT, TIMES_SLOT, askFriend, fillCommand };
