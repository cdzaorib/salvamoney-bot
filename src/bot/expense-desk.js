'use strict';

const { isCountableExpense, isImported, withPlainName } = require('../services/transaction-store');
const { expenseRecord, installmentRecords, planDesc, withoutPlan } = require('./expense-record');
const { fromCents, toCents } = require('./finance-utils');
const { sessionTag } = require('./user-data');

// O que o painel faz com um gasto: criar, corrigir, apagar e recuperar. São as regras da conversa, sem o texto dela: cada
// pedido devolve o que aconteceu, ou em `code` por que não aconteceu.
//   shared        é parte de uma conta dividida: quem manda no valor é a cobrança
//   imported      veio pronto do banco ou da fatura: só a categoria muda
//   installments  é uma parcela: o valor e o dia são os da compra
//   card_bill     é o pagamento da fatura: as compras dela já foram anotadas
//   future        o dia ainda não chegou
// Tudo o que muda aqui volta com "desfazer" no WhatsApp.
const METHODS = { cartao: 'cartao', debito: 'debito', dinheiro: 'dinheiro', pix: 'pix' };
const isOnCard = ({ cartaoId, conta, meioPagamento, origem, parcelaId }) => conta === METHODS.cartao || origem === 'fatura_csv' || meioPagamento === METHODS.cartao || Boolean(cartaoId || parcelaId);
const paymentOf = (expense) => ({ cardId: expense.cartaoId || null, method: isOnCard(expense) ? METHODS.cartao : METHODS[expense.meioPagamento] || null });
const nameOf = (expense) => (expense.parcelaId ? withoutPlan(expense.desc) : expense.desc) || 'Gasto';

// O que dá para mudar neste gasto agora. `bill` é a conta dividida de que ele faz parte, se fizer.
function limitsOf(expense, bill) {
  const isFree = !bill?.isFixed && !isImported(expense);

  return {
    canDelete: !bill?.isKept,
    canDeletePlan: Boolean(expense.parcelaId) && !bill?.isPlanKept,
    editable: ['category', ...(isFree ? ['description', 'payment', ...(expense.parcelaId ? [] : ['cents', 'date'])] : [])],
    reason: bill?.isFixed ? 'shared' : isImported(expense) ? 'imported' : 'installments',
  };
}

