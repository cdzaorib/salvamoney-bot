'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const voice = require('../src/bot/voice');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

const { ana, bia } = USERS;
const toneAfter = (...messages) => messages.reduce((state, text) => voice.learn(state, text), voice.START).tone;

test('tom: quem escreve solto recebe resposta leve, quem escreve formal recebe formal', () => {
  assert.equal(toneAfter('eai mano blz?'), 'leve');
  assert.equal(toneAfter('kkkk vlw', 'to gastando mt hj'), 'leve');
  assert.equal(toneAfter('Bom dia. Gostaria de registrar uma despesa, por gentileza.'), 'formal');
  assert.equal(toneAfter('Prezados, poderia me informar o saldo?'), 'formal');
  // Mensagem curta e sem sinal nenhum não muda nada.
  assert.equal(toneAfter('uber 25', 'mercado 30', 'resumo'), 'neutro');
  assert.equal(toneAfter('gastei 30 no mercado'), 'neutro');
});

test('tom: uma mensagem diferente não vira o jeito da pessoa de uma vez', () => {
  const casual = ['eai mano blz?', 'vlw tmj', 'kkkk to sem grana'];

  assert.equal(toneAfter(...casual, 'Bom dia, obrigado.'), 'leve', 'um "obrigado" não deixa a conversa formal');
  assert.equal(toneAfter(...casual, 'Gostaria de solicitar o saldo, por gentileza.', 'Prezados, agradeço desde já.', 'Poderia informar, por gentileza?'), 'formal');
  assert.equal(voice.toneFor(0.2, 'leve'), 'leve');
  assert.equal(voice.toneFor(0.2, 'neutro'), 'neutro');
  assert.equal(voice.toneFor(-0.5, 'neutro'), 'formal');
});

test('tom: as frases mudam com o tom e a confirmação não se repete igual', () => {
  const expense = { category: 'Alimentação', desc: 'mercado', value: 30 };
  const first = (tone, turn = 0) => voice.expenseSaved({ tone, turn }, expense).split('\n')[0];

  assert.equal(first('neutro'), '✅ Anotei: *mercado* — R$ 30,00 (Alimentação)');
  assert.equal(first('neutro', 1), '✅ Anotado! *mercado* — R$ 30,00 (Alimentação)');
  assert.equal(first('neutro', 2), '✅ Pronto, anotei *mercado*: R$ 30,00 (Alimentação)');
  assert.equal(first('neutro', 3), first('neutro'));
  assert.equal(first('leve'), '✅ Anotado! *mercado* — R$ 30,00 em Alimentação');
  assert.equal(first('formal'), '✅ Registrado: *mercado* — R$ 30,00 (Alimentação).');
  // A dica de como desfazer aparece só nas primeiras vezes.
  assert.match(voice.expenseSaved({ tone: 'neutro', turn: 0 }, expense), /Se eu errei alguma coisa: _apagar último_$/);
  assert.doesNotMatch(voice.expenseSaved({ tone: 'neutro', turn: 2 }, expense), /apagar último/);
  assert.match(voice.expenseSaved({ tone: 'neutro', turn: 5 }, { ...expense, card: 'Nubank', date: '2026-09-20', isCard: true }), /\n📅 Data: 20\/09\/2026\n💳 No cartão Nubank$/);
  assert.match(voice.expenseSaved({ tone: 'neutro', turn: 5 }, { ...expense, category: 'Outros' }), /Não achei uma categoria melhor\. Para mudar, responda assim: _isso é lazer_$/);

  assert.match(voice.greeting({ tone: 'neutro' }, { name: 'Ana', text: 'oi, tudo bem?' }), /^Oi, Ana! 👋 Tudo ótimo por aqui, e com você\?/);
  assert.match(voice.greeting({ tone: 'formal' }, { name: 'Ana', text: 'Boa tarde!' }), /^Boa tarde, Ana\.\nComo posso ajudar\?/);
  assert.match(voice.greeting({ tone: 'leve' }, { text: 'eai' }), /^E aí! 👋/);
  assert.match(voice.unknown({ tone: 'leve' }), /^Opa, essa eu não peguei 😅/);
  assert.match(voice.unknown({ tone: 'formal' }), /^Não consegui entender\. Poderia dizer de outra forma\?/);
  assert.notEqual(voice.thanks({ tone: 'neutro', turn: 0 }), voice.thanks({ tone: 'neutro', turn: 1 }));
});

