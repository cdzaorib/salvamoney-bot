'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { TIPOS } = require('../src/bank/classify');
const { freeBalance } = require('../src/bot/free-balance');
const { parseFreeBalanceCommand } = require('../src/bot/free-balance-service');
const { fixedOccurrences, nextPayday, previousPayday } = require('../src/bot/payday');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { BANK, CARD, account, connectedEnv, fakePluggy, fromBank, onCard } = require('./helpers/fake-pluggy');

const { ana } = USERS;
const NOW = new Date('2026-12-22T15:00:00.000Z');
const TODAY = '2026-12-22';
const PERIOD = { payday: '2027-01-05', previousPayday: '2026-12-05', today: TODAY };

const spent = (date, desc, value, fields = {}) => ({
  cat: 'Outros', createdAt: `${date}T12:00:00.000Z`, date, desc, origem: 'texto', path: `gastos/x/${date}-${desc}`, value, ...fields,
});
const checking = { balanceCents: 100000, key: 'conta', kind: 'BANK', name: 'Conta', savings: false };
const nubank = { balanceCents: 70000, key: 'cartao', kind: 'CREDIT', name: 'Nubank', savings: false };
const row = (fields) => ({ account: 'cartao', description: 'Loja', flow: 'saida', kind: 'CREDIT', tipo: TIPOS.GASTO, ...fields });
const bankWith = (fields) => ({ accounts: [checking, nubank], bills: [], data: TODAY, em: NOW.toISOString(), rows: [], ...fields });
const item = (result, desc) => result.contas.find((conta) => conta.desc === desc);

test('o próximo salário respeita mês curto e o próprio dia do pagamento', () => {
  assert.equal(nextPayday('2026-12-22', 5), '2027-01-05');
  assert.equal(nextPayday('2026-12-05', 5), '2027-01-05');
  assert.equal(nextPayday('2026-02-10', 31), '2026-02-28');
  assert.equal(previousPayday('2027-01-05', 5), '2026-12-05');
});

test('as contas fixas aparecem em cada mês do período', () => {
  const fixed = { a: { desc: 'Aluguel', dia: 10, value: 900 }, b: { desc: 'Escola', dia: 31, value: 500 }, c: { desc: 'Sem dia', value: 10 }, d: null };
  const dates = (from, to) => fixedOccurrences(fixed, from, to).map(({ date, desc }) => `${date} ${desc}`).sort();

  assert.deepEqual(dates('2026-12-22', '2027-03-05'), ['2026-12-31 Escola', '2027-01-10 Aluguel', '2027-01-31 Escola', '2027-02-10 Aluguel', '2027-02-28 Escola']);
  assert.deepEqual(dates('2026-12-10', '2026-12-31'), ['2026-12-10 Aluguel'], 'conta o primeiro dia e não conta o último');
  assert.deepEqual(dates('2026-12-22', '2026-12-05'), []);
});

test('com saldo do banco desconta contas, parcelas e a meta que falta', () => {
  const result = freeBalance({
    ...PERIOD,
    bank: { ...bankWith(), accounts: [checking, { ...checking, balanceCents: 500000, key: 'poupanca', savings: true }] },
    expenses: [spent('2026-12-28', 'Curso (2/3x)', 50, { parcelaId: 'p', parcelaNum: 2, parcelaTotal: 3 })],
    fixed: { a: { cat: 'Moradia', desc: 'Internet', dia: 28, value: 100 } },
    goalCents: 30000,
    movedCents: 10000,
  });

  assert.equal(result.base.tipo, 'banco');
  assert.equal(result.contasCents, 15000);
  assert.equal(result.metaCents, 20000);
  assert.equal(result.livreCents, 65000, 'poupança não entra no que dá para gastar');
  assert.equal(result.dias, 14);
});

