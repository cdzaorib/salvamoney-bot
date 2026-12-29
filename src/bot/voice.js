'use strict';

const { getContext } = require('../ai/request-context');
const { formatDateBr, formatMoney, normalizedCommand } = require('./finance-utils');

// O que a pessoa pediu sobre a forma das respostas: sem emojis e, se quiser, um tratamento mais
// formal ou mais descontraído. Isso segue para a IA como informação sobre ela, e é a IA que escreve.
// Não existem frases por tom: os textos deste arquivo são os avisos mínimos do servidor, iguais para
// todo mundo, usados quando a resposta não é escrita pela IA.
const NODE = 'preferencias/estilo';
const ASKED = ['formal', 'leve'];
const MAX_PEOPLE = 5000;

const ALL_EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]+/gu;

const START = { asked: null, emoji: true, turn: 0 };

// O que já estava guardado continua valendo: só o tom que a própria pessoa pediu (`fixo`).
function fromSaved(saved) {
  return { ...START, asked: saved?.fixo === true && ASKED.includes(saved.tom) ? saved.tom : null, emoji: saved?.emoji !== false };
}

// ─── TEXTOS MÍNIMOS DO SERVIDOR ───────────────────────────
const HELLO_WORD = /^(bom dia|boa tarde|boa noite)\b/;
const HOW_ARE_YOU = /\b(?:tudo (?:bem|bom|certo|joia|tranquilo)|td (?:bem|bom|certo)|como vai|como (?:voce|vc) (?:esta|ta)|beleza|blz)\b/;

function greeting({ name = '', text = '' } = {}) {
  const plain = normalizedCommand(text);
  const [, partOfDay] = plain.match(HELLO_WORD) || [];
  const hello = partOfDay ? `${partOfDay[0].toUpperCase()}${partOfDay.slice(1)}` : 'Oi';

  return [
    `${hello}${name ? `, ${name}` : ''}! 👋${HOW_ARE_YOU.test(plain) ? ' Tudo certo por aqui.' : ''}`,
    'É só me contar um gasto ou perguntar o que quiser, como *quanto posso gastar?*',
    'Para ver tudo o que eu faço: *ajuda*',
  ].join('\n');
}

const thanks = () => 'Por nada! Quando precisar, é só escrever.';

// Diz o que o bot é: um programa. Nunca se apresenta como uma pessoa.
function whoAmI() {
  return [
    'Sou o SalvaMoney, seu assistente de finanças aqui no WhatsApp. 🤖 Sou um programa, não uma pessoa.',
    'Pode escrever do seu jeito: me conte um gasto ou pergunte *quanto posso gastar?*',
  ].join('\n');
}

// "Tô feliz", "tô cansado": uma linha, sem transformar a conversa em outra coisa.
function mood({ back = false, good = false } = {}) {
  if (back) {
    return 'Tudo certo por aqui também. Precisando de mim, é só chamar.';
  }

  return good
    ? 'Que bom! Precisando de mim, é só chamar.'
    : 'Sinto muito. Se tiver a ver com dinheiro, me conte que a gente olha junto. Um bom começo: *quanto posso gastar?*';
}

const laugh = () => 'Quando quiser, pergunte *quanto posso gastar?*';
const fine = () => 'Combinado. Quando quiser, é só escrever.';

function unknown() {
  return [
    '🤔 Não entendi essa. Pode dizer de outro jeito?',
    'Por exemplo: _gastei 50 no almoço_ ou _quanto posso gastar?_',
    '',
    'Para ver tudo o que eu faço: *ajuda*',
  ].join('\n');
}

// A confirmação de um gasto: o que foi, quanto e onde entrou.
function expenseSaved(style, { card = '', category, date = '', desc, extra = '', isCard = false, value }) {
  const isFirstTimes = (style?.turn || 0) < 2;

  return [
    `✅ Anotei: *${desc}* — ${formatMoney(value)} (${category})`,
    ...(date ? [`📅 Data: ${formatDateBr(date)}`] : []),
    ...(isCard ? [`💳 No cartão${card ? ` ${card}` : ''}`] : []),
    ...(category === 'Outros' ? ['Não achei uma categoria melhor. Para mudar, responda assim: _isso é lazer_'] : []),
    // Quem já usa não precisa ler a mesma dica a cada gasto.
    ...(isFirstTimes ? [...(extra ? ['', extra] : []), '', 'Se eu errei alguma coisa: _apagar último_'] : []),
  ].join('\n');
}

// O que a IA precisa saber sobre o que a pessoa pediu. O jeito de escrever, quem acompanha é a própria IA.
function promptStyle(style) {
  return [
    ...(style?.asked === 'formal' ? ['A pessoa pediu um tratamento mais formal.'] : []),
    ...(style?.asked === 'leve' ? ['A pessoa pediu um tratamento mais descontraído.'] : []),
    ...(style?.emoji === false ? ['Não use emojis.'] : []),
  ].join(' ');
}

