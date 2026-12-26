'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAnswer, parseProfileUpdate } = require('../src/bot/advisor-service');
const { buildPlan, incomeInfo, missingForPlan } = require('../src/bot/financial-planner');
const { USERS, createHarness } = require('./helpers/assistant-harness');

test('renda variável usa faixa conservadora (mínimo informado ou 80% da média)', () => {
  assert.equal(incomeInfo({ rendaMedia: 5000, rendaMinima: 3500, tipoRenda: 'variavel' }).conservadora, 3500);
  assert.equal(incomeInfo({ rendaMedia: 5000, tipoRenda: 'variavel' }).conservadora, 4000);
  assert.equal(incomeInfo({ rendaMensal: 3000 }).conservadora, 3000);

  const parsed = parseProfileUpdate('ganho entre 2000 e 4000');

  assert.deepEqual(parsed.fields, { rendaMedia: 3000, rendaMinima: 2000, tipoRenda: 'variavel' });
});

test('reserva padrão de 6 meses de essenciais, ajustável entre 3 e 12', () => {
  const plan = buildPlan({ despesasEssenciais: 2000, reservaAtual: 3000, rendaMensal: 5000 });

  assert.equal(plan.reservaMeses, 6);
  assert.equal(plan.reservaMeta, 12000);
  assert.equal(plan.reservaFalta, 9000);
  assert.equal(buildPlan({ despesasEssenciais: 2000, reservaMeses: 12, rendaMensal: 5000 }).reservaMeta, 24000);
  assert.equal(buildPlan({ despesasEssenciais: 2000, reservaMeses: 20, rendaMensal: 5000 }).reservaMeses, 6);
  assert.match(parseProfileUpdate('quero reserva de 15 meses').message, /entre 3 e 12/);
  assert.deepEqual(parseProfileUpdate('reserva de 3 meses').fields, { reservaMeses: 3 });
});

test('dívida cara vem antes da reserva e dos investimentos (cálculo determinístico)', () => {
  const plan = buildPlan({
    despesasEssenciais: 2000,
    dividas: { d1: { jurosMensal: 12, saldo: 3000, tipo: 'cartao' }, d2: { jurosMensal: 1, saldo: 20000, tipo: 'financiamento', parcela: 500 } },
    reservaAtual: 0,
    rendaMensal: 5000,
  });

  assert.equal(plan.dividasCaras.length, 1);
  assert.equal(plan.dividasCarasTotal, 3000);
  assert.equal(plan.sobraMensal, 2500);
  assert.deepEqual(plan.alocacao.dividas, { percentual: 60, valor: 1500 });
  assert.deepEqual(plan.alocacao.reserva, { percentual: 30, valor: 750 });

  const debt = parseProfileUpdate('dívida cartão 2000 juros 240% ao ano');

  assert.equal(debt.divida.tipo, 'cartao');
  assert.ok(debt.divida.jurosMensal > 10 && debt.divida.jurosMensal < 11);
});

test('50/30/20 é só referência: percentuais calculados pela situação real', () => {
  const plan = buildPlan({ despesasEssenciais: 3300, dividasInformadas: true, reservaAtual: 30000, rendaMensal: 5000 });

  assert.equal(plan.essenciaisPct, 66);
  assert.equal(plan.sobraPct, 34);
  assert.deepEqual(Object.keys(plan.alocacao).sort(), ['investimentos', 'livre']);
});

test('onboarding progressivo pergunta só o próximo dado necessário e monta o plano', async () => {
  const harness = createHarness();

  assert.match(await harness.say(USERS.ana, 'orientação financeira'), /renda mensal/);
  assert.match(await harness.say(USERS.ana, '4000'), /essencial/);
  assert.match(await harness.say(USERS.ana, 'R$ 2.000'), /dívidas/);
  assert.match(await harness.say(USERS.ana, 'dívida cheque especial 1500 juros 8% ao mês'), /reserva/);

  const plan = await harness.say(USERS.ana, 'não tenho reserva');

  assert.match(plan, /1\) Essenciais: R\$ 2\.000,00 \(50% da renda considerada\)/);
  assert.match(plan, /2\) Dívidas caras: R\$ 1\.500,00/);
  assert.match(plan, /3\) Reserva de emergência \(6 meses de essenciais\)/);
  assert.match(plan, /5\) Investimentos: depois das etapas anteriores/);
  assert.match(plan, /não é recomendação personalizada/);
  assert.deepEqual(missingForPlan(harness.userValue(USERS.ana, 'perfilFinanceiro')), null);
});

