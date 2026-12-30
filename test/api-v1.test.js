'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { DUPLICATE_MESSAGE_REPLY, UNFINISHED_MESSAGE_REPLY } = require('../src/bot-service');
const { parseInvoiceCsv } = require('../src/bot/invoice-csv');
const { registerApiRoutes } = require('../src/platform/api-routes');
const { expensesCsv, moneyCell, textCell } = require('../src/platform/csv-export');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

const { ana, carlos } = USERS;
const spent = (user, date, desc, value, cat = 'Alimentação') => ({ cat, createdAt: `${date}T12:00:00.000Z`, date, desc, user: user.tag, value });

function seed() {
  return baseSeed({
    [ana.tag]: {
      gastos: {
        '2026_7': { a1: spent(ana, '2026-08-08', 'farmácia', 45.5, 'Saúde') },
        '2026_8': { s1: spent(ana, '2026-09-10', 'mercado', 312.45), s2: spent(ana, '2026-09-12', 'uber', 27.3, 'Transporte') },
      },
      perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 4500 },
    },
    [carlos.tag]: { gastos: { '2026_8': { c1: spent(carlos, '2026-09-11', 'segredo do carlos', 999.99) } } },
  });
}

// Um servidor de verdade, em uma porta livre, com o bot inteiro por trás e o banco de mentira.
// `faults` deixa o teste derrubar o banco: `dieOn` é a operação em que ele cai, `down` é ele fora do ar.
async function withApi(work, { config = {}, faults = null, limits = {} } = {}) {
  let harness = null;
  const guarded = (name) => (...args) => {
    if (faults.dieOn === name) {
      Object.assign(faults, { dieOn: null, down: true });
    }

    return faults.down ? Promise.reject(Object.assign(new Error('banco fora do ar'), { code: 'ECONNRESET' })) : harness.firebase.ops[name](...args);
  };

  harness = createHarness({
    features: { ...ALL_FEATURES, appApi: true },
    firebaseOpsOverrides: faults ? Object.fromEntries(['get', 'push', 'remove', 'set', 'transaction', 'update'].map((name) => [name, guarded(name)])) : {},
    seed: seed(),
  });

  const errors = [];
  const app = express();

  registerApiRoutes({
    app,
    botService: harness.service,
    config: { features: { appApi: true, cards: true }, http: { allowedOrigins: ['https://app.salvamoney.example'] }, ...config },
    duplicateReply: DUPLICATE_MESSAGE_REPLY,
    limits,
    logger: { error: (...args) => errors.push(args.join(' ')) },
    now: () => harness.clock.now,
    unfinishedReply: UNFINISHED_MESSAGE_REPLY,
  });

  const server = app.listen(0, '127.0.0.1');

  await once(server, 'listening');

  const call = async (path, { body, headers = {}, raw, method = body || raw ? 'POST' : 'GET', token } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
      body: raw ?? (body && JSON.stringify(body)),
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body || raw ? { 'Content-Type': 'application/json' } : {}), ...headers },
      method,
    });
    const text = await response.text();

    return { headers: response.headers, json: text && /json/.test(response.headers.get('content-type') || '') ? JSON.parse(text) : null, status: response.status, text };
  };
  // O caminho completo de quem usa: pede o código no aplicativo, manda pelo WhatsApp, responde sim.
  const login = async (user, device = 'iPhone de Teste') => {
    const { json: pairing } = await call('/auth/pairing', { body: { device } });

    await harness.say(user, pairing.code);
    await harness.say(user, 'sim');

    return (await call('/auth/pairing/claim', { body: { id: pairing.id, secret: pairing.secret } })).json;
  };

  try {
    await work({ ...harness, call, errors, login });
  } finally {
    server.close();
  }
}

