'use strict';

const { getContext } = require('../ai/request-context');
const { keyOf } = require('../social/inbox');
const { normalizedCommand } = require('./finance-utils');
const { normalizeNickname } = require('./friend-matcher');
const { readAnswer, readAsSaid } = require('./open-question');
const { sessionTag } = require('./user-data');

// A resposta a um aviso de outra pessoa ("1", "aceito", "minha parte era 50"). O bot só decide sozinho a que
// aviso ela se refere quando há um único jeito de entender; em qualquer outro caso, pergunta.
//
// Cada assunto que envia avisos (o convite de amizade, a cobrança) se apresenta com:
//   kind      o nome do assunto, o mesmo dos avisos em inbox.js
//   read      (texto, sim/não lido) → { action, strength, ... } ou null, quando não é uma resposta a esse assunto
//   waiting   (sessão) → o que está mesmo esperando resposta: [{ id, label, options, text }]
//   answer    (sessão, item, leitura) → o que responder
//   speaksOf  (item, nome) → a frase citou uma conta pelo nome (`reading.about`): é esta? Só para quem lê nomes
//
// `strength` diz o quanto a frase se explica sozinha:
//   bare      "1", "sim", "não": só fazem sentido logo depois do aviso
//   loose     "já paguei", "ver detalhes": também valem para outros assuntos, então só logo depois do aviso
//   said      "aceito", "recuso", "minha parte era 50": falam de um aviso, mesmo mais tarde
const WHICH = 'qual_aviso';
const MAX_OPTIONS = 9;
const BUTTON = /^([a-z]+):([^:\s]{1,80}):([a-z_]+)$/;

const shortQuestion = (question) => {
  const [first = ''] = String(question || '').split('\n').filter((line) => line.includes('?')).concat(String(question || '').split('\n'));

  return first.length > 80 ? `${first.slice(0, 79).trim()}…` : first;
};

