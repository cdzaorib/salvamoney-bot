'use strict';

const { errorSummary } = require('../error-summary');
const { getFirebaseOps } = require('../firebase-db');

// O gasto de uma cobrança que a pessoa ainda não aceitou, recusou ou que foi cancelada não é um gasto dela.
// (As cobranças de antes criavam esse gasto assim que eram enviadas.)
const NOT_MINE = new Set(['cancelada', 'pendente', 'recusada']);

function isCountableExpense(item) {
  const isNotMine = item?.origem === 'cobranca' && (item.cancelado === true || NOT_MINE.has(item.cobrancaStatus));

  return item &&
    Number.isFinite(Number(item.value)) &&
    !isNotMine;
}

// O gasto de uma cobrança já se chamou "Cobrança aceita - Almoço" e "Pagamento cobrança - Almoço". A situação está nos campos dele, e o
// nome é só "Almoço", como a pessoa diz. Os antigos continuam gravados como estavam.
const OLD_NAME = /^(?:Cobrança (?:aceita|pendente)|Pagamento cobrança) - (?=\S)/;
const withPlainName = (item) => (item?.origem === 'cobranca' && OLD_NAME.test(item.desc) ? { ...item, desc: item.desc.replace(OLD_NAME, '') } : item);

// Aceita e ainda não paga: já é um compromisso, mas o dinheiro não saiu.
function isPendingChargeCommitment(item) {
  return item?.origem === 'cobranca' &&
    item.cancelado !== true &&
    (item.pendente === true || item.cobrancaStatus === 'pendente' || item.cobrancaStatus === 'aceita');
}

// Compra no cartão conta quando é feita, mas o dinheiro só sai quando a fatura vence.
function isCardPurchase(item) {
  return Boolean(item && (item.conta === 'cartao' || item.origem === 'fatura_csv' || item.cartaoId || item.parcelaId));
}

// Veio pronta do banco ou da fatura, com o valor exato e o nome do extrato.
function isImported(item) {
  return item?.origem === 'banco' || item?.origem === 'fatura_csv';
}

// Conta dividida ou cobrança: outra pessoa depende deste valor.
function isShared(item) {
  return item?.origem === 'cobranca' || item?.origem === 'divisao';
}

function splitExpensesByPaymentStatus(expenses = []) {
  return expenses.reduce((result, expense) => {
    const target = isPendingChargeCommitment(expense)
      ? result.pendingCommitments
      : result.paidExpenses;

    target.push(expense);

    return result;
  }, {
    paidExpenses: [],
    pendingCommitments: [],
  });
}

// O que já saiu do bolso. A parte de uma conta dividida que a pessoa aceitou e ainda não pagou não entra em nenhum total de gastos.
const onlyPaid = (expenses) => splitExpensesByPaymentStatus(expenses).paidExpenses;

