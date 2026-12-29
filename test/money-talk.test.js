'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { everydayCommand, isGreeting, smallTalkReply } = require('../src/bot/everyday-phrases');
const { moneyTalk } = require('../src/bot/money-talk');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { chatWith } = require('./helpers/finance-chat');

const ON = { features: { advisor: true } };

test('desabafo: sem dinheiro, preocupação e vontade de se organizar viram o pedido que ajuda', () => {
  for (const text of ['to sem grana', 'tô liso esse mês', 'Estou sem dinheiro.', 'acabou meu dinheiro', 'meu salário já acabou', 'não tenho mais dinheiro',
    'a grana tá curta', 'ando bem apertada', 'fiquei sem um real', 'to mal de grana']) {
    assert.equal(moneyTalk(text, ON)?.command, 'quanto posso gastar?', text);
  }

  for (const text of ['to preocupado com dinheiro', 'ando muito ansiosa com as contas', 'estou desesperado com as dívidas', 'minhas contas estão uma bagunça',
    'os boletos estão me sufocando']) {
    assert.equal(moneyTalk(text, ON)?.command, 'fechamento semanal', text);
  }

  for (const text of ['me ajuda a organizar minhas finanças', 'quero me organizar', 'como me organizar?', 'preciso colocar em ordem minha vida financeira',
    'quero cuidar melhor do meu dinheiro']) {
    assert.equal(moneyTalk(text, ON)?.command, 'orientação financeira', text);
  }
});

test('desabafo: o tom da acolhida acompanha quem escreve', () => {
  assert.equal(moneyTalk('to sem grana', ON).lead, 'Poxa, sei como é. 😕 Vamos olhar juntos quanto ainda dá para usar:');
  assert.equal(moneyTalk('to sem grana', { ...ON, tone: 'leve' }).lead, 'Putz, sei como é. 😕 Bora ver junto quanto ainda dá pra usar:');
  assert.equal(moneyTalk('Estou sem dinheiro.', { ...ON, tone: 'formal' }).lead, 'Entendo, é uma fase difícil. Vamos ver quanto ainda está disponível:');
  assert.match(moneyTalk('tenho medo de investir', { tone: 'formal' }).reply, /^É natural ter esse receio/);
});

test('desabafo: medo de investir recebe uma explicação, sem prometer ganho e com o aviso de informação geral', () => {
  for (const text of ['tenho medo de investir', 'tenho muito receio de começar a investir', 'investir é arriscado?', 'é seguro investir?', 'e se eu perder tudo?']) {
    const { command, reply } = moneyTalk(text, ON);

    assert.equal(command, undefined, text);
    assert.match(reply, /^É normal ter esse receio/, text);
    assert.match(reply, /reserva de emergência em renda fixa/);
    assert.match(reply, /\*qual é o meu perfil de investidor\?\*[\s\S]*\*como investir\*/);
    assert.match(reply, /_Isto é informação geral, não uma recomendação individual\._$/);
    assert.doesNotMatch(reply, /garant|sem risco|lucro certo|\d+ ?%/i);
  }
});

test('desabafo: quem perdeu o emprego recebe os passos para atravessar o período, sem conta feita pelo salário', () => {
  for (const text of ['fui demitido', 'Fui demitida hoje', 'perdi meu emprego', 'to desempregado', 'me mandaram embora', 'fiquei sem renda']) {
    const { command, reply } = moneyTalk(text, ON);

    assert.equal(command, undefined, text);
    assert.match(reply, /^Poxa, sinto muito\. 😔 Vamos por partes, que dá para atravessar isso:\n1\. .*_meu saldo é 2000_\n2\. .*\*contas a pagar\*\n3\. .*\*onde posso economizar\?\*\n/, text);
    assert.match(reply, /_recebo 1500 todo dia 5_/);
  }

  assert.match(moneyTalk('Fui demitido.', { tone: 'formal' }).reply, /^Sinto muito, é um momento difícil\. Vamos por partes:/);
});

