'use strict';

const { getContext } = require('../ai/request-context');
const { formatDateBr, formatMoney, normalizedCommand } = require('./finance-utils');

// O jeito de falar acompanha o jeito de cada pessoa escrever: leve, neutro ou formal.
// Só muda o tom das frases. Valores, contas e regras são os mesmos para todo mundo.
const TONES = ['leve', 'neutro', 'formal'];
const NODE = 'preferencias/estilo';
const LEARNING_RATE = 0.35;
const SWITCH_AT = 0.4;
const KEEP_ABOVE = 0.15;
const MAX_PEOPLE = 5000;

const STRONG_CASUAL = /\b(?:vc|vcs|tb|tbm|pq|blz|vlw|flw|tmj|obg|brigadao|mano|vei|mlk|eai|iai|salve|hj|dps|msm|mt|mto|qto|qnt|qnto|dnv|agr|oq|td|vdd|ctz|kd|nd|n|q|daora|suave|firmeza|caraca|mds|pfv|pfvr|zap|grana|bora|partiu|top|fmz|tlgd|tmb|ngm|cmg|ctg|bjs|fds)\b/g;
const MILD_CASUAL = /\b(?:ta|to|tava|tamo|pra|pro|pros|pras|ne|tipo|show|opa|eita|putz|nossa|aff|uai|oxe|bah)\b/g;
const LAUGH = /\b(?:k{2,}|(?:ha|he|hua|hue){2,}h?|rs(?:rs)*)\b/;
const STRETCH = /([a-jl-z])\1{2,}/;
const STRONG_FORMAL = /\b(?:senhora?|prezad[oa]s?|por gentileza|gostaria|poderia|poderiam|agradeco|cordialmente|atenciosamente|solicito|desde ja|grat[oa]|por obsequio|venho por meio)\b/g;
const MILD_FORMAL = /\b(?:por favor|bom dia|boa tarde|boa noite|obrigad[oa]|pode me informar|consegue me informar)\b/g;
const EMOJI = /\p{Extended_Pictographic}/u;
const ALL_EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]+/gu;

const count = (text, pattern) => new Set(text.match(pattern) || []).size;

// Lê os sinais de uma mensagem. O texto não fica guardado: só o resultado, entre -1 (formal) e 1 (leve).
function readStyle(text) {
  const typed = String(text || '').trim();
  const plain = normalizedCommand(typed);
  const words = plain.split(' ').filter(Boolean).length;
  const usesEmoji = EMOJI.test(typed);
  const strongCasual = count(plain, STRONG_CASUAL) + (LAUGH.test(plain) ? 1 : 0) + (STRETCH.test(plain) ? 1 : 0);
  const loose = words >= 4 && /^\p{Ll}/u.test(typed) && !/[.!?…]$/.test(typed);
  const casual = Math.min(2, strongCasual + count(plain, MILD_CASUAL) * 0.5 + (loose ? 0.5 : 0) + (usesEmoji ? 0.5 : 0));
  const proper = !casual && words >= 4 && /^\p{Lu}/u.test(typed) && /[.!?]$/.test(typed);
  const formal = Math.min(2, count(plain, STRONG_FORMAL) + count(plain, MILD_FORMAL) * 0.5 + (proper ? 0.5 : 0));

  return { hasSignal: casual + formal > 0, signal: (casual - formal) / 2, usesEmoji };
}

function toneFor(score, current = 'neutro') {
  if (current === 'leve' && score > KEEP_ABOVE) return 'leve';
  if (current === 'formal' && score < -KEEP_ABOVE) return 'formal';
  if (score >= SWITCH_AT) return 'leve';
  if (score <= -SWITCH_AT) return 'formal';

  return 'neutro';
}

// Junta o sinal novo ao que já se sabia. A primeira impressão forte já vale.
function learn(state, text) {
  const { hasSignal, signal } = readStyle(text);

  if (!hasSignal) {
    return state;
  }

  const score = state.seen ? state.score + LEARNING_RATE * (signal - state.score) : signal * (Math.abs(signal) === 1 ? 0.5 : LEARNING_RATE);

  return { ...state, score, seen: state.seen + 1, tone: state.fixed ? state.tone : toneFor(score, state.tone) };
}

