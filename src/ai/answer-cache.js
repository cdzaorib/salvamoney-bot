'use strict';

const { createHash } = require('node:crypto');
const { foldText } = require('./privacy');

// Respostas que servem para qualquer pessoa ("o que é amortização?"), para a mesma pergunta não ser paga
// duas vezes. Ficam só na memória do processo, com prazo e tamanho máximo.
//
// Uma pergunta só entra quando nada nela depende de alguém: um pedido com instruções fixas e uma única
// mensagem, em que o filtro de privacidade não precisou ocultar nada e que não traz número nenhum. A
// chave junta a pergunta normalizada, os modelos da fila e as instruções: se o modelo ou o texto das
// instruções mudar, a resposta antiga deixa de valer.
const DAY_MS = 24 * 60 * 60 * 1000;
const PLAIN_QUESTION = /^[\p{L}\s?!.,'"-]{3,80}$/u;

function createAnswerCache({ maxEntries = 200, now = () => Date.now(), ttlMs = DAY_MS } = {}) {
  const entries = new Map();

  // `sent` é o que iria ao provedor; `original`, o que o chamador pediu. Devolve null quando não é seguro guardar.
  function keyFor({ models = [], original = [], sent = [] }) {
    const [instructions, question, ...others] = sent;
    const safe = maxEntries > 0 && ttlMs > 0 && !others.length &&
      instructions?.role === 'system' && instructions.cache === true &&
      question?.role === 'user' && question.content === String(original[1]?.content ?? '') && PLAIN_QUESTION.test(question.content);

    if (!safe) {
      return null;
    }

    const normalized = foldText(question.content).replace(/[^a-z\s-]/g, ' ').replace(/\s+/g, ' ').trim();

    return createHash('sha256').update(JSON.stringify([models, instructions.content, normalized])).digest('hex');
  }

  function get(key) {
    const entry = entries.get(key);

    if (!entry || now() - entry.at >= ttlMs) {
      entries.delete(key);
      return null;
    }

    // Volta para o fim da fila: quando faltar espaço, sai a que ninguém pergunta há mais tempo.
    entries.delete(key);
    entries.set(key, entry);

    return entry.text;
  }

  function set(key, text) {
    entries.delete(key);
    entries.set(key, { at: now(), text });

    if (entries.size > maxEntries) {
      entries.delete(entries.keys().next().value);
    }
  }

  return { get, keyFor, set, size: () => entries.size };
}

module.exports = { createAnswerCache };
