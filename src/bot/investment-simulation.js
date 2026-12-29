'use strict';

const { MONEY_TEXT, normalizedCommand, parsePositiveMoney, toCents } = require('./finance-utils');

const MAX_MONTHS = 600;
const MAX_RATE = 100;
const MAX_VALUE = 1000000000;
const DAYS_PER_MONTH = 365 / 12;
// Imposto de renda sobre o rendimento da renda fixa, por tempo aplicado (Lei 11.033/2004).
const INCOME_TAX = [{ rate: 22.5, upToDays: 180 }, { rate: 20, upToDays: 360 }, { rate: 17.5, upToDays: 720 }, { rate: 15, upToDays: Infinity }];

const TRIGGER = /^(?:(?:simular|simule|simula) (?:um |o |meu )?(?:investimento|investir|investindo|aplicacao|rendimento)|quanto (?:rende|rendem|renderia|vai render))\b/;
// Perguntas que também servem para outros assuntos: precisam falar em guardar e em tempo.
const QUESTION = /^(?:quanto (?:vou ter|terei|teria|junto|juntaria|fica|ficaria|da)|(?:e )?se eu (?:guardar|investir|aplicar|juntar|poupar)|(?:guardando|investindo|aplicando|juntando))\b/;
// "Simular 300 por mês por 24 meses", sem dizer que é investimento.
const JUST_VALUES = /^(?:simular|simule|simula) (?:(?:guardar|juntar|poupar|depositar|aplicar) )?(?:r\$ ?)?\d/;
const SAVING_VERB = /\b(?:guard|invest|aplic|junt|poup)\w+/;
// A poupança rende por outra regra, que não dá para calcular com a Selic.
const NOT_HERE = /\bpoupanca\b|\b\d{1,3} ?x\b|\bpor (?:dia|semana)\b/;
const RATE = /(\d{1,3}(?:[.,]\d{1,2})?) ?% ?(do cdi|da selic|(?:ao|por|a\.?) ?(?:mes|m\.?)(?![a-z])|(?:ao|por|a\.?) ?(?:ano|a\.?)(?![a-z]))?/;
const YEARS = /(\d{1,2}) anos?(?: e (?:(meio)|(\d{1,2}) mes(?:es)?))?/;
const MONTHS = /(\d{1,3}) mes(?:es)?\b/;
const MONTHLY = new RegExp(`(${MONEY_TEXT})(?: reais)? (?:(?:por|ao|todo|cada|a cada) mes\\b|mensais\\b|mensal\\b)`, 'i');
const AMOUNT = new RegExp(`(?:^|\\s)(${MONEY_TEXT})(?=\\s|$)`, 'i');

function parseRate(command) {
  const match = command.match(RATE);
  const value = match ? Number(match[1].replace(',', '.')) : 0;

  if (!match) {
    return null;
  }

  if (/cdi|selic/.test(match[2] || '')) {
    return { ofSelic: value };
  }

  return { annual: /m/.test(match[2] || '') ? ((1 + value / 100) ** 12 - 1) * 100 : value };
}

function parsePeriod(command) {
  const years = command.match(YEARS);

  if (years) {
    return Number(years[1]) * 12 + (years[2] ? 6 : Number(years[3] || 0));
  }

  const months = command.match(MONTHS);

  return months ? Number(months[1]) : null;
}

// "simular investimento 1000 mais 200 por mês por 2 anos a 10% ao ano". Sem período, mostra vários.
function parseInvestmentSimulation(text) {
  const command = normalizedCommand(text);

  const isQuestion = (QUESTION.test(command) && SAVING_VERB.test(command)) || JUST_VALUES.test(command);

  if (!(TRIGGER.test(command) || isQuestion) || NOT_HERE.test(command)) {
    return null;
  }

  const rate = parseRate(command);
  const withoutRate = command.replace(RATE, ' ');
  const monthly = withoutRate.match(MONTHLY);
  const withoutMonthly = withoutRate.replace(MONTHLY, ' ');
  const months = parsePeriod(withoutMonthly);
  const initial = withoutMonthly.replace(YEARS, ' ').replace(MONTHS, ' ').match(AMOUNT);
  const monthlyCents = toCents(monthly ? parsePositiveMoney(monthly[1]) : 0);
  const initialCents = toCents(initial ? parsePositiveMoney(initial[1]) : 0);

  if ((!monthlyCents && !initialCents) || (isQuestion && !monthlyCents && !months)) {
    return /^sim/.test(command) ? { error: true } : null;
  }

  return monthlyCents > toCents(MAX_VALUE) || initialCents > toCents(MAX_VALUE) || months === 0 || months > MAX_MONTHS ||
    (rate && !(((rate.annual ?? rate.ofSelic) > 0) && rate.annual !== Infinity && (rate.annual || 0) <= MAX_RATE && (rate.ofSelic || 0) <= 200))
    ? { error: true }
    : { initialCents, monthlyCents, months, rate };
}

function taxRate(months) {
  return INCOME_TAX.find(({ upToDays }) => months * DAYS_PER_MONTH <= upToDays).rate;
}

// Juros compostos com depósito no começo de cada mês. Cada depósito rende e paga imposto
// pelo tempo que ficou aplicado.
function simulateInvestment({ annualRate, initialCents = 0, monthlyCents = 0, months }) {
  const monthlyRate = (1 + annualRate / 100) ** (1 / 12) - 1;
  const deposits = [
    ...(initialCents ? [{ cents: initialCents, months }] : []),
    ...(monthlyCents ? Array.from({ length: months }, (_, index) => ({ cents: monthlyCents, months: months - index })) : []),
  ].map((deposit) => {
    const earned = deposit.cents * ((1 + monthlyRate) ** deposit.months - 1);

    return { cents: deposit.cents, earned, tax: earned * taxRate(deposit.months) / 100 };
  });
  const sum = (key) => Math.round(deposits.reduce((total, deposit) => total + deposit[key], 0));
  const investedCents = sum('cents');

  return { earnedCents: sum('earned'), investedCents, netCents: investedCents + sum('earned') - sum('tax'), taxCents: sum('tax') };
}

module.exports = { parseInvestmentSimulation, simulateInvestment };
