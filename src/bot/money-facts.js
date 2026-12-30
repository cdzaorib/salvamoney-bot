'use strict';

const { addMonthsIso } = require('./card-cycle');
const { validCategories } = require('./categories');
const { formatShort, toCents } = require('./finance-utils');
const { forecastView } = require('./free-balance');
const { savedTowardsGoal } = require('./month-goal');
const { savingsLadder } = require('./savings-ladder');
const { sessionTag } = require('./user-data');

const STANDARD_CATEGORIES = new Set(validCategories([]));
const INSTALLMENT_MONTHS = 3;

// Categoria criada pela pessoa pode ter um nome só dela, então vira "Outras".
function safeCategory(name) {
  return STANDARD_CATEGORIES.has(name) ? name : 'Outras';
}

function reais(cents) {
  return Math.round(cents / 100);
}

function sumCents(items) {
  return items.reduce((total, { cents }) => total + cents, 0);
}

function nextInstallments(expenses, today) {
  const totals = {};

  expenses.filter(({ date, parcelaId }) => parcelaId && date >= today).forEach(({ date, value }) => {
    totals[date.slice(0, 7)] = (totals[date.slice(0, 7)] || 0) + toCents(value);
  });

  return Object.entries(totals).sort(([a], [b]) => a.localeCompare(b)).slice(0, INSTALLMENT_MONTHS).map(([mes, cents]) => ({ mes, total: reais(cents) }));
}

function biggestCategories({ categories }) {
  const totals = {};

  categories.forEach(({ cents, nome }) => {
    totals[safeCategory(nome)] = (totals[safeCategory(nome)] || 0) + cents;
  });

  return Object.entries(totals).sort(([, a], [, b]) => b - a).slice(0, 3).map(([categoria, cents]) => ({ categoria, porMes: reais(cents) }));
}

// O que a IA pode saber sobre o dinheiro da pessoa: só números, categorias prontas e prazos, como diz o
// aviso de consentimento. Nome de meta, conta, assinatura ou loja não entra. Os cálculos são os mesmos da conversa.
function createMoneyFacts({ annual, balances, dateUtils, financeData, goals, loadSituation, now = () => new Date(), review, subscriptions }) {
  return async function loadFacts(session) {
    const tag = sessionTag(session);
    const today = dateUtils.todayIso(now());
    // Primeiro o banco: ele pode lançar compras que as outras contas precisam enxergar.
    const { balance } = await balances.calculate(session, session.phone);
    const [situation, yearly, named, recurring, issues, expenses] = await Promise.all([
      loadSituation(tag),
      annual.load(tag),
      goals.active(tag),
      subscriptions.list(tag),
      review.list(tag),
      financeData.listExpenses(tag, { from: `${today.slice(0, 7)}-01`, to: addMonthsIso(today, INSTALLMENT_MONTHS) }),
    ]);
    const { goalCents, habit, incomeCents, month, profile, savings, surplusCents } = situation;
    const [good, better, best] = incomeCents > 0 ? savingsLadder(incomeCents, profile.faixasEconomia) : [];
    const monthly = recurring.filter(({ grupo }) => grupo === 'assinatura');
    const forecast = forecastView(balance);

    return {
      assinaturas: monthly.length ? { porMes: reais(sumCents(monthly)), quantidade: monthly.length } : null,
      ateOSalario: balance ? {
        contasSeparadas: reais(balance.contasCents), dias: balance.dias, livre: reais(balance.livreCents), metaSeparada: reais(balance.metaCents),
        pagamento: balance.pagamento, porDia: reais(balance.porDiaCents), ritmoPorDia: balance.ritmoCents ? reais(balance.ritmoCents) : null,
      } : null,
      despesasAnuais: yearly.items.length
        ? { quantidade: yearly.items.length, separarNesteMes: reais(yearly.items.reduce((total, { missingCents }) => total + missingCents, 0)) }
        : null,
      gastoMedio: habit ? {
        maiores: biggestCategories(habit), meses: habit.months, porMes: reais(habit.cents), sobraPorMes: surplusCents === null ? null : reais(surplusCents),
      } : null,
      guardarPorMes: good ? {
        bom: reais(good.cents), excelente: reais(best.cents), guardadoNesteMes: reais(Math.max(savedTowardsGoal(savings, { from: month }), 0)),
        meta: goalCents > 0 ? reais(goalCents) : null, muitoBom: reais(better.cents),
      } : null,
      metas: named.map(({ alvoCents, monthlyCents, prazo, totalCents }) => ({
        alvo: reais(alvoCents), guardado: reais(totalCents), porMes: monthlyCents ? reais(monthlyCents) : null, prazo: prazo ? prazo.slice(0, 7) : null,
      })),
      paraRevisar: issues.length,
      parcelas: nextInstallments(expenses, today),
      // Os mesmos números de ateOSalario, cada um com a sua natureza: observado, informado, calculado ou previsto.
      previsao: forecast ? {
        ate: forecast.ate,
        compromissos: { contas: reais(forecast.compromissos.contasCents), meta: reais(forecast.compromissos.metaCents), natureza: forecast.compromissos.natureza },
        dias: forecast.dias,
        gastoAtePagamento: forecast.gastoAtePagamento ? {
          diasDeHistorico: forecast.gastoAtePagamento.diasDeHistorico, natureza: forecast.gastoAtePagamento.natureza,
          ritmoPorDia: reais(forecast.gastoAtePagamento.ritmoPorDiaCents), valor: reais(forecast.gastoAtePagamento.cents),
        } : null,
        saldoDeHoje: { natureza: forecast.saldoDeHoje.natureza, valor: reais(forecast.saldoDeHoje.cents) },
        sobraNoPagamento: forecast.sobraNoPagamento ? { natureza: forecast.sobraNoPagamento.natureza, valor: reais(forecast.sobraNoPagamento.cents) } : null,
      } : null,
    };
  };
}

function money(value) {
  return formatShort(value * 100);
}

// Quando a IA falha ou cita um valor que não existe, a pessoa ainda recebe os números dela.
function factsMessage(facts) {
  const { ateOSalario: free, gastoMedio: habit, guardarPorMes: save, paraRevisar: pending } = facts || {};
  const lines = [
    free && (free.livre >= 0 ? `• Livre até o próximo salário: *${money(free.livre)}*` : `• Até o próximo salário, faltam *${money(-free.livre)}*`),
    habit && `• Gasto médio: ${money(habit.porMes)} por mês${habit.sobraPorMes > 0 ? `, e sobram uns ${money(habit.sobraPorMes)}` : ''}`,
    save && `• Guardar por mês: ${money(save.bom)} é bom, ${money(save.muitoBom)} é muito bom e ${money(save.excelente)} é excelente`,
    pending > 0 && `• Para conferir: ${pending} ${pending === 1 ? 'compra ou conta' : 'compras ou contas'} em *revisar*`,
  ].filter(Boolean);

  return lines.length ? [
    'Não consegui montar uma resposta segura para isso agora. Seus números de hoje:',
    ...lines,
    '',
    'Para detalhes: *quanto posso gastar?* ou *onde posso economizar?*',
  ].join('\n') : [
    'Para eu responder com os seus números, me conte quanto você recebe: *recebo 3000 todo dia 5*.',
    'Depois é só ir anotando os gastos: *gastei 30 no mercado*.',
  ].join('\n');
}

module.exports = { createMoneyFacts, factsMessage, safeCategory };
