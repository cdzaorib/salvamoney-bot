'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomInt } = require('node:crypto');
const { narratable } = require('../src/agent/agent');
const { redactText, sanitizeChatMessages } = require('../src/ai/privacy');
const { redactSecrets } = require('../src/ai/secret-filter');
const { newCode, newToken } = require('../src/platform/secrets');
const { ALPHABET } = require('../src/social/friend-pin');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { createAgentHarness, everythingSent, say } = require('./helpers/agent-harness');

const { ana } = USERS;
const digits = (size) => Array.from({ length: size }, () => randomInt(10)).join('');

function friendCode() {
  const code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

  return /\d/.test(code) && /[A-Z]/.test(code) ? code : friendCode();
}

test('segredos: PIN de acesso, PIN de amizade, código de aparelho, chave, token e link saem do texto, de qualquer jeito que apareçam', () => {
  // Sorteados a cada rodada: a regra vale para o formato, não para um exemplo.
  for (let round = 0; round < 200; round += 1) {
    const [pin, code, friend, token] = [digits(8), newCode(), friendCode(), newToken()];
    const [left, right] = [pin.slice(0, 4), pin.slice(4)];
    const phrases = [
      [pin, [pin]],
      [`meu PIN é ${pin}`, [pin]],
      [`digitei ${pin} e o painel não abriu`, [pin]],
      [`🔐 Seu PIN para entrar no painel:\n\n*${left} ${right}*\n\nVale por 5 minutos e só uma vez.`, [pin, left, right]],
      [`o pin ${left}-${right} venceu`, [left, right]],
      [pin.split('').join(' '), [pin.split('').join(' ')]],
      [`APP-${code}`, [code]],
      [`Quero entrar no aplicativo do SalvaMoney. Código APP-${code}`, [code]],
      [`app ${code.slice(0, 3)} ${code.slice(3)} não funcionou`, [code.slice(0, 3) + ' ' + code.slice(3)]],
      [`o código é ${code}`, [code]],
      [`https://wa.me/5511900000000?text=C%C3%B3digo%20APP-${code}`, [code, '5511900000000']],
      [`SM-${friend}`, [friend]],
      [`adiciona sm ${friend.toLowerCase()} pra mim`, [friend.toLowerCase()]],
      [`meu pin de amizade é ${friend}`, [friend]],
      [friend, [friend]],
      [`smk_${token}`, [token]],
      [`achei isso: ${token}`, [token]],
      [`https://painel.example/painel#${token}`, [token]],
      [`https://painel.example/banco/conectar#${token} não abre`, [token]],
    ];

    for (const [text, secrets] of phrases) {
      const { text: clean } = redactText(text);

      secrets.forEach((secret) => assert.ok(!clean.includes(secret), `vazou em: ${text} → ${clean}`));
    }
  }
});

