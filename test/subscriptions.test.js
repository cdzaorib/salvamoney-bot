'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { findRecurring, withFixed } = require('../src/bot/recurring');
const { parseSubscriptionCommand } = require('../src/bot/subscription-service');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { CARD, connectedEnv, fakePluggy, onCard } = require('./helpers/fake-pluggy');

const { ana, bia } = USERS;
const TODAY = '2026-12-22';
const NOW = new Date(`${TODAY}T15:00:00.000Z`);
const charge = (date, desc, value, cat = 'Outros', extra = {}) => ({ cat, createdAt: `${date}T12:00:00.000Z`, date, desc, value, ...extra });
const summary = (items) => items.map(({ cents, grupo, label, mudou, varia }) => [label, cents, grupo, mudou?.antes || null, varia]);

const NETFLIX = [charge('2026-10-10', 'Netflix', 55.9, 'Lazer'), charge('2026-11-10', 'NETFLIX.COM', 55.9, 'Lazer'), charge('2026-12-10', 'Netflix', 59.9, 'Lazer')];
const GYM = [charge('2026-09-28', 'Academia Fit', 99.9, 'Academia'), charge('2026-10-28', 'Academia Fit', 99.9, 'Academia'), charge('2026-11-28', 'Academia Fit', 99.9, 'Academia')];
const POWER = [charge('2026-09-29', 'Enel', 120, 'Moradia'), charge('2026-10-29', 'Enel', 180, 'Moradia'), charge('2026-11-30', 'Enel', 99, 'Moradia')];

function byMonth(expenses) {
  const months = {};

  expenses.forEach((expense, index) => {
    const [year, month] = expense.date.split('-').map(Number);

    months[`${year}_${month - 1}`] = { ...months[`${year}_${month - 1}`], [`g${index}`]: expense };
  });

  return months;
}

function harness(expenses, { fixos = {}, now = NOW, perfil = {}, ...options } = {}) {
  return createHarness({
    now,
    seed: baseSeed({ [ana.tag]: { fixos, gastos: byMonth(expenses), perfilFinanceiro: { diaRecebimento: 5, idadeConfirmada: 'maior', rendaMensal: 4000, ...perfil } } }),
    ...options,
  });
}

test('acha mensalidades, percebe o aumento e separa a conta que varia', () => {
  assert.deepEqual(summary(findRecurring([...NETFLIX, ...GYM, ...POWER], TODAY)), [
    ['Enel', 13300, 'conta', null, true],
    ['Academia Fit', 9990, 'assinatura', null, false],
    ['Netflix', 5990, 'assinatura', 5590, false],
  ]);
});

test('compra comum, parcela, fatura e assinatura cancelada não viram mensalidade', () => {
  const uber = ['2026-10-02', '2026-10-12', '2026-11-02', '2026-11-22', '2026-12-02', '2026-12-12'].map((date) => charge(date, 'Uber', 25, 'Transporte'));
  const market = [500, 620, 430].map((value, index) => charge(`2026-1${index}-08`, 'Atacadão', value, 'Alimentação'));
  const installments = [1, 2, 3].map((n) => charge(`2026-${9 + n}-15`, 'Loja Som', 100, 'Outros', { parcelaId: 'p1', parcelaNum: n, parcelaTotal: 3 }));
  const bill = [1, 2, 3].map((n) => charge(`2026-${9 + n}-10`, 'Fatura cartão Nubank', 800));
  const canceled = [charge('2026-08-10', 'Spotify', 21.9), charge('2026-09-10', 'Spotify', 21.9)];
  const twice = [charge('2026-11-14', 'Papelaria Azul', 30), charge('2026-12-14', 'Papelaria Azul', 30)];

  assert.deepEqual(findRecurring([...uber, ...market, ...installments, ...bill, ...canceled, ...twice], TODAY), []);
});

test('duas assinaturas no mesmo lugar são acompanhadas em separado', () => {
  const apple = [charge('2026-11-12', 'APPLE.COM/BILL', 14.9), charge('2026-12-12', 'APPLE.COM/BILL', 14.9), charge('2026-11-20', 'APPLE.COM/BILL', 49.9), charge('2026-12-20', 'APPLE.COM/BILL', 54.9)];

  assert.deepEqual(summary(findRecurring(apple, TODAY)), [['Apple', 5490, 'assinatura', 4990, false], ['Apple', 1490, 'assinatura', null, false]]);
});

test('a conta fixa cadastrada com valor antigo é apontada', () => {
  const [item] = withFixed(findRecurring(GYM, TODAY), { f1: { desc: 'academia fit', value: 89.9 } });

  assert.deepEqual([item.fixo, item.mudou.antes], [{ desatualizado: true, id: 'f1', nome: 'academia fit' }, 8990]);
});

