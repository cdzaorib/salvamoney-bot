'use strict';

const { errorSummary } = require('../error-summary');

// Servidor MCP (Model Context Protocol) mínimo, sem estado: cada pedido HTTP traz uma mensagem
// JSON-RPC e recebe uma resposta JSON. Só ferramentas, e só de leitura.
// Segue a especificação de 2025-11-25 (transporte "Streamable HTTP"), que aceita resposta em JSON
// para servidores que não precisam de fluxo de eventos.
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const LATEST = VERSIONS[0];
// Sem o cabeçalho de versão, a especificação manda supor esta.
const ASSUMED = '2025-03-26';
const ERRORS = { internal: -32603, invalidParams: -32602, invalidRequest: -32600, methodNotFound: -32601, parse: -32700 };
const READ_ONLY = { destructiveHint: false, idempotentHint: true, openWorldHint: false, readOnlyHint: true };

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const validId = (id) => typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
const failure = (id, code, message) => ({ error: { code, message }, id: validId(id) ? id : null, jsonrpc: '2.0' });
const textResult = (data) => ({ content: [{ text: JSON.stringify(data), type: 'text' }], structuredContent: data });
const toolError = (message) => ({ content: [{ text: message, type: 'text' }], isError: true });

// tools: [{ name, title, description, inputSchema, scope, parse(args) → { error } | { value }, run(value, context) }]
function createMcpServer({ instructions = '', logger = console, name, title = name, tools = [], version }) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const allowed = (tool, scopes) => !tool.scope || scopes.includes(tool.scope);

  async function call(params, context) {
    const tool = isObject(params) && typeof params.name === 'string' ? byName.get(params.name) : null;

    if (!tool || !allowed(tool, context.scopes)) {
      return { error: { code: ERRORS.invalidParams, message: `Ferramenta desconhecida ou não liberada para esta chave: ${String(params?.name ?? '').slice(0, 60)}` } };
    }

    if (params.arguments !== undefined && !isObject(params.arguments)) {
      return { error: { code: ERRORS.invalidParams, message: 'arguments precisa ser um objeto.' } };
    }

    // Argumento errado é erro da ferramenta, não do protocolo: quem chama consegue corrigir e tentar de novo.
    const parsed = tool.parse(params.arguments || {});

    if (parsed.error) {
      return { result: toolError(parsed.error) };
    }

    try {
      return { result: textResult(await tool.run(parsed.value, context)) };
    } catch (error) {
      // No registro fica só o tipo do erro; para quem chamou, nem isso.
      logger.error('[mcp] falha na ferramenta', tool.name, errorSummary(error));

      return { result: toolError('Não consegui buscar esses dados agora. Tente de novo em instantes.') };
    }
  }

  // Devolve a resposta JSON-RPC, ou null quando a mensagem não pede resposta (notificação).
  async function handle(message, context) {
    // Mensagem que nem é JSON-RPC: o erro vai sem id, e o transporte responde com erro de HTTP.
    if (!isObject(message) || message.jsonrpc !== '2.0') {
      return failure(null, ERRORS.invalidRequest, 'Mensagem JSON-RPC 2.0 inválida.');
    }

    // Resposta do cliente a um pedido do servidor: este servidor não faz pedidos, então só confirma.
    if (message.method === undefined && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))) {
      return null;
    }

    if (typeof message.method !== 'string') {
      return failure(null, ERRORS.invalidRequest, 'Falta o campo method.');
    }

    if (!Object.hasOwn(message, 'id')) {
      return null;
    }

    if (!validId(message.id)) {
      return failure(null, ERRORS.invalidRequest, 'O id precisa ser um texto ou um número.');
    }

    const reply = (result) => ({ id: message.id, jsonrpc: '2.0', result });

    switch (message.method) {
      case 'initialize': {
        const wanted = message.params?.protocolVersion;

        return reply({
          capabilities: { tools: {} },
          ...(instructions ? { instructions } : {}),
          // A versão pedida, se este servidor a conhece; senão, a mais nova que ele conhece.
          protocolVersion: VERSIONS.includes(wanted) ? wanted : LATEST,
          serverInfo: { name, title, version },
        });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({
          tools: tools.filter((tool) => allowed(tool, context.scopes)).map(({ description, inputSchema, name: toolName, title: toolTitle }) => ({
            annotations: { ...READ_ONLY, title: toolTitle }, description, inputSchema, name: toolName, title: toolTitle,
          })),
        });
      case 'tools/call': {
        const outcome = await call(message.params, context);

        return outcome.error ? failure(message.id, outcome.error.code, outcome.error.message) : reply(outcome.result);
      }
      default:
        return failure(message.id, ERRORS.methodNotFound, `Método não disponível: ${message.method.slice(0, 60)}`);
    }
  }

  return { handle };
}

module.exports = { ASSUMED, ERRORS, LATEST, VERSIONS, createMcpServer };