function createTransactionStore({
  db,
  firebaseOps,
  monthKey,
} = {}) {
  const { get, push, ref, remove, set, update } = firebaseOps || getFirebaseOps();

  function normalizePhone(phone) {
    return String(phone || '').replace(/\D/g, '');
  }

  function legacyMonthlyExpensesPath(group, user, date) {
    return `grupos/${group}/usuarios/${user}/gastos/${monthKey(date)}`;
  }

  function legacyMonthlyExpensesPathByMonthKey(group, user, expenseMonthKey) {
    return `grupos/${group}/usuarios/${user}/gastos/${expenseMonthKey}`;
  }

  function fixedExpensesPath(group, user) {
    return `grupos/${group}/usuarios/${user}/fixos`;
  }

  function transactionsByUserMonthlyPath(phone, date) {
    return `transactionsByUser/${normalizePhone(phone)}/${monthKey(date)}`;
  }

  function transactionsByUserMonthlyPathByMonthKey(phone, expenseMonthKey) {
    return `transactionsByUser/${normalizePhone(phone)}/${expenseMonthKey}`;
  }

  function resolveExpenseMonthKey(date, expenseMonthKey) {
    return expenseMonthKey || monthKey(date);
  }

  function legacyExpensePath(group, user, date, id, expenseMonthKey) {
    return `${legacyMonthlyExpensesPathByMonthKey(
      group,
      user,
      resolveExpenseMonthKey(date, expenseMonthKey)
    )}/${id}`;
  }

  async function listMonthlyExpensesWithIds({ group, user, date }) {
    const snap = await get(ref(db, legacyMonthlyExpensesPath(group, user, date)));

    return Object.entries(snap.val() || {})
      .map(([id, item]) => ({ id, ...withPlainName(item) }))
      .filter(isCountableExpense);
  }

  async function listFixedExpensesWithIds({ group, user }) {
    const snap = await get(ref(db, fixedExpensesPath(group, user)));

    return Object.entries(snap.val() || {})
      .map(([id, item]) => ({ id, ...item }))
      .filter((item) => item && Number.isFinite(Number(item.value)));
  }

  async function listExpenseMonths({ group, user }) {
    const snap = await get(ref(db, `grupos/${group}/usuarios/${user}/gastos`));

    // Ordem cronológica: "2026_10" vem depois de "2026_9" (não ordem de texto).
    return Object.keys(snap.val() || {}).sort((a, b) => {
      const [yearA, monthA] = a.split('_').map(Number);
      const [yearB, monthB] = b.split('_').map(Number);

      if ([yearA, monthA, yearB, monthB].some((value) => !Number.isFinite(value))) {
        return a.localeCompare(b);
      }

      return (yearA * 12 + monthA) - (yearB * 12 + monthB);
    });
  }

  async function listAllExpensesWithIds({ group, user }) {
    const expenseMonths = await listExpenseMonths({ group, user });
    const expenses = [];

    for (const expenseMonthKey of expenseMonths) {
      const snap = await get(ref(db, legacyMonthlyExpensesPathByMonthKey(group, user, expenseMonthKey)));

      Object.entries(snap.val() || {}).forEach(([id, item]) => {
        if (isCountableExpense(item)) {
          expenses.push({
            id,
            monthKey: expenseMonthKey,
            ...withPlainName(item),
          });
        }
      });
    }

    return expenses;
  }

  async function saveExpenseByPhone({
    date,
    expense,
    group,
    legacyExpenseId,
    phone,
    user,
  }) {
    const cleanPhone = normalizePhone(phone);

    if (!cleanPhone || !legacyExpenseId) {
      return null;
    }

    const sourcePath = legacyExpensePath(group, user, date, legacyExpenseId);

    await set(ref(db, `${transactionsByUserMonthlyPath(cleanPhone, date)}/${legacyExpenseId}`), {
      ...expense,
      legacyGroup: group,
      legacyUser: user,
      legacyExpenseId,
      migrated: false,
      sourcePath,
    });

    return legacyExpenseId;
  }

  async function saveExpense({ group, user, phone, date, expense }) {
    const legacyResult = await push(ref(db, legacyMonthlyExpensesPath(group, user, date)), expense);
    const legacyExpenseId = legacyResult?.key;

    try {
      await saveExpenseByPhone({
        date,
        expense,
        group,
        legacyExpenseId,
        phone,
        user,
      });
    } catch (err) {
      console.error('Erro ao salvar cópia da transação por telefone:', errorSummary(err));
    }

    return legacyResult;
  }

  async function saveFixedExpense({ fixedExpense, group, id, user }) {
    const path = fixedExpensesPath(group, user);

    return id ? await update(ref(db, `${path}/${id}`), fixedExpense) : await push(ref(db, path), fixedExpense);
  }

  async function removeExpenseById({
    group,
    user,
    phone,
    date,
    expenseMonthKey,
    id,
    removePhoneCopy = false,
  }) {
    const resolvedMonthKey = resolveExpenseMonthKey(date, expenseMonthKey);

    await remove(ref(db, legacyExpensePath(group, user, date, id, resolvedMonthKey)));

    if (removePhoneCopy) {
      await removeCopyByPhone({ expenseMonthKey: resolvedMonthKey, id, phone });
    }
  }

  async function removeCopyByPhone({ expenseMonthKey, id, phone }) {
    if (normalizePhone(phone)) {
      await remove(ref(db, `${transactionsByUserMonthlyPathByMonthKey(phone, expenseMonthKey)}/${id}`));
    }
  }

  async function removeFixedExpenseById({ group, id, user }) {
    await remove(ref(db, `${fixedExpensesPath(group, user)}/${id}`));
  }

  async function listExpensesByParcelaId({ group, user, parcelaId }) {
    if (!parcelaId) {
      return [];
    }

    return (await listAllExpensesWithIds({ group, user }))
      .filter((expense) => expense.parcelaId === parcelaId);
  }

  async function removeExpensesByParcelaId({
    group,
    user,
    phone,
    parcelaId,
    removePhoneCopy = true,
    shouldRemoveExpense,
  }) {
    const expenses = (await listExpensesByParcelaId({ group, user, parcelaId }))
      .filter((expense) => typeof shouldRemoveExpense === 'function' ? shouldRemoveExpense(expense) : true);

    for (const expense of expenses) {
      await removeExpenseById({
        group,
        user,
        phone,
        expenseMonthKey: expense.monthKey,
        id: expense.id,
        removePhoneCopy,
      });
    }

    return expenses;
  }

  return {
    fixedExpensesPath,
    legacyExpensePath,
    legacyMonthlyExpensesPath,
    legacyMonthlyExpensesPathByMonthKey,
    listAllExpensesWithIds,
    listExpenseMonths,
    listFixedExpensesWithIds,
    listExpensesByParcelaId,
    listMonthlyExpensesWithIds,
    removeCopyByPhone,
    removeExpenseById,
    removeFixedExpenseById,
    removeExpensesByParcelaId,
    saveExpense,
    saveExpenseByPhone,
    saveFixedExpense,
    transactionsByUserMonthlyPath,
    transactionsByUserMonthlyPathByMonthKey,
  };
}

module.exports = {
  createTransactionStore,
  isCardPurchase,
  isCountableExpense,
  isImported,
  isPendingChargeCommitment,
  isShared,
  onlyPaid,
  splitExpensesByPaymentStatus,
  withPlainName,
};
