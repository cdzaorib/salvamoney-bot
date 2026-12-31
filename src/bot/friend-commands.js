'use strict';

const { normalizeFriendPin, readFriendPin } = require('../social/friend-pin');
const { normalizedCommand } = require('./finance-utils');
const { PHONE_TEXT, digitsOf } = require('./phone');

// O que a pessoa pede sobre amizades, dito de vários jeitos. Nada aqui consulta o banco: quando o pedido só
// faz sentido se o nome for de alguém conhecido ("aceitar Carlos", "bloquear João"), ele volta marcado com
// `loose`, e quem atende devolve a frase para o resto do bot se a pessoa não existir.

// ─── CONVIDAR ─────────────────────────────────────────────
const ADD = '(?:adicionar|adiciona|adicione|add|convidar|convida|convide)';
const A_FRIEND = '(?:(?:um|uma|o|a|meu|minha|como|de|novo|nova|outro|outra|mais)\\s+)*amig[oa]s?';
const BY = '(?:(?:a|o|da|do|de|com|pel[oa]|para|pra)\\s+)?(?:(?:tag|pin|c[oó]digo|n[uú]mero|whats(?:app)?|zap|telefone|celular|contato)\\s+)?';
// "Adicionar amigo 11 98888-7777", "adicionar 11988887777" ou, como antes, "adicionar amigo 123456".
const INVITE_WITH_WORD = new RegExp(`^${ADD}\\s+${A_FRIEND}\\s+${BY}(.+)$`, 'i');
const INVITE_BY_PHONE = new RegExp(`^${ADD}\\s+${BY}(${PHONE_TEXT})$`, 'i');
const HOW = '(?:\\s+(?:pel[oa]|por|com(?:\\s+[oa])?)\\s+(?:pin|c[oó]digo|n[uú]mero|whats(?:app)?|telefone|contato)(?:\\s+de\\s+amizade)?)?';
const INVITE_ALONE = new RegExp(`^(?:${ADD}\\s+(?:${A_FRIEND}|algu[eé]m|(?:uma\\s+)?pessoas?)|como (?:(?:eu )?(?:fa[cç]o|fazer|posso|consigo) (?:(?:para|pra) )?|eu )?(?:adicionar|adiciono|convidar|convido|chamar|chamo) (?:um |uma |meu |minha )?(?:amig[oa]s?|algu[eé]m|(?:uma )?pessoa))${HOW}$`, 'i');
// A resposta de "qual é o WhatsApp da pessoa?": só o número, ou "o número dela é 11 98888-7777".
const PHONE_ANSWER = new RegExp(`^([^\\d+(]{0,40}?)(${PHONE_TEXT})[\\s.!]*$`);
// "Quero adicionar um amigo" e "pode aceitar o convite" são o mesmo pedido, dito com educação.
const ASKING = /^(?:(?:eu\s+)?(?:quero|queria|gostaria\s+de|preciso|posso|pode|poderia|consegue|consigo|d[aá]\s+(?:para|pra)|vamos|bora)\s+(?:me\s+)?)(?=(?:adicionar|add|convidar|aceitar|recusar|remover|cancelar|bloquear|desbloquear|regenerar|trocar|mudar|alterar|ver|saber|gerar|excluir|renomear|chamar)\b)/i;

// ─── O PIN DE AMIZADE ─────────────────────────────────────
// Só com a palavra que diz para que ele serve. "PIN", "meu PIN" e "PIN de acesso" são o login do painel.
const FRIEND_PIN = '(?:pin|codigo)(?: de| do| da| dos| das| para| pra)?(?: adicionar| me adicionar(?:em)?)?(?: os?| um| meus?)? ?(?:amizades?|amig[oa]s?)';
const SHOW = '(?:(?:qual|cade|ver|saber|mostrar?|manda|mandar|envia|enviar|passa|passar|compartilhar?|gerar|gera|quero|preciso|onde (?:vejo|fica|acho)|como (?:vejo|pego|acho|descubro)|me (?:passa|manda|mostra|da|diz|fala|envia)) )?';
const MY_PIN = new RegExp(`^${SHOW}(?:(?:e|eh|o|do|de|meu|seu) )*${FRIEND_PIN}(?: (?:por favor|pfv|pf))?$`);
const RENEW = '(?:regenerar?|trocar?|troque|mudar?|mude|alterar?|altere|renovar?|resetar?|redefinir|refazer|(?:gerar?|criar?|quero|preciso de)(?: um)? (?:novo|outro)|(?:um )?novo)';
const NEW_PIN = new RegExp(`^${RENEW} (?:(?:o|meu|um|outro|novo) )*${FRIEND_PIN}$`);
const NEW_ANY_PIN = new RegExp(`^${RENEW} (?:(?:o|meu|um|outro|novo) )*pin$`);

