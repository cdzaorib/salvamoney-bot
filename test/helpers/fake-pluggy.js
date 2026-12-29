'use strict';

const connection = { clientId: 'cliente-exemplo', clientSecret: 'segredo-exemplo', itemIds: ['item'] };
const account = (fields) => ({ currencyCode: 'BRL', itemId: 'item', name: 'Conta', number: '1', owner: 'Ana Lima', ...fields });
const CARD = account({ id: 'card', name: 'Nubank', number: '9876', subtype: 'CREDIT_CARD', type: 'CREDIT' });
const BANK = account({ balance: 1250.5, id: 'bank', subtype: 'CHECKING_ACCOUNT', type: 'BANK' });

const movement = (id, fields = {}) => ({
  accountId: 'card', amount: 10, currencyCode: 'BRL', date: '2026-12-10T00:00:00.000Z', description: `Loja ${id}`, id,
  status: 'POSTED', type: 'DEBIT', ...fields,
});
const onCard = (id, description, amount, date, fields = {}) => movement(id, { amount, date: `${date}T00:00:00.000Z`, description, ...fields });
// No Pluggy, a saída da conta é negativa e a compra no cartão é positiva.
const fromBank = (id, description, amount, date, fields = {}) => onCard(id, description, amount, date, {
  accountId: 'bank', type: amount < 0 ? 'DEBIT' : 'CREDIT', ...fields,
});
const installment = (num, total, purchaseDate) => ({
  creditCardMetadata: { installmentNumber: num, totalInstallments: total, ...(purchaseDate ? { purchaseDate } : {}) },
});

// Servidor de mentira com o formato oficial das respostas. `world` pode mudar durante o teste.
function fakePluggy(world = {}) {
  const calls = [];

  return {
    calls,
    fetchImpl: async (url, options = {}) => {
      const { accounts = [CARD], bills = [], fail = () => false, item = {}, items = {}, pages = [[]] } = world;
      const { pathname, searchParams } = new URL(url);

      calls.push({ body: options.body ? JSON.parse(options.body) : null, headers: options.headers, method: options.method, pathname, query: Object.fromEntries(searchParams) });

      if (fail(pathname, searchParams)) {
        return { ok: false };
      }

      // As conexões criadas pelo link, uma por banco.
      const linkedId = pathname.match(/^\/items\/(.+)$/)?.[1];

      if (options.method === 'DELETE') {
        delete items[linkedId];

        return { json: async () => ({}), ok: true };
      }

      if (items[linkedId]) {
        return { json: async () => ({ id: linkedId, lastUpdatedAt: '2026-12-22T08:00:00.000Z', status: 'UPDATED', ...items[linkedId] }), ok: true };
      }

      const page = Number(searchParams.get('after') || 0);
      const mine = (pages[page] || []).filter((entry) => entry.accountId === searchParams.get('accountId'));
      const responses = {
        '/accounts': { results: accounts },
        '/auth': { apiKey: 'chave-temporaria' },
        '/connect_token': { accessToken: 'autorizacao-da-tela' },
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

// Variável de ambiente com a conexão de um usuário dos testes.
function connectedEnv(user, extra = {}) {
  return { PLUGGY_PERSONAL_CONNECTIONS: JSON.stringify({ [user.phone]: { ...connection, tag: user.tag, ...extra } }) };
}

module.exports = {
  BANK,
  CARD,
  account,
  connectedEnv,
  connection,
  fakePluggy,
  fromBank,
  installment,
  movement,
  onCard,
};
