'use strict';

const { SUBJECT: OWN_ACCOUNT } = require('../../bot/account-notices');
const { toCents } = require('../../bot/finance-utils');
const { summaryOf } = require('../../social/notice-summary');
const { paymentsOf } = require('../../social/payments-view');
const { viewRequest } = require('../../social/charge-view');

// O que uma notificação conta, em inglês para o painel poder escolher um ícone, e em português no `text`, pronto para
// mostrar. `resource` é o que abrir quando a pessoa toca nela; null quando aquilo não existe mais.
const TYPES = {
  ajuste_aceito: 'amount_increase_accepted',
  ajuste_pedido: 'amount_increase_requested',
  ajuste_recusado: 'amount_increase_refused',
  amizade_aceita: 'friend_request_accepted',
  amizade_pedida: 'friend_request_received',
  amizade_recusada: 'friend_request_declined',
  cobranca_aceita: 'charge_accepted',
  cobranca_cancelada: 'charge_cancelled',
  cobranca_contestada: 'charge_contested',
  cobranca_mantida: 'charge_amount_kept',
  cobranca_nova: 'charge_received',
  cobranca_novo_valor: 'charge_amount_changed',
  cobranca_recusada: 'charge_refused',
  cobranca_reduzida: 'charge_amount_lowered',
  compensacao_aceita: 'settlement_accepted',
  compensacao_proposta: 'settlement_proposed',
  compensacao_recusada: 'settlement_declined',
  convite_entregue: 'friend_invite_delivered',
  divida_anotada: 'debt_recorded',
  fatura_fechada: 'invoice_closed',
  fatura_vence: 'invoice_due',
  faturas_fechadas: 'invoices_closed',
  lembrete: 'reminder',
  limite_passado: 'limit_exceeded',
  meta_alcancada: 'goal_reached',
  pagamento_confirmado: 'payment_confirmed',
  pagamento_informado: 'payment_reported',
  pagamento_nao_reconhecido: 'payment_not_recognized',
  pagamento_negado: 'payment_denied',
  plano_combinado: 'payment_plan_agreed',
  plano_proposto: 'payment_plan_proposed',
  plano_recusado: 'payment_plan_declined',
  promessa: 'payment_promised',
  valor_aceito: 'contest_approved',
};

// Depois de aceita, a amizade se abre como um amigo, e não como um pedido.
const isRequest = (tipo) => tipo === 'amizade_pedida' || tipo === 'convite_entregue';

function createNoticeJson(world, { friendRequests }) {
  const { ids, me } = world;
  const at = (kind, base, id) => ({ kind, id, path: `${base}/${id}` });
  const payments = new Map(paymentsOf(world.lists).map((payment) => [payment.id, payment]));

  function subjectOf({ assunto, de, pedido, tipo, titulo = null }) {
    if (assunto === OWN_ACCOUNT) {
      return { resource: null, title: titulo };
    }

    if (assunto === 'amizade') {
      const isOpen = isRequest(tipo) && friendRequests.has(pedido);
      const isFriend = world.friends.some(({ estado, tag }) => tag === de && estado === 'ativa');

      return { resource: isOpen ? at('friend_request', '/friend-requests', ids.request(me.tag, pedido)) : isFriend ? at('friend', '/friends', ids.person(me.tag, de)) : null, title: null };
    }

    if (assunto === 'compensacao') {
      return { resource: at('settlement', '/settlements', ids.settlement(pedido)), title: null };
    }

    const payment = payments.get(pedido);
    const request = world.requestBy(pedido) || (payment ? world.requests.find(({ charges }) => charges.some(({ id }) => id === payment.parts[0].charge.id)) : null);
    const title = request ? viewRequest(request.charges, me.tag, world.day).title : null;
    const more = payment ? new Set(payment.parts.map(({ charge }) => viewRequest([charge], me.tag, world.day).id)).size - 1 : 0;

    return {
      resource: payment ? at('payment', '/payments', ids.payment(pedido)) : request ? at('charge', '/charges', request.publicId) : null,
      title: title && more > 0 ? `${title} e mais ${more === 1 ? 'uma conta' : `${more} contas`}` : title,
    };
  }

  // Null para um aviso que esta versão não sabe contar.
  return function noticeJson(notice) {
    const { de, em, id, lidaEm = null, tipo, valor = null } = notice;
    const person = de === me.tag ? null : world.personOf(de);
    const { resource, title } = subjectOf(notice);
    const text = summaryOf({ tipo, valor }, { title, who: person?.name });

    return text && TYPES[tipo] ? { id, type: TYPES[tipo], text, person, amountCents: valor ? toCents(valor) : null, at: em, readAt: lidaEm, resource } : null;
  };
}

module.exports = { TYPES, createNoticeJson };