test('api: entrar pelo aplicativo passa pelo sim no WhatsApp, e a sessão sai uma vez só', async () => {
  await withApi(async ({ call, say }) => {
    const started = await call('/auth/pairing', { body: { device: 'iPhone da Ana' } });

    assert.equal(started.status, 201);
    assert.match(started.json.code, /^APP-\d{6}$/);
    assert.equal(started.json.pollAfterSeconds, 3);
    assert.equal(started.headers.get('cache-control'), 'no-store');

    const claim = { body: { id: started.json.id, secret: started.json.secret } };

    assert.deepEqual((await call('/auth/pairing/claim', claim)).json, { status: 'pending' });

    await say(ana, started.json.code);
    await say(ana, 'sim');

    const approved = await call('/auth/pairing/claim', claim);

    assert.equal(approved.status, 200);
    assert.equal(approved.json.status, 'approved');
    assert.match(approved.json.token, /^[\w-]{43}$/);
    assert.match(approved.json.user.id, /^[0-9a-f-]{36}$/);
    assert.ok(!JSON.stringify(approved.json).includes(ana.tag), 'o código interno da conta não sai para o aplicativo');
    assert.equal((await call('/auth/pairing/claim', claim)).status, 404, 'a segunda busca não leva nada');
  });
});

test('api: sem sessão válida, nenhuma rota de dados responde', async () => {
  await withApi(async ({ call }) => {
    const routes = [['/me'], ['/dashboard'], ['/expenses'], ['/devices'], ['/activity'], ['/chat/messages'], ['/chat/messages', { body: { clientMessageId: 'mensagem-1', text: 'oi' } }],
      ['/auth/logout', { method: 'POST' }], ['/devices/abc', { method: 'DELETE' }], ['/dashboard/actions', { body: { tipo: 'desfazer' } }]];

    for (const [path, options = {}] of routes) {
      for (const token of ['', 'x'.repeat(43), ana.tag, ana.phone]) {
        const response = await call(path, { ...options, token });

        assert.equal(response.status, 401, `${path} com "${token.slice(0, 8)}"`);
        assert.deepEqual(response.json, { error: { code: 'unauthorized', message: 'Sessão inválida ou encerrada. Entre de novo.' } });
      }
    }
  }, { limits: { authFailures: { max: 1000, windowMs: 600000 } } });
});

test('api: cada pessoa só enxerga a própria conta', async () => {
  await withApi(async ({ call, login }) => {
    const anaApp = await login(ana, 'iPhone da Ana');
    const carlosApp = await login(carlos, 'Android do Carlos');
    const mine = await call('/expenses?month=2026-09', { token: anaApp.token });

    assert.equal(mine.status, 200);
    assert.equal(mine.json.totalCents, 33975);
    assert.deepEqual(mine.json.items.map(({ cents, description }) => [description, cents]), [['uber', 2730], ['mercado', 31245]]);
    assert.equal(mine.json.month, '2026-09');
    // Sem mês, vale o mês atual do servidor, e a resposta diz qual é: o aplicativo não depende do relógio do aparelho.
    assert.deepEqual((await call('/expenses', { token: anaApp.token })).json, mine.json);

    const everything = JSON.stringify([
      mine.json, (await call('/dashboard', { token: anaApp.token })).json, (await call('/me', { token: anaApp.token })).json,
      (await call('/devices', { token: anaApp.token })).json, (await call('/activity', { token: anaApp.token })).json,
    ]);

    assert.ok(!everything.includes('segredo do carlos') && !everything.includes('Carlos') && !everything.includes('Android'), 'nada do Carlos aparece para a Ana');

    // Nenhum parâmetro troca a conta: telefone, código e id de outra pessoa são ignorados.
    const forced = await call(`/expenses?month=2026-09&phone=${carlos.phone}&tag=${carlos.tag}&user=${carlos.tag}`, { token: anaApp.token });

    assert.equal(forced.json.totalCents, 33975);

    // O aparelho de outra pessoa não existe para quem chama.
    const [carlosDevice] = (await call('/devices', { token: carlosApp.token })).json.devices;

    assert.equal((await call(`/devices/${carlosDevice.id}`, { method: 'DELETE', token: anaApp.token })).status, 404);
    assert.equal((await call('/me', { token: carlosApp.token })).status, 200, 'o Carlos continua conectado');
    assert.equal((await call('/expenses?month=2026-09', { token: carlosApp.token })).json.totalCents, 99999);
  });
});