function createExpenseDesk({ categoryFor, dateUtils, financeData, followUps = async () => [], isCardBill, now = () => new Date(), removeCopy = async () => {}, sharedBills, trash }) {
  const today = () => dateUtils.todayIso(now());
  const byDate = (a, b) => String(a.date).localeCompare(String(b.date)) || a.id.localeCompare(b.id);

  // Todos os gastos da pessoa, de qualquer mês, e as contas divididas de que eles fazem parte.
  async function open(tag) {
    const [months, billOf] = await Promise.all([financeData.read(tag, 'gastos'), sharedBills(tag)]);
    const expenses = Object.entries(months || {}).flatMap(([monthKey, items]) => Object.entries(items || {}).filter(([, item]) => isCountableExpense(item))
      .map(([id, item]) => ({ ...withPlainName(item), id, monthKey, path: `gastos/${monthKey}/${id}` })));
    const planOf = (expense) => (expense.parcelaId ? expenses.filter(({ parcelaId }) => parcelaId === expense.parcelaId).sort(byDate) : [expense]);

    return { billOf, find: (isIt) => expenses.filter(isIt).sort(byDate)[0] || null, planOf };
  }

  const viewOf = ({ billOf, planOf }, expense) => (expense ? { bill: billOf(expense), expense, plan: expense.parcelaId ? planOf(expense) : null } : null);

  async function get(session, isIt) {
    const book = await open(sessionTag(session));

    return viewOf(book, book.find(isIt));
  }

  // ─── CRIAR ────────────────────────────────────────────────
  // `id` vem do pedido: o mesmo pedido, repetido, encontra o que já foi criado.
  const isFrom = (id) => (expense) => expense.id === id || expense.parcelaId === id;

  async function create(session, { category, cents, date, description, id, installments = 1, payment }) {
    const tag = sessionTag(session);
    const book = await open(tag);

    if (book.find(isFrom(id))) {
      return { changed: false, notes: [] };
    }

    if (date > today()) {
      return { code: 'future' };
    }

    if (await isCardBill(session, description, payment)) {
      return { code: 'card_bill' };
    }

    const { cardId = null, method = null } = payment || {};
    const about = {
      at: now().toISOString(), cardId, category: category || await categoryFor(session, description), day: date || today(), desc: description, source: 'painel', user: session.user,
    };
    const isSingle = installments < 2;
    const records = isSingle
      ? [expenseRecord({ ...about, isCard: method === METHODS.cartao, method: method === METHODS.cartao ? null : method, value: fromCents(cents) })]
      : installmentRecords({ ...about, count: installments, planId: id, totalCents: cents });

    await financeData.note(tag, Object.fromEntries(records.map((record, index) => [`gastos/${financeData.monthKeyOf(record.date)}/${isSingle ? id : `${id}_p${index + 1}`}`, record])));

    return { changed: true, notes: await followUps(session, { cat: about.category, data: about.day, desc: description, origem: 'painel', valor: fromCents(cents) }, { isSingle }) };
  }

  // ─── CORRIGIR ─────────────────────────────────────────────
  function paymentFields({ cardId, method }, isPlan) {
    const isCard = method === METHODS.cartao;

    return { cartaoId: isCard ? cardId : null, conta: isCard && !isPlan ? METHODS.cartao : null, meioPagamento: isCard ? null : method };
  }

  // Só o que é diferente do que já está gravado. Mandar o formulário inteiro sem mexer em nada não é uma mudança.
  function differences(expense, wanted) {
    const saved = { category: expense.cat || 'Outros', cents: toCents(expense.value), date: expense.date || '', description: nameOf(expense), payment: paymentOf(expense) };

    return Object.fromEntries(Object.entries(wanted).filter(([name, value]) => value !== null && JSON.stringify(value) !== JSON.stringify(saved[name])));
  }

  // O nome, a categoria e o cartão são da compra inteira: em uma compra parcelada, mudam em todas as parcelas.
  function fieldsFor(item, { category, cents, date, description, payment }) {
    return {
      ...(category === undefined ? {} : { cat: category }),
      // Na conta que foi dividida e voltou inteira para quem pagou, o total da compra é o mesmo valor.
      ...(cents === undefined ? {} : { value: fromCents(cents), ...(item.valorBruto === undefined ? {} : { valorBruto: fromCents(cents) }) }),
      ...(date === undefined ? {} : { date }),
      ...(description === undefined ? {} : { desc: item.parcelaId ? planDesc(description, item.parcelaNum, item.parcelaTotal) : description }),
      ...(payment === undefined ? {} : paymentFields(payment, Boolean(item.parcelaId))),
    };
  }

  async function change(session, isIt, wanted) {
    const tag = sessionTag(session);
    const book = await open(tag);
    const expense = book.find(isIt);

    if (!expense) {
      return { code: 'not_found' };
    }

    const view = viewOf(book, expense);
    const changes = differences(expense, wanted);
    const { editable, reason } = limitsOf(expense, view.bill);
    const blocked = Object.keys(changes).filter((name) => !editable.includes(name));

    if (blocked.length || (expense.parcelaId && changes.payment && changes.payment.method !== METHODS.cartao)) {
      return { code: reason, view };
    }

    if (changes.date > today()) {
      return { code: 'future', view };
    }

    if (changes.description && await isCardBill(session, changes.description, changes.payment || paymentOf(expense))) {
      return { code: 'card_bill', view };
    }

    if (!Object.keys(changes).length) {
      return { changed: false, view };
    }

    const month = changes.date ? financeData.monthKeyOf(changes.date) : expense.monthKey;
    const items = book.planOf(expense);

    if (month === expense.monthKey) {
      await financeData.note(tag, Object.fromEntries(items.flatMap((item) => Object.entries(fieldsFor(item, changes)).map(([name, value]) => [`${item.path}/${name}`, value]))));
    } else {
      // Cada mês tem a própria lista: com outro mês, o gasto muda de lugar com tudo o que já tinha.
      await financeData.note(tag, { [expense.path]: null, [`gastos/${month}/${expense.id}`]: { ...await financeData.read(tag, expense.path), ...fieldsFor(expense, changes) } });
      await removeCopy(session, expense);
    }

    return { changed: true, view: await get(session, ({ id }) => id === expense.id) };
  }

  // ─── APAGAR E RECUPERAR ───────────────────────────────────
  const keptOf = async (tag, isIt) => (await trash.list(tag)).find(({ expenses }) => expenses.some(isIt)) || null;

  // `which` só vale para uma compra parcelada: esta parcela (one), as de hoje em diante (remaining) ou todas (all).
  async function remove(session, isIt, which = 'one') {
    const tag = sessionTag(session);
    const book = await open(tag);
    const expense = book.find(isIt);

    if (!expense) {
      const batch = await keptOf(tag, isIt);

      return batch ? { batch, changed: false } : { code: 'not_found' };
    }

    if (which !== 'one' && !expense.parcelaId) {
      return { code: 'not_installments' };
    }

    const chosen = which === 'one' ? [expense] : book.planOf(expense).filter(({ date }) => which === 'all' || String(date) >= today());

    if (chosen.some((item) => book.billOf(item)?.isKept)) {
      return { code: 'shared', view: viewOf(book, expense) };
    }

    if (!chosen.length) {
      return { batch: null, changed: false };
    }

    await financeData.note(tag, await trash.takeOut(tag, chosen));

    for (const item of chosen) {
      await removeCopy(session, item);
    }

    return { batch: await keptOf(tag, ({ id }) => id === chosen[0].id), changed: true };
  }

  async function restore(session, isIt) {
    const tag = sessionTag(session);
    const batch = await keptOf(tag, isIt);

    if (batch) {
      await financeData.note(tag, await trash.bringBack(tag, batch));
    }

    const view = await get(session, isIt);

    return view ? { changed: Boolean(batch), view } : { code: 'not_found' };
  }

  return { change, create, get, isFrom, listDeleted: async (session) => await trash.list(sessionTag(session)), remove, restore, sharedBills };
}

module.exports = { METHODS, createExpenseDesk, limitsOf, nameOf, paymentOf };
