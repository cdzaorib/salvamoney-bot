'use strict';

const { normalizeCustomCategories } = require('../bot/categories');
const { normalizeText } = require('../bot/text-utils');
const { findBrand } = require('./brands');
const { merchantKey } = require('./merchant');

// Categorias do Pluggy vêm em inglês e com mais níveis do que o SalvaMoney usa.
const PROVIDER_CATEGORIES = [
  ['Academia', /\b(?:gyms?|fitness|sports practice)\b/],
  ['Saúde', /\b(?:health|healthcare|pharmacy|dentist|hospitals?|clinics?|optometry|labs?)\b/],
  ['Alimentação', /\b(?:groceries|supermarkets?|food|eating out|restaurants?|bakery|delivery)\b/],
  ['Transporte', /\b(?:transport|transportation|taxi|ride hailing|automotive|gas stations?|parking|tolls?|vehicle|car rental|bicycle)\b/],
  ['Moradia', /\b(?:housing|rent|utilities|electricity|water|gas|internet|telecommunications?|mobile|houseware|condominium|urban land)\b/],
  ['Educação', /\b(?:education|courses?|university|school|kindergarten)\b/],
  ['Roupas', /\b(?:clothing|shoes|apparel)\b/],
  ['Lazer', /\b(?:entertainment|leisure|tickets?|cinema|theater|streaming|gaming|travel|accommodation|airports?|airlines?|museums?)\b/],
];

// Nomes como aparecem no extrato, inclusive cortados ("SUPERMERC", "REST DO ZE").
const STATEMENT_WORDS = [
  ['Alimentação', /\b(?:(?:super|hiper|mini)?merc(?:ado|ados)?|superm\w*|supermerc\w*|mercearia|atacad\w*|assai|carrefour|sacolao|hortifruti|acougue|panif\w*|padaria|confeitaria|doceria|rest|restaurante|lanch\w*|burg\w*|hamburg\w*|pizz\w*|sushi|churrasc\w*|cafe\w*|sorvet\w*|acai|rappi|espetinho|pastel\w*|mc ?donald\w*|bk brasil|subway|habibs)\b/],
  ['Transporte', /\b(?:posto|combusti\w*|estacion\w*|estapar|pedagio|sem parar|semparar|veloe|conectcar|metro|cptm|bilhete unico|ipva|licenciamento|detran|shell|ipiranga|petrobras|buser|clickbus)\b/],
  ['Saúde', /\b(?:farma\w*|drog\w*|raia|pague menos|panvel|clinic\w*|laborat\w*|hospital\w*|odonto\w*|dentista|unimed|hapvida|otica)\b/],
  ['Moradia', /\b(?:enel|cemig|copel|light|sabesp|copasa|celpe|coelba|energisa|cpfl|equatorial|neoenergia|edp|comgas|condominio|aluguel|imobiliaria|iptu|claro|vivo|tim|oi|leroy\w*)\b/],
  ['Educação', /\b(?:udemy|alura|escola|colegio|faculdade|univers\w*|cursos?|livraria)\b/],
  ['Academia', /\b(?:academia|crossfit|bluefit|pilates)\b/],
  ['Roupas', /\b(?:renner|riachuelo|zara|marisa|hering|centauro|netshoes|modas?|calcad\w*|roupas?|vestuario|c a)\b/],
  ['Lazer', /\b(?:cine\w*|ingresso\w*|sympla|steam\w*|teatro|parque|hotel|pousada|airbnb|booking|decolar|latam|azul|gol|bar)\b/],
];

function firstMatch(groups, text) {
  return text ? groups.find(([, pattern]) => pattern.test(text))?.[0] || null : null;
}

function hasWord(text, word) {
  const clean = normalizeText(word).replace(/[^a-z0-9]+/g, ' ').trim();

  // Aceita plural e "supermercado" para "mercado", mas não "Paula" para "aula".
  return clean.length >= 2 && new RegExp(`(?:^|\\s)(?:super|hiper|mini)?${clean}(?:s|es)?(?:\\s|$)`).test(text);
}

function categoryFromProvider(category) {
  return firstMatch(PROVIDER_CATEGORIES, normalizeText(category).replace(/[^a-z]+/g, ' '));
}

// Ordem: regra que o usuário ensinou, categoria criada por ele, marca conhecida,
// categoria do banco e, por último, palavras do extrato.
function createCategorizer({ customCategories = [], ruleFor = () => null } = {}) {
  const custom = normalizeCustomCategories(customCategories);

  return function categoryOf({ category, description }) {
    const key = merchantKey(description);
    const brand = findBrand(key);
    // "Mercado Livre" não é supermercado.
    const text = brand?.key === 'mercado livre' ? 'meli' : key;

    return ruleFor(description) ||
      custom.find(({ palavras }) => palavras.some((word) => hasWord(text, word)))?.nome ||
      brand?.category ||
      categoryFromProvider(category) ||
      firstMatch(STATEMENT_WORDS, text) ||
      'Outros';
  };
}

module.exports = {
  categoryFromProvider,
  createCategorizer,
};
