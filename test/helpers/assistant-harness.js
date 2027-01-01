'use strict';

const assert = require('node:assert/strict');
const { createBotService } = require('../../src/bot-service');
const { describe } = require('../../src/platform/changes');
const { createFakeFirebase } = require('./fake-firebase');

const ALL_FEATURES = {
  accountNotices: true,
  advisor: true,
  bankLink: true,
  cards: true,
  conversationalAi: false,
  education: true,
  friends: true,
  insights: true,
  investmentResearch: true,
  personalities: true,
  personalization: true,
  proactive: true,
  sharedGoals: true,
  splits: true,
  webPanel: true,
};

const USERS = {
  ana: { name: 'Ana Souza', phone: '5511911111111', tag: '111111' },
  carlos: { name: 'Carlos Lima', phone: '5511922222222', tag: '222222' },
  bia: { name: 'Beatriz Rocha', phone: '5511933333333', tag: '333333' },
};

function baseSeed(extraUsers = {}) {
  const usuarios = {};
  const shareTags = {};
  const users = {};

  Object.values(USERS).forEach((user) => {
    usuarios[user.tag] = { nome: user.name, phone: user.phone, tag: user.tag, ...(extraUsers[user.tag] || {}) };
    shareTags[user.tag] = { phone: user.phone };
    users[user.phone] = { name: user.name, phone: user.phone, shareTag: user.tag, tag: user.tag };
  });

  return {
    grupos: { SALVAMONEY: { usuarios } },
    shareTags,
    users,
  };
}

function friendsSeed() {
  return baseSeed({
    111111: {
      amigos: {
        222222: { apelido: 'Carlos', estado: 'ativa' },
        333333: { apelido: 'Bia', estado: 'ativa' },
      },
      cartoes: {
        c_nubank: { apelido: 'Nubank', diaFechamento: 3, diaVencimento: 10, padrao: true },
        c_inter: { apelido: 'Inter', diaFechamento: 20, diaVencimento: 28, padrao: false },
      },
    },
    222222: { amigos: { 111111: { apelido: 'Ana', estado: 'ativa' } } },
    333333: { amigos: { 111111: { apelido: 'Ana', estado: 'ativa' } } },
  });
}

function sessionFor(user) {
  return { group: 'SALVAMONEY', name: user.name.split(' ')[0], tag: user.tag, user: user.tag };
}

// Um lugar novo nos dados da pessoa precisa dizer que parte do painel ele muda (AREAS, em src/platform/changes.js), ou que
// não muda nenhuma (SILENT). Sem isso, o painel aberto ficaria com um número velho, e nenhum outro teste perceberia.
function withDecisions(ops) {
  const check = (path) => assert.ok(!describe(path)?.areas.includes('other'), `"${path}" não está no mapa de src/platform/changes.js`);
  const checked = (name, pathsOf = (path) => [path]) => async (path, ...args) => {
    pathsOf(path, ...args).forEach(check);

    return await ops[name](path, ...args);
  };

  return {
    ...ops,
    push: checked('push'),
    remove: checked('remove'),
    set: checked('set'),
    transaction: checked('transaction'),
    update: checked('update', (path, values) => Object.keys(values || {}).map((key) => `${path}/${key}`)),
  };
}

function createHarness({
  aiGateway = null,
  braveClient = null,
  configOverrides = {},
  costTracker = null,
  env = {},
  features = ALL_FEATURES,
  // { optimisticTransactions: true } faz as transações disputarem de verdade, como no Firebase.
  firebaseOptions = {},
  fetchImpl = async () => assert.fail('chamada externa não esperada no teste'),
  firebaseOpsOverrides = {},
  groq = {},
  logger = { error() {}, info() {}, warn() {} },
  now = new Date('2026-09-25T15:00:00.000Z'),
  seed = friendsSeed(),
  // Recebe (telefone, mensagem, extra) e devolve o que o canal devolveria: true, false ou { id, ok }.
  sendResult = () => true,
} = {}) {
  const firebase = createFakeFirebase(seed, firebaseOptions);
  const sessions = Object.fromEntries(Object.values(USERS).map((user) => [user.phone, sessionFor(user)]));
  const sent = [];
  const clock = { now };
  const build = () => createBotService({
    aiGateway,
    braveClient,
    config: {
      ai: { consentVersion: 'v-test', researchDeadlineMs: 12000, textDeadlineMs: 3000 },
      features,
      groqApiKey: '',
      monthIndexMode: 'zero',
      siteUrl: 'https://site.example/',
      timeZone: 'America/Sao_Paulo',
      ...configOverrides,
    },
    costTracker,
    db: {},
    env,
    fetchImpl,
    firebaseOps: { ...withDecisions(firebase.ops), ...firebaseOpsOverrides },
    groq,
    logger,
    notificationSender: async (phone, message, extra) => {
      const result = sendResult(phone, message, extra);

      if (result && result.ok !== false) {
        sent.push({ message, phone });
      }

      return result;
    },
    now: () => clock.now,
    safeLog: { logMediaUrl: (value) => value, logText: (value) => value, maskPhone: (value) => value },
    sessionStore: {
      getSession: async (phone) => sessions[phone] || null,
      saveSession: async (phone, data) => {
        // Uma pergunta gravada sem telefone se perde, e a resposta da pessoa vira "não entendi".
        assert.match(String(phone), /^\d+$/, 'sessão gravada sem telefone');
        sessions[phone] = data;
      },
    },
  });
  let service = build();
  let counter = 0;

  // `media` é o que o webhook entrega junto do texto: um áudio, uma foto ou um contato compartilhado.
  async function say(user, text, { media = null, messageId, ...options } = {}) {
    counter += 1;

    return await service.processarMensagem(user.phone, text, media, { ...options, messageId: messageId || `msg-${counter}` });
  }

  // O servidor reiniciou: o que estava só na memória se perde, e o banco continua como estava.
  function restart() {
    service = build();

    return service;
  }

  function takeSent() {
    return sent.splice(0);
  }

  function userValue(user, path = '') {
    return firebase.getValue(`grupos/SALVAMONEY/usuarios/${user.tag}${path ? `/${path}` : ''}`);
  }

  return {
    clock,
    firebase,
    restart,
    say,
    sent,
    get service() {
      return service;
    },
    sessions,
    takeSent,
    userValue,
  };
}

module.exports = {
  ALL_FEATURES,
  USERS,
  baseSeed,
  createHarness,
  friendsSeed,
  sessionFor,
};
