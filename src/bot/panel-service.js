'use strict';

const { splitExpensesByPaymentStatus } = require('../services/transaction-store');
const { addMonthsIso } = require('./card-cycle');
const { validCategories } = require('./categories');
const { firstName, toCents } = require('./finance-utils');
const { GROUPS, headline, hintLines, joinPt, paceLine, sourceLine } = require('./free-balance-service');
const { savedTowardsGoal } = require('./month-goal');
const { summarizeExpenses } = require('./monthly-summary-service');
const { planName } = require('./review-service');
const { sessionTag } = require('./user-data');

const UNDO_PATH = 'painel/desfazer';
const MONTHS_SHOWN = 6;
const MONTHS_READ = 24;
// Fatura e parcelas dividem a mesma cor na tela: as duas são compras que já foram feitas.
const PARTS = [['contas', ['conta', 'cobranca']], ['cartao', ['fatura', 'parcela']], ['anuais', ['anual']]];

function sumCents(items) {
  return items.reduce((total, { cents }) => total + cents, 0);
}

function freeView({ balance, bankFailed, notes }) {
  if (!balance) {
    return { bancoFalhou: bankFailed, faltaDado: true };
  }

  const { contas, livreCents, metaCents } = balance;
  const part = ([parte, tipos]) => {
    const itens = contas.filter(({ tipo }) => tipos.includes(tipo));
    const nome = joinPt(GROUPS.filter(([tipo]) => itens.some((item) => item.tipo === tipo)).map(([, label]) => label));

    return { cents: sumCents(itens), nome: nome.charAt(0).toUpperCase() + nome.slice(1), parte };
  };

  return {
    contas: contas.map(({ atrasada = false, cents, date, desc, guardar = false, tipo }) => ({
      atrasada, cents, data: date, guardar, nome: desc, parte: PARTS.find(([, tipos]) => tipos.includes(tipo))[0],
    })),
    dicas: [sourceLine(balance), ...hintLines(balance), ...notes],
    livreCents,
    partes: [...PARTS.map(part), { cents: metaCents, nome: 'Sua meta', parte: 'meta' }].filter(({ cents }) => cents > 0),
    ritmo: paceLine(balance),
    titulo: headline(balance),
  };
}

function reviewView({ id, linhas, opcoes, titulo }) {
  return {
    id, linhas, opcoes: opcoes.filter(({ acao }) => acao !== 'depois').map(({ acao, alvo = null, texto }) => ({ acao, alvo, texto })), titulo,
  };
}

// Só parcelas que ainda vão ser cobradas, do mês atual em diante.
function installmentsView(expenses, today) {
  const future = expenses.filter(({ date, parcelaId }) => parcelaId && date >= today);
  const lastMonth = new Map();

  future.forEach(({ date, parcelaId }) => lastMonth.set(parcelaId, [lastMonth.get(parcelaId) || '', date.slice(0, 7)].sort()[1]));

  const months = Array.from({ length: MONTHS_READ }, (_, index) => addMonthsIso(`${today.slice(0, 7)}-01`, index).slice(0, 7)).map((mes) => {
    const itens = future.filter(({ date }) => date.startsWith(mes)).map((expense) => ({
      cents: toCents(expense.value), fim: lastMonth.get(expense.parcelaId), nome: planName(expense),
      numero: Number(expense.parcelaNum) || null, total: Number(expense.parcelaTotal) || null,
    })).sort((a, b) => b.cents - a.cents || a.nome.localeCompare(b.nome));

    return { cents: sumCents(itens), itens, mes };
  });
  const later = months.slice(MONTHS_SHOWN).filter(({ cents }) => cents > 0);

  return {
    depois: later.length ? { ate: later[later.length - 1].mes, cents: sumCents(later) } : null,
    meses: months.slice(0, MONTHS_SHOWN),
    totalCents: sumCents(months),
  };
}

// As tags das outras pessoas não vão para a tela.
function goalView({ alvoCents, id, missingCents, monthlyCents, nome, people, percent, prazo = null, totalCents, waiting }) {
  return {
    alvoCents, esperando: waiting, faltaCents: missingCents, id, nome, pessoas: people.map(({ cents, eu, nome: pessoa }) => ({ cents, eu, nome: pessoa })),
    porMesCents: monthlyCents, porcento: percent, prazo, totalCents,
  };
}

