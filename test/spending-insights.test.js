'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { detectarCategoria } = require('../src/bot/categories');
const { classifyExpense, findMerchant, resolveSubcategory } = require('../src/bot/merchants');
const { createDateUtils } = require('../src/bot/date-utils');
const {
  buildBreakdown,
  categoryMessage,
  detectRecurring,
  periodHighlights,
  projectMonth,
} = require('../src/bot/spending-insights');
const { parseInsightCommand, resolveTarget } = require('../src/bot/spending-insights-service');
const { parsearGasto } = require('../src/expense-parser');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

function expense(desc, value, cat, date = '2026-09-10', extra = {}) {
  return { cat, date, desc, value, ...extra };
}

function seedWithHistory() {
  return baseSeed({
    111111: {
      fixos: { f1: { cat: 'Moradia', desc: 'internet', dia: 10, value: 99.9 } },
      gastos: {
        '2026_6': {
          b1: expense('netflix', 44.9, 'Lazer', '2026-07-10'),
          b2: expense('academia smart fit', 119.9, 'Academia', '2026-07-05'),
        },
        '2026_7': {
          a1: expense('ifood', 30, 'Alimentação', '2026-08-05'),
          a2: expense('netflix', 44.9, 'Lazer', '2026-08-10'),
          a3: expense('mercado', 250, 'Alimentação', '2026-08-12'),
          a4: expense('uber', 90, 'Transporte', '2026-08-28'),
          a5: expense('academia smart fit', 119.9, 'Academia', '2026-08-05'),
        },
      },
      perfilFinanceiro: { orcamentoMensal: 3000 },
    },
  });
}

async function registerMonth(harness, user) {
  for (const text of ['ifood 42,90', 'ifood 38', '99 food 35', 'mercado 120', 'assaí 310,50', 'almoço 32', 'uber 25', '99 18', 'netflix 44,90', 'academia smart fit 119,90']) {
    assert.match(await harness.say(user, text), /registrado/);
  }
}

test('catálogo: reconhece estabelecimentos, apelidos de fatura e o mais específico vence', () => {
  assert.equal(findMerchant('IFD*IFOOD CLUB').nome, 'iFood');
  assert.equal(findMerchant('99 food').nome, '99Food');
  assert.equal(findMerchant('corrida 99').nome, '99');
  assert.equal(findMerchant('uber eats').nome, 'Uber Eats');
  assert.equal(findMerchant('UBER *TRIP').nome, 'Uber');
  assert.equal(findMerchant('mercado livre').nome, 'Mercado Livre');
  assert.equal(findMerchant('presente da tia'), null);
  assert.deepEqual(resolveSubcategory('delivery'), { categoria: 'Alimentação', sub: 'Delivery' });
});

test('catálogo: categoria do gasto é respeitada e o estabelecimento só detalha quando combina', () => {
  assert.deepEqual(classifyExpense({ cat: 'Alimentação', desc: 'ifood' }), {
    assinatura: false,
    categoria: 'Alimentação',
    estabelecimento: 'iFood',
    sub: 'Delivery',
  });
  // O usuário corrigiu a categoria: a subcategoria do catálogo deixa de valer.
  assert.equal(classifyExpense({ cat: 'Lazer', desc: 'ifood' }).sub, 'Outros');
  assert.equal(classifyExpense({ cat: 'Lazer', desc: 'netflix' }).assinatura, true);
});

test('categorias: estabelecimentos conhecidos e regras do usuário definem a categoria', () => {
  assert.equal(detectarCategoria('99 food'), 'Alimentação');
  assert.equal(detectarCategoria('99'), 'Transporte');
  assert.equal(detectarCategoria('uber eats'), 'Alimentação');
  assert.equal(detectarCategoria('mercado livre'), 'Outros');
  assert.equal(detectarCategoria('ifood', [{ nome: 'Lazer', palavras: ['ifood'], regra: true }]), 'Lazer');
});

test('parser: "99" como nome do aplicativo não vira o valor do gasto', () => {
  assert.deepEqual(parsearGasto('99 food 35'), { desc: '99 food', valor: 35 });
  assert.deepEqual(parsearGasto('99 18'), { desc: '99', valor: 18 });
  assert.deepEqual(parsearGasto('no 99pop 18,50'), { desc: '99pop', valor: 18.5 });
  // Sem nome de app depois do 99, o comportamento antigo continua.
  assert.deepEqual(parsearGasto('99 almoço'), { desc: 'almoço', valor: 99 });
});