// `isForOpen` diz se a mensagem responde à pergunta aberta (a pessoa abriu uma conta da lista, ou o bot perguntou um
// valor): nesse caso ela é para essa pergunta, e não para um aviso parecido.
function createNoticeDesk({ consentAsked = () => false, inbox, isForOpen = () => false, kinds, now = () => new Date() }) {
  const kindOf = (name) => kinds.find(({ kind }) => kind === name);
  const channel = () => getContext()?.canal;
  const openQuestion = (session) => (Date.parse(session?.pendingAction?.expiresAt) > now().getTime() ? session.pendingAction : null);

  // Mostra o aviso outra vez, com as opções numeradas. A próxima resposta curta é para ele.
  async function showAgain(session, { item, kind }, lead) {
    await inbox.shown(sessionTag(session), channel(), kind.kind, item.id, item.options);

    return { message: [...(lead ? [lead, ''] : []), item.text, '', ...item.options.map(({ label }, index) => `${index + 1}. ${label}`)].join('\n') };
  }

  function askWhich(found, { consent = false, lead, open = null, text = null }) {
    const options = [
      ...found.map(({ item, kind }) => ({ id: item.id, nome: item.label, tipo: kind.kind })),
      ...(consent ? [{ nome: 'O aviso sobre a IA', tipo: 'ia' }] : []),
      ...(open ? [{ nome: `A outra pergunta: ${shortQuestion(open.pergunta)}`, tipo: 'pergunta' }] : []),
    ].slice(0, MAX_OPTIONS);

    return {
      message: [lead || 'Só para eu não errar: você está respondendo a qual destes?', '', ...options.map(({ nome }, index) => `${index + 1}. ${nome}`)].join('\n'),
      pendingAction: { anterior: open, opcoes: options, resposta: text, tipo: WHICH },
    };
  }

  // "Contestar o mercado" não responde ao aviso do cinema, mesmo que ele tenha acabado de chegar.
  const isNamed = ({ item, kind, reading }) => !reading.about || kind.speaksOf(item, reading.about);
  const settle = async (session, { item, kind, reading }) => ({ acted: true, result: await kind.answer(session, item, reading) });

  // Os avisos esperando resposta, de todos os assuntos.
  async function allWaiting(session) {
    return (await Promise.all(kinds.map(async (kind) => (await kind.waiting(session)).map((item) => ({ item, kind }))))).flat();
  }

  function pickOption(options = [], text) {
    const [, number] = normalizedCommand(text).match(/^(?:(?:o|a|numero|opcao) )*(\d{1,2})[ªº]?$/) || [];

    if (number) {
      return options[Number(number) - 1] || null;
    }

    // "O do Carlos", "o restaurante": vale quando só uma das opções tem essas palavras.
    const words = normalizeNickname(text).split(' ').filter((word) => word.length > 2 && !/^(?:aviso|convite|conta|cobranca|dos|das|para|com)$/.test(word));
    const matches = words.length ? options.filter(({ nome }) => words.every((word) => ` ${normalizeNickname(nome)} `.includes(` ${word} `))) : [];

    return matches.length === 1 ? matches[0] : null;
  }

  // Devolve null quando a mensagem não é resposta a aviso nenhum: { acted, result } ou { message, pendingAction }.
  async function answer(session, text, { button = '', quotedId = '' } = {}) {
    const tag = sessionTag(session);
    const said = readAnswer(text);
    const [, buttonKind, buttonId, buttonAction] = String(button).match(BUTTON) || [];
    const exact = buttonKind ? { id: buttonId, kind: buttonKind } : quotedId ? await inbox.quoted(tag, quotedId) : null;

    // O botão tocado e a mensagem citada dizem sozinhos de qual aviso se trata.
    if (exact) {
      const kind = kindOf(exact.kind);
      const reading = buttonAction ? { action: buttonAction, strength: 'said' } : kind && readAsSaid(kind.read, text, said);

      if (!kind || !reading) {
        return null;
      }

      const item = (await kind.waiting(session)).find(({ id }) => id === exact.id);

      return !item ? { message: 'Esse aviso já foi resolvido. 🙂' } : isNamed({ item, kind, reading }) ? await settle(session, { item, kind, reading }) : null;
    }

    const open = openQuestion(session);
    const novos = getContext()?.novos || new Set();
    const isForQuestion = Boolean(open && !quotedId && isForOpen(open, said));

    if (isForQuestion && !novos.size) {
      return null;
    }

    const readings = kinds.map((kind) => ({ kind, reading: readAsSaid(kind.read, text, said) })).filter(({ reading }) => reading);

    if (!readings.length) {
      return null;
    }

    const waiting = (await Promise.all(readings.map(async ({ kind, reading }) =>
      (await kind.waiting(session)).map((item) => ({ item, kind, reading }))))).flat().filter(isNamed);

    if (!waiting.length) {
      return null;
    }

    const isSaid = ({ reading }) => reading.strength === 'said';
    // Quem cita outra mensagem não está respondendo ao aviso que chegou por último.
    const fresh = quotedId ? [] : waiting.filter(({ item, kind }) => novos.has(keyOf(kind.kind, item.id)));
    const isNumber = /^\d$/.test(normalizedCommand(text));

    // O número é de quem perguntou: havendo outra pergunta, o aviso chegou com as opções em palavras.
    if (isNumber && open) {
      return null;
    }

    const consent = waiting.some(isSaid) && consentAsked(tag);

    // Um aviso chegou enquanto a pergunta estava aberta, e a mensagem serve para os dois.
    if (isForQuestion) {
      return fresh.length ? askWhich(fresh, { consent, open, text }) : null;
    }

    if (fresh.length === 1 && !consent && (!open || isSaid(fresh[0]))) {
      return await settle(session, fresh[0]);
    }

    if (fresh.length) {
      return askWhich(fresh, { consent, open: open && !fresh.every(isSaid) ? open : null, text });
    }

    // Nada chegou agora. Só o que fala de um aviso com todas as letras continua valendo.
    const spoken = waiting.filter(isSaid);

    if (spoken.length === 1 && !consent && !quotedId) {
      return await settle(session, spoken[0]);
    }

    if (spoken.length) {
      return askWhich(spoken, { consent, text });
    }

    return isNumber && !getContext()?.respondeIA ? await remind(session) : null;
  }

  // "Sim" ou "1", sem nada na conversa que explique: pode ser a resposta atrasada a um aviso. Mostra de novo.
  async function remind(session) {
    const waiting = await allWaiting(session);

    if (!waiting.length) {
      return null;
    }

    return waiting.length === 1
      ? await showAgain(session, waiting[0], 'Você está respondendo a este aviso?')
      : askWhich(waiting, { lead: 'Você tem mais de um aviso esperando resposta. Qual deles?' });
  }

  // Ninguém entendeu a mensagem, e ela veio logo depois de um aviso: pode ser a resposta a ele, dita de um jeito que o bot não conhece.
  async function repeat(session) {
    const novos = getContext()?.novos;
    const fresh = novos?.size ? (await allWaiting(session)).filter(({ item, kind }) => novos.has(keyOf(kind.kind, item.id))) : [];

    if (!fresh.length) {
      return null;
    }

    return fresh.length === 1
      ? await showAgain(session, fresh[0], '🤔 Não entendi essa. Se é a resposta para este aviso, escolha uma opção:')
      : askWhich(fresh, { lead: '🤔 Não entendi essa. Você está respondendo a um destes avisos?' });
  }

  // A escolha entre os avisos. `restore` é a pergunta que estava aberta antes desta; `retry`, a resposta para ela.
  async function choose(session, pending, { no, text }) {
    const option = pickOption(pending.opcoes, text);
    const restore = pending.anterior || null;

    if (!option) {
      return no ? { message: 'Tudo bem, não mexi em nada.', restore } : null;
    }

    if (option.tipo === 'pergunta') {
      return { restore, retry: pending.resposta };
    }

    if (option.tipo === 'ia') {
      return { consent: pending.resposta, restore };
    }

    const kind = kindOf(option.tipo);
    const item = (await kind?.waiting(session) || []).find(({ id }) => id === option.id);

    if (!item) {
      return { message: 'Esse aviso já foi resolvido. 🙂', restore };
    }

    const reading = pending.resposta ? readAsSaid(kind.read, pending.resposta) : null;

    return reading ? { ...await settle(session, { item, kind, reading }), restore } : await showAgain(session, { item, kind }, 'Certo, é este:');
  }

  // Mostra um aviso escolhido em outra lista (a central de pendências). Null quando ele já foi resolvido.
  async function show(session, kindName, id) {
    const kind = kindOf(kindName);
    const item = (await kind?.waiting(session) || []).find((waiting) => waiting.id === id);

    return item ? await showAgain(session, { item, kind }, '') : null;
  }

  return { allWaiting, answer, choose, remind, repeat, show };
}

module.exports = { WHICH, createNoticeDesk };