const START = { emoji: true, fixed: false, score: 0, seen: 0, tone: 'neutro', turn: 0 };
const CENTER = { formal: -0.5, leve: 0.5, neutro: 0 };

function fromSaved(saved) {
  const tone = TONES.includes(saved?.tom) ? saved.tom : 'neutro';

  return { ...START, emoji: saved?.emoji !== false, fixed: saved?.fixo === true, score: CENTER[tone], seen: saved ? 1 : 0, tone };
}

// ─── FRASES ───────────────────────────────────────────────
const pick = (options, turn = 0) => options[turn % options.length];
const byTone = (style, phrases) => phrases[style?.tone] || phrases.neutro;
const said = (style, phrases) => pick([].concat(byTone(style, phrases)), style?.turn);

const HELLO_WORD = /^(bom dia|boa tarde|boa noite)\b/;
const HOW_ARE_YOU = /\b(?:tudo (?:bem|bom|certo|joia|tranquilo)|td (?:bem|bom|certo)|como vai|como (?:voce|vc) (?:esta|ta)|beleza|blz)\b/;

function greeting(style, { name = '', text = '' } = {}) {
  const plain = normalizedCommand(text);
  const [, partOfDay] = plain.match(HELLO_WORD) || [];
  const hello = partOfDay ? `${partOfDay[0].toUpperCase()}${partOfDay.slice(1)}` : null;
  const who = name ? `, ${name}` : '';
  const asked = HOW_ARE_YOU.test(plain);

  return byTone(style, {
    formal: [
      `${hello || 'Olá'}${who}.${asked ? ' Tudo bem por aqui, que bom falar com você.' : ''}`,
      'Como posso ajudar? Você pode me contar um gasto ou fazer uma pergunta, como *quanto posso gastar?*',
      'Para ver tudo o que eu faço, envie *ajuda*.',
    ],
    leve: [
      `${hello || 'E aí'}${who}! 👋${asked ? ' Tudo certo por aqui, e contigo?' : ''}`,
      'Manda o gasto do seu jeito ou pergunta o que quiser, tipo *quanto posso gastar?*',
      'Pra ver tudo que eu faço: *ajuda*',
    ],
    neutro: [
      `${hello || 'Oi'}${who}! 👋${asked ? ' Tudo ótimo por aqui, e com você?' : ''}`,
      'É só me contar um gasto ou perguntar o que quiser, como *quanto posso gastar?*',
      'Para ver tudo o que eu faço: *ajuda*',
    ],
  }).join('\n');
}

function thanks(style) {
  return said(style, {
    formal: ['Por nada. Fico à disposição.', 'Disponha. Quando precisar, é só escrever.'],
    leve: ['Tmj! 😄 Precisando, é só chamar.', 'Nada! 😄 Tô por aqui.', 'Imagina! 😄 Qualquer coisa, chama.'],
    neutro: ['Por nada! 😊 Quando precisar, é só escrever.', 'Imagina! 😊 Estou por aqui.', 'Por nada! 😊 Qualquer coisa, é só chamar.'],
  });
}

// Diz o que o bot é: um programa. Nunca se apresenta como uma pessoa.
function whoAmI(style) {
  return byTone(style, {
    formal: [
      'Sou o SalvaMoney, um assistente de finanças que funciona aqui no WhatsApp. Sou um programa, não uma pessoa.',
      'Entendo o que você escreve do seu jeito: pode me contar um gasto ou perguntar *quanto posso gastar?*',
    ],
    leve: [
      'Sou o SalvaMoney, teu assistente de finanças aqui no WhatsApp. 🤖 Sou um programa, não uma pessoa, mas tô aqui pra ajudar de verdade.',
      'Pode escrever do seu jeito: manda um gasto ou pergunta *quanto posso gastar?*',
    ],
    neutro: [
      'Sou o SalvaMoney, seu assistente de finanças aqui no WhatsApp. 🤖 Sou um programa, não uma pessoa, mas estou aqui para ajudar de verdade.',
      'Pode escrever do seu jeito: me conte um gasto ou pergunte *quanto posso gastar?*',
    ],
  }).join('\n');
}

