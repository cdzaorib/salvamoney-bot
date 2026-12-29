'use strict';

// Pluggy simulado para os testes: mesma interface do cliente real, dados em memória.
function createFakePluggy({ configured = true } = {}) {
  const state = {
    accounts: new Map(),
    calls: [],
    connectTokens: [],
    deleted: [],
    failDelete: false,
    failItems: false,
    investments: new Map(),
    items: new Map(),
    refreshed: [],
    transactions: new Map(),
  };

  function fail(code) {
    const error = new Error(`pluggy_${code}`);

    error.code = code;

    return error;
  }

  const client = {
    async createConnectToken(options = {}) {
      state.calls.push('createConnectToken');
      state.connectTokens.push(options);

      return `connect-token-${state.connectTokens.length}`;
    },
    async deleteItem(itemId) {
      state.calls.push('deleteItem');

      if (state.failDelete) {
        throw fail('unavailable');
      }

      state.deleted.push(itemId);
      state.items.delete(itemId);
    },
    async getItem(itemId) {
      state.calls.push('getItem');

      if (state.failItems) {
        throw fail('unavailable');
      }

      if (!state.items.has(itemId)) {
        throw fail('not_found');
      }

      return state.items.get(itemId);
    },
    isConfigured() {
      return configured;
    },
    async listAccounts(itemId) {
      state.calls.push('listAccounts');

      return state.accounts.get(itemId) || [];
    },
    async listInvestments(itemId) {
      state.calls.push('listInvestments');

      return state.investments.get(itemId) || [];
    },
    async listTransactions(accountId, { from, to } = {}) {
      state.calls.push('listTransactions');

      return (state.transactions.get(accountId) || []).filter((transaction) => {
        const day = String(transaction.date).slice(0, 10);

        return (!from || day >= from) && (!to || day <= to);
      });
    },
    async refreshItem(itemId) {
      state.calls.push('refreshItem');
      state.refreshed.push(itemId);
    },
  };

  // Monta uma conexão completa. Cada conta pode trazer a lista de transações.
  function addItem({ accounts = [], clientUserId, connector = 'Nubank', id, investments = [], status = 'UPDATED' }) {
    state.items.set(id, {
      clientUserId,
      connector: { id: 201, name: connector },
      id,
      lastUpdatedAt: '2026-09-25T14:00:00.000Z',
      status,
    });
    state.accounts.set(id, accounts.map(({ transactions: _transactions, ...account }) => ({ ...account, itemId: id })));
    accounts.forEach((account) => state.transactions.set(account.id, account.transactions || []));
    state.investments.set(id, investments);
  }

  let counter = 0;

  function transaction(fields) {
    counter += 1;

    return {
      amount: 0,
      date: '2026-09-20T00:00:00.000Z',
      description: 'Lançamento',
      id: `tx-${String(counter).padStart(4, '0')}`,
      status: 'POSTED',
      type: 'DEBIT',
      ...fields,
    };
  }

  return {
    addItem,
    client,
    state,
    transaction,
  };
}

module.exports = {
  createFakePluggy,
};
