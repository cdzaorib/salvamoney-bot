'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createFacts } = require('../src/agent/facts');
const { checkReply, correctionNote } = require('../src/agent/reply-guard');
const { hideLinks, madeUpLinks, namesIn } = require('../src/ai/link-guard');
const { rewriteWithAi } = require('../src/bot/reply-check');
const { call, consented, createAgentHarness, everythingSent, say } = require('./helpers/agent-harness');
const { USERS } = require('./helpers/assistant-harness');

// Em 01/01/2027 a IA mandou a pessoa entrar em um site com o nome do bot, que era de um estranho.
// Aqui o modelo inventa endereços de vários jeitos, e nenhum pode chegar à pessoa.

const ana = USERS.ana;
const FAKE = 'https://www.salvamoney.com.br/auth';
const PANEL = 'https://salvamoney.up.railway.app';

test('endereço inventado é barrado, com ou sem https, no meio da frase ou enfeitado', () => {
  [
    `acesse ${FAKE} e faça login`, 'é o www.salvamoney.com.br', 'entre em salvamoney.com.br.', 'o site é *salvamoney.app*', '[clique aqui](https://x.example/y)',
    'escreva para suporte@salvamoney.com.br', 'me chama no wa.me/5511999999999', 'bit.ly/salva', 'HTTPS://SALVAMONEY.COM.BR', 'painel-salvamoney.up.railway.app',
    'http://192.168.0.1/login', 'salvamoney.netlify.app/login',
    // O navegador abre o que vem depois do "@", e o começo do nome não diz de quem é o site.
    'https://gov.br@estranho.com/a', 'https://gov.br.estranho.com', 'cvv.org.br.estranho.com',
  ].forEach((reply) => assert.equal(madeUpLinks(reply).length, 1, reply));
});

test('o que não é endereço continua passando', () => {
  [
    'Você gastou R$ 1.200,50 por mês. Depois vemos.', 'foi no mercado.Depois vejo', 'de 10/12 a 15/12, R$ 1.000/mês', 'crédito e/ou débito', 'S.A. e p.ex. etc.',
    'mande o extrato.csv', 'Se precisar, ligue 188 ou entre em cvv.org.br.', 'consulte valoresareceber.bcb.gov.br', 'https://www.gov.br/receitafederal', '',
  ].forEach((reply) => assert.deepEqual(madeUpLinks(reply), [], reply));
});

test('um texto enorme não trava o bot', () => {
  const startedAt = Date.now();

  ['a', 'a.', 'a-', 'a@', `${'a'.repeat(60)}.`, 'www.', '1.2'].forEach((piece) => {
    const text = piece.repeat(Math.ceil(100000 / piece.length));

    madeUpLinks(text);
    hideLinks(text);
  });

  assert.ok(Date.now() - startedAt < 3000, `${Date.now() - startedAt} ms`);
});

test('nome de loja com ".com" só passa quando está nos dados, e nunca com o nome do bot', () => {
  const known = namesIn('Booking.com R$ 50,00 · salvamoney.com.br · https://loja.example.com/x');

  assert.deepEqual(madeUpLinks('No Booking.com foram R$ 50,00.', known), []);
  assert.deepEqual(madeUpLinks('No Booking.com foram R$ 50,00.'), ['Booking.com']);
  assert.deepEqual(madeUpLinks('Entre em https://booking.com/login', known), ['https://booking.com/login'], 'o nome conhecido não libera uma página');
  assert.deepEqual(madeUpLinks('Entre em salvamoney.com.br', known), ['salvamoney.com.br'], 'nem quando a pessoa citou antes');
});

test('a conferência explica o que fazer, e um site citado antes pela própria IA não confirma nada', () => {
  const facts = createFacts();

  facts.addText('veja em loja.com', { written: true });
  facts.addData({ itens: [{ descricao: 'Booking.com', valor: 50 }] });

  const kinds = (reply) => checkReply(reply, { facts, year: 2027 }).problems.map(({ kind }) => kind);

  assert.deepEqual(kinds('Foi no Booking.com.'), []);
  assert.deepEqual(kinds('Veja em loja.com.'), ['endereco']);
  assert.match(correctionNote(checkReply(`Entre em ${FAKE}`, { facts, year: 2027 }).problems), /assunto panel/);
});

