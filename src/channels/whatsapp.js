'use strict';

const { createSendMessage } = require('../providers/whatsapp');
const { WEBHOOK_PATH, createCloudClient, registerCloudWebhook } = require('./whatsapp-cloud');

// O canal do WhatsApp, com o provedor escolhido em WHATSAPP_PROVIDER:
// - evolution (padrão): a Evolution API, como sempre foi;
// - cloud: a API oficial do WhatsApp, da Meta.
// O resto do bot só conhece sendMessage(telefone, texto) e o caminho de uma mensagem recebida.
function createWhatsAppChannel({ config, safeLog }) {
  if (config.whatsapp.provider !== 'cloud') {
    return { name: 'evolution', registerWebhook() {}, sendMessage: createSendMessage(config, safeLog) };
  }

  const client = createCloudClient({ cloud: config.whatsapp.cloud, safeLog });

  return {
    name: 'cloud',
    registerWebhook: ({ app, handleInbound }) => registerCloudWebhook({ app, client, cloud: config.whatsapp.cloud, handleInbound }),
    sendMessage: client.sendMessage,
  };
}

// O corpo exato do pedido, que a assinatura da Meta cobre. Só é guardado para o webhook dela.
function keepRawBody(req, _res, buffer) {
  if (req.path === WEBHOOK_PATH) {
    req.rawBody = buffer;
  }
}

module.exports = { createWhatsAppChannel, keepRawBody };
