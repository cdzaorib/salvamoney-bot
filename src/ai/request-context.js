'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

// Contexto por mensagem (tag, consentimento, personalidade) disponível para os
// provedores de IA sem precisar alterar a assinatura dos serviços existentes.
const storage = new AsyncLocalStorage();

function runWithContext(context, fn) {
  return storage.run({ ...(context || {}) }, fn);
}

function getContext() {
  return storage.getStore() || null;
}

// O que precisa sair do texto antes de ir para a IA: tags, o nome da pessoa e os apelidos dos amigos.
async function contextPrivacy() {
  const context = getContext();

  return { knownTags: context?.tag ? [context.tag] : [], names: [], nicknames: [], ...await context?.privacyTerms?.() };
}

module.exports = {
  contextPrivacy,
  getContext,
  runWithContext,
};
