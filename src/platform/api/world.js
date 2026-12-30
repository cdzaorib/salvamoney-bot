'use strict';

const { firstName } = require('../../bot/finance-utils');
const { requestIdOf } = require('../../social/charge-ledger');
const { groupBy } = require('../../social/charge-view');
const { createChargeJson } = require('./charge-json');
const { ApiError } = require('./kit');

// O que uma rota precisa saber sobre quem pediu, lido uma vez por pedido: as contas com os amigos e como cada pessoa
// aparece para ela. Um identificador que não está aqui é de outra pessoa, ou não existe: a resposta é a mesma, 404.
function createWorlds({ bills, ids, social, todayIso }) {
  // `me` vem sempre da sessão do aparelho: { tag, phone }.
  async function look(me) {
    const [friends, { received, sent }] = await Promise.all([social.list(me.tag), bills ? bills.charges.listOf(me.tag) : { received: [], sent: [] }]);
    const day = todayIso();
    const people = new Map();
    const know = (tag, name, isFriend) => {
      if (tag && !people.has(tag)) {
        people.set(tag, { id: ids.person(me.tag, tag), isFriend, name });
      }
    };

    // Quem já não é amigo continua com o apelido que tinha: as contas com ele não somem.
    friends.forEach((friend) => know(friend.tag, social.nameOf(friend), friend.estado === 'ativa'));
    received.forEach(({ nomeOrigem, tagOrigem }) => know(tagOrigem, firstName(nomeOrigem) || 'Alguém', false));
    sent.forEach(({ nomeDestino, tagDestino }) => know(tagDestino, firstName(nomeDestino) || 'Alguém', false));

    const personOf = (tag, name) => {
      know(tag, firstName(name) || 'Alguém', false);

      return people.get(tag) || null;
    };
    const tags = new Map([...people].map(([tag, { id }]) => [id, tag]));
    const requests = [...groupBy([...received, ...sent], requestIdOf)].map(([id, charges]) => ({ charges, id, publicId: ids.charge(id), role: charges[0].tagDestino === me.tag ? 'debtor' : 'creditor' }));
    const json = createChargeJson({ day, ids, personOf, planObstacle: bills?.plans.obstacle, viewer: me.tag });

    return {
      ...json,
      day,
      friends,
      ids,
      lists: { received, sent },
      me,
      personOf,
      requestBy: (requestId) => requests.find(({ id }) => id === requestId) || null,
      requests,
      // Uma cobrança da pessoa, pelo identificador público.
      requestOf(publicId) {
        const found = requests.find((request) => request.publicId === publicId);

        if (!found) {
          throw new ApiError(404, 'not_found');
        }

        return found;
      },
      // Quem é a pessoa de um `personId`, entre os amigos e quem tem contas com quem pediu.
      tagOf(personId) {
        const tag = tags.get(personId);

        if (!tag) {
          throw new ApiError(404, 'person_not_found');
        }

        return tag;
      },
    };
  }

  return { look };
}

module.exports = { createWorlds };
