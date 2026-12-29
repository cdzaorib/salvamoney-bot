'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hashToken, parseBankCommand } = require('../src/bot/bank-service');
const { opaqueUserId } = require('../src/bot/bank-sync-service');
const { createDateUtils } = require('../src/bot/date-utils');
const {
  categorizeExpense,
  classifyTransaction,
  pluggyCategoryToLocal,
  transactionDate,
} = require('../src/pluggy/transaction-mapper');
const { ALL_FEATURES, USERS, baseSeed, createHarness, friendsSeed } = require('./helpers/assistant-harness');
const { createFakePluggy } = require('./helpers/fake-pluggy');

const SECRET = 'segredo-do-app';
const BANK = { id: 'acc-bank-0001', type: 'BANK' };
const CARD = { id: 'acc-card-0001', type: 'CREDIT' };

function setup({ config = {}, features = ALL_FEATURES, pluggyOptions, seed = baseSeed() } = {}) {
  const pluggy = createFakePluggy(pluggyOptions);
  const harness = createHarness({
    configOverrides: {
      appSecret: SECRET,
      pluggy: { linkTtlMinutes: 20, syncIntervalMs: 6 * 60 * 60 * 1000, webhookToken: 'token-do-webhook', ...config },
      publicBaseUrl: 'https://bot.example',
    },
    features,
    firebaseOptions: { removeNullOnUpdate: true },
    pluggyClient: pluggy.client,
    seed,
  });

  return { bank: harness.service.bankService, harness, pluggy };
}

