'use strict';

const { DEFAULT_GROUP, normalizeAccessTag } = require('../services/user-service');
const { firstName } = require('./finance-utils');
const { phoneVariants } = require('./phone');

function userPath(tag) {
  return `grupos/${DEFAULT_GROUP}/usuarios/${normalizeAccessTag(tag)}`;
}

function sessionTag(session) {
  return normalizeAccessTag(session?.tag || session?.user);
}

function hasValidAccessSession(session) {
  const tag = sessionTag(session);

  return Boolean(tag && session?.group === DEFAULT_GROUP && session?.user === tag);
}

// Alguma pergunta do bot ainda espera resposta: a próxima mensagem pode ser só "sim" ou um nome.
function hasOpenQuestion(session, date) {
  const { pendingAction, pendingDelete, signupStep } = session || {};

  return Boolean(signupStep || pendingDelete || Date.parse(pendingAction?.expiresAt) > date.getTime());
}

// Acesso a dados de usuário por tag, sem expor telefone em mensagens ou logs.
function createUserDataStore({ db, firebaseOps }) {
  const { get, ref, transaction, update } = firebaseOps;

  async function read(path) {
    const snap = await get(ref(db, path));

    return snap.val();
  }

  async function getUserRecord(tag) {
    const cleanTag = normalizeAccessTag(tag);

    return cleanTag ? await read(userPath(cleanTag)) : null;
  }

  async function readChild(tag, child) {
    return (await read(`${userPath(tag)}/${child}`)) ?? null;
  }

  async function updateChild(tag, child, fields) {
    await update(ref(db, `${userPath(tag)}/${child}`), fields);
  }

  // Lê e grava em um passo só: duas mudanças ao mesmo tempo no mesmo lugar não se perdem.
  async function changeChild(tag, child, change) {
    return await transaction(ref(db, `${userPath(tag)}/${child}`), change);
  }

  async function getContact(tag) {
    const cleanTag = normalizeAccessTag(tag);

    if (!cleanTag) {
      return null;
    }

    const record = await getUserRecord(cleanTag);
    let phone = String(record?.phone || '').replace(/\D/g, '');
    let name = record?.nome || record?.name || '';

    if (!phone) {
      const index = await read(`shareTags/${cleanTag}`);

      phone = String(index?.phone || '').replace(/\D/g, '');
    }

    if (phone && !name) {
      const user = await read(`users/${phone}`);

      name = user?.name || '';
    }

    if (!record && !phone) {
      return null;
    }

    return {
      firstName: firstName(name) || 'Alguém',
      phone,
      // As outras palavras do nome, sem "de", "da" e "dos": servem para não mandar o sobrenome à IA.
      surnames: String(name || '').trim().split(/\s+/).slice(1).filter((word) => word.length >= 3 && !/^(?:das?|dos?|del?)$/i.test(word)),
      tag: cleanTag,
    };
  }

  // A conta ligada a um número de WhatsApp, em qualquer forma que ele tenha sido digitado.
  // `variants` volta mesmo sem conta, para quem quiser guardar um convite para depois.
  async function getContactByPhone(typed, { ownerPhone = '' } = {}) {
    const { error, variants = [] } = phoneVariants(typed, { ownerPhone });

    for (const phone of variants) {
      const user = await read(`users/${phone}`);
      const tag = normalizeAccessTag(user?.tag || user?.shareTag);

      if (tag) {
        return { contact: await getContact(tag), variants };
      }
    }

    return { contact: null, error, variants };
  }

  return {
    changeChild,
    getContact,
    getContactByPhone,
    getUserRecord,
    read,
    readChild,
    updateChild,
  };
}

module.exports = {
  createUserDataStore,
  hasOpenQuestion,
  hasValidAccessSession,
  sessionTag,
  userPath,
};
