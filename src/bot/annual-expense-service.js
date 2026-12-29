'use strict';

const {
  annualPlan, hasGuessedPlan, installmentsDue, isPaymentOf, nameMatches, parseAnnualExpense, parseDueAnswer, settleAnnual,
} = require('./annual-expense');
const { addDaysIso, addMonthsIso, isoFrom, parseIso, validDay } = require('./card-cycle');
const { VALUE_SLOT } = require('./command-builder');
const { MONTH_NAMES } = require('./date-text');
const { formatDateBr, formatShort, fromCents, normalizedCommand, parsePositiveMoney, toCents } = require('./finance-utils');
const { DETAIL_SLOT } = require('./missing-piece');
const { listSavings, newSaving } = require('./month-goal');
const { nextPayday, previousPayday } = require('./payday');
const { sessionTag } = require('./user-data');

const NODE = 'despesasAnuais';
const LIST = /^(?:(?:ver |mostrar |listar )?(?:minhas |as |meus |os )?(?:despesas|contas|gastos) anuais)$/;
const REMOVE = /^(?:remover|apagar|excluir|tirar|cancelar) (?:a |o )?(?:despesa|conta|gasto) anual (?:d[aeo] )?(.+)$/;
const PAID = /^(?:(?:eu )?ja )?paguei (?:o |a |meu |minha )?([^\d]+?)(?: (?:hoje|ontem|agora))?$/;
const PAID_AT_ONCE = /^(?:(?:eu )?paguei )?(?:o |a |meu |minha )?([^\d]+?) (?:(?:foi|paguei) )?(?:a vista|de uma vez(?: so)?)$/;
const JUST_PAID_DAYS = 45;
const HOW_TO = 'Mande o nome, o valor e quando vence. Exemplo: *despesa anual IPVA 1800 em janeiro*.';

function planLine({ due, missingCents, monthlyCents, overdue, remainingCents, savedNow }) {
  if (!remainingCents) {
    return '🎉 Você já guardou tudo.';
  }

  if (overdue) {
    return `⚠️ Venceu em ${formatDateBr(due)} e não achei o pagamento. Quando pagar, me avise.`;
  }

  if (savedNow > 0) {
    return missingCents ? `Neste mês faltam *${formatShort(missingCents)}*.` : 'A parte deste mês já está guardada ✅';
  }

  return monthlyCents >= remainingCents
    ? `Como está perto, separe *${formatShort(remainingCents)}* deste salário.`
    : `Para não apertar, guarde *${formatShort(monthlyCents)} por mês*.`;
}

function settledText({ isNew, item, usedCents }) {
  const { parcelas, valorParcela } = item.pagamento;
  const used = usedCents ? ` Usei ${formatShort(usedCents)} do que você tinha guardado para isso.` : '';
  const reserved = item.reservedCents ? [`Os outros ${formatShort(item.reservedCents)} guardados ficam para as próximas parcelas.`] : [];

  return isNew ? [
    `📅 *${item.nome}* deste ano: ${parcelas > 1 ? `1ª de ${parcelas} parcelas paga` : 'pago'} ✅${used}`,
    ...reserved,
    ...(hasGuessedPlan(item) ? [`Se ${formatShort(toCents(valorParcela))} era o valor todo, envie: *${item.nome} foi à vista*.`] : []),
    `O próximo é em ${formatDateBr(item.due)}. ${planLine(item)}`,
  ].join('\n') : [`📅 *${item.nome}*: mais uma parcela paga ✅${used}`, ...reserved].join('\n');
}