async function requestLink(ctx, user = USERS.ana, command = 'conectar banco') {
  let reply = await ctx.harness.say(user, command);

  if (!/#t=/.test(reply)) {
    reply = await ctx.harness.say(user, 'sim');
  }

  return reply.match(/#t=([A-Za-z0-9_-]+)/)[1];
}

// Conecta um banco do começo ao fim: aviso, link, registro e primeira sincronização.
async function connect(ctx, item, user = USERS.ana) {
  const token = await requestLink(ctx, user);

  ctx.pluggy.addItem({ clientUserId: opaqueUserId(user.tag, SECRET), ...item });

  const registered = await ctx.bank.registerItem(token, item.id);

  assert.equal(registered.ok, true);
  await ctx.bank.syncAndNotify(user.tag, item.id, { direct: true });

  return ctx.harness.takeSent().map((entry) => entry.message).join('\n---\n');
}

function expenses(harness, user = USERS.ana) {
  return Object.entries(harness.userValue(user, 'gastos') || {})
    .flatMap(([month, items]) => Object.entries(items || {}).map(([id, expense]) => ({ id, month, ...expense })));
}

function incomes(harness, user = USERS.ana) {
  return Object.values(harness.userValue(user, 'entradas') || {}).flatMap((month) => Object.values(month || {}));
}

function total(list) {
  return Math.round(list.reduce((sum, expense) => sum + Number(expense.value), 0) * 100) / 100;
}

function checkingAccount(transactions = [], fields = {}) {
  return { balance: 2345.67, id: 'acc-bank-0001', name: 'Conta Corrente', number: '0001/12345-6', subtype: 'CHECKING_ACCOUNT', transactions, type: 'BANK', ...fields };
}

function cardAccount(transactions = [], fields = {}) {
  return {
    balance: 890,
    creditData: { availableCreditLimit: 4110, balanceCloseDate: '2026-10-03T00:00:00.000Z', balanceDueDate: '2026-10-10T00:00:00.000Z', creditLimit: 5000, minimumPayment: 133.5 },
    id: 'acc-card-0001',
    name: 'Nubank Platinum',
    number: '5555',
    subtype: 'CREDIT_CARD',
    transactions,
    type: 'CREDIT',
    ...fields,
  };
}

test('banco: comandos reconhecidos sem capturar os que já existiam', () => {
  const action = (text) => parseBankCommand(text)?.action || null;

  assert.equal(action('conectar banco'), 'connect');
  assert.equal(action('Quero conectar meu banco'), 'connect');
  assert.equal(action('como conecto minha conta bancária?'), 'connect');
  assert.equal(action('vincular open finance'), 'connect');
  assert.equal(action('é seguro conectar meu banco?'), 'info');
  assert.equal(action('meus bancos'), 'list');
  assert.equal(action('saldo bancário'), 'balance');
  assert.equal(action('quanto tenho na conta?'), 'balance');
  assert.equal(action('meus investimentos'), 'investments');
  assert.equal(action('extrato bancário'), 'statement');
  assert.equal(action('minha fatura'), 'cards');
  assert.equal(action('sincronizar banco'), 'sync');
  assert.equal(action('reconectar banco'), 'reconnect');
  assert.equal(action('parar de importar'), 'import');
  assert.equal(action('importar lançamentos'), 'import');
  assert.deepEqual(parseBankCommand('desconectar banco Nubank e apagar lançamentos'), { action: 'disconnect', all: false, target: 'nubank', wipe: true });
  assert.equal(parseBankCommand('desconectar bancos').all, true);

  ['meu saldo', 'extrato', 'resumo', 'balanço', 'adicionar cartão Nubank fecha dia 3 vence dia 10', 'minha fatura Nubank fechou hoje',
    'remover cartão Nubank', 'banco 50', 'paguei o banco 200', 'importar', 'o que é open finance', 'onde devo investir?', 'conectar', 'apagar último']
    .forEach((text) => assert.equal(action(text), null, text));
});

test('banco: classificação das transações do extrato', () => {
  const classify = (account, fields) => classifyTransaction(
    { date: '2026-09-20T00:00:00.000Z', id: 'tx-0001', status: 'POSTED', type: 'DEBIT', ...fields },
    account,
    { toLocalIso: (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(date) }
  );
  const kind = (account, fields) => {
    const result = classify(account, fields);

    return result.kind === 'ignored' ? result.reason : result.kind;
  };

  assert.equal(kind(BANK, { amount: -50, description: 'PIX ENVIADO JOAO' }), 'expense');
  assert.equal(kind(BANK, { amount: -12, description: 'COMPRA CARTAO DEB PADARIA' }), 'expense');
  assert.equal(kind(BANK, { amount: -180, description: 'PAGAMENTO FATURA ENEL SP' }), 'expense', 'conta de luz não é fatura de cartão');
  assert.equal(kind(BANK, { amount: -1800, description: 'PAGAMENTO DE FATURA' }), 'pagamento_fatura');
  assert.equal(kind(BANK, { amount: -900, category: 'Credit card payment', description: 'DEBITO AUTOMATICO' }), 'pagamento_fatura');
  assert.equal(kind(BANK, { amount: -500, description: 'APLICACAO RDB' }), 'investimento');
  assert.equal(kind(BANK, { amount: 500, description: 'RESGATE RDB', type: 'CREDIT' }), 'investimento');
  assert.equal(kind(BANK, { amount: -500, category: 'Same person transfer - PIX', description: 'PIX' }), 'transferencia_propria');
  assert.equal(kind(BANK, { amount: 30, description: 'ESTORNO COMPRA', type: 'CREDIT' }), 'estorno');
  assert.equal(kind(BANK, { amount: -45.9, description: 'IFOOD', status: 'PENDING' }), 'pendente');
  assert.equal(kind(BANK, { amount: -1, description: 'X', id: 'id/invalido' }), 'invalida');
  assert.equal(kind(BANK, { amount: 0, description: 'X' }), 'invalida');
  assert.equal(kind(CARD, { amount: 45.9, description: 'IFOOD *REST' }), 'expense');
  assert.equal(kind(CARD, { amount: -1800, description: 'Pagamento recebido', type: 'CREDIT' }), 'pagamento_fatura');
  assert.equal(kind(CARD, { amount: -30, description: 'ESTORNO LOJA', type: 'CREDIT' }), 'estorno');

  const salary = classify(BANK, { amount: 3500, description: 'SALARIO EMPRESA XYZ', type: 'CREDIT' });
  const pix = classify(BANK, { amount: 200, description: 'PIX RECEBIDO MARIA', type: 'CREDIT' });
  const retirement = classify(BANK, { amount: 2100, description: 'CREDITO INSS APOSENTADORIA', type: 'CREDIT' });
  const installment = classify(CARD, { amount: 200, creditCardMetadata: { installmentNumber: 2, totalInstallments: 10 }, description: 'MAGAZINE LUIZA' });

  assert.deepEqual([salary.kind, salary.salary, salary.value], ['income', true, 3500]);
  assert.deepEqual([pix.kind, pix.salary], ['income', false]);
  assert.equal(retirement.salaryLabel, 'aposentadoria');
  assert.deepEqual([installment.description, installment.installment, installment.installments], ['MAGAZINE LUIZA (2/10)', true, 10]);
});

test('banco: categoria usa estabelecimento conhecido, depois a categoria do Pluggy', () => {
  assert.equal(categorizeExpense({ description: 'ifd*br ifood' }), 'Alimentação');
  assert.equal(categorizeExpense({ description: 'uber *trip help.uber.com' }), 'Transporte');
  assert.equal(categorizeExpense({ category: 'Pharmacy', description: 'loja 123 sp' }), 'Saúde');
  assert.equal(categorizeExpense({ category: 'Transfer - PIX', categoryId: '05070000', description: 'pix enviado joao' }), 'Outros');
  assert.equal(categorizeExpense({ description: 'pg *ton padaria do ze' }), 'Alimentação');
  assert.equal(pluggyCategoryToLocal('Eating out', null), 'Alimentação');
  assert.equal(pluggyCategoryToLocal('Gyms and fitness clubs', null), 'Academia');
  assert.equal(pluggyCategoryToLocal(null, '19050000'), 'Transporte');
  assert.equal(pluggyCategoryToLocal('Algo desconhecido', 'abc'), null);
});

test('banco: data à meia-noite UTC não volta um dia no fuso do Brasil', () => {
  const local = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(date);

  assert.equal(transactionDate('2026-09-20T00:00:00.000Z', local), '2026-09-20');
  assert.equal(transactionDate('2026-09-20', local), '2026-09-20');
  assert.equal(transactionDate('2026-09-21T02:30:00.000Z', local), '2026-09-20');
  assert.equal(transactionDate('texto', local), null);
});

test('banco: conectar pede consentimento e gera link de uso único sem guardar o token', async () => {
  const ctx = setup();
  const notice = await ctx.harness.say(USERS.ana, 'conectar banco');

  assert.match(notice, /Open Finance/);
  assert.match(notice, /não recebe nem guarda/);
  assert.match(notice, /só lê/);
  assert.match(notice, /desconectar banco/);
  assert.equal(ctx.harness.firebase.getValue('bankLinks'), undefined, 'nada é criado antes do sim');
  assert.match(await ctx.harness.say(USERS.ana, 'não'), /cancelado/);

  await ctx.harness.say(USERS.ana, 'conectar banco');

  const reply = await ctx.harness.say(USERS.ana, 'sim');
  const token = reply.match(/https:\/\/bot\.example\/banco\/conectar#t=([A-Za-z0-9_-]{43})/)[1];
  const stored = ctx.harness.firebase.getValue(`bankLinks/${hashToken(token)}`);

  assert.match(reply, /20 minutos/);
  assert.equal(stored.tag, USERS.ana.tag);
  assert.doesNotMatch(JSON.stringify(ctx.harness.firebase.data), new RegExp(token), 'só o hash do token fica no banco de dados');
  assert.equal(ctx.harness.userValue(USERS.ana, 'bancos/consentimento/versao'), 'bancos-v1');

  const session = await ctx.bank.connectToken(token);
  const [options] = ctx.pluggy.state.connectTokens;

  assert.deepEqual(session, { accessToken: 'connect-token-1', includeSandbox: false, nome: 'Ana', updateItem: null });
  assert.equal(options.clientUserId, opaqueUserId(USERS.ana.tag, SECRET));
  assert.doesNotMatch(JSON.stringify(options), /111111|5511911111111|Ana/, 'nada que identifique a pessoa vai para o Pluggy');
  assert.equal(options.webhookUrl, 'https://bot.example/webhook/pluggy?token=token-do-webhook');

  // Com o consentimento dado, o próximo pedido já traz o link.
  assert.match(await ctx.harness.say(USERS.ana, 'conectar banco'), /#t=/);
});

test('banco: link inválido, vencido ou já usado não serve para nada', async () => {
  const ctx = setup();
  const token = await requestLink(ctx);

  assert.deepEqual(await ctx.bank.connectToken('curto'), { error: 'link_invalido', status: 410 });
  assert.deepEqual(await ctx.bank.connectToken(`${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`), { error: 'link_invalido', status: 410 });
  assert.deepEqual(await ctx.bank.connectToken({ $ne: null }), { error: 'link_invalido', status: 410 });

  ctx.pluggy.addItem({ accounts: [checkingAccount()], clientUserId: opaqueUserId(USERS.ana.tag, SECRET), id: 'item-ana-0001' });
  assert.equal((await ctx.bank.registerItem(token, 'item-ana-0001')).ok, true);
  assert.deepEqual(await ctx.bank.registerItem(token, 'item-ana-0001'), { error: 'link_invalido', status: 410 }, 'uso único');

  const expired = await requestLink(ctx);

  ctx.harness.clock.now = new Date('2026-09-25T15:21:00.000Z');
  assert.deepEqual(await ctx.bank.connectToken(expired), { error: 'link_invalido', status: 410 });
  assert.equal(ctx.harness.firebase.getValue(`bankLinks/${hashToken(expired)}`), undefined, 'link vencido é apagado');
});

test('banco: só registra conexão criada com o token da própria pessoa', async () => {
  const ctx = setup();
  const anaToken = await requestLink(ctx);
  const carlosToken = await requestLink(ctx, USERS.carlos);

  // Conexão criada com o token do Carlos não entra na conta da Ana.
  ctx.pluggy.addItem({ accounts: [checkingAccount()], clientUserId: opaqueUserId(USERS.carlos.tag, SECRET), id: 'item-carlos-01' });
  assert.deepEqual(await ctx.bank.registerItem(anaToken, 'item-carlos-01'), { error: 'item_nao_autorizado', status: 403 });

  // Conexão sem dono identificado também não.
  ctx.pluggy.addItem({ accounts: [checkingAccount()], clientUserId: null, id: 'item-sem-dono' });
  assert.deepEqual(await ctx.bank.registerItem(anaToken, 'item-sem-dono'), { error: 'item_nao_autorizado', status: 403 });

  assert.deepEqual(await ctx.bank.registerItem(anaToken, 'nao-existe-0001'), { error: 'item_invalido', status: 400 });
  assert.deepEqual(await ctx.bank.registerItem(anaToken, '../auth'), { error: 'item_invalido', status: 400 });
  assert.equal(ctx.harness.userValue(USERS.ana, 'bancos/itens'), undefined);

  assert.equal((await ctx.bank.registerItem(carlosToken, 'item-carlos-01')).ok, true);
  assert.equal(ctx.harness.firebase.getValue('pluggyItems/item-carlos-01/tag'), USERS.carlos.tag);
  assert.match(await ctx.harness.say(USERS.ana, 'meus bancos'), /ainda não tem banco conectado/);
});

test('banco: primeira sincronização importa gastos e entradas e ignora o que não é gasto', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;
  const summary = await connect(ctx, {
    accounts: [
      checkingAccount([
        tx({ amount: -50, date: '2026-09-22T00:00:00.000Z', description: 'PIX ENVIADO JOAO SILVA' }),
        tx({ amount: 3500, date: '2026-09-05T00:00:00.000Z', description: 'SALARIO EMPRESA XYZ', type: 'CREDIT' }),
        tx({ amount: -1800, date: '2026-09-10T00:00:00.000Z', description: 'PAGAMENTO DE FATURA' }),
        tx({ amount: -500, date: '2026-09-06T00:00:00.000Z', description: 'APLICACAO RDB' }),
        tx({ amount: -320.4, date: '2026-09-12T00:00:00.000Z', description: 'ASSAI ATACADISTA' }),
        tx({ amount: -23.9, date: '2026-08-15T00:00:00.000Z', description: 'UBER *TRIP' }),
        tx({ amount: -10, date: '2026-05-02T00:00:00.000Z', description: 'MUITO ANTIGO' }),
        tx({ amount: -77, date: '2026-09-24T00:00:00.000Z', description: 'AINDA PENDENTE', status: 'PENDING' }),
      ]),
      cardAccount([
        tx({ amount: 45.9, date: '2026-09-19T00:00:00.000Z', description: 'IFOOD *RESTAURANTE' }),
        tx({ amount: 18.5, date: '2026-09-18T00:00:00.000Z', description: '99APP *99APP' }),
        tx({ amount: -1800, date: '2026-09-10T00:00:00.000Z', description: 'Pagamento recebido', type: 'CREDIT' }),
      ]),
    ],
    id: 'item-ana-0001',
    investments: [{ balance: 5000, dueDate: '2027-12-01T00:00:00.000Z', id: 'inv-0001', name: 'CDB Banco X', rate: 110, rateType: 'CDI', type: 'FIXED_INCOME' }],
  });
  const imported = expenses(ctx.harness);

  assert.match(summary, /Nubank conectado/);
  assert.match(summary, /Conta Corrente •••3456: R\$ 2\.345,67/);
  assert.match(summary, /Nubank Platinum •••5555: fatura R\$ 890,00 · disponível R\$ 4\.110,00 · vence 10\/10/);
  assert.match(summary, /Importei desde 01\/07: 5 gasto\(s\) \(R\$ 458,70\) e 1 entrada\(s\) \(R\$ 3\.500,00\)/);
  assert.match(summary, /1 investimento\(s\)/);
  assert.doesNotMatch(summary, /cartão não está conectado/);
  assert.deepEqual(imported.map((expense) => expense.desc).sort(), ['99APP *99APP', 'ASSAI ATACADISTA', 'IFOOD *RESTAURANTE', 'PIX ENVIADO JOAO SILVA', 'UBER *TRIP']);
  assert.ok(imported.every((expense) => expense.origem === 'banco' && expense.id.startsWith('pg_')));
  assert.deepEqual(
    Object.fromEntries(imported.map((expense) => [expense.desc, expense.cat])),
    { '99APP *99APP': 'Transporte', 'ASSAI ATACADISTA': 'Alimentação', 'IFOOD *RESTAURANTE': 'Alimentação', 'PIX ENVIADO JOAO SILVA': 'Outros', 'UBER *TRIP': 'Transporte' }
  );
  assert.equal(imported.find((expense) => expense.desc === 'UBER *TRIP').month, '2026_7', 'gasto de agosto fica no mês de agosto');
  assert.deepEqual(incomes(ctx.harness).map((entry) => [entry.tipo, entry.valor, entry.origem, entry.rotulo]), [['salario', 3500, 'banco', 'salário']]);

  // Só o necessário da conta é guardado: nada de número completo.
  const account = ctx.harness.userValue(USERS.ana, 'bancos/contas/acc-bank-0001');

  assert.equal(account.final, '3456');
  assert.doesNotMatch(JSON.stringify(ctx.harness.userValue(USERS.ana, 'bancos')), /12345-6|0001\/12345/);
  assert.equal(ctx.harness.firebase.getValue(`transactionsByUser/${USERS.ana.phone}`), undefined, 'sem cópia por telefone');
});

test('banco: gasto que a pessoa já tinha digitado não é contado duas vezes', async () => {
  const ctx = setup({
    seed: baseSeed({
      111111: {
        gastos: {
          '2026_8': {
            m1: { cat: 'Alimentação', createdAt: '2026-09-19T20:00:00.000Z', date: '2026-09-19', desc: 'ifood', origem: 'texto', user: '111111', value: 45.9 },
            m2: { cat: 'Lazer', createdAt: '2026-09-10T20:00:00.000Z', date: '2026-09-10', desc: 'cinema', origem: 'texto', user: '111111', value: 45.9 },
            m3: { cat: 'Outros', createdAt: '2026-09-02T20:00:00.000Z', date: '2026-09-02', desc: 'tênis (1/3x)', origem: 'texto', parcelaId: 'p1', parcelaNum: 1, parcelaTotal: 3, user: '111111', value: 100 },
          },
        },
      },
    }),
  });
  const tx = ctx.pluggy.transaction;
  const summary = await connect(ctx, {
    accounts: [cardAccount([
      tx({ amount: 45.9, date: '2026-09-20T00:00:00.000Z', description: 'IFOOD *RESTAURANTE' }),
      tx({ amount: 100.01, creditCardMetadata: { installmentNumber: 1, totalInstallments: 3 }, date: '2026-09-21T00:00:00.000Z', description: 'NETSHOES' }),
      tx({ amount: 60, date: '2026-09-21T00:00:00.000Z', description: 'POSTO SHELL' }),
    ])],
    id: 'item-ana-0001',
  });
  const all = expenses(ctx.harness);

  assert.match(summary, /2 já estava\(m\) registrado\(s\) por você/);
  assert.match(summary, /1 gasto\(s\) \(R\$ 60,00\)/);
  assert.equal(all.length, 4, 'três digitados + um novo do banco');
  assert.equal(all.find((expense) => expense.id === 'm1').bancoTransacaoId, 'tx-0001', 'o mais próximo na data é o escolhido');
  assert.equal(all.find((expense) => expense.id === 'm2').bancoTransacaoId, undefined);
  assert.equal(all.find((expense) => expense.id === 'm3').bancoTransacaoId, 'tx-0002', 'parcela concilia pelo mês, com centavos de diferença');
  assert.equal(total(all), 251.8);
});

test('banco: sincronizar de novo não duplica e gasto apagado não volta', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;

  await connect(ctx, {
    accounts: [checkingAccount([
      tx({ amount: -30, date: '2026-09-20T00:00:00.000Z', description: 'PADARIA REAL' }),
      tx({ amount: -80, date: '2026-09-21T00:00:00.000Z', description: 'POSTO SHELL' }),
    ])],
    id: 'item-ana-0001',
  });
  assert.equal(expenses(ctx.harness).length, 2);

  assert.match(await ctx.harness.say(USERS.ana, 'apagar posto'), /POSTO SHELL|apag/i);
  await ctx.harness.say(USERS.ana, '1');

  const afterDelete = expenses(ctx.harness).map((expense) => expense.desc);

  ctx.pluggy.state.transactions.get('acc-bank-0001').push(tx({ amount: -15, date: '2026-09-24T00:00:00.000Z', description: 'UBER *TRIP' }));
  ctx.harness.clock.now = new Date('2026-09-25T15:05:00.000Z');

  const reply = await ctx.harness.say(USERS.ana, 'sincronizar banco');

  assert.match(reply, /Nubank: 1 gasto\(s\) novo\(s\) \(R\$ 15,00\)/);
  assert.deepEqual(expenses(ctx.harness).map((expense) => expense.desc).sort(), [...afterDelete, 'UBER *TRIP'].sort());
  assert.match(await ctx.harness.say(USERS.ana, 'sincronizar banco'), /Espere um minutinho/);

  ctx.harness.clock.now = new Date('2026-09-25T15:10:00.000Z');
  assert.match(await ctx.harness.say(USERS.ana, 'sincronizar banco'), /Nubank: nada novo/);
});

test('banco: gasto digitado depois da importação é juntado com o do extrato', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;

  await connect(ctx, {
    accounts: [cardAccount([tx({ amount: 23.9, date: '2026-09-24T00:00:00.000Z', description: 'UBER *TRIP' })])],
    id: 'item-ana-0001',
  });

  const reply = await ctx.harness.say(USERS.ana, 'uber 23,90');
  const all = expenses(ctx.harness);

  assert.match(reply, /registrado/);
  assert.match(reply, /já tinha vindo do banco \(UBER \*TRIP\): juntei os dois/);
  assert.equal(all.length, 1);
  assert.equal(all[0].origem, 'texto');
  assert.equal(all[0].bancoTransacaoId, 'tx-0001');

  // Na próxima sincronização o lançamento do banco não reaparece.
  ctx.harness.clock.now = new Date('2026-09-25T15:05:00.000Z');
  await ctx.harness.say(USERS.ana, 'sincronizar banco');
  assert.equal(expenses(ctx.harness).length, 1);

  // Outro gasto, de valor diferente, segue normal.
  assert.doesNotMatch(await ctx.harness.say(USERS.ana, 'mercado 80'), /banco/);
  assert.equal(expenses(ctx.harness).length, 2);
});

test('banco: divisão com amigo concilia pelo valor cheio que saiu da conta', async () => {
  const ctx = setup({ seed: friendsSeed() });

  await ctx.harness.say(USERS.ana, 'dividir 150 do almoço no pix com Carlos');
  await ctx.harness.say(USERS.ana, 'sim');
  ctx.harness.takeSent();

  const tx = ctx.pluggy.transaction;
  const summary = await connect(ctx, {
    accounts: [checkingAccount([tx({ amount: -150, date: '2026-09-25T00:00:00.000Z', description: 'PIX ENVIADO RESTAURANTE' })])],
    id: 'item-ana-0001',
  });
  const mine = expenses(ctx.harness);

  assert.match(summary, /1 já estava\(m\) registrado\(s\)/);
  assert.equal(mine.length, 1);
  assert.deepEqual([mine[0].origem, mine[0].value, mine[0].valorBruto], ['divisao', 75, 150]);
  assert.match(await ctx.harness.say(USERS.ana, 'saldo bancário'), /saíram R\$ 150,00/);
});

test('banco: "apagar último" continua sendo o último que a pessoa digitou', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;

  ctx.harness.clock.now = new Date('2026-09-25T11:00:00.000Z');
  await ctx.harness.say(USERS.ana, 'padaria 12');
  ctx.harness.clock.now = new Date('2026-09-25T15:00:00.000Z');
  await connect(ctx, {
    accounts: [checkingAccount([tx({ amount: -200, date: '2026-09-25T00:00:00.000Z', description: 'ALUGUEL IMOB XYZ' })])],
    id: 'item-ana-0001',
  });

  assert.match(await ctx.harness.say(USERS.ana, 'apagar último'), /padaria/i);
  assert.deepEqual(expenses(ctx.harness).map((expense) => expense.desc), ['ALUGUEL IMOB XYZ']);
});

