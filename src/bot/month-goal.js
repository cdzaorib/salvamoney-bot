'use strict';

const { toCents } = require('./finance-utils');

// A meta criada para um mês vale mais que a meta que se repete todo mês.
function monthGoal(profile, saved) {
  const recurring = Number(profile?.metaMensal);

  return recurring > 0 && saved?.ativo !== false && !(Number(saved?.valorMeta) > 0)
    ? { ativo: true, descricao: 'Economia mensal', valorMeta: recurring }
    : saved;
}

function goalCents(profile, saved) {
  const goal = monthGoal(profile, saved);

  return goal && goal.ativo !== false ? Math.max(toCents(goal.valorMeta), 0) : 0;
}

// O que foi anotado com "guardei". Reserva para despesa anual tem conta própria.
function listSavings(savings) {
  return Object.entries(savings || {}).filter(([, item]) => item?.data && Number(item.valor))
    .map(([id, { criadoEm, data, destino, valor }]) => ({ cents: toCents(valor), date: data, destino, em: criadoEm, id }));
}

function savedTowardsGoal(savings, { from, to = '9999' }) {
  return savings.filter(({ date, destino }) => destino !== 'anual' && date >= from && date < to)
    .reduce((total, { cents }) => total + cents, 0);
}

module.exports = { goalCents, listSavings, monthGoal, savedTowardsGoal };
