'use strict';

// Adaptador do Banco MCP (https://banco.mcp.ai). ESTADO: PARCIAL e NÃO SELECIONÁVEL.
//
// Só existe aqui o que a documentação pública confirma: abrir e consultar uma sessão de conexão e
// ler o aviso assinado de conexão criada. A leitura de contas e movimentações e o encerramento de
// uma conexão NÃO estão implementados, porque o formato das respostas não pôde ser lido (o contrato
// vivo fica em https://api.mcp.ai/api/openfinance/_openapi). Nada disto falou com o serviço real.
// O que foi confirmado, o que falta e as fontes: docs/open-finance.md.
const BASE_URL = 'https://api.mcp.ai';
const TIMEOUT_MS = 20000;
const SESSION_ID = /^cs_[A-Za-z0-9_-]{4,80}$/;
const INSTALL_ID = /^mi_[A-Za-z0-9_-]{4,80}$/;
const CONNECTION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{3,119}$/;
// Só o código aleatório que este servidor gera para cada pessoa: telefone, tag ou nome nunca passam.
const CLIENT_REF = /^[a-f0-9]{40}$/;
const STATUSES = new Set(['canceled', 'connected', 'error', 'pending']);

class NotConfirmedError extends Error {
  constructor(what) {
    super(`Banco MCP: ${what} ainda não foi implementado, porque o contrato real não pôde ser confirmado. Ver docs/open-finance.md.`);
    this.name = 'NotConfirmedError';
  }
}

function createBancoMcpProvider({ apiKey = '', baseUrl = BASE_URL, fetchImpl = fetch, installId = '', timeoutMs = TIMEOUT_MS } = {}) {
  async function call(method, path, body) {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      ...(body ? { body: JSON.stringify(body) } : {}),
      // A chave dá acesso ao workspace inteiro: só sai daqui, no cabeçalho, para o endereço do provedor.
      headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      method,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      // O corpo do erro não entra na mensagem: pode trazer dados de quem está conectando.
      throw new Error(`Banco MCP respondeu ${response.status}.`);
    }

    return await response.json();
  }

  // A sessão no formato que o resto do servidor usa. A resposta da criação traz { session, connect_url };
  // a da consulta "devolve a sessão", sem exemplo publicado: aceita-se a sessão dentro de `session` ou solta.
  function sessionOf(body) {
    const session = body?.session && typeof body.session === 'object' ? body.session : body;
    const status = String(session?.status || '');
    const connectionId = String(session?.connection_id || '');

    if (!SESSION_ID.test(String(session?.id || '')) || !STATUSES.has(status)) {
      throw new Error('Banco MCP devolveu uma sessão em formato inesperado.');
    }

    return {
      clientRef: String(session.client_ref || ''),
      // Só uma sessão concluída tem conexão.
      connectionId: status === 'connected' && CONNECTION_ID.test(connectionId) ? connectionId : '',
      id: session.id,
      status,
    };
  }

  return {
    capabilities: { connect: 'redirect', payments: false, read: false, simulated: false, webhooks: true },
    async closeConnection() {
      throw new NotConfirmedError('encerrar uma conexão');
    },
    connectionOf: (ids) => ({ itemIds: ids }),
    // A conexão só é atribuída a alguém pela sessão que ESTE servidor abriu (readSession) ou pelo
    // aviso assinado (parseEvent). Perguntar por um id solto não tem rota confirmada.
    async describeConnection() {
      return null;
    },
    async fetchSnapshot() {
      throw new NotConfirmedError('ler contas e movimentações');
    },
    isConnectionId: (value) => typeof value === 'string' && CONNECTION_ID.test(value),
    isReady: Boolean(apiKey && INSTALL_ID.test(installId)),
    label: 'Banco MCP',
    name: 'bancomcp',
    // O aviso de conexão criada. Vale só o da nossa instalação e com a referência que nós geramos.
    parseEvent(body) {
      if (body?.event !== 'connection.created' || body.install_id !== installId || !CLIENT_REF.test(String(body.client_ref || '')) ||
          !CONNECTION_ID.test(String(body.connection_id || ''))) {
        return null;
      }

      return { clientRef: body.client_ref, connectionId: body.connection_id, type: 'connection.created' };
    },
    async readSession(sessionId) {
      if (!SESSION_ID.test(String(sessionId || ''))) {
        throw new Error('Sessão de conexão inválida.');
      }

      return sessionOf(await call('GET', `/api/connect-sessions/${sessionId}`));
    },
    // Abre a sessão em que a pessoa autoriza o banco, na página do provedor. `clientRef` é um código
    // aleatório nosso: o provedor nunca recebe telefone, nome ou qualquer identificação da pessoa.
    async startConnection({ clientRef, redirectUri }) {
      if (!CLIENT_REF.test(String(clientRef || '')) || !/^https:\/\//.test(String(redirectUri || ''))) {
        throw new Error('Pedido de conexão inválido.');
      }

      const body = await call('POST', '/api/connect-sessions', { client_ref: clientRef, install_id: installId, redirect_uri: redirectUri });
      const session = sessionOf(body);
      const url = String(body.connect_url || '');

      // A pessoa só é levada para um endereço seguro, e a sessão tem de ser a do código que mandamos.
      if (!/^https:\/\//.test(url) || session.clientRef !== clientRef) {
        throw new Error('Banco MCP devolveu uma sessão em formato inesperado.');
      }

      return { mode: 'redirect', sessionId: session.id, url };
    },
  };
}

module.exports = { BASE_URL, NotConfirmedError, createBancoMcpProvider };