test('entende os pedidos sobre assinaturas', () => {
  ['minhas assinaturas', 'assinaturas', 'quais são minhas assinaturas?', 'quanto gasto com assinaturas por mês?', 'mensalidades', 'teve algum aumento nas assinaturas?', 'que assinaturas eu tenho?']
    .forEach((text) => assert.equal(parseSubscriptionCommand(text)?.action, 'list', text));
  assert.deepEqual(parseSubscriptionCommand('ignorar assinatura do Spotify'), { action: 'ignore', name: 'spotify' });
  assert.deepEqual(parseSubscriptionCommand('Enel não é assinatura'), { action: 'ignore', name: 'enel' });
  assert.deepEqual(parseSubscriptionCommand('cancelar assinatura da netflix'), { action: 'cancel', name: 'netflix' });
  ['assinatura netflix 55', 'cancelar', 'gastei 30 com assinatura', 'aumento de salário', 'minhas parcelas'].forEach((text) => assert.equal(parseSubscriptionCommand(text), null, text));
});

test('mostra as assinaturas com o total e atualiza a conta fixa quando a pessoa confirma', async () => {
  const { say, userValue } = harness([...NETFLIX, ...GYM, ...POWER], { fixos: { n: { cat: 'Lazer', desc: 'Netflix', dia: 10, value: 55.9 } } });
  const reply = await say(ana, 'minhas assinaturas');

  assert.match(reply, /1\. Academia Fit · R\$ 99,90 · dia 28\n2\. Netflix · R\$ 59,90 · dia 10 · 🔺 era R\$ 55,90/);
  assert.match(reply, /Total: \*R\$ 159,80 por mês\*, ou R\$ 1\.917,60 por ano\./);
  assert.match(reply, /3\. Enel · uns R\$ 133,00 · dia 30/);
  assert.match(reply, /atualize a conta fixa \*Netflix\* para R\$ 59,90\? Responda \*SIM\*/);
  assert.equal(userValue(ana, 'fixos/n/value'), 55.9);
  assert.match(await say(ana, 'sim'), /Contas fixas atualizadas/);
  assert.equal(userValue(ana, 'fixos/n/value'), 59.9);
  assert.doesNotMatch(await say(ana, 'minhas assinaturas'), /atualize a conta fixa/);
});

test('sem histórico, explica como as mensalidades são reconhecidas', async () => {
  assert.match(await harness([]).say(ana, 'minhas assinaturas'), /Ainda não encontrei cobranças que se repetem/);
});

test('ignorar tira da lista e do dinheiro separado, só para quem pediu', async () => {
  const { say, userValue } = harness([...GYM, ...POWER]);

  await say(ana, 'meu saldo é 1000');
  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 767 livres[\s\S]+28\/12 · Academia Fit · R\$ 99,90[\s\S]+30\/12 · Enel · R\$ 133,00/);
  assert.match(await say(ana, 'ignorar assinatura 1'), /\*Academia Fit\* não aparece mais/);
  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 867 livres/);
  assert.ok(!userValue(bia, 'assinaturas'));
  assert.match(await say(ana, 'acompanhar assinatura academia fit'), /voltei a acompanhar/);
  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 767 livres/);
});

test('a conta fixa já cadastrada não é separada duas vezes', async () => {
  const { say } = harness(GYM, { fixos: { a: { cat: 'Academia', desc: 'Academia Fit', dia: 28, value: 99.9 } } });

  await say(ana, 'meu saldo é 1000');
  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 900 livres[\s\S]+Separei R\$ 99,90 para contas/);
});

test('o fechamento avisa do aumento e para de repetir depois de uma semana', async () => {
  const { clock, say } = harness(NETFLIX);

  assert.match(await say(ana, 'fechamento semanal'), /🔺 \*Netflix\* subiu de R\$ 55,90 para R\$ 59,90 por mês\. São R\$ 48,00 a mais por ano\./);
  assert.match(await say(ana, 'fechamento semanal'), /🔺 \*Netflix\* subiu/);
  clock.now = new Date('2026-12-29T15:00:00.000Z');
  assert.doesNotMatch(await say(ana, 'fechamento semanal'), /Netflix\* subiu/);
});

test('quem anota a cobrança fica sabendo do aumento na hora', async () => {
  const { say } = harness(NETFLIX.slice(0, 2), { now: new Date('2026-12-10T15:00:00.000Z') });

  assert.match(await say(ana, 'netflix 59,90'), /✅ (?:Anot|Pronto, anot)[\s\S]+🔺 \*Netflix\* subiu de R\$ 55,90 para R\$ 59,90/);
  assert.doesNotMatch(await say(ana, 'gastei 12 no café'), /🔺/);
});

test('o aumento aparece mesmo quando a cobrança do banco ainda não foi lançada', async () => {
  const { fetchImpl } = fakePluggy({ accounts: [CARD], pages: [[onCard('n1', 'NETFLIX.COM', 59.9, '2026-12-10')]] });
  const { say } = harness(NETFLIX.slice(0, 2), { env: connectedEnv(ana), fetchImpl });
  const reply = await say(ana, 'fechamento semanal');

  assert.match(reply, /Já considerei uma compra do banco que você não lançou/);
  assert.match(reply, /🔺 \*Netflix\* subiu de R\$ 55,90 para R\$ 59,90/);
});
