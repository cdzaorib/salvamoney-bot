'use strict';

const { isPendingChargeCommitment } = require('../services/transaction-store');
const { bankWarnings } = require('./bank-sync-service');
const { formatCents, formatDateBr, normalizedCommand, toCents } = require('./finance-utils');
const { billLines, headline, hintLines, missingData, paceLine, setAsideLine, sourceLine } = require('./free-balance-service');
const { sessionTag } = require('./user-data');
const { expensesInPeriod, weeklyPeriods } = require('./weekly-report-service');

const COMMAND = /^(?:(?:meu|o|ver|fazer|quero|quero ver|ver o|fazer o|quero o|quero ver o) )?fechamento(?: (?:semanal|da semana|da minha semana|financeiro))?$/;
const QUESTION_MINUTES = 48 * 60;
const BIG_CHANGE = 200;
const REPEATED = new Set([
  'cobranca_repetida', 'compra_e_parcelas', 'compra_inteira', 'duplicada', 'fatura_como_gasto', 'gasto_repetido',
  'parcela_repetida', 'parcelamento_repetido',
]);

function isWeeklyClosingCommand(text) {
  return COMMAND.test(normalizedCommand(text));
}

function sumCents(expenses) {
  return expenses.reduce((total, { value }) => total + toCents(value), 0);
}

function comparison(cents, previousCents) {
  if (!previousCents) {
    return '';
  }

  const change = Math.round(((cents - previousCents) / previousCents) * 100);

  if (Math.abs(change) < 1) {
    return ', igual à semana anterior';
  }

  return change > BIG_CHANGE
    ? ', bem mais que na semana anterior'
    : `, ${Math.abs(change)}% ${change > 0 ? 'a mais' : 'a menos'} que na semana anterior`;
}

function topCategory(expenses) {
  const totals = new Map();

  expenses.forEach(({ cat, value }) => totals.set(cat || 'Outros', (totals.get(cat || 'Outros') || 0) + toCents(value)));

  return [...totals].sort(([nameA, a], [nameB, b]) => b - a || nameA.localeCompare(nameB))[0];
}

function weekLines(expenses, periods) {
  const paid = expenses.filter((expense) => !isPendingChargeCommitment(expense));
  const week = expensesInPeriod(paid, periods.current);

  if (!week.length) {
    return ['📆 Nenhum gasto registrado nos últimos 7 dias.'];
  }

  const [category, cents] = topCategory(week);

  return [
    `📆 Gastos da semana: *${formatCents(sumCents(week))}*${comparison(sumCents(week), sumCents(expensesInPeriod(paid, periods.previous)))}.`,
    `Pesou mais: ${category}, com ${formatCents(cents)}.`,
  ];
}

function bankLines(sync) {
  const news = sync?.plan?.importadas || [];
  const count = news.length === 1 ? 'uma compra' : `${news.length} compras`;

  return [
    ...(sync?.snapshot ? bankWarnings(sync.snapshot) : []),
    ...(!news.length ? [] : [sync.applied
      ? `🏦 Lancei ${count} do banco (${formatCents(sumCents(news))}).`
      : `🏦 Já considerei ${count} do banco que você não lançou (${formatCents(sumCents(news))}). Para lançar: *conciliar banco*.`]),
  ];
}

function uncategorizedLine(places) {
  const count = places.reduce((total, { expenses }) => total + expenses.length, 0);

  return count ? `📂 ${count === 1 ? 'Uma compra está' : `${count} compras estão`} sem categoria. Para organizar: *organizar categorias*.` : '';
}

function doubtText(issues) {
  const one = issues.length === 1;

  if (issues.every(({ tipo }) => REPEATED.has(tipo))) {
    return `🔎 Há ${one ? 'uma compra' : `${issues.length} compras`} com possível duplicidade.`;
  }

  return `🔎 Há ${one ? 'um lançamento' : `${issues.length} lançamentos`} para você conferir.`;
}

// Junta banco, fatura e lançamentos manuais e mostra o que pede atenção antes do salário.
function createWeeklyClosingService({
  balances, bankSync, categories, dateUtils, financeData, now = () => new Date(), review, subscriptions,
}) {
  // `canAsk` diz se a resposta "SIM" da pessoa vai mesmo chegar a esta pergunta.
  async function compose(session, phone, { canAsk = true, suggestWeekly = false } = {}) {
    const tag = sessionTag(session);
    const sync = await bankSync.refresh(session, phone);
    const { balance, bankFailed, expenses, notes } = await balances.calculate(session, phone, { sync });
    const [issues, uncategorized, priceChanges] = await Promise.all([
      review.list(tag), categories.uncategorized(tag), subscriptions.news(tag, expenses),
    ]);
    const periods = weeklyPeriods(dateUtils, now());
    const isEmpty = !balance && !issues.length && !expensesInPeriod(expenses, { ...periods.current, start: periods.previous.start }).length;

    if (isEmpty) {
      return null;
    }

    const bills = balance ? billLines(balance) : [];
    const day = (iso) => formatDateBr(iso).slice(0, 5);
    const sections = [
      [`📊 *Fechamento da semana* · ${day(periods.current.start)} a ${day(periods.current.end)}`],
      balance ? [headline(balance), setAsideLine(balance), paceLine(balance)] : [missingData(bankFailed)],
      bills.length ? ['🧾 *O que vence até lá*', ...bills] : [],
      [...weekLines(expenses, periods), uncategorizedLine(uncategorized)],
      ...notes.map((note) => [note]),
      priceChanges,
      [...bankLines(sync), ...(balance ? [sourceLine(balance), ...hintLines(balance)] : [])],
      suggestWeekly ? ['Para receber isto toda semana: *ativar fechamento semanal*.'] : [],
      issues.length ? [`${doubtText(issues)} ${canAsk ? 'Quer revisar? Responda *SIM*.' : 'Para revisar, envie *revisar*.'}`] : [],
    ];

    return {
      message: sections.map((lines) => lines.filter(Boolean).join('\n')).filter(Boolean).join('\n\n'),
      ...(issues.length && canAsk ? { pending: { acao: 'fechamento', validadeMin: QUESTION_MINUTES } } : {}),
    };
  }

  async function process(session, phone, text) {
    if (!isWeeklyClosingCommand(text)) {
      return null;
    }

    const preference = await financeData.read(sessionTag(session), 'preferencias/relatorioSemanal');

    return await compose(session, phone, { suggestWeekly: preference?.ativo !== true }) || missingData(false);
  }

  return { compose, process };
}

module.exports = { createWeeklyClosingService, isWeeklyClosingCommand };