test('segredos: senha, código de cartão, chave de provedor e chave Pix também saem', () => {
  for (const [text, secret] of [
    ['minha senha é gato#24', 'gato#24'],
    ['senha do banco: Abacate9', 'Abacate9'],
    ['cvv 123', '123'],
    ['cvv é 1884', '1884'],
    ['o cvv do cartão é 188', '188'],
    ['o código de segurança do cartão é 987', '987'],
    ['gsk_abcdefghijklmnop1234', 'abcdefghijklmnop'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl', 'eyJzdWIiOiIxIn0'],
    ['https://site.example/entrar?token=abc123&x=1', 'abc123'],
    ['minha chave pix é 123e4567-e89b-12d3-a456-426614174000', '426614174000'],
  ]) {
    assert.ok(!redactText(text).text.includes(secret), text);
  }
});

test('segredos: valores, datas, períodos e palavras parecidas continuam no texto', () => {
  for (const text of [
    'gastei 1500 no mercado', 'ganho entre 2500 3000 por mês', 'R$ 12345678', 'um prédio de 12345678 reais', 'R$ 1.234.567,89', '150000',
    'compara 2025 2026', '2025 2026', 'de 25/09/2026 a 30/09/2026', 'a data de hoje é 2026-09-25', 'parcela 3 de 10',
    'troquei a senha do cartão e gastei 1500', 'O PIN chegou e eu paguei 30 no app', 'o código do produto não chegou', 'gasto2', 'smartphone por 1500', 'iPhone15ProMax256GB',
    'https://loja.example/celular-samsung-galaxy-a15-128gb/p/MLB12', 'paguei 10 20 30 40',
    // O telefone de quem corre perigo fica inteiro na conversa guardada, que a pessoa relê no aplicativo.
    'O CVV conversa de graça pelo telefone 188.', 'CVV: 188, a qualquer hora', 'SAMU 192',
  ]) {
    assert.equal(redactSecrets(text), text);
  }
});

test('segredos: o resultado de uma ferramenta passa pela mesma limpeza, e um texto com PIN nunca vai para reescrita', () => {
  const token = newToken();
  const [message] = sanitizeChatMessages([{ content: JSON.stringify({ resposta: `Abra https://painel.example/painel#${token}`, total: 12345678 }), name: 'consultar', role: 'tool', toolCallId: 'a' }]);

  assert.deepEqual(JSON.parse(message.content), { resposta: 'Abra https://painel.example/painel#[oculto]', total: 12345678 });
  assert.equal(narratable('Seu PIN de acesso é *4821 3097*. Ele vale por 5 minutos.'), false);
  assert.equal(narratable('Seu PIN de amizade é *SM-7K4P9X*.'), false);
  assert.equal(narratable('Anotei 45 no mercado.'), true);
});

test('segredos: no bot inteiro, nada do que abre a conta chega ao provedor nem à conversa guardada', async () => {
  const harness = createAgentHarness({
    config: { panelUrl: 'https://painel.example' },
    narrator: async () => 'O mesmo recado, com outras palavras.',
    script: Array.from({ length: 12 }, () => say('Entendi. Não mande senha nem código por aqui.')),
  });
  const { devicePairing } = harness.service.platform;
  const pairing = await devicePairing.start({ device: 'iPhone' });
  const seen = [];
  const talk = async (text) => seen.push(await harness.say(ana, text));

  // O que o servidor responde sozinho: os segredos estão no texto que a pessoa recebe, e só nele.
  await talk('meu PIN de amizade');
  await talk('meu painel');
  await talk('regenerar PIN de amizade');
  await talk('sim');
  await talk(`Quero entrar no aplicativo do SalvaMoney. Código ${pairing.code}`);
  await talk('sim');

  const { token } = await devicePairing.claim(pairing);
  const shown = seen.join('\n');
  const secrets = [
    ...[...shown.matchAll(/SM-([A-Z\d]{6})/g)].map(([, code]) => code),
    ...[...shown.matchAll(/\/painel#([\w-]{43})/g)].map(([, link]) => link),
    pairing.code.slice(4), pairing.secret, token,
  ];

  assert.ok(new Set(secrets).size >= 6, 'os PINs, o link, o código e a sessão apareceram de verdade neste teste');

  // O que a pessoa cola por engano no meio da conversa.
  await talk('meu pin 48213097 não abriu o site');
  await talk('4821 3097');
  await talk('to com medo, passei o código 654321 pra um cara que ligou');
  await talk('to perdido, a SM-7K4P9X que me passaram não funciona');
  await talk('olha a chave smk_' + newToken());
  await talk('minha senha do banco é gato#24, guarda aí');
  await harness.service.memory.addItem(ana.tag, { citacao: 'minha senha do banco é gato#24', said: 'minha senha do banco é gato#24, guarda aí', texto: 'a senha do banco é gato#24', tipo: 'fato' });
  // A resposta que mostra um PIN de acesso, se ela um dia passar pela conversa guardada.
  await harness.service.memory.record(ana.tag, 'PIN', '🔐 Seu PIN para entrar no painel:\n\n*7391 5520*\n\nVale por 5 minutos.');
  await talk('to meio perdido com grana');

  const sent = everythingSent(harness.model);
  const kept = JSON.stringify(harness.userValue(ana, 'memoria'));

  for (const secret of [...secrets, '48213097', '4821', '3097', '654321', '7K4P9X', 'smk_', '7391', '5520', 'gato#24']) {
    assert.ok(!sent.includes(secret), `chegou ao provedor: ${secret}`);
    assert.ok(!kept.includes(secret), `ficou na conversa guardada: ${secret}`);
  }

  // Prova de que as mensagens passaram mesmo pela IA, já sem o segredo.
  assert.match(sent, /meu pin \[numero\] não abriu o site/);
  assert.match(sent, /passei o código \[tag\] pra um cara/);
  assert.match(sent, /olha a chave \[chave\]/);
  assert.match(kept, /"texto":"a senha do banco é \[senha\]"/);
  assert.match(kept, /to meio perdido com grana/);
});

test('segredos: com a IA que conversa desligada, a chamada antiga à Groq também não leva segredo, contato nem documento', async () => {
  const sent = [];
  const harness = createHarness({
    configOverrides: { groqApiKey: 'chave-de-teste' },
    // Com os amigos ligados, quem responde a mensagem com o PIN de amizade são as regras. Desligados, ela segue.
    features: { ...ALL_FEATURES, conversationalAi: false, friends: false },
    groq: {
      chamarIA: async (messages) => {
        sent.push(JSON.stringify(messages));

        return '{"intent":"unknown","confidence":0.1}';
      },
    },
    seed: baseSeed(),
  });
  const key = `smk_${newToken()}`;
  const typed = {
    'a chave é [chave], serve?': `a chave é ${key}, serve?`,
    'esse é o pin da amiga [pin de amizade]': 'esse é o pin da amiga SM-K2W7ST',
    'guarda pra mim: a senha do banco é [senha]': 'guarda pra mim: a senha do banco é gato#24',
    'meu cpf é [documento] e o zap [numero]': 'meu cpf é 123.456.789-09 e o zap 11 92222-2222',
    'meu pin de acesso é [numero]': 'meu pin de acesso é 4821 7730',
    'minha tag é a [tag] mesmo, confere?': `minha tag é a ${ana.tag} mesmo, confere?`,
  };

  for (const text of Object.values(typed)) {
    await harness.say(ana, text);
  }

  const everything = sent.join('\n');

  // As mensagens passaram mesmo por este caminho, cada uma já sem o que não pode sair.
  for (const [cleaned, text] of Object.entries(typed)) {
    assert.ok(everything.includes(cleaned), `não chegou limpa: ${cleaned}`);
    assert.ok(!everything.includes(text), `chegou inteira: ${text}`);
  }

  for (const secret of [key, 'K2W7ST', 'gato#24', '123.456.789-09', '92222-2222', '4821', '7730', ana.tag]) {
    assert.ok(!everything.includes(secret), `chegou ao provedor: ${secret}`);
  }
});
