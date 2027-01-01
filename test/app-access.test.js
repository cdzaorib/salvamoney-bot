'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { redactText } = require('../src/ai/privacy');
const { featureWarnings } = require('../src/config');
const { readAccess, richTopic } = require('../src/platform/app-access');
const { SCREENS, TOPICS, appWebUrl, createAppLinks } = require('../src/platform/app-links');
const { createSafeLog } = require('../src/safe-log');
const { AGENT_FEATURES, call: useTool, createAgentHarness, everythingSent, say: modelSays } = require('./helpers/agent-harness');
const { withApi } = require('./helpers/api-harness');
const { USERS, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const { ana, carlos } = USERS;
const WEB = 'https://painel.example';
const WITH_APP = { harness: { configOverrides: { appWebUrl: WEB } } };
const PIN = /(?<!\d)\d{8}(?!\d)/;
const pinIn = (text) => text.match(PIN)[0];
const enterWith = (pin, phone = ana.phone) => ({ body: { device: 'Navegador', phone, pin } });
const later = (clock, ms) => { clock.now = new Date(+clock.now + ms); };

test('painel: as frases de quem quer o PIN, entrar, abrir ou ver um assunto são entendidas, e as parecidas não', () => {
  const kindOf = (text) => { const { kind = null, topic } = readAccess(text) || {}; return topic ? `${kind}:${topic}` : kind; };
  const phrases = {
    close: ['fechar painel', 'sair do aplicativo', 'cancelar painel'],
    enter: [
      'Quero entrar no aplicativo', 'Acessar minha conta', 'quero acessar minha conta pelo computador', 'como faço pra entrar no app?', 'não consigo entrar no painel',
      'fazer login no site', 'quero entrar no SalvaMoney',
    ],
    open: ['Abrir meu painel', 'painel', 'me manda o link do painel', 'site', 'qual o link do aplicativo?', 'onde fica o painel?', 'tem aplicativo?'],
    pin: [
      'PIN', 'meu pin', 'Qual o meu PIN de acesso?', 'me passa um pin', 'gera um pin pra mim', 'Oi, me manda o pin de acesso por favor', 'qual a senha do site?', 'código de acesso',
      'pin pra entrar no painel', 'não recebi o pin', 'quero outro pin de acesso', 'PIN DE LOGIN',
    ],
    'topic:charts': ['quero ver um gráfico', 'me mostra um gráfico de gastos'],
    'topic:expenses': ['ver meus gastos no painel', 'gastos detalhados no painel', 'ver meus gastos no computador'],
    'topic:friends': ['ver amigos no painel'],
    'topic:goals': ['acompanhar metas no app'],
    'topic:installments': ['ver parcelas no aplicativo'],
    'topic:pending': ['resolver pendências no painel'],
  };

  for (const [expected, texts] of Object.entries(phrases)) {
    texts.forEach((text) => assert.equal(kindOf(text), expected, text));
  }

  for (const text of [
    'PIN de amizade', 'qual meu pin de amizade', 'trocar meu pin', 'novo pin', 'pin do cartão', 'senha do banco', 'gastei 30 no app', 'paguei 20 no aplicativo', 'aplicativo 19,90', 'site 200',
    'entrar', 'sair da conta', 'meu código', 'conectar banco', 'quero entrar na academia', 'entrar na minha conta do banco', 'meus gastos', 'minhas metas', 'quanto gastei no aplicativo?',
    'Quero entrar no aplicativo do SalvaMoney. Código APP-123456', 'pin 12345678', 'comprei um site por 300', 'salvamoney', 'oi',
  ]) {
    assert.equal(readAccess(text), null, text);
  }

  assert.deepEqual(['resumo', 'minhas metas', 'minhas parcelas', 'posso comprar 600 em 2x?', 'comparar meses', 'gastei 30'].map(richTopic),
    ['expenses', 'goals', 'installments', 'simulator', 'charts', null]);
});

test('painel: o endereço vem só de APP_WEB_URL, e um valor quebrado desliga os links em vez de mandar a pessoa para o lugar errado', () => {
  assert.equal(appWebUrl('https://painel.example/'), WEB);
  assert.equal(appWebUrl(' https://marca.example/app/ '), 'https://marca.example/app');
  assert.equal(appWebUrl('http://localhost:8081'), 'http://localhost:8081');

  for (const wrong of ['', undefined, 'painel.example', 'http://painel.example', 'javascript:alert(1)', 'https://ana:senha@painel.example', 'https://painel.example/?pin=1', 'https://painel.example/#x']) {
    assert.equal(appWebUrl(wrong), '', String(wrong));
  }

  const links = createAppLinks({ baseUrl: 'https://marca.example/app/' });

  assert.deepEqual([links.to(), links.to('expenses'), links.to('naoExiste')], ['https://marca.example/app/', 'https://marca.example/app/gastos', '']);
  assert.deepEqual([createAppLinks({}).isOn, createAppLinks({}).to()], [false, '']);

  const warnings = (config, env = {}) => featureWarnings({ features: {}, ...config }, env).join('\n');

  assert.match(warnings({ appWebUrl: '' }, { APP_WEB_URL: 'painel.example' }), /APP_WEB_URL não é um endereço https/);
  assert.match(warnings({ appWebUrl: WEB }), /sem FEATURE_APP_API=true/);
  assert.match(warnings({ appWebUrl: WEB, features: { appApi: true }, http: { allowedOrigins: [] } }), /API_ALLOWED_ORIGINS/);
  assert.doesNotMatch(warnings({ appWebUrl: WEB, features: { appApi: true }, http: { allowedOrigins: [WEB] } }, { APP_WEB_URL: WEB }), /APP_WEB_URL/);
});

test('painel: só são usadas as telas que o site publicado tem, e cada uma existe no código dele', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const files = { '/': 'index', '/conta': 'conta', '/conversa': 'conversa', '/gastos': 'gastos' };

  for (const route of Object.values(SCREENS)) {
    assert.ok(files[route] && fs.existsSync(path.join(__dirname, '..', 'mobile', 'src', 'app', `${files[route]}.tsx`)), `a tela ${route} não existe no painel`);
  }

  for (const [topic, { command, screen, text }] of Object.entries(TOPICS)) {
    assert.ok(screen ? SCREENS[screen] && text : command, topic);
  }
});

