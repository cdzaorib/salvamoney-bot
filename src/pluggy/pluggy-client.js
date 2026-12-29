'use strict';

// Cliente mínimo da API do Pluggy (Open Finance). Só leitura de dados e gestão
// da conexão: nenhuma chamada movimenta dinheiro. Nunca registra credenciais,
// chaves ou corpo de resposta em log.

const DEFAULT_BASE_URL = 'https://api.pluggy.ai';
const API_KEY_FALLBACK_TTL_MS = 100 * 60 * 1000;
const API_KEY_SAFETY_MS = 60 * 1000;
const MAX_PAGES = 40;
const PAGE_SIZE = 500;
// Ids vão no caminho da URL: só letras, números e hífen (UUID).
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9-]{5,79}$/;

function pluggyError(code, { status = null, apiCode = null } = {}) {
  const error = new Error(`pluggy_${code}`);

  error.code = code;
  error.status = status;
  error.apiCode = apiCode;

  return error;
}

function safeId(value) {
  const id = String(value || '').trim();

  if (!SAFE_ID.test(id)) {
    throw pluggyError('invalid_id');
  }

  return id;
}

// Lê a expiração do JWT sem validar a assinatura (só para saber quando renovar).
function jwtExpiresAt(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));

    return Number.isFinite(Number(payload?.exp)) ? Number(payload.exp) * 1000 : null;
  } catch (_) {
    return null;
  }
}

function normalizeError(err) {
  if (err?.code && String(err.message || '').startsWith('pluggy_')) {
    return err;
  }

  const status = err?.response?.status || null;
  const apiCode = err?.response?.data?.codeDescription || err?.response?.data?.code || null;

  if (err?.code === 'ECONNABORTED' || err?.code === 'ETIMEDOUT') {
    return pluggyError('timeout');
  }

  if (status === 401 || status === 403) {
    return pluggyError('unauthorized', { apiCode, status });
  }

  if (status === 404) {
    return pluggyError('not_found', { apiCode, status });
  }

  if (status === 429) {
    return pluggyError('rate_limited', { apiCode, status });
  }

  if (status) {
    return pluggyError(status >= 500 ? 'unavailable' : 'request_failed', { apiCode, status });
  }

  return pluggyError('network');
}

