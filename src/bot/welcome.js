'use strict';

const { normalizedCommand } = require('./finance-utils');
const { readAnswer } = require('./open-question');

// A conversa com quem ainda não tem conta, e as mensagens de entrar e sair.
// A conta é o próprio número de WhatsApp: não tem senha nem código para decorar.
const ACCOUNT_REQUIRED_MESSAGE = 'Para isso você precisa estar na sua conta. Envie *entrar* para voltar ou *criar conta* para começar.';
const MAX_FIRST_REQUEST = 200;

const NAME_LEAD = /^(?:(?:o |a )?meu nome (?:é|e|eh)|me chamo|me chamam de|(?:pode|podem) me chamar de|me chama de|(?:eu )?sou|aqui (?:é|e|eh)|é|eh)\s+(?:(?:o|a)\s+)?/i;
const NOT_A_NAME = new Set([
  'ajuda', 'bora', 'cadastro', 'cancelar', 'claro', 'conta', 'criar', 'criar conta', 'entrar', 'menu', 'nao', 'nao sei', 'oi', 'ok', 'ola', 'pode',
  'quero', 'sair', 'sim', 'talvez', 'tudo bem', 'vamos',
]);
const SMALL_WORDS = new Set(['da', 'das', 'de', 'do', 'dos', 'e']);