test('raio-x puro: soma em centavos por categoria, subcategoria e estabelecimento', () => {
  const breakdown = buildBreakdown([
    expense('ifood', 40.1, 'Alimentação'),
    expense('ifood', 40.2, 'Alimentação'),
    expense('99 food', 35, 'Alimentação'),
    expense('mercado', 120, 'Alimentação'),
    expense('assaí', 310.5, 'Alimentação'),
    expense('uber', 25, 'Transporte'),
    expense('gasto inválido', 0, 'Outros'),
  ]);
  const food = breakdown.categories[0];
  const delivery = food.subs.find((sub) => sub.nome === 'Delivery');

  assert.equal(breakdown.totalCents, 57080);
  assert.equal(breakdown.count, 6);
  assert.equal(food.nome, 'Alimentação');
  assert.equal(food.totalCents, 54580);
  assert.deepEqual(food.subs.map((sub) => sub.nome), ['Mercado', 'Delivery']);
  assert.equal(delivery.totalCents, 11530);
  assert.deepEqual(delivery.places.map((place) => [place.nome, place.totalCents, place.count]), [['iFood', 8030, 2], ['99Food', 3500, 1]]);

  const message = categoryMessage({ breakdown, category: 'Alimentação', monthLabel: 'setembro' });

  assert.match(message, /Você gastou \*R\$ 545,80\* com alimentação \(96% do mês, 5 gastos\), sendo:/);
  assert.match(message, /• \*Delivery\* R\$ 115,30 \(21%\) — iFood R\$ 80,30 \(2x\) e 99Food R\$ 35,00/);
  assert.match(message, /• \*Mercado\* R\$ 430,50 \(79%\) — Assaí R\$ 310,50 e outros R\$ 120,00/);
});

test('raio-x puro: projeção não multiplica contas mensais nem parcelas', () => {
  const expenses = [
    expense('aluguel', 1000, 'Moradia'),
    expense('tv (1/10x)', 200, 'Outros', '2026-09-02', { parcelaId: 'p1' }),
    expense('mercado', 300, 'Alimentação'),
  ];

  // 300 variáveis em 10 dias → +600 nos 20 dias restantes; fixos não se repetem.
  assert.equal(projectMonth(expenses, { dayOfMonth: 10, daysInMonth: 30 }), 210000);
  assert.equal(projectMonth(expenses, { dayOfMonth: 2, daysInMonth: 30 }), null);
});

test('assinaturas: catálogo, repetição mensal estável e compras do dia a dia fora', () => {
  const months = [
    [expense('netflix', 44.9, 'Lazer'), expense('aluguel', 1200, 'Moradia'), expense('ifood', 40, 'Alimentação')],
    [expense('netflix', 44.9, 'Lazer'), expense('aluguel', 1200, 'Moradia'), expense('ifood', 41, 'Alimentação')],
    [expense('spotify', 21.9, 'Lazer'), expense('aluguel', 1250, 'Moradia'), expense('ifood', 40, 'Alimentação')],
  ];
  const recurring = detectRecurring(months);

  assert.deepEqual(recurring.map((item) => item.nome), ['Aluguel', 'Netflix', 'Spotify']);
  assert.equal(recurring[0].mensalCents, 125000);
});

test('comandos: períodos, alvos e o que deve seguir para a consulta antiga', () => {
  assert.deepEqual(parseInsightCommand('raio-x do mês passado'), { action: 'month', period: { type: 'previous' } });
  assert.deepEqual(parseInsightCommand('Raio-X de novembro'), { action: 'month', period: { month: 11, type: 'named' } });
  assert.deepEqual(parseInsightCommand('quanto gastei com comida esse mês?'), {
    action: 'target',
    explicit: false,
    period: { type: 'current' },
    query: 'comida',
  });
  assert.equal(parseInsightCommand('quanto gastei hoje'), null);
  assert.equal(parseInsightCommand('quanto gastei esse mês'), null);
  assert.equal(parseInsightCommand('mercado 45,90'), null);
  assert.deepEqual(resolveTarget('comida'), { category: 'Alimentação', type: 'category' });
  assert.deepEqual(resolveTarget('ifood e 99food'), { names: ['iFood', '99Food'], type: 'places' });
  assert.equal(resolveTarget('presente da minha mae'), null);
});