test('o que o modelo relê da conversa vai sem link', () => {
  assert.equal(hideLinks(`📊 Seu painel\n${PANEL}/painel#segredo\n\nVale por 2 horas.`), '📊 Seu painel\n[link]\n\nVale por 2 horas.');
  assert.equal(hideLinks('Entre em *salvamoney.com.br*.'), 'Entre em *[link]*.');
  assert.equal(hideLinks('Booking.com: R$ 50,00. CVV: cvv.org.br'), 'Booking.com: R$ 50,00. CVV: cvv.org.br');
  assert.equal(hideLinks(null), '');
});

test('conversa: a IA inventa um site, o servidor recusa, e a pessoa recebe o link de verdade', async () => {
  const harness = createAgentHarness({
    config: { panelUrl: PANEL },
    script: [say(`Claro! Acesse ${FAKE} e entre com a sua conta.`), call('consultar', { assunto: 'panel' }), say('Aqui está o seu link.')],
    seed: consented(),
  });
  const reply = await harness.say(ana, 'como eu faço pra entrar e mexer nisso com calma numa tela maior');

  assert.doesNotMatch(reply, /salvamoney\.com/);
  assert.match(reply, /^Aqui está o seu link\.\n\n[^]*https:\/\/salvamoney\.up\.railway\.app\/painel#[\w-]{43}\n/);
  assert.doesNotMatch(everythingSent(harness.model), /railway\.app|painel#/, 'o modelo não vê o endereço nem o código do link');
});

test('conversa: se a IA insistir no site inventado, nada do texto dela chega à pessoa', async () => {
  const harness = createAgentHarness({ script: [say(`Acesse ${FAKE}.`), say('Então tente salvamoney.com.br/entrar.')], seed: consented() });

  assert.doesNotMatch(await harness.say(ana, 'como eu faço pra entrar e mexer nisso com calma numa tela maior'), /salvamoney\.com|\/auth|\/entrar/);
  assert.equal(harness.model.requests.length, 2);
});

test('conversa: um site inventado que já ficou guardado não volta para o modelo', async () => {
  const seed = consented();

  seed.grupos.SALVAMONEY.usuarios[111111].memoria = {
    conversa: { mensagens: [{ em: '2026-09-16T11:00:00.000Z', n: 1, p: 'u', t: 'como entro?' }, { em: '2026-09-16T11:00:01.000Z', n: 2, p: 'a', t: `Acesse ${FAKE}.` }] },
    resumo: { atualizadoEm: '2026-09-16T11:00:01.000Z', texto: `O assistente passou o site ${FAKE}.` },
  };

  const harness = createAgentHarness({ script: [say('Me conta o que você quer ver.')], seed });

  await harness.say(ana, 'não consegui mexer naquilo que você falou');
  assert.match(everythingSent(harness.model), /Acesse \[link\]/, 'a conversa guardada foi relida');
  assert.match(everythingSent(harness.model), /passou o site \[link\]/, 'e o resumo também');
  assert.doesNotMatch(everythingSent(harness.model), /salvamoney\.com/);
});

test('resumos e conselhos reescritos pela IA: com um site inventado, vai o texto pronto do servidor', async () => {
  const rewrite = (reply, options = {}) => rewriteWithAi({ generateText: async () => reply }, { data: { maior: 'Booking.com', total: 50 }, fallback: 'texto pronto', messages: [], task: 'monthly_summary', ...options });

  assert.equal(await rewrite(`Você gastou R$ 50,00. Veja mais em ${FAKE}.`), 'texto pronto');
  assert.equal(await rewrite('Você gastou R$ 50,00 no Booking.com.'), 'Você gastou R$ 50,00 no Booking.com.');
  assert.equal(await rewrite('Você gastou R$ 50,00. Veja em salvamoney.com.br.', { said: 'salvamoney.com.br é seu?' }), 'texto pronto');
});
