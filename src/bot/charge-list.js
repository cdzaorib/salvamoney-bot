'use strict';

const { ESTADOS, estadoDe, isOpen } = require('./charge-state');

// O nome da cobrança como aparece nas listas e nos avisos: "Sofá (2/3)".
function chargeTitle(charge) {
  const suffix = Number(charge?.parcelaTotal) > 1 ? ` (${charge.parcelaNum}/${charge.parcelaTotal})` : '';

  return `${charge?.descricao || 'Cobrança'}${suffix}`;
}

// As parcelas de uma divisão nascem no mesmo instante e só o fim do código muda (…_1, …_2, …_10).
// Comparar os números como números mantém a 2/12 antes da 10/12.
function byCreation(a, b) {
  return String(a.createdAt || '').localeCompare(String(b.createdAt || '')) ||
    String(a.id || '').localeCompare(String(b.id || ''), 'en', { numeric: true });
}

// A lista numerada que a pessoa vê em "cobranças": primeiro o que ela paga, depois o que recebe e,
// por último, o que ainda espera a fatura fechar. Os comandos usam esse mesmo número.
function numberOpen({ received = [], sent = [] }, day) {
  const entries = [
    ...[...received].sort(byCreation).filter((charge) => isOpen(charge, day)).map((charge) => ({ charge, role: 'devedor' })),
    ...[...sent].sort(byCreation).filter((charge) => isOpen(charge, day)).map((charge) => ({ charge, role: 'credor' })),
  ].map((entry) => ({ ...entry, estado: estadoDe(entry.charge, day) }));
  const isWaiting = ({ estado }) => estado === ESTADOS.AGUARDANDO_FECHAMENTO;

  return [
    ...entries.filter((entry) => !isWaiting(entry) && entry.role === 'devedor'),
    ...entries.filter((entry) => !isWaiting(entry) && entry.role === 'credor'),
    ...entries.filter(isWaiting),
  ].map((entry, index) => ({ ...entry, index: index + 1 }));
}

// As cobranças de um nó do banco, com o código de cada uma.
function chargesIn(node) {
  return Object.entries(node || {})
    .filter(([, charge]) => charge && typeof charge === 'object')
    .map(([id, charge]) => ({ ...charge, id: charge.id || id }));
}

module.exports = {
  byCreation,
  chargeTitle,
  chargesIn,
  numberOpen,
};