test('banco: salário que cai vira aviso e o plano usa o valor sem perguntar', async () => {
  const ctx = setup({
    seed: baseSeed({ 111111: { perfilFinanceiro: { despesasEssenciais: 1800, dividasInformadas: true, rendaMensal: 3400, reservaAtual: 500, tipoRenda: 'fixa' } } }),
  });
  const tx = ctx.pluggy.transaction;

  await connect(ctx, { accounts: [checkingAccount([])], id: 'item-ana-0001' });

  // Sem a palavra "salário": vale o valor parecido com a renda informada.
  ctx.pluggy.state.transactions.get('acc-bank-0001').push(tx({ amount: 3500, date: '2026-09-25T00:00:00.000Z', description: 'TED RECEBIDA EMPRESA XYZ', type: 'CREDIT' }));
  await ctx.bank.handleWebhook({ event: 'transactions/created', eventId: 'ev-1', itemId: 'item-ana-0001' });

  const [notice] = ctx.harness.takeSent();

  assert.equal(notice.phone, USERS.ana.phone);
  assert.match(notice.message, /Caiu R\$ 3\.500,00 na sua conta \(parece ser o seu salário\)/);
  assert.match(notice.message, /plano do salário/);

  const plan = await ctx.harness.say(USERS.ana, 'plano do salário');

  assert.match(plan, /R\$ 3\.500,00/);
  assert.match(plan, /Usei o salário que caiu na sua conta em 25\/09/);
  assert.match(plan, /Saldo nas contas conectadas: R\$ 2\.345,67/);
  assert.equal(incomes(ctx.harness).length, 1, 'o plano não cria uma segunda entrada');

  // Avisar o salário por mensagem também não duplica o que veio do banco.
  await ctx.harness.say(USERS.ana, 'recebi meu salário de 3500');
  assert.equal(incomes(ctx.harness).length, 1);
});