test('api: /me, aparelhos, atividade e sair', async () => {
  await withApi(async ({ call, login, sessions }) => {
    const first = await login(ana, 'iPhone da Ana');
    const second = await login(ana, 'Navegador');
    const me = (await call('/me', { token: first.token })).json;

    assert.deepEqual(me.channels, { whatsapp: { ending: '1111', linked: true } });
    assert.equal(me.device.name, 'iPhone da Ana');
    assert.equal(me.user.id, first.user.id);
    assert.equal(me.user.name, 'Ana');
    assert.equal(me.features.appApi, true);
    assert.ok(!JSON.stringify(me).includes(ana.phone), 'o telefone completo não volta');

    // Sessão antiga, sem o nome guardado: vale o nome do cadastro.
    delete sessions[ana.phone].name;
    assert.equal((await call('/me', { token: first.token })).json.user.name, 'Ana');

    const { devices } = (await call('/devices', { token: first.token })).json;

    assert.deepEqual(devices.map(({ current, name }) => [name, current]), [['iPhone da Ana', true], ['Navegador', false]]);
    assert.equal((await call(`/devices/${devices[1].id}`, { method: 'DELETE', token: first.token })).status, 204);
    assert.equal((await call('/me', { token: second.token })).status, 401, 'o aparelho removido perde o acesso na hora');

    assert.equal((await call('/auth/logout', { method: 'POST', token: first.token })).status, 204);
    assert.equal((await call('/me', { token: first.token })).status, 401);

    const third = await login(ana, 'Outro');
    const { events } = (await call('/activity', { token: third.token })).json;

    assert.deepEqual(events.map(({ type }) => type).sort(), ['aparelho_conectado', 'aparelho_conectado', 'aparelho_conectado', 'aparelho_removido', 'aparelho_removido']);
    assert.ok(events.every(({ at, channel }) => at && channel));
  });
});

test('api: a conversa do aplicativo é a mesma do WhatsApp, e a resposta não vai para o WhatsApp', async () => {
  await withApi(async ({ call, login, say, takeSent, userValue }) => {
    const { token } = await login(ana);
    const send = async (text, clientMessageId) => await call('/chat/messages', { body: { clientMessageId, text }, token });

    takeSent();

    const saved = await send('padaria 18,50', 'app-msg-0001');

    assert.equal(saved.status, 200);
    assert.equal(saved.json.duplicate, false);
    assert.match(saved.json.reply, /Anotei: \*padaria\* — R\$ 18,50/i);
    assert.deepEqual(takeSent(), [], 'nada foi enviado ao WhatsApp');

    // O que foi anotado no aplicativo aparece no WhatsApp, e o contrário.
    assert.match(await say(ana, 'quanto gastei esse mês?'), /R\$ 358,25/);
    await say(ana, 'cinema 40');
    assert.equal((await call('/expenses?month=2026-09', { token })).json.totalCents, 39825);

    // Uma pergunta aberta no WhatsApp pode ser respondida no aplicativo.
    assert.match(await say(ana, 'R$ 800'), /de quê|De quê/i);
    assert.doesNotMatch((await send('aluguel', 'app-msg-0002')).json.reply, /Não entendi/);
    assert.ok(Object.values(userValue(ana, 'gastos/2026_8')).some(({ value }) => value === 800), 'a resposta dada no aplicativo completou o pedido');
  });
});

test('api: com o assistente desligado no servidor, não há conversa guardada para devolver', async () => {
  await withApi(async ({ call, login }) => {
    const { token } = await login(ana);

    await call('/chat/messages', { body: { clientMessageId: 'app-sem-ia-1', text: 'pizza 60' }, token });

    const history = await call('/chat/messages', { token });

    assert.equal(history.status, 200);
    assert.deepEqual(history.json, { messages: [], stored: false });
  });
});

test('api: mensagem repetida pelo aplicativo não é processada duas vezes', async () => {
  await withApi(async ({ call, login, userValue }) => {
    const { token } = await login(ana);
    const body = { clientMessageId: 'app-msg-repetida', text: 'pizza 60' };
    const count = () => Object.values(userValue(ana, 'gastos/2026_8')).filter(({ desc }) => /pizza/i.test(desc)).length;
    // Dois toques ao mesmo tempo e uma nova tentativa depois.
    const [first, second] = await Promise.all([call('/chat/messages', { body, token }), call('/chat/messages', { body, token })]);
    const third = await call('/chat/messages', { body, token });

    assert.equal(count(), 1);
    assert.equal(first.json.reply, second.json.reply);
    assert.equal(third.json.reply, first.json.reply);
    assert.deepEqual([first, second, third].map(({ json }) => json.duplicate).sort(), [false, true, true]);
  });

  // Depois de um reinício do servidor, a resposta antiga não existe mais, mas o banco lembra da mensagem.
  await withApi(async ({ call, login, service, userValue }) => {
    const { token } = await login(ana);
    const { devices } = (await call('/devices', { token })).json;

    await service.processarMensagem(ana.phone, 'pizza 60', null, { channel: 'app', messageId: `app:${devices[0].id}:app-msg-antiga` });

    const again = await call('/chat/messages', { body: { clientMessageId: 'app-msg-antiga', text: 'pizza 60' }, token });

    assert.equal(again.status, 409);
    assert.equal(again.json.error.code, 'duplicate');
    assert.equal(Object.values(userValue(ana, 'gastos/2026_8')).filter(({ desc }) => /pizza/i.test(desc)).length, 1);
  });
});

