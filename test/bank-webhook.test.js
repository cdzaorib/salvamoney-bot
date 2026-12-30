'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { resolveBankProvider } = require('../src/bank/providers');
const { NotConfirmedError, createBancoMcpProvider } = require('../src/bank/providers/bancomcp');
const { contractProblems } = require('../src/bank/providers/contract');
const { keepBankRawBody, registerBankWebhook } = require('../src/bank/webhook-receiver');
const { signWebhook, verifySignedWebhook } = require('../src/bank/webhook-signature');
const { createIdempotencyStore } = require('../src/services/idempotency-store');
const { createFakeFirebase } = require('./helpers/fake-firebase');

// Webhook assinado de provedor bancário e o adaptador do Banco MCP, limitado ao que a documentação
// pública confirma. Nada aqui fala com o serviço real: o "Banco MCP" destes testes é um dublê que
// segue os exemplos publicados.

const SECRET = 'segredo-de-teste-com-mais-de-16';
const INSTALL = 'mi_instalacao01';
const NOW = new Date('2026-12-22T15:00:00.000Z');
const REF = 'a'.repeat(40);
const created = (fields = {}) => Buffer.from(JSON.stringify({
  client_ref: REF, connection_id: 'conexao-123456', event: 'connection.created', install_id: INSTALL, mcp_slug: 'openfinance', total_connections: 1,
  ts: NOW.toISOString(), workspace_id: 'ws_exemplo', ...fields,
}));
const verify = (fields) => verifySignedWebhook({ now: NOW, rawBody: created(), secret: SECRET, ...fields });

test('assinatura: aceita só o corpo exato, assinado com o segredo combinado e dentro da janela', () => {
  const rawBody = created();
  const header = signWebhook({ at: NOW.getTime(), rawBody, secret: SECRET });

  assert.match(header, /^t=\d{13},v1=[0-9a-f]{64}$/);
  assert.deepEqual(verify({ header, rawBody }), { at: NOW.toISOString(), id: header.split('v1=')[1], ok: true });
  // Instante em segundos também serve: a unidade não é dita na documentação, e a assinatura cobre o texto de `t`.
  assert.equal(verify({ header: signWebhook({ at: Math.floor(NOW.getTime() / 1000), rawBody, secret: SECRET }), rawBody }).ok, true);

  // O mesmo JSON montado de novo tem outros bytes: não vale.
  const rebuilt = Buffer.from(JSON.stringify(JSON.parse(rawBody.toString()), null, 1));

  assert.deepEqual(verify({ header, rawBody: rebuilt }), { ok: false, reason: 'assinatura_invalida' });
  assert.deepEqual(verify({ header, rawBody: created({ client_ref: 'b'.repeat(40) }) }), { ok: false, reason: 'assinatura_invalida' });
  assert.deepEqual(verify({ header: signWebhook({ at: NOW.getTime(), rawBody, secret: 'outro-segredo-qualquer-123' }), rawBody }), { ok: false, reason: 'assinatura_invalida' });
  // Trocar só o instante, para "rejuvenescer" uma entrega antiga, quebra a assinatura.
  assert.deepEqual(verify({ header: header.replace(/t=\d+/, `t=${NOW.getTime() + 1000}`), rawBody }), { ok: false, reason: 'assinatura_invalida' });
});

test('assinatura: recusa entrega velha, do futuro, sem cabeçalho, malformada ou sem segredo', () => {
  const rawBody = created();
  const at = (ms) => signWebhook({ at: NOW.getTime() + ms, rawBody, secret: SECRET });

  assert.equal(verify({ header: at(-4 * 60 * 1000), rawBody }).ok, true);
  assert.deepEqual(verify({ header: at(-6 * 60 * 1000), rawBody }), { ok: false, reason: 'fora_da_janela' });
  assert.deepEqual(verify({ header: at(6 * 60 * 1000), rawBody }), { ok: false, reason: 'fora_da_janela' });

  for (const header of [undefined, '', 'v1=abc', `t=${NOW.getTime()}`, `t=${NOW.getTime()},v1=xyz`, `t=1,t=2,v1=${'a'.repeat(64)}`, 'x'.repeat(700), 42]) {
    assert.deepEqual(verify({ header, rawBody }), { ok: false, reason: 'assinatura_ausente' }, String(header).slice(0, 30));
  }

  // Sem segredo combinado, nem uma assinatura "certa" é aceita.
  assert.deepEqual(verify({ header: signWebhook({ at: NOW.getTime(), rawBody, secret: '' }), rawBody, secret: '' }), { ok: false, reason: 'sem_segredo' });
  assert.deepEqual(verify({ header: at(0), rawBody: JSON.parse(rawBody.toString()) }), { ok: false, reason: 'sem_corpo' }, 'o objeto já lido não serve: só os bytes');
});