test('banco: aviso fora do horário fica guardado e sai na janela permitida', async () => {
  const ctx = setup({
    seed: baseSeed({ 111111: { perfilFinanceiro: { rendaMensal: 3500, tipoRenda: 'fixa' } } }),
  });
  const tx = ctx.pluggy.transaction;

  await connect(ctx, { accounts: [checkingAccount([])], id: 'item-ana-0001' });
  ctx.pluggy.state.transactions.get('acc-bank-0001').push(tx({ amount: 3500, date: '2026-09-26T00:00:00.000Z', description: 'SALARIO EMPRESA XYZ', type: 'CREDIT' }));

  // 03h10 em São Paulo.
  ctx.harness.clock.now = new Date('2026-09-26T06:10:00.000Z');
  await ctx.bank.handleWebhook({ event: 'transactions/created', eventId: 'ev-noite', itemId: 'item-ana-0001' });
  assert.deepEqual(ctx.harness.takeSent(), [], 'nada é enviado de madrugada');
  assert.equal(Object.keys(ctx.harness.firebase.getValue(`bankNotices/${USERS.ana.tag}`)).length, 1);
  assert.equal((await ctx.bank.runMaintenance()).notices, 0);

  // 09h30 em São Paulo.
  ctx.harness.clock.now = new Date('2026-09-26T12:30:00.000Z');
  assert.equal((await ctx.bank.runMaintenance()).notices, 1);
  assert.match(ctx.harness.takeSent()[0].message, /Caiu R\$ 3\.500,00 na sua conta \(salário\)/);
  assert.equal((await ctx.bank.runMaintenance()).notices, 0, 'aviso entregue não repete');
});

test('banco: lembretes silenciados ou mensagens proativas desligadas não geram aviso de salário', async () => {
  for (const variant of ['silenciado', 'flag']) {
    const ctx = setup({
      features: variant === 'flag' ? { ...ALL_FEATURES, proactive: false } : ALL_FEATURES,
      seed: baseSeed({ 111111: { preferencias: variant === 'silenciado' ? { lembretes: { silenciados: true } } : {} } }),
    });
    const tx = ctx.pluggy.transaction;

    await connect(ctx, { accounts: [checkingAccount([])], id: 'item-ana-0001' });
    ctx.pluggy.state.transactions.get('acc-bank-0001').push(tx({ amount: 3500, date: '2026-09-25T00:00:00.000Z', description: 'SALARIO EMPRESA XYZ', type: 'CREDIT' }));
    await ctx.bank.handleWebhook({ event: 'transactions/created', eventId: 'ev-1', itemId: 'item-ana-0001' });

    assert.deepEqual(ctx.harness.takeSent(), [], variant);
    assert.equal(incomes(ctx.harness).length, 1, 'a entrada é registrada mesmo sem aviso');
  }
});

