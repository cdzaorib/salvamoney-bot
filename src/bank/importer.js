'use strict';

const { addMonthsIso } = require('../bot/card-cycle');
const { fromCents, toCents } = require('../bot/finance-utils');
const { isShared } = require('../services/transaction-store');
const { daysBetween } = require('./classify');
const { installmentOf, purchaseDate, roundingOf } = require('./match');
const { merchantKey, merchantLabel, sameMerchant } = require('./merchant');
const { shortHash } = require('./pluggy-client');

const PLAN_MAX_DAYS = 45;

function fingerprint(row) {
  return shortHash([
    row.kind, row.flow, row.date, row.cents, merchantKey(row.description), row.parcela?.num || 0, row.parcela?.total || 0,
  ], 16);
}

// Só o necessário para lançar ou perguntar. O texto original do extrato não é guardado.
function movementItem(row, categoryOf) {
  return {
    cat: categoryOf(row),
    conta: row.kind === 'CREDIT' ? 'cartao' : 'conta',
    contaId: row.account,
    data: row.date,
    desc: merchantLabel(row.description),
    key: row.key,
    marca: fingerprint(row),
    parcela: row.parcela || null,
    valor: fromCents(row.cents),
  };
}

function itemPurchaseDate(item) {
  return purchaseDate({ date: item.data, parcela: item.parcela });
}

function existingPlans(expenses) {
  const plans = new Map();

  expenses.filter((expense) => expense.parcelaId && installmentOf(expense) && expense.date).forEach((expense) => {
    const { num, total } = installmentOf(expense);
    const plan = plans.get(expense.parcelaId) || {
      cents: toCents(expense.value),
      desc: expense.desc,
      id: expense.parcelaId,
      nums: new Set(),
      purchase: addMonthsIso(expense.date, -(num - 1)),
      total,
    };

    plan.nums.add(num);
    plans.set(expense.parcelaId, plan);
  });

  return [...plans.values()];
}

function belongsToPlan(plan, item) {
  // Número repetido é outra compra igual, não a mesma parcela de novo.
  return plan.total === item.parcela.total && !plan.nums.has(item.parcela.num) &&
    Math.abs(plan.cents - toCents(item.valor)) <= plan.total && sameMerchant(plan.desc, item.desc) &&
    Math.abs(daysBetween(plan.purchase, itemPurchaseDate(item))) <= PLAN_MAX_DAYS;
}

function record(item, state) {
  return { d: item.data, f: item.marca || '', s: state };
}

// Cada origem tem o próprio identificador, para conferir de novo sem repetir.
const SOURCES = {
  banco: { expenseId: ({ key }) => `banco_${key}`, link: 'bancoId' },
  fatura_csv: { expenseId: ({ key }) => key, link: 'faturaId' },
};