test('idade só é confirmada por quem diz que tem 18 anos ou mais', () => {
  const age = (text) => parseAnswer('idade', text)?.idadeConfirmada || null;
  const rows = {
    maior: ['sim', 's', 'Sim! 👍', 'tenho', 'sim, tenho', 'sou maior', 'sou de maior', 'sim, sou maior de idade', 'mais de 18', '18', 'tenho 25', 'sim, tenho 30 anos', 'não sou menor'],
    menor: ['não', 'n', 'ainda não', 'sou menor', 'sou menor de idade', 'sou de menor', 'tenho 17', 'tenho 17 anos', '16', 'não, tenho 17', 'não tenho 18', 'tenho menos de 18', 'quase 18', 'faço 18 mês que vem'],
    null: ['semana que vem', 'saldo', 'tenho 500 na conta', 'tenho uma dúvida', 'sou estudante', 'por quê?', 'talvez'],
  };

  Object.entries(rows).forEach(([expected, texts]) => {
    texts.forEach((text) => assert.equal(String(age(text)), expected, text));
  });
});

test('gasto dito no meio da entrevista é anotado e não vira resposta', async () => {
  const harness = createHarness();
  const spent = () => Object.values(harness.userValue(USERS.ana, 'gastos') || {}).flatMap((month) => Object.values(month)).map(({ value }) => value);

  await harness.say(USERS.ana, 'orientação financeira');
  assert.match(await harness.say(USERS.ana, 'gastei 50 no mercado'), /mercado\* registrado/);
  assert.match(await harness.say(USERS.ana, '4000'), /essencial/);
  assert.match(await harness.say(USERS.ana, 'comprei tv 1200 em 6x no cartão'), /6x de R\$ 200,00/);
  assert.deepEqual(spent(), [50, 200, 200, 200, 200, 200, 200]);
  assert.equal(harness.userValue(USERS.ana, 'perfilFinanceiro/despesasEssenciais'), undefined);
  assert.match(await harness.say(USERS.ana, 'uns 2 mil por mês'), /dívidas/);
  assert.equal(harness.userValue(USERS.ana, 'perfilFinanceiro/despesasEssenciais'), 2000);
  assert.match(await harness.say(USERS.ana, 'ifood 45'), /ifood\* registrado/);
  assert.equal(harness.userValue(USERS.ana, 'perfilFinanceiro/dividas'), undefined);
  assert.match(await harness.say(USERS.ana, 'cartão'), /Quanto falta pagar/);
  assert.match(await harness.say(USERS.ana, 'nubank 1500'), /reserva/);
  assert.deepEqual(Object.values(harness.userValue(USERS.ana, 'perfilFinanceiro/dividas')).map(({ saldo, tipo }) => [tipo, saldo]), [['cartao', 1500]]);
});

test('quem lista as contas do mês recebe a soma, e uma conta só não vale como total', async () => {
  const harness = createHarness();

  await harness.say(USERS.ana, 'orientação financeira');
  await harness.say(USERS.ana, '4000');
  assert.match(await harness.say(USERS.ana, 'aluguel 1200'), /total do mês[\s\S]*gastei 1200 aluguel/);
  assert.match(await harness.say(USERS.ana, 'aluguel 1200, mercado 800, luz 150'), /dívidas/);
  assert.equal(harness.userValue(USERS.ana, 'perfilFinanceiro/despesasEssenciais'), 2150);
  assert.equal(harness.userValue(USERS.ana, 'gastos'), undefined);
});