test('banco: webhook só serve de gatilho, ignora o que não conhece e não repete evento', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;

  await connect(ctx, {
    accounts: [checkingAccount([tx({ amount: -30, date: '2026-09-20T00:00:00.000Z', description: 'PADARIA REAL', id: 'tx-padaria' })])],
    id: 'item-ana-0001',
  });

  assert.deepEqual(await ctx.bank.handleWebhook({ event: 'item/updated', eventId: 'e1', itemId: 'item-desconhecido' }), { ignored: true });
  assert.deepEqual(await ctx.bank.handleWebhook({ event: 'connector/status_updated', eventId: 'e2', itemId: 'item-ana-0001' }), { ignored: true });
  assert.deepEqual(await ctx.bank.handleWebhook({ event: 'item/updated', itemId: '../x' }), { ignored: true });
  assert.deepEqual(await ctx.bank.handleWebhook(null), { ignored: true });

  // Valores vindos no corpo do webhook nunca viram lançamento.
  await ctx.bank.handleWebhook({ amount: 9999, description: 'FALSO', event: 'transactions/created', eventId: 'e3', itemId: 'item-ana-0001', transactions: [{ amount: 9999 }] });
  assert.deepEqual(expenses(ctx.harness).map((expense) => expense.value), [30]);
  assert.deepEqual(await ctx.bank.handleWebhook({ event: 'transactions/created', eventId: 'e3', itemId: 'item-ana-0001' }), { duplicate: true });

  assert.deepEqual(await ctx.bank.handleWebhook({ event: 'transactions/deleted', eventId: 'e4', itemId: 'item-ana-0001', transactionIds: ['tx-padaria', 'tx-outra'] }), { removed: 1 });
  assert.deepEqual(expenses(ctx.harness), []);

  // Transação apagada não volta numa sincronização seguinte.
  await ctx.bank.handleWebhook({ event: 'item/updated', eventId: 'e5', itemId: 'item-ana-0001' });
  assert.deepEqual(expenses(ctx.harness), []);
});

test('banco: trocar o segredo não congela a conexão em silêncio e o segredo antigo a recupera', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;

  await connect(ctx, { accounts: [checkingAccount([tx({ amount: -40, description: 'PADARIA' })])], connector: 'Nubank', id: 'item-ana-0001' });
  assert.equal(expenses(ctx.harness).length, 1);

  // Mesmo banco de dados e mesma Pluggy, servidor reiniciado com outra configuração.
  const restart = (previous, overrides) => {
    const harness = createHarness({
      configOverrides: { pluggy: { webhookToken: 'token-do-webhook' }, publicBaseUrl: 'https://bot.example', ...overrides },
      firebaseOptions: { removeNullOnUpdate: true },
      pluggyClient: ctx.pluggy.client,
      seed: previous.firebase.data,
    });

    return { bank: harness.service.bankService, harness };
  };
  // Cada servidor "reiniciado" recomeça a numerar as mensagens: aqui elas ganham ids próprios.
  let sequence = 0;
  const ask = (target, text, user = USERS.ana) => target.harness.say(user, text, { messageId: `reinicio-${sequence += 1}` });
  const rotated = restart(ctx.harness, { appSecret: 'segredo-novo' });

  ctx.pluggy.state.transactions.get('acc-bank-0001').push(tx({ amount: -25, description: 'FARMACIA' }));
  assert.equal((await rotated.bank.syncAndNotify(USERS.ana.tag, 'item-ana-0001')).state, 'forbidden');

  const notices = rotated.harness.takeSent();

  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /Não consegui confirmar que a conexão com Nubank é sua[\s\S]*_desconectar banco Nubank_[\s\S]*_conectar banco_/);
  assert.equal(expenses(rotated.harness).length, 1, 'nada é importado de uma conexão não confirmada');
  assert.equal(rotated.harness.userValue(USERS.ana, 'bancos/itens/item-ana-0001/status'), 'NAO_RECONHECIDA');
  assert.match(await ask(rotated, 'meus bancos'), /Nubank — ❌ não reconhecida, conecte de novo \(_desconectar banco Nubank_ e depois _conectar banco_\)/);
  assert.match(await ask(rotated, 'saldo bancário'), /\*Nubank\* · ❌ não reconhecida/);
  assert.match(await ask(rotated, 'sincronizar banco'), /❌ Nubank: não consegui confirmar que esta conexão é sua/);
  assert.match(await ask(rotated, 'minhas dicas'), /conexão com Nubank parou de atualizar\. Para voltar: _meus bancos_/);

  // Nas rodadas seguintes a pessoa não é avisada de novo, e o agendador continua tentando.
  await rotated.bank.syncAndNotify(USERS.ana.tag, 'item-ana-0001');
  assert.equal(rotated.harness.takeSent().length, 0);
  assert.equal(rotated.harness.firebase.getValue('pluggyItems/item-ana-0001/tag'), USERS.ana.tag);

  // Com o segredo anterior informado (APP_SECRET_OLD) a mesma conexão volta a funcionar.
  const fixed = restart(rotated.harness, { appSecret: 'segredo-novo', appSecretOld: SECRET });

  assert.equal((await fixed.bank.syncAndNotify(USERS.ana.tag, 'item-ana-0001')).state, 'ok');
  assert.equal(fixed.harness.userValue(USERS.ana, 'bancos/itens/item-ana-0001/status'), 'UPDATED');
  assert.deepEqual(expenses(fixed.harness).map((expense) => expense.value).sort((a, b) => a - b), [25, 40]);
  assert.match(await ask(fixed, 'meus bancos'), /Nubank — ✅ ok/);

  // Conexões novas passam a usar o identificador do segredo novo.
  await ask(fixed, 'conectar banco', USERS.carlos);

  const token = (await ask(fixed, 'sim', USERS.carlos)).match(/#t=([A-Za-z0-9_-]+)/)[1];

  ctx.pluggy.addItem({ accounts: [checkingAccount([], { id: 'acc-bank-0003' })], clientUserId: opaqueUserId(USERS.carlos.tag, 'segredo-novo'), id: 'item-novo' });
  await fixed.bank.connectToken(token);
  assert.equal(ctx.pluggy.state.connectTokens.at(-1).clientUserId, opaqueUserId(USERS.carlos.tag, 'segredo-novo'));
  assert.equal((await fixed.bank.registerItem(token, 'item-novo')).ok, true);
});

test('banco: o texto do extrato não vai para a IA, nem na análise nem no relatório semanal', async () => {
  const prompts = [];
  // O relatório semanal usa o relógio real; a análise do mês usa o relógio do teste.
  const dateUtils = createDateUtils({ monthIndexMode: 'zero', timeZone: 'America/Sao_Paulo' });
  const today = dateUtils.todayIso();
  const pix = (date) => ({ banco: { conta: 'acc-bank-0001', item: 'item-ana-0001', transacao: 'tx-1' }, cat: 'Moradia', date, desc: 'Pix enviado Joao da Silva Pereira', origem: 'banco', user: '111111', value: 1200 });
  const typed = (date) => ({ cat: 'Alimentação', date, desc: 'mercado', origem: 'texto', user: '111111', value: 90 });
  const harness = createHarness({
    configOverrides: { groqApiKey: 'chave-de-teste' },
    // Sem personalidades nem divisões o relatório semanal é o antigo, escrito pela IA.
    features: { ...ALL_FEATURES, friends: false, personalities: false, proactive: false, splits: false },
    groq: {
      chamarIA: async (messages) => {
        prompts.push(messages);

        return 'Texto da IA.';
      },
    },
    seed: baseSeed({
      111111: {
        gastos: {
          '2026_8': { pg_1: pix('2026-09-10'), t1: typed('2026-09-11') },
          [dateUtils.monthKey()]: { pg_2: pix(today), t2: typed(today) },
        },
      },
    }),
  });

  assert.equal(await harness.say(USERS.ana, 'onde posso economizar?'), 'Texto da IA.');
  assert.match(await harness.say(USERS.ana, 'relatório da semana'), /^Texto da IA\./);
  assert.equal(prompts.length, 2);

  const sent = JSON.stringify(prompts);

  assert.doesNotMatch(sent, /Joao|Silva|Pereira|Pix enviado/i);
  assert.match(sent, /Lançamento do banco/);
  assert.match(sent, /1200/, 'o valor continua nos dados agregados');
  assert.match(sent, /mercado/, 'o que a pessoa digitou segue como antes');

  // Para a própria pessoa o lançamento aparece com o texto do banco.
  assert.match(await harness.say(USERS.ana, 'listar gastos'), /Pix enviado Joao da Silva Pereira/);
});