async function receiver(t, { onEvent = async () => {}, firebase = createFakeFirebase({}) } = {}) {
  const app = express();
  const logs = [];
  const events = [];
  const provider = createBancoMcpProvider({ apiKey: 'chave-exemplo', installId: INSTALL });
  const logger = { error: (line) => logs.push(line), warn: (line) => logs.push(line) };

  app.use(express.json({ verify: keepBankRawBody }));

  const { path } = registerBankWebhook({
    app, idempotency: createIdempotencyStore({ db: {}, firebaseOps: firebase.ops, now: () => NOW }), logger, now: () => NOW,
    onEvent: async (event) => {
      events.push(event);
      await onEvent(event);
    },
    parseEvent: provider.parseEvent, provider: provider.name, secret: SECRET,
  });
  const server = app.listen(0);

  t.after(() => server.close());

  const post = async (rawBody, header) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      body: rawBody, headers: { 'Content-Type': 'application/json', ...(header ? { 'X-MCP-Signature': header } : {}) }, method: 'POST',
    });

    return { data: await response.json(), status: response.status };
  };

  return { events, firebase, logs, path, post, send: async (rawBody = created(), at = NOW.getTime()) => await post(rawBody, signWebhook({ at, rawBody, secret: SECRET })) };
}

test('webhook: entrega assinada roda uma vez; a repetição é reconhecida, mesmo depois de reiniciar', async (t) => {
  const hook = await receiver(t);

  assert.equal(hook.path, '/webhook/banco/bancomcp');
  assert.deepEqual(await hook.send(), { data: { ok: true }, status: 200 });
  assert.deepEqual(hook.events, [{ clientRef: REF, connectionId: 'conexao-123456', type: 'connection.created' }]);
  assert.deepEqual(await hook.send(), { data: { duplicate: true, ok: true }, status: 200 });
  assert.equal(hook.events.length, 1, 'a repetição não rodou de novo');

  // Outro processo, com os mesmos dados guardados: a entrega repetida continua reconhecida.
  const restarted = await receiver(t, { firebase: hook.firebase });

  assert.deepEqual(await restarted.send(), { data: { duplicate: true, ok: true }, status: 200 });
  assert.equal(restarted.events.length, 0);
  // Uma entrega nova da mesma conexão (outro instante) é outra entrega.
  assert.deepEqual(await restarted.send(created(), NOW.getTime() - 1000), { data: { ok: true }, status: 200 });
  // A chave guardada é um resumo: nem a assinatura nem o corpo ficam no banco de dados.
  assert.doesNotMatch(JSON.stringify(hook.firebase.getValue('sistema')), new RegExp(`${REF}|conexao-123456`));
});

test('webhook: sem assinatura válida nada é lido, e a resposta não diz o motivo', async (t) => {
  const hook = await receiver(t);
  const rawBody = created();
  const good = signWebhook({ at: NOW.getTime(), rawBody, secret: SECRET });

  for (const [body, header] of [
    [rawBody, undefined], [rawBody, good.replace(/.$/, (c) => (c === '0' ? '1' : '0'))], [created({ client_ref: 'b'.repeat(40) }), good],
    [rawBody, signWebhook({ at: NOW.getTime() - 6 * 60 * 1000, rawBody, secret: SECRET })], [rawBody, signWebhook({ at: NOW.getTime(), rawBody, secret: 'segredo-de-outra-pessoa-000' })],
  ]) {
    assert.deepEqual(await hook.post(body, header), { data: { ok: false }, status: 401 });
  }

  assert.equal(hook.events.length, 0);
  assert.equal(hook.logs.length, 5);
  // O log diz o motivo, nunca o conteúdo.
  assert.doesNotMatch(hook.logs.join('\n'), new RegExp(`${REF}|conexao-123456|${SECRET}`));
});

