'use strict';

function normalizeText(value = '') {
  return String(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function sanitizeKey(value) {
  return String(value || '')
    .trim()
    .replace(/[.#$\[\]\/]/g, '-');
}

const EDGE_WORDS = '(?:d[eoa]s?|pa?ra|pro|[oa]s?|em|n[oa]|por|e|com|minha|meu|noss[oa]|uma?)';
const EDGES = new RegExp(`^(?:${EDGE_WORDS}(?:\\s+|$)|[\\s,.:;-]+)+|(?:\\s+(?:${EDGE_WORDS}|dia)|[\\s,.:;-]+)+$`, 'gi');
const ACRONYM = /^(?:ipva|iptu|irpf|dpvat|crea|oab|crm|coren|tv|pc|mba|cnh)$/i;

// Nome tirado do meio de uma frase: sem palavras de ligação nas pontas e com a inicial maiúscula.
// Só letras, números e espaços, porque ele pode aparecer na mensagem de outra pessoa.
function cleanLabel(value, max = 40) {
  const label = String(value || '').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim()
    .replace(EDGES, '').slice(0, max).trim();

  return label.split(' ').map((word) => (ACRONYM.test(word) ? word.toUpperCase() : word)).join(' ')
    .replace(/^\p{L}/u, (letter) => letter.toUpperCase());
}

function titleCase(value) {
  return String(value || '').split(' ').filter(Boolean)
    .map((word) => `${word[0].toUpperCase()}${word.slice(1)}`).join(' ');
}

module.exports = {
  cleanLabel,
  normalizeText,
  sanitizeKey,
  titleCase,
};
