'use strict';

const { ApiError, is, readChanges } = require('./kit');

// A renda, o dia em que ela cai e o orçamento do mês. É com eles que o bot calcula quanto está livre para gastar.
const KINDS = ['fixed', 'variable'];
const FIELDS = {
  income: is.object({ shape: { kind: is.oneOf({ required: true, values: KINDS }), minimumCents: is.cents(), monthlyCents: is.cents({ required: true }) } }),
  monthlyBudgetCents: is.cents(),
  payday: is.integer({ max: 31, min: 1 }),
};
const profileJson = ({ budgetCents, countedCents, isVariable, minimumCents, monthlyCents, payday }) => ({
  income: { kind: isVariable ? 'variable' : 'fixed', monthlyCents, minimumCents, countedCents }, payday, monthlyBudgetCents: budgetCents,
});

function registerProfileRoutes({ profile, route }) {
  route('get', '/profile', async ({ session }) => ({ profile: profileJson(await profile.get(session)) }));

  route('patch', '/profile', async ({ req, session }) => {
    const { income, monthlyBudgetCents: budgetCents, payday } = readChanges(req, FIELDS);

    // O mínimo é o mês mais fraco de quem ganha valores diferentes: não existe com renda fixa, nem passa da média.
    if (income?.minimumCents && (income.kind === 'fixed' || income.minimumCents > income.monthlyCents)) {
      throw new ApiError(400, 'invalid_fields', { fields: { 'income.minimumCents': income.kind === 'fixed' ? 'not_allowed' : 'too_big' } });
    }

    const { changed, profile: saved } = await profile.change(session, { budgetCents, income: income && { ...income, isVariable: income.kind === 'variable' }, payday });

    return { changed, result: changed ? 'changed' : 'already_done', notified: null, profile: profileJson(saved) };
  });
}

module.exports = { registerProfileRoutes };