test('fatura do cartão conta uma vez: nem as compras dela, nem depois de paga', () => {
  const bill = { account: 'cartao', closingDate: '2026-12-20', dueDate: '2026-12-28', payments: [], totalCents: 48000 };
  const expenses = [spent('2026-12-19', 'Supermercado', 180, { bancoId: 'm1', conta: 'cartao', contaId: 'cartao' })];
  const open = freeBalance({ ...PERIOD, bank: bankWith({ bills: [bill] }), expenses });

  assert.equal(open.contasCents, 48000);
  assert.equal(open.livreCents, 52000);

  const partly = freeBalance({ ...PERIOD, bank: bankWith({ bills: [{ ...bill, payments: [{ cents: 18000, date: '2026-12-21' }] }] }), expenses });

  assert.equal(partly.contasCents, 30000);

  const fromAccount = freeBalance({
    ...PERIOD,
    bank: bankWith({ bills: [bill], rows: [row({ account: 'conta', cents: 48000, date: '2026-12-21', kind: 'BANK', tipo: TIPOS.FATURA })] }),
    expenses,
  });

  assert.equal(fromAccount.contasCents, 0, 'o banco mostrou o pagamento só na conta');
});

test('fatura ainda não publicada é somada pelas compras do cartão', () => {
  const last = { account: 'cartao', closingDate: '2026-11-25', dueDate: '2026-12-02', payments: [], totalCents: 40000 };
  const rows = [
    row({ cents: 9000, date: '2026-11-20' }), row({ cents: 15000, date: '2026-12-01' }), row({ cents: 5000, date: '2026-12-20' }),
    row({ cents: 2000, date: '2026-12-10', flow: 'entrada', tipo: TIPOS.ESTORNO }),
    row({ cents: 43000, date: '2026-12-02', flow: 'entrada', tipo: TIPOS.FATURA }),
  ];
  const result = freeBalance({ ...PERIOD, bank: bankWith({ bills: [last], rows }) });

  assert.equal(item(result, 'Fatura Nubank').date, '2027-01-02');
  // 150 + 50 - 20 de estorno - 30 que a pessoa pagou a mais na fatura anterior.
  assert.equal(item(result, 'Fatura Nubank').cents, 15000);
});

test('sem fatura publicada usa o vencimento cadastrado ou diz que não sabe', () => {
  const rows = [row({ cents: 20000, date: '2026-12-10' })];
  const known = freeBalance({ ...PERIOD, bank: bankWith({ rows }), dueDay: 28 });

  assert.equal(item(known, 'Fatura Nubank').cents, 20000);
  assert.deepEqual(known.semVencimento, []);

  const unknown = freeBalance({ ...PERIOD, bank: bankWith({ rows }) });

  assert.equal(unknown.contasCents, 0);
  assert.deepEqual(unknown.semVencimento, [{ cents: 20000, nome: 'Nubank' }]);

  // O próprio banco costuma dizer quando a fatura atual fecha e vence.
  const fromBank = freeBalance({
    ...PERIOD,
    bank: bankWith({ accounts: [checking, { ...nubank, closingDate: '2026-11-25', dueDate: '2026-12-02' }], rows: [...rows, row({ cents: 5000, date: '2026-12-26' })] }),
    dueDay: 28,
  });

  assert.equal(item(fromBank, 'Fatura Nubank').date, '2027-01-02');
  assert.equal(item(fromBank, 'Fatura Nubank').cents, 20000, 'a compra depois do fechamento fica para a próxima');
});

test('conta fixa já paga não é separada de novo, mesmo com valor diferente', () => {
  const fixed = {
    a: { cat: 'Moradia', desc: 'Luz', dia: 27, value: 150 },
    b: { cat: 'Moradia', desc: 'Internet', dia: 28, value: 100 },
  };
  const result = freeBalance({
    ...PERIOD, expenses: [spent('2026-12-21', 'Conta de luz', 172.4)], fixed, informed: { cents: 100000, data: TODAY, em: NOW.toISOString() },
  });

  assert.deepEqual(result.contas.map(({ desc }) => desc), ['Internet']);
});

