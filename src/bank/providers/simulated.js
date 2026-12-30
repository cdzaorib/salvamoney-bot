'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { addDaysIso, addMonthsIso } = require('../../bot/card-cycle');
const { SIMULATED_PROVIDER } = require('./select');

// Um banco de mentira, para desenvolver e demonstrar sem conta de verdade. Os números não existem:
// todo retrato sai marcado com `simulated: true`, e o bot avisa em cada resposta. Em produção este
// provedor não pode ser escolhido (ver providers/index.js).
const ID = /^sim-[0-9a-f]{24}$/;
const HOLDER = { document: '', name: 'Pessoa de Demonstração' };
// Toda descrição começa com DEMO: a marca acompanha a linha aonde ela for (lançamento, resumo, exportação).
const PURCHASES = [
  ['DEMO MERCADO BOM PRECO', 'Groceries', 4200, 18900], ['DEMO PADARIA DO BAIRRO', 'Eating out', 900, 3800], ['DEMO POSTO ESTRADA', 'Gas stations', 8000, 22000],
  ['DEMO FARMACIA SAUDE', 'Pharmacy', 1500, 9500], ['DEMO RESTAURANTE SABOR', 'Eating out', 2800, 9800], ['DEMO APP DE TRANSPORTE', 'Taxi and ride-hailing', 1100, 4600],
  ['DEMO LIVRARIA CENTRAL', 'Bookstore', 3000, 12000], ['DEMO PET SHOP AMIGO', 'Pet supplies and vet', 4000, 16000],
];
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Um número entre 0 e 1 que depende só das entradas: o mesmo dia mostra sempre as mesmas compras.
const chance = (...parts) => parseInt(hash(parts).slice(0, 8), 16) / 0xffffffff;
const between = (min, max, ...parts) => Math.round((min + chance(...parts) * (max - min)) / 10) * 10;

function daysOf(from, to) {
  const days = [];

  for (let day = from; day <= to && days.length < 400; day = addDaysIso(day, 1)) {
    days.push(day);
  }

  return days;
}

function createSimulatedProvider({ now = () => new Date() } = {}) {
  // Só na memória: é o que liga o pedido de conexão à pessoa que pediu, por alguns minutos.
  const started = new Map();

  function rowsOf(id, { from, to }) {
    const bank = `sim-conta-${id.slice(4, 12)}`;
    const card = `sim-cartao-${id.slice(4, 12)}`;
    const row = (fields) => ({
      category: '', counterpart: null, holder: HOLDER, open: false, operation: '', otherCredit: '', parcela: null, transfer: false, ...fields,
      key: hash([id, fields.date, fields.description, fields.cents]).slice(0, 24),
    });

    return daysOf(from, to).flatMap((date) => {
      const day = Number(date.slice(8));
      const rows = [];

      if (day === 5) {
        rows.push(row({ account: bank, category: 'Salary', cents: 420000, date, description: 'DEMO SALARIO EMPRESA', flow: 'entrada', kind: 'BANK', operation: 'FOLHA_PAGAMENTO' }));
      }

      if (day === 10) {
        rows.push(row({ account: bank, category: 'Rent', cents: 135000, date, description: 'DEMO ALUGUEL IMOBILIARIA', flow: 'saida', kind: 'BANK', operation: 'BOLETO' }));
      }

      PURCHASES.forEach(([description, category, min, max], index) => {
        if (chance(id, date, index) < 0.16) {
          const onCard = chance(id, date, index, 'cartao') < 0.6;

          rows.push(row({
            account: onCard ? card : bank, category, cents: between(min, max, id, date, index, 'valor'), date, description, flow: 'saida', kind: onCard ? 'CREDIT' : 'BANK',
            operation: onCard ? '' : 'CARTAO',
          }));
        }
      });

      return rows;
    });
  }

  return {
    capabilities: { connect: 'instant', payments: false, read: true, simulated: true, webhooks: false },
    async closeConnection(id) {
      started.delete(id);
    },
    connectionOf: (ids) => ({ itemIds: ids }),
    async describeConnection(id) {
      const pending = started.get(id);

      return pending && pending.expiresAt > now().getTime() ? { clientRef: pending.clientRef, id, institution: 'Banco de Demonstração' } : null;
    },
    async fetchSnapshot(connection, { from, to }) {
      const ids = (connection.itemIds || []).filter((id) => ID.test(id));
      const today = to;
      const accounts = ids.flatMap((id) => {
        const month = today.slice(0, 7);
        const closing = `${month}-25`;

        return [
          { balanceCents: 250000 + between(0, 180000, id, 'saldo'), closingDate: null, dueDate: null, holder: HOLDER, id: `${id}-conta`, key: `sim-conta-${id.slice(4, 12)}`, kind: 'BANK', name: 'Conta de demonstração', savings: false },
          {
            balanceCents: null, closingDate: closing >= today ? closing : addMonthsIso(closing, 1), dueDate: addDaysIso(closing >= today ? closing : addMonthsIso(closing, 1), 8), holder: HOLDER,
            id: `${id}-cartao`, key: `sim-cartao-${id.slice(4, 12)}`, kind: 'CREDIT', name: 'Cartão de demonstração', savings: false,
          },
        ];
      });

      return {
        accounts,
        available: ids.length > 0,
        bills: [],
        from,
        missingValue: 0,
        partial: false,
        problems: [],
        rows: ids.flatMap((id) => rowsOf(id, { from, to })).sort((a, b) => a.date.localeCompare(b.date)),
        simulated: true,
        syncedAt: now().toISOString(),
        to,
      };
    },
    isConnectionId: (value) => typeof value === 'string' && ID.test(value),
    isReady: true,
    label: 'demonstração',
    name: SIMULATED_PROVIDER,
    async startConnection({ clientRef, connectionId: renewing = null }) {
      // Reconectar não cria outro banco: a mesma conexão é confirmada de novo.
      const connectionId = ID.test(renewing || '') ? renewing : `sim-${randomBytes(12).toString('hex')}`;

      for (const [id, { expiresAt }] of started) {
        if (expiresAt <= now().getTime() || started.size > 500) {
          started.delete(id);
        }
      }

      started.set(connectionId, { clientRef: String(clientRef || ''), expiresAt: now().getTime() + 30 * 60 * 1000 });

      return { connectionId, mode: 'instant' };
    },
  };
}

module.exports = { createSimulatedProvider };