test('desabafo: sem o plano financeiro ligado, organizar vira três passos na própria resposta', () => {
  const { command, reply } = moneyTalk('quero me organizar', { features: { advisor: false } });

  assert.equal(command, undefined);
  assert.match(reply, /^Claro, é para isso que eu estou aqui\. 😊 A gente organiza em três passos:\n1\. .*_recebo 3000 todo dia 5_\n2\. .*\n3\. .*\*quanto devo guardar\?\*/);
});

test('desabafo: frases com valor, de outro assunto ou longas demais não entram aqui', () => {
  for (const text of ['gastei 30 no mercado', 'estou duro de 50 reais', 'to cansado', 'estou sem tempo', 'quero organizar meu armário', 'tenho medo de avião',
    'to preocupado', 'acabou a luz', 'perdi minha carteira', 'fui ao mercado', 'to mal', '', `to sem grana ${'e '.repeat(80)}`]) {
    assert.equal(moneyTalk(text, ON), null, text);
  }
});

test('desabafo: "preciso gastar menos" e "preciso economizar" caem nas respostas que já existiam', () => {
  Object.entries({
    'preciso economizar': 'quanto devo guardar?',
    'vou economizar mais esse mês': 'quanto devo guardar?',
    'preciso gastar menos': 'onde posso economizar?',
    'quero controlar meus gastos': 'onde posso economizar?',
    'tenho que parar de gastar tanto': 'onde posso economizar?',
    'preciso cortar gastos': 'onde posso economizar?',
  }).forEach(([text, command]) => assert.equal(everydayCommand(text), command, text));
  // Com valor ou com o que cortar, a frase segue para quem já entendia.
  ['preciso economizar 500 por mês', 'quero gastar menos com ifood'].forEach((text) => assert.equal(everydayCommand(text), null, text));
});

test('desabafo na conversa: a acolhida vem antes dos números da própria pessoa', async () => {
  const chat = chatWith();
  const broke = await chat.say('to sem grana');

  assert.match(broke, /^Poxa, sei como é\. 😕 Vamos olhar juntos quanto ainda dá para usar:\n\n💰 Você ainda tem \*R\$ 3\.000 livres\* até o dia 5\./);

  const worried = await chat.say('to preocupado com as contas');

  assert.match(worried, /^Calma, a gente resolve isso junto\. 🙂 Primeiro, [^\n]+:\n\n📊 \*Fechamento da semana\*/);
  assert.match(await chat.say('tenho medo de investir'), /ter esse receio[\s\S]*\*como investir\*/);

  const plan = await chat.say('me ajuda a organizar minhas finanças');

  assert.match(plan, /^Claro, [^\n]+ montar um plano[^\n]*:\n\nQuanto você gasta por mês com o essencial/);
  // A pergunta do plano continua aberta e recebe a resposta.
  assert.match(await chat.say('2200'), /Você tem dívidas\?/);
});

test('desabafo na conversa: não atrapalha uma pergunta em aberto nem quem ainda não tem conta', async () => {
  const chat = chatWith();

  await chat.say('me ajuda a organizar minhas finanças');

  const reply = await chat.say('to sem grana');

  assert.match(reply, /^Poxa, sei como é\. 😕[^\n]*\n\n💰 Você ainda tem/);
  assert.match(await chat.say('2200'), /Você tem dívidas\?/, 'a pergunta do plano continua valendo');

  const stranger = createHarness({ features: ALL_FEATURES, seed: baseSeed() });
  const offer = await stranger.say({ name: 'Novo', phone: '5521988887777' }, 'to sem grana');

  assert.match(offer, /Parece que você ainda não tem conta por aqui\. Quer criar a sua\?/);
  assert.doesNotMatch(offer, /Poxa, sei como é/);
  assert.equal(stranger.userValue(USERS.ana, 'gastos'), undefined);
});