test('conta vencida só é cobrada quando o banco mostrou o pagamento do mês anterior', () => {
  const fixed = { a: { cat: 'Moradia', desc: 'Aluguel', dia: 10, value: 1200 } };
  const november = spent('2026-11-10', 'Aluguel Imobiliaria', 1200, { bancoId: 'n', conta: 'conta', contaId: 'conta' });
  const late = freeBalance({ ...PERIOD, bank: bankWith(), expenses: [november], fixed });

  assert.deepEqual(item(late, 'Aluguel'), { atrasada: true, cents: 120000, date: '2026-12-10', desc: 'Aluguel', tipo: 'conta' });

  const paid = freeBalance({
    ...PERIOD, bank: bankWith(), expenses: [november, { ...november, bancoId: 'd', date: '2026-12-11' }], fixed,
  });
  const neverSeen = freeBalance({ ...PERIOD, bank: bankWith(), fixed });

  assert.equal(paid.contasCents, 0);
  assert.equal(neverSeen.contasCents, 0);
});

test('saldo informado desconta só o que saiu da conta depois dele', () => {
  const informed = { cents: 100000, data: TODAY, em: '2026-12-22T12:00:00.000Z' };
  const after = '2026-12-22T14:00:00.000Z';
  const result = freeBalance({
    ...PERIOD,
    dueDay: 28,
    expenses: [
      spent('2026-12-20', 'Antes do saldo', 70),
      spent('2026-12-20', 'Anotado agora, gasto antes', 15, { createdAt: after }),
      spent(TODAY, 'Almoço', 30, { createdAt: after }),
      spent(TODAY, 'Jantar dividido', 40, { createdAt: after, valorBruto: 80 }),
      spent(TODAY, 'No cartão', 200, { conta: 'cartao', createdAt: after }),
    ],
    informed,
  });

  assert.equal(result.base.cents, 100000 - 3000 - 8000);
});

test('pagamento de fatura anotado à mão baixa a fatura e o saldo', () => {
  const informed = { cents: 100000, data: TODAY, em: '2026-12-22T12:00:00.000Z' };
  const cards = [{ apelido: 'Inter', diaFechamento: 20, diaVencimento: 28, id: 'c', padrao: true }];
  const expenses = [spent('2026-12-15', 'Loja', 300, { cartaoId: 'c' })];
  const before = freeBalance({ ...PERIOD, cards, expenses, informed });

  assert.equal(item(before, 'Fatura Inter').cents, 30000);
  assert.equal(before.livreCents, 70000);

  const after = freeBalance({
    ...PERIOD, cards, expenses, informed,
    payments: [{ cents: 30000, date: TODAY, desc: 'fatura inter', em: '2026-12-22T14:00:00.000Z' }],
  });

  assert.equal(after.contasCents, 0);
  assert.equal(after.livreCents, 70000, 'pagar o que já estava separado não muda o que sobra');
});

test('pagamento de fatura que o banco já mostrou não sai do saldo outra vez', () => {
  const late = { cents: 85000, date: TODAY, desc: 'fatura', em: '2026-12-22T18:00:00.000Z' };
  const paid = (fields) => row({ cents: 85000, date: '2026-12-12', tipo: TIPOS.FATURA, ...fields });
  const fromAccount = [paid({ account: 'conta', kind: 'BANK' })];
  const livre = (options) => freeBalance({ ...PERIOD, payments: [late], ...options }).livreCents;

  assert.equal(livre({ bank: bankWith({ rows: fromAccount }) }), 100000);
  assert.equal(livre({ bank: bankWith({ rows: [paid({ account: 'conta', cents: 84000, kind: 'BANK' })] }) }), 15000, 'outro valor é outro pagamento');
  assert.equal(livre({ bank: bankWith({ rows: [paid({ account: 'conta', date: '2026-11-20', kind: 'BANK' })] }) }), 15000, 'o do mês passado também');

  // Só o cartão está conectado: o saldo informado depois do pagamento já veio sem esse dinheiro.
  const onlyCard = bankWith({ accounts: [nubank], rows: [paid({ flow: 'entrada' })] });

  assert.equal(livre({ bank: onlyCard, informed: { cents: 100000, data: '2026-12-20', em: '2026-12-20T12:00:00.000Z' } }), 100000);
  assert.equal(livre({ bank: onlyCard, informed: { cents: 185000, data: '2026-12-10', em: '2026-12-10T12:00:00.000Z' } }), 100000, 'saldo de antes do pagamento');
});

