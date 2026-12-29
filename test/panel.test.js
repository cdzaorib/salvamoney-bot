'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { featureWarnings, resolvePanelUrl } = require('../src/config');
const { registerPanelRoutes } = require('../src/panel/panel-routes');
const { createSafeLog } = require('../src/safe-log');
const { ALL_FEATURES, USERS, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia } = USERS;
const NOW = '2026-12-22T15:00:00.000Z';
const BASE_URL = 'https://bot.example';
const tokenIn = (reply) => reply.match(/\/painel#([\w-]+)/)?.[1] || null;
const hours = (count) => new Date(Date.parse(NOW) + count * 3600000);

function expense(desc, value, cat, date, extra = {}) {
  return { cat, createdAt: `${date}T12:00:00.000Z`, date, desc, origem: 'texto', user: ana.tag, value, ...extra };
}

function seed() {
  const data = friendsSeed();
  const users = data.grupos.SALVAMONEY.usuarios;
  const installment = (number, date) => expense(`Tênis (${number}/4)`, 100, 'Roupas', date, { parcelaId: 'p1', parcelaNum: number, parcelaTotal: 4 });

  Object.assign(users[ana.tag], {
    cartoes: null,
    despesasAnuais: { ipva: { criadoEm: '2026-11-01T12:00:00.000Z', dia: 20, mes: 3, nome: 'IPVA', pagamento: null, valor: 1800 } },
    economias: {
      e1: { criadoEm: '2026-12-06T12:00:00.000Z', data: '2026-12-06', destino: 'meta', para: 'viagem', valor: 500 },
      e2: { criadoEm: '2026-12-06T12:10:00.000Z', data: '2026-12-06', destino: 'anual', para: 'ipva', valor: 450 },
    },
    fixos: { internet: { cat: 'Moradia', desc: 'Internet', dia: 28, value: 120 } },
    gastos: {
      '2026_10': { t1: installment(1, '2026-11-26') },
      '2026_11': {
        d1: expense('iFood', 45.9, 'Alimentação', '2026-12-18'),
        d2: expense('Ifood', 45.9, 'Alimentação', '2026-12-18', { createdAt: '2026-12-18T20:00:00.000Z' }),
        o1: expense('Casa do Zé', 38, 'Outros', '2026-12-15'),
        o2: expense('Casa do Zé', 42, 'Outros', '2026-12-19'),
        t2: installment(2, '2026-12-26'),
      },
      '2027_0': { t3: installment(3, '2027-01-26') },
      '2027_1': { t4: installment(4, '2027-02-26') },
    },
    metas: { viagem: 'ativa' },
    perfilFinanceiro: { diaRecebimento: 5, idadeConfirmada: 'maior', metaMensal: 800, rendaMensal: 4000 },
    saldoInformado: { data: '2026-12-22', em: '2026-12-22T12:00:00.000Z', valor: 1200 },
  });
  Object.assign(users[bia.tag], {
    economias: { b1: { criadoEm: '2026-12-07T12:00:00.000Z', data: '2026-12-07', destino: 'meta', para: 'viagem', valor: 300 } },
    metas: { viagem: 'ativa' },
  });
  data.metasCompartilhadas = {
    viagem: {
      alvo: 5000, criadaEm: '2026-11-01T12:00:00.000Z', criadaPor: ana.tag, nome: 'Viagem',
      participantes: { [ana.tag]: { estado: 'ativa', mostra: 'total', nome: 'Ana' }, [bia.tag]: { estado: 'ativa', mostra: 'total', nome: 'Beatriz' } },
    },
  };

  return data;
}

function panelHarness(options = {}) {
  const harness = createHarness({ configOverrides: { panelUrl: BASE_URL }, now: new Date(NOW), seed: seed(), ...options });
  const { panel } = harness.service;

  return {
    ...harness,
    open: async (user = ana) => await panel.sessionFor(tokenIn(await harness.say(user, 'painel'))),
    panel,
  };
}

test('o link do painel leva um segredo que o banco não guarda e vale por duas horas', async () => {
  const { clock, firebase, panel, say } = panelHarness();
  const reply = await say(ana, 'painel');
  const token = tokenIn(reply);

  assert.match(reply, /https:\/\/bot\.example\/painel#[\w-]{43}\n/);
  assert.match(reply, /vale por 2 horas\. Não encaminhe/);
  assert.equal(JSON.stringify(firebase.getValue('')).includes(token), false);
  assert.equal((await panel.sessionFor(token)).tag, ana.tag);

  clock.now = hours(1.9);
  assert.ok(await panel.sessionFor(token));
  clock.now = hours(2);
  assert.equal(await panel.sessionFor(token), null);
});

test('só o último link abre, e fechar o painel ou sair da conta cancela o acesso', async () => {
  const { firebase, panel, say, sessions } = panelHarness();
  const first = tokenIn(await say(ana, 'abrir meu painel'));
  const second = tokenIn(await say(ana, 'link do painel'));
  const other = tokenIn(await say(bia, 'painel'));

  assert.equal(await panel.sessionFor(first), null);
  assert.ok(await panel.sessionFor(second));

  assert.match(await say(ana, 'fechar painel'), /não abre mais/);
  assert.equal(await panel.sessionFor(second), null);
  assert.ok(await panel.sessionFor(other), 'o painel de outra pessoa continua aberto');

  const third = tokenIn(await say(ana, 'me manda o link do painel'));
  const session = sessions[ana.phone];

  // Outra tag entrou neste telefone: o link antigo não pode mostrar os dados dela.
  sessions[ana.phone] = { ...session, tag: bia.tag, user: bia.tag };
  assert.equal(await panel.sessionFor(third), null);
  sessions[ana.phone] = session;
  assert.ok(await panel.sessionFor(third));
  await say(ana, 'sair da conta');
  assert.equal(await panel.sessionFor(third), null);

  for (const wrong of ['', undefined, 'x', 'a'.repeat(43), '../../users', `${other}a`]) {
    assert.equal(await panel.sessionFor(wrong), null);
  }

  assert.equal(Object.values(firebase.getValue('painelAcessos')).filter(Boolean).length, 2);
});

test('o painel mostra os mesmos números da conversa', async () => {
  const { open, panel, say } = panelHarness();
  const view = await panel.snapshot(await open(), ana.phone);
  const [headline] = (await say(ana, 'quanto posso gastar?')).split('\n').filter((line) => line.includes('livres'));

  assert.equal(headline.includes(view.livre.titulo), true, headline);
  assert.deepEqual(view.livre.partes.map(({ cents, nome }) => [nome, cents]), [['Contas', 12000], ['Parcelas', 10000], ['Sua meta', 30000]]);
  assert.equal(view.livre.livreCents, 120000 - 12000 - 10000 - 30000);
  assert.deepEqual(view.livre.contas.map(({ data, nome, parte }) => [data, nome, parte]), [
    ['2026-12-26', 'Tênis (2/4)', 'cartao'], ['2026-12-28', 'Internet', 'contas'],
  ]);

  assert.equal(view.nome, 'Ana');
  assert.deepEqual(view.revisar.map(({ opcoes, titulo }) => [titulo, opcoes.map(({ acao }) => acao)]), [['Esse gasto está duas vezes?', ['mesma', 'diferente']]]);
  assert.deepEqual(view.semCategoria, [{ cents: 8000, chave: 'casa do ze', compras: 2, nome: 'Casa do Zé' }]);
  assert.equal(view.gastos.totalCents, 4590 * 2 + 8000 + 10000);

  assert.equal(view.parcelas.totalCents, 30000);
  assert.deepEqual(view.parcelas.meses.map(({ cents, mes }) => [mes, cents]), [
    ['2026-12', 10000], ['2027-01', 10000], ['2027-02', 10000], ['2027-03', 0], ['2027-04', 0], ['2027-05', 0],
  ]);
  assert.deepEqual(view.parcelas.meses[0].itens, [{ cents: 10000, fim: '2027-02', nome: 'Tênis', numero: 2, total: 4 }]);

  assert.deepEqual(view.metas.mes, { alvoCents: 80000, totalCents: 50000 });
  assert.deepEqual(view.metas.comNome[0].pessoas, [{ cents: 50000, eu: true, nome: 'Ana' }, { cents: 30000, eu: false, nome: 'Beatriz' }]);
  assert.deepEqual([view.metas.anuais[0].nome, view.metas.anuais[0].totalCents], ['IPVA', 45000]);
});

test('o painel de uma pessoa não leva tag, telefone nem gasto de outra', async () => {
  const { open, panel } = panelHarness();
  const text = JSON.stringify(await panel.snapshot(await open(), ana.phone));

  [ana, bia].forEach(({ phone, tag }) => {
    assert.equal(text.includes(phone), false);
    assert.equal(text.includes(tag), false);
  });

  const partner = await panel.snapshot(await open(bia), bia.phone);

  assert.deepEqual([partner.nome, partner.gastos.totalCents, partner.revisar, partner.parcelas.totalCents], ['Beatriz', 0, [], 0]);
});

test('quem ainda não informou renda nem saldo recebe a orientação no lugar do valor', async () => {
  const { open, panel } = panelHarness({ seed: friendsSeed() });
  const view = await panel.snapshot(await open(), ana.phone);

  assert.deepEqual(view.livre, { bancoFalhou: false, faltaDado: true });
  assert.deepEqual([view.revisar, view.semCategoria, view.metas], [[], [], { anuais: [], comNome: [], mes: null }]);
});

test('resolver uma compra repetida pelo painel vale no WhatsApp e dá para desfazer', async () => {
  const { open, panel, userValue, say } = panelHarness();
  const session = await open();
  const [issue] = (await panel.snapshot(session, ana.phone)).revisar;
  const count = () => Object.values(userValue(ana, 'gastos/2026_11')).filter((item) => /ifood/i.test(item?.desc)).length;
  const resolved = await panel.act(session, ana.phone, { acao: 'mesma', id: issue.id, tipo: 'revisar' });

  assert.equal(resolved.desfazer, 'revisar');
  assert.match(resolved.mensagem, /Deixei só um/);
  assert.deepEqual([resolved.painel.revisar, count()], [[], 1]);
  assert.match(await say(ana, 'revisar'), /Não encontrei compra repetida/);

  // O segundo toque no mesmo botão não muda mais nada.
  const again = await panel.act(session, ana.phone, { acao: 'mesma', id: issue.id, tipo: 'revisar' });

  assert.deepEqual([again.desfazer, again.mensagem, count()], [undefined, 'Esse caso já tinha sido resolvido.', 1]);

  const undone = await panel.act(session, ana.phone, { de: 'revisar', tipo: 'desfazer' });

  assert.deepEqual([undone.painel.revisar.length, count()], [1, 2]);
});

test('escolher a categoria no painel ensina o bot, cria categoria nova e dá para desfazer', async () => {
  const { open, panel, say, userValue } = panelHarness();
  const session = await open();
  const pick = async (data) => await panel.act(session, ana.phone, { chave: 'casa do ze', tipo: 'categoria', ...data });
  const saved = () => ['o1', 'o2'].map((id) => userValue(ana, `gastos/2026_11/${id}/cat`));

  assert.match((await pick({ categoria: 'Feira' })).mensagem, /Não deu para usar essa categoria/);
  assert.match((await pick({ categoria: '<img src=x>', nova: true })).mensagem, /Não deu para usar essa categoria/);
  assert.deepEqual(saved(), ['Outros', 'Outros']);

  const created = await pick({ categoria: 'Feira', nova: true });

  assert.equal(created.mensagem, '*Casa do Zé* fica em *Feira*. As próximas compras também.');
  assert.deepEqual([created.painel.semCategoria, created.painel.categorias.includes('Feira'), saved()], [[], true, ['Feira', 'Feira']]);
  assert.match(await say(ana, 'gastei 15 na casa do zé'), /Feira/);

  const undone = await panel.act(session, ana.phone, { de: 'categoria', tipo: 'desfazer' });

  assert.deepEqual([undone.mensagem, saved(), userValue(ana, 'categorias/feira')], ['Desfiz. Está como antes.', ['Outros', 'Outros'], null]);
  assert.deepEqual(undone.painel.semCategoria.map(({ chave }) => chave), ['casa do ze']);
  assert.match((await panel.act(session, ana.phone, { de: 'categoria', tipo: 'desfazer' })).mensagem, /Não há nada recente/);
});

test('ação desconhecida é recusada sem mudar nada', async () => {
  const { firebase, open, panel } = panelHarness();
  const session = await open();
  const before = JSON.stringify(firebase.getValue(''));

  for (const tipo of ['apagar', 'constructor', '__proto__', '', undefined]) {
    assert.equal(await panel.act(session, ana.phone, { tipo }), null);
  }

  assert.equal(JSON.stringify(firebase.getValue('')), before);
});

test('apagar os dados da conta também derruba o painel', async () => {
  const { firebase, panel, say } = panelHarness();
  const token = tokenIn(await say(ana, 'painel'));

  await say(ana, 'apagar meus dados');
  await say(ana, `APAGAR MEUS DADOS ${ana.tag}`);
  assert.equal(await panel.sessionFor(token), null);
  assert.deepEqual(Object.values(firebase.getValue('painelAcessos') || {}).filter(Boolean), []);
});

test('entende os pedidos de painel sem confundir com gastos', async () => {
  const { say } = panelHarness();

  for (const text of ['Painel', 'meu painel', 'abre o painel', 'quero ver meu painel', 'link do painel', 'manda o link do meu painel', 'dashboard']) {
    assert.ok(tokenIn(await say(ana, text)), text);
  }

  for (const text of ['gastei 300 no painel do carro', 'painel do carro 300', 'quanto gastei no painel?']) {
    assert.equal(tokenIn(await say(ana, text)), null, text);
  }
});

test('sem a flag o bot não envia link, e sem endereço ele avisa', async () => {
  const off = panelHarness({ features: { ...ALL_FEATURES, webPanel: false } });
  const noUrl = panelHarness({ configOverrides: {} });

  assert.equal(tokenIn(await off.say(ana, 'painel')), null);
  assert.equal(await noUrl.say(ana, 'painel'), 'O painel ainda não está pronto para abrir.');
  assert.equal(noUrl.firebase.getValue('painelAcessos'), undefined);
});

test('o endereço do painel vem do PANEL_URL ou do domínio público do Railway', () => {
  assert.equal(resolvePanelUrl({ PANEL_URL: 'https://painel.example/', RAILWAY_PUBLIC_DOMAIN: 'x.up.railway.app' }), 'https://painel.example');
  assert.equal(resolvePanelUrl({ RAILWAY_PUBLIC_DOMAIN: 'x.up.railway.app' }), 'https://x.up.railway.app');
  assert.equal(resolvePanelUrl({}), '');
  assert.match(featureWarnings({ features: { webPanel: true } }).join('\n'), /PANEL_URL/);
  assert.doesNotMatch(featureWarnings({ features: { webPanel: true }, panelUrl: BASE_URL }).join('\n'), /PANEL_URL/);
});

test('o segredo do link não aparece no log, nem com o log detalhado ligado', () => {
  const token = 'a'.repeat(43);
  const logged = createSafeLog(true).logText(`Seu painel\n${BASE_URL}/painel#${token}\nEste link é só seu`);

  assert.equal(logged, `Seu painel\n${BASE_URL}/painel#[oculto]\nEste link é só seu`);
});

async function withServer(options, work) {
  const harness = panelHarness();
  const errors = [];
  const app = express();

  app.use(express.json());
  registerPanelRoutes({ app, logger: { error: (...args) => errors.push(args.join(' ')) }, panel: { ...harness.panel, ...options } });

  const server = app.listen(0, '127.0.0.1');

  await once(server, 'listening');

  try {
    const token = tokenIn(await harness.say(ana, 'painel'));
    const call = async (path, { body, method = 'GET', secret = token } = {}) => await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      body: body && JSON.stringify(body),
      headers: { ...(secret ? { Authorization: `Bearer ${secret}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      method,
    });

    await work({ ...harness, call, errors });
  } finally {
    server.close();
  }
}

test('rotas: a página é pública e sem dados, e os dados só saem com o segredo do link', async () => {
  await withServer({}, async ({ call }) => {
    for (const path of ['/painel', '/painel/painel.css', '/painel/painel.js', '/painel/gabarito.woff2']) {
      const response = await call(path, { secret: '' });

      assert.equal(response.status, 200, path);
      assert.match(response.headers.get('content-security-policy'), /default-src 'none'.*script-src 'self'.*frame-ancestors 'none'/);
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    }

    assert.equal((await call('/painel/panel-routes.js', { secret: '' })).status, 404);
    assert.equal((await call('/painel/..%2fpanel-routes.js', { secret: '' })).status >= 400, true);

    for (const secret of ['', 'errado', 'a'.repeat(43)]) {
      const refused = await call('/api/painel', { secret });

      assert.deepEqual([refused.status, await refused.json()], [401, { ok: false }]);
    }

    const response = await call('/api/painel');

    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).painel.nome, 'Ana');
  });
});

test('rotas: agir, fechar o painel e falhar sem expor detalhes', async () => {
  await withServer({}, async ({ call }) => {
    const { painel } = await (await call('/api/painel')).json();
    const resolved = await call('/api/painel', { body: { acao: 'mesma', id: painel.revisar[0].id, tipo: 'revisar' }, method: 'POST' });

    assert.equal((await resolved.json()).painel.revisar.length, 0);
    assert.equal((await call('/api/painel', { body: { tipo: 'apagar' }, method: 'POST' })).status, 400);
    assert.equal((await call('/api/painel', { method: 'POST' })).status, 400);
    assert.equal((await call('/api/painel', { method: 'DELETE' })).status, 200);
    assert.equal((await call('/api/painel')).status, 401);
  });

  await withServer({ snapshot: async () => { throw new Error('saldo 1200 de Ana'); } }, async ({ call, errors }) => {
    const failed = await call('/api/painel');

    assert.deepEqual([failed.status, await failed.json()], [500, { ok: false }]);
    assert.equal(errors.length, 1);
    assert.doesNotMatch(errors[0], /1200|Ana/);
  });
});

test('agentes do painel exigem sessão e carregam apenas dados da conta autenticada', async () => {
  await withServer({}, async ({ call }) => {
    const body = { agente: 'orcamento', phone: bia.phone, user: bia.tag };
    const refused = await call('/api/painel/agentes', { body, method: 'POST', secret: '' });
    assert.equal(refused.status, 401);
    const invalid = await call('/api/painel/agentes', { body: { agente: '__proto__' }, method: 'POST' });
    assert.equal(invalid.status, 400);
    const approved = await call('/api/painel/agentes', { body, method: 'POST' });
    assert.equal(approved.status, 200);
    assert.equal(approved.headers.get('cache-control'), 'no-store');
    const result = await approved.json();
    assert.equal(result.modo, 'local');
    assert.equal(result.fatos.find(fact => fact.rotulo === 'Saldo livre calculado').valor, 68000);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(ana.phone + '|' + bia.phone));
  });
});

test('lançamentos no painel preservam total do mês e não expõem identificadores', async () => {
  const { open, panel } = panelHarness();
  const view = await panel.snapshot(await open(), ana.phone);
  assert.equal(view.transacoes.total, 5);
  assert.equal(view.transacoes.itens.filter(x => x.status === 'pago').reduce((acc, x) => acc + x.cents, 0), view.gastos.totalCents);
  assert.ok(view.transacoes.itens.every(x => Object.keys(x).sort().join(',') === 'categoria,cents,data,nome,status'));
  const other = await panel.snapshot(await open(bia), bia.phone);
  assert.equal(other.transacoes.total, 0);
});

test('chat web somente anunciado se houver adaptador seguro; payload não escolhe a identidade', async () => {
  const message = { mensagem: 'Quanto posso gastar?', id: '3fc4a0d6-87b1-45d1-8653-f0d985ce1986', phone: bia.phone, tag: bia.tag };
  await withServer({}, async ({ call }) => {
    const response = await call('/api/painel');
    assert.equal((await response.json()).capacidades.chat, false);
    assert.equal((await call('/api/painel/chat', { body: message, method: 'POST' })).status, 400);
  });
  let calls = 0;
  await withServer({ chat: async (session, phone, payload) => {
    calls++;
    assert.equal(session.tag, ana.tag);
    assert.equal(phone, ana.phone);
    assert.deepEqual(payload, { mensagem: message.mensagem, id: message.id });
    return { resposta: 'Resposta de teste' };
  } }, async ({ call }) => {
    assert.equal((await (await call('/api/painel')).json()).capacidades.chat, true);
    assert.equal((await call('/api/painel/chat', { body: message, method: 'POST', secret: '' })).status, 401);
    assert.equal((await call('/api/painel/chat', { body: { ...message, id: 'bad' }, method: 'POST' })).status, 400);
    assert.equal((await call('/api/painel/chat', { body: { ...message, mensagem: ' ' }, method: 'POST' })).status, 400);
    assert.deepEqual(await (await call('/api/painel/chat', { body: message, method: 'POST' })).json(), { resposta: 'Resposta de teste' });
    assert.equal(calls, 1);
  });
});
