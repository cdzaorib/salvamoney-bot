'use strict';

const { errorSummary } = require('../error-summary');

// O caminho de uma mensagem recebida, igual para qualquer provedor de WhatsApp: descarta a
// repetida, entrega ao bot e envia a resposta. Cada provedor só traduz o que recebeu para
// { phone, text, mediaInfo, messageId, botPhone } e sabe enviar um texto.
function createInboundHandler({ botService, messageDedupe, safeLog, sendMessage }) {
  const { logText, maskPhone } = safeLog;

  return async function handleInbound({ botPhone = '', mediaInfo = null, messageId, phone, text = '' }) {
    try {
      if (!phone) {
        console.log('⚠️ Webhook sem phone.');
        return;
      }

      if (!text && !mediaInfo?.type) {
        console.log('⚠️ Webhook sem texto/mídia.');
        return;
      }

      if (messageDedupe.isDuplicateMessage(messageId)) {
        console.log('ℹ️ Mensagem duplicada ignorada:', messageId);
        return;
      }

      console.log(`📩 [${maskPhone(phone)}] ${text ? logText(text) : `[${mediaInfo.type}]`}`);

      // O número do próprio bot vai junto: é com ele que o convite para um amigo ganha o link certo.
      const reply = await botService.processarMensagem(phone, text, mediaInfo, { ...(botPhone ? { botPhone } : {}), messageId });

      console.log('🤖 Resposta gerada:', reply ? logText(reply, 500) : 'SEM RESPOSTA');

      if (reply) {
        console.log('📤 Chamando sendMessage...');
        await sendMessage(phone, reply, messageId);
        console.log('✅ sendMessage finalizado.');
      } else {
        console.log('⚠️ Não enviou porque resposta veio vazia.');
      }
    } catch (err) {
      console.error('Erro no webhook:', errorSummary(err));
    }
  };
}

module.exports = { createInboundHandler };