test('webhook: aviso assinado de outra instalação ou de um tipo desconhecido é confirmado e ignorado', async (t) => {
  const hook = await receiver(t);

  for (const body of [created({ install_id: 'mi_outrainstalacao' }), created({ event: 'pluggy.inbound' }), created({ client_ref: 'curto' }), created({ connection_id: '' }), Buffer.from('[1,2]')]) {
    assert.deepEqual(await hook.send(body), { data: { ignored: true, ok: true }, status: 200 });
  }

  assert.equal(hook.events.length, 0);
});

test('webhook: se o nosso lado falhar, a resposta é 500 e a mesma entrega pode ser tentada de novo', async (t) => {
  let fail = true;
  const hook = await receiver(t, {
    onEvent: async () => {
      if (fail) {
        throw new Error('banco de dados fora do ar');
      }
    },
  });

  assert.deepEqual(await hook.send(), { data: { ok: false }, status: 500 });
  fail = false;
  assert.deepEqual(await hook.send(), { data: { ok: true }, status: 200 }, 'a entrega que falhou não ficou marcada como feita');
  assert.equal(hook.events.length, 2);
  assert.deepEqual(await hook.send(), { data: { duplicate: true, ok: true }, status: 200 });
});

test('webhook: o nome do provedor não pode virar caminho de dados de uma conta', () => {
  const app = { post() {} };

  for (const provider of ['banco123456', '../x', '', 'A']) {
    assert.throws(() => registerBankWebhook({ app, provider }), /Nome de provedor inválido/, provider);
  }
});

function fakeBancoMcp(reply) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ authorization: options.headers.Authorization, body: options.body ? JSON.parse(options.body) : null, method: options.method, url });

    const { body, status = 200 } = reply(calls.at(-1));

    return { json: async () => body, ok: status >= 200 && status < 300, status };
  };

  return { calls, provider: createBancoMcpProvider({ apiKey: 'chave-exemplo', fetchImpl, installId: INSTALL }) };
}

test('Banco MCP: abre a sessão de conexão com um código nosso e só aceita a resposta que bate com ele', async () => {
  const session = { client_ref: REF, expires_at: '2026-12-22T15:30:00.000Z', id: 'cs_sessao0001', install_id: INSTALL, status: 'pending' };
  const world = fakeBancoMcp(() => ({ body: { connect_url: 'https://banco.mcp.ai/conectar/cs_sessao0001', session } }));

  assert.deepEqual(await world.provider.startConnection({ clientRef: REF, redirectUri: 'https://salva.example/banco/conectar' }), {
    mode: 'redirect', sessionId: 'cs_sessao0001', url: 'https://banco.mcp.ai/conectar/cs_sessao0001',
  });
  assert.deepEqual(world.calls, [{
    authorization: 'Bearer chave-exemplo', body: { client_ref: REF, install_id: INSTALL, redirect_uri: 'https://salva.example/banco/conectar' }, method: 'POST',
    url: 'https://api.mcp.ai/api/connect-sessions',
  }]);

  // Volta sem https, endereço de conexão sem https, ou sessão de outro código: recusado.
  await assert.rejects(world.provider.startConnection({ clientRef: REF, redirectUri: 'http://salva.example/x' }), /Pedido de conexão inválido/);
  await assert.rejects(world.provider.startConnection({ clientRef: '5511911111111', redirectUri: 'https://salva.example/x' }), /Pedido de conexão inválido/, 'telefone não serve de código');
  await assert.rejects(fakeBancoMcp(() => ({ body: { connect_url: 'http://banco.mcp.ai/x', session } })).provider.startConnection({ clientRef: REF, redirectUri: 'https://salva.example/x' }), /formato inesperado/);
  await assert.rejects(fakeBancoMcp(() => ({ body: { connect_url: 'https://banco.mcp.ai/x', session: { ...session, client_ref: 'b'.repeat(40) } } })).provider
    .startConnection({ clientRef: REF, redirectUri: 'https://salva.example/x' }), /formato inesperado/);
});