test('sem saldo parte da renda e desconta o ciclo inteiro', () => {
  const result = freeBalance({
    ...PERIOD,
    expenses: [
      spent('2026-12-02', 'Antes do salário', 500),
      spent('2026-12-06', 'Mercado', 400),
      spent('2026-12-15', 'Loja', 100, { conta: 'cartao' }),
      spent('2026-12-30', 'Curso (3/3x)', 50, { parcelaId: 'p', parcelaNum: 3, parcelaTotal: 3 }),
      spent('2026-12-12', 'Pagamento cobrança', 25, { cobrancaStatus: 'aceita', origem: 'cobranca', pendente: true }),
    ],
    fixed: { a: { cat: 'Moradia', desc: 'Aluguel', dia: 10, value: 1000 }, b: { cat: 'Moradia', desc: 'Internet', dia: 28, value: 100 } },
    incomeCents: 300000,
  });

  assert.equal(result.base.tipo, 'renda');
  assert.equal(result.base.cents, 300000 - 40000 - 10000 - 100000, 'aluguel do dia 10 sem registro também saiu');
  assert.deepEqual(result.contas.map(({ tipo }) => tipo), ['cobranca', 'conta', 'parcela']);
  assert.equal(result.livreCents, 150000 - 2500 - 10000 - 5000);
});

test('o ritmo ignora contas fixas, parcelas e a compra fora do padrão', () => {
  const daily = Array.from({ length: 20 }, (_, index) => spent(`2026-12-${String(index + 3).padStart(2, '0')}`, `Lanche ${index}`, 30));
  const result = freeBalance({
    ...PERIOD,
    expenses: [
      ...daily, spent('2026-12-10', 'Aluguel', 1000), spent('2026-12-11', 'Geladeira', 2000),
      spent('2026-12-12', 'Curso (1/3x)', 90, { parcelaId: 'p', parcelaNum: 1, parcelaTotal: 3 }),
    ],
    fixed: { a: { cat: 'Moradia', desc: 'Aluguel', dia: 10, value: 1000 } },
    informed: { cents: 100000, data: TODAY, em: NOW.toISOString() },
  });

  assert.equal(result.ritmoCents, 3000);
  assert.equal(freeBalance({ ...PERIOD, expenses: daily.slice(-3), incomeCents: 300000 }).ritmoCents, null, 'poucos dias não formam hábito');
});

test('comandos de saldo livre não roubam os que já existiam', () => {
  [
    'quanto posso gastar?', 'quanto posso gastar até o dia 5', 'quanto sobra até o salário?', 'quanto ainda posso gastar este mês', 'saldo livre',
  ].forEach((text) => assert.deepEqual(parseFreeBalanceCommand(text), { action: 'view' }, text));
  assert.deepEqual(parseFreeBalanceCommand('meu saldo é R$ 1.234,56'), { action: 'inform', value: 1234.56 });
  assert.deepEqual(parseFreeBalanceCommand('meu saldo está em -200'), { action: 'inform', value: -200 });
  assert.deepEqual(parseFreeBalanceCommand('quanto posso gastar saldo 1000 extras 150'), { action: 'inform', extraCents: 15000, savingCents: null, value: 1000 });
  assert.deepEqual(parseFreeBalanceCommand('saldo até o pagamento saldo 1000 guardando 200'), { action: 'inform', extraCents: 0, savingCents: 20000, value: 1000 });
  assert.deepEqual(parseFreeBalanceCommand('posso comprar um tênis de R$ 300?'), { action: 'check', value: 300, verb: 'gastar' });
  assert.deepEqual(parseFreeBalanceCommand('posso guardar 500?'), { action: 'check', value: 500, verb: 'guardar' });
  ['atualizar saldo para 500', 'novo saldo 500', 'mudar meu saldo para 500', 'saldo: 500', 'tem 500 na conta']
    .forEach((text) => assert.deepEqual(parseFreeBalanceCommand(text), { action: 'inform', value: 500 }, text));
  [
    'meu saldo', 'quanto posso gastar por dia?', 'posso comprar 1200 em 6x', 'gastei 30 no mercado', 'devo comprar petr4',
  ].forEach((text) => assert.equal(parseFreeBalanceCommand(text), null, text));
});