test('banco: conexão que pede nova autenticação avisa uma vez e gera link de reconexão', async () => {
  const ctx = setup();

  await connect(ctx, { accounts: [checkingAccount([])], id: 'item-ana-0001' });
  ctx.pluggy.state.items.get('item-ana-0001').status = 'LOGIN_ERROR';
  await ctx.bank.handleWebhook({ event: 'item/error', eventId: 'e1', itemId: 'item-ana-0001' });
  await ctx.bank.handleWebhook({ event: 'item/error', eventId: 'e2', itemId: 'item-ana-0001' });

  const sent = ctx.harness.takeSent();

  assert.equal(sent.length, 1, 'o mesmo problema não vira aviso repetido');
  assert.match(sent[0].message, /conexão com Nubank precisa de atenção/);
  assert.match(await ctx.harness.say(USERS.ana, 'meus bancos'), /Nubank — ⚠️ precisa reconectar \(_reconectar banco Nubank_\)/);
  assert.match(await ctx.harness.say(USERS.ana, 'saldo bancário'), /R\$ 2\.345,67/, 'os últimos saldos continuam visíveis');

  const reply = await ctx.harness.say(USERS.ana, 'reconectar banco');
  const token = reply.match(/#t=([A-Za-z0-9_-]+)/)[1];
  const session = await ctx.bank.connectToken(token);

  assert.match(reply, /reconectar Nubank/);
  assert.equal(session.updateItem, 'item-ana-0001');
  assert.equal(ctx.pluggy.state.connectTokens.at(-1).itemId, 'item-ana-0001');
  assert.deepEqual(await ctx.bank.registerItem(token, 'item-outro-0002'), { error: 'item_invalido', status: 400 }, 'link de reconexão só vale para aquela conexão');
});

test('banco: desconectar encerra no Pluggy e mantém ou apaga os lançamentos', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;
  const item = {
    accounts: [checkingAccount([
      tx({ amount: -30, date: '2026-09-20T00:00:00.000Z', description: 'PADARIA REAL' }),
      tx({ amount: 200, date: '2026-09-21T00:00:00.000Z', description: 'PIX RECEBIDO MARIA', type: 'CREDIT' }),
    ])],
    id: 'item-ana-0001',
  };

  await connect(ctx, item);
  await ctx.harness.say(USERS.ana, 'padaria 12');

  const question = await ctx.harness.say(USERS.ana, 'desconectar banco');

  assert.match(question, /Desconectar \*Nubank\*\?/);
  assert.match(question, /continuam no seu histórico/);
  assert.match(await ctx.harness.say(USERS.ana, 'não'), /cancelado/);
  assert.ok(ctx.harness.userValue(USERS.ana, 'bancos/itens/item-ana-0001'));

  await ctx.harness.say(USERS.ana, 'desconectar banco');
  assert.match(await ctx.harness.say(USERS.ana, 'sim'), /Nubank desconectado ✅/);
  assert.deepEqual(ctx.pluggy.state.deleted, ['item-ana-0001']);
  assert.equal(ctx.harness.firebase.getValue('pluggyItems/item-ana-0001'), undefined);
  assert.equal(ctx.harness.userValue(USERS.ana, 'bancos/contas'), undefined);
  assert.equal(ctx.harness.userValue(USERS.ana, 'bancos/consentimento'), undefined);
  assert.equal(expenses(ctx.harness).length, 2, 'histórico mantido');
  assert.match(await ctx.harness.say(USERS.ana, 'saldo bancário'), /ainda não tem banco conectado/);

  // Conectar de novo (o Pluggy gera ids novos) não duplica o que já estava importado.
  const again = {
    accounts: [checkingAccount([
      tx({ amount: -30, date: '2026-09-20T00:00:00.000Z', description: 'PADARIA REAL' }),
      tx({ amount: 200, date: '2026-09-21T00:00:00.000Z', description: 'PIX RECEBIDO MARIA', type: 'CREDIT' }),
    ], { id: 'acc-bank-0002' })],
    id: 'item-ana-0002',
  };

  await connect(ctx, again);
  assert.equal(expenses(ctx.harness).length, 2);
  assert.equal(incomes(ctx.harness).length, 1);

  await ctx.harness.say(USERS.ana, 'desconectar banco e apagar lançamentos');

  const reply = await ctx.harness.say(USERS.ana, 'sim');

  assert.match(reply, /lançamento\(s\) importado\(s\) do banco também foram apagados/);
  assert.deepEqual(expenses(ctx.harness).map((expense) => expense.desc), ['padaria'], 'o que a pessoa digitou fica');
});

test('banco: falha ao apagar no Pluggy fica pendente e é refeita depois', async () => {
  const ctx = setup();

  await connect(ctx, { accounts: [checkingAccount([])], id: 'item-ana-0001' });
  await connect(ctx, { accounts: [checkingAccount([], { id: 'acc-bank-0002' })], connector: 'Itaú', id: 'item-ana-0002' });

  assert.match(await ctx.harness.say(USERS.ana, 'desconectar banco'), /Qual conexão\?[\s\S]*1\. Nubank[\s\S]*2\. Itaú/);
  ctx.pluggy.state.failDelete = true;
  await ctx.harness.say(USERS.ana, 'desconectar banco itaú');
  assert.match(await ctx.harness.say(USERS.ana, 'sim'), /Itaú desconectado/);
  assert.ok(ctx.harness.firebase.getValue('pluggyPendingDeletes/item-ana-0002'));
  assert.equal(ctx.harness.userValue(USERS.ana, 'bancos/itens/item-ana-0002'), undefined, 'os dados locais saem na hora');
  assert.ok(ctx.harness.userValue(USERS.ana, 'bancos/itens/item-ana-0001'), 'a outra conexão continua');

  ctx.pluggy.state.failDelete = false;
  assert.equal((await ctx.bank.runMaintenance()).deleted, 1);
  assert.deepEqual(ctx.pluggy.state.deleted, ['item-ana-0002']);
  assert.equal(ctx.harness.firebase.getValue('pluggyPendingDeletes/item-ana-0002'), undefined);
});

test('banco: apagar meus dados encerra as conexões no Pluggy e limpa os índices', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;

  await connect(ctx, { accounts: [checkingAccount([tx({ amount: -30, description: 'PADARIA REAL' })])], id: 'item-ana-0001' });
  await requestLink(ctx);

  const view = await ctx.harness.say(USERS.ana, 'meus dados');

  assert.match(view, /Bancos conectados: 1 · Contas: 1 · Investimentos: 0 · Lançamentos importados: 1/);
  assert.match(await ctx.harness.say(USERS.ana, 'exportar meus dados'), /"bancos"/);
  assert.match(await ctx.harness.say(USERS.ana, 'apagar meus dados'), /conexões bancárias/);
  await ctx.harness.say(USERS.ana, 'APAGAR MEUS DADOS 111111');

  assert.deepEqual(ctx.pluggy.state.deleted, ['item-ana-0001']);
  assert.equal(ctx.harness.userValue(USERS.ana), undefined);
  assert.equal(ctx.harness.firebase.getValue('pluggyItems/item-ana-0001'), undefined);
  assert.deepEqual(Object.keys(ctx.harness.firebase.getValue('bankLinks') || {}), []);
});