// Reúne o que o bot já sabe em uma tela só. Não calcula nada por conta própria: usa os
// mesmos serviços da conversa, para o painel e o WhatsApp nunca mostrarem números diferentes.
function createPanelService({
  annual, balances, categories, dateUtils, financeData, goals, loadSituation, now = () => new Date(), review, subscriptions,
}) {
  async function snapshot(session, phone) {
    const tag = sessionTag(session);
    const today = dateUtils.todayIso(now());
    const month = `${today.slice(0, 7)}-01`;
    // Primeiro o banco: ele pode lançar compras que as outras partes precisam enxergar.
    const free = await balances.calculate(session, phone);
    const [issues, places, custom, expenses, named, yearly, situation, recurring] = await Promise.all([
      review.list(tag),
      categories.uncategorized(tag),
      financeData.read(tag, 'categorias'),
      financeData.listExpenses(tag, { from: month, to: addMonthsIso(month, MONTHS_READ - 1) }),
      goals.active(tag),
      annual.load(tag),
      loadSituation(tag),
      subscriptions.list(tag),
    ]);
    const monthExpenses = splitExpensesByPaymentStatus(expenses.filter(({ date }) => String(date).startsWith(today.slice(0, 7))));
    const spent = summarizeExpenses(monthExpenses.paidExpenses);
    // The panel may display its own user's records, but never exposes ids, tags,
    // bank reference fields or internal paths. Keep pending separate.
    const transactionView = (expense, status) => ({
      data: String(expense.date),
      nome: String(expense.desc || 'Gasto').slice(0, 160),
      categoria: String(expense.cat || 'Outros').slice(0, 60),
      cents: toCents(expense.value),
      status,
    });
    const transactions = [
      ...monthExpenses.paidExpenses.map((expense) => transactionView(expense, 'pago')),
      ...monthExpenses.pendingCommitments.map((expense) => transactionView(expense, 'pendente')),
    ].sort((a, b) => b.data.localeCompare(a.data));

    return {
      assinaturas: recurring.map(({ cents, day, grupo, label, mudou, varia }) => ({
        antesCents: mudou?.antes || null, cents, dia: day || null, grupo, nome: label, varia: Boolean(varia),
      })),
      atualizadoEm: now().toISOString(),
      categorias: validCategories(custom || {}),
      gastos: { categorias: spent.categories.map(({ name, value }) => ({ cents: toCents(value), nome: name })), mes: today.slice(0, 7), totalCents: toCents(spent.total) },
      livre: freeView(free),
      metas: {
        anuais: yearly.items.map(({ balanceCents, cents, due, missingCents, nome, overdue }) => ({
          alvoCents: cents, atrasada: overdue, faltaNoMesCents: missingCents, nome, totalCents: balanceCents, vence: due,
        })),
        comNome: named.map(goalView),
        mes: situation.goalCents ? { alvoCents: situation.goalCents, totalCents: Math.max(savedTowardsGoal(situation.savings, { from: month }), 0) } : null,
      },
      nome: firstName(session.name) || '',
      parcelas: installmentsView(expenses, today),
      transacoes: { itens: transactions.slice(0, 500), total: transactions.length },
      revisar: issues.map(reviewView),
      semCategoria: places.map(({ cents, expenses: list, key, label }) => ({ cents, chave: key, compras: list.length, nome: label })),
    };
  }

  const actions = {
    async categoria(tag, { categoria, chave, nova }) {
      const result = await categories.categorize(tag, String(chave || ''), String(categoria || '').slice(0, 40), {
        create: nova === true, undoPath: UNDO_PATH,
      });

      return result
        ? { desfazer: 'categoria', mensagem: `*${result.label}* fica em *${result.category}*. As próximas compras também.` }
        : { mensagem: 'Não deu para usar essa categoria. Tente outro nome.' };
    },
    async desfazer(tag, { de }, session) {
      if (de !== 'categoria') {
        return { mensagem: await review.undo(session) };
      }

      return { mensagem: await financeData.undo(tag, UNDO_PATH) ? 'Desfiz. Está como antes.' : 'Não há nada recente para desfazer.' };
    },
    async revisar(tag, { acao, alvo, id }) {
      const result = await review.resolve(tag, String(id || ''), String(acao || ''), alvo ? String(alvo) : undefined);

      return result ? { desfazer: 'revisar', mensagem: result.message } : { mensagem: 'Esse caso já tinha sido resolvido.' };
    },
  };

  async function act(session, phone, { tipo, ...data } = {}) {
    if (!Object.hasOwn(actions, tipo)) {
      return null;
    }

    return { ...await actions[tipo](sessionTag(session), data, session), painel: await snapshot(session, phone) };
  }

  return { act, snapshot };
}

module.exports = { createPanelService };
