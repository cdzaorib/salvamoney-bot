'use strict';

const { createPluggyClient } = require('../pluggy-client');
const { createPluggyLinkClient, isItemId } = require('../pluggy-link-client');

// O Pluggy atrás do contrato comum. Nada muda no que ele faz: a tela do banco é a dele, a senha é
// digitada lá dentro, e daqui só saem consultas.
function createPluggyProvider({ clientId = '', clientSecret = '', fetchImpl = fetch, includeSandbox = false, now = () => new Date() } = {}) {
  const linker = createPluggyLinkClient({ clientId, clientSecret, fetchImpl });
  const reader = createPluggyClient({ fetchImpl, now });

  return {
    capabilities: { connect: 'widget', payments: false, read: true, simulated: false, webhooks: true },
    closeConnection: async (id) => await linker.deleteItem(id),
    // As chaves ficam junto dos ids só dentro do servidor, a caminho do leitor.
    connectionOf: (ids) => ({ clientId, clientSecret, itemIds: ids }),
    async describeConnection(id) {
      const item = await linker.getItem(id);

      return item?.id === id ? { clientRef: String(item.clientUserId || ''), id, institution: String(item.connector?.name || '') } : null;
    },
    // Quem foi cadastrado direto no servidor (Meu Pluggy) traz as próprias chaves na conexão.
    fetchSnapshot: async (connection, period) => await reader.fetchSnapshot(connection, period),
    isConnectionId: isItemId,
    isReady: Boolean(clientId && clientSecret),
    label: 'Pluggy',
    name: 'pluggy',
    async startConnection({ avoidDuplicates, clientRef, connectionId = null, noticeUrl, redirectUri }) {
      return {
        accessToken: await linker.createConnectToken({ avoidDuplicates, clientUserId: clientRef, itemId: connectionId, noticeUrl, redirectUri }),
        includeSandbox: includeSandbox === true,
        mode: 'widget',
      };
    },
  };
}

module.exports = { createPluggyProvider };
