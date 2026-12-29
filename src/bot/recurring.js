'use strict';

const { findBrand } = require('../bank/brands');
const { daysBetween, isBillDescription } = require('../bank/classify');
const { merchantKey, merchantLabel, sameMerchant } = require('../bank/merchant');
const { isCardPurchase, isPendingChargeCommitment } = require('../services/transaction-store');
const { EARLY_DAYS, LATE_DAYS: PAID_LATE_DAYS, matchPayments } = require('./bill-payment');
const { addDaysIso, addMonthsIso } = require('./card-cycle');
const { fromCents, toCents } = require('./finance-utils');
const { fixedOccurrences } = require('./payday');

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
    cobrancas: recent,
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

// Encontra o que é cobrado todo mês e ainda está ativo, da maior para a menor. `activeFrom` é até
// que dia uma cobrança que não apareceu ainda pode aparecer.
function findRecurring(expenses, today, activeFrom = addDaysIso(today, -LATE_DAYS)) {
  const places = new Map();

  expenses.filter((expense) => expense.date <= today && !expense.parcelaId && !expense.previsto &&
    !isPendingChargeCommitment(expense) && !isBillDescription(expense.desc) && toCents(expense.value) > 0).forEach((expense) => {
    const key = merchantKey(expense.desc);

    if (key) {
      places.set(key, [...(places.get(key) || []), {
        cat: expense.cat || 'Outros', cents: toCents(expense.value), date: expense.date, desc: expense.desc, key, noCartao: isCardPurchase(expense), origem: expense.origem,
      }]);
    }
  });

  return [...places.values()].flatMap((charges) => chainsOf(charges).map((chain) => describe(chain, charges)).filter(Boolean))
    .filter(({ nextDate }) => nextDate >= activeFrom)
    .sort((a, b) => b.cents - a.cents || a.label.localeCompare(b.label));
}

// "Enel" todo dia 14 é a conta de luz do dia 15, e o Pix de R$ 900,00 para o mesmo nome é o aluguel.
function billsPaidBy(recurring, fixed) {
  const charges = recurring.flatMap((item) => item.cobrancas.map((charge) => ({ ...charge, item, value: fromCents(charge.cents) })));
  const bills = charges.flatMap(({ date }) => fixedOccurrences(fixed, addDaysIso(date, -PAID_LATE_DAYS), addDaysIso(date, EARLY_DAYS + 1)));

  return matchPayments(bills, charges, { idOf: ({ id }) => id, ownerOf: ({ item }) => item });
}

// Junta a conta fixa cadastrada: ela não é contada duas vezes e pode estar com o valor antigo.
function withFixed(recurring, fixed) {
  const entries = Object.entries(fixed || {}).filter(([, item]) => item?.desc && toCents(item.value) > 0);
  const named = new Map(recurring.map((item) => [item, entries.find(([, { desc }]) => sameMerchant(desc, item.label))]).filter(([, entry]) => entry));
  const isFree = (id) => ![...named.values()].some(([used]) => used === id);
  const paid = [...billsPaidBy(recurring.filter((item) => !named.has(item)), Object.fromEntries(entries.filter(([id]) => isFree(id))))];

  return recurring.map((item) => {
    const [id, saved] = named.get(item) || entries.find(([key]) => paid.some(([bill, payer]) => bill === key && payer === item)) || [];
    const savedCents = toCents(saved?.value);
    const isOutdated = saved && !item.varia && Math.abs(item.cents - savedCents) >= Math.max(MIN_CHANGE_CENTS, savedCents * MIN_CHANGE);

    return saved
      ? { ...item, fixo: { desatualizado: Boolean(isOutdated), id, nome: saved.desc }, mudou: isOutdated ? { antes: savedCents, data: item.lastDate } : item.mudou }
      : item;
  });
}

module.exports = { LATE_DAYS, SUBSCRIPTION_CATEGORIES, findRecurring, withFixed };
