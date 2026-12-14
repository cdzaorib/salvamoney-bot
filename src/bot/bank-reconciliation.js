'use strict';

const { formatBrlCents } = require('./brl-cents');
const { formatDateBr, normalizedCommand } = require('./finance-utils');

function label(value) {
  return normalizedCommand(value).replace(/\s*\(\d+\/\d+x?\)$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

function identifyBankMovement(row) {
  const values = [row.description, row.category].map(label);
  if (values.some((value) => /\b(?:pagamento (?:de |da )?fatura|pagamento (?:de |do )?cartao|credit card payment|cartao de credito pagamento)\b/.test(value))) {
    return 'fatura';
  }
  if (values.some((value) => /\b(?:transferencia entre (?:minhas )?contas|transferencia mesma titularidade|transferencia entre contas proprias|transfer between own accounts)\b/.test(value))) {
    return 'transferencia';
  }
  return 'movimento';
}

function key(date, amount) {
  return `${date}|${amount}`;
}

function reviewBankRows(rows, expenses) {
  const byDayValue = new Map();
  const result = { matched: 0, billPayments: 0, ownTransfers: 0, ambiguous: [], unlinked: [] };
  const known = expenses.filter((expense) => expense.pendente !== true &&
    !['pendente', 'aceita'].includes(expense.cobrancaStatus));
  for (const expense of known) {
    const matchKey = key(expense.date, Math.round(Number(expense.value) * 100));
    const entries = byDayValue.get(matchKey) || [];
    entries.push(label(expense.desc));
    byDayValue.set(matchKey, entries);
  }

  const eligible = [];
  const entriesPerAmount = new Map();
  for (const row of rows) {
    const kind = row.kind === 'BANK' ? identifyBankMovement(row) : 'movimento';
    if (kind === 'fatura') {
      result.billPayments += 1;
      continue;
    }
    if (kind === 'transferencia') {
      result.ownTransfers += 1;
      continue;
    }
    const matchKey = key(row.date, row.cents);
    entriesPerAmount.set(matchKey, (entriesPerAmount.get(matchKey) || 0) + 1);
    eligible.push({ row, matchKey });
  }

  for (const { row, matchKey } of eligible) {
    const saved = byDayValue.get(matchKey) || [];
    const title = label(row.description);
    if (saved.length === 1 && entriesPerAmount.get(matchKey) === 1 && title && saved[0] === title) {
      result.matched += 1;
    } else if (saved.length || entriesPerAmount.get(matchKey) > 1) {
      result.ambiguous.push(row);
    } else {
      result.unlinked.push(row);
    }
  }
  return result;
}

function renderBankReview({ banks, expenses, firstDay, today }) {
  const result = reviewBankRows(banks.flatMap((bank) => bank.rows), expenses);
  const display = (row) => {
    const title = String(row.description || 'Sem descrição').replace(/[\p{C}*_~`]+/gu, ' ').trim().slice(0, 70);
    const origin = row.kind === 'CREDIT' ? 'cartão' : 'conta';
    return `• ${formatDateBr(row.date)} · ${origin} · ${title} · ${formatBrlCents(row.cents)}`;
  };
  const lines = [
    `🧾 Revisão dos bancos de ${formatDateBr(firstDay)} a ${formatDateBr(today)}`,
    `Coincidência única com o SalvaMoney: ${result.matched}. Possíveis duplicatas: ${result.ambiguous.length}. Sem correspondência: ${result.unlinked.length}.`,
    `Pagamentos de fatura e transferências próprias identificados e separados: ${result.billPayments + result.ownTransfers}.`,
  ];
  if (result.ambiguous.length) lines.push('*Possíveis duplicatas*', ...result.ambiguous.slice(0, 4).map(display));
  if (result.unlinked.length) lines.push('*Sem correspondência*', ...result.unlinked.slice(0, 4).map(display));
  if (banks.some((bank) => bank.partial)) lines.push('Consulta parcial. Confira as conexões no Meu Pluggy.');
  lines.push('A comparação usa data, valor e descrição. As movimentações passam por revisão antes de entrar no orçamento.');
  return lines.join('\n');
}

module.exports = { renderBankReview, reviewBankRows };
