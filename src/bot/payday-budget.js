'use strict';

const { BRL_AMOUNT, formatBrlCents, parseBrlCents } = require('./brl-cents');
const { isoFrom, parseIso, validDay } = require('./card-cycle');
const { formatDateBr, normalizedCommand } = require('./finance-utils');
const { hasValidAccessSession, sessionTag } = require('./user-data');

const DAY_MS = 86400000;
const MONEY = BRL_AMOUNT.source;
const COMMAND = new RegExp(
  `^(?:quanto posso gastar|saldo ate o pagamento) saldo (${MONEY})(?: extras (${MONEY}))?(?: guardando (${MONEY}))?$`, 'i'
);
const EXAMPLE = 'Informe o saldo disponível de hoje. Exemplo: quanto posso gastar saldo 1000 extras 150 guardando 200.';

function positiveCents(value) {
  const amount = Math.round(Number(value) * 100);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : 0;
}

function nextPayday(today, day) {
  const { year, monthIndex } = parseIso(today);
  const currentPayday = isoFrom(year, monthIndex, day);
  return today < currentPayday ? currentPayday : isoFrom(year, monthIndex + 1, day);
}

function plannedFixedItems(fixed, today, payday) {
  const { year, monthIndex } = parseIso(today);
  return [0, 1].flatMap((offset) => Object.values(fixed).flatMap((item) => {
    const day = validDay(item?.dia);
    const amount = positiveCents(item?.value);
    if (!day || !amount || !item.desc) return [];
    const date = isoFrom(year, monthIndex + offset, day);
    return date >= today && date < payday ? [{ date, amount, desc: item.desc }] : [];
  }));
}

function commitmentCents(items, fixed, today) {
  const matched = new Set();
  let total = 0n;
  for (const entry of fixed) {
    const idx = items.findIndex((expense, index) =>
      !matched.has(index) && !expense.parcelaId && entry.date === today && expense.date === entry.date &&
      normalizedCommand(expense.desc) === normalizedCommand(entry.desc) &&
      positiveCents(expense.value) === entry.amount);
    if (idx >= 0) matched.add(idx);
    // Um fixo lançado até hoje já deve estar refletido no saldo informado.
    if (idx < 0) total += BigInt(entry.amount);
  }
  for (const expense of items) {
    if (expense.parcelaId) total += BigInt(positiveCents(expense.value));
  }
  return total;
}

function createPaydayBudget({ dateUtils, listExpenses, now, userData }) {
  return async function paydayBudget(session, text) {
    const command = normalizedCommand(text);
    if (!/^(?:quanto posso gastar|saldo ate o pagamento)(?:\s+(?:saldo|ate)(?:\s|$)|$)/.test(command)) return null;
    if (!hasValidAccessSession(session)) return 'Entre na sua conta do SalvaMoney para calcular a folga até o pagamento.';
    const match = command.match(COMMAND);
    if (!match) return EXAMPLE;
    const [balance, extra, toSave] = match.slice(1).map((value) => value === undefined ? 0 : parseBrlCents(value));
    if ([balance, extra, toSave].includes(null)) return EXAMPLE;

    const tag = sessionTag(session);
    const [profile, fixed] = await Promise.all([
      userData.readChild(tag, 'perfilFinanceiro'),
      userData.readChild(tag, 'fixos'),
    ]);
    const payDay = validDay(profile?.diaRecebimento);
    if (!payDay) return 'Cadastre o dia do pagamento. Exemplo: recebo dia 5.';

    const today = dateUtils.todayIso(now());
    const payday = nextPayday(today, payDay);
    const days = Math.round((Date.parse(payday) - Date.parse(today)) / DAY_MS);
    const dates = [new Date(today + 'T12:00:00Z')];
    if (today.slice(0, 7) !== payday.slice(0, 7)) dates.push(new Date(payday + 'T12:00:00Z'));
    const months = await Promise.all(dates.map((date) => listExpenses({ date, group: session.group, user: session.user })));
    const items = months.flat().filter((expense) => expense.date >= today && expense.date < payday);
    const scheduled = commitmentCents(items, plannedFixedItems(fixed || {}, today, payday), today);
    const remaining = BigInt(balance) - scheduled - BigInt(extra) - BigInt(toSave);
    const window = Math.min(days, 7);
    const detail = remaining < 0
      ? `Faltam ${formatBrlCents(-remaining)} para cobrir o que foi separado.`
      : `Sobra estimada de ${formatBrlCents(remaining)} · ${formatBrlCents(remaining * BigInt(window) / BigInt(days))} para os próximos ${window} dia(s).`;
    return [
      `Até o próximo pagamento previsto em ${formatDateBr(payday)} (${days} dias).`,
      `Do saldo informado, separei ${formatBrlCents(scheduled)} para fixos e parcelas cadastrados, ${formatBrlCents(extra)} para extras e ${formatBrlCents(toSave)} para guardar.`,
      detail,
      'Use o saldo já atualizado e revise as parcelas marcadas para hoje. Inclua contas fora do SalvaMoney em “extras”.',
    ].join('\n');
  };
}

module.exports = { createPaydayBudget };
