'use strict';

const { hasValidAccessSession, sessionTag } = require('../bot/user-data');
const { plainWords, withoutCourtesy } = require('../bot/everyday-phrases');
const { TOPICS } = require('./app-links');

// Como a pessoa chega ao painel a partir do WhatsApp: o endereço, o PIN para entrar e a dica de qual tela abrir.
//
// O PIN só sai quando a própria pessoa escreve o pedido na conversa dela. Um áudio, um pedido no meio de outros ou a IA
// recebem o endereço e o aviso de como pedir o PIN. Ele nunca vai no endereço, na memória, no log nem para a IA.
const MAX_LENGTH = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const TOPIC_DAYS = 7;
const MAX_PEOPLE = 5000;

const APP_NAME = '(?:aplicativo|app|painel|dashboard|site|plataforma)(?: web| novo)?(?: d[oe] salvamoney| salvamoney)?';
const APP = `(?:(?:o|a|no|na|do|da|ao|pelo|meu|seu|esse|nesse) )*${APP_NAME}`;
const BROWSER = '(?:(?:n?o|pelo|em um|num) )?(?:computador|navegador|pc|notebook|celular)';
const ACCOUNT = '(?:na |a )?(?:minha )?conta';
const PIN_USE = `(?:de (?:acesso|login|entrada)|para (?:entrar|acessar|logar|abrir)(?: ${APP}| ${ACCOUNT})?|(?:do|no|para o) ${APP_NAME})`;
const ASK = '(?:(?:qual|quais|cade|ver|saber|mostrar?|mand[ae]r?|envi[ae]r?|pass[ae]r?|ger[ae]r?|cri[ae]r?|pedir|pegar|solicit[ae]r?|quero|queria|preciso|esqueci|perdi|nao recebi|' +
  '(?:me|pode me|poderia me|consegue me) (?:pass[ae]r?|mand[ae]r?|mostr[ae]r?|envi[ae]r?|ger[ae]r?|da|dar|diz|fala)|como (?:pego|consigo|peco|gero|vejo)|onde (?:pego|vejo|esta|fica))(?: (?:de|do|e|eh|um|uma))* )?';
const MINE = '(?:(?:o|a|um|uma|meu|minha|seu) )*';
const PIN = new RegExp(`^${ASK}(?:${MINE}pin|(?:${MINE}|(?:(?:o|um|meu|outro|novo) )*)(?:pin|senha|codigo) ${PIN_USE})(?: para mim| agora)?$`);
const WISH = '(?:(?:eu )?(?:quero|queria|preciso|gostaria de|posso|vou|consigo|nao (?:consigo|estou conseguindo)|da para|me ajuda a|como(?: (?:eu|faco para|que eu|posso|que))*) )?';
const ENTER = new RegExp(`^${WISH}(?:entr(?:ar|o)|acess(?:ar|o)|log(?:ar|o)|(?:fazer )?login)(?: em)? (?:${APP}|${ACCOUNT}|(?:n?o )?salvamoney)(?: (?:pelo|no) ${APP_NAME}| ${BROWSER})?$`);
const SHOW = '(?:(?:me )?(?:abr(?:ir|e|a|o)|ver|vejo|mostr[ae]r?|mand[ae]r?|envi[ae]r?|pass[ae]r?|acompanh(?:ar|o)|consult(?:ar|o)|analis(?:ar|o)|resolver|gerenciar|acessar|visualizar|usar)|da para (?:abrir|acessar|ver)|quero(?: (?:abrir|acessar|acompanhar|consultar|ver|visualizar|usar|um|uma|o))?|queria(?: (?:abrir|ver))?|qual(?: e)?|cade|onde (?:fica|esta|vejo|abro|acho)|como (?:abro|vejo|uso|acompanho)|tem(?: algum| um)?|existe(?: algum| um)?)';
const IN_BROWSER = '(?:no|pelo|em um|num) (?:computador|navegador|pc|notebook)';
const OPEN = new RegExp(`^(?:(?:${SHOW} )?(?:(?:o |um )?(?:link|endereco|url) (?:do|da|de|para o|para) )?${APP}|(?:${SHOW} )?(?:isso |tudo )?${IN_BROWSER})$`);
// Uma palavra solta: com uma pergunta em aberto, ela é a resposta.
const BARE = new RegExp(`^(?:(?:(?:o|meu|seu) )?${APP_NAME}|${IN_BROWSER})$`);
const CLOSE = new RegExp(`^(?:(?:quero |como )?(?:sair|saio)|fech[ae]r?|encerr[ae]r?|cancel[ae]r?) (?:d?o |d?o meu |meu )?(?:link do )?${APP_NAME}$`);
const THING = '(?:(?:o|a|os|as|meu|minha|meus|minhas|um|uma) )*';
const AT = `(?:n?o|pelo|em|d?o)(?: meu)? (?:${APP_NAME}|computador|navegador|pc|notebook)`;
const ABOUT = Object.entries(TOPICS).map(([topic, { words }]) => [topic, new RegExp(`^(?:${SHOW} )?${THING}${words} ${AT}$`)]);
// O bot não desenha gráfico no WhatsApp: quem pede um quer o painel, mesmo sem dizer o nome dele.
const CHART = new RegExp(`^(?:${SHOW} )?${THING}${TOPICS.charts.words}$`);