// Transforma movimentações em lançamentos. Parcela nova também cria as próximas como
// previstas, para o saldo dos meses seguintes já contar com elas.
function createImporter({ expenses = [], monthKeyOf, now, source = 'banco', tag }) {
  const { expenseId, link } = SOURCES[source];
  const changes = {};
  const plans = existingPlans(expenses);
  const newPlans = [];
  const adjusted = [];
  const connected = [];
  const timestamp = now.toISOString();

  function baseExpense(item) {
    return {
      cat: item.cat || 'Outros',
      conta: item.conta,
      ...(item.contaId ? { contaId: item.contaId } : {}),
      createdAt: timestamp,
      date: item.data,
      desc: item.desc,
      origem: source,
      user: tag,
      value: item.valor,
      viaBot: true,
    };
  }

  function planFor(item) {
    let plan = plans.find((candidate) => belongsToPlan(candidate, item));

    if (!plan) {
      plan = {
        cents: toCents(item.valor), desc: item.desc, id: expenseId(item), nums: new Set(),
        purchase: itemPurchaseDate(item), total: item.parcela.total,
      };
      plans.push(plan);
      newPlans.push(plan);
    }

    // A parcela mais recente é a melhor referência para as próximas.
    if (!plan.last || item.parcela.num > plan.last.parcela.num) {
      plan.last = item;
    }

    plan.nums.add(item.parcela.num);

    return plan;
  }

  function installmentFields(plan, num) {
    return { desc: `${plan.last.desc} (${num}/${plan.total}x)`, parcelaId: plan.id, parcelaNum: num, parcelaTotal: plan.total };
  }

  // Liga um lançamento que já existia à movimentação, sem mexer em nome ou categoria.
  // O valor anotado sem os centavos passa a ser o do banco, menos na conta dividida.
  function connect(expense, item) {
    const gap = Math.abs(toCents(expense.value) - toCents(item.valor));

    changes[`${expense.path}/${link}`] = item.key;
    changes[`${expense.path}/conta`] = item.conta;
    changes[`${expense.path}/contaId`] = item.contaId || expense.contaId || null;

    if (gap && !isShared(expense)) {
      changes[`${expense.path}/value`] = item.valor;
    }

    // Centavos de diferença entre parcelas são do banco, não de quem anotou.
    if (gap > (item.parcela?.total || 0) && !isShared(expense)) {
      adjusted.push({ antes: Number(expense.value), desc: expense.desc, valor: item.valor });
    }

    connected.push({ expense, item });
    remember(item);
  }

  // Quem arredondou o total errou todas as parcelas: as que ainda vêm seguem o valor cobrado.
  function adjustNextInstallments() {
    const paths = new Set(connected.map(({ expense }) => expense.path));
    const latest = new Map();

    connected.filter(({ expense, item }) => item.parcela && expense.parcelaId && !isShared(expense)).forEach((entry) => {
      const { num } = latest.get(entry.expense.parcelaId)?.item.parcela || { num: 0 };

      if (entry.item.parcela.num > num) {
        latest.set(entry.expense.parcelaId, entry);
      }
    });
    latest.forEach(({ item: { parcela, valor } }, id) => {
      expenses.filter((next) => next.parcelaId === id && Number(next.parcelaNum) > parcela.num && !next[link] &&
        !paths.has(next.path) && Math.abs(toCents(next.value) - toCents(valor)) > parcela.total &&
        roundingOf(next, toCents(valor), parcela.total)).forEach((next) => {
        changes[`${next.path}/value`] = valor;
      });
    });
  }

  function remember(item) {
    if (source === 'banco') {
      changes[`banco/movimentos/${item.key}`] = record(item, 'gasto');
    }
  }

  function add(item) {
    const plan = item.parcela ? planFor(item) : null;
    const expense = {
      ...baseExpense(item), [link]: item.key, ...(plan ? installmentFields(plan, item.parcela.num) : {}),
    };

    changes[`gastos/${monthKeyOf(item.data)}/${expenseId(item)}`] = expense;
    remember(item);

    return { ...expense, id: expenseId(item) };
  }

  // O banco confirmou uma parcela prevista: vale a cobrança real, com o nome e a categoria já escolhidos.
  // Na compra dividida, o valor cobrado é o total e a parte da pessoa continua a mesma.
  function confirm(expense, item) {
    const { id: _id, monthKey: _month, path, previsto: _previsto, ...saved } = expense;

    changes[path] = null;
    changes[`gastos/${monthKeyOf(item.data)}/${expenseId(item)}`] = {
      ...saved, ...baseExpense(item), [link]: item.key, cat: saved.cat, desc: saved.desc,
      ...(isShared(saved) ? { origem: saved.origem, valorBruto: item.valor, value: saved.value } : {}),
    };
    remember(item);
  }

  function finish() {
    const planned = [];

    adjustNextInstallments();
    newPlans.forEach((plan) => {
      const { last } = plan;

      for (let num = last.parcela.num + 1; num <= plan.total; num += 1) {
        const data = addMonthsIso(last.data, num - last.parcela.num);

        if (!plan.nums.has(num)) {
          const expense = { ...baseExpense({ ...last, data }), ...installmentFields(plan, num), previsto: true };

          changes[`gastos/${monthKeyOf(data)}/${plan.id}_p${num}`] = expense;
          planned.push(expense);
        }
      }
    });

    return { adjusted, changes, newPlans, planned };
  }

  return { add, confirm, connect, finish };
}

module.exports = {
  createImporter,
  fingerprint,
  movementItem,
  record,
};
