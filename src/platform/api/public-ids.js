'use strict';

const { createHmac, randomBytes } = require('node:crypto');

// Os identificadores que saem na API. Os do banco levam dentro deles o código interno das pessoas (uma cobrança é
// `<divisão>_<código>_<parcela>`), e esse código não sai daqui. No lugar dele vai um resumo feito com uma chave do
// servidor: não muda nunca, não dá para desfazer e não diz nada sobre ninguém.
//
// Um identificador não é uma permissão: cada rota procura só entre o que já é da pessoa que pediu.
const PATH = 'plataforma/chaves/ids';
const PUBLIC_ID = /^[a-z]{3}_[\w-]{22}$/;

function idsWith(salt) {
  const digest = (...parts) => createHmac('sha256', salt).update(parts.join('|')).digest().subarray(0, 16).toString('base64url');
  const make = (prefix) => (...parts) => `${prefix}_${digest(prefix, ...parts)}`;

  return {
    // O que é das duas pessoas tem o mesmo identificador para as duas.
    charge: make('chg'),
    installment: make('ins'),
    payment: make('pay'),
    plan: make('ppl'),
    recurring: make('rec'),
    settlement: make('stl'),
    split: make('spl'),
    // Estes mudam para cada um que olha (o primeiro parâmetro): comparando o que veem, dois amigos não descobrem que
    // conhecem a mesma pessoa.
    expense: make('exp'),
    message: make('msg'),
    pending: make('pnd'),
    person: make('per'),
    request: make('frq'),
    // O código interno de algo criado por um pedido da API. O mesmo pedido, repetido, chega no mesmo código.
    internal: (...parts) => digest('interno', ...parts).replace(/-/g, '_'),
  };
}

function createPublicIds({ db, firebaseOps, now = () => new Date() }) {
  const { get, ref, transaction } = firebaseOps;
  let ids = null;

  // A chave nasce uma vez e fica no banco. Dois servidores que começam juntos ficam com a mesma.
  async function saltOf() {
    const saved = (await get(ref(db, PATH))).val()?.sal;

    if (saved) {
      return saved;
    }

    const fresh = { criadoEm: now().toISOString(), sal: randomBytes(32).toString('base64url') };
    const { snapshot } = await transaction(ref(db, PATH), (current) => (current?.sal ? current : fresh));

    return snapshot.val().sal;
  }

  return {
    load: async () => {
      ids = ids || idsWith(await saltOf());

      return ids;
    },
  };
}

module.exports = { PATH, PUBLIC_ID, createPublicIds };
