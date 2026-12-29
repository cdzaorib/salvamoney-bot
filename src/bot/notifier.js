'use strict';

// Aviso para outra pessoa. Uma falha no envio nunca desfaz o que já foi gravado.
function createNotifier({ logger = console, notificationSender }) {
  return async function notify(phone, message) {
    if (!phone || !message || typeof notificationSender !== 'function') {
      return false;
    }

    try {
      return (await notificationSender(phone, message)) !== false;
    } catch (_) {
      logger.warn?.('[notificacao] falha ao enviar notificação.');
      return false;
    }
  };
}

module.exports = { createNotifier };
