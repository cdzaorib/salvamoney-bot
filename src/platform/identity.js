'use strict';

const { randomUUID } = require('node:crypto');
const { normalizeAccessTag } = require('../services/user-service');
const { userPath } = require('../bot/user-data');

// A identidade da pessoa não é o telefone nem o código de 6 dígitos: é um id global (UUID), criado
// uma vez e guardado no perfil. O telefone do WhatsApp é um canal ligado a essa conta; o código de
// 6 dígitos continua sendo a chave interna dos dados, e não sai do servidor para o aplicativo.
const INDEX = 'plataforma/contas';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function createIdentity({ db, firebaseOps, now = () => new Date() }) {
  const { get, ref, transaction, update } = firebaseOps;

  async function ensureUid(rawTag) {
    const tag = normalizeAccessTag(rawTag);

    if (!tag) {
      return null;
    }

    const path = `${userPath(tag)}/uid`;
    const current = (await get(ref(db, path))).val();

    if (UUID.test(current)) {
      return current;
    }

    // Duas requisições ao mesmo tempo não criam dois ids: vale o primeiro que gravou.
    const { snapshot } = await transaction(ref(db, path), (value) => (UUID.test(value) ? undefined : randomUUID()));
    const uid = snapshot.val();

    await update(ref(db, `${INDEX}/${uid}`), { criadoEm: now().toISOString(), tag });

    return uid;
  }

  async function tagOf(uid) {
    return UUID.test(uid) ? normalizeAccessTag((await get(ref(db, `${INDEX}/${uid}/tag`))).val()) || null : null;
  }

  // Tudo o que este módulo guarda fora dos dados da pessoa, para apagar junto com a conta.
  async function deletionPaths(rawTag) {
    const uid = (await get(ref(db, `${userPath(rawTag)}/uid`))).val();

    return UUID.test(uid) ? { [`${INDEX}/${uid}`]: null } : {};
  }

  return { deletionPaths, ensureUid, tagOf };
}

module.exports = { INDEX, UUID, createIdentity };
