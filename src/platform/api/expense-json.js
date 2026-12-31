'use strict';

const { addMonthsIso } = require('../../bot/card-cycle');
const { METHODS: SAVED, limitsOf, nameOf, paymentOf } = require('../../bot/expense-desk');
const { toCents } = require('../../bot/finance-utils');
const { requestIdOf } = require('../../social/charge-ledger');
const { expenseItem } = require('../expense-view');

// Como um gasto sai na API do painel: o que ele é, de onde veio e o que esta pessoa pode fazer com ele agora.
const METHOD = { card: SAVED.cartao, cash: SAVED.dinheiro, debit: SAVED.debito, pix: SAVED.pix };
const METHOD_NAMES = Object.fromEntries(Object.entries(METHOD).map(([name, saved]) => [saved, name]));
const FIELDS = { category: 'category', cents: 'amountCents', date: 'date', description: 'description', payment: 'payment' };
const sumOf = (expenses) => expenses.reduce((total, { value }) => total + toCents(value), 0);

function createExpenseJson({ ids, tag, today }) {
  const idOf = (expense) => ids.expense(tag, expense.id);

  // A conta dividida de que o gasto faz parte: a cobrança recebida, ou a divisão que a pessoa fez.
  function resourceOf({ divisaoId }, bill) {
    if (!bill) {
      return null;
    }

    const [kind, id] = bill.isDebt ? ['charge', ids.charge(requestIdOf(bill.charges[0]))] : ['split', ids.split(divisaoId)];

    return { kind, id, path: `/${kind}s/${id}` };
  }

  // Uma parcela sai sozinha, com as que ainda vão vencer ou com a compra inteira.
  function actionsOf({ date, parcelaNum, parcelaTotal }, path, { canDelete, canDeletePlan }) {
    const hasMore = canDeletePlan && Number(parcelaTotal) > 1;
    const lastDate = hasMore && date ? addMonthsIso(date, Number(parcelaTotal) - (Number(parcelaNum) || 1)) : '';

    return [
      { action: 'edit_expense', method: 'PATCH', path },
      ...(canDelete ? [{ action: 'delete_expense', method: 'DELETE', path }] : []),
      ...(hasMore && lastDate >= today ? [{ action: 'delete_remaining_installments', method: 'DELETE', path: `${path}?installments=remaining` }] : []),
      ...(hasMore ? [{ action: 'delete_all_installments', method: 'DELETE', path: `${path}?installments=all` }] : []),
    ];
  }

  function expenseJson(expense, bill) {
    const { cardId, method } = paymentOf(expense);
    const limits = limitsOf(expense, bill);

    return {
      ...expenseItem(ids, tag, expense),
      installment: expense.parcelaId ? { number: Number(expense.parcelaNum) || 1, total: Number(expense.parcelaTotal) || 1 } : null,
      paymentMethod: METHOD_NAMES[method] || null,
      cardId,
      // O valor da conta inteira, quando o gasto é só a parte da pessoa.
      billCents: bill && expense.valorBruto !== undefined ? toCents(expense.valorBruto) : null,
      resource: resourceOf(expense, bill),
      editable: limits.editable.map((name) => FIELDS[name]).sort(),
      actions: actionsOf(expense, `/expenses/${idOf(expense)}`, limits),
    };
  }

  return {
    // Um gasto sozinho, com as outras parcelas da mesma compra.
    detail: ({ bill, expense, plan }) => ({
      ...expenseJson(expense, bill),
      name: nameOf(expense),
      plan: plan ? { totalCents: sumOf(plan), items: plan.map((item) => ({ id: idOf(item), number: Number(item.parcelaNum) || 1, date: item.date || '', cents: toCents(item.value) })) } : null,
    }),
    // O que foi apagado de uma vez, e volta de uma vez.
    deleted: ({ at, expenses, until }) => ({
      id: idOf(expenses[0]),
      description: expenses.length > 1 ? nameOf(expenses[0]) : expenses[0].desc || 'Gasto',
      category: expenses[0].cat || 'Outros',
      date: expenses[0].date || '',
      cents: sumOf(expenses),
      count: expenses.length,
      deletedAt: at,
      restoreUntil: until,
      actions: [{ action: 'restore_expense', method: 'POST', path: `/expenses/${idOf(expenses[0])}/restore` }],
    }),
    expenseJson,
    idOf,
  };
}

module.exports = { FIELDS, METHOD, createExpenseJson };
