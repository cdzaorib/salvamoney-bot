'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const voice = require('../src/bot/voice');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { consented, createAgentHarness, say } = require('./helpers/agent-harness');

const { ana, bia } = USERS;

test('conversa sem IA: os textos do servidor são um só, escreva a pessoa com gíria ou com formalidade', async () => {
  const chat = createHarness({ seed: baseSeed() });
  const casual = await chat.say(ana, 'eai mano blz?');
  const formal = await chat.say(bia, 'Bom dia. Tudo bem?');

  assert.match(casual, /^Oi, Ana! 👋 Tudo certo por aqui\.\nÉ só me contar um gasto/);
  assert.match(formal, /^Bom dia, Beatriz! 👋 Tudo certo por aqui\.\nÉ só me contar um gasto/);
  assert.match(await chat.say(ana, 'vlw'), /^Por nada! Quando precisar, é só escrever\.$/);
  assert.match(await chat.say(bia, 'Muito obrigada.'), /^Por nada! Quando precisar, é só escrever\.$/);
  assert.match(await chat.say(ana, 'asdf qwer'), /^🤔 Não entendi essa\. Pode dizer de outro jeito\?/);
  // Nada sobre o jeito de escrever fica guardado: não existe mais um "tom" aprendido.
  assert.equal(chat.userValue(ana, 'preferencias/estilo'), undefined);
  assert.equal(chat.userValue(bia, 'preferencias/estilo'), undefined);
});

test('conversa sem IA: a confirmação do gasto é sempre a mesma, e a dica de desfazer só aparece nas primeiras vezes', () => {
  const expense = { category: 'Alimentação', desc: 'mercado', value: 30 };
  const first = (turn) => voice.expenseSaved({ turn }, expense).split('\n')[0];

  assert.equal(first(0), '✅ Anotei: *mercado* — R$ 30,00 (Alimentação)');
  assert.equal(first(1), first(0));
  assert.equal(first(7), first(0));
  assert.match(voice.expenseSaved({ turn: 0 }, expense), /Se eu errei alguma coisa: _apagar último_$/);
  assert.doesNotMatch(voice.expenseSaved({ turn: 2 }, expense), /apagar último/);
  assert.match(voice.expenseSaved({ turn: 5 }, { ...expense, card: 'Nubank', date: '2026-09-20', isCard: true }), /\n📅 Data: 20\/09\/2026\n💳 No cartão Nubank$/);
  assert.match(voice.expenseSaved({ turn: 5 }, { ...expense, category: 'Outros' }), /Não achei uma categoria melhor\. Para mudar, responda assim: _isso é lazer_$/);
  assert.match(voice.greeting({ name: 'Ana', text: 'oi, tudo bem?' }), /^Oi, Ana! 👋 Tudo certo por aqui\./);
  assert.match(voice.greeting({ text: 'Boa tarde!' }), /^Boa tarde! 👋\n/);
  assert.match(voice.whoAmI(), /Sou um programa, não uma pessoa\./);
});

test('preferências de conversa: os pedidos que o servidor reconhece', () => {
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
});

test('preferências de conversa: para a IA vai só o que a pessoa pediu, como informação, e não uma frase pronta', () => {
  assert.equal(voice.promptStyle(voice.START), '');
  assert.equal(voice.promptStyle({ asked: 'formal', emoji: true }), 'A pessoa pediu um tratamento mais formal.');
  assert.equal(voice.promptStyle({ asked: 'leve', emoji: false }), 'A pessoa pediu um tratamento mais descontraído. Não use emojis.');
  assert.equal(voice.promptStyle({ asked: null, emoji: false }), 'Não use emojis.');
});

test('preferências de conversa: o pedido fica guardado, e os textos automáticos continuam os mesmos', async () => {
  const chat = createHarness({ seed: baseSeed() });

  assert.match(await chat.say(ana, 'como você fala comigo?'), /^Não tenho um tom fixo: nas respostas escritas pela IA, eu acompanho o jeito que você escreve\./);
  assert.equal(
    await chat.say(ana, 'fala mais formal'),
    'Anotado: você prefere um tratamento mais formal.\nIsso vale para as respostas escritas pela IA. Avisos e confirmações automáticos têm um texto só, igual para todo mundo.\nPara desfazer: *fala normal*'
  );
  assert.match(await chat.say(ana, 'gastei 30 no mercado'), /^✅ Anotei: \*mercado\* — R\$ 30,00 \(Alimentação\)/, 'a confirmação do servidor não muda com o pedido');
  assert.match(await chat.say(ana, 'como você fala comigo?'), /^Você pediu um tratamento \*mais formal\*\./);
  assert.equal(await chat.say(ana, 'sem emoji'), 'Combinado, sem emojis daqui para frente.');

  const plain = await chat.say(ana, 'uber 25');

  assert.match(plain, /^Anotei: \*uber\* — R\$ 25,00 \(Transporte\)/);
  assert.doesNotMatch(plain, /\p{Extended_Pictographic}/u);
  assert.deepEqual({ ...chat.userValue(ana, 'preferencias/estilo'), atualizadoEm: null }, { atualizadoEm: null, emoji: false, fixo: true, tom: 'formal' });
  assert.match(await chat.say(ana, 'fala normal'), /^Combinado, sem tratamento fixo/);
  assert.equal(chat.userValue(ana, 'preferencias/estilo/fixo'), false);
  assert.match(await chat.say(ana, 'pode usar emoji'), /volto a usar emojis\. 😊$/);
});

test('preferências de conversa: o tom que o bot tinha deduzido sozinho deixa de valer; o que a pessoa pediu continua', async () => {
  const deduced = createHarness({ seed: baseSeed({ [ana.tag]: { preferencias: { estilo: { emoji: true, fixo: false, tom: 'leve' } } } }) });
  const asked = createHarness({ seed: baseSeed({ [ana.tag]: { preferencias: { estilo: { emoji: false, fixo: true, tom: 'leve' } } } }) });

  assert.match(await deduced.say(ana, 'como você fala comigo?'), /^Não tenho um tom fixo/);
  assert.match(await asked.say(ana, 'como você fala comigo?'), /^Você pediu um tratamento \*mais descontraído\*\. E sem emojis\./);
});

test('preferências de conversa: com a IA, o que a pessoa pediu chega ao modelo como preferência dela', async () => {
  const harness = createAgentHarness({
    script: [say('Bom dia. Em que posso ajudar?')],
    seed: consented(baseSeed({ [ana.tag]: { preferencias: { estilo: { emoji: false, fixo: true, tom: 'formal' } } } })),
  });

  assert.equal(await harness.say(ana, 'bom dia'), 'Bom dia. Em que posso ajudar?');

  const sent = harness.model.requests[0].messages.map(({ content }) => String(content)).join('\n');

  assert.match(sent, /Preferências que a pessoa configurou:\n- Ela pediu um tratamento mais formal\.\n- Ela pediu respostas sem emojis\./);
  assert.doesNotMatch(sent, /Registrado:|Combinado\. Passo a falar/, 'nenhuma frase pronta de tom vai para o modelo');
});
