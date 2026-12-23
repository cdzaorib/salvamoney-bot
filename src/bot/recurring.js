'use strict';

const { findBrand } = require('../bank/brands');
const { daysBetween, isBillDescription } = require('../bank/classify');
const { merchantKey, merchantLabel, sameMerchant } = require('../bank/merchant');
const { isCardPurchase, isPendingChargeCommitment } = require('../services/transaction-store');
const { addDaysIso, addMonthsIso } = require('./card-cycle');
const { toCents } = require('./finance-utils');

// Um mês com folga para fim de semana e feriado.
const MIN_GAP_DAYS = 25;
const MAX_GAP_DAYS = 36;
const LATE_DAYS = 10;
const STABLE = 0.1;
const MIN_CHANGE = 0.02;
const MIN_CHANGE_CENTS = 100;
// Conta de luz e água muda todo mês, mas continua sendo a mesma conta.
const VARIABLE_CATEGORIES = new Set(['Educação', 'Moradia', 'Saúde']);
const SUBSCRIPTION_CATEGORIES = new Set(['Academia', 'Lazer']);

function difference(a, b) {
  return Math.abs(a.cents - b.cents) / Math.min(a.cents, b.cents);
}

// Liga cada cobrança à do mês anterior de valor mais parecido. Duas assinaturas no mesmo
// lugar, como na Apple, viram duas sequências.
function chainsOf(charges) {
  const free = [...charges].sort((a, b) => b.date.localeCompare(a.date));
  const chains = [];

  while (free.length) {
    const chain = [free.shift()];

    for (;;) {
      const last = chain[chain.length - 1];
      const [previous] = free.filter(({ date }) => daysBetween(date, last.date) >= MIN_GAP_DAYS && daysBetween(date, last.date) <= MAX_GAP_DAYS)
        .sort((a, b) => difference(a, last) - difference(b, last) || b.date.localeCompare(a.date));

      if (!previous) {
        break;
      }

      chain.push(previous);
      free.splice(free.indexOf(previous), 1);
    }

    chains.push(chain);
  }

  return chains;
}

// Marca conhecida de assinatura precisa de duas cobranças; as outras, de três seguidas e
// quase nenhuma compra fora do padrão no mesmo lugar.
function describe(chain, charges) {
  const [last, previous] = chain;
  const brand = findBrand(last.key);
  const steps = chain.slice(1).map((charge, index) => difference(charge, chain[index]));
  const jumps = steps.filter((step) => step > STABLE);
  const extra = charges.filter(({ date }) => date >= chain[chain.length - 1].date).length - chain.length;
  const isRegular = brand?.assinatura ? chain.length >= 2 : chain.length >= 3 && extra <= 1;
  // Mensalidade tem preço certo antes e depois do aumento. O bar de todo mês, não.
  const isStable = jumps.length <= 1 && jumps.every((step) => step <= (brand?.assinatura ? 1 : 0.5)) &&
    (Boolean(brand?.assinatura) || !jumps.length || steps.every((step) => step === jumps[0] || step <= MIN_CHANGE));
  const varies = !isStable && !brand && extra === 0 && VARIABLE_CATEGORIES.has(last.cat) && steps.every((step) => step <= 1);

  if (!isRegular || !(isStable || varies)) {
    return null;
  }

  const recent = chain.slice(0, 3);
  const change = last.cents - previous.cents;

  return {
    cat: last.cat,
    cents: varies ? Math.round(recent.reduce((total, { cents }) => total + cents, 0) / recent.length) : last.cents,
    grupo: brand?.assinatura || SUBSCRIPTION_CATEGORIES.has(last.cat) ? 'assinatura' : 'conta',
    key: last.key,
    label: merchantLabel(last.desc),
    lastDate: last.date,
    mudou: !varies && Math.abs(change) >= MIN_CHANGE_CENTS && Math.abs(change) >= previous.cents * MIN_CHANGE
      ? { antes: previous.cents, data: last.date }
      : null,
    nextDate: addMonthsIso(last.date, 1),
    noCartao: last.noCartao,
    varia: varies,
  };
}

// Encontra o que é cobrado todo mês e ainda está ativo, da maior para a menor.
function findRecurring(expenses, today) {
  const places = new Map();

  expenses.filter((expense) => expense.date <= today && !expense.parcelaId && !expense.previsto &&
    !isPendingChargeCommitment(expense) && !isBillDescription(expense.desc) && toCents(expense.value) > 0).forEach((expense) => {
    const key = merchantKey(expense.desc);

    if (key) {
      places.set(key, [...(places.get(key) || []), {
        cat: expense.cat || 'Outros', cents: toCents(expense.value), date: expense.date, desc: expense.desc, key, noCartao: isCardPurchase(expense),
      }]);
    }
  });

  return [...places.values()].flatMap((charges) => chainsOf(charges).map((chain) => describe(chain, charges)).filter(Boolean))
    .filter(({ nextDate }) => today <= addDaysIso(nextDate, LATE_DAYS))
    .sort((a, b) => b.cents - a.cents || a.label.localeCompare(b.label));
}

// Junta a conta fixa cadastrada: ela não é contada duas vezes e pode estar com o valor antigo.
function withFixed(recurring, fixed) {
  const entries = Object.entries(fixed || {}).filter(([, item]) => item?.desc && toCents(item.value) > 0);

  return recurring.map((item) => {
    const [id, saved] = entries.find(([, { desc }]) => sameMerchant(desc, item.label)) || [];
    const savedCents = toCents(saved?.value);
    const isOutdated = saved && !item.varia && Math.abs(item.cents - savedCents) >= Math.max(MIN_CHANGE_CENTS, savedCents * MIN_CHANGE);

    return saved
      ? { ...item, fixo: { desatualizado: Boolean(isOutdated), id }, mudou: isOutdated ? { antes: savedCents, data: item.lastDate } : item.mudou }
      : item;
  });
}

module.exports = { SUBSCRIPTION_CATEGORIES, findRecurring, withFixed };
