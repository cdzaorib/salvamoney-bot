import { ApiError, createApi, errorMessage, normalizeBaseUrl } from '@/lib/api';
import { isSafeServerUrl } from '@/lib/config';

import { BASE, createFakeServer, response } from './helpers';

function setup({ token = 'chave-da-sessao' as string | null } = {}) {
  const server = createFakeServer();
  const unauthorized = jest.fn();
  const api = createApi({ baseUrl: `${BASE}/`, fetchImpl: server.fetchImpl, getToken: () => token, onUnauthorized: unauthorized });

  return { api, server, unauthorized };
}

const failure = async (work: Promise<unknown>): Promise<ApiError> => {
  try {
    await work;
  } catch (error) {
    return error as ApiError;
  }

  throw new Error('era para ter falhado');
};

describe('cliente da API: sessão', () => {
  test('a chave da sessão vai no cabeçalho dos pedidos de dados e nunca nos de entrada', async () => {
    const { api, server } = setup();

    server.on('GET /me', { json: { channels: { whatsapp: { ending: '0001', linked: true } }, device: { id: 'd1', name: 'Celular', since: '2026-09-25T15:00:00.000Z' }, features: { cards: true, x: 'sim' }, user: { id: 'u1', name: 'Ana' } } });
    server.on('POST /auth/pairing', { json: { code: 'APP-123456', expiresAt: '2026-09-25T15:10:00.000Z', id: 'p1', pollAfterSeconds: 3, secret: 's1', whatsappLink: 'https://wa.me/5511900000000?text=APP-123456' }, status: 201 });
    server.on('POST /auth/pairing/claim', { json: { status: 'pending' } });

    const me = await api.me();

    await api.startPairing('Celular');
    await api.claimPairing('p1', 's1');

    expect(me).toEqual({ channels: { whatsapp: { ending: '0001', linked: true } }, device: { id: 'd1', name: 'Celular', since: '2026-09-25T15:00:00.000Z' }, features: { cards: true, x: false }, user: { id: 'u1', name: 'Ana' } });
    expect(server.to('GET /me')[0].headers.Authorization).toBe('Bearer chave-da-sessao');
    expect(server.to('POST /auth/pairing')[0].headers.Authorization).toBeUndefined();
    expect(server.to('POST /auth/pairing/claim')[0].headers.Authorization).toBeUndefined();
    expect(server.to('POST /auth/pairing/claim')[0].body).toEqual({ id: 'p1', secret: 's1' });
  });

  test('sem sessão, o pedido de dados nem sai do aparelho', async () => {
    const { api, server } = setup({ token: null });
    const error = await failure(api.dashboard());

    expect(error.code).toBe('unauthorized');
    expect(server.calls).toHaveLength(0);
  });

  test('sessão recusada pelo servidor avisa quem cuida da sessão, uma vez', async () => {
    const { api, server, unauthorized } = setup();

    server.on('GET /dashboard', { json: { error: { code: 'unauthorized', message: 'Sessão inválida.' } }, status: 401 });

    const error = await failure(api.dashboard());

    expect(error.status).toBe(401);
    expect(errorMessage(error)).toBe('Sua sessão foi encerrada. Entre de novo.');
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  test('código vencido, recusado ou desconhecido é resposta, não erro, e não derruba a sessão', async () => {
    const { api, server, unauthorized } = setup();

    server.on('POST /auth/pairing/claim', ({ body }) => (body.id === 'vencido'
      ? { json: { status: 'expired' }, status: 410 }
      : body.id === 'recusado'
        ? { json: { status: 'refused' }, status: 410 }
        : body.id === 'ok'
          ? { json: { session: {}, status: 'approved', token: 'chave-nova', user: {} } }
          : { json: { status: 'unknown' }, status: 404 }));

    expect(await api.claimPairing('vencido', 's')).toEqual({ status: 'expired' });
    expect(await api.claimPairing('recusado', 's')).toEqual({ status: 'refused' });
    expect(await api.claimPairing('nada', 's')).toEqual({ status: 'unknown' });
    expect(await api.claimPairing('ok', 's')).toEqual({ status: 'approved', token: 'chave-nova' });
    expect(unauthorized).not.toHaveBeenCalled();
  });

  test('aprovação sem chave não vale como entrada', async () => {
    const { api, server } = setup();

    server.on('POST /auth/pairing/claim', { json: { status: 'approved' } });

    expect((await failure(api.claimPairing('p', 's'))).code).toBe('internal');
  });

  test('só um link do WhatsApp vira botão: qualquer outro endereço vindo do servidor é descartado', async () => {
    const { api, server } = setup();
    const pairing = { code: 'APP-1', expiresAt: '', id: 'p', pollAfterSeconds: 3, secret: 's' };

    for (const [link, kept] of [
      ['https://wa.me/5511900000000?text=APP-1', true],
      ['javascript:alert(1)', false],
      ['https://wa.me.golpe.example/x', false],
      ['http://wa.me/5511900000000', false],
      [null, false],
    ] as const) {
      server.on('POST /auth/pairing', { json: { ...pairing, whatsappLink: link }, status: 201 });

      expect((await api.startPairing('Celular')).whatsappLink).toBe(kept ? link : null);
    }
  });

  test('o intervalo entre as consultas fica dentro de limites sensatos, venha o que vier do servidor', async () => {
    const { api, server } = setup();

    for (const [sent, used] of [[0, 3], [1, 2], [3, 3], [999, 30], ['x', 3]] as const) {
      server.on('POST /auth/pairing', { json: { code: 'APP-1', id: 'p', pollAfterSeconds: sent, secret: 's' }, status: 201 });

      expect((await api.startPairing('Celular')).pollAfterSeconds).toBe(used);
    }
  });
});

describe('cliente da API: erros', () => {
  test('o texto mostrado à pessoa nunca é o texto que veio do servidor', async () => {
    const { api, server } = setup();

    server.on('GET /devices', { json: { error: { code: 'codigo_novo', message: '<script>alert(1)</script> SELECT * FROM contas' } }, status: 500 });

    const error = await failure(api.devices());

    expect(errorMessage(error)).toBe('O servidor teve um problema. Tente de novo daqui a pouco.');
    expect(errorMessage(new Error('ECONNRESET 10.0.0.7:5432'))).toBe('O servidor teve um problema. Tente de novo daqui a pouco.');
  });

  test('muitos pedidos: a mensagem diz quanto esperar quando o servidor informa', async () => {
    const { api, server } = setup();

    server.on('GET /activity', { headers: { 'retry-after': '42' }, json: { error: { code: 'too_many_requests', message: 'x' } }, status: 429 });
    server.on('GET /devices', { headers: { 'retry-after': '300' }, json: { error: { code: 'too_many_requests', message: 'x' } }, status: 429 });
    server.on('GET /plan', { json: { error: { code: 'too_many_requests', message: 'x' } }, status: 429 });

    expect(errorMessage(await failure(api.activity()))).toBe('Muitas tentativas seguidas. Espere 42 segundos e tente de novo.');
    expect(errorMessage(await failure(api.devices()))).toBe('Muitas tentativas seguidas. Espere 5 minutos e tente de novo.');
    expect(errorMessage(await failure(api.plan()))).toBe('Muitas tentativas seguidas. Espere um pouco e tente de novo.');
  });

  test('sem rede e servidor lento têm mensagens próprias', async () => {
    jest.useFakeTimers();

    try {
      const offline = createApi({ baseUrl: BASE, fetchImpl: async () => { throw new TypeError('Network request failed'); }, getToken: () => 't' });
      const slow = createApi({
        baseUrl: BASE,
        fetchImpl: (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
        getToken: () => 't',
      });

      expect(errorMessage(await failure(offline.me()))).toBe('Sem conexão com o servidor. Confira a internet e tente de novo.');

      const waiting = failure(slow.me());

      await jest.advanceTimersByTimeAsync(15000);

      expect(errorMessage(await waiting)).toBe('O servidor demorou demais para responder. Tente de novo.');
    } finally {
      jest.useRealTimers();
    }
  });

  test('resposta 200 fora do formato combinado é erro, não dado para mostrar', async () => {
    const { api, server } = setup();

    server.on('GET /expenses', { json: { items: [], month: '2026-09', totalCents: '153,40' } });
    server.on('GET /dashboard', { json: { outro: {} } });
    server.on('GET /me', { text: '<html>página de erro do provedor</html>' });

    expect((await failure(api.expenses(null))).code).toBe('internal');
    expect((await failure(api.dashboard())).code).toBe('internal');
    expect((await failure(api.me())).code).toBe('internal');
  });
});

describe('cliente da API: dados', () => {
  test('gastos: sem mês, pergunta ao servidor qual é o mês atual', async () => {
    const { api, server } = setup();

    server.on('GET /expenses', ({ path }) => ({ json: { items: [], month: path.includes('month=') ? '2026-08' : '2026-09', totalCents: 0 } }));

    expect((await api.expenses(null)).month).toBe('2026-09');
    expect((await api.expenses('2026-08')).month).toBe('2026-08');
    expect(server.calls.map(({ path }) => path)).toEqual(['/expenses', '/expenses?month=2026-08']);
  });

  test('ação do painel: manda o pedido como está e devolve o painel novo que o servidor calculou', async () => {
    const { api, server } = setup();

    server.on('POST /dashboard/actions', ({ body }) => (body.tipo === 'desfazer'
      ? { json: { mensagem: 'Desfiz. Está como antes.', painel: { nome: 'Ana' } } }
      : { json: { desfazer: 'categoria', mensagem: '*Tv* fica em *Lazer*.', painel: { nome: 'Ana', semCategoria: [] } } }));

    expect(await api.act({ categoria: 'Lazer', chave: 'tv', tipo: 'categoria' })).toEqual({ desfazer: 'categoria', mensagem: '*Tv* fica em *Lazer*.', painel: { nome: 'Ana', semCategoria: [] } });
    expect(await api.act({ de: 'categoria', tipo: 'desfazer' })).toEqual({ desfazer: null, mensagem: 'Desfiz. Está como antes.', painel: { nome: 'Ana' } });
    expect(server.calls.map(({ body }) => body)).toEqual([{ categoria: 'Lazer', chave: 'tv', tipo: 'categoria' }, { de: 'categoria', tipo: 'desfazer' }]);
  });

  test('ação respondida sem o painel é erro, não uma tela vazia', async () => {
    const { api, server } = setup();

    server.on('POST /dashboard/actions', { json: { mensagem: 'ok' } });

    expect((await failure(api.act({ de: 'categoria', tipo: 'desfazer' }))).code).toBe('internal');
  });

  test('planos desligados no servidor: nada de plano chega à tela', async () => {
    const { api, server } = setup();

    server.on('GET /plan', { json: { enabled: false, limits: null, plan: null, usage: null } });

    expect(await api.plan()).toEqual({ enabled: false, limits: null, plan: null, usage: null });
  });

  test('a planilha exportada mantém a marca que faz os acentos abrirem certo', async () => {
    const { api, server } = setup();

    // Ao ler a resposta como texto, o navegador remove a marca do começo.
    server.on('GET /expenses/export', { headers: { 'content-type': 'text/csv; charset=utf-8' }, text: 'data;descricao;categoria;valor;origem\r\n25/09/2026;pão;Alimentação;12,00;anotado\r\n' });

    const csv = await api.exportCsv('2026-09');

    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1, 5)).toBe('data');
    expect(csv.indexOf('\uFEFF', 1)).toBe(-1);
  });

  test('limite do plano na exportação chega como erro próprio', async () => {
    const { api, server } = setup();

    server.on('GET /expenses/export', { json: { error: { code: 'plan_limit', message: 'x' }, limit: 2, plan: 'gratis', used: 2 }, status: 403 });

    expect((await failure(api.exportCsv('2026-09'))).code).toBe('plan_limit');
  });

  test('conversa: envia o identificador da mensagem e entende as três respostas possíveis', async () => {
    const { api, server } = setup();

    server.on('POST /chat/messages', ({ body }) => (body.clientMessageId === 'repetida-antiga'
      ? { json: { error: { code: 'duplicate', message: 'x' } }, status: 409 }
      : { json: { duplicate: body.clientMessageId === 'repetida', reply: '✅ Anotei' } }));

    expect(await api.sendMessage('padaria 12', 'nova-12345')).toEqual({ duplicate: false, reply: '✅ Anotei' });
    expect(await api.sendMessage('padaria 12', 'repetida')).toEqual({ duplicate: true, reply: '✅ Anotei' });
    expect(await api.sendMessage('padaria 12', 'repetida-antiga')).toEqual({ alreadyProcessed: true, duplicate: true, reply: '' });
    expect(server.calls[0].body).toEqual({ clientMessageId: 'nova-12345', text: 'padaria 12' });
  });

  test('conversa recente: fica só o que tem o formato esperado, no tamanho que a tela aguenta', async () => {
    const { api, server } = setup();

    server.on('GET /chat/messages', {
      json: {
        messages: [
          { at: '2026-09-25T14:00:00.000Z', from: 'me', text: 'gastei 30 no mercado' },
          { at: 'ontem', from: 'bot', text: 'x'.repeat(5000) },
          { at: '2026-09-25T14:00:00.000Z', from: 'note', text: 'papel que o servidor não manda' },
          { at: '2026-09-25T14:00:00.000Z', from: 'me', text: '   ' },
          { at: '2026-09-25T14:00:00.000Z', from: 'bot', text: { $ne: '' } },
          { at: '2026-09-25T14:00:00.000Z', from: 'bot' },
          'texto solto', null, 7,
        ],
        stored: true,
      },
    });

    const history = await api.chatHistory();

    expect(history.stored).toBe(true);
    expect(history.messages).toEqual([
      { at: '2026-09-25T14:00:00.000Z', from: 'me', text: 'gastei 30 no mercado' },
      { at: '', from: 'bot', text: 'x'.repeat(2000) },
    ]);
    expect(server.calls[0]).toMatchObject({ method: 'GET', path: '/chat/messages' });
  });

  test('conversa recente: resposta fora do formato vira conversa vazia e não guardada; só as últimas mensagens ficam', async () => {
    const { api, server } = setup();

    server.on('GET /chat/messages', { json: { messages: 'nenhuma', stored: 'sim' } });
    expect(await api.chatHistory()).toEqual({ messages: [], stored: false });

    server.on('GET /chat/messages', { json: { messages: Array.from({ length: 80 }, (_, index) => ({ at: '2026-09-25T14:00:00.000Z', from: 'me', text: `m${index}` })), stored: true } });

    const { messages } = await api.chatHistory();

    expect(messages).toHaveLength(60);
    expect(messages[0].text).toBe('m20');
    expect(messages[59].text).toBe('m79');

    server.on('GET /chat/messages', { json: { error: { code: 'internal', message: 'x' } }, status: 500 });
    expect((await failure(api.chatHistory())).code).toBe('internal');
  });

  test('conversa: a tentativa anterior que não terminou é um erro para tentar depois, não uma mensagem já processada', async () => {
    const { api, server } = setup();

    server.on('POST /chat/messages', { headers: { 'retry-after': '120' }, json: { error: { code: 'in_progress', message: 'x' } }, status: 503 });

    const error = await failure(api.sendMessage('padaria 12', 'parou-no-meio'));

    expect(error.code).toBe('in_progress');
    expect(error.status).toBe(503);
    expect(error.retryAfterSeconds).toBe(120);
    expect(errorMessage(error)).toBe('A tentativa anterior dessa mensagem não terminou. Confira em Gastos se ela entrou e, se não entrou, tente de novo em alguns minutos.');
  });
});

describe('cliente da API: chaves de acesso', () => {
  const TOKEN = `smk_${'a'.repeat(43)}`;
  const key = { createdAt: '2026-09-25T15:00:00.000Z', expired: false, expiresAt: '2026-12-24T15:00:00.000Z', id: 'k1', lastUsedAt: null, name: 'Planilha', scopes: ['expenses:read'] };

  test('a lista chega limpa: sem item sem id, sem escopo que não seja texto, e com limites sensatos', async () => {
    const { api, server } = setup();

    server.on('GET /access-keys', {
      json: {
        defaultDays: 90,
        keys: [key, { name: 'sem id' }, null, 'texto', { ...key, id: 'k2', lastUsedAt: '', scopes: ['summary:read', 7, null], token: TOKEN }],
        max: 5,
        maxDays: 365,
        scopes: [{ description: 'ler os gastos de cada mês', id: 'expenses:read' }, { id: 'summary:read' }, { description: 'sem id' }, null],
      },
    });

    const list = await api.accessKeys();

    expect(list.keys).toEqual([key, { ...key, id: 'k2', scopes: ['summary:read'] }]);
    expect(JSON.stringify(list)).not.toContain(TOKEN);
    expect(list.scopes).toEqual([{ description: 'ler os gastos de cada mês', id: 'expenses:read' }, { description: 'summary:read', id: 'summary:read' }]);
    expect([list.max, list.defaultDays, list.maxDays]).toEqual([5, 90, 365]);

    // Resposta sem os limites: valem os padrões, nunca zero nem "sem limite".
    server.on('GET /access-keys', { json: { keys: 'nada', max: 0, maxDays: -1 } });
    expect(await api.accessKeys()).toEqual({ defaultDays: 90, keys: [], max: 5, maxDays: 365, scopes: [] });
  });

  test('criar manda nome, escopos e validade, e devolve o segredo uma vez', async () => {
    const { api, server } = setup();

    server.on('POST /access-keys', { json: { key, token: TOKEN }, status: 201 });

    expect(await api.createAccessKey({ days: 30, name: 'Planilha', scopes: ['expenses:read'] })).toEqual({ key, token: TOKEN });
    expect(server.to('POST /access-keys')[0].body).toEqual({ days: 30, name: 'Planilha', scopes: ['expenses:read'] });
    expect(server.to('POST /access-keys')[0].headers.Authorization).toBe('Bearer chave-da-sessao');
  });

  test('criação respondida sem um segredo no formato certo é erro, não uma chave para mostrar', async () => {
    const { api, server } = setup();

    for (const json of [{ key }, { key, token: '' }, { key, token: 'smk_curta' }, { key, token: 'chave-da-sessao' }, { token: TOKEN }, { key: { name: 'sem id' }, token: TOKEN }, null]) {
      server.on('POST /access-keys', { json, status: 201 });

      const error = await failure(api.createAccessKey({ days: 30, name: 'x', scopes: ['expenses:read'] }));

      expect([error.status, error.code]).toEqual([502, 'internal']);
    }
  });

  test('limite de chaves e pedido recusado têm mensagens próprias', async () => {
    const { api, server } = setup();

    server.on('POST /access-keys', { json: { error: { code: 'key_limit', message: 'texto do servidor' }, max: 5 }, status: 409 });
    expect(errorMessage(await failure(api.createAccessKey({ days: 30, name: 'x', scopes: ['expenses:read'] })))).toBe('Você já tem o máximo de chaves de acesso. Revogue uma para criar outra.');

    server.on('POST /access-keys', { json: { error: { code: 'bad_request', message: 'texto do servidor' } }, status: 400 });
    expect(errorMessage(await failure(api.createAccessKey({ days: 30, name: 'x', scopes: [] })))).toBe('Não consegui enviar esse pedido.');
  });

  test('revogar usa o id no endereço, protegido contra caracteres estranhos', async () => {
    const { api, server } = setup();

    server.on('DELETE /access-keys/k1', { status: 204 });
    server.on('DELETE /access-keys/..%2F..%2Fdevices%2Fd1', { status: 204 });

    await api.revokeAccessKey('k1');
    await api.revokeAccessKey('../../devices/d1');

    expect(server.calls.map(({ method, path }) => `${method} ${path}`)).toEqual(['DELETE /access-keys/k1', 'DELETE /access-keys/..%2F..%2Fdevices%2Fd1']);

    server.on('DELETE /access-keys/k9', { json: { error: { code: 'not_found', message: 'x' } }, status: 404 });
    expect((await failure(api.revokeAccessKey('k9'))).code).toBe('not_found');
  });
});

describe('endereço do servidor', () => {
  test('só https, o próprio computador ou, em desenvolvimento, a rede local', () => {
    expect(isSafeServerUrl('https://api.salvamoney.example', false)).toBe(true);
    expect(isSafeServerUrl('http://localhost:3000', false)).toBe(true);
    expect(isSafeServerUrl('http://127.0.0.1:3999', false)).toBe(true);
    expect(isSafeServerUrl('http://192.168.0.10:3000', true)).toBe(true);
    expect(isSafeServerUrl('http://10.0.2.2:3000', true)).toBe(true);

    // A chave da sessão viajaria sem criptografia.
    expect(isSafeServerUrl('http://api.salvamoney.example', false)).toBe(false);
    expect(isSafeServerUrl('http://192.168.0.10:3000', false)).toBe(false);
    expect(isSafeServerUrl('http://localhost.golpe.example', true)).toBe(false);
    expect(isSafeServerUrl('http://127.0.0.1.golpe.example', true)).toBe(false);
    // Endereço com usuário embutido leva o pedido para outro lugar.
    expect(isSafeServerUrl('https://api.salvamoney.example@golpe.example', false)).toBe(false);
    expect(isSafeServerUrl('', true)).toBe(false);
    expect(isSafeServerUrl('ftp://x', true)).toBe(false);
  });

  test('barras no fim do endereço não viram pedidos com duas barras', () => {
    expect(normalizeBaseUrl(' https://api.exemplo.test// ')).toBe('https://api.exemplo.test');
    expect(normalizeBaseUrl(undefined)).toBe('');
  });

  test('response de teste se comporta como a de verdade no que o cliente usa', async () => {
    const answer = response({ headers: { 'retry-after': '3' }, json: { a: 1 }, status: 429 });

    expect(answer.ok).toBe(false);
    expect(answer.headers.get('Retry-After')).toBe('3');
    expect(JSON.parse(await answer.text())).toEqual({ a: 1 });
  });
});
