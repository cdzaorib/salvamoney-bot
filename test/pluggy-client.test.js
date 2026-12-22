'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createPluggyClient } = require('../src/bank/pluggy-client');

const NOW = new Date('2026-12-22T15:00:00.000Z');
const PERIOD = { from: '2026-11-01', to: '2026-12-22' };
const connection = { clientId: 'cliente-exemplo', clientSecret: 'segredo-exemplo', itemIds: ['item'] };
const account = (fields) => ({ currencyCode: 'BRL', itemId: 'item', name: 'Conta', number: '1', owner: 'Ana Lima', ...fields });
const CARD = account({ id: 'card', name: 'Nubank', number: '9876', subtype: 'CREDIT_CARD', type: 'CREDIT' });
const BANK = account({ balance: 1250.5, id: 'bank', subtype: 'CHECKING_ACCOUNT', type: 'BANK' });
const movement = (id, fields = {}) => ({
  accountId: 'card', amount: 10, currencyCode: 'BRL', date: '2026-12-10T00:00:00.000Z', description: `Loja ${id}`, id,
  status: 'POSTED', type: 'DEBIT', ...fields,
});

function fakePluggy({ accounts = [CARD], bills = [], fail = () => false, item = {}, pages = [[]] } = {}) {
  const calls = [];

  return {
    calls,
    fetchImpl: async (url, options) => {
      const { pathname, searchParams } = new URL(url);

      calls.push({ headers: options.headers, method: options.method, pathname, query: Object.fromEntries(searchParams) });

      if (fail(pathname, searchParams)) {
        return { ok: false };
      }

      const page = Number(searchParams.get('after') || 0);
      const mine = (pages[page] || []).filter((entry) => entry.accountId === searchParams.get('accountId'));
      const responses = {
        '/accounts': { results: accounts },
        '/auth': { apiKey: 'chave-temporaria' },
        '/bills': { results: bills },
        '/items/item': { connector: { id: 200 }, id: 'item', lastUpdatedAt: '2026-12-22T08:00:00.000Z', status: 'UPDATED', ...item },
        '/v2/transactions': {
          next: pages[page + 1] ? `?accountId=x&after=${page + 1}` : null,
          results: mine,
        },
      };

      return { json: async () => responses[pathname], ok: true };
    },
  };
}

async function snapshot(options) {
  const fake = fakePluggy(options);
  const client = createPluggyClient({ fetchImpl: fake.fetchImpl, now: () => NOW });

  return { ...await client.fetchSnapshot(connection, PERIOD), calls: fake.calls };
}

test('traz a compra da fatura aberta e ignora o agendamento da conta', async () => {
  const { rows } = await snapshot({
    accounts: [CARD, BANK],
    pages: [[
      movement('a', { status: 'PENDING' }),
      movement('b', { accountId: 'bank', amount: -20, status: 'PENDING' }),
      movement('c', { accountId: 'bank', amount: -30 }),
    ]],
  });

  assert.deepEqual(rows.map(({ cents, flow, kind, open }) => [kind, cents, flow, open]), [
    ['CREDIT', 1000, 'saida', true],
    ['BANK', 3000, 'saida', false],
  ]);
});

test('separa crédito de débito e converte compra internacional pelo valor em reais', async () => {
  const { missingValue, rows } = await snapshot({ pages: [[
    movement('payment', { amount: -500, type: 'CREDIT' }),
    movement('usd', { amount: 10, amountInAccountCurrency: 55.4, currencyCode: 'USD' }),
    movement('unknown', { amount: 10, amountInAccountCurrency: null, currencyCode: 'USD' }),
    movement('zero', { amount: 0 }),
  ]] });

  assert.deepEqual(rows.map(({ cents, flow }) => [cents, flow]), [[50000, 'entrada'], [5540, 'saida']]);
  assert.equal(missingValue, 1);
});

test('percorre as páginas sem repetir a movimentação', async () => {
  const { partial, rows } = await snapshot({ pages: [[movement('a')], [movement('a'), movement('b')], [movement('c')]] });

  assert.equal(rows.length, 3);
  assert.equal(partial, false);
});