test('conversa: "tudo bem?" é um cumprimento; sem a interrogação continua sendo um ok', async () => {
  for (const text of ['tudo bem?', 'Tudo bom?', 'td bem?', 'beleza?', 'como vai?', 'como você está?', 'tudo bem com você?', 'blz mano?']) {
    assert.equal(isGreeting(text), true, text);
    assert.equal(everydayCommand(text), 'oi', text);
  }

  for (const text of ['tudo bem', 'beleza', 'tudo certo', 'ok', 'tudo bem? gastei 30 no mercado']) {
    assert.equal(isGreeting(text), false, text);
  }

  assert.match(smallTalkReply('tudo bem'), /^Combinado! 👍/);

  const chat = chatWith();

  assert.match(await chat.say('tudo bem?'), /^Oi(?:, \p{L}+)?! 👋 Tudo ótimo por aqui, e com você\?\n/u);
  // A resposta ao cumprimento é conversa, e não um pedido de resumo do mês.
  assert.equal(await chat.say('to bem'), 'Que bom! 😊 Fico feliz por você. Precisando de mim, é só chamar.');
  assert.equal(await chat.say('bem, e você?'), 'Por aqui tudo ótimo também! 😊 Precisando de mim, é só chamar.');
  assert.equal(await chat.say('tudo ótimo também'), 'Que bom! 😊 Fico feliz por você. Precisando de mim, é só chamar.');
});

test('conversa: perguntado, o bot diz que é um programa e não uma pessoa', () => {
  for (const text of ['você é um robô?', 'vc é uma pessoa?', 'tô falando com um robô?', 'estou conversando com uma pessoa de verdade?', 'é um bot?',
    'tem alguém aí?', 'qual seu nome?', 'qual é o seu nome?', 'como você se chama?', 'como eu te chamo?', 'você é uma inteligência artificial?']) {
    const reply = smallTalkReply(text);

    assert.match(reply, /^Sou o SalvaMoney, seu assistente de finanças aqui no WhatsApp\. 🤖 Sou um programa, não uma pessoa/, text);
    assert.match(reply, /\*quanto posso gastar\?\*$/);
  }

  assert.match(smallTalkReply('Você é um robô?', { tone: 'formal' }), /^Sou o SalvaMoney, um assistente de finanças[^\n]*Sou um programa, não uma pessoa\./);
  ['é um carro', 'você é legal', 'qual o nome do banco?', 'tem alguém devendo?'].forEach((text) => assert.equal(smallTalkReply(text), null, text));
});

test('conversa: como a pessoa está recebe uma frase de gente, e o que é pedido continua sendo pedido', () => {
  assert.equal(smallTalkReply('to feliz hoje'), 'Que bom! 😊 Fico feliz por você. Precisando de mim, é só chamar.');
  assert.equal(smallTalkReply('tô muito animada', { tone: 'leve' }), 'Aí sim! 😄 Fico feliz por você. Precisando de mim, é só chamar.');
  assert.match(smallTalkReply('to muito cansado'), /^Poxa, sinto muito\. 😕 Se tiver a ver com dinheiro, me conte que a gente olha junto\. Um bom começo: \*quanto posso gastar\?\*$/);
  assert.match(smallTalkReply('Estou triste.', { tone: 'formal' }), /^Sinto muito\. Se tiver relação com dinheiro/);
  ['to cansado de pagar juros', 'to feliz com 500 reais', 'estou no mercado'].forEach((text) => assert.equal(smallTalkReply(text), null, text));

  Object.entries({
    'to indo bem?': 'resumo do mês',
    'to bem esse mês?': 'resumo do mês',
    'o que você acha do meu mês?': 'resumo do mês',
    'estou bem de dinheiro?': 'fechamento semanal',
  }).forEach(([text, command]) => assert.equal(everydayCommand(text), command, text));
  ['to bem', 'estou mal', 'ando bem'].forEach((text) => assert.equal(everydayCommand(text), null, text));
});