test('integração: "quanto gastei com comida" detalha delivery, mercado e estabelecimentos', async () => {
  const harness = createHarness({ seed: seedWithHistory() });

  await registerMonth(harness, USERS.ana);

  const reply = await harness.say(USERS.ana, 'quanto gastei com comida esse mês?');

  assert.match(reply, /\*Alimentação em setembro\*/);
  assert.match(reply, /Você gastou \*R\$ 578,40\* com alimentação/);
  assert.match(reply, /• \*Mercado\* R\$ 430,50 \(74%\) — Assaí R\$ 310,50 e outros R\$ 120,00/);
  assert.match(reply, /• \*Delivery\* R\$ 115,90 \(20%\) — iFood R\$ 80,90 \(2x\) e 99Food R\$ 35,00/);
  assert.match(reply, /Em agosto, até o dia 25, foram R\$ 280,00: você gastou R\$ 298,40 a mais/);

  const places = await harness.say(USERS.ana, 'quanto gastei com ifood e 99food');

  assert.match(places, /\*iFood e 99Food em setembro\*/);
  assert.match(places, /Você gastou \*R\$ 115,90\* em 3 compras/);

  const sub = await harness.say(USERS.ana, 'detalhar delivery');

  assert.match(sub, /Você gastou \*R\$ 115,90\* com delivery — 3 gastos/);
  assert.match(sub, /Isso é 20% de Alimentação/);
});

test('integração: raio-x do mês traz categorias, comparação com o mesmo período e projeção', async () => {
  const harness = createHarness({ seed: seedWithHistory() });

  await registerMonth(harness, USERS.ana);

  const reply = await harness.say(USERS.ana, 'raio-x');

  assert.match(reply, /\*Raio-x de setembro\* \(até o dia 25\)/);
  assert.match(reply, /Total: \*R\$ 786,20\* em 10 gastos/);
  assert.match(reply, /1\) 🍽️ \*Alimentação\* R\$ 578,40 \(74%\)/);
  assert.match(reply, /Mercado R\$ 430,50 · Delivery R\$ 115,90 · Restaurante R\$ 32,00/);
  assert.match(reply, /Onde mais foi dinheiro: Assaí R\$ 310,50/);
  // Agosto inteiro soma 534,80, mas só 444,80 até o dia 25.
  assert.match(reply, /Em agosto, até o dia 25, foram R\$ 444,80/);
  assert.match(reply, /No ritmo atual, setembro fecha perto de R\$ [\d.]+,00\. Dentro do orçamento de R\$ 3\.000,00\./);

  const previous = await harness.say(USERS.ana, 'raio-x do mês passado');

  assert.match(previous, /\*Raio-x de agosto\*\n/);
  assert.match(previous, /Total: \*R\$ 534,80\* em 5 gastos/);
});

test('integração: assinaturas somam custo mensal e anual sem duplicar gasto fixo', async () => {
  const harness = createHarness({ seed: seedWithHistory() });

  await registerMonth(harness, USERS.ana);

  const reply = await harness.say(USERS.ana, 'minhas assinaturas');

  assert.match(reply, /• Smart Fit: R\$ 119,90\/mês \(R\$ 1\.438,80\/ano\)/);
  assert.match(reply, /• Netflix: R\$ 44,90\/mês/);
  assert.match(reply, /Gastos fixos cadastrados:\n• Internet: R\$ 99,90\/mês \(dia 10\)/);
  assert.match(reply, /Total recorrente: \*R\$ 264,70 por mês\* — R\$ 3\.176,40 por ano\./);
});

test('integração: consulta livre continua na busca antiga e nada muda com a flag desligada', async () => {
  const harness = createHarness({ seed: seedWithHistory() });

  await registerMonth(harness, USERS.ana);
  await harness.say(USERS.ana, 'presente da mãe 80');

  const legacy = await harness.say(USERS.ana, 'quanto gastei com presente da mãe?');

  assert.doesNotMatch(legacy, /Raio-x|sendo:/);
  assert.match(legacy, /80,00/);

  const off = createHarness({ features: { ...ALL_FEATURES, insights: false }, seed: seedWithHistory() });

  await registerMonth(off, USERS.ana);

  const reply = await off.say(USERS.ana, 'quanto gastei com comida esse mês?');

  assert.doesNotMatch(reply, /sendo:/);
  assert.doesNotMatch(await off.say(USERS.ana, 'raio-x'), /Raio-x de setembro/);
});

