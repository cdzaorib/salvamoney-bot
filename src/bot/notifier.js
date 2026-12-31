'use strict';

// Aviso para outra pessoa. Uma falha no envio nunca desfaz o que já foi gravado.
function createNotifier({ logger = console, notificationSender }) {
  // O canal que sabe informar o id da mensagem e mostrar botões oferece `tracked`; os outros só enviam o texto.
  const send = notificationSender?.tracked || notificationSender;

  // `extra` leva as respostas possíveis (`buttons`) e o texto sem elas (`text`), para o canal que tem botões. O
  // `message` já traz as opções por escrito. Devolve se saiu e o id da mensagem, quando o canal informa. `reason` só vem
  // quando repetir a mesma mensagem não adianta (ver o contrato em src/channels/whatsapp.js).
  async function tracked(phone, message, extra) {
    if (!phone || !message || typeof send !== 'function') {
      return { id: null, ok: false };
    }

    try {
      const sent = await send(phone, message, ...(extra ? [extra] : []));

      return sent && typeof sent === 'object'
        ? { id: sent.id || null, ok: sent.ok !== false, ...(sent.reason ? { reason: sent.reason } : {}) }
        : { id: null, ok: sent !== false };
    } catch (_) {
      logger.warn?.('[notificacao] falha ao enviar notificação.');
      return { id: null, ok: false };
    }
  }

  const notify = async (phone, message) => (await tracked(phone, message)).ok;

  return Object.assign(notify, { tracked });
}

module.exports = { createNotifier };