function createPluggyClient({ config, httpClient, now = () => new Date(), sleep }) {
  const settings = config?.pluggy || {};
  const http = httpClient || require('axios');
  const baseUrl = String(settings.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const timeout = settings.timeoutMs || 15000;
  const wait = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let apiKey = null;
  let apiKeyExpiresAt = 0;
  let authenticating = null;

  function isConfigured() {
    return Boolean(settings.clientId && settings.clientSecret);
  }

  async function authenticate() {
    if (!isConfigured()) {
      throw pluggyError('not_configured');
    }

    try {
      const response = await http.request({
        data: { clientId: settings.clientId, clientSecret: settings.clientSecret, nonExpiring: false },
        headers: { 'Content-Type': 'application/json' },
        // Nunca segue redirecionamento: as credenciais não podem sair da origem da API.
        maxRedirects: 0,
        method: 'post',
        timeout,
        url: `${baseUrl}/auth`,
      });
      const key = response?.data?.apiKey;

      if (!key) {
        throw pluggyError('unauthorized');
      }

      apiKey = key;
      apiKeyExpiresAt = (jwtExpiresAt(key) || now().getTime() + API_KEY_FALLBACK_TTL_MS) - API_KEY_SAFETY_MS;

      return apiKey;
    } catch (err) {
      apiKey = null;
      throw normalizeError(err);
    }
  }

  async function getApiKey() {
    if (apiKey && now().getTime() < apiKeyExpiresAt) {
      return apiKey;
    }

    // Chamadas simultâneas compartilham a mesma autenticação.
    authenticating ||= authenticate().finally(() => {
      authenticating = null;
    });

    return await authenticating;
  }

  async function send({ data, method, params, path }) {
    const key = await getApiKey();

    return await http.request({
      data,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-API-KEY': key },
      maxRedirects: 0,
      method,
      params,
      timeout,
      url: `${baseUrl}/${path}`,
    });
  }

  async function request(method, path, { data, params } = {}) {
    const isRead = method === 'get';
    let attempt = 0;
    let renewed = false;

    while (true) {
      attempt += 1;

      try {
        return (await send({ data, method, params, path }))?.data;
      } catch (err) {
        const error = normalizeError(err);

        // Chave vencida antes do previsto: renova uma vez, sem gastar uma tentativa.
        if (error.code === 'unauthorized' && !renewed && apiKey) {
          renewed = true;
          apiKey = null;
          attempt -= 1;
          continue;
        }

        // Só repete leituras (uma escrita pode já ter sido processada) e limites de taxa.
        if (attempt < 3 && (error.code === 'rate_limited' || (isRead && ['network', 'timeout', 'unavailable'].includes(error.code)))) {
          await wait(400 * attempt);
          continue;
        }

        throw error;
      }
    }
  }

  // Token de curta duração usado pelo widget Pluggy Connect no navegador do usuário.
  async function createConnectToken({ clientUserId, itemId, webhookUrl } = {}) {
    const options = { avoidDuplicates: true };

    if (clientUserId) {
      options.clientUserId = String(clientUserId);
    }

    if (webhookUrl) {
      options.webhookUrl = String(webhookUrl);
    }

    const body = { options };

    if (itemId) {
      body.itemId = safeId(itemId);
    }

    const response = await request('post', 'connect_token', { data: body });

    if (!response?.accessToken) {
      throw pluggyError('request_failed');
    }

    return response.accessToken;
  }

  async function getItem(itemId) {
    return await request('get', `items/${safeId(itemId)}`);
  }

  // Pede ao Pluggy uma nova coleta de dados no banco.
  async function refreshItem(itemId) {
    return await request('patch', `items/${safeId(itemId)}`, { data: {} });
  }

  async function deleteItem(itemId) {
    try {
      await request('delete', `items/${safeId(itemId)}`);
    } catch (err) {
      // Já não existe no Pluggy: o objetivo (não haver dados lá) está cumprido.
      if (err.code !== 'not_found') {
        throw err;
      }
    }
  }

  async function listAccounts(itemId) {
    const response = await request('get', 'accounts', { params: { itemId: safeId(itemId) } });

    return Array.isArray(response?.results) ? response.results : [];
  }

  async function listInvestments(itemId) {
    const results = [];

    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const response = await request('get', 'investments', { params: { itemId: safeId(itemId), page, pageSize: PAGE_SIZE } });

      results.push(...(Array.isArray(response?.results) ? response.results : []));

      if (!response?.totalPages || page >= response.totalPages) {
        break;
      }
    }

    return results;
  }

  async function listTransactionsByPage(accountId, { from, to }) {
    const results = [];

    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const response = await request('get', 'transactions', {
        params: { accountId, from, page, pageSize: PAGE_SIZE, to },
      });

      results.push(...(Array.isArray(response?.results) ? response.results : []));

      if (!response?.totalPages || page >= response.totalPages) {
        break;
      }
    }

    return results;
  }

  // Transações de uma conta no período (datas "AAAA-MM-DD"). Usa a paginação por
  // cursor e recorre à paginação por página se o endpoint novo não existir.
  async function listTransactions(accountId, { from, to } = {}) {
    const id = safeId(accountId);
    const results = [];
    let after;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      let response;

      try {
        response = await request('get', 'v2/transactions', {
          params: { accountId: id, after, dateFrom: from, dateTo: to },
        });
      } catch (err) {
        if (err.code === 'not_found' && page === 0) {
          return await listTransactionsByPage(id, { from, to });
        }

        throw err;
      }

      results.push(...(Array.isArray(response?.results) ? response.results : []));

      const next = response?.next ? new URL(String(response.next), `${baseUrl}/`).searchParams.get('after') : null;

      if (!next || next === after) {
        break;
      }

      after = next;
    }

    return results;
  }

  return {
    createConnectToken,
    deleteItem,
    getItem,
    isConfigured,
    listAccounts,
    listInvestments,
    listTransactions,
    refreshItem,
  };
}

module.exports = {
  createPluggyClient,
  jwtExpiresAt,
  pluggyError,
  safeId,
};
