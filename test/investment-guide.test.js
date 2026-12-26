'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseGuideCommand } = require('../src/bot/investment-guide-service');
const { parseInvestmentSimulation, simulateInvestment } = require('../src/bot/investment-simulation');
const { SELIC_URL, createSelicClient } = require('../src/research/selic-client');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

const { ana } = USERS;
const NOW = new Date('2026-12-22T15:00:00.000Z');
const READY = { despesasEssenciais: 2000, dividasInformadas: true, idadeConfirmada: 'maior', rendaMensal: 5000, reservaAtual: 12000 };
const selicReply = (body, ok = true) => async () => ({ ok, text: async () => body });
const SELIC_15 = selicReply('[{"data":"22/12/2026","valor":"15.00"}]');

function harness(profile = {}, options = {}) {
  return createHarness({ now: NOW, seed: baseSeed({ [ana.tag]: { perfilFinanceiro: profile } }), ...options });
}

test('a simulação usa juros compostos e o imposto pelo tempo de cada depósito', () => {
  // Mesma fórmula da Calculadora do Cidadão do Banco Central, com depósito no começo do mês.
  const monthly = simulateInvestment({ annualRate: (1.01 ** 12 - 1) * 100, monthlyCents: 10000, months: 12 });

  assert.equal(monthly.investedCents, 120000);
  assert.equal(monthly.investedCents + monthly.earnedCents, 128093);

  const once = simulateInvestment({ annualRate: 10, initialCents: 100000, months: 12 });

  assert.deepEqual(once, { earnedCents: 10000, investedCents: 100000, netCents: 108250, taxCents: 1750 });
  assert.equal(simulateInvestment({ annualRate: 10, initialCents: 100000, months: 5 }).taxCents, Math.round((100000 * (1.1 ** (5 / 12) - 1)) * 0.225));
  assert.equal(simulateInvestment({ annualRate: 21, initialCents: 100000, months: 24 }).taxCents, Math.round(46410 * 0.15));
});

test('a simulação entende o jeito de falar e não pega outras contas', () => {
  const parse = parseInvestmentSimulation;

  assert.deepEqual(parse('simular investimento 1.000 mais 200 por mês por 2 anos a 10% ao ano'), {
    initialCents: 100000, monthlyCents: 20000, months: 24, rate: { annual: 10 },
  });
  assert.equal(parse('se eu guardar 500 por mês quanto terei em 1 ano e meio?').months, 18);
  assert.deepEqual(parse('simular 300 por mês por 24 meses'), { initialCents: 0, monthlyCents: 30000, months: 24, rate: null });
  assert.deepEqual(parse('quanto rende 1000 a 110% do CDI em 6 meses').rate, { ofSelic: 110 });
  assert.equal(Math.round(parse('quanto rende 1000 a 1% ao mês em 6 meses').rate.annual * 100), 1268);
  ['quanto dá 30 mais 20', 'quanto fica 1200 em 6x', 'simular 1200 em 6x', 'quanto rende 1000 na poupança', 'se eu guardar 500', 'quanto gastei em 2 meses']
    .forEach((text) => assert.equal(parse(text), null, text));
  assert.deepEqual(parse('simular investimento'), { error: true });
  assert.deepEqual(parse('simular investimento 100 por 900 meses'), { error: true });
});

test('a taxa vem do Banco Central, fica guardada e nunca é inventada', async () => {
  const urls = [];
  const clock = { now: NOW };
  let reply = SELIC_15;
  const currentSelic = createSelicClient({
    fetchImpl: async (url, options) => { urls.push(url); return await reply(url, options); },
    logger: {},
    now: () => clock.now,
  });

  assert.equal(await currentSelic(), 15);
  assert.equal(await currentSelic(), 15);
  assert.deepEqual(urls, [SELIC_URL], 'a segunda consulta usa a taxa guardada');

  for (const broken of [selicReply('[]'), selicReply('<html>'), selicReply('[{"valor":"abc"}]'), selicReply('[{"valor":"1500"}]'), selicReply('[{"valor":""}]'), selicReply('', false), async () => { throw new Error('fora do ar'); }]) {
    clock.now = new Date(clock.now.getTime() + 13 * 3600000);
    reply = broken;
    assert.equal(await currentSelic(), null);
  }
});

test('simular investimento mostra o valor final e de onde veio a taxa', async () => {
  const { say } = harness({}, { fetchImpl: SELIC_15 });
  const reply = await say(ana, 'simular investimento 500 por mês por 12 meses');

  assert.match(reply, /Você coloca: R\$ 6\.000\nRende: cerca de R\$ 477\nImposto de renda: cerca de R\$ 96\nNo fim você tem: \*R\$ 6\.381\*/);
  assert.match(reply, /Selic de hoje, 15% ao ano \(Banco Central, 22\/12\/2026\)/);
  assert.match(await say(ana, 'simular investimento 500 por mês'), /em 1 ano:[\s\S]*em 5 anos:[\s\S]*em 10 anos:/);
});