// "Tô feliz", "tô cansado": uma frase de gente, sem transformar a conversa em outra coisa.
function mood(style, { back = false, good = false } = {}) {
  // "Bem, e você?": a pessoa perguntou de volta.
  if (back) {
    return byTone(style, {
      formal: 'Tudo bem por aqui também, obrigado por perguntar. Se eu puder ajudar em algo, é só escrever.',
      leve: 'Por aqui tudo certo também! 😄 Precisando de mim, é só chamar.',
      neutro: 'Por aqui tudo ótimo também! 😊 Precisando de mim, é só chamar.',
    });
  }

  return byTone(style, good ? {
    formal: 'Que bom saber disso. Se eu puder ajudar em algo, é só escrever.',
    leve: 'Aí sim! 😄 Fico feliz por você. Precisando de mim, é só chamar.',
    neutro: 'Que bom! 😊 Fico feliz por você. Precisando de mim, é só chamar.',
  } : {
    formal: 'Sinto muito. Se tiver relação com dinheiro, conte para mim e vemos juntos. Um bom começo é *quanto posso gastar?*',
    leve: 'Poxa, força aí. 😕 Se tiver a ver com grana, me conta que a gente olha junto. Um bom começo: *quanto posso gastar?*',
    neutro: 'Poxa, sinto muito. 😕 Se tiver a ver com dinheiro, me conte que a gente olha junto. Um bom começo: *quanto posso gastar?*',
  });
}

function laugh(style) {
  return said(style, {
    formal: 'Quando quiser, pergunte *quanto posso gastar?*',
    leve: ['😄 Quando quiser, é só mandar *quanto posso gastar?*', '😂 Tô por aqui. Manda um gasto ou pergunta *quanto posso gastar?*'],
    neutro: '😄 Quando quiser, pergunte *quanto posso gastar?*',
  });
}

function fine(style) {
  return said(style, {
    formal: 'Combinado. Quando precisar, é só escrever.',
    leve: ['Fechou! 👍 Qualquer coisa, chama.', 'Beleza! 👍 Tô por aqui.'],
    neutro: ['Combinado! 👍 Quando quiser, é só escrever.', 'Combinado! 👍 Estou por aqui.'],
  });
}

function unknown(style) {
  return byTone(style, {
    formal: [
      'Não consegui entender. Poderia dizer de outra forma?',
      'Por exemplo: _gastei 50 no almoço_ ou _quanto posso gastar?_',
      '',
      'Para ver tudo o que eu faço, envie *ajuda*.',
    ],
    leve: [
      'Opa, essa eu não peguei 😅 Tenta falar de outro jeito?',
      'Tipo: _gastei 50 no almoço_ ou _quanto posso gastar?_',
      '',
      'Pra ver tudo que eu faço: *ajuda*',
    ],
    neutro: [
      '🤔 Não entendi essa. Pode dizer de outro jeito?',
      'Por exemplo: _gastei 50 no almoço_ ou _quanto posso gastar?_',
      '',
      'Para ver tudo o que eu faço: *ajuda*',
    ],
  }).join('\n');
}

// A confirmação de um gasto, em uma linha: o que foi, quanto e onde entrou.
function expenseSaved(style, { card = '', category, date = '', desc, extra = '', isCard = false, value }) {
  const money = formatMoney(value);
  const head = said(style, {
    formal: [`✅ Registrado: *${desc}* — ${money} (${category}).`],
    leve: [
      `✅ Anotado! *${desc}* — ${money} em ${category}`,
      `✅ Fechou, anotei *${desc}*: ${money} em ${category}`,
      `✅ Tá na conta! *${desc}* — ${money} em ${category}`,
    ],
    neutro: [
      `✅ Anotei: *${desc}* — ${money} (${category})`,
      `✅ Anotado! *${desc}* — ${money} (${category})`,
      `✅ Pronto, anotei *${desc}*: ${money} (${category})`,
    ],
  });
  const fix = byTone(style, {
    formal: 'Se houver algum erro, envie _apagar último_.',
    leve: 'Errei algo? Manda _apagar último_.',
    neutro: 'Se eu errei alguma coisa: _apagar último_',
  });
  const isFirstTimes = (style?.turn || 0) < 2;

  return [
    head,
    ...(date ? [`📅 Data: ${formatDateBr(date)}`] : []),
    ...(isCard ? [`💳 No cartão${card ? ` ${card}` : ''}`] : []),
    ...(category === 'Outros' ? ['Não achei uma categoria melhor. Para mudar, responda assim: _isso é lazer_'] : []),
    // Quem já usa não precisa ler a mesma dica a cada gasto.
    ...(isFirstTimes ? [...(extra ? ['', extra] : []), '', fix] : []),
  ].join('\n');
}