test('banco: rotina periódica sincroniza só o que venceu e limpa links antigos', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;

  await connect(ctx, { accounts: [checkingAccount([])], id: 'item-ana-0001' });
  await requestLink(ctx);
  ctx.pluggy.state.calls.length = 0;

  assert.deepEqual(await ctx.bank.runMaintenance(), { deleted: 0, failed: 0, links: 0, notices: 0, synced: 0 });
  assert.deepEqual(ctx.pluggy.state.calls, [], 'conexão recém-sincronizada não é consultada de novo');

  ctx.pluggy.state.transactions.get('acc-bank-0001').push(tx({ amount: -42, date: '2026-09-25T00:00:00.000Z', description: 'FARMACIA SAO JOAO' }));
  ctx.harness.clock.now = new Date('2026-09-25T21:30:00.000Z');

  assert.deepEqual(await ctx.bank.runMaintenance(), { deleted: 0, failed: 0, links: 1, notices: 0, synced: 1 });
  assert.deepEqual(expenses(ctx.harness).map((expense) => [expense.desc, expense.cat]), [['FARMACIA SAO JOAO', 'Saúde']]);
  assert.deepEqual(ctx.harness.takeSent(), [], 'gasto comum importado não gera mensagem');

  // Pluggy fora do ar: conta como falha e tenta de novo só no próximo ciclo.
  ctx.pluggy.state.failItems = true;
  ctx.harness.clock.now = new Date('2026-09-26T04:00:00.000Z');
  assert.equal((await ctx.bank.runMaintenance()).failed, 1);
  assert.equal((await ctx.bank.runMaintenance()).failed, 0);
});

test('banco: importação desligada mostra saldos sem criar gastos', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;

  assert.match(await ctx.harness.say(USERS.ana, 'parar de importar'), /Importação desligada/);

  const summary = await connect(ctx, {
    accounts: [checkingAccount([tx({ amount: -30, description: 'PADARIA REAL' })])],
    id: 'item-ana-0001',
  });

  assert.match(summary, /importação de lançamentos está desligada/);
  assert.deepEqual(expenses(ctx.harness), []);
  assert.match(await ctx.harness.say(USERS.ana, 'saldo bancário'), /R\$ 2\.345,67/);
  assert.match(await ctx.harness.say(USERS.ana, 'meus bancos'), /Importação de lançamentos: desligada/);

  assert.match(await ctx.harness.say(USERS.ana, 'importar lançamentos'), /Importação ligada/);
  ctx.harness.clock.now = new Date('2026-09-25T15:05:00.000Z');
  await ctx.harness.say(USERS.ana, 'sincronizar banco');
  assert.equal(expenses(ctx.harness).length, 1);
});

test('banco: extrato, cartões, investimentos e isolamento entre pessoas', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;

  await connect(ctx, {
    accounts: [
      checkingAccount([
        tx({ amount: -320.4, date: '2026-09-12T00:00:00.000Z', description: 'ASSAI ATACADISTA' }),
        tx({ amount: 200, date: '2026-09-21T00:00:00.000Z', description: 'PIX RECEBIDO MARIA', type: 'CREDIT' }),
      ]),
      cardAccount([tx({ amount: 45.9, date: '2026-09-19T00:00:00.000Z', description: 'IFOOD *RESTAURANTE' })]),
    ],
    id: 'item-ana-0001',
    investments: [
      { balance: 5000, dueDate: '2027-12-01T00:00:00.000Z', id: 'inv-0001', name: 'CDB Banco X', rate: 110, rateType: 'CDI', type: 'FIXED_INCOME' },
      { balance: 2000, id: 'inv-0002', name: 'Fundo Multimercado', type: 'MUTUAL_FUND' },
      { balance: 0, id: 'inv-0003', name: 'Zerado', type: 'FIXED_INCOME' },
    ],
  });

  const statement = await ctx.harness.say(USERS.ana, 'extrato bancário');
  const cards = await ctx.harness.say(USERS.ana, 'minha fatura');
  const investments = await ctx.harness.say(USERS.ana, 'meus investimentos');
  const xray = await ctx.harness.say(USERS.ana, 'raio-x');

  assert.match(statement, /21\/09 \+ R\$ 200,00 pix recebido maria/);
  assert.match(statement, /19\/09 − R\$ 45,90 IFOOD \*RESTAURANTE \(Alimentação\)/);
  assert.match(cards, /Fatura atual: R\$ 890,00/);
  assert.match(cards, /Limite: R\$ 5\.000,00 · disponível R\$ 4\.110,00/);
  assert.match(cards, /fecha 03\/10 · vence 10\/10/);
  assert.match(cards, /rotativo/);
  assert.match(investments, /Total: \*R\$ 7\.000,00\*/);
  assert.match(investments, /\*Renda fixa\*: R\$ 5\.000,00 \(71%\)/);
  assert.match(investments, /CDB Banco X: R\$ 5\.000,00 · 110% CDI · vence 01\/12\/2027/);
  assert.doesNotMatch(investments, /Zerado/);
  assert.match(xray, /Mercado R\$ 320,40 · Delivery R\$ 45,90/, 'o raio-x usa os lançamentos do banco');
  assert.match(xray, /Assaí R\$ 320,40/);

  // Carlos não enxerga nada da Ana.
  for (const command of ['meus bancos', 'saldo bancário', 'extrato bancário', 'meus investimentos', 'minha fatura', 'sincronizar banco', 'desconectar banco']) {
    assert.match(await ctx.harness.say(USERS.carlos, command), /ainda não tem banco conectado/, command);
  }

  assert.equal(expenses(ctx.harness, USERS.carlos).length, 0);
});

test('banco: sem credenciais avisa que não está disponível; com a flag desligada nada muda', async () => {
  const offline = setup({ pluggyOptions: { configured: false } });

  assert.match(await offline.harness.say(USERS.ana, 'conectar banco'), /ainda não está disponível/);
  assert.match(await offline.harness.say(USERS.ana, 'meus bancos'), /ainda não está disponível/);
  assert.deepEqual(await offline.bank.connectToken('x'.repeat(43)), { error: 'indisponivel', status: 503 });
  assert.deepEqual(await offline.bank.runMaintenance(), { skipped: true });

  const disabled = setup({ features: { ...ALL_FEATURES, bankSync: false } });

  assert.equal(disabled.bank, null);
  assert.doesNotMatch(await disabled.harness.say(USERS.ana, 'conectar banco'), /Open Finance|link/);
  assert.match(await disabled.harness.say(USERS.ana, 'mercado 80'), /registrado/);
  assert.deepEqual(disabled.pluggy.state.calls, []);
});

test('banco: conexão entra pelo webhook se a página não avisar, sem resumo repetido', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;
  const token = await requestLink(ctx);

  ctx.pluggy.addItem({
    accounts: [checkingAccount([tx({ amount: -30, description: 'PADARIA REAL' })])],
    clientUserId: opaqueUserId(USERS.ana.tag, SECRET),
    id: 'item-ana-0001',
  });

  // A pessoa fechou a aba: só o webhook chega.
  assert.deepEqual(await ctx.bank.handleWebhook({ event: 'item/created', eventId: 'ev-1', itemId: 'item-ana-0001' }), { state: 'ok' });

  const sent = ctx.harness.takeSent();

  assert.equal(sent.length, 1);
  assert.equal(sent[0].phone, USERS.ana.phone);
  assert.match(sent[0].message, /Nubank conectado[\s\S]*1 gasto\(s\) \(R\$ 30,00\)/);
  assert.equal(ctx.harness.firebase.getValue('pluggyItems/item-ana-0001/tag'), USERS.ana.tag);

  // Se a página avisar depois, o link é consumido e nada é enviado de novo.
  assert.equal((await ctx.bank.registerItem(token, 'item-ana-0001')).ok, true);
  await ctx.bank.syncAndNotify(USERS.ana.tag, 'item-ana-0001', { direct: true });
  assert.deepEqual(ctx.harness.takeSent(), []);
  assert.equal(expenses(ctx.harness).length, 1);
});