test('sem o Banco Central, pede a taxa em vez de chutar', async () => {
  const { say } = harness();

  assert.match(await say(ana, 'simular investimento 500 por mês por 12 meses'), /Não consegui consultar a Selic/);
  assert.match(await say(ana, 'simular investimento 500 por mês por 12 meses a 10% ao ano'), /taxa que você informou: 10% ao ano/);
});

test('como investir pergunta só o que falta e fala do próximo passo', async () => {
  const { say, sessions, userValue } = harness({ despesasEssenciais: 2000, rendaMensal: 3000 });

  assert.match(await say(ana, 'quero começar a investir'), /3 perguntas rápidas[\s\S]*dívida com juros/);
  assert.match(await say(ana, 'não'), /Quanto você já tem guardado/);
  assert.match(await say(ana, 'uns 1500'), /18 anos ou mais/);

  const guide = await say(ana, 'sim');

  assert.match(guide, /a reserva de emergência/);
  assert.match(guide, /6 meses de reserva são R\$ 12\.000\. Você já tem R\$ 1\.500/);
  assert.match(guide, /Guardando R\$ 150 por mês, você chega lá em 5 anos e 10 meses/);
  assert.match(guide, /Tesouro Selic ou CDB/);
  assert.match(guide, /não uma recomendação individual/);
  assert.deepEqual({ ...userValue(ana, 'perfilFinanceiro') }, {
    despesasEssenciais: 2000, dividasInformadas: true, idadeConfirmada: 'maior', rendaMensal: 3000, reservaAtual: 1500,
  });
  assert.equal(sessions[ana.phone].pendingAction, undefined);
  assert.match(await say(ana, 'como investir'), /a reserva de emergência/, 'não pergunta de novo');
});

test('dívida cara vem antes de investir', async () => {
  const { say } = harness({ idadeConfirmada: 'maior', rendaMensal: 3000, reservaAtual: 0 });

  assert.match(await say(ana, 'como investir'), /Só uma pergunta antes/);
  assert.match(await say(ana, 'sim'), /quanto falta pagar/);

  const guide = await say(ana, 'cartão 2000 juros 12% ao mês');

  assert.match(guide, /quitar a dívida \(cartão\)[\s\S]*R\$ 2\.000 a 12% ao mês[\s\S]*R\$ 12 por mês/);
  assert.doesNotMatch(guide, /Tesouro|CDB/);
  assert.match(await say(ana, 'tenho 5000 para investir'), /Use R\$ 2\.000 para quitar essa dívida e deixe os outros R\$ 3\.000 como reserva/);
});

test('com a reserva completa fala dos prazos, e de ações só para quem aceita risco', async () => {
  const careful = await harness({ ...READY, perfilRisco: 'conservador' }).say(ana, 'onde investir meu dinheiro?');

  assert.match(careful, /Sua base está pronta[\s\S]*Tesouro IPCA\+/);
  assert.doesNotMatch(careful, /ações/);
  assert.match(await harness({ ...READY, perfilRisco: 'arrojado' }).say(ana, 'me fala sobre investimentos'), /ETFs de ações/);
});

test('menor de idade recebe só educação financeira', async () => {
  const { say } = harness({ ...READY, idadeConfirmada: undefined });

  assert.match(await say(ana, 'quero investir'), /18 anos/);
  assert.match(await say(ana, 'não'), /Educação financeira/);
  assert.doesNotMatch(await say(ana, 'onde investir?'), /Tesouro|CDB|ações/);
});

test('um gasto no meio da conversa continua sendo gasto', async () => {
  const { say, userValue } = harness({ dividasInformadas: true, idadeConfirmada: 'maior' });

  assert.match(await say(ana, 'como investir'), /Quanto você já tem guardado/);
  await say(ana, 'gastei 30 no mercado');
  assert.equal(Object.values(userValue(ana, 'gastos/2026_11'))[0].value, 30);
  assert.equal(userValue(ana, 'perfilFinanceiro/reservaAtual'), undefined);
  assert.match(await say(ana, 'nada'), /a reserva de emergência/, 'a pergunta continua em aberto');
});

test('operação de alto risco não vira sugestão, e a pesquisa só aparece se estiver ligada', async () => {
  assert.match(await harness(READY).say(ana, 'quero investir em day trade'), /Não recomendo operações alavancadas/);
  assert.match(await harness(READY).say(ana, 'como investir'), /pesquisar investimentos/);
  assert.doesNotMatch(await harness(READY, { features: {} }).say(ana, 'como investir'), /pesquisar investimentos/);
  assert.equal(parseGuideCommand('gastei 30 em investimentos'), null);
  assert.equal(parseGuideCommand('pesquisar investimentos'), null);
});