// Como a IA deve falar com esta pessoa.
function promptStyle(style) {
  const tone = byTone(style, {
    formal: 'A pessoa escreve de modo formal: responda com português correto e cordial, sem gírias nem abreviações.',
    leve: 'A pessoa escreve de modo descontraído: responda leve e informal, como uma conversa entre conhecidos, sem exagerar na gíria e sem abreviar palavras.',
    neutro: 'Fale como uma pessoa atenciosa falaria no WhatsApp: natural, direta e sem parecer um formulário.',
  });

  return [tone, ...(style?.emoji === false ? ['Não use emojis.'] : style?.tone === 'formal' ? ['Use no máximo um emoji.'] : [])].join(' ');
}

function withoutEmoji(text) {
  return String(text).replace(ALL_EMOJI, '').replace(/[ \t]+\n/g, '\n').replace(/^[ \t]+/gm, (space) => (space.length > 1 ? space : ''))
    .replace(/ {2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

// O tom da mensagem que está sendo respondida agora.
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

const TONE_LABEL = { formal: 'mais formal', leve: 'mais leve e descontraído', neutro: 'neutro, nem formal nem cheio de gíria' };

// Guarda só o resultado: o tom, se foi a pessoa que escolheu e se ela quer emojis.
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
      logger.warn?.('[voz] não consegui ler o jeito de falar.');
    }

    return keep(tag, fromSaved(saved));
  }

  async function save(tag, state) {
    try {
      await userData.updateChild(tag, NODE, { atualizadoEm: now().toISOString(), emoji: state.emoji, fixo: state.fixed, tom: state.tone });
    } catch {
      logger.warn?.('[voz] não consegui guardar o jeito de falar.');
    }
  }

  // Chamado a cada mensagem de quem tem conta. Só grava quando o tom muda.
  async function observe(tag, text) {
    const before = await stateOf(tag);
    const after = { ...learn(before, text), turn: before.turn };

    if (!tag) {
      return after;
    }

    keep(tag, after);

    if (after.tone !== before.tone) {
      await save(tag, after);
    }

    return after;
  }

  // Depois de uma confirmação, a próxima usa outra frase.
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
        `Hoje eu falo com você de um jeito *${TONE_LABEL[state.tone]}*${state.fixed ? ', como você pediu' : ', acompanhando o jeito que você escreve'}.${state.emoji ? '' : ' Sem emojis.'}`,
        'Para mudar: *fala mais formal* · *fala mais informal* · *fala normal* · *sem emoji*',
      ].join('\n');
    }

    if (command.action === 'emoji') {
      const next = keep(tag, { ...state, emoji: command.value });

      await save(tag, next);

      return command.value ? 'Combinado, volto a usar emojis. 😊' : 'Combinado, sem emojis daqui para frente.';
    }

    const next = keep(tag, command.value
      ? { ...state, fixed: true, score: CENTER[command.value], tone: command.value }
      : { ...state, fixed: false, score: 0, tone: 'neutro' });

    await save(tag, next);

    return byTone(next, {
      formal: 'Combinado. Passo a falar de forma mais formal. Para voltar: *fala normal*',
      leve: 'Fechou! 😄 Vou falar mais solto com você. Pra voltar: *fala normal*',
      neutro: command.value ? 'Combinado! 👍' : 'Combinado! 👍 Volto a acompanhar o jeito que você escreve.',
    });
  }

  // Última passada na resposta: quem pediu sem emoji recebe sem emoji.
  function finish(reply, style) {
    return typeof reply === 'string' && style?.emoji === false ? withoutEmoji(reply) : reply;
  }

  return { finish, nextTurn, observe, process, stateOf };
}

module.exports = {
  START, createVoice, currentStyle, expenseSaved, fine, greeting, laugh, learn, mood, parseStyleCommand, promptStyle, readStyle, thanks, toneFor, unknown,
  whoAmI, withoutEmoji,
};