// Despesa que vem uma vez por ano, como IPVA e seguro: separa um pouco em cada salário e
// percebe quando ela foi paga, pelo banco, pela fatura ou por mensagem.
function createAnnualExpenseService({ dateUtils, financeData, now = () => new Date() }) {
  const today = () => dateUtils.todayIso(now());

  function lastPayday(profile) {
    const day = validDay(profile?.diaRecebimento);

    return day ? previousPayday(nextPayday(today(), day), day) : `${today().slice(0, 7)}-01`;
  }

  // Confere os pagamentos toda vez que lê. Repetir não muda nada, e apagar o lançamento do
  // pagamento devolve o que tinha sido usado da reserva.
  async function load(tag, { since = null } = {}) {
    const day = today();
    const from = addMonthsIso(`${day.slice(0, 7)}-01`, -3);
    const [saved, savingsNode, profile] = await financeData.readAll(tag, [NODE, 'economias', 'perfilFinanceiro']);
    const annual = Object.entries(saved || {}).filter(([, item]) => item?.nome && toCents(item.valor) > 0)
      .map(([id, item]) => ({ ...item, cents: toCents(item.valor), id }));
    const expenses = annual.length ? (await financeData.listExpenses(tag, { from, to: day })).filter(({ date }) => date <= day)
      .sort((a, b) => String(a.date).localeCompare(String(b.date))) : [];
    let savings = listSavings(savingsNode);
    const results = annual.map((item) => {
      const result = settleAnnual(item, { expenses, from, savings, today: day });

      savings = result.savings;

      return result;
    });
    const items = results.map(({ item }) => Object.assign(item, annualPlan(item, { savings, since: since || lastPayday(profile), today: day })));

    await financeData.commit(tag, Object.assign({}, ...results.map(({ changes }) => changes)));

    return {
      expenses, items: items.sort((a, b) => a.due.localeCompare(b.due)), savings, settled: results.map(({ settled }) => settled).filter(Boolean),
    };
  }

  // O que precisa sair deste salário: a despesa que vence agora ou a parte do mês de cada reserva.
  // `known` traz também o que o banco mostrou e ainda não foi lançado: já saiu da conta.
  async function commitments(tag, { expenses: known = [], payday, since }) {
    const { expenses, items, settled } = await load(tag, { since });
    const unsaved = known.filter(({ path }) => !path);
    const ofItem = (item) => (item.due < payday
      ? { atrasada: item.overdue, cents: item.remainingCents, date: item.due, desc: item.nome, tipo: 'anual' }
      : { cents: item.missingCents, date: today(), desc: item.nome, guardar: true, tipo: 'anual' });

    return {
      items: items.flatMap((item) => [
        ...installmentsDue(item, [...expenses, ...unsaved], { payday, today: today() }),
        ...(unsaved.some((expense) => isPaymentOf(expense, item, item.due)) ? [] : [ofItem(item)]),
      ]).filter(({ cents }) => cents > 0),
      labels: items.map(({ nome }) => nome),
      notes: settled.map(settledText),
    };
  }

  // Quanto separar em cada mês (AAAA-MM-DD) para todas elas. Depois do vencimento, começa a do ano seguinte.
  async function monthlyShare(tag) {
    const { items } = await load(tag);

    return (month) => items.reduce((total, { cents, due, monthlyCents }) =>
      total + (month.slice(0, 7) <= due.slice(0, 7) ? monthlyCents : Math.ceil(cents / 12)), 0);
  }

  async function afterExpense(session, { desc }) {
    const tag = sessionTag(session);
    const saved = Object.values((await financeData.read(tag, NODE)) || {});

    return saved.some((item) => item?.nome && nameMatches(desc, item.nome)) ? (await load(tag)).settled.map(settledText).join('\n\n') : '';
  }

  // Destino de "guardei 150 para IPVA" e de "usei 150 do IPVA", com valor negativo.
  async function deposit(session, { target, value }) {
    const tag = sessionTag(session);
    const item = (await load(tag)).items.find(({ nome }) => nameMatches(target, nome));

    if (!item) {
      return null;
    }

    const cents = toCents(value);
    const savedCents = item.balanceCents + cents;

    if (savedCents < 0) {
      return `Você tem ${formatShort(item.balanceCents)} guardados para *${item.nome}*, então não dá para tirar ${formatShort(-cents)}.`;
    }

    await financeData.note(tag, newSaving({ cents, destino: 'anual', now: now(), para: item.id, today: today() }));

    if (cents < 0) {
      return `Anotado. Tirei *${formatShort(-cents)}* do que você tinha guardado para *${item.nome}*. Ficaram ${formatShort(savedCents)}.`;
    }

    return [
      `Anotado ✅ *${formatShort(cents)}* guardados para *${item.nome}*.`,
      savedCents >= item.cents
        ? '🎉 Já dá para pagar tudo.'
        : `Você já tem ${formatShort(savedCents)} de ${formatShort(item.cents)}. Faltam ${formatShort(item.cents - savedCents)} até ${formatDateBr(item.due)}.`,
    ].join('\n');
  }

  async function add(session, { dia, exato, mes, nome, valor }) {
    const tag = sessionTag(session);
    const existing = (await load(tag)).items.find((item) => nameMatches(item.nome, nome) && nameMatches(nome, item.nome));
    const thisYear = isoFrom(parseIso(today()).year, mes - 1, dia);
    const passed = thisYear < today() && !(existing?.pagamento?.data > thisYear);
    const id = existing?.id || `a${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

    await financeData.note(tag, {
      [`${NODE}/${id}`]: {
        criadoEm: existing?.criadoEm || now().toISOString(),
        dia,
        mes,
        nome: existing?.nome || nome,
        // A data deste ano já passou: o que interessa é a do ano que vem.
        pagamento: passed ? { data: thisYear } : existing?.pagamento || null,
        valor,
      },
    });

    const item = (await load(tag)).items.find((candidate) => candidate.id === id);

    return [
      `📅 *${item.nome}* ${existing ? 'atualizado' : 'anotado'}: ${formatShort(item.cents)} por ano. Vence em ${formatDateBr(item.due)}${exato ? '' : ' (considerei o dia 10)'}.`,
      planLine(item),
      `Esse valor já sai do *quanto posso gastar?*. Quando guardar, me avise: *guardei ${Math.ceil(fromCents(item.monthlyCents || item.cents))} para ${item.nome}*.`,
    ].join('\n');
  }

  async function show(session) {
    const { items, settled } = await load(sessionTag(session));

    if (!items.length) {
      return `Você ainda não tem despesas anuais. ${HOW_TO}\nEu separo um pouco em cada salário para não pesar de uma vez.`;
    }

    const missing = items.reduce((total, { missingCents }) => total + missingCents, 0);

    return [
      '📅 *Suas despesas anuais*',
      ...items.flatMap((item) => [
        '',
        `*${item.nome}* · ${formatShort(item.cents)} · ${formatDateBr(item.due)}`,
        `${item.balanceCents ? `Guardado: ${formatShort(item.balanceCents)}. ` : ''}${planLine(item)}`,
      ]),
      ...(items.length > 1 && missing ? ['', `No total, separe *${formatShort(missing)}* deste salário.`] : []),
      ...settled.flatMap((item) => ['', settledText(item)]),
    ].join('\n');
  }

  async function remove(session, name) {
    const tag = sessionTag(session);
    const { items, savings } = await load(tag);
    const item = items.find(({ nome }) => nameMatches(nome, name));

    if (!item) {
      return 'Não achei essa despesa. Para ver todas: *despesas anuais*.';
    }

    // O dinheiro guardado continua guardado, só perde o destino.
    const own = savings.filter(({ destino, para }) => destino === 'anual' && para === item.id);

    await financeData.note(tag, {
      [`${NODE}/${item.id}`]: null,
      ...Object.fromEntries(own.map(({ id }) => [`economias/${id}/destino`, 'geral'])),
    });

    return `*${item.nome}* saiu das despesas anuais.${item.balanceCents ? ` Os ${formatShort(item.balanceCents)} que você guardou continuam nas suas economias.` : ''}`;
  }

  async function askPaid(session, name) {
    const item = (await load(sessionTag(session))).items.find(({ nome }) => nameMatches(name, nome));

    if (!item) {
      return null;
    }

    const { pagamento } = item;
    const isPlan = hasGuessedPlan(item) && today() <= addMonthsIso(pagamento.data, pagamento.parcelas);

    if (pagamento?.gasto && !isPlan && pagamento.data >= addDaysIso(today(), -JUST_PAID_DAYS)) {
      return `O pagamento de *${item.nome}* em ${formatDateBr(pagamento.data)} já está anotado ✅`;
    }

    const cents = isPlan ? toCents(pagamento.valorParcela) : item.cents;

    return {
      message: `Foi ${formatShort(cents)}? Responda *SIM* ou mande o valor que você pagou.`,
      pending: { acao: 'anual', nome: item.nome, valor: fromCents(cents) },
    };
  }

  // O valor menor era o preço todo deste ano, não a primeira parcela.
  async function paidAtOnce(session, name) {
    const tag = sessionTag(session);
    const item = (await load(tag)).items.find((candidate) => hasGuessedPlan(candidate) && nameMatches(name, candidate.nome));

    if (!item) {
      return await askPaid(session, name);
    }

    await financeData.note(tag, {
      [`${NODE}/${item.id}/pagamento/parcelas`]: 1,
      [`${NODE}/${item.id}/valor`]: item.pagamento.valorParcela,
    });

    return `Certo, *${item.nome}* deste ano custou ${formatShort(toCents(item.pagamento.valorParcela))}, à vista ✅ Não espero mais parcelas.`;
  }

  async function reply(session, pending, { no, text, yes }) {
    if (no) {
      return { clear: true, message: 'Tudo bem, não anotei nada.' };
    }

    if (pending.falta === 'mes') {
      const due = parseDueAnswer(text);

      return due ? { clear: true, message: await add(session, { ...due, nome: pending.nome, valor: pending.valor }) } : null;
    }

    const command = normalizedCommand(text).replace(/ reais$/, '');
    const value = yes ? pending.valor : /^(?:r\$ ?)?\d[\d.,]*$/.test(command) && parsePositiveMoney(command);

    return value ? { clear: true, expense: { desc: pending.nome, valor: value } } : null;
  }

  async function process(session, text) {
    const command = normalizedCommand(text);

    if (LIST.test(command)) {
      return await show(session);
    }

    if (REMOVE.test(command)) {
      return await remove(session, command.match(REMOVE)[1]);
    }

    if (PAID_AT_ONCE.test(command)) {
      return await paidAtOnce(session, command.match(PAID_AT_ONCE)[1]);
    }

    if (PAID.test(command)) {
      return await askPaid(session, command.match(PAID)[1]);
    }

    const parsed = parseAnnualExpense(text);

    if (!parsed) {
      return null;
    }

    if (parsed.falta === 'mes') {
      return {
        message: `Em que mês vence *${parsed.nome}*? Responda só o mês, como *janeiro*, ou a data, como *10/01*.`,
        pending: { acao: 'anual', falta: 'mes', nome: parsed.nome, valor: parsed.valor },
      };
    }

    if (parsed.falta === 'valor') {
      const { dia, exato, mes, nome } = parsed;

      return {
        message: `📅 *${nome}* pesa menos quando você separa um pouco por mês. Quanto é por ano? Responda só o valor.`,
        pending: { acao: 'valor', comando: `despesa anual ${nome} ${mes ? `${VALUE_SLOT} ${exato ? `dia ${dia}/${mes}` : `em ${MONTH_NAMES[mes - 1]}`}` : DETAIL_SLOT}` },
      };
    }

    return parsed.falta ? HOW_TO : await add(session, parsed);
  }

  return { afterExpense, commitments, deposit, load, monthlyShare, process, reply };
}

module.exports = { createAnnualExpenseService };
