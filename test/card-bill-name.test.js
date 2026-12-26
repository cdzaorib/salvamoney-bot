'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isBillDescription } = require('../src/bank/classify');
const { TIPOS } = require('../src/bank/classify');
const { billTitle, invoiceOf, isSameInvoice, readCardBill, readFixedInvoice } = require('../src/bot/card-bill-name');
const { freeBalance } = require('../src/bot/free-balance');
const { monthlyHabit } = require('../src/bot/spending-habit');

const CARDS = [{ apelido: 'Roxinho' }, { apelido: 'Nubank' }];
const PERIOD = { payday: '2027-01-05', previousPayday: '2026-12-05', today: '2026-12-22' };
const MORNING = '2026-12-22T11:00:00.000Z';

function each(rows, read) {
  for (const [text, expected] of rows) {
    assert.deepEqual(read(text), expected, text);
  }
}

// Com só o apelido no nome, "roxinho" pode ser a fatura ou uma compra: quem pergunta é outro código.
const kindOf = (cards) => (text) => {
  const { isAlone, isBill } = readCardBill(text, cards);

  return (isBill && 'fatura') || (isAlone && 'só o cartão') || null;
};

test('o pagamento da fatura é reconhecido de vários jeitos, também pelo apelido do cartão', () => {
  each([
    ['fatura', 'fatura'],
    ['cartão', 'fatura'],
    ['fatura do roxinho', 'fatura'],
    ['cartão roxinho', 'fatura'],
    ['pagamento do nubank', 'fatura'],
    ['pagamento do cartão de crédito', 'fatura'],
    ['boleto do cartão', 'fatura'],
    ['conta do cartão', 'fatura'],
    ['débito automático do cartão', 'fatura'],
    ['nubank', 'só o cartão'],
    ['roxinho', 'só o cartão'],
    ['boleto do nubank', 'fatura'],
    ['boleto do itaú', 'só o cartão'],
    ['mercado no roxinho', null],
    ['anuidade do cartão', null],
    ['fatura da luz', null],
    ['boleto da escola', null],
    ['pagamento do aluguel', null],
  ], kindOf(CARDS));

  assert.equal(kindOf([])('fatura do roxinho'), null, 'sem o cartão cadastrado, não há como saber que é um cartão');
});

test('o nome guardado sempre é reconhecido como fatura depois', () => {
  for (const name of ['', 'Nubank', 'Roxinho', 'Renner', 'C&A', 'Meu Preferido']) {
    assert.ok(isBillDescription(billTitle(name)), billTitle(name));
  }

  each([
    ['pagamento do roxinho', 'Fatura do cartão Roxinho'],
    ['boleto do itaú', 'Fatura do Itaú'],
    ['fatura da renner', 'fatura da renner'],
  ], (text) => readCardBill(text, CARDS).title);
});

test('de qual cartão é a conta a pagar', () => {
  each([
    ['nubank', 'Nubank'],
    ['fatura do roxinho', 'Roxinho'],
    ['fatura', ''],
    ['cartão', ''],
    ['renner', null],
    ['luz', null],
    ['aluguel', null],
  ], (text) => invoiceOf(text, CARDS));

  assert.ok(isSameInvoice('Fatura do Nubank', 'nubank'));
  assert.ok(isSameInvoice('cartão', 'Nubank'), 'sem dizer qual, serve para qualquer um');
  assert.ok(!isSameInvoice('Fatura do Itaú', 'Nubank'));
  assert.ok(!isSameInvoice('mercado', 'Nubank'));
});

test('a conta fixa só é a fatura, com certeza, quando a pessoa disse isso ou tem o cartão', () => {
  each([
    ['Fatura do Nubank', { fatura: 'Nubank', isEstimate: true }],
    ['Roxinho', { fatura: 'Roxinho', isEstimate: true }],
    ['Itaú', { fatura: 'Itaú', isEstimate: false }],
    ['Aluguel', { fatura: null, isEstimate: false }],
  ], (text) => readFixedInvoice(text, CARDS));
});

test('a fatura cadastrada como conta fixa vale só enquanto não se sabe o valor certo', () => {
  const free = (fields) => freeBalance({
    ...PERIOD, fixed: { a: { desc: 'Nubank', dia: 28, value: 800 } }, informed: { cents: 300000, data: PERIOD.today, em: MORNING }, ...fields,
  }).livreCents;
  const cards = [{ apelido: 'Nubank', diaFechamento: 21, diaVencimento: 28, id: 'c1' }];
  const told = { c1: { cents: 65000, date: PERIOD.today, em: MORNING } };
  const payment = { cents: 65000, date: PERIOD.today, desc: 'Fatura do Nubank', em: '2026-12-22T14:00:00.000Z', id: 'p' };

  assert.equal(free({}), 220000);
  assert.equal(free({ cards, readings: told }), 235000, 'o valor contado substitui a estimativa');
  assert.equal(free({ cards, payments: [payment], readings: told }), 235000, 'pagar não muda o que sobra');
  assert.equal(free({ payments: [payment] }), 235000, 'o pagamento baixa a conta fixa mesmo com outro valor');
  assert.equal(free({ payments: [{ ...payment, desc: 'Fatura do Itaú' }] }), 155000, 'a fatura de outro cartão não paga esta');
});

test('pagar a fatura não baixa outra conta do mesmo valor', () => {
  const { contas } = freeBalance({
    ...PERIOD,
    avulsas: [{ avulsa: true, cat: 'Outros', cents: 80000, date: '2026-12-28', desc: 'Boleto', desde: '2026-12-20', em: '2026-12-20T12:00:00.000Z', id: 'b' }],
    bank: {
      accounts: [{ balanceCents: 500000, key: 'conta', kind: 'BANK', name: 'Conta', savings: false }],
      bills: [], data: PERIOD.today, em: MORNING,
      rows: [{ account: 'conta', cents: 80000, date: '2026-12-21', description: 'Pagamento de fatura', flow: 'saida', kind: 'BANK', tipo: TIPOS.FATURA }],
    },
    fixed: { a: { cat: 'Moradia', desc: 'Aluguel', dia: 22, value: 800 } },
  });

  assert.deepEqual(contas.map(({ desc }) => desc), ['Aluguel', 'Boleto']);
});

test('o gasto médio não soma a fatura com as compras do cartão', () => {
  const days = ['01', '05', '10', '15', '20'];
  const habit = (desc, fields = {}, cards = []) => monthlyHabit({
    cards,
    expenses: days.map((day) => ({ cat: 'Outros', date: `2026-11-${day}`, desc: `Gasto ${day}`, value: 100, ...fields })),
    fixed: { a: { cat: 'Outros', desc, dia: 10, value: 800 } },
    today: '2026-12-22',
  }).cents;

  assert.equal(habit('Fatura do Nubank'), 130000, 'quem não anota as compras do cartão paga a fatura além do resto');
  assert.equal(habit('Fatura do Nubank', { conta: 'cartao' }), 50000);
  assert.equal(habit('Itaú', { conta: 'cartao' }), 130000, 'pode ser um empréstimo');
  assert.equal(habit('Itaú', { conta: 'cartao' }, [{ apelido: 'Itaú' }]), 50000);
});