// Os comandos do motor de regras em que o painel mostra mais do que cabe em uma mensagem.
const RICH_COMMANDS = [
  ['simulator', /^(?:simular compra|posso comprar|da para comprar|cabe (?:uma?|comprar)) /],
  ['installments', /^(?:minhas )?(?:parcelas|parcelamentos)\b/],
  ['goals', /^(?:minhas )?metas$/],
  ['charts', /^(?:compar\w+ |gastos por categoria|onde (?:eu )?(?:mais )?gast|onde posso economizar)/],
  ['expenses', /^(?:resumo|(?:meus |ver |listar )?(?:ultimos )?gastos|extrato)\b/],
];

// O que a pessoa quer: { kind: 'pin' | 'enter' | 'open' | 'close' | 'topic', bare, topic }, ou null. Só frases inteiras:
// "gastei 30 no app" e "pin de amizade" não são pedidos do painel.
function readAccess(text) {
  const typed = withoutCourtesy(String(text || '').trim());

  if (!typed || typed.length > MAX_LENGTH || typed.includes('\n')) {
    return null;
  }

  const plain = plainWords(typed);

  if (PIN.test(plain)) return { kind: 'pin' };
  if (ENTER.test(plain)) return { kind: 'enter' };
  if (CLOSE.test(plain)) return { kind: 'close' };
  if (OPEN.test(plain)) return { bare: BARE.test(plain), kind: 'open' };

  const [topic] = ABOUT.find(([, pattern]) => pattern.test(plain)) || (CHART.test(plain) ? ['charts'] : []);

  return topic ? { kind: 'topic', topic } : null;
}

const richTopic = (command) => (RICH_COMMANDS.find(([, pattern]) => pattern.test(plainWords(command))) || [null])[0];