function withoutEmoji(text) {
  return String(text).replace(ALL_EMOJI, '').replace(/[ \t]+\n/g, '\n').replace(/^[ \t]+/gm, (space) => (space.length > 1 ? space : ''))
    .replace(/ {2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

// As preferências de quem mandou a mensagem que está sendo respondida agora.
const currentStyle = () => getContext()?.voice || START;

function parseStyleCommand(text) {
  const command = normalizedCommand(text);

  if (/^(?:(?:como|de que jeito) (?:voce |vc )?(?:fala|esta falando|conversa) (?:comigo|cmg)|meu (?:jeito|estilo|tom)|(?:qual )?(?:o )?(?:seu|meu) (?:jeito|tom) de (?:falar|conversa))$/.test(command)) {
    return { action: 'view' };
  }

  if (/^(?:sem|nao (?:use|usa|usar|manda|mande|quero)|par[ae] de (?:usar|mandar)|tir[ae](?: os)?) emojis?$/.test(command)) {
    return { action: 'emoji', value: false };
  }

  if (/^(?:com emojis?|pode (?:usar|mandar|voltar a usar) emojis?|(?:volta|voltar) a usar emojis?|(?:quero|use|usa) emojis?)$/.test(command)) {
    return { action: 'emoji', value: true };
  }

  const ask = '(?:(?:pode )?(?:fal[ae]r?|convers[ae]r?|respond[ae]r?|escrev[ae]r?|sej[ae]|ser)(?: comigo)?(?: de (?:um )?(?:jeito|modo|forma))?|(?:quero|prefiro) (?:um )?(?:tom|jeito|conversa|respostas?)|tom)';
  const more = '(?: (?:mais|bem|um pouco mais|de (?:um )?(?:jeito|modo)|de forma|no modo))*';

  if (new RegExp(`^${ask}${more} (?:formal|serio|seria|profissional|educado)(?: comigo)?$`).test(command) || /^(?:me trat[ae] (?:com formalidade|de (?:senhor|senhora))|sem girias?)$/.test(command)) {
    return { action: 'tone', value: 'formal' };
  }

  if (new RegExp(`^${ask}${more} (?:informal|descontraid[oa]|leve|solt[oa]|de boa|a vontade|na giria|como (?:um )?amig[oa]|menos formal|relaxad[oa])(?: comigo)?$`).test(command) ||
    /^(?:pode (?:falar|usar) girias?|nao precisa (?:ser|falar) (?:tao )?formal)$/.test(command)) {
    return { action: 'tone', value: 'leve' };
  }

  if (new RegExp(`^${ask}${more} (?:normal|neutr[oa]|padrao|do (?:seu|meu) jeito|como (?:eu|voce) (?:escrevo|falo|quiser))(?: comigo)?$`).test(command) ||
    /^(?:volt[ae]r? ao (?:tom |jeito )?normal|tom automatico|(?:pode )?(?:me )?acompanh[ae]r? (?:o )?meu jeito)$/.test(command)) {
    return { action: 'tone', value: null };
  }

  return null;
}

const ASKED_LABEL = { formal: 'mais formal', leve: 'mais descontraído' };
const ONLY_AI = 'Isso vale para as respostas escritas pela IA. Avisos e confirmações automáticos têm um texto só, igual para todo mundo.';

// Guarda só o que a pessoa pediu: o tratamento e se ela quer emojis.
function createVoice({ logger = console, now = () => new Date(), userData }) {
  const people = new Map();

  function keep(tag, state) {
    people.delete(tag);
    people.set(tag, state);

    if (people.size > MAX_PEOPLE) {
      people.delete(people.keys().next().value);
    }

    return state;
  }

  async function stateOf(tag) {
    if (!tag) {
      return START;
    }

    if (people.has(tag)) {
      return people.get(tag);
    }

    let saved = null;

    try {
      saved = await userData.readChild(tag, NODE);
    } catch {
      logger.warn?.('[voz] não consegui ler as preferências de conversa.');
    }

    return keep(tag, fromSaved(saved));
  }

  async function save(tag, state) {
    try {
      await userData.updateChild(tag, NODE, { atualizadoEm: now().toISOString(), emoji: state.emoji, fixo: Boolean(state.asked), tom: state.asked || 'neutro' });
    } catch {
      logger.warn?.('[voz] não consegui guardar as preferências de conversa.');
    }
  }

  // Depois das duas primeiras confirmações, a dica de como desfazer deixa de aparecer.
  function nextTurn(tag) {
    const state = people.get(tag);

    if (state) {
      people.set(tag, { ...state, turn: state.turn + 1 });
    }
  }

  async function process(tag, text, { onlyEmoji = false } = {}) {
    const command = parseStyleCommand(text);

    if (!command || (onlyEmoji && command.action !== 'emoji')) {
      return null;
    }

    const state = await stateOf(tag);

    if (command.action === 'view') {
      return [
        state.asked
          ? `Você pediu um tratamento *${ASKED_LABEL[state.asked]}*.${state.emoji ? '' : ' E sem emojis.'}`
          : `Não tenho um tom fixo: nas respostas escritas pela IA, eu acompanho o jeito que você escreve.${state.emoji ? '' : ' Sem emojis, como você pediu.'}`,
        'Para mudar: *fala mais formal* · *fala mais informal* · *fala normal* · *sem emoji*',
      ].join('\n');
    }

    if (command.action === 'emoji') {
      const next = keep(tag, { ...state, emoji: command.value });

      await save(tag, next);

      return command.value ? 'Combinado, volto a usar emojis. 😊' : 'Combinado, sem emojis daqui para frente.';
    }

    const next = keep(tag, { ...state, asked: command.value });

    await save(tag, next);

    return command.value
      ? `Anotado: você prefere um tratamento ${ASKED_LABEL[command.value]}.\n${ONLY_AI}\nPara desfazer: *fala normal*`
      : 'Combinado, sem tratamento fixo: nas respostas escritas pela IA, eu acompanho o jeito que você escreve.';
  }

  // Última passada na resposta: quem pediu sem emoji recebe sem emoji.
  function finish(reply, style) {
    return typeof reply === 'string' && style?.emoji === false ? withoutEmoji(reply) : reply;
  }

  return { finish, nextTurn, process, stateOf };
}

module.exports = {
  START, createVoice, currentStyle, expenseSaved, fine, greeting, laugh, mood, parseStyleCommand, promptStyle, thanks, unknown, whoAmI, withoutEmoji,
};