test('parcela datada no dia da compra vai para o mês em que é cobrada', async () => {
  const withDate = (num) => movement(`p${num}`, {
    creditCardMetadata: { installmentNumber: num, purchaseDate: '2026-09-10T00:00:00.000Z', totalInstallments: 10 },
    date: '2026-09-10T00:00:00.000Z', description: 'TV',
  });
  const noDate = (num) => movement(`q${num}`, {
    creditCardMetadata: { installmentNumber: num, totalInstallments: 3 }, date: '2026-12-05T00:00:00.000Z', description: 'SOFA',
  });
  const { calls, rows } = await snapshot({ pages: [[1, 2, 3, 4, 5].map(withDate).concat([1, 2, 3].map(noDate))] });

  assert.deepEqual(rows.map(({ date, description, parcela }) => [description, parcela.num, date]), [
    ['TV', 3, '2026-11-10'],
    ['SOFA', 1, '2026-12-05'],
    ['TV', 4, '2026-12-10'],
  ]);
  assert.equal(calls.find(({ pathname }) => pathname === '/v2/transactions').query.dateFrom, '2025-12-01');
});

test('antecipação de parcelas no mesmo dia continua na data em que foi cobrada', async () => {
  const { rows } = await snapshot({ pages: [[8, 9, 10].map((num) => movement(`p${num}`, {
    creditCardMetadata: { installmentNumber: num, totalInstallments: 10 }, description: 'TV',
  }))] });

  assert.deepEqual(rows.map(({ date }) => date), ['2026-12-10', '2026-12-10', '2026-12-10']);
});

test('Pix sem nome usa quem recebeu, e o horário vale no fuso do Brasil', async () => {
  const { rows } = await snapshot({ accounts: [BANK], pages: [[movement('pix', {
    accountId: 'bank', amount: -80, date: '2026-12-22T01:30:00.000Z', description: 'PIX ENVIADO', operationType: 'PIX',
    paymentData: { receiver: { documentNumber: { value: '123.456.789-00' }, name: 'Bruno Alves' } },
  })]] });

  assert.equal(rows[0].description, 'PIX ENVIADO - Bruno Alves');
  assert.equal(rows[0].date, '2026-12-21');
  assert.equal(rows[0].transfer, true);
});

test('lê faturas com pagamento e mantém a conciliação quando o banco não as publica', async () => {
  const bills = [{
    billClosingDate: '2026-12-03T00:00:00.000Z', dueDate: '2026-12-10T00:00:00.000Z', id: 'b',
    payments: [{ amount: 300, paymentDate: '2026-12-09T00:00:00.000Z' }], totalAmount: 812.35,
  }];
  const ok = await snapshot({ accounts: [CARD, BANK], bills });
  const missing = await snapshot({ bills, fail: (path) => path === '/bills', pages: [[movement('a')]] });

  assert.deepEqual(ok.bills.map(({ account: _, ...bill }) => bill), [{
    closingDate: '2026-12-03', dueDate: '2026-12-10', payments: [{ cents: 30000, date: '2026-12-09' }], totalCents: 81235,
  }]);
  assert.equal(ok.accounts.find(({ kind }) => kind === 'BANK').balanceCents, 125050);
  assert.equal(ok.accounts.find(({ kind }) => kind === 'CREDIT').balanceCents, null);
  assert.deepEqual([missing.bills.length, missing.rows.length, missing.available, missing.partial], [0, 1, true, false]);
});

test('autorização vencida, banco fora do ar e conta sem cartão são sinalizados', async () => {
  const expired = await snapshot({ item: { consentExpiresAt: '2026-12-01T00:00:00.000Z' } });
  const broken = await snapshot({ fail: (path) => path === '/v2/transactions' });
  const empty = await snapshot({ accounts: [] });

  assert.deepEqual([expired, broken, empty].map(({ available, partial, problems }) => [available, partial, problems[0]]), [
    [false, true, 'autorizacao'],
    [false, true, 'indisponivel'],
    [false, true, 'sem_contas'],
  ]);
  await assert.rejects(snapshot({ fail: (path) => path === '/auth' }));
});

test('a chave da conta continua a mesma depois de renovar a autorização', async () => {
  const before = await snapshot({ pages: [[movement('a')]] });
  const after = await snapshot({ accounts: [{ ...CARD, id: 'outro' }], pages: [[movement('z', { accountId: 'outro' })]] });

  assert.equal(before.rows[0].account, after.rows[0].account);
  assert.notEqual(before.rows[0].key, after.rows[0].key);
});
