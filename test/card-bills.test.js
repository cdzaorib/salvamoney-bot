'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TIPOS } = require('../src/bank/classify');
const { cardBills } = require('../src/bot/card-bills');
const { freeBalance } = require('../src/bot/free-balance');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { BANK, CARD, connectedEnv, fakePluggy, fromBank, installment, onCard } = require('./helpers/fake-pluggy');

const { ana } = USERS;
const NOW = new Date('2026-12-22T15:00:00.000Z');
const TODAY = '2026-12-22';
const PERIOD = { payday: '2027-01-05', previousPayday: '2026-12-05', today: TODAY };
const checking = { balanceCents: 100000, key: 'conta', kind: 'BANK', name: 'Conta', savings: false };
const nubank = { key: 'cartao', kind: 'CREDIT', name: 'Nubank' };
const inter = { apelido: 'Inter', diaFechamento: 18, diaVencimento: 28, id: 'c', padrao: true };

const spent = (date, desc, value, fields = {}) => ({
  cat: 'Outros', createdAt: `${date}T12:00:00.000Z`, date, desc, origem: 'texto', path: `gastos/x/${date}-${desc}`, value, ...fields,
});
const row = (fields) => ({ account: 'cartao', description: 'Loja', flow: 'saida', kind: 'CREDIT', tipo: TIPOS.GASTO, ...fields });
const paidOnCard = (fields) => row({ flow: 'entrada', tipo: TIPOS.FATURA, ...fields });
const paidFromAccount = (fields) => row({ account: 'conta', kind: 'BANK', tipo: TIPOS.FATURA, ...fields });
const published = (fields) => ({ account: 'cartao', closingDate: '2026-12-18', dueDate: '2026-12-26', payments: [], totalCents: 60000, ...fields });
const bankWith = (fields) => ({ accounts: [checking, nubank], bills: [], data: TODAY, em: '2026-12-22T10:00:00.000Z', rows: [], ...fields });
// Avisado depois da última atualização do banco.
const told = (cents, desc = 'fatura', date = TODAY) => ({ cents, date, desc, em: `${date}T18:00:00.000Z` });
const bills = (options) => Object.fromEntries(cardBills({ payday: PERIOD.payday, today: TODAY, ...options }).items
  .filter(({ cents }) => cents > 0).map(({ cents, desc }) => [desc, cents]));

test('avisar que pagou a fatura antes de o banco mostrar desconta uma vez só', () => {
  const purchase = row({ cents: 60000, date: '2026-12-10' });

  [
    { bank: bankWith({ bills: [published()] }) },
    { bank: bankWith({ rows: [purchase] }), dueDay: 26 },
  ].forEach((options) => {
    const open = freeBalance({ ...PERIOD, ...options });
    const paid = freeBalance({ ...PERIOD, ...options, payments: [told(60000)] });

    assert.equal(open.livreCents, 40000);
    assert.equal(paid.base.cents, 40000, 'o dinheiro já saiu da conta');
    assert.equal(paid.contasCents, 0, 'e a fatura não está mais aberta');
    assert.equal(freeBalance({ ...PERIOD, ...options, payments: [told(20000)] }).livreCents, 40000, 'pagar uma parte também não muda o que sobra');
  });

  // Quem escolheu contar a fatura como gasto anota o pagamento como um gasto comum.
  const asExpense = spent(TODAY, 'Fatura nubank', 600, { createdAt: '2026-12-22T18:00:00.000Z' });

  assert.equal(freeBalance({ ...PERIOD, bank: bankWith({ bills: [published()] }), expenses: [asExpense] }).livreCents, 40000);
});

test('valor sem os centavos ainda é o mesmo pagamento', () => {
  const seen = bankWith({ rows: [paidFromAccount({ cents: 61237, date: '2026-12-21' })] });

  assert.equal(freeBalance({ ...PERIOD, bank: seen, payments: [told(61200)] }).livreCents, 100000);
  assert.deepEqual(bills({ bank: bankWith({ bills: [published({ totalCents: 61237 })] }), payments: [told(61200)] }), {}, 'não sobra uma fatura de R$ 0,37');
  assert.deepEqual(bills({ bank: bankWith({ bills: [published({ totalCents: 61237 })] }), payments: [told(61300)] }), {});
});

test('a próxima fatura já conta as parcelas e compras que o banco ainda não mostrou', () => {
  const last = published({ closingDate: '2026-11-25', dueDate: '2026-12-02' });
  const rows = [row({ cents: 15000, date: '2026-12-01' })];
  const expenses = [
    spent('2026-12-01', 'Loja', 150, { bancoId: 'b', conta: 'cartao', contaId: 'cartao' }),
    spent('2026-12-24', 'Tênis (3/5x)', 120, { conta: 'cartao', contaId: 'cartao', parcelaId: 'p', previsto: true }),
    spent('2026-12-27', 'Curso (2/3x)', 80, { conta: 'cartao', contaId: 'cartao', parcelaId: 'q', previsto: true }),
    spent(TODAY, 'Farmácia', 30, { conta: 'cartao' }),
  ];

  [{ bank: bankWith({ bills: [last], rows }) }, { bank: bankWith({ rows }), dueDay: 2 }].forEach((options) => {
    const { contas } = freeBalance({ ...PERIOD, ...options, expenses });

    assert.deepEqual(contas.map(({ cents, date, desc, previstoCents }) => ({ cents, date, desc, previstoCents })), [
      { cents: 30000, date: '2027-01-02', desc: 'Fatura Nubank', previstoCents: 12000 },
    ], 'a parcela do dia 27 entra só na fatura seguinte');
  });
});