test('tom: os pedidos para mudar o jeito de falar', () => {
  Object.entries({
    'como você fala comigo?': { action: 'view' },
    'como vc fala cmg?': { action: 'view' },
    'sem emoji': { action: 'emoji', value: false },
    'para de usar emojis': { action: 'emoji', value: false },
    'pode usar emoji': { action: 'emoji', value: true },
    'fala mais formal': { action: 'tone', value: 'formal' },
    'seja mais profissional': { action: 'tone', value: 'formal' },
    'sem gírias': { action: 'tone', value: 'formal' },
    'fala mais informal': { action: 'tone', value: 'leve' },
    'pode falar como amigo': { action: 'tone', value: 'leve' },
    'não precisa ser tão formal': { action: 'tone', value: 'leve' },
    'fala normal': { action: 'tone', value: null },
    'voltar ao normal': { action: 'tone', value: null },
  }).forEach(([text, expected]) => assert.deepEqual(voice.parseStyleCommand(text), expected, text));

  ['gastei 30 no formal', 'sem emoji 30', 'fala com o Carlos', 'tom jobim 30', 'emoji'].forEach((text) => assert.equal(voice.parseStyleCommand(text), null, text));
  assert.equal(voice.withoutEmoji('✅ Anotei: *uber* — R$ 25,00\n\n💳 No cartão 😊'), 'Anotei: *uber* — R$ 25,00\n\nNo cartão');
  assert.match(voice.promptStyle({ emoji: false, tone: 'leve' }), /descontraído[\s\S]*Não use emojis\./);
  assert.match(voice.promptStyle({ emoji: true, tone: 'formal' }), /formal[\s\S]*no máximo um emoji/);
});

test('tom: na conversa, o bot acompanha a pessoa e guarda só o resultado', async () => {
  const chat = createHarness({ seed: baseSeed() });

  assert.match(await chat.say(ana, 'gastei 30 no mercado'), /^✅ Anotei: \*mercado\* — R\$ 30,00 \(Alimentação\)/);
  assert.match(await chat.say(ana, 'eai mano blz?'), /^E aí, Ana! 👋 Tudo certo por aqui, e contigo\?/);
  assert.match(await chat.say(ana, 'uber 25 kkk'), /^✅ (?:Anotado!|Fechou, anotei|Tá na conta!) \*uber\*[^\n]* em Transporte/);
  assert.match(await chat.say(ana, 'asdf qwer'), /^Opa, essa eu não peguei 😅/);
  assert.deepEqual(Object.keys(chat.userValue(ana, 'preferencias/estilo')).sort(), ['atualizadoEm', 'emoji', 'fixo', 'tom']);
  assert.equal(chat.userValue(ana, 'preferencias/estilo/tom'), 'leve');
  assert.doesNotMatch(JSON.stringify(chat.userValue(ana, 'preferencias/estilo')), /mano|blz/, 'o texto da pessoa não fica guardado');
  // O jeito de uma pessoa não muda a conversa de outra.
  assert.match(await chat.say(bia, 'oi'), /^Oi, Beatriz! 👋/);
});

test('tom: a pessoa pode escolher o tom e tirar os emojis, e a escolha fica valendo', async () => {
  const chat = createHarness({ seed: baseSeed() });

  assert.match(await chat.say(ana, 'como você fala comigo?'), /de um jeito \*neutro, nem formal nem cheio de gíria\*, acompanhando o jeito que você escreve/);
  assert.equal(await chat.say(ana, 'fala mais formal'), 'Combinado. Passo a falar de forma mais formal. Para voltar: *fala normal*');
  assert.match(await chat.say(ana, 'eai mano blz? gastei 30 no mercado kkk'), /^✅ Registrado: \*mercado\* — R\$ 30,00 \(Alimentação\)\./, 'o tom escolhido não muda com a gíria');
  assert.match(await chat.say(ana, 'como você fala comigo?'), /\*mais formal\*, como você pediu/);
  assert.equal(await chat.say(ana, 'sem emoji'), 'Combinado, sem emojis daqui para frente.');

  const plain = await chat.say(ana, 'uber 25');

  assert.match(plain, /^Registrado: \*uber\* — R\$ 25,00 \(Transporte\)\./);
  assert.doesNotMatch(plain, /\p{Extended_Pictographic}/u);
  assert.deepEqual({ ...chat.userValue(ana, 'preferencias/estilo'), atualizadoEm: null }, { atualizadoEm: null, emoji: false, fixo: true, tom: 'formal' });
  assert.match(await chat.say(ana, 'fala normal'), /^Combinado! Volto a acompanhar o jeito que você escreve\.$/);
  assert.match(await chat.say(ana, 'pode usar emoji'), /volto a usar emojis\. 😊$/);
});