// `closeOld` cancela o link do painel antigo, o que abria sem PIN.
function createAppAccess({ closeOld = async () => {}, devicePairing, deviceSessions, links, nameOf = async () => '', now = () => new Date() }) {
  // Quando cada pessoa recebeu a última dica: { at, topics: { [assunto]: quando } }. Fica só na memória do processo.
  const hinted = new Map();

  const isOwner = (session) => hasValidAccessSession(session);
  const isConnected = async (session) => (await deviceSessions.list(sessionTag(session))).length > 0;
  const howToEnter = (isIn) => (isIn ? 'Se ele pedir para entrar, mande *PIN* aqui.' : 'Para entrar, escreva *PIN* aqui que eu te mando um, na hora.');

  // O PIN com tudo o que a pessoa precisa para usar. `about` é a frase do que ela queria abrir.
  async function pinText(phone, session, { about = '', url = links.to('home') } = {}) {
    const { error, pin } = await devicePairing.issuePin(phone, session);

    if (error === 'no_account') {
      return 'O painel usa a mesma conta do WhatsApp, e este número ainda não tem uma. Para criar a sua, responda *criar conta*. Depois é só pedir o *PIN*.';
    }

    if (error) {
      return [
        'Seu último PIN saiu há menos de um minuto. Se você ainda não usou, ele continua valendo. Para outro, espere um minuto e peça de novo.',
        ...(url ? ['', `O painel: ${url}`] : []),
      ].join('\n');
    }

    const name = await nameOf(session);
    const opening = `${name ? `${name}, aqui` : 'Aqui'} está seu PIN para acessar o SalvaMoney:`;

    return [
      ...(about ? [`${about}.`, ''] : []),
      opening,
      '',
      `🔑 ${pin}`,
      '',
      ...(url ? ['Acesse:', url, '', 'Informe seu número de WhatsApp e esse PIN.'] : ['Digite seu número de WhatsApp e esse PIN no painel oficial.']),
      '',
      'Ele vale por 5 minutos e só pode ser usado uma vez. Não passe para ninguém, nem para amigos.',
    ].join('\n');
  }

  // `direct`: a pessoa escreveu isto agora, sozinha, na conversa dela. `channel`: por onde ela falou. `isWaiting`: o bot
  // fez uma pergunta, e uma palavra solta ("site") pode ser a resposta. Devolve null quando o assunto não é o painel.
  async function process(phone, session, text, { channel = 'whatsapp', direct = false, isWaiting = false } = {}) {
    const asked = readAccess(text);

    if (!asked || (asked.bare && isWaiting && direct)) {
      return null;
    }

    const { kind, topic } = asked;
    const isPin = kind === 'pin';

    // Dentro do painel, a pessoa já entrou: o PIN serve para outro aparelho, e só sai no WhatsApp.
    if (channel !== 'whatsapp') {
      return isPin || kind === 'enter' ? 'Peça o PIN na conversa privada com o SalvaMoney no WhatsApp.' : null;
    }

    if (!isOwner(session)) {
      return direct && isPin ? await pinText(phone, session) : null;
    }

    if (isPin && direct) {
      return await pinText(phone, session);
    }

    if (!links.isOn) {
      return isPin ? 'Por segurança, o PIN só sai quando você escreve *PIN* aqui na conversa.' : null;
    }

    if (kind === 'close') {
      await closeOld(session);

      return await devicePairing.process(phone, session, 'meus aparelhos');
    }

    if (isPin || kind === 'enter') {
      return direct ? await pinText(phone, session) : [`O painel do SalvaMoney é este: ${links.to('home')}`, '', howToEnter(false)].join('\n');
    }

    const { command, screen = 'home', text: about } = TOPICS[topic] || {};
    const url = links.to(screen);

    if (topic && command) {
      return [
        `O painel ainda não tem uma tela só para isso. Por aqui eu te mostro: envie *${command}*.`,
        '', `O resto está em ${url}`,
      ].join('\n');
    }

    // Quem nunca entrou vai precisar do PIN de qualquer jeito: já segue junto.
    const isIn = await isConnected(session);

    if (direct && !isIn) {
      return await pinText(phone, session, { about, url });
    }

    return [`${about || '📊 Seu painel'}:`, url, '', howToEnter(isIn)].join('\n');
  }

  // A dica de abrir o painel, para juntar a uma resposta com números. No máximo uma por dia, e o mesmo assunto só volta
  // depois de uma semana: quem usa o WhatsApp não pode receber propaganda do painel a cada mensagem.
  async function suggest(session, topic, reply) {
    const { screen, text } = TOPICS[topic] || {};

    if (!links.isOn || !screen || !isOwner(session) || !/R\$/.test(reply) || /https?:\/\//.test(reply)) {
      return '';
    }

    const tag = sessionTag(session);
    const at = now().getTime();
    const before = hinted.get(tag) || { at: -Infinity, topics: {} };

    if (at - before.at < DAY_MS || at - (before.topics[topic] ?? -Infinity) < TOPIC_DAYS * DAY_MS) {
      return '';
    }

    hinted.delete(tag);
    hinted.set(tag, { at, topics: { ...before.topics, [topic]: at } });

    if (hinted.size > MAX_PEOPLE) {
      hinted.delete(hinted.keys().next().value);
    }

    return `📊 ${text}: ${links.to(screen)}${await isConnected(session) ? '' : '\nPara entrar, mande *PIN* aqui.'}`;
  }

  return { process, suggest };
}

module.exports = { createAppAccess, readAccess, richTopic };
