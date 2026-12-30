'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { conceptIn } = require('../src/agent/concepts');
const { CONCEPT } = require('../src/agent/prompt');
const { createAnswerCache } = require('../src/ai/answer-cache');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');
const { FAST_MODEL, consented, createAgentHarness, everythingSent, say } = require('./helpers/agent-harness');

const { ana, bia, carlos } = USERS;
const EXPLANATION = 'Amortização é a parte da parcela que abate a dívida. O resto da parcela são juros. Pagar um pouco a mais, quando dá, faz a dívida acabar antes.';
const asked = (content, instructions = 'Explique o termo.', { cache = true, original = content } = {}) => {
  const messages = (text) => [{ cache, content: instructions, role: 'system' }, { content: text, role: 'user' }];

  return { models: ['anthropic:barato'], original: messages(original), sent: messages(content) };
};

test('respostas guardadas: a chave junta a pergunta normalizada, os modelos e as instruções', () => {
  const cache = createAnswerCache();
  const key = cache.keyFor(asked('O que é amortização?'));

  assert.match(key, /^[0-9a-f]{64}$/, 'a chave é um resumo, não a pergunta');
  assert.equal(cache.keyFor(asked('o que é AMORTIZACAO')), key);
  assert.notEqual(cache.keyFor(asked('O que é carência?')), key);
  assert.notEqual(cache.keyFor({ ...asked('O que é amortização?'), models: ['anthropic:outro'] }), key, 'trocou o modelo, a resposta antiga não vale');
  assert.notEqual(cache.keyFor(asked('O que é amortização?', 'Explique em uma frase.')), key, 'trocou a instrução, também não');
});

test('respostas guardadas: nada que dependa de alguém ganha chave', () => {
  const cache = createAnswerCache();
  const base = asked('O que é amortização?');

  assert.equal(cache.keyFor(asked('O que é PESSOA_1?', undefined, { original: 'O que é Carlos?' })), null, 'o filtro de privacidade precisou mexer');
  assert.equal(cache.keyFor(asked('o que é uma parcela de 300')), null, 'tem número');
  assert.equal(cache.keyFor(asked('x'.repeat(200))), null);
  assert.equal(cache.keyFor(asked('O que é amortização?', undefined, { cache: false })), null, 'instruções que mudam por pessoa');
  assert.equal(cache.keyFor({ ...base, sent: [...base.sent, { content: 'e depois?', role: 'user' }] }), null, 'uma conversa');
  assert.equal(cache.keyFor({ ...base, sent: [base.sent[0], { content: 'O que é amortização?', role: 'assistant' }] }), null);
  assert.equal(createAnswerCache({ maxEntries: 0 }).keyFor(base), null, 'desligado por configuração');
  assert.equal(createAnswerCache({ ttlMs: 0 }).keyFor(base), null);
});

test('respostas guardadas: vencem no prazo, e a que ninguém pergunta há mais tempo sai quando enche', () => {
  let time = 0;
  const cache = createAnswerCache({ maxEntries: 2, now: () => time, ttlMs: 1000 });

  cache.set('a', 'um');
  cache.set('b', 'dois');
  assert.equal(cache.get('a'), 'um');
  cache.set('c', 'três');
  assert.deepEqual([cache.get('b'), cache.get('a'), cache.get('c'), cache.size()], [null, 'um', 'três', 2]);
  time = 1000;
  assert.equal(cache.get('a'), null);
});

test('explicação de termo: só a mensagem que é inteira a pergunta, sem apontar para alguém nem para a conversa', () => {
  assert.equal(conceptIn('oq é Amortização??'), 'amortização');
  assert.equal(conceptIn('e o que significa alienação fiduciária'), 'alienação fiduciária');

  for (const text of ['o que é isso?', 'o que é essa cobrança', 'o que é meu saldo', 'o que é melhor cdb ou poupança', 'o que é o painel', 'o que é um PIN', 'o que é 13º salário', 'me explica o que é amortização no meu caso', 'o que é amortização? e quanto falta?', '']) {
    assert.equal(conceptIn(text), null, text);
  }
});

