'use strict';

// A escolha do provedor bancário, sem depender de mais nada: a configuração usa isto na partida.
const DEFAULT_PROVIDER = 'pluggy';
const SIMULATED_PROVIDER = 'simulado';
// O que pode ser escolhido em BANK_PROVIDER. O Banco MCP ainda não lê dados, por isso não está aqui.
const SELECTABLE = [DEFAULT_PROVIDER, SIMULATED_PROVIDER];

// O nome pedido na configuração, ou o motivo de não poder ser usado.
function resolveBankProvider(value, { nodeEnv = 'development' } = {}) {
  const name = String(value || '').trim().toLowerCase() || DEFAULT_PROVIDER;

  if (name === 'bancomcp') {
    return { error: 'BANK_PROVIDER=bancomcp ainda não pode ser usado: o adaptador do Banco MCP conecta, mas ainda não lê contas e movimentações. Ver docs/open-finance.md.' };
  }

  if (!SELECTABLE.includes(name)) {
    return { error: `BANK_PROVIDER desconhecido. Valores aceitos: ${SELECTABLE.join(', ')}.` };
  }

  // Números de mentira nunca aparecem para clientes de verdade.
  if (name === SIMULATED_PROVIDER && nodeEnv === 'production') {
    return { error: 'BANK_PROVIDER=simulado não pode ser usado em produção: os dados dele são de demonstração.' };
  }

  return { name };
}

module.exports = { DEFAULT_PROVIDER, SELECTABLE, SIMULATED_PROVIDER, resolveBankProvider };