test('api: o banco cai no meio de uma mensagem do aplicativo; a nova tentativa não ouve "já processada" e, passado o prazo, anota uma vez', async () => {
  const faults = { dieOn: null, down: false };

  await withApi(async ({ call, clock, errors, login, userValue }) => {
    const { token } = await login(ana);
    const body = { clientMessageId: 'app-msg-queda', text: 'padaria 12,50' };
    const count = () => Object.values(userValue(ana, 'gastos/2026_8')).filter(({ desc }) => /padaria/i.test(desc)).length;

    // O banco cai na hora de gravar o gasto: a mensagem já estava reservada, e nem liberar deu.
    faults.dieOn = 'push';

    const failed = await call('/chat/messages', { body, token });

    faults.down = false;
    assert.equal(failed.status, 500);
    assert.equal(failed.json.error.code, 'internal');
    assert.ok(!JSON.stringify(failed.json).includes('banco fora do ar'), 'o erro técnico não sai para o aplicativo');
    assert.equal(errors.filter((line) => /Erro na API/.test(line)).length, 1, 'a falha fica no log do servidor');
    assert.ok(!errors.join('\n').includes('padaria'), 'sem o texto da mensagem');
    assert.equal(count(), 0);

    // O aplicativo tenta de novo com o mesmo identificador. Não é "já processada": nada foi anotado.
    const soon = await call('/chat/messages', { body, token });

    assert.equal(soon.status, 503);
    assert.equal(soon.json.error.code, 'in_progress');
    assert.match(soon.json.error.message, /não terminou/);
    assert.equal(soon.headers.get('retry-after'), '120');
    assert.equal(count(), 0);
    // A recusa não fica guardada como resposta: a tentativa seguinte volta a consultar o bot.
    assert.equal((await call('/chat/messages', { body, token })).status, 503);

    // Passado o prazo, a mesma mensagem é processada, uma vez.
    clock.now = new Date(clock.now.getTime() + 2 * 60 * 1000);

    const done = await call('/chat/messages', { body, token });

    assert.equal(done.status, 200);
    assert.equal(done.json.duplicate, false);
    assert.match(done.json.reply, /Anotei: \*padaria\* — R\$ 12,50/);
    assert.equal(count(), 1);

    const repeated = await call('/chat/messages', { body, token });

    assert.deepEqual(repeated.json, { duplicate: true, reply: done.json.reply });
    assert.equal(count(), 1);
  }, { faults });
});

test('api: recusa pedidos malformados sem derrubar nada', async () => {
  await withApi(async ({ call, errors, login }) => {
    const { token } = await login(ana);
    const bad = [
      { clientMessageId: 'app-msg-0001' }, { clientMessageId: 'app-msg-0001', text: '   ' }, { clientMessageId: 'curto', text: 'oi' },
      { clientMessageId: 'app-msg-0001', text: 'a'.repeat(2001) }, { clientMessageId: 'com espaço e ç', text: 'oi' }, { clientMessageId: 'app-msg-0001', text: { $ne: '' } },
    ];

    for (const body of bad) {
      assert.equal((await call('/chat/messages', { body, token })).status, 400, JSON.stringify(body).slice(0, 60));
    }

    assert.equal((await call('/chat/messages', { raw: '{"text": ', token })).status, 400, 'JSON quebrado');
    assert.equal((await call('/chat/messages', { raw: JSON.stringify({ clientMessageId: 'app-msg-0001', text: 'a'.repeat(70000) }), token })).status, 413, 'corpo grande demais');
    assert.equal((await call('/expenses?month=2026-13', { token })).status, 400);
    assert.equal((await call('/expenses?month=../../users', { token })).status, 400);
    assert.equal((await call('/nao-existe', { token })).status, 404);
    assert.equal((await call('/auth/pairing/claim', { body: { id: { $gt: '' }, secret: ['x'] } })).status, 404);
    assert.deepEqual(errors, [], 'nenhum erro interno');
  });
});

