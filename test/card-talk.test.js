'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isAccountName, isBankName, isBillDescription, isIssuerName, isUtility } = require('../src/bank/classify');
const { readCardTalk } = require('../src/bot/card-talk');
const { parseFreeBalanceCommand } = require('../src/bot/free-balance-service');

const TODAY = '2026-09-25';

// Cada linha é uma frase e o que o bot precisa entender dela. null: não fala do cartão.
function each(rows, read) {
  for (const [text, expected] of rows) {
    assert.deepEqual(read(text), expected, text);
  }
}

const read = (...fields) => (text) => {
  const said = readCardTalk(text, TODAY);

  return said && Object.fromEntries(fields.map((field) => [field, said[field]]));
};

test('os dias do cartão são lidos em qualquer ordem', () => {
  each([
    ['Nubank fecha dia 3 e vence dia 10', { closingDay: 3, dueDay: 10, label: 'Nubank' }],
    ['o nubank vence dia 10 e fecha dia 3', { closingDay: 3, dueDay: 10, label: 'Nubank' }],
    ['meu cartão fecha dia 10 e vence dia 17', { closingDay: 10, dueDay: 17, label: '' }],
    ['o vencimento do itaú é dia 17', { closingDay: null, dueDay: 17, label: 'Itaú' }],
    ['o fechamento do nubank é todo dia 10', { closingDay: 10, dueDay: null, label: 'Nubank' }],
    ['mudei o vencimento do nubank do dia 10 para dia 20', { closingDay: null, dueDay: 20, label: 'Nubank' }],
    ['minha fatura vence dia 5', { closingDay: null, dueDay: 5, label: '' }],
    ['meu cartão c6 vence dia 17', { closingDay: null, dueDay: 17, label: 'C6' }],
    ['cartão nubank dia 28', { closingDay: null, dueDay: 28, label: 'Nubank' }],
  ], read('closingDay', 'dueDay', 'label'));

  assert.equal(readCardTalk('nubank vence dia 45', TODAY).isValid, false);
});

test('pergunta sobre os dias não muda o cartão', () => {
  each([
    ['quando fecha o nubank?', { asksDays: true, isQuestion: true, name: 'nubank', wantsBestDay: false }],
    ['que dia vence a fatura do inter', { asksDays: true, isQuestion: true, name: 'inter', wantsBestDay: false }],
    ['o nubank fecha dia 10?', { asksDays: true, isQuestion: true, name: 'nubank', wantsBestDay: false }],
    ['qual o melhor dia para comprar no nubank?', { asksDays: true, isQuestion: true, name: 'nubank', wantsBestDay: true }],
    ['nubank fecha dia 10', { asksDays: false, isQuestion: false, name: 'nubank', wantsBestDay: false }],
  ], read('asksDays', 'isQuestion', 'name', 'wantsBestDay'));
});

test('o valor da fatura que ainda vai ser paga é separado do pagamento e da compra', () => {
  each([
    ['minha fatura veio 1200', 1200],
    ['a fatura do nubank fechou em 1.234,56', 1234.56],
    ['fatura 1200 vence dia 10', 1200],
    ['tenho 1200 de fatura', 1200],
    ['tenho que pagar 1200 no cartão', 1200],
    ['minha fatura está zerada', 0],
    ['o nubank veio 1200', 1200],
    ['esse mês o itaú fechou em 700', 700],
    ['nubank 1200 vence dia 10', 1200],
    ['fatura 1200', null],
    ['tenho 500 no cartão', null],
    ['tenho 500 no nubank', null],
    ['foi 50 no nubank', null],
    ['nubank 300', null],
    ['paguei a fatura 1200', null],
    ['parcelei a fatura de 1200', null],
    ['minha fatura veio 50 a mais', null],
    ['gastei 80 no nubank', null],
  ], (text) => readCardTalk(text, TODAY)?.amount ?? null);
});

test('o dia em que a pessoa vai pagar não muda o vencimento do cartão', () => {
  each([
    ['vou pagar a fatura dia 28', { amount: null, dueDay: null, name: '', payDate: '2026-09-28' }],
    ['vou pagar a fatura do nubank dia 28', { amount: null, dueDay: null, name: 'nubank', payDate: '2026-09-28' }],
    ['vou pagar a fatura amanhã', { amount: null, dueDay: null, name: '', payDate: '2026-09-26' }],
    ['fatura 1200 para o dia 10', { amount: 1200, dueDay: null, name: '', payDate: '2026-10-10' }],
    ['fatura do nubank 800 dia 28', { amount: 800, dueDay: null, name: 'nubank', payDate: '2026-09-28' }],
    ['fatura 800 dia 18', null],
    ['minha fatura vence dia 28', { amount: null, dueDay: 28, name: '', payDate: null }],
  ], read('amount', 'dueDay', 'name', 'payDate'));
});