test('Banco MCP: consulta a sessão que o servidor abriu, e só a concluída traz a conexão', async () => {
  const session = (fields) => ({ client_ref: REF, id: 'cs_sessao0001', install_id: INSTALL, status: 'pending', ...fields });
  const read = async (body) => await fakeBancoMcp(() => ({ body })).provider.readSession('cs_sessao0001');

  assert.deepEqual(await read({ session: session() }), { clientRef: REF, connectionId: '', id: 'cs_sessao0001', status: 'pending' });
  assert.deepEqual(await read({ session: session({ connection_id: 'conexao-123456', status: 'connected' }) }), { clientRef: REF, connectionId: 'conexao-123456', id: 'cs_sessao0001', status: 'connected' });
  // A documentação diz que a consulta "devolve a sessão", sem exemplo: a sessão solta também é lida.
  assert.equal((await read(session({ connection_id: 'conexao-123456', status: 'connected' }))).connectionId, 'conexao-123456');
  // Cancelada ou com erro não vale como conexão, mesmo que traga um id.
  assert.equal((await read({ session: session({ connection_id: 'conexao-123456', status: 'canceled' }) })).connectionId, '');
  assert.equal((await read({ session: session({ connection_id: 'conexao-123456', status: 'error' }) })).connectionId, '');
  await assert.rejects(read({ session: session({ status: 'aprovada' }) }), /formato inesperado/);
  await assert.rejects(read({ qualquer: 'coisa' }), /formato inesperado/);

  const world = fakeBancoMcp(() => ({ body: { session: session() } }));

  await world.provider.readSession('cs_sessao0001');
  assert.equal(world.calls[0].url, 'https://api.mcp.ai/api/connect-sessions/cs_sessao0001');
  assert.equal(world.calls[0].method, 'GET');
  // Um id que não tem o formato de sessão nunca vira pedaço de endereço.
  await assert.rejects(world.provider.readSession('../installs/mi_x/webhook'), /Sessão de conexão inválida/);
  assert.equal(world.calls.length, 1);
});

test('Banco MCP: erro do serviço não vaza a chave nem o corpo da resposta', async () => {
  const world = fakeBancoMcp(() => ({ body: { error: 'detalhe com dados de alguém' }, status: 429 }));

  await assert.rejects(world.provider.startConnection({ clientRef: REF, redirectUri: 'https://salva.example/x' }), (error) => {
    assert.equal(error.message, 'Banco MCP respondeu 429.');
    assert.doesNotMatch(error.stack, /chave-exemplo|dados de alguém/);

    return true;
  });
});

test('Banco MCP: cumpre o contrato, mas não lê dados e por isso não pode ser escolhido', async () => {
  const { provider } = fakeBancoMcp(() => assert.fail('nenhuma chamada esperada'));

  assert.deepEqual(contractProblems(provider), []);
  assert.deepEqual(provider.capabilities, { connect: 'redirect', payments: false, read: false, simulated: false, webhooks: true });
  assert.equal(createBancoMcpProvider({ apiKey: 'x', installId: 'errado' }).isReady, false);
  assert.equal(createBancoMcpProvider({}).isReady, false);
  await assert.rejects(provider.fetchSnapshot({ itemIds: ['conexao-123456'] }, { from: '2026-12-01', to: '2026-12-22' }), NotConfirmedError);
  await assert.rejects(provider.closeConnection('conexao-123456'), NotConfirmedError);
  assert.equal(await provider.describeConnection('conexao-123456'), null, 'um id solto nunca é atribuído a alguém');
  assert.match(resolveBankProvider('bancomcp').error, /ainda não pode ser usado/);
  assert.match(resolveBankProvider('BancoMCP', { nodeEnv: 'development' }).error, /ainda não pode ser usado/);
});
