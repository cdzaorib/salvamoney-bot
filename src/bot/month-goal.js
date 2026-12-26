'use strict';

const { fromCents, toCents } = require('./finance-utils');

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
    .map(([id, { criadoEm, data, destino, pagamento, para, valor }]) => ({
      cents: toCents(valor), date: data, destino, em: criadoEm, id, pagamento: pagamento === true, para,
    }));
}

// Valor negativo é retirada. Devolve a mudança em vez de gravar, para entrar junto com o resto.
function newSaving({ cents, destino, now, para = '', today }) {
  const id = `e${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  return {
    [`economias/${id}`]: { criadoEm: now.toISOString(), data: today, destino, valor: fromCents(cents), ...(para ? { para: para.slice(0, 40) } : {}) },
  };
}

function savedTowardsGoal(savings, { from, to = '9999' }) {
  return savings.filter(({ date, destino }) => destino !== 'anual' && date >= from && date < to)
    .reduce((total, { cents }) => total + cents, 0);
}

module.exports = { goalCents, listSavings, monthGoal, newSaving, savedTowardsGoal };
