'use strict';

// O que a Meta conta sobre cada mensagem que saiu: enviada, entregue, lida ou não entregue. Aqui ficam só o id, a
// situação e o assunto, nunca o texto.
//
// O registro é pequeno e vive na memória, porque serve para duas coisas: não repetir a mesma notícia (a Meta reenvia) e
// saber de que assunto era a mensagem que não chegou. Depois de um reinício, a notícia ainda chega, sem o assunto. E o id
// não deve ir para o log nem para um registro comum do banco: ele traz o telefone da pessoa, só codificado.
const MAX_KEPT = 5000;
// As notícias podem chegar fora de ordem, e quem usa dois aparelhos pode gerar "entregue" e "não entregue" para a mesma
// mensagem. Entregue vale mais: a pessoa recebeu.
const ORDER = { sent: 1, failed: 2, delivered: 3, read: 4 };

function createDeliveryLog({ max = MAX_KEPT } = {}) {
  const kept = new Map();

  function keep(id, entry) {
    kept.delete(id);
    kept.set(id, entry);

    if (kept.size > max) {
      kept.delete(kept.keys().next().value);
    }
  }

  // Uma mensagem que a Meta aceitou. Aceitar não é entregar: a confirmação vem pelo webhook, às vezes antes de a
  // resposta deste envio chegar.
  function sent(id, subject) {
    keep(id, { order: kept.get(id)?.order || 0, subject });
  }

  // Devolve a novidade, ou null quando ela é repetida, atrasada ou desconhecida.
  function heard({ errors, id, status } = {}) {
    const order = Object.hasOwn(ORDER, status) ? ORDER[status] : 0;
    const known = typeof id === 'string' ? kept.get(id) : null;

    if (typeof id !== 'string' || !id || order <= (known?.order || 0)) {
      return null;
    }

    keep(id, { order, subject: known?.subject || null });

    return { errorCode: status === 'failed' ? Number(errors?.[0]?.code) || null : null, id, status, subject: known?.subject || null };
  }

  return { heard, sent };
}

module.exports = { MAX_KEPT, createDeliveryLog };
