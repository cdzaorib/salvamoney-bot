'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const welcome = require('../src/bot/welcome');

test('boas-vindas: a primeira mensagem pergunta se a pessoa quer criar a conta e fala dos amigos', () => {
  const offer = welcome.offer({ friends: true });

  assert.match(offer, /^Oi! Tudo bem\? 😊 Eu sou o SalvaMoney, seu assistente de finanças aqui no WhatsApp\./);
  assert.match(offer, /Parece que você ainda não tem conta por aqui\. Quer criar a sua\?/);
  assert.match(offer, /não tem senha: ela fica ligada a este número/);
  assert.match(offer, /• adicionar amigos que também têm conta e dividir as contas com eles/);
  assert.match(offer, /Responda \*sim\* que a gente já começa\. 🙂$/);
  assert.doesNotMatch(offer, /tag|código|123456/);
  assert.doesNotMatch(welcome.offer({ friends: false }), /amigos/);
  assert.match(welcome.offer({ hasRequest: true }), /Assim que ela existir, eu já cuido do que você me mandou\./);
  // O tom acompanha quem escreve.
  assert.match(welcome.offer({ tone: 'formal' }), /^Olá! Tudo bem\?[\s\S]*Responda \*sim\* para começarmos\.$/);
  assert.match(welcome.offer({ tone: 'leve' }), /^E aí! Tudo certo\? 😄/);
});

test('boas-vindas: depois do convite, o lembrete é curto e a explicação responde a quem pergunta', () => {
  assert.equal(welcome.nudge(), 'Para eu te ajudar, só falta criar a sua conta. Crio agora? Responda *sim* 🙂');
  assert.equal(welcome.nudge({ hasRequest: true }), 'Para eu cuidar disso, só falta criar a sua conta. Crio agora? Responda *sim* 🙂');
  assert.match(welcome.nudge({ greeting: true }), /^Oi! 😊 Para eu te ajudar/);
  assert.match(welcome.nudge({ greeting: true, tone: 'formal' }), /^Olá! Para eu ajudar, falta só criar a sua conta\. Posso criar agora\?/);
  assert.match(welcome.nudge({ greeting: true, tone: 'leve' }), /^E aí! 😄 Pra eu te ajudar/);
  // "Você é um robô?": a resposta vem antes do lembrete, e nunca diz que é uma pessoa.
  assert.equal(welcome.nudge({ who: true }),
    'Sou o SalvaMoney, seu assistente de finanças aqui no WhatsApp. 🤖 Sou um programa, não uma pessoa.\nPara eu te ajudar, só falta criar a sua conta. Crio agora? Responda *sim* 🙂');
  assert.match(welcome.nudge({ tone: 'formal', who: true }), /^Sou o SalvaMoney, um assistente de finanças[^\n]*Sou um programa, não uma pessoa\.\nPara eu ajudar/);

  const about = welcome.about({ friends: true });

  assert.match(about, /^É simples: você me conta o que gastou, do seu jeito, e eu anoto\. 😉\nSabendo quanto você ganha/);
  assert.match(about, /E dá para adicionar amigos que também têm conta, para dividir as contas com eles\./);
  assert.match(about, /Crio agora\? Responda \*sim\* 🙂$/);
  assert.doesNotMatch(welcome.about(), /amigos/);
  assert.match(welcome.about({ tone: 'formal' }), /^Funciona assim:[\s\S]*Posso criar agora\? Responda \*sim\*\.$/);
  assert.doesNotMatch(welcome.about({ friends: true }), /tag|código|grátis|gratuito/i);
});

test('boas-vindas: aceitar, recusar e pedir a conta com as próprias palavras', () => {
  for (const text of ['sim', 'Sim!', 'quero', 'pode ser', 'bora', 'claro', 'criar conta', 'quero criar minha conta', 'vamos começar', '👍']) {
    assert.deepEqual(welcome.readOffer(text), { no: false, yes: true }, text);
  }

  for (const text of ['não', 'agora não', 'depois', 'nao quero']) {
    assert.deepEqual(welcome.readOffer(text), { no: true, yes: false }, text);
  }

  for (const text of ['gastei 30 no mercado', 'o que você faz?', 'quanto custa']) {
    assert.deepEqual(welcome.readOffer(text), { no: false, yes: false }, text);
  }

  ['entrar', 'login', 'fazer login', 'quero entrar na minha conta', 'já tenho conta'].forEach((text) => assert.equal(welcome.wantsLogin(text), true, text));
  ['entrar em contato', 'voltar', 'acessar', 'entrei no mercado'].forEach((text) => assert.equal(welcome.wantsLogin(text), false, text));
  ['criar conta', 'quero me cadastrar', 'como faço para criar uma conta'].forEach((text) => assert.equal(welcome.wantsSignup(text), true, text));
  ['criar meta viagem 3000', 'criar categoria Pets'].forEach((text) => assert.equal(welcome.wantsSignup(text), false, text));
});

test('boas-vindas: o nome é lido do jeito que a pessoa responde', () => {
  Object.entries({
    cris: 'Cris',
    'Me chamo carlos silva': 'Carlos Silva',
    'meu nome é ANA': 'Ana',
    'sou a Maria das Dores': 'Maria das Dores',
    'pode me chamar de Zé.': 'Zé',
    "D'Ávila": "D'Ávila",
  }).forEach(([text, name]) => assert.equal(welcome.readName(text), name, text));

  for (const text of ['sim', 'ok', 'oi', 'criar conta', 'gastei 30 no mercado', '123456', 'a', '', 'um nome muito longo com palavras demais para ser nome de alguém']) {
    assert.equal(welcome.readName(text), null, text);
  }
});

test('boas-vindas: o primeiro pedido de quem ainda não tem conta é guardado para depois', () => {
  assert.equal(welcome.firstRequest('gastei 30 no mercado'), 'gastei 30 no mercado');
  assert.equal(welcome.firstRequest('oi'), null);
  assert.equal(welcome.firstRequest('quanto posso gastar?'), null);
  assert.equal(welcome.firstRequest(`gastei 30 ${'x'.repeat(200)}`), null);
});

test('boas-vindas: conta criada explica que não tem senha e mostra o código só quando o site usa', () => {
  const created = welcome.created({ code: '123456', friends: true, name: 'Cris', showCode: true });

  assert.match(created, /^Prontinho, Cris! 🎉 Sua conta está criada e ligada a este WhatsApp\.\nNão tem senha nem código para decorar/);
  assert.match(created, /Para entrar no site, use o código \*123456\*\./);
  assert.match(created, /_recebo 3000 todo dia 5_/);
  assert.match(created, /Envie \*adicionar amigo\* e o WhatsApp da pessoa, com DDD\.$/);
  assert.doesNotMatch(welcome.created({ code: '123456', name: 'Cris' }), /123456|adicionar amigo/);
  assert.match(welcome.backIn({ name: 'Cris' }), /^Que bom ter você de volta, Cris! ✅/);
  assert.match(welcome.loggedOut(), /Seu cadastro e seus gastos continuam guardados\.[\s\S]*\*entrar\*/);
  assert.match(welcome.stillOut(), /Para voltar, é só mandar \*entrar\*/);
});