test('a fatura zerada é entendida de vários jeitos', () => {
  each([
    ['minha fatura está zerada', { amount: 0, name: '' }],
    ['fatura zerada', { amount: 0, name: '' }],
    ['fatura do nubank zerada', { amount: 0, name: 'nubank' }],
    ['zerar a fatura do nubank', { amount: 0, name: 'nubank' }],
    ['a fatura do nubank zerou', { amount: 0, name: 'nubank' }],
  ], read('amount', 'name'));
});

test('sem dizer "fatura", só o nome de um banco dispensa ter o cartão cadastrado', () => {
  each([
    ['o nubank veio 300', { amount: 300, needsCard: false }],
    ['a renner veio 300', { amount: 300, needsCard: true }],
    ['o roxinho veio 300', { amount: 300, needsCard: true }],
    ['a fatura da renner veio 300', { amount: 300, needsCard: false }],
  ], read('amount', 'needsCard'));
});

test('fatura que já passou, que acabou de fechar e que vence logo', () => {
  each([
    ['a fatura passada foi 1200', { closed: null, hasClosed: false, isPast: true }],
    ['a fatura de agosto foi 1200', { closed: null, hasClosed: false, isPast: true }],
    ['a fatura de outubro está em 1200', { closed: null, hasClosed: false, isPast: false }],
    ['minha fatura fechou ontem', { closed: { date: '2026-09-24' }, hasClosed: true, isPast: false }],
    ['a fatura veio 1200', { closed: null, hasClosed: true, isPast: false }],
    ['minha fatura está em 1200', { closed: null, hasClosed: false, isPast: false }],
  ], read('closed', 'hasClosed', 'isPast'));

  assert.equal(readCardTalk('minha fatura vence amanhã', TODAY).dueSoon, 26);
});

test('frase que não é sobre o cartão fica para os outros leitores', () => {
  each([
    ['bom dia', null],
    ['gastei 50 no mercado', null],
    ['quanto posso gastar?', null],
    ['foi muito bom o jantar com a turma do trabalho ontem', null],
  ], (text) => readCardTalk(text, TODAY));
});

test('nomes de banco, de loja com cartão e de conta da casa não se misturam', () => {
  const kinds = (text) => ({ account: isAccountName(text), bank: isBankName(text), issuer: isIssuerName(text), utility: isUtility(text) });

  each([
    ['nubank', { account: true, bank: true, issuer: true, utility: false }],
    ['banco inter', { account: true, bank: true, issuer: true, utility: false }],
    ['picpay', { account: true, bank: false, issuer: true, utility: false }],
    ['renner', { account: false, bank: false, issuer: true, utility: false }],
    ['mercado', { account: false, bank: false, issuer: false, utility: false }],
    ['luz', { account: false, bank: false, issuer: false, utility: true }],
  ], kinds);

  each([
    ['fatura', true],
    ['parte da fatura de setembro', true],
    ['fatura do nubank', true],
    ['mínimo do cartão', true],
    ['fatura da luz', false],
    ['fatura da claro', false],
    ['anuidade do cartão', false],
    ['nubank', false],
  ], isBillDescription);
});

test('o saldo soma as contas citadas e não confunde com o cartão', () => {
  each([
    ['tenho 1500 na conta', { action: 'inform', value: 1500 }],
    ['tenho 500 no nubank', { action: 'inform', value: 500 }],
    ['estou com 500,50 na conta do itaú hoje', { action: 'inform', value: 500.5 }],
    ['tenho 500 no nubank e 300 na carteira', { action: 'inform', value: 800 }],
    ['tenho 500 no nubank, 300 no picpay e 50 em dinheiro', { action: 'inform', value: 850 }],
    ['saldo -150', { action: 'inform', value: -150 }],
    ['tenho 500 no cartão', null],
    ['tenho 500 na renner', null],
    ['tenho 500 no nubank e 300 de limite', null],
    ['tenho 5000 para investir', null],
    ['tenho 3 filhos', null],
  ], parseFreeBalanceCommand);
});
