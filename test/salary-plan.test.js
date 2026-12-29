'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { buildPlan } = require('../src/bot/financial-planner');
const {
  futureValue,
  monthlyRate,
  monthsToTarget,
  parseAmount,
  parseSimulation,
  requiredMonthly,
  simulationMessage,
} = require('../src/bot/investment-simulator');
const {
  parseBareIncome,
  parseGenericIncome,
  parseSalaryCommand,
  payoffMonths,
  splitLumpSum,
} = require('../src/bot/salary-plan-service');
const { ALL_FEATURES, USERS, baseSeed, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const PROFILE = {
  despesasEssenciais: 2000,
  dividas: { d1: { jurosMensal: 12, saldo: 2000, tipo: 'cartao' } },
  dividasInformadas: true,
  rendaMensal: 4000,
  reservaAtual: 500,
};

function profileSeed(profile = PROFILE, extra = {}) {
  return baseSeed({ 111111: { perfilFinanceiro: profile, ...extra } });
}

function incomes(harness, user = USERS.ana) {
  return Object.values(harness.userValue(user, 'entradas/2026_8') || {}).filter(Boolean);
}

function expenses(harness, user = USERS.ana) {
  return Object.values(harness.userValue(user, 'gastos') || {}).flatMap((month) => Object.values(month));
}

function action(text) {
  return parseSalaryCommand(text)?.action || null;
}

test('simulador: valores aceitam "mil", "k", milhões e formato brasileiro', () => {
  assert.equal(parseAmount('100 mil'), 100000);
  assert.equal(parseAmount('50k'), 50000);
  assert.equal(parseAmount('1,5 milhao'), 1500000);
  assert.equal(parseAmount('r$ 3.500,00'), 3500);
  assert.equal(parseAmount('0'), null);
  assert.equal(parseAmount('abc'), null);
});

test('simulador: juros compostos conferem com a conta mês a mês', () => {
  const rate = monthlyRate({ unit: 'ano', value: 10 });
  let balance = 1000;

  for (let month = 0; month < 120; month += 1) {
    balance = balance * (1 + rate) + 500;
  }

  assert.ok(Math.abs(futureValue({ initial: 1000, monthly: 500, months: 120, rate }) - balance) < 0.01);
  assert.equal(futureValue({ initial: 100, monthly: 50, months: 10, rate: 0 }), 600);
  assert.ok(Math.abs((1 + monthlyRate({ unit: 'ano', value: 12 })) ** 12 - 1.12) < 1e-9);
  assert.equal(monthlyRate({ unit: 'mes', value: 1 }), 0.01);
});

test('simulador: aporte necessário e prazo são o inverso do valor futuro', () => {
  const rate = monthlyRate({ unit: 'ano', value: 8 });
  const monthly = requiredMonthly({ initial: 5000, months: 60, rate, target: 100000 });

  assert.ok(Math.abs(futureValue({ initial: 5000, monthly, months: 60, rate }) - 100000) < 0.01);
  assert.equal(requiredMonthly({ months: 10, rate: 0, target: 1000 }), 100);

  const months = monthsToTarget({ monthly: 800, rate, target: 50000 });

  assert.ok(futureValue({ monthly: 800, months, rate }) >= 50000);
  assert.ok(futureValue({ monthly: 800, months: months - 1, rate }) < 50000);
  assert.equal(monthsToTarget({ monthly: 500, rate: 0, target: 20000 }), 40);
  assert.equal(monthsToTarget({ initial: 30000, monthly: 100, rate, target: 20000 }), 0);
  assert.equal(monthsToTarget({ monthly: 0, rate: 0, target: 1000 }), null);
});

test('simulador: interpreta projeção, meta, prazo e valor único', () => {
  assert.deepEqual(parseSimulation('simular 500 por mês por 10 anos a 10% ao ano'), {
    initial: 0, monthly: 500, months: 120, product: false, rate: { unit: 'ano', value: 10 }, type: 'projection',
  });
  assert.deepEqual(parseSimulation('se eu guardar 200 por mês por 18 meses a 0,8% ao mês'), {
    initial: 0, monthly: 200, months: 18, product: false, rate: { unit: 'mes', value: 0.8 }, type: 'projection',
  });
  assert.deepEqual(parseSimulation('quanto guardar por mês para ter 100 mil em 5 anos'), {
    initial: 0, months: 60, product: false, rate: null, target: 100000, type: 'goal',
  });
  assert.deepEqual(parseSimulation('em quanto tempo junto 50 mil guardando 800 por mês a 10% ao ano'), {
    initial: 0, monthly: 800, product: false, rate: { unit: 'ano', value: 10 }, target: 50000, type: 'time',
  });

  const lump = parseSimulation('simular 10 mil iniciais + 500 por mês por 10 anos a 12% ao ano');

  assert.equal(lump.initial, 10000);
  assert.equal(lump.monthly, 500);
  assert.equal(parseSimulation('simular 10000 por 5 anos a 10% ao ano').initial, 10000);
  assert.equal(parseSimulation('quanto rende 1000 na poupança em 1 ano').product, true);
  assert.equal(parseSimulation('simular').type, 'incomplete');
});

test('simulador: não captura mensagens de outros recursos', () => {
  [
    'quanto gastei esse mês',
    'quanto rende a poupança',
    'quanto devo guardar por mês',
    'mercado 45,90',
    'gastei 50 no mercado',
    'simular divisão com Carlos',
    'tenho 5000 para investir',
  ].forEach((text) => assert.equal(parseSimulation(text), null, text));
});

test('simulador: mensagem mostra cenários hipotéticos, avisos e leitura pessoal', () => {
  const informed = simulationMessage(parseSimulation('simular 500 por mês por 10 anos a 10% ao ano'), { income: 4000, surplus: 300 });

  assert.match(informed, /Você deposita: R\$ 60\.000/);
  assert.match(informed, /Total acumulado: \*R\$ 99\.932\*/);
  assert.match(informed, /13% da sua renda/);
  assert.match(informed, /mais do que a sua sobra estimada \(R\$ 300\)/);
  assert.match(informed, /não é previsão nem promessa/);

  const scenarios = simulationMessage(parseSimulation('simular 300 por mês durante 5 anos'));

  assert.match(scenarios, /só guardando \(0%\): \*R\$ 18\.000\*/);
  assert.match(scenarios, /Cenários hipotéticos/);
  assert.doesNotMatch(scenarios, /da sua renda/);

  assert.match(simulationMessage(parseSimulation('simular 500 por mês por 10 anos a 5% ao mês')), /costuma ser golpe/);
  assert.match(simulationMessage(parseSimulation('quanto rende 1000 na poupança em 1 ano')), /Não uso a taxa do dia/);
  assert.match(simulationMessage(parseSimulation('em quanto tempo junto 50 mil guardando 800 por mês')), /5 anos e 3 meses/);
  assert.match(simulationMessage(parseSimulation('simular 100 por mês por 70 anos')), /até 60 anos/);
});

test('salário: interpreta pedidos de plano, salário recebido e dinheiro extra', () => {
  [
    'plano do salário',
    'como investir meu salário?',
    'onde investir o meu salário',
    'o que fazer com meu salário',
    'como dividir meu salário',
    'quanto devo investir do meu salário',
  ].forEach((text) => assert.deepEqual(parseSalaryCommand(text), { action: 'salary', amount: null, received: false }, text));

  assert.deepEqual(parseSalaryCommand('recebi meu salário de 3500'), { action: 'salary', amount: 3500, received: true });
  assert.deepEqual(parseSalaryCommand('caiu o salário'), { action: 'salary', amount: null, received: true });
  assert.deepEqual(parseSalaryCommand('meu salário caiu hoje'), { action: 'salary', amount: null, received: true });
  assert.deepEqual(parseSalaryCommand('recebi 3.500,00 de salário'), { action: 'salary', amount: 3500, received: true });
  assert.deepEqual(parseSalaryCommand('recebi 3500'), { action: 'income_amount', amount: 3500 });
  assert.deepEqual(parseSalaryCommand('recebi 3.500'), { action: 'income_amount', amount: 3500 });
  assert.deepEqual(parseSalaryCommand('recebi bônus de 5 mil'), { action: 'extra', amount: 5000, label: 'bônus', record: true });
  assert.deepEqual(parseSalaryCommand('recebi o 13º'), { action: 'extra', amount: null, label: '13º salário', record: true });
  assert.deepEqual(parseSalaryCommand('recebi 800 de freela'), { action: 'extra', amount: 800, label: 'freela', record: true });
  assert.deepEqual(parseSalaryCommand('ganhei 500'), { action: 'extra', amount: 500, label: 'dinheiro extra', record: true });
  assert.deepEqual(parseSalaryCommand('tenho 5000 para investir'), { action: 'extra', amount: 5000, label: 'valor disponível', record: false });
  assert.deepEqual(parseSalaryCommand('onde investir 20000'), { action: 'extra', amount: 20000, label: 'valor disponível', record: false });
  assert.equal(action('minhas entradas'), 'incomes');
  assert.equal(action('apagar última entrada'), 'undo_income');
  assert.equal(action('simular 500 por mês por 10 anos'), 'simulate');
});

test('salário: confirmações de cobrança e comandos de outros recursos não são capturados', () => {
  [
    'recebi',
    'recebi 2',
    'recebi 800',
    'recebi cobrança 1',
    'recebi do Carlos',
    'recebi 50 do Carlos',
    'recebi R$ 50,00',
    'quanto gastei esse mês',
    'gastei 50 no mercado',
    'onde devo investir?',
    'pesquisar investimentos',
    'orientação financeira',
    'tenho reserva de 5000',
    'tenho 5000 guardados',
    'recebo 3000 todo dia 5',
    'salário',
    '13º salário',
  ].forEach((text) => assert.equal(parseSalaryCommand(text), null, text));
});

test('entradas: valor solto e entrada genérica só são aceitos com contexto de dinheiro', () => {
  assert.equal(parseBareIncome('recebi 800'), 800);
  assert.equal(parseBareIncome('recebi R$ 50,00'), 50);
  assert.equal(parseBareIncome('recebi 50 reais'), 50);
  assert.equal(parseBareIncome('recebi 50 do Carlos'), null);

  assert.deepEqual(parseGenericIncome('recebi pix de 200'), { amount: 200, label: 'pix' });
  assert.deepEqual(parseGenericIncome('recebi 200 da minha mãe'), { amount: 200, label: 'minha mãe' });
  assert.deepEqual(parseGenericIncome('Recebi um PIX de 150 do João'), { amount: 150, label: 'pix do joão' });
  assert.deepEqual(parseGenericIncome('ganhei 300 de aniversário'), { amount: 300, label: 'aniversário' });
  assert.deepEqual(parseGenericIncome('recebi o adiantamento de 1200'), { amount: 1200, label: 'adiantamento' });
  assert.deepEqual(parseGenericIncome('recebi um presente de 200'), { amount: 200, label: 'presente' });

  [
    'recebi 2 encomendas',
    'recebi 2 pix de 100',
    'recebi cobrança 1',
    'recebi a visita de 3 amigos',
    'recebi a visita de 3',
    'recebi a fatura de 1200',
    'recebi o boleto de 350',
    'recebi 800',
    'gastei 50 no mercado',
  ].forEach((text) => assert.equal(parseGenericIncome(text), null, text));
});

test('dinheiro extra: divisão respeita prioridades, limites de cada etapa e soma o valor total', () => {
  const total = (split) => Math.round(Object.values(split).reduce((sum, item) => sum + item.valor, 0) * 100) / 100;
  const withDebt = buildPlan(PROFILE);

  // Dívida de 2.000 e reserva abaixo do mínimo: 60/30/10, com teto no saldo da dívida.
  const small = splitLumpSum(1000, withDebt);

  assert.deepEqual(small, {
    dividas: { percentual: 60, valor: 600 },
    livre: { percentual: 10, valor: 100 },
    reserva: { percentual: 30, valor: 300 },
  });

  const large = splitLumpSum(10000, withDebt);

  assert.equal(large.dividas.valor, 2000);
  assert.equal(large.reserva.valor, 7000);
  assert.equal(large.livre.valor, 1000);
  assert.equal(total(large), 10000);

  // Sobra depois de quitar a dívida e completar a reserva vai para investimentos.
  const huge = splitLumpSum(30000, withDebt);

  assert.equal(huge.dividas.valor, 2000);
  assert.equal(huge.reserva.valor, 11500);
  assert.equal(huge.investimentos.valor, 13500);
  assert.equal(total(huge), 30000);

  const complete = buildPlan({ ...PROFILE, dividas: {}, reservaAtual: 12000 });

  assert.deepEqual(splitLumpSum(1000, complete), {
    investimentos: { percentual: 70, valor: 700 },
    livre: { percentual: 30, valor: 300 },
  });
  assert.equal(total(splitLumpSum(333.33, withDebt)), 333.33);
});

test('dívida: prazo de quitação considera os juros', () => {
  assert.equal(payoffMonths({ jurosMensal: 12, saldo: 2000 }, 1020), 3);
  assert.equal(payoffMonths({ jurosMensal: 0, saldo: 1000 }, 250), 4);
  assert.equal(payoffMonths({ jurosMensal: 12, saldo: 2000 }, 240), null);
  assert.equal(payoffMonths({ jurosMensal: 12, saldo: 2000 }, 0), null);
});

test('plano do salário: pergunta só o que falta e monta o plano com os números do usuário', async () => {
  const harness = createHarness({ seed: baseSeed() });
  const first = await harness.say(USERS.ana, 'como investir meu salário?');

  assert.match(first, /só uma vez/);
  assert.match(first, /Qual sua renda mensal/);
  assert.match(await harness.say(USERS.ana, '3500'), /essencial/);
  assert.match(await harness.say(USERS.ana, '1800'), /Você tem dívidas/);
  assert.match(await harness.say(USERS.ana, 'dívida cartão 2000 juros 12% ao mês'), /reserva de emergência/);

  const plan = await harness.say(USERS.ana, 'não tenho reserva');

  assert.match(plan, /Plano para o seu salário de R\$ 3\.500,00/);
  assert.match(plan, /Essenciais:\* R\$ 1\.800,00 \(51%\)/);
  assert.match(plan, /Sobra para decidir:\* R\$ 1\.700,00/);
  assert.match(plan, /Quitar dívidas caras: \*R\$ 1\.020,00\* \(60%\) — cartão de R\$ 2\.000,00 a 12% ao mês; quita em ~3 meses/);
  assert.match(plan, /Reserva de emergência: \*R\$ 510,00\* \(30%\)/);
  assert.match(plan, /Uso livre: \*R\$ 170,00\* \(10%\)/);
  assert.match(plan, /Por que nessa ordem/);
  assert.match(plan, /não é recomendação individual/);
  assert.doesNotMatch(plan, /Investimentos:/);
  assert.equal(harness.userValue(USERS.ana, 'perfilFinanceiro').rendaMensal, 3500);
  // Pedir o plano não registra entrada: só "recebi".
  assert.deepEqual(incomes(harness), []);
  assert.equal(harness.sessions[USERS.ana.phone].pendingAction, undefined);
});

test('plano do salário: usa os gastos reais do usuário como referência', async () => {
  const harness = createHarness({
    seed: profileSeed({ ...PROFILE, dividas: {}, reservaAtual: 0 }, {
      gastos: {
        '2026_7': {
          a: { cat: 'Moradia', date: '2026-08-05', desc: 'aluguel', user: '111111', value: 1500 },
          b: { cat: 'Alimentação', date: '2026-08-10', desc: 'ifood', user: '111111', value: 900 },
          c: { cat: 'Lazer', date: '2026-08-12', desc: 'bar', user: '111111', value: 600 },
        },
        '2026_8': { d: { cat: 'Alimentação', date: '2026-09-10', desc: 'mercado', user: '111111', value: 400 } },
      },
    }),
  });
  const plan = await harness.say(USERS.ana, 'plano do salário');

  assert.match(plan, /Reserva de emergência: \*R\$ 1\.800,00\* \(90%\)/);
  assert.match(plan, /R\$ 400,00 gastos em setembro até agora · média do último mês: R\$ 3\.000,00/);
  assert.match(plan, /precisam ficar em até R\$ 2\.200,00 — a média registrada está R\$ 800,00 acima/);
  assert.match(plan, /_raio-x_/);
  assert.match(plan, /criar meta de economizar 1800 esse mês/);
});

test('plano do salário: reserva completa libera investimentos compatíveis com o perfil', async () => {
  const harness = createHarness({
    seed: profileSeed({ ...PROFILE, dividas: {}, perfilRisco: 'moderado', prazoMeses: 60, reservaAtual: 12000 }),
  });
  const plan = await harness.say(USERS.ana, 'recebi meu salário');

  assert.match(plan, /Investimentos: \*R\$ 1\.400,00\* \(70%\)/);
  assert.match(plan, /Onde investir \(perfil moderado\):/);
  assert.match(plan, /classes compatíveis com o que você informou, não produtos específicos/);
  assert.match(plan, /pesquisar investimentos/);
  assert.match(plan, /Separe a parte do futuro \*hoje\*/);
  assert.equal(incomes(harness).length, 1);
  assert.equal(incomes(harness)[0].tipo, 'salario');
  assert.equal(incomes(harness)[0].valor, 4000);
});

test('plano do salário: quando o essencial consome tudo, o foco é cortar custos', async () => {
  const harness = createHarness({ seed: profileSeed({ ...PROFILE, despesasEssenciais: 4300 }) });
  const plan = await harness.say(USERS.ana, 'plano do salário');

  assert.match(plan, /R\$ 300,00 acima do salário/);
  assert.match(plan, /baixar custos fixos ou renegociar parcelas/);
  assert.doesNotMatch(plan, /Sobra para decidir/);
});

test('salário recebido: valor informado vale para o mês e não duplica a entrada', async () => {
  const harness = createHarness({ seed: profileSeed() });
  const plan = await harness.say(USERS.ana, 'recebi meu salário de 5000');

  assert.match(plan, /Plano para o seu salário de R\$ 5\.000,00/);
  assert.match(plan, /Seu cadastro diz R\$ 4\.000,00 por mês; usei o valor informado agora/);
  // O cadastro só muda quando o usuário pede.
  assert.equal(harness.userValue(USERS.ana, 'perfilFinanceiro').rendaMensal, 4000);

  await harness.say(USERS.ana, 'caiu o salário de 5000');
  assert.equal(incomes(harness).length, 1);

  // No dia seguinte, o mesmo salário avisado de novo continua sendo uma entrada só.
  harness.clock.now = new Date('2026-09-26T15:00:00.000Z');
  await harness.say(USERS.ana, 'recebi meu salário de 5000');
  assert.equal(incomes(harness).length, 1);
  assert.deepEqual(expenses(harness), []);
});

test('"recebi 3500": confirma antes de tratar como salário e aceita sim, extra ou não', async () => {
  const yes = createHarness({ seed: profileSeed() });
  const question = await yes.say(USERS.ana, 'recebi 3500');

  assert.match(question, /Entrada de R\$ 3\.500,00\. É o seu salário\?/);
  assert.deepEqual(incomes(yes), []);
  assert.match(await yes.say(USERS.ana, 'sim'), /Plano para o seu salário de R\$ 3\.500,00/);
  assert.equal(incomes(yes)[0].tipo, 'salario');
  assert.equal(yes.sessions[USERS.ana.phone].pendingAction, undefined);

  const extra = createHarness({ seed: profileSeed() });

  await extra.say(USERS.ana, 'recebi 3500');
  assert.match(await extra.say(USERS.ana, 'extra'), /Plano para R\$ 3\.500,00 \(dinheiro extra\)/);
  assert.equal(incomes(extra)[0].tipo, 'extra');

  const no = createHarness({ seed: profileSeed() });

  await no.say(USERS.ana, 'recebi 3500');
  assert.equal(await no.say(USERS.ana, 'não'), 'Tudo bem, não registrei nada.');
  assert.deepEqual(incomes(no), []);
  assert.deepEqual(expenses(no), []);
});

test('dinheiro extra: plano com o valor em reais e dica do tipo de entrada', async () => {
  const harness = createHarness({ seed: profileSeed() });
  const plan = await harness.say(USERS.ana, 'recebi 13º de 3000');

  assert.match(plan, /Plano para R\$ 3\.000,00 \(13º salário\)/);
  assert.match(plan, /Quitar dívidas caras: \*R\$ 1\.800,00\* \(60%\)/);
  assert.match(plan, /Reserva de emergência: \*R\$ 900,00\* \(30%\)/);
  assert.match(plan, /Uso livre: \*R\$ 300,00\* \(10%\)/);
  assert.match(plan, /_reserva atual 1400_/);
  assert.match(plan, /IPTU, IPVA/);
  assert.equal(incomes(harness)[0].rotulo, '13º salário');
  assert.match(await harness.say(USERS.ana, 'recebi bônus'), /Qual foi o valor/);

  // "tenho X para investir" monta o plano sem registrar entrada nova.
  const available = await harness.say(USERS.ana, 'tenho 10000 para investir');

  assert.match(available, /Plano para R\$ 10\.000,00\*/);
  assert.match(available, /quita tudo ✅/);
  assert.match(available, /_quitei dívida do cartão_/);
  assert.equal(incomes(harness).length, 1);
});

test('entradas: "recebi pix de 200" vira entrada, nunca gasto, e pode ser desfeita', async () => {
  const harness = createHarness({ seed: profileSeed() });
  const reply = await harness.say(USERS.ana, 'recebi pix de 200');

  assert.match(reply, /Entrada registrada:\* R\$ 200,00 — pix/);
  await harness.say(USERS.ana, 'recebi 200 da minha mãe');
  assert.equal(incomes(harness).length, 2);
  assert.deepEqual(expenses(harness), []);

  const list = await harness.say(USERS.ana, 'minhas entradas');

  assert.match(list, /Entradas de setembro/);
  assert.match(list, /minha mãe: R\$ 200,00/);
  assert.match(list, /Total: \*R\$ 400,00\*/);

  assert.match(await harness.say(USERS.ana, 'apagar última entrada'), /Entrada apagada ✅/);
  assert.equal(incomes(harness).length, 1);
});

test('entradas: cobranças de amigos continuam com prioridade sobre valores soltos', async () => {
  const harness = createHarness({ seed: friendsSeed() });

  await harness.say(USERS.ana, 'dividir 150 do almoço no pix com Carlos');
  await harness.say(USERS.ana, 'sim');
  harness.takeSent();

  assert.match(await harness.say(USERS.ana, 'recebi 75'), /Confirmar recebimento de R\$ 75,00 de Carlos/);
  assert.match(await harness.say(USERS.ana, 'sim'), /quitada/);
  assert.deepEqual(incomes(harness), []);

  // Sem cobrança em aberto, o valor solto é tratado como entrada de dinheiro.
  assert.match(await harness.say(USERS.ana, 'recebi 80'), /Entrada registrada:\* R\$ 80,00/);
  assert.equal(incomes(harness).length, 1);
});

test('simulação pelo bot usa a renda do usuário e não exige perfil completo', async () => {
  const harness = createHarness({ seed: profileSeed() });
  const reply = await harness.say(USERS.ana, 'simular 500 por mês por 10 anos a 10% ao ano');

  assert.match(reply, /Total acumulado: \*R\$ 99\.932\*/);
  assert.match(reply, /13% da sua renda/);
  assert.match(await harness.say(USERS.bia, 'simular 500 por mês por 10 anos'), /Cenários hipotéticos/);
});

test('plano do salário: dados e entradas são isolados por usuário', async () => {
  const harness = createHarness({ seed: profileSeed() });

  await harness.say(USERS.ana, 'recebi meu salário');
  assert.equal(incomes(harness, USERS.ana).length, 1);
  assert.deepEqual(incomes(harness, USERS.carlos), []);
  // Carlos não tem perfil: o bot pergunta os dados dele em vez de usar os da Ana.
  assert.match(await harness.say(USERS.carlos, 'plano do salário'), /Qual sua renda mensal/);
  assert.match(await harness.say(USERS.carlos, 'minhas entradas'), /Ainda não há entradas/);
});

test('plano do salário: com a flag desligada o fluxo antigo é preservado', async () => {
  const harness = createHarness({ features: { ...ALL_FEATURES, salaryPlan: false }, seed: profileSeed() });

  assert.doesNotMatch(String(await harness.say(USERS.ana, 'plano do salário')), /Plano para o seu salário/);
  assert.doesNotMatch(String(await harness.say(USERS.ana, 'simular 500 por mês por 10 anos')), /Simulação/);
  assert.match(await harness.say(USERS.ana, 'onde devo investir?'), /pesquisar investimentos/);
  assert.deepEqual(incomes(harness), []);
});