// ─── CONVITES E AMIGOS ────────────────────────────────────
const WHO = '(?:\\s+(?:(?:de|da|do|o|a|para|pra|pro|com)\\s+)?(?:(?:o|a)\\s+)?(?:tag\\s+)?(.+))?';
const INVITE_NOUN = '(?:(?:convite|solicitacao|pedido)(?: de (?:amizade|amig[oa]))?|amig[oa]|amizade)';
const ACCEPT = new RegExp(`^(?:sim |eu )*aceit(?:ar?|o|e)\\s+(?:(?:o|a|esse|essa)\\s+)?${INVITE_NOUN}${WHO}$`);
const DECLINE = new RegExp(`^(?:eu )?(?:recus(?:ar?|o|e)|rejeit(?:ar?|o|e)|nao aceit(?:ar|o))\\s+(?:(?:o|a|esse|essa)\\s+)?${INVITE_NOUN}${WHO}$`);
const CANCEL = new RegExp(`^cancel(?:ar?|o|e)\\s+(?:(?:o|a|meu|minha|esse|essa)\\s+)?(?:(?:convite|solicitacao)(?:\\s+de\\s+amizade)?|pedido\\s+de\\s+amizade)(?:\\s+(?:que\\s+)?(?:eu\\s+)?(?:enviei|mandei|enviad[oa]))?${WHO}$`);
// "Aceitar o Carlos". O que vem depois não pode ser outro assunto do bot.
const BY_NAME = /^(?:(aceit)(?:ar|o)|recus(?:ar|o))\s+(?:(?:o|a)\s+)?(?!(?:cobranc|divis|conta|valor|desp|termo|proposta|acordo|pagamento|sugest|corre|meta|ia\b|inteligencia|sim\b|nao\b|tudo\b|todas?\b|todos?\b|\d))([a-z][a-z' -]{1,40})$/;

const LIST = /^(?:(?:ver|listar|lista|mostrar?|quais|quem)\s+(?:(?:sao|os|as|de|dos|das|e)\s+)*)?(?:(?:os|as|meus|minhas|lista de|nossos)\s+)*amig[oa]s(?:\s+(?:eu\s+)?tenho|\s+adicionad[oa]s)?$|^(?:quem eu tenho (?:de|como) amig[oa]s?|tenho (?:algum |alguma )?amig[oa]s?(?: por)?(?: aqui)?)$/;
const REQUESTS = '(?:(?:ver|listar|mostrar?|quais|tenho|minhas|meus|as|os|sao|algum|alguma|novos|novas) )*(?:solicitacoes|solicitacao|pedidos? de amizade|convites?)(?: de (?:amizade|amig[oa]s?))?';
const RECEIVED = new RegExp(`^${REQUESTS} (?:(?:que )?(?:eu )?recebi(?:d[oa]s?)?)$|^(?:quem|alguem) (?:quer me adicionar|me adicionou|me convidou|quer ser (?:meu amigo|minha amiga))$`);
const SENT = new RegExp(`^${REQUESTS} (?:(?:que )?(?:eu )?(?:enviei|mandei|enviad[oa]s?))$|^quem (?:eu (?:convidei|adicionei)|(?:ainda )?nao aceitou(?: (?:o )?meu convite)?)$`);
const ALL_REQUESTS = new RegExp(`^(?:solicitacoes|${REQUESTS})(?: pendentes?| em aberto)?$`);

const REMOVE = [
  /^(?:remover?|excluir|exclui|apagar?|deletar?|tirar?)\s+(?:(?:o|a|meu|minha|um|uma)\s+)*amig[oa]s?(?:\s+(.+))?$/i,
  /^(?:desfazer|desfaz|encerrar|terminar)\s+(?:a\s+)?amizade(?:\s+(?:com\s+)?(?:(?:o|a)\s+)?(.+))?$/i,
  /^(?:remover?|excluir|tirar?)\s+(?:(?:o|a)\s+)?(.+?)\s+(?:d[ao]s\s+(?:meus\s+)?amig[oa]s|da\s+(?:minha\s+)?lista\s+de\s+amig[oa]s)$/i,
  /^n[aã]o\s+quero\s+mais\s+ser\s+amig[oa]\s+d[oea]\s+(.+)$/i,
];
const NOT_A_PERSON = /^(?:(?:o|a|os|as|meu|minha|esse|essa)\s+)*(?:cart(?:ao|oes)|conta|contas|ia|inteligencia|notificac\w*|mensage\w*|aviso\w*|alerta\w*|lembrete\w*|gasto\w*|aparelho\w*|banco\w*|numero desconhecido)\b/;
const BLOCK = /^(des)?bloque(?:ar|ia|ie|io)(?:\s+(.*))?$/;
const PERSON_WORD = /^(?:(?:o|a|um|uma|esse|essa|meu|minha)\s+)*(?:(usuari[oa]|amig[oa]|pessoa|contato)\b\s*)?(?:(?:o|a|de|do|da)\s+)?(.*)$/;
const BLOCKED_LIST = /^(?:(?:ver|listar|lista de|quais|quem|meus|minhas|os|as|sao|esta(?:o)?)\s+)*(?:(?:usuarios|amigos|pessoas|contatos)\s+)?bloquead[oa]s$|^quem eu bloqueei$/;

const RENAME = [
  /^renomear\s+(?:amig[oa]\s+)?(.+?)\s+(?:para|pra|como)\s+(.+)$/i,
  /^(?:mudar?|alterar?|trocar?|editar?)\s+(?:o\s+)?apelido\s+(?:(?:do|da|de)\s+)?(?:(?:meu\s+|minha\s+)?amig[oa]\s+)?(?:(?:o|a)\s+)?(.+?)\s+(?:para|pra|por|como)\s+(.+)$/i,
  /^(?:o\s+)?apelido\s+d[oea]\s+(.+?)\s*(?::|=|\s(?:[eé]|eh|vai ser|agora [eé])\s)\s*(.+)$/i,
  /^chamar\s+(?:o\s+|a\s+)?(?!me\b)(\p{L}[\p{L}\p{N}' -]*?)\s+de\s+(?!novo\b|volta\b|lado\b)(.+)$/iu,
];
const RENAME_ONE = /^(?:mudar?|alterar?|trocar?|editar?|dar?|colocar?|por)\s+(?:(?:o|um|outro)\s+)?apelido\s+(?:(?:do|da|de|no|na|para|pra)\s+)(?:(?:o|a|um|uma|meu|minha)\s+)*(?!amig[oa]s?$)(?:amig[oa]\s+)?(.+)$/i;
const RENAME_ANY = /^(?:(?:mudar?|alterar?|trocar?|editar?|dar?|colocar?)\s+(?:(?:o|um)\s+)?apelidos?(?:\s+(?:do|da|de|dos|das|no|na|para|pra)\s+(?:(?:um|uma|meu|minha|meus)\s+)*amig[oa]s?)?|renomear\s+(?:um\s+)?amig[oa])$/;

// Só com um amigo conhecido depois: "perfil do Carlos", "amizade com o Carlos".
const PROFILE = /^(?:(?:ver|mostrar?|abrir)\s+)?(?:(?:o|a|minha)\s+)?(?:perfil(?:\s+de\s+amizade)?|amizade|amig[oa])\s+(?:(?:do|da|de|com|o|a)\s+)*(.+)$|^(?:como (?:estao|esta|ta|tao) (?:as |a |minhas? )?(?:contas?|situacao)|resumo|situacao) com (?:(?:o|a)\s+)?(.+)$/;

function readPhoneAnswer(text) {
  const [, , phone] = String(text || '').trim().match(PHONE_ANSWER) || [];

  return phone || null;
}

// A pessoa de um pedido: o PIN, os 6 dígitos de antes, o final do número ou o primeiro nome.
function whoFrom(raw) {
  const text = String(raw || '').trim();

  if (!text) {
    return null;
  }

  const pin = readFriendPin(text)?.pin;

  if (pin) {
    return { pin };
  }

  const digits = digitsOf(text);

  if (digits && !/\p{L}/u.test(text)) {
    return digits.length === 6 ? { tag: digits } : digits.length === 4 ? { ending: digits } : { phone: text };
  }

  return { name: text };
}

// Com quem a pessoa quer fazer amizade, no texto que ela escreveu: { pin }, { tag }, { phone } ou { malformed }.
function targetFrom(raw) {
  const text = String(raw || '').trim();
  const pin = normalizeFriendPin(text);

  if (pin) {
    return { pin };
  }

  if (readFriendPin(text)?.malformed) {
    return { malformed: true };
  }

  return /^\d{6}$/.test(text) ? { tag: text } : { phone: text };
}

function parseBlock(command) {
  const [, un, rest] = command.match(BLOCK) || [];

  if (rest === undefined && !BLOCK.test(command)) {
    return null;
  }

  const action = un ? 'unblock' : 'block';

  if (!rest || NOT_A_PERSON.test(rest)) {
    return null;
  }

  const [, said, name] = rest.match(PERSON_WORD) || [];
  const who = whoFrom(name);

  return said || who?.pin || who?.phone ? { action, who } : { action, loose: true, who };
}

function parseFriendCommand(text) {
  const original = String(text || '').trim().replace(/[?!.]+$/, '').replace(ASKING, '');
  const command = normalizedCommand(original);
  const block = parseBlock(command);

  if (block) {
    return block;
  }

  // Um PIN de amizade na mensagem só pode querer dizer uma coisa, com ou sem "adicionar amigo" na frente.
  const typedPin = readFriendPin(original);

  if (typedPin?.pin) {
    return { action: 'invite', pin: typedPin.pin };
  }

  if (typedPin && (new RegExp(`^${ADD}\\b`, 'i').test(original) || original.split(/\s+/).length <= 2)) {
    return { action: 'invite', malformed: true };
  }

  let match = original.match(INVITE_BY_PHONE);

  if (match) {
    return { action: 'invite', phone: match[1].trim() };
  }

  if (INVITE_ALONE.test(original)) {
    return { action: 'invite_help' };
  }

  match = original.match(INVITE_WITH_WORD);

  if (match) {
    return { action: 'invite', ...targetFrom(match[1]) };
  }

  // O código de 6 dígitos de antes continua valendo.
  match = command.match(/^(?:adicionar|adiciona|add|convidar)\s+(?:tag\s+)?(\d{6})$/);

  if (match) {
    return { action: 'invite', tag: match[1] };
  }

  if (NEW_PIN.test(command)) {
    return { action: 'pin_new' };
  }

  if (NEW_ANY_PIN.test(command)) {
    return { action: 'pin_which' };
  }

  if (MY_PIN.test(command)) {
    return { action: 'pin' };
  }

  if (BLOCKED_LIST.test(command)) {
    return { action: 'blocked' };
  }

  if (RECEIVED.test(command)) {
    return { action: 'received' };
  }

  if (SENT.test(command)) {
    return { action: 'sent' };
  }

  if (ALL_REQUESTS.test(command)) {
    return { action: 'requests' };
  }

  match = command.match(ACCEPT);

  if (match) {
    return { action: 'accept', who: whoFrom(match[1]) };
  }

  match = command.match(DECLINE);

  if (match) {
    return { action: 'decline', who: whoFrom(match[1]) };
  }

  match = command.match(CANCEL);

  if (match) {
    return { action: 'cancel_invite', who: whoFrom(match[1]) };
  }

  if (LIST.test(command)) {
    return { action: 'list' };
  }

  match = RENAME.map((pattern) => original.match(pattern)).find(Boolean);

  if (match) {
    return { action: 'rename', from: match[1].trim(), nickname: match[2].trim(), ...(/^chamar/i.test(original) ? { loose: true } : {}) };
  }

  if (RENAME_ANY.test(command)) {
    return { action: 'rename_help' };
  }

  match = original.match(RENAME_ONE);

  if (match) {
    return { action: 'rename_help', from: match[1].trim() };
  }

  match = original.match(/^apelido\s+(?:(\d{6})\s+)?(.+)$/i);

  if (match) {
    return { action: 'nickname', nickname: match[2], tag: match[1] || null };
  }

  match = original.match(/^(?:apelidar|chamar)\s+(?:o\s+|a\s+)?(?:amig[oa]\s+)?(?:tag\s+)?(\d{6})\s+(?:como|de)\s+(.+)$/i);

  if (match) {
    return { action: 'nickname', nickname: match[2], tag: match[1] };
  }

  match = REMOVE.map((pattern) => original.match(pattern)).find(Boolean);

  if (match) {
    return { action: 'remove', name: match[1]?.trim() || null };
  }

  if (/\bcarteira\s+compartilhada\b/.test(command)) {
    return { action: 'shared_wallet' };
  }

  match = command.match(BY_NAME);

  if (match) {
    return { action: match[1] ? 'accept' : 'decline', loose: true, who: { name: match[2].trim() } };
  }

  match = command.match(PROFILE);

  return match ? { action: 'profile', loose: true, name: (match[1] || match[2]).trim() } : null;
}

// A resposta de "qual é o PIN ou o WhatsApp da pessoa?": { pin }, { phone }, { tag }, { malformed } ou null.
function readFriendAnswer(text) {
  const typed = String(text || '').trim();
  const pin = readFriendPin(typed, { bare: typed.split(/\s+/).length <= 4 });

  if (pin) {
    return pin;
  }

  const phone = readPhoneAnswer(typed);

  return phone ? { phone } : /^\d{6}$/.test(typed) ? { tag: typed } : null;
}

module.exports = { parseFriendCommand, readFriendAnswer, readPhoneAnswer, whoFrom };