test('integração: raio-x usa apenas os gastos do próprio usuário', async () => {
  const harness = createHarness({ seed: seedWithHistory() });

  await registerMonth(harness, USERS.ana);
  await harness.say(USERS.carlos, 'ifood 500');

  const ana = await harness.say(USERS.ana, 'detalhar delivery');
  const carlos = await harness.say(USERS.carlos, 'detalhar delivery');

  assert.match(ana, /R\$ 115,90/);
  assert.match(carlos, /Você gastou \*R\$ 500,00\* com delivery — 1 gasto/);
});

test('relatório semanal: frases curtas com a divisão da maior categoria e os lugares', () => {
  const breakdown = buildBreakdown([
    expense('ifood', 62.5, 'Alimentação'),
    expense('ifood', 48, 'Alimentação'),
    expense('99 food', 39.9, 'Alimentação'),
    expense('mercado assai', 310, 'Alimentação'),
    expense('presente da tia', 80, 'Outros'),
  ]);

  assert.deepEqual(periodHighlights(breakdown, 'Alimentação'), {
    detail: 'sendo Mercado R$ 310,00 e Delivery R$ 150,40',
    places: 'Assaí R$ 310,00, iFood R$ 110,50 (2x) e 99Food R$ 39,90',
  });

  // Categoria de um tipo só não ganha "sendo"; compra avulsa sem loja conhecida não é "lugar".
  assert.deepEqual(periodHighlights(buildBreakdown([expense('presente da tia', 80, 'Outros')]), 'Outros'), { detail: '', places: '' });
  assert.deepEqual(periodHighlights(null, 'Alimentação'), { detail: '', places: '' });
});

test('integração: relatório semanal detalha a maior categoria e respeita a flag', async () => {
  // O relatório semanal usa o relógio real: os gastos entram com a data de hoje.
  const dateUtils = createDateUtils({ monthIndexMode: 'zero', timeZone: 'America/Sao_Paulo' });
  const today = dateUtils.todayIso();
  const seed = () => baseSeed({
    111111: {
      gastos: {
        [dateUtils.monthKey()]: {
          a: expense('ifood', 62.5, 'Alimentação', today),
          b: expense('ifood', 48, 'Alimentação', today),
          c: expense('99 food', 39.9, 'Alimentação', today),
          d: expense('mercado assai', 310, 'Alimentação', today),
          e: expense('uber', 23.9, 'Transporte', today),
        },
      },
    },
    222222: { gastos: { [dateUtils.monthKey()]: { z: expense('shopee', 900, 'Compras', today) } } },
  });
  const report = await createHarness({ seed: seed() }).say(USERS.ana, 'relatório da semana');

  assert.match(report, /Ana, seus gastos dos últimos 7 dias: R\$ 484,30 \(5 registros\)/);
  assert.match(report, /Maior categoria: Alimentação — R\$ 460,40, sendo Mercado R\$ 310,00 e Delivery R\$ 150,40/);
  assert.match(report, /Onde mais foi: Assaí R\$ 310,00, iFood R\$ 110,50 \(2x\) e 99Food R\$ 39,90/);
  assert.doesNotMatch(report, /Shopee|900/, 'gastos de outra pessoa não entram');
  assert.ok((report.match(/^\d\. /gm) || []).length <= 3);

  // Relatório antigo (sem personalidades nem divisões): o texto continua e o detalhe vai no fim.
  const legacy = await createHarness({
    features: { ...ALL_FEATURES, friends: false, personalities: false, proactive: false, splits: false },
    seed: seed(),
  }).say(USERS.ana, 'relatório da semana');

  assert.match(legacy, /^Relatório da semana:/);
  assert.match(legacy, /🔎 Alimentação: sendo Mercado R\$ 310,00 e Delivery R\$ 150,40\.\n🏪 Onde mais foi: Assaí/);

  const off = await createHarness({ features: { ...ALL_FEATURES, insights: false, personalization: false }, seed: seed() }).say(USERS.ana, 'relatório da semana');

  assert.match(off, /^Seu resumo da semana:\nGastos dos últimos 7 dias: R\$ 484,30/);
  assert.match(off, /Maior categoria: Alimentação — R\$ 460,40\n/);
  assert.doesNotMatch(off, /sendo|Onde mais foi/);
});