test('explicação de termo: a segunda pessoa recebe a resposta guardada, sem outra chamada e sem nada da primeira', async () => {
  const harness = createAgentHarness({ narrator: async () => EXPLANATION, seed: consented(friendsSeed(), ['111111', '222222']) });
  const first = await harness.say(ana, 'oq é amortização??');
  const second = await harness.say(carlos, 'O que é amortizacao');

  assert.equal(first, EXPLANATION);
  assert.equal(second, EXPLANATION);
  assert.equal(harness.model.requests.length, 0, 'o modelo da conversa, mais caro, nem é chamado');
  assert.equal(harness.model.fastRequests.length, 1);

  const [request] = harness.model.fastRequests;

  assert.equal(request.model, FAST_MODEL);
  assert.deepEqual(request.messages, [{ cache: true, content: CONCEPT, role: 'system' }, { content: 'O que é amortização?', role: 'user' }], 'nem a conversa, nem o nome, nem os números da pessoa');
  assert.deepEqual(harness.logs.filter(([label, { saida }]) => label === '[agente]' && saida === 'explicacao').map(([, { guardada }]) => guardada), [false, true]);
  assert.equal(harness.userValue(carlos, 'memoria/conversa/mensagens').length, 2, 'a conversa de cada um segue registrada para ele');
});

test('explicação de termo: durante uma conversa, ou com o nome de um amigo, a pergunta vai para a conversa normal', async () => {
  const harness = createAgentHarness({ narrator: async () => EXPLANATION, script: [say('No seu financiamento, é a parte que abate a dívida.'), say('Não conheço esse termo.')] });

  await harness.say(ana, 'quanto gastei esse mês?');

  const calls = harness.model.fastRequests.length;

  assert.match(await harness.say(ana, 'o que é amortização?'), /No seu financiamento/);
  assert.equal(harness.model.fastRequests.length, calls);

  // Duas horas depois a conversa já é outra, mas o nome de um amigo não é um termo.
  harness.clock.now = new Date(harness.clock.now.getTime() + 2 * 60 * 60 * 1000);
  assert.match(await harness.say(ana, 'o que é Carlos?'), /Não conheço/);
  assert.equal(harness.model.fastRequests.length, calls);
  assert.doesNotMatch(everythingSent(harness.model), /Carlos/i);
  harness.assertScriptDone();
});

test('explicação de termo: resposta com número, fora do assunto ou que falhou não é guardada, e a conversa normal responde', async () => {
  const answers = ['Hoje a taxa é 13,75% ao ano.', 'FORA', Object.assign(new Error('x'), { code: 'timeout' }), EXPLANATION];
  const harness = createAgentHarness({
    narrator: async () => {
      const next = answers.shift();

      if (next instanceof Error) throw next;

      return next;
    },
    script: [say('Explico pela conversa.'), say('Explico pela conversa.'), say('Explico pela conversa.')],
    seed: consented(friendsSeed(), ['111111', '222222', '333333']),
  });

  for (const user of [ana, carlos, bia]) {
    assert.equal(await harness.say(user, 'o que é amortização?'), 'Explico pela conversa.');
  }

  harness.clock.now = new Date(harness.clock.now.getTime() + 2 * 60 * 60 * 1000);
  assert.equal(await harness.say(ana, 'o que é amortização?'), EXPLANATION);
  assert.equal(await harness.say(carlos, 'o que é amortização?'), EXPLANATION);
  assert.equal(answers.length, 0);
  assert.equal(harness.model.fastRequests.length, 4, 'só a boa foi guardada');
  harness.assertScriptDone();
});

test('explicação de termo: sem consentimento, nem a resposta guardada é usada', async () => {
  const harness = createAgentHarness({ narrator: async () => EXPLANATION });

  await harness.say(ana, 'o que é amortização?');

  const calls = harness.model.fastRequests.length;

  assert.notEqual(await harness.say(bia, 'o que é amortização?'), EXPLANATION);
  assert.equal(harness.model.fastRequests.length, calls);
});
