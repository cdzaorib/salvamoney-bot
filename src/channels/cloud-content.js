'use strict';

// O conteúdo das mensagens da API oficial, dentro dos limites da Meta. Limites e fontes em docs/canais-whatsapp.md.
//
// Botões e listas são só um jeito mais fácil de responder. O texto da mensagem sempre traz as opções numeradas, e é
// ele que sai quando algo não cabe: a pessoa nunca fica sem saber o que pode responder.

// A Meta aceita 4.096 caracteres em uma mensagem de texto; aqui há uma folga.
const MAX_TEXT = 4000;
// O texto que acompanha botões ou uma lista.
const MAX_BODY = 1024;
const BUTTONS = { count: 3, id: 256, title: 20 };
const ROWS = { count: 10, id: 200, title: 24 };
const LIST_LABEL = 'Ver opções';

// Quebra um texto longo em partes, de preferência entre parágrafos.
function splitText(text, max = MAX_TEXT) {
  const parts = [];
  let rest = String(text);

  while (rest.length > max) {
    const window = rest.slice(0, max);
    const cut = [window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf(' ')].find((index) => index > max / 2) || max;

    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }

  return rest ? [...parts, rest] : parts;
}

const textContent = (body) => ({ text: { body, preview_url: false }, type: 'text' });

// Basta uma opção vazia, comprida ou repetida para a Meta recusar a mensagem inteira.
function fits(options, max) {
  const isUnique = (field) => new Set(options.map((option) => option[field])).size === options.length;

  return options.length > 0 && options.length <= max.count && isUnique('id') && isUnique('title') &&
    options.every(({ id, title }) => id && id === id.trim() && id.length <= max.id && title?.trim() && title.length <= max.title);
}

// As opções como botões ou, quando são muitas para isso, como lista. Null: vai só o texto.
// `text` é a mensagem sem as opções. Na lista elas ficam escondidas até a pessoa abrir, então o texto vai completo.
function choicesContent(message, { buttons = [], text = '' } = {}) {
  if (!text || text.length > MAX_BODY || !Array.isArray(buttons)) {
    return null;
  }

  if (fits(buttons, BUTTONS)) {
    return {
      interactive: {
        action: { buttons: buttons.map(({ id, title }) => ({ reply: { id, title }, type: 'reply' })) },
        body: { text },
        type: 'button',
      },
      type: 'interactive',
    };
  }

  if (message.length <= MAX_BODY && fits(buttons, ROWS)) {
    return {
      interactive: {
        action: { button: LIST_LABEL, sections: [{ rows: buttons.map(({ id, title }) => ({ id, title })) }] },
        body: { text: message },
        type: 'list',
      },
      type: 'interactive',
    };
  }

  return null;
}

module.exports = { MAX_BODY, MAX_TEXT, choicesContent, splitText, textContent };