const manualSeed = () => baseSeed({
  [ana.tag]: {
    fixos: { a: { cat: 'Moradia', desc: 'Internet', dia: 28, value: 100 }, b: { cat: 'Academia', desc: 'Academia', dia: 2, value: 80 } },
    gastos: { '2026_11': { p: spent('2026-12-26', 'Tênis (2/3x)', 100, { parcelaId: 'p', parcelaNum: 2, parcelaTotal: 3 }) } },
    perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 3000 },
  },
});

test('conversa: informar o saldo, ver o livre e perguntar se uma compra cabe', async () => {
  const { clock, say, userValue } = createHarness({ now: NOW, seed: manualSeed() });

  assert.match(await say(ana, 'quanto posso gastar?'), /Estimei pela sua renda/);

  const view = await say(ana, 'meu saldo é 900');

  assert.match(view, /Você ainda tem \*R\$ 620 livres\* até o dia 5\.\nSeparei R\$ 280 para contas e parcelas\./);
  assert.match(view, /26\/12 · Tênis \(2\/3x\) · R\$ 100,00/);
  assert.equal(userValue(ana, 'saldoInformado/valor'), 900);

  assert.match(await say(ana, 'posso gastar 300?'), /\*Cabe\.\* Depois de gastar R\$ 300, sobram R\$ 320 até o dia 5/);
  assert.match(await say(ana, 'posso comprar um celular de 1500?'), /Não cabe agora[\s\S]*vão faltar R\$ 880/);

  clock.now = new Date('2026-12-22T16:00:00.000Z');
  await say(ana, 'gastei 120 no mercado');
  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 500 livres/);

  clock.now = new Date('2027-01-06T15:00:00.000Z');
  assert.match(await say(ana, 'quanto posso gastar?'), /Estimei pela sua renda/, 'saldo de antes do salário não vale mais');
});

test('sem renda nem saldo o bot pede só o que falta', async () => {
  const { say } = createHarness({ now: NOW, seed: baseSeed() });

  assert.match(await say(ana, 'quanto posso gastar?'), /recebo 3000 todo dia 5[\s\S]*meu saldo é 1000/);
});

test('salário atrasado no banco mantém o período anterior em vez de acusar falta', async () => {
  const world = {
    accounts: [{ ...BANK, balance: 150 }],
    pages: [[fromBank('s1', 'Salario Empresa X', 3000, '2026-11-20'), fromBank('s2', 'Salario Empresa X', 3000, '2026-10-20')]],
  };
  const { say } = createHarness({
    env: connectedEnv(ana), fetchImpl: fakePluggy(world).fetchImpl, now: NOW,
    seed: baseSeed({ [ana.tag]: { fixos: { a: { cat: 'Moradia', desc: 'Aluguel', dia: 28, value: 1200 } } } }),
  });
  const reply = await say(ana, 'quanto posso gastar?');

  assert.match(reply, /R\$ 150 livres\* até o salário cair/);
  assert.match(reply, /O salário do dia 20 ainda não apareceu no banco/);
});

test('gasto anotado depois da última atualização do banco já sai do livre', async () => {
  const world = {
    accounts: [CARD, { ...BANK, balance: 500 }, account({ balance: 9000, id: 'poup', subtype: 'SAVINGS_ACCOUNT', type: 'BANK' })],
    pages: [[fromBank('s2', 'Salario Empresa X', 3000, '2026-12-05'), onCard('c1', 'Cinema', 40, '2026-12-20')]],
  };
  const { clock, say } = createHarness({
    env: connectedEnv(ana), fetchImpl: fakePluggy(world).fetchImpl, now: NOW, seed: baseSeed(),
  });

  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 500 livres[\s\S]*Nubank tem R\$ 40,00 em compras recentes, mas não sei quando vence/);
  await say(ana, 'gastei 100 no açougue');
  clock.now = new Date('2026-12-22T15:01:00.000Z');
  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 400 livres/);
});
