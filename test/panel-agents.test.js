'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { AGENTS, agentFacts, createPanelAgents } = require('../src/panel/panel-agents');
const { parseCents, simulatePurchase } = require('../src/panel/public/painel-math');

const snapshot = {
  livre: { livreCents: 25000, partes: [{ cents: 10000 }], contas: [{ nome: 'Compra privada' }] },
  gastos: { totalCents: 127000, categorias: [{ nome: 'Categoria pessoal', cents: 127000 }] },
  parcelas: { totalCents: 42000, meses: [{ cents: 20000 }, { cents: 22000 }] },
  metas: { comNome: [{ nome: 'Meta privada', totalCents: 2500, alvoCents: 5000 }], anuais: [], mes: null },
  assinaturas: [{ nome: 'Assinatura privada', grupo: 'assinatura', antesCents: 1000, cents: 2000 }],
  revisar: [{ id: 'segredo' }], semCategoria: [],
};

test('agentes retornam fatos específicos sem nomes ou identificadores', () => {
  for (const agent of AGENTS) {
    const result = agentFacts(agent, snapshot);
    assert.ok(result.fatos.length);
    assert.doesNotMatch(JSON.stringify(result), /Compra privada|Categoria pessoal|Meta privada|Assinatura privada|segredo/);
  }
  assert.deepEqual(agentFacts('orcamento', snapshot).fatos.map(x => x.valor), [127000, 25000, 10000]);
  assert.deepEqual(agentFacts('parcelas', snapshot).fatos.map(x => x.valor), [42000, 22000, 2]);
  assert.deepEqual(agentFacts('metas', snapshot).fatos.map(x => x.valor), [1, 1]);
  assert.deepEqual(agentFacts('recorrencias', snapshot).fatos.map(x => x.valor), [1, 2000, 1]);
  assert.deepEqual(agentFacts('revisao', snapshot).fatos.map(x => x.valor), [1, 0]);
  assert.equal(agentFacts('__proto__', snapshot), null);
});

test('sem saldo, não inventa valor nem chama IA', async () => {
  let calls = 0;
  const agents = createPanelAgents({ complete: async () => { calls++; return { ok: true, text: 'Revise suas contas.' }; } });
  const result = await agents.run({ tag: 'ana' }, { ...snapshot, livre: { faltaDado: true } }, 'orcamento');
  assert.equal(result.modo, 'local');
  assert.equal(result.fatos.length, 1);
  assert.equal(calls, 0);
});

test('IA recebe só fatos agregados, mantém os valores locais e limita chamadas por usuário', async () => {
  let current = 1000;
  let calls = 0;
  const agents = createPanelAgents({
    now: () => current,
    complete: async (session, request) => {
      calls++;
      assert.equal(request.requireConsent, true);
      assert.doesNotMatch(JSON.stringify(request), /ana|Compra privada|Categoria pessoal|segredo/);
      return { ok: true, text: 'Revise as despesas previstas antes de assumir novos compromissos.' };
    },
  });
  const result = await agents.run({ tag: 'ana' }, snapshot, 'orcamento');
  assert.equal(result.modo, 'ia');
  assert.deepEqual(result.fatos, agentFacts('orcamento', snapshot).fatos);
  assert.equal((await agents.run({ tag: 'ana' }, snapshot, 'parcelas')).modo, 'local');
  assert.equal((await agents.run({ tag: 'bia' }, snapshot, 'parcelas')).modo, 'ia');
  current += 15001;
  assert.equal((await agents.run({ tag: 'ana' }, snapshot, 'parcelas')).modo, 'ia');
  assert.equal(calls, 3);
});

test('IA sem consentimento, com erro ou número inventado retorna análise local', async () => {
  for (const complete of [
    undefined,
    async () => ({ ok: false, reason: 'sem_consentimento' }),
    async () => ({ ok: true, text: 'Você pode gastar R$ 99999 agora.' }),
    async () => { throw new Error('timeout'); },
  ]) {
    const result = await createPanelAgents({ complete }).run({ tag: 'ana' }, snapshot, 'orcamento');
    assert.equal(result.modo, 'local');
    assert.equal(result.analise, agentFacts('orcamento', snapshot).analise);
  }
});

test('simulador mantém centavos exatos e não aceita valores inválidos', () => {
  assert.equal(parseCents('123,45'), 12345);
  assert.equal(parseCents('0.01'), 1);
  assert.equal(parseCents('1.1'), 110);
  for (const x of ['1e3', '0', '-20', '10.001', 'abc', '', '100000001']) assert.equal(parseCents(x), null);
  const scenario = simulatePurchase('100.00', '3', '103.01');
  assert.deepEqual(scenario, { cash: 10000, total: 10301, difference: 301, payments: [3434, 3434, 3433] });
  assert.equal(scenario.payments.reduce((acc, x) => acc + x, 0), scenario.total);
  assert.equal(simulatePurchase('100', '0'), null);
  assert.equal(simulatePurchase('100', '73'), null);
  assert.equal(simulatePurchase('0.01', '5'), null);
});
