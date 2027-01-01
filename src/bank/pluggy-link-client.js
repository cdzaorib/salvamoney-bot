'use strict';

const PLUGGY_URL = 'https://api.pluggy.ai';
const TIMEOUT_MS = 15000;
// O id vai no caminho do endereço: só letras, números e hífen.
const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9-]{5,79}$/;

function isItemId(value) {
  return typeof value === 'string' && ITEM_ID.test(value);
}

// Cria, confere e encerra conexões. Quem lê as movimentações é o `pluggy-client`.
// O erro leva só o código da resposta: nada de chave, endereço ou conteúdo.
function createPluggyLinkClient({ clientId, clientSecret, fetchImpl = fetch, timeoutMs = TIMEOUT_MS }) {
  async function send(path, { body, headers = {}, method = 'GET' }) {
    const response = await fetchImpl(PLUGGY_URL + path, {
      ...(body ? { body: JSON.stringify(body) } : {}),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      throw Object.assign(new Error('Falha na chamada ao Pluggy.'), { status: response.status });
    }

    return response;
  }

  async function request(path, options = {}) {
    const { apiKey } = await (await send('/auth', { body: { clientId, clientSecret }, method: 'POST' })).json();

    if (typeof apiKey !== 'string' || !apiKey) {
      throw new Error('Credencial temporária ausente.');
    }

    return await send(path, { ...options, headers: { 'X-API-KEY': apiKey } });
  }

  function itemPath(id) {
    if (!isItemId(id)) {
      throw new Error('Conexão inválida.');
    }

    return `/items/${id}`;
  }

  return {
    // Autorização de curta duração para a tela do banco. `itemId` renova uma conexão que já existe.
    // `noticeUrl`: para onde o Pluggy avisa que a conexão terminou. `redirectUri`: para onde o celular volta depois do banco.
    // `avoidDuplicates`: o Pluggy recusa um banco que já foi conectado com os mesmos dados.
    async createConnectToken({ avoidDuplicates = true, clientUserId, itemId = null, noticeUrl = '', redirectUri = '' }) {
      const response = await request('/connect_token', {
        body: {
          ...(itemId ? { itemId } : {}),
          options: { avoidDuplicates, clientUserId, ...(redirectUri ? { oauthRedirectUri: redirectUri } : {}), ...(noticeUrl ? { webhookUrl: noticeUrl } : {}) },
        },
        method: 'POST',
      });
      const { accessToken } = await response.json();

      if (typeof accessToken !== 'string' || !accessToken) {
        throw new Error('Autorização da tela do banco ausente.');
      }

      return accessToken;
    },
    async deleteItem(id) {
      try {
        await request(itemPath(id), { method: 'DELETE' });
      } catch (error) {
        // Já não existe lá: era isso que se queria.
        if (error.status !== 404) {
          throw error;
        }
      }
    },
    getItem: async (id) => await (await request(itemPath(id))).json(),
  };
}

module.exports = { createPluggyLinkClient, isItemId };