test('api: limites de tentativas por endereço e por aparelho', async () => {
  await withApi(async ({ call, clock, login }) => {
    const { token } = await login(ana);
    const statuses = [];

    for (let attempt = 0; attempt < 4; attempt += 1) {
      statuses.push((await call('/auth/pairing', { body: { device: 'x' } })).status);
    }

    // O login acima já usou um pedido: sobram dois de três.
    assert.deepEqual(statuses, [201, 201, 429, 429]);

    const blocked = await call('/auth/pairing', { body: { device: 'x' } });

    assert.equal(blocked.json.error.code, 'too_many_requests');
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);

    const chats = [];

    for (let index = 0; index < 4; index += 1) {
      chats.push((await call('/chat/messages', { body: { clientMessageId: `app-msg-limite-${index}`, text: 'ajuda' }, token })).status);
    }

    assert.deepEqual(chats, [200, 200, 429, 429]);

    // Chave inventada muitas vezes: para de responder 401 e passa a limitar.
    const guesses = [];

    for (let index = 0; index < 4; index += 1) {
      guesses.push((await call('/me', { token: `${index}`.repeat(43) })).status);
    }

    assert.deepEqual(guesses, [401, 401, 401, 429]);

    clock.now = new Date(clock.now.getTime() + 11 * 60 * 1000);
    assert.equal((await call('/auth/pairing', { body: { device: 'x' } })).status, 201, 'a janela passou');
  }, { limits: { authFailures: { max: 3, windowMs: 600000 }, chat: { max: 2, windowMs: 60000 }, pairing: { max: 3, windowMs: 600000 } } });
});

test('api: só os sites da lista leem a resposta no navegador', async () => {
  await withApi(async ({ call }) => {
    const allowed = await call('/auth/pairing', { headers: { Origin: 'https://app.salvamoney.example' }, method: 'OPTIONS' });

    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://app.salvamoney.example');
    // O aplicativo no navegador precisa ler quanto tempo esperar depois de um 429.
    assert.equal(allowed.headers.get('access-control-expose-headers'), 'Retry-After');
    assert.equal(allowed.headers.get('access-control-allow-headers'), 'Authorization, Content-Type');
    assert.equal(allowed.headers.get('access-control-allow-credentials'), null);

    const other = await call('/auth/pairing', { headers: { Origin: 'https://outro.example' }, method: 'OPTIONS' });

    assert.equal(other.headers.get('access-control-allow-origin'), null);
    assert.equal(other.headers.get('x-content-type-options'), 'nosniff');
  });
});