// "Me chamo carlos silva" vira "Carlos Silva". Devolve null quando não parece um nome.
function readName(text) {
  const raw = String(text || '').trim()
    .replace(/^[\s"'“”]+|[\s"'“”.!,;:]+$/g, '')
    .replace(NAME_LEAD, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!/^[\p{L}][\p{L}' -]{1,49}$/u.test(raw) || raw.split(' ').length > 6 || NOT_A_NAME.has(normalizedCommand(raw))) {
    return null;
  }

  return raw.split(' ').map((word, index) => {
    const lower = word.toLowerCase();

    if (index > 0 && SMALL_WORDS.has(lower)) {
      return lower;
    }

    return word === lower || word === word.toUpperCase() ? `${lower[0].toUpperCase()}${lower.slice(1)}` : word;
  }).join(' ');
}

const SIGNUP_WORDS = /^(?:(?:quero |queria |vamos |bora |pode |como (?:faco para |eu )?)?(?:criar|fazer|abrir|comecar) (?:(?:a|uma|minha|meu) )?(?:conta|cadastro)|cadastrar|me cadastrar|quero (?:me cadastrar|comecar|usar)|comecar|vamos comecar)$/;
const LOGIN_WORDS = /^(?:entrar|login|logar|fazer login|(?:quero |como (?:faco para |eu )?)?entrar na (?:minha )?conta|acessar (?:a )?(?:minha )?conta|voltar para (?:a )?(?:minha )?conta|ja tenho(?: uma)? conta)$/;

const MAIN_HELP = /^(?:oi|ola|ajuda|help|menu|comandos|start|\/start)$/;

const wantsSignup = (text) => SIGNUP_WORDS.test(normalizedCommand(text));
// O "oi" e o "ajuda" de quem ainda não tem conta.
const isMainHelp = (text) => MAIN_HELP.test(normalizedCommand(text));
const wantsLogin = (text) => LOGIN_WORDS.test(normalizedCommand(text));

// O que a pessoa pediu antes de ter conta, para atender assim que a conta existir.
function firstRequest(text) {
  const typed = String(text || '').trim();

  return typed.length >= 4 && typed.length <= MAX_FIRST_REQUEST && /\d/.test(typed) ? typed : null;
}

const byTone = (tone, phrases) => phrases[tone] || phrases.neutro;

function perks({ friends }) {
  return [
    '• anotar gastos só de me contar: _gastei 30 no mercado_',
    '• saber quanto ainda dá para gastar até o próximo salário',
    '• ter ajuda para guardar e investir do seu jeito',
    ...(friends ? ['• adicionar amigos que também têm conta e dividir as contas com eles'] : []),
  ];
}

// Primeira mensagem de quem nunca falou com o bot.
function offer({ friends = false, hasRequest = false, tone = 'neutro' } = {}) {
  const hello = byTone(tone, {
    formal: 'Olá! Tudo bem? Eu sou o SalvaMoney, seu assistente de finanças aqui no WhatsApp.',
    leve: 'E aí! Tudo certo? 😄 Eu sou o SalvaMoney, seu assistente de finanças aqui no WhatsApp.',
    neutro: 'Oi! Tudo bem? 😊 Eu sou o SalvaMoney, seu assistente de finanças aqui no WhatsApp.',
  });
  const ask = byTone(tone, {
    formal: 'Parece que você ainda não tem conta. Quer criar a sua? Leva poucos segundos e não tem senha: ela fica ligada a este número.',
    leve: 'Parece que você ainda não tem conta por aqui. Quer criar a sua? É rapidinho e não tem senha: ela fica ligada a este número.',
    neutro: 'Parece que você ainda não tem conta por aqui. Quer criar a sua? Leva uns segundos e não tem senha: ela fica ligada a este número.',
  });

  return [
    hello,
    '',
    hasRequest ? `${ask}\nAssim que ela existir, eu já cuido do que você me mandou.` : ask,
    '',
    'Com a conta você pode:',
    ...perks({ friends }),
    '',
    byTone(tone, {
      formal: 'Responda *sim* para começarmos.',
      leve: 'Responde *sim* que a gente já começa. 🙂',
      neutro: 'Responda *sim* que a gente já começa. 🙂',
    }),
  ].join('\n');
}

// Da segunda mensagem em diante, sem repetir a apresentação inteira.
function nudge({ greeting = false, hasRequest = false, tone = 'neutro', who = false } = {}) {
  const hello = greeting ? byTone(tone, { formal: 'Olá! ', leve: 'E aí! 😄 ', neutro: 'Oi! 😊 ' }) : '';
  // "Você é um robô?": a resposta vem antes do lembrete da conta.
  const intro = who ? `${byTone(tone, {
    formal: 'Sou o SalvaMoney, um assistente de finanças que funciona aqui no WhatsApp. Sou um programa, não uma pessoa.',
    leve: 'Sou o SalvaMoney, teu assistente de finanças aqui no WhatsApp. 🤖 Sou um programa, não uma pessoa.',
    neutro: 'Sou o SalvaMoney, seu assistente de finanças aqui no WhatsApp. 🤖 Sou um programa, não uma pessoa.',
  })}\n` : '';

  return intro + hello + byTone(tone, {
    formal: `${hasRequest ? 'Para eu cuidar disso' : 'Para eu ajudar'}, falta só criar a sua conta. Posso criar agora? Responda *sim*.`,
    leve: `${hasRequest ? 'Pra eu cuidar disso' : 'Pra eu te ajudar'}, só falta criar sua conta. Crio agora? Responde *sim* 🙂`,
    neutro: `${hasRequest ? 'Para eu cuidar disso' : 'Para eu te ajudar'}, só falta criar a sua conta. Crio agora? Responda *sim* 🙂`,
  });
}

// "Como funciona?", de quem já recebeu o convite: explica em poucas linhas e convida de novo.
function about({ friends = false, tone = 'neutro' } = {}) {
  return [
    byTone(tone, {
      formal: 'Funciona assim: você me conta o que gastou, com as suas palavras, e eu anoto.',
      leve: 'É simples: você me conta o que gastou, do seu jeito, e eu anoto. 😉',
      neutro: 'É simples: você me conta o que gastou, do seu jeito, e eu anoto. 😉',
    }),
    'Sabendo quanto você ganha, eu mostro quanto ainda dá para gastar até o próximo salário e ajudo a guardar e a investir.',
    ...(friends ? ['E dá para adicionar amigos que também têm conta, para dividir as contas com eles.'] : []),
    '',
    byTone(tone, {
      formal: 'Para começar, falta só criar a sua conta, que fica ligada a este número. Posso criar agora? Responda *sim*.',
      leve: 'Pra começar, só falta criar sua conta, que fica ligada a este número. Crio agora? Responde *sim* 🙂',
      neutro: 'Para começar, só falta criar a sua conta, que fica ligada a este número. Crio agora? Responda *sim* 🙂',
    }),
  ].join('\n');
}

function askName({ tone = 'neutro' } = {}) {
  return byTone(tone, {
    formal: 'Ótimo. Como posso chamar você?',
    leve: 'Boa! 🙌 Como eu te chamo?',
    neutro: 'Boa! 🙌 Como posso te chamar?',
  });
}

function askNameAgain() {
  return 'Não peguei o seu nome. 😅 Me diga só como posso te chamar, por exemplo: *Cris*\nPara deixar para depois: *cancelar*';
}

function declined({ tone = 'neutro' } = {}) {
  return byTone(tone, {
    formal: 'Sem problema. Quando quiser, é só enviar *criar conta*.',
    leve: 'De boa! 😉 Quando quiser, é só mandar *criar conta*.',
    neutro: 'Sem problema! 😉 Quando quiser, é só mandar *criar conta*.',
  });
}

function created({ code = '', friends = false, name, showCode = false, tone = 'neutro' }) {
  return [
    byTone(tone, {
      formal: `Pronto, ${name}. Sua conta está criada e ligada a este WhatsApp.`,
      leve: `Prontinho, ${name}! 🎉 Sua conta tá criada e ligada a este WhatsApp.`,
      neutro: `Prontinho, ${name}! 🎉 Sua conta está criada e ligada a este WhatsApp.`,
    }),
    'Não tem senha nem código para decorar: é só me chamar por aqui.',
    ...(showCode && code ? [`Para entrar no site, use o código *${code}*.`] : []),
    '',
    'Para começar bem, me conte quanto você ganha e em que dia cai: _recebo 3000 todo dia 5_',
    'Com isso eu digo quanto dá para gastar e quanto é bom guardar.',
    ...(friends ? ['', 'Quer dividir contas com alguém? Envie *adicionar amigo* e o WhatsApp da pessoa, com DDD.'] : []),
  ].join('\n');
}

function alreadyHasAccount({ code = '', name = '', showCode = false }) {
  return [
    `Você já tem conta por aqui${name ? `, ${name}` : ''}. 🙂 Ela está ligada a este WhatsApp, então é só usar.`,
    ...(showCode && code ? [`Para entrar no site, use o código *${code}*.`] : []),
  ].join('\n');
}

function backIn({ name = '' }) {
  return `Que bom ter você de volta${name ? `, ${name}` : ''}! ✅ Pode me contar um gasto ou perguntar o que quiser.`;
}

function loggedOut() {
  return [
    'Você saiu da sua conta.',
    'Seu cadastro e seus gastos continuam guardados.',
    '',
    'Para voltar, é só enviar *entrar*.',
  ].join('\n');
}

function stillOut({ tone = 'neutro' } = {}) {
  return byTone(tone, {
    formal: 'Você saiu da sua conta. Para voltar, envie *entrar*.',
    leve: 'Você saiu da sua conta. Pra voltar é só mandar *entrar* 🙂',
    neutro: 'Você saiu da sua conta. Para voltar, é só mandar *entrar* 🙂',
  });
}

function otherNumber() {
  return [
    'Essa conta está ligada a outro número de WhatsApp, e cada conta vale para um número só.',
    'Quer criar a sua neste número? Responda *sim*.',
  ].join('\n');
}

function noAccountHere() {
  return 'Não encontrei conta neste número. Quer criar uma agora? Responda *sim*.';
}

function accessCode({ code, siteFollowsBot }) {
  return [
    `Seu código de acesso é: ${code}`,
    siteFollowsBot
      ? 'Ele serve para entrar no site. Aqui no WhatsApp, a sua conta é este número.'
      : 'Você quase não precisa dele: aqui a sua conta é o seu número de WhatsApp.',
  ].join('\n');
}

// "Sim", "quero", "bora criar": a pessoa aceitou criar a conta.
function readOffer(text) {
  const { no, yes } = readAnswer(text);

  return { no: no && !yes, yes: yes || wantsSignup(text) };
}

module.exports = {
  ACCOUNT_REQUIRED_MESSAGE, about, accessCode, alreadyHasAccount, askName, askNameAgain, backIn, created, declined, firstRequest, isMainHelp, loggedOut,
  noAccountHere, nudge, offer, otherNumber, readName, readOffer, stillOut, wantsLogin, wantsSignup,
};