test('compra antiga que o banco nunca mostrou não entra na fatura do cartão conectado', () => {
  const bank = bankWith({ rows: [row({ cents: 15000, date: '2026-12-10' })] });
  const old = { cents: 9000, date: '2026-12-12', desc: 'Loja' };

  assert.deepEqual(bills({ bank, dueDay: 26, purchases: [{ ...old, cartaoId: 'n' }], cards: [{ ...inter, apelido: 'Nubank', diaVencimento: 26, id: 'n' }] }), {
    'Fatura Nubank': 15000,
  });
  // Sem dizer o cartão, pode ter sido em outro que não está conectado.
  assert.deepEqual(bills({ bank, dueDay: 26, purchases: [old] }), { 'Fatura Nubank': 15000, 'Fatura do cartão': 9000 });
  assert.deepEqual(cardBills({ bank, payday: PERIOD.payday, purchases: [old], today: TODAY }).unknown, [
    { cents: 15000, nome: 'Nubank' }, { cents: 9000, nome: 'Seu cartão' },
  ]);
});

test('com o banco fora do ar as compras importadas continuam contando', () => {
  const informed = { cents: 100000, data: '2026-12-20', em: '2026-12-20T12:00:00.000Z' };
  const imported = (date, desc, value, conta) => spent(date, desc, value, {
    bancoId: desc, conta, contaId: conta, createdAt: '2026-12-22T09:00:00.000Z', origem: 'banco',
  });
  const result = freeBalance({
    ...PERIOD,
    dueDay: 28,
    expenses: [
      imported('2026-12-19', 'Antes do saldo', 70, 'conta'), imported('2026-12-21', 'Mercado', 200, 'conta'), imported('2026-12-15', 'Loja', 90, 'cartao'),
    ],
    informed,
  });

  assert.equal(result.base.cents, 80000);
  assert.deepEqual(result.contas.map(({ cents, desc }) => [desc, cents]), [['Fatura do cartão', 9000]]);
});

test('cada pagamento baixa a fatura do cartão certo', () => {
  const bank = bankWith({ bills: [published()] });
  const purchases = [{ cartaoId: 'c', cents: 30000, date: '2026-12-15', desc: 'Loja' }];
  const after = (payments, options = {}) => bills({ bank, cards: [inter], payments, purchases, ...options });

  assert.deepEqual(after([]), { 'Fatura Inter': 30000, 'Fatura Nubank': 60000 });
  assert.deepEqual(after([told(30000)]), { 'Fatura Nubank': 60000 }, 'sem o nome, vale o valor igual');
  assert.deepEqual(after([told(20000, 'fatura do inter')]), { 'Fatura Inter': 10000, 'Fatura Nubank': 60000 });
  assert.deepEqual(after([told(20000, 'fatura do nubank')]), { 'Fatura Inter': 30000, 'Fatura Nubank': 40000 });
  assert.deepEqual(after([told(90000, 'fatura itaú')]), { 'Fatura Inter': 30000, 'Fatura Nubank': 60000 }, 'cartão que o bot não conhece');
  assert.deepEqual(after([told(60000), told(30000)]), {});

  // O Nubank foi pago e o banco confirmou depois do aviso: a fatura do Inter continua aberta.
  const paid = [paidOnCard({ cents: 60000, date: '2026-12-21' }), paidFromAccount({ cents: 60000, date: '2026-12-21' })];

  assert.deepEqual(after([told(60000, 'fatura', '2026-12-21')], { bank: bankWith({ rows: paid }) }), { 'Fatura Inter': 30000 });

  // Acabou de pagar a que venceu ontem: não é a que vence na semana que vem.
  assert.deepEqual(bills({
    cards: [{ ...inter, apelido: 'C6', diaFechamento: 12, diaVencimento: 21, id: 'a', padrao: false }, inter],
    payments: [told(24000, 'fatura', '2026-12-21')],
    purchases: [...purchases, { cartaoId: 'a', cents: 25000, date: '2026-12-08', desc: 'Loja' }],
  }), { 'Fatura Inter': 30000 });
});

test('pagamento que só aparece na conta também baixa a fatura sem valor publicado', () => {
  const rows = [row({ cents: 60000, date: '2026-12-10' }), paidFromAccount({ cents: 60000, date: '2026-12-21', description: 'PAGAMENTO FATURA' })];

  assert.deepEqual(bills({ bank: bankWith({ rows }), dueDay: 26 }), {});
});

