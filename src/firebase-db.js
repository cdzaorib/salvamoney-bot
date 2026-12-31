'use strict';

function parseServiceAccount(value) {
  if (!value) {
    return null;
  }

  const serviceAccount = JSON.parse(value);

  if (serviceAccount.private_key) {
    serviceAccount.private_key = normalizePrivateKey(serviceAccount.private_key);
  }

  if (serviceAccount.privateKey) {
    serviceAccount.privateKey = normalizePrivateKey(serviceAccount.privateKey);
  }

  return serviceAccount;
}

function parseServiceAccountBase64(value) {
  if (!value) {
    return null;
  }

  return parseServiceAccount(Buffer.from(value, 'base64').toString('utf8'));
}

function normalizePrivateKey(value) {
  return String(value || '').replace(/\\n/g, '\n');
}

function getServiceAccount(firebaseConfig) {
  const serviceAccountFromBase64 = parseServiceAccountBase64(firebaseConfig.serviceAccountBase64);

  if (serviceAccountFromBase64) {
    return serviceAccountFromBase64;
  }

  const serviceAccountFromJson = parseServiceAccount(firebaseConfig.serviceAccountJson);

  if (serviceAccountFromJson) {
    return serviceAccountFromJson;
  }

  if (firebaseConfig.projectId && firebaseConfig.clientEmail && firebaseConfig.privateKey) {
    return {
      projectId: firebaseConfig.projectId,
      clientEmail: firebaseConfig.clientEmail,
      privateKey: normalizePrivateKey(firebaseConfig.privateKey),
    };
  }

  return null;
}

function getCredential(firebaseConfig, admin) {
  const serviceAccount = getServiceAccount(firebaseConfig);

  if (serviceAccount) {
    return admin.credential.cert(serviceAccount);
  }

  return admin.credential.applicationDefault();
}

function createFirebaseDb(firebaseConfig) {
  const admin = require('firebase-admin');
  const app = admin.apps.length
    ? admin.app()
    : admin.initializeApp({
      credential: getCredential(firebaseConfig, admin),
      databaseURL: firebaseConfig.databaseURL,
    });

  return guarded(app.database());
}

// O Firebase chama a função de uma gravação protegida primeiro com o que já está na memória dele: quase sempre `null`,
// mesmo quando existe um valor no servidor. Quem desiste nessa hora (devolve `undefined`) encerraria a gravação sem nunca
// olhar o valor de verdade, e um PIN certo seria recusado. Por isso a desistência por causa de um `null` é conferida:
// propor `null` faz o servidor responder com o que ele tem, e a função roda de novo se houver alguma coisa. No PostgreSQL
// isso não acontece: lá a função já recebe o valor guardado.
function guarded(database) {
  function transactionOn(reference) {
    return async (updateFunction) => {
      let gaveUp = false;
      // O `false` esconde a proposta das outras leituras até o servidor aceitar: ninguém vê um "não existe" que nunca foi.
      const { committed, snapshot } = await reference.transaction((current) => {
        const next = updateFunction(current);

        gaveUp = next === undefined;

        return gaveUp && current === null ? null : next;
      }, undefined, false);

      return { committed: committed && !gaveUp, snapshot };
    };
  }

  return {
    goOffline: () => database.goOffline(),
    ref(path) {
      const reference = database.ref(path);

      return Object.create(reference, { transaction: { value: transactionOn(reference) } });
    },
  };
}

function ref(db, path) {
  return db.ref(path);
}

async function get(reference) {
  return await reference.once('value');
}

async function once(reference, eventType = 'value') {
  return await reference.once(eventType);
}

async function set(reference, value) {
  return await reference.set(value);
}

async function update(reference, value) {
  return await reference.update(value);
}

async function push(reference, value) {
  if (value === undefined) {
    return reference.push();
  }

  return await reference.push(value);
}

async function remove(reference) {
  return await reference.remove();
}

async function transaction(reference, updateFunction) {
  return await reference.transaction(updateFunction);
}

function getFirebaseOps() {
  return {
    get,
    once,
    push,
    ref,
    remove,
    set,
    transaction,
    update,
  };
}

module.exports = {
  createFirebaseDb,
  getFirebaseOps,
  get,
  guarded,
  once,
  push,
  ref,
  remove,
  set,
  transaction,
  update,
};