test('login pelo WhatsApp: a mensagem tem nome, PIN, endereço, prazo e uso único, e o PIN não vai no endereço', async () => {
  await withApi(async ({ call, clock, say, takeSent }) => {
    const text = await say(ana, 'Qual o meu PIN de acesso?');
    const pin = pinIn(text);

    assert.equal(text, [
      'Ana, aqui está seu PIN para acessar o SalvaMoney:', '', `🔑 ${pin}`, '', 'Acesse:', `${WEB}/`, '', 'Informe seu número de WhatsApp e esse PIN.', '',
      'Ele vale por 5 minutos e só pode ser usado uma vez. Não passe para ninguém, nem para amigos.',
    ].join('\n'));
    assert.ok(text.match(/https?:\/\/\S+/g).every((link) => !link.includes(pin) && !/[?#]/.test(link)));

    // Pedir de novo em seguida não troca o PIN que a pessoa está digitando.
    const again = await say(ana, 'quero entrar no aplicativo');

    assert.doesNotMatch(again, PIN);
    assert.match(again, /espere um minuto[^]*https:\/\/painel\.example\//);

    const { json, status } = await call('/auth/pin', enterWith(pin));

    assert.equal(status, 200);
    assert.equal((await call('/me', { token: json.token })).json.user.name.split(' ')[0], 'Ana');
    // A pessoa fica sabendo que alguém entrou: se o PIN foi passado a um golpista, dá tempo de tirar.
    const [notice] = takeSent();

    assert.equal(notice.phone, ana.phone);
    assert.match(notice.message, /Entraram na sua conta[^]*Navegador · às \d\d:\d\d[^]*desconectar todos os aparelhos/);
    assert.ok(!notice.message.includes(pin) && !notice.message.includes(json.token));

    assert.equal((await call('/auth/pin', enterWith(pin))).status, 401, 'o mesmo PIN não entra duas vezes');
    later(clock, 61000);

    const expired = pinIn(await say(ana, 'pin'));

    later(clock, 300000);
    assert.equal((await call('/auth/pin', enterWith(expired))).status, 401, 'depois de 5 minutos não entra');

    const mine = pinIn(await say(ana, 'acessar minha conta'));

    assert.equal((await call('/auth/pin', enterWith(mine, carlos.phone))).status, 401, 'o PIN de uma pessoa não abre a conta de outra');
    assert.deepEqual(takeSent(), [], 'tentativa que falhou não manda mensagem a ninguém');

    await say(ana, 'desconectar todos os aparelhos');
    assert.equal((await call('/me', { token: json.token })).status, 401, 'sessão encerrada pelo WhatsApp para na hora');
  }, WITH_APP);
});

test('abrir o painel: quem nunca entrou já recebe o PIN junto; quem entrou recebe só o endereço da tela certa', async () => {
  await withApi(async ({ call, clock, say }) => {
    const first = await say(ana, 'Abrir meu painel');

    await call('/auth/pin', enterWith(pinIn(first)));
    later(clock, 61000);

    for (const [text, url] of [['abrir meu painel', `${WEB}/`], ['site', `${WEB}/`], ['quero ver no computador', `${WEB}/`], ['ver meus gastos no painel', `${WEB}/gastos`], ['ver minhas metas no painel', `${WEB}/`]]) {
      const reply = await say(ana, text);

      assert.doesNotMatch(reply, PIN, text);
      assert.deepEqual(reply.match(/https?:\/\/\S+/g), [url], text);
      assert.match(reply, /mande \*PIN\*/, text);
    }

    // O painel ainda não tem tela de amigos: o bot não inventa um endereço e mostra o caminho pela conversa.
    assert.match(await say(ana, 'ver amigos no painel'), /ainda não tem uma tela só para isso[^]*\*meus amigos\*/);
    assert.match(await say(ana, 'sair do painel'), /Aparelhos conectados[^]*Navegador[^]*desconectar aparelho 1/);
    assert.match(await say(ana, 'meu pin de amizade'), /Seu PIN de amizade é \*SM-/);
  }, WITH_APP);
});

test('PIN: não sai em áudio, no meio de outros pedidos nem dentro do aplicativo, e quem não tem conta é chamado a criar uma', async () => {
  await withApi(async ({ call, login, say, service }) => {
    const inApp = async (text) => await service.processarMensagem(ana.phone, text, null, { channel: 'app' });
    const spoken = async (text) => await service.processarMensagem(ana.phone, text, { type: 'audio' }, { nested: true });

    for (const text of ['pin', 'quero entrar no aplicativo']) {
      assert.match(await inApp(text), /conversa privada com o SalvaMoney no WhatsApp/);
      assert.match(await spoken(text), /escreva \*PIN\* aqui/);
      assert.doesNotMatch(await spoken(text), PIN);
    }

    assert.doesNotMatch(await say(ana, 'gastei 30 no mercado\npin'), PIN);

    const stranger = { phone: '5511955555555' };

    assert.match(await say(stranger, 'pin'), /\*criar conta\*/);
    assert.doesNotMatch(await say(stranger, 'quero entrar no aplicativo'), PIN);
    assert.equal((await call('/auth/pin', enterWith('12345678', stranger.phone))).status, 401);

    // O PIN nunca entra na conversa que o painel mostra e que a IA relê.
    const { token } = await login(ana);
    const pin = pinIn(await say(ana, 'pin'));

    assert.ok(!JSON.stringify((await call('/chat/messages', { token })).json).includes(pin));
  }, WITH_APP);
});

test('PIN: fica fora do banco, do log detalhado e de tudo o que vai para a IA', async () => {
  const harness = createAgentHarness({ config: { appWebUrl: WEB }, features: { ...AGENT_FEATURES, appApi: true }, script: [useTool('consultar', { assunto: 'panel' }), modelSays('Vou te mandar o endereço.'), modelSays('Oi!')] });
  const talk = async (text) => await harness.say(ana, text);
  const pin = pinIn(await talk('pin'));

  assert.ok(!JSON.stringify(harness.firebase.data).includes(pin), 'o banco guarda só o resumo do PIN');

  // A IA pede o painel: o endereço vai direto para a pessoa, sem PIN, e o modelo não vê o endereço.
  const reply = await talk('quero um lugar maior para olhar meus números, tem?');

  assert.match(reply, new RegExp(`${WEB}/`));
  assert.doesNotMatch(reply, PIN);
  await talk('e como você está hoje?');

  const sent = everythingSent(harness.model);

  assert.ok(harness.model.requests.length >= 3);
  assert.ok(!sent.includes(pin) && !sent.includes(WEB));
  assert.ok(!redactText(`Ana, aqui está seu PIN para acessar o SalvaMoney:\n\n🔑 ${pin}\n\nAcesse:`).text.includes(pin));

  for (const isDetailed of [true, false]) {
    for (const text of [pin, `🔑 ${pin}`, `pin ${pin.slice(0, 4)} ${pin.slice(4)}`]) {
      assert.ok(!createSafeLog(isDetailed).logText(text).replace(' ', '').includes(pin));
    }
  }
});

test('dica do painel: aparece junto de números, no máximo uma vez por dia, e nunca com pergunta em aberto', async () => {
  const harness = createHarness({ configOverrides: { appWebUrl: WEB } });
  const { clock, say, service } = harness;
  const links = (text) => text.match(/https?:\/\/\S+/g) || [];

  assert.deepEqual(links(await say(ana, 'gastei 50 no mercado')), [], 'anotar um gasto não leva propaganda do painel');

  const summary = await say(ana, 'resumo');

  assert.deepEqual(links(summary), [`${WEB}/gastos`]);
  assert.match(summary, /R\$ 50,00[^]*A lista completa[^]*mande \*PIN\*/);
  assert.deepEqual(links(await say(ana, 'resumo')), [], 'a mesma dica não se repete');
  await say(ana, 'comprei TV 1200 em 12x');
  assert.deepEqual(links(await say(ana, 'minhas parcelas')), [], 'outro assunto no mesmo dia também não');

  later(clock, 25 * 60 * 60 * 1000);
  assert.deepEqual(links(await service.processarMensagem(ana.phone, 'minhas parcelas', null, { channel: 'app' })), [], 'quem está no painel não precisa do link');
  assert.deepEqual(links(await say(ana, 'resumo')), [], 'o mesmo assunto só volta depois de uma semana');
  assert.deepEqual(links(await say(ana, 'minhas parcelas')), [`${WEB}/`]);

  later(clock, 8 * 24 * 60 * 60 * 1000);
  assert.deepEqual(links(await say(ana, 'resumo')), [`${WEB}/gastos`]);
  assert.deepEqual(links(await say(carlos, 'minhas metas')), [], 'sem números para mostrar, não há o que recomendar');
});

test('sem APP_WEB_URL nada muda: o PIN sai sem endereço e "painel" continua abrindo o painel de antes', async () => {
  await withApi(async ({ call, say }) => {
    const text = await say(ana, 'qual meu pin?');

    assert.doesNotMatch(text, /https?:/);
    assert.equal((await call('/auth/pin', enterWith(pinIn(text)))).status, 200);
    assert.match(await say(ana, 'painel'), /https:\/\/bot\.example\/painel#[\w-]{43}/);
    assert.match(await say(ana, 'fechar painel'), /não abre mais/);
  }, { harness: { configOverrides: { panelUrl: 'https://bot.example' }, seed: friendsSeed() } });
});