test('fatura vencida só vira alerta quando o banco costuma mostrar o pagamento', () => {
  const late = published({ closingDate: '2026-12-09', dueDate: '2026-12-16' });
  const before = published({ closingDate: '2026-11-09', dueDate: '2026-11-16', payments: [{ cents: 60000, date: '2026-11-15' }] });
  const overdue = (options) => cardBills({ payday: PERIOD.payday, today: TODAY, ...options }).items.filter(({ atrasada, cents }) => atrasada && cents > 0);

  assert.deepEqual(overdue({ bank: bankWith({ bills: [before, late] }) }), [
    { atrasada: true, cents: 60000, date: '2026-12-16', desc: 'Fatura Nubank', fechamento: '2026-12-09', tipo: 'fatura' },
  ]);
  assert.deepEqual(overdue({ bank: bankWith({ bills: [late] }) }), [], 'este banco nunca mostrou um pagamento');
  assert.deepEqual(overdue({ bank: bankWith({ bills: [before, { ...late, dueDate: '2026-12-20' }] }) }), [], 'pode levar uns dias para aparecer');
  assert.deepEqual(overdue({ bank: bankWith({ bills: [before, late] }), payments: [told(60000, 'fatura', '2026-12-16')] }), []);
});

test('assinatura no cartão entra na fatura em que vai ser cobrada', () => {
  const bank = bankWith({ bills: [published({ closingDate: '2026-11-25', dueDate: '2026-12-02', totalCents: 0 })] });
  const netflix = spent('2026-11-24', 'Netflix', 60, { bancoId: 'n', conta: 'cartao', contaId: 'cartao' });
  const fixed = { a: { cat: 'Lazer', desc: 'Netflix', dia: 24, value: 60 } };
  const extras = [
    { cents: 2000, date: '2026-12-23', desc: 'Spotify', noCartao: true, tipo: 'conta' },
    { cents: 5000, date: '2026-12-28', desc: 'Academia', noCartao: true, tipo: 'conta' },
  ];
  const { contas } = freeBalance({ ...PERIOD, bank, expenses: [netflix], extras, fixed });

  assert.deepEqual(contas.map(({ cents, desc }) => [desc, cents]), [['Fatura Nubank', 8000]], 'a academia é cobrada depois do fechamento');
});

test('conversa: pagar a fatura e ver o que sobra antes e depois de o banco mostrar', async () => {
  const world = {
    accounts: [{ ...CARD, creditData: { balanceCloseDate: '2026-12-18', balanceDueDate: '2026-12-26' } }, { ...BANK, balance: 2000 }],
    pages: [[
      fromBank('s', 'Salario Empresa X', 3000, '2026-12-05'),
      onCard('c1', 'Loja de roupas', 400, '2026-12-08'),
      onCard('c2', 'Tenis', 100, '2026-12-10', installment(1, 3, '2026-12-10')),
    ]],
  };
  const { clock, say } = createHarness({
    env: connectedEnv(ana), fetchImpl: fakePluggy(world).fetchImpl, now: NOW, seed: baseSeed(),
  });
  const free = async () => (await say(ana, 'quanto posso gastar?')).match(/tem \*(R\$ [\d.]+) livres/)?.[1];

  await say(ana, 'conciliar banco');
  await say(ana, 'sim');
  assert.equal(await free(), 'R$ 1.500');

  assert.match(await say(ana, 'paguei a fatura 500'), /Anotei o pagamento/);
  assert.equal(await free(), 'R$ 1.500', 'pagar o que já estava separado não muda o que sobra');

  world.item = { lastUpdatedAt: '2026-12-23T08:00:00.000Z' };
  world.accounts[1].balance = 1500;
  world.pages[0].push(fromBank('p', 'PAGAMENTO FATURA', -500, '2026-12-22'), onCard('q', 'PAGAMENTO RECEBIDO', -500, '2026-12-22', { type: 'CREDIT' }));
  clock.now = new Date('2026-12-23T15:00:00.000Z');
  assert.equal(await free(), 'R$ 1.500', 'e o banco confirmar também não');
});

test('conversa: a fatura mostra o que ainda vai entrar', async () => {
  const world = {
    accounts: [{ ...CARD, creditData: { balanceCloseDate: '2026-12-28', balanceDueDate: '2027-01-04' } }, { ...BANK, balance: 2000 }],
    pages: [[
      fromBank('s', 'Salario Empresa X', 3000, '2026-12-05'), onCard('c1', 'Loja de roupas', 400, '2026-12-08'),
      onCard('t1', 'Tenis', 100, '2026-11-26', installment(1, 3, '2026-11-26')),
    ]],
  };
  const { say } = createHarness({ env: connectedEnv(ana), fetchImpl: fakePluggy(world).fetchImpl, now: NOW, seed: baseSeed() });

  // Antes mesmo de lançar as compras, a segunda parcela já é conhecida.
  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 1\.500 livres[\s\S]*04\/01 · Fatura Nubank · R\$ 500,00 \(R\$ 100,00 ainda vão entrar\)/);
  assert.match(await say(ana, 'minha fatura'), /Nubank · R\$ 500,00 · vence 04\/01 \(ainda aberta, R\$ 100,00 ainda vão entrar\)/);
});
