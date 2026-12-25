'use strict';

const { addMonthsIso } = require('./card-cycle');
const { toCents } = require('./finance-utils');
const { incomeInfo, normalizeDebts } = require('./financial-planner');
const { goalCents, listSavings } = require('./month-goal');
const { monthlyHabit } = require('./spending-habit');

// O retrato do mês que os conselhos usam: renda, gasto médio, dívidas, meta e o que já foi guardado.
function createMoneySituation({ dateUtils, financeData, now = () => new Date() }) {
  return async function loadSituation(tag) {
    const today = dateUtils.todayIso(now());
    const month = `${today.slice(0, 7)}-01`;
    const [expenses, [savedProfile, fixed, goal, savings, cards]] = await Promise.all([
      financeData.listExpenses(tag, { from: addMonthsIso(month, -3), to: addMonthsIso(month, -1) }),
      financeData.readAll(tag, ['perfilFinanceiro', 'fixos', `metasEconomia/${financeData.monthKeyOf(today)}`, 'economias', 'cartoes']),
    ]);
    const profile = savedProfile || {};
    const habit = monthlyHabit({ cards: Object.values(cards || {}).filter(Boolean), expenses, fixed: fixed || {}, today });
    const incomeCents = toCents(incomeInfo(profile).conservadora);

    return {
      expensiveDebts: normalizeDebts(profile).filter(({ cara }) => cara),
      goalCents: goalCents(profile, goal),
      habit,
      incomeCents,
      month,
      profile,
      savings: listSavings(savings),
      surplusCents: habit && incomeCents > 0 ? incomeCents - habit.cents : null,
      today,
    };
  };
}

module.exports = { createMoneySituation };