test('exportação: célula que viraria fórmula em planilha sai como texto, e os centavos nunca passam por número quebrado', () => {
  for (const attack of ['=HYPERLINK("http://x.example";"clique")', '+55 11 91111-1111', '-2+3', '@SUM(A1:A9)', '\t=1+1', "=cmd|' /C calc'!A0"]) {
    assert.match(textCell(attack).replace(/^"/, ''), /^'/, attack);
  }

  assert.equal(textCell('Padaria; Centro'), '"Padaria; Centro"');
  assert.equal(textCell('Loja "Tal"'), '"Loja ""Tal"""');
  assert.equal(textCell('linha\u0000com\u0007controle'), 'linha com controle');
  assert.equal(textCell('mercado'), 'mercado', 'texto comum não muda');
  assert.deepEqual([0, 5, 100, 123456, 31245, -990].map(moneyCell), ['0,00', '0,05', '1,00', '1234,56', '312,45', '-9,90']);
});

test('exportação: o arquivo abre em planilha e pode ser importado de volta com os mesmos valores', () => {
  const csv = expensesCsv([
    { category: 'Alimentação', cents: 31245, date: '2026-09-10', description: 'mercado', source: null },
    { category: 'Outros', cents: 1990, date: '2026-09-11', description: '=1+1; "teste"', source: 'banco' },
  ]);

  assert.ok(csv.startsWith('\uFEFFdata;descricao;categoria;valor;origem\r\n'));
  assert.match(csv, /10\/09\/2026;mercado;Alimentação;312,45;anotado\r\n/);
  assert.match(csv, /11\/09\/2026;"'=1\+1; ""teste""";Outros;19,90;banco\r\n/);

  const back = parseInvoiceCsv(csv);

  assert.deepEqual(back.rows.map(({ cents, date }) => [date, cents]), [['2026-09-10', 31245], ['2026-09-11', 1990]]);
  assert.equal(back.invalid, 0);
});

test('api: exportar em CSV entrega só os gastos da própria conta e fica registrado na atividade', async () => {
  await withApi(async ({ call, login }) => {
    const anaApp = await login(ana, 'iPhone da Ana');
    const file = await call('/expenses/export?month=2026-09', { token: anaApp.token });

    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-type'), /^text\/csv; charset=utf-8/);
    assert.equal(file.headers.get('content-disposition'), 'attachment; filename="salvamoney-2026-09.csv"');
    assert.equal(file.headers.get('cache-control'), 'no-store');
    assert.deepEqual(file.text.replace(/^\uFEFF/, '').trim().split('\r\n'), [
      'data;descricao;categoria;valor;origem', '10/09/2026;mercado;Alimentação;312,45;anotado', '12/09/2026;uber;Transporte;27,30;anotado',
    ]);
    assert.doesNotMatch(file.text, /segredo do carlos|999,99/);

    // Parâmetro nenhum troca a conta, e mês malformado não vira caminho de arquivo.
    assert.doesNotMatch((await call(`/expenses/export?month=2026-09&tag=${carlos.tag}&phone=${carlos.phone}`, { token: anaApp.token })).text, /segredo do carlos/);
    assert.equal((await call('/expenses/export', { token: anaApp.token })).status, 400);
    assert.equal((await call('/expenses/export?month=../../etc', { token: anaApp.token })).status, 400);
    assert.equal((await call('/expenses/export?month=2026-09')).status, 401);

    const { events } = (await call('/activity', { token: anaApp.token })).json;

    assert.deepEqual(events.filter(({ type }) => type === 'dados_exportados').map(({ channel, detail }) => [channel, detail]), [
      ['app', 'gastos de 2026-09 em CSV'], ['app', 'gastos de 2026-09 em CSV'],
    ]);
  });
});

test('api: exportação tem limite próprio de pedidos por aparelho', async () => {
  await withApi(async ({ call, login }) => {
    const { token } = await login(ana);

    assert.equal((await call('/expenses/export?month=2026-09', { token })).status, 200);
    assert.equal((await call('/expenses/export?month=2026-09', { token })).status, 200);

    const blocked = await call('/expenses/export?month=2026-09', { token });

    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    assert.equal((await call('/expenses?month=2026-09', { token })).status, 200, 'o resto da API continua respondendo');
  }, { limits: { export: { max: 2, windowMs: 60000 } } });
});

test('api: o mês atual é o do fuso do bot, mesmo quando o relógio do servidor já virou o mês', async () => {
  await withApi(async ({ call, clock, login }) => {
    const { token } = await login(ana);

    // 01:30 do dia 1º de outubro em UTC ainda é 22:30 de 30 de setembro em São Paulo.
    clock.now = new Date('2026-10-01T01:30:00.000Z');

    const late = await call('/expenses', { token });

    assert.equal(late.json.month, '2026-09');
    assert.equal(late.json.totalCents, 33975);

    clock.now = new Date('2026-10-01T03:00:00.000Z');
    assert.deepEqual((await call('/expenses', { token })).json, { items: [], month: '2026-10', totalCents: 0 });
  });
});

test('api: a categoria escolhida no aplicativo vale no WhatsApp, só para a própria conta, e dá para desfazer', async () => {
  await withApi(async ({ call, login, say, userValue }) => {
    const { token } = await login(ana);
    const { token: other } = await login(carlos);
    const act = async (body, session = token) => await call('/dashboard/actions', { body, token: session });
    const categories = () => Object.values(userValue(ana, 'gastos/2026_8') || {}).filter(({ desc }) => /banca do tonho/i.test(desc)).map(({ cat }) => cat);

    // Um lugar que o bot não conhece: anotado pelo WhatsApp, cai em "Outros" e aparece no aplicativo para escolher.
    await say(ana, 'gastei 20 na banca do tonho');
    assert.deepEqual(categories(), ['Outros']);

    const before = (await call('/dashboard', { token })).json.painel;

    assert.deepEqual(before.semCategoria.map(({ chave }) => chave), ['banca do tonho']);

    // Outra pessoa não consegue mexer no gasto da Ana: para a conta dela, esse lugar não existe.
    const intruder = await act({ categoria: 'Feira', chave: 'banca do tonho', nova: true, tipo: 'categoria' }, other);

    assert.deepEqual(categories(), ['Outros'], 'a ação de outra conta não mudou nada');
    assert.ok(!JSON.stringify(intruder.json).includes('Banca do Tonho'));

    const picked = await act({ categoria: 'Feira', chave: 'banca do tonho', nova: true, tipo: 'categoria' });

    assert.equal(picked.status, 200);
    assert.equal(picked.json.mensagem, '*Banca do Tonho* fica em *Feira*. As próximas compras também.');
    assert.deepEqual(picked.json.painel.semCategoria, [], 'a resposta já traz o painel novo, calculado pelo servidor');
    assert.deepEqual(categories(), ['Feira']);

    // O WhatsApp já sabe: a próxima compra no mesmo lugar entra na categoria escolhida no aplicativo.
    assert.match(await say(ana, 'gastei 15 na banca do tonho'), /Feira/);
    assert.deepEqual(categories(), ['Feira', 'Feira']);
    assert.match(await say(ana, 'quanto gastei com feira esse mês?'), /R\$ 35,00/);

    // Ação que não existe: 400, sem mudar nada.
    assert.equal((await act({ tipo: 'apagar-tudo' })).status, 400);
    assert.deepEqual(categories(), ['Feira', 'Feira']);

    // Desfazer pelo aplicativo também vale para o WhatsApp.
    const undone = await act({ de: 'categoria', tipo: 'desfazer' });

    assert.deepEqual([undone.status, undone.json.mensagem], [200, 'Desfiz. Está como antes.']);
    // O gasto que a ação mudou volta a ser o que era. O que foi anotado depois dela, já na categoria
    // nova, fica como foi anotado: desfazer não mexe no que não existia na hora da ação.
    assert.deepEqual(categories(), ['Outros', 'Feira']);
    assert.match(await say(ana, 'gastei 10 na banca do tonho'), /\(Outros\)/, 'a regra aprendida saiu: a próxima compra não vai mais para Feira');
    assert.deepEqual((await call('/dashboard', { token })).json.painel.semCategoria.map(({ chave }) => chave), ['banca do tonho']);
    assert.equal((await act({ de: 'categoria', tipo: 'desfazer' })).json.mensagem, 'Não há nada recente para desfazer.');
  });
});

test('PIN do WhatsApp vincula uma vez, só ao titular e fora do chat do app', async () => {
  await withApi(async ({ call, say, service }) => {
    const pin = (await say(ana, 'pin')).match(/\d{8}/)[0];
    const body = { phone: ana.phone, pin, device: 'Navegador' };
    assert.equal((await call('/auth/pin', { body: { ...body, phone: carlos.phone } })).status, 401);
    const results = await Promise.all([call('/auth/pin', { body }), call('/auth/pin', { body })]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 401]);
    const { token } = results.find(r => r.status === 200).json;
    assert.equal((await call('/me', { token })).json.channels.whatsapp.ending, ana.phone.slice(-4));
    assert.match(await service.processarMensagem(ana.phone, 'pin', null, { channel: 'app' }), /conversa privada/);
  });
});

test('PIN expira, é substituído e bloqueia depois de cinco erros', async () => {
  await withApi(async ({ call, say, clock }) => {
    const request = async () => (await say(ana, 'pin de acesso')).match(/\d{8}/)[0];
    const attempt = async (pin) => (await call('/auth/pin', { body: { phone: ana.phone, pin } })).status;
    const old = await request();
    clock.now = new Date(+clock.now + 300000);
    assert.equal(await attempt(old), 401);
    const next = await request();
    clock.now = new Date(+clock.now + 61000);
    const current = await request();
    if (next !== current) assert.equal(await attempt(next), 401);
    for (let i = 0; i < 5; i++) assert.equal(await attempt(current === '00000000' ? '11111111' : '00000000'), 401);
    assert.equal(await attempt(current), 401);
  });
});