test('resposta com outras palavras continua valendo', () => {
  const rows = [
    ['renda', 'ganho uns 3000 por mês', { rendaMensal: 3000, tipoRenda: 'fixa' }],
    ['renda', '3000 todo dia 5', { diaRecebimento: 5, rendaMensal: 3000, tipoRenda: 'fixa' }],
    ['renda', 'entre 2000 e 3000', { rendaMedia: 2500, rendaMinima: 2000, tipoRenda: 'variavel' }],
    ['renda', 'mercado 80', null],
    ['despesasEssenciais', 'R$ 2.200,50, mais ou menos', { despesasEssenciais: 2200.5 }],
    ['despesasEssenciais', '2200 com aluguel, mercado e luz', { despesasEssenciais: 2200 }],
    ['despesasEssenciais', 'gastei 1200 com aluguel', null],
    ['reservaAtual', 'tenho 5000 guardados na poupança', { reservaAtual: 5000 }],
    ['reservaAtual', 'não tenho nada guardado', { reservaAtual: 0 }],
    ['reservaAtual', 'não tenho certeza', null],
    ['dividas', 'não, nenhuma', { dividasInformadas: true }],
    ['dividas', 'devo 2000 no cartão', { divida: { jurosMensal: null, parcela: null, saldo: 2000, tipo: 'cartao' } }],
    ['objetivo', 'comprar uma casa', { objetivoInvestimento: 'casa' }],
    ['objetivo', 'gastei 50 no mercado', null],
    ['objetivo', 'sim', null],
    ['prazo', '2 anos', { prazoMeses: 24 }],
    ['liquidez', 'não', { liquidezNecessaria: 'baixa' }],
  ];

  rows.forEach(([field, text, expected]) => assert.deepEqual(parseAnswer(field, text), expected, text));
});

test('perfil de investidor pede revisão após 6 meses ou mudança importante', async () => {
  const old = buildPlan({ despesasEssenciais: 1000, perfilInvestidorAtualizadoEm: '2026-01-01T00:00:00.000Z', rendaMensal: 3000 }, {
    now: new Date('2026-09-25T00:00:00.000Z'),
  });

  assert.equal(old.revisaoPerfilPendente, true);

  const harness = createHarness();

  await harness.say(USERS.ana, 'sou moderado');
  assert.equal(harness.userValue(USERS.ana, 'perfilFinanceiro/revisaoPendente'), false);
  await harness.say(USERS.ana, 'tenho 2 dependentes');
  assert.equal(harness.userValue(USERS.ana, 'perfilFinanceiro/revisaoPendente'), true);
});

test('perfil ampliado: essenciais, reserva, dependentes, objetivos, liquidez e prioridades', async () => {
  const harness = createHarness();

  await harness.say(USERS.ana, 'minha renda é variável, média 6000 mínimo 4000');
  await harness.say(USERS.ana, 'despesas essenciais 2500');
  await harness.say(USERS.ana, 'tenho reserva de 8000');
  await harness.say(USERS.ana, 'objetivo viagem 6000 em 12 meses');
  await harness.say(USERS.ana, 'liquidez alta');
  await harness.say(USERS.ana, 'minha prioridade é quitar o carro');

  const profile = harness.userValue(USERS.ana, 'perfilFinanceiro');
  const view = await harness.say(USERS.ana, 'meu perfil financeiro');

  assert.equal(profile.tipoRenda, 'variavel');
  assert.equal(profile.rendaMinima, 4000);
  assert.equal(profile.reservaAtual, 8000);
  assert.equal(Object.values(profile.objetivos)[0].prazoMeses, 12);
  assert.equal(profile.liquidezNecessaria, 'alta');
  assert.deepEqual(profile.prioridades, ['quitar o carro']);
  assert.match(view, /variável — média R\$ 6\.000,00, base conservadora R\$ 4\.000,00/);
  assert.match(view, /Reserva: R\$ 8\.000,00 \(meta de 6 meses\)/);
  assert.match(view, /Prioridades: quitar o carro/);
});

test('perfil mostra só o que a pessoa contou, com o dia do pagamento e o que falta', async () => {
  const harness = createHarness();

  assert.match(await harness.say(USERS.ana, 'meu perfil financeiro'), /ainda está vazio\.\n\nPara completar, me conte: \*recebo 3000 todo dia 5\* · /);
  await harness.say(USERS.ana, 'recebo 3000 todo dia 5');
  await harness.say(USERS.ana, 'guardar 500 por mês');
  assert.equal(await harness.say(USERS.ana, 'quando cai meu salário?'), [
    'Seu perfil financeiro:',
    'Renda: R$ 3.000,00 por mês, todo dia 5',
    'Meta de guardar por mês: R$ 500,00',
    '',
    'Para completar, me conte: *despesas essenciais 2200* · *tenho reserva de 1000*',
  ].join('\n'));
});
