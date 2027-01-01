'use strict';

const axios = require('axios');

// Devolve se saiu (`sendMessage`) ou se saiu e com qual id (`sendMessage.tracked`): é pelo id que o bot
// reconhece depois a que mensagem a pessoa respondeu. Os botões da Evolution não funcionam de forma estável
// no WhatsApp comum, então quem vai é sempre o texto, que já traz as opções numeradas.
function createSendMessage(config, safeLog) {
  const failed = { id: null, ok: false };

  async function tracked(phone, message) {
    try {
      if (!message) {
        console.log('⚠️ sendMessage chamado sem mensagem.');
        return failed;
      }

      console.log(`📤 Tentando enviar para ${safeLog.maskPhone(phone)}: ${safeLog.logText(message)}`);

      const cleanPhone = String(phone || '').replace(/\D/g, '');
      const url = `${config.evolutionApiUrl}/message/sendText/${config.evolutionInstance}`;

      console.log('📤 Evolution URL:', url);
      console.log('📤 Evolution instance:', config.evolutionInstance);
      console.log('📤 Evolution number:', safeLog.maskPhone(cleanPhone));

      const response = await axios.post(
        url,
        {
          // Sem isto, a Evolution 2.4.0 monta uma miniatura para cada link, e o celular descarta a mensagem inteira sem avisar:
          // ela aparece como enviada e entregue, e a pessoa nunca vê. https://github.com/evolution-foundation/evolution-api/issues/2762
          linkPreview: false,
          number: cleanPhone,
          text: message,
        },
        {
          headers: {
            'Content-Type': 'application/json',
            apikey: config.evolutionApiKey,
          },
          timeout: 15000,
          validateStatus: () => true,
        }
      );

      console.log('📨 Evolution status:', response.status);

      // O corpo da resposta pode repetir telefone e texto: nunca vai para o log.
      if (response.status >= 400) {
        console.error('❌ Evolution recusou envio:', response.status);
        return failed;
      }

      const id = response.data?.key?.id;

      return { id: typeof id === 'string' && id ? id : null, ok: true };
    } catch (e) {
      console.error('Erro ao enviar msg:', e.response?.status || e.code || 'sem status');
      return failed;
    }
  }

  return Object.assign(async function sendMessage(phone, message) {
    return (await tracked(phone, message)).ok;
  }, { tracked });
}

module.exports = {
  createSendMessage,
};
