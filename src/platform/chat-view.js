'use strict';

const { ApiError } = require('./api/kit');

// A conversa guardada, do jeito que uma tela a lê: em páginas, com a ordem e o identificador de cada mensagem, para
// juntar o que já está na tela com o que chegou por outro canal sem repetir nem perder nada.
//
// O cursor diz até onde a tela já leu: `<série>.<ordem>`. A série muda quando a pessoa apaga a conversa ou desliga a
// memória, e aí a tela recebe `reset` e apaga a cópia dela também.
const CURSOR = /^([\w-]{0,8})\.(\d{1,16})$/;
const EMPTY = { cursor: null, gap: false, hasMore: false, messages: [], previousCursor: null, reset: false, stored: false };

function positionFrom(raw, name) {
  const [, series, n] = String(raw ?? '').match(CURSOR) || [];

  if (raw !== null && series === undefined) {
    throw new ApiError(400, 'invalid_fields', { fields: { [name]: 'invalid' } });
  }

  return raw === null ? null : { n: Number(n), series };
}

function createChatView({ consentService, memory, publicIds }) {
  // `null`: nada é guardado. A IA está desligada no servidor, a pessoa não aceitou a IA ou desligou a memória.
  async function load(tag) {
    if (!memory || !tag || (await consentService.aiState(tag)) !== 'aceito') {
      return null;
    }

    const conversation = await memory.conversation(tag);

    return conversation.active ? conversation : null;
  }

  async function shape(tag, messages) {
    const ids = await publicIds.load();

    return messages.map(({ at, channel, clientId, cut, fromBot, n, replyTo, text }) => ({
      at, channel, clientMessageId: clientId, from: fromBot ? 'bot' : 'me', id: ids.message(tag, n), replyTo: replyTo && ids.message(tag, replyTo), seq: n, text, truncated: cut,
    }));
  }

  // `after`: o que chegou depois do cursor, do mais antigo para o mais novo. `before`: a página anterior. Sem nenhum dos
  // dois, as últimas mensagens.
  async function page(tag, { after = null, before = null, limit = 50 } = {}) {
    const from = positionFrom(after, 'after');
    const until = positionFrom(before, 'before');

    if (from && until) {
      throw new ApiError(400, 'invalid_fields', { fields: { before: 'invalid' } });
    }

    const conversation = await load(tag);

    if (!conversation?.messages.length) {
      return { ...EMPTY, reset: Boolean(from || until), stored: Boolean(conversation) };
    }

    const { gone, messages, series } = conversation;
    const at = (message) => `${series}.${message.n}`;
    const isOther = (position) => Boolean(position && position.series !== series);
    const reset = isOther(from) || isOther(until);

    if (from && !reset) {
      const news = messages.filter(({ n }) => n > from.n);
      const found = news.slice(0, limit);

      return { ...EMPTY, cursor: found.length ? at(found.at(-1)) : after, gap: gone > from.n, hasMore: news.length > limit, messages: await shape(tag, found), stored: true };
    }

    const older = until && !reset ? messages.filter(({ n }) => n < until.n) : messages;
    const found = older.slice(-limit);

    return {
      ...EMPTY,
      // Uma página de mensagens antigas não diz até onde a tela leu as novas.
      cursor: until && !reset ? null : at(messages.at(-1)),
      messages: await shape(tag, found),
      previousCursor: older.length > limit ? at(found[0]) : null,
      reset,
      stored: true,
    };
  }

  // A troca que uma mensagem do aplicativo gerou: a pergunta e a resposta, como ficaram guardadas.
  async function exchange(tag, clientMessageId) {
    const { messages = [] } = await load(tag) || {};
    const asked = messages.findLast(({ clientId }) => clientId === clientMessageId);

    return asked ? await shape(tag, messages.filter(({ n, replyTo }) => n === asked.n || replyTo === asked.n)) : [];
  }

  return { exchange, page };
}

module.exports = { createChatView };