test('banco: webhook não registra conexão de quem não pediu, não aceitou ou mandou desconectar', async () => {
  const ctx = setup();
  const item = (id, tag) => ctx.pluggy.addItem({ accounts: [checkingAccount()], clientUserId: tag ? opaqueUserId(tag, SECRET) : null, id });
  const created = (id) => ctx.bank.handleWebhook({ event: 'item/created', itemId: id });

  // Bia nunca pediu link.
  item('item-bia-00001', USERS.bia.tag);
  assert.deepEqual(await created('item-bia-00001'), { ignored: true });

  // Conexão sem dono ou com identificador que não é do bot.
  item('item-sem-dono', null);
  ctx.pluggy.addItem({ accounts: [checkingAccount()], clientUserId: 'outro-sistema', id: 'item-estranho' });
  assert.deepEqual(await created('item-sem-dono'), { ignored: true });
  assert.deepEqual(await created('item-estranho'), { ignored: true });

  // Carlos viu o aviso mas não respondeu "sim": sem consentimento, sem registro.
  await ctx.harness.say(USERS.carlos, 'conectar banco');
  item('item-carlos-01', USERS.carlos.tag);
  assert.deepEqual(await created('item-carlos-01'), { ignored: true });

  // Ana pediu o link, mas a janela já passou.
  await requestLink(ctx);
  item('item-ana-0001', USERS.ana.tag);
  ctx.harness.clock.now = new Date('2026-09-25T16:21:00.000Z');
  assert.deepEqual(await created('item-ana-0001'), { ignored: true });

  // Dentro da janela, outros eventos que não indicam conexão nova são ignorados.
  await requestLink(ctx);
  assert.deepEqual(await ctx.bank.handleWebhook({ event: 'transactions/created', itemId: 'item-ana-0001' }), { ignored: true });
  assert.deepEqual(await ctx.bank.handleWebhook({ event: 'item/deleted', itemId: 'item-ana-0001' }), { ignored: true });

  // Conexão com exclusão pendente não volta sozinha.
  ctx.harness.firebase.data.pluggyPendingDeletes = { 'item-ana-0001': { criadoEm: '2026-09-25T16:00:00.000Z' } };
  assert.deepEqual(await created('item-ana-0001'), { ignored: true });

  assert.equal(ctx.harness.firebase.getValue('pluggyItems'), undefined);
  assert.deepEqual(ctx.harness.takeSent(), []);
});

test('banco: webhook e página ao mesmo tempo geram um único resumo', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;
  const token = await requestLink(ctx);

  ctx.pluggy.addItem({
    accounts: [checkingAccount([tx({ amount: -30, description: 'PADARIA REAL' })])],
    clientUserId: opaqueUserId(USERS.ana.tag, SECRET),
    id: 'item-ana-0001',
  });
  await ctx.bank.registerItem(token, 'item-ana-0001');

  const results = await Promise.all([
    ctx.bank.syncAndNotify(USERS.ana.tag, 'item-ana-0001', { direct: true }),
    ctx.bank.handleWebhook({ event: 'item/updated', eventId: 'ev-1', itemId: 'item-ana-0001' }),
    ctx.bank.handleWebhook({ event: 'transactions/created', eventId: 'ev-2', itemId: 'item-ana-0001' }),
  ]);
  const sent = ctx.harness.takeSent();

  assert.deepEqual(results.map((result) => result.state), ['ok', 'ok', 'ok']);
  assert.equal(sent.length, 1);
  assert.match(sent[0].message, /Nubank conectado[\s\S]*1 gasto\(s\) \(R\$ 30,00\)/);
  assert.equal(expenses(ctx.harness).length, 1);
});

test('banco: dados que chegam depois da conexão são avisados na hora, mesmo de noite', async () => {
  const ctx = setup();
  const tx = ctx.pluggy.transaction;

  // 23h10 em São Paulo.
  ctx.harness.clock.now = new Date('2026-09-26T02:10:00.000Z');

  const token = await requestLink(ctx);

  ctx.pluggy.addItem({
    accounts: [checkingAccount([tx({ amount: -30, date: '2026-09-25T00:00:00.000Z', description: 'PADARIA REAL' })])],
    clientUserId: opaqueUserId(USERS.ana.tag, SECRET),
    id: 'item-ana-0001',
    status: 'UPDATING',
  });
  await ctx.bank.registerItem(token, 'item-ana-0001');
  assert.equal((await ctx.bank.syncAndNotify(USERS.ana.tag, 'item-ana-0001', { direct: true })).state, 'waiting');
  assert.match(ctx.harness.takeSent()[0].message, /Conexão com Nubank criada ✅ O banco ainda está enviando os dados/);
  assert.match(await ctx.harness.say(USERS.ana, 'meus bancos'), /Nubank — ⏳ atualizando/);

  ctx.pluggy.state.items.get('item-ana-0001').status = 'UPDATED';
  ctx.harness.clock.now = new Date('2026-09-26T02:14:00.000Z');
  await ctx.bank.handleWebhook({ event: 'item/updated', eventId: 'ev-1', itemId: 'item-ana-0001' });

  assert.match(ctx.harness.takeSent()[0].message, /Nubank conectado/);
  assert.equal(ctx.harness.firebase.getValue(`bankNotices/${USERS.ana.tag}`), undefined, 'nada ficou na fila');
});

test('banco: desconectar com a Pluggy fora do ar não diz que encerrou por lá', async () => {
  const ctx = setup();

  await connect(ctx, { accounts: [checkingAccount([])], id: 'item-ana-0001' });
  ctx.pluggy.state.failDelete = true;
  await ctx.harness.say(USERS.ana, 'desconectar banco');

  const reply = await ctx.harness.say(USERS.ana, 'sim');

  assert.match(reply, /Nubank desconectado ✅/);
  assert.match(reply, /ficou na fila/);
  assert.doesNotMatch(reply, /foi encerrada na Pluggy/);
});

test('banco: link aberto dentro do prazo ganha tempo limitado para concluir no banco', async () => {
  const ctx = setup();
  const token = await requestLink(ctx);

  ctx.pluggy.addItem({ accounts: [checkingAccount()], clientUserId: opaqueUserId(USERS.ana.tag, SECRET), id: 'item-ana-0001' });

  // Aberto aos 19 minutos: vale mais 30.
  ctx.harness.clock.now = new Date('2026-09-25T15:19:00.000Z');
  assert.equal((await ctx.bank.connectToken(token)).accessToken, 'connect-token-1');

  // Reabrir a página não empurra o prazo além do teto (20 + 30 minutos desde a criação).
  ctx.harness.clock.now = new Date('2026-09-25T15:45:00.000Z');
  assert.equal((await ctx.bank.connectToken(token)).accessToken, 'connect-token-2');
  ctx.harness.clock.now = new Date('2026-09-25T15:50:30.000Z');
  assert.deepEqual(await ctx.bank.registerItem(token, 'item-ana-0001'), { error: 'link_invalido', status: 410 });

  // Dentro do tempo extra o registro funciona.
  const second = await requestLink(ctx);

  ctx.harness.clock.now = new Date('2026-09-25T16:05:00.000Z');
  await ctx.bank.connectToken(second);
  ctx.harness.clock.now = new Date('2026-09-25T16:30:00.000Z');
  assert.equal((await ctx.bank.registerItem(second, 'item-ana-0001')).ok, true);
});
