'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { reviewBankRows } = require('../src/bot/bank-reconciliation');
const { createPersonalPluggyService } = require('../src/bot/personal-pluggy-service');

const date = '2027-01-03';
const card = (description, cents) => ({ date, kind: 'CREDIT', description, cents });
const bank = (description, cents) => ({ date, kind: 'BANK', description, cents });

test('revisão distingue correspondência única, pagamentos, transferências e duplicatas ambíguas', () => {
  const recent = [
    card('Merceária', 1000),
    bank('Pagamento de fatura Nubank', 1000),
    bank('Transferência entre contas próprias', 5000),
    card('Posto', 9000),
    bank('Pix para Posto São José', 9000),
    card('Livraria', 3500),
  ];
  const expenses = [{ date, value: 10, desc: 'Mercearia (1/1x)' }, { date, value: 90, desc: 'Posto' }];
  const review = reviewBankRows(recent, expenses);
  assert.deepEqual(review, {
    ambiguous: [recent[3], recent[4]], billPayments: 1, matched: 1,
    ownTransfers: 1, unlinked: [recent[5]],
  });
});

test('fechamento consulta sete dias, cruza dois meses e usa apenas os lançamentos do titular', async () => {
  const phone = '5521999999999';
  const session = { group: 'SALVAMONEY', user: '123456' };
  const months = [];
  const service = createPersonalPluggyService({
    env: { PLUGGY_PERSONAL_CONNECTIONS: JSON.stringify({
      [phone]: { tag: '123456', clientId: 'example-id', clientSecret: 'example-secret', itemId: 'demo' },
    }) },
    now: () => new Date(date + 'T15:00:00Z'),
    listExpenses: async ({ date, group, user }) => {
      months.push(date.toISOString().slice(0, 7));
      assert.equal(group, session.group);
      assert.equal(user, session.user);
      return date.getUTCFullYear() === 2026 ? [{ date: '2026-12-30', desc: 'Farmácia', value: 10 }] : [];
    },
    fetchImpl: async (url) => {
      const request = new URL(url);
      const responses = {
        '/auth': { apiKey: 'example-token' },
        '/items/demo': { id: 'demo', status: 'UPDATED' },
        '/accounts': { results: [{ itemId: 'demo', id: 'card', type: 'CREDIT', subtype: 'CREDIT_CARD' }] },
      };
      if (request.pathname === '/v2/transactions') {
        assert.equal(request.searchParams.get('dateFrom'), '2026-12-28');
        return { ok: true, json: async () => ({ results: [
          { accountId: 'card', id: 'a', currencyCode: 'BRL', date: '2026-12-30', status: 'POSTED', type: 'DEBIT',
            description: 'Farmácia', amount: 10 },
          { accountId: 'card', id: 'b', currencyCode: 'BRL', date, status: 'PENDING', type: 'DEBIT',
            description: 'Pendente', amount: 10 },
        ] }) };
      }
      return { ok: true, json: async () => responses[request.pathname] };
    },
  });
  assert.match(await service.process(session, '5521888888888', 'fechamento financeiro'), /Nenhuma conexão/);
  assert.equal(months.length, 0);
  const reply = await service.process(session, phone, 'fechamento financeiro');
  assert.match(reply, /Coincidência única com o SalvaMoney: 1. Possíveis duplicatas: 0. Sem correspondência: 0./);
  assert.deepEqual(months, ['2026-12', '2027-01']);
});
