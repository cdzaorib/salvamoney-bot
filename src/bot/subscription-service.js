'use strict';

const { findBrand } = require('../bank/brands');
const { merchantKey, sameMerchant } = require('../bank/merchant');
const { shortHash } = require('../bank/pluggy-client');
const { nameMatches } = require('./annual-expense');
const { addDaysIso, addMonthsIso, validDay } = require('./card-cycle');
const { formatCents, fromCents, normalizedCommand, toCents } = require('./finance-utils');
const { LATE_DAYS, SUBSCRIPTION_CATEGORIES, findRecurring, withFixed } = require('./recurring');
const { sessionTag } = require('./user-data');

const NODE = 'assinaturas';
const HISTORY_MONTHS = 6;
const NEWS_DAYS = 35;
// O aviso de aumento continua no fechamento por uma semana, para não sumir se a pessoa pedir de novo.
const REPEAT_DAYS = 6;

const NAMES = '(?:assinaturas?|mensalidades?|cobrancas recorrentes|gastos recorrentes)';
const LIST = new RegExp(`^(?:(?:ver |mostrar |listar |quais (?:sao )?(?:as )?|que )?(?:minhas |as )?${NAMES}(?: (?:que )?(?:eu )?(?:tenho|pago|ativas))?|quanto (?:eu )?(?:gasto|pago) (?:com|de|em) (?:minhas )?${NAMES}(?: por mes)?|(?:teve|houve|tem) (?:algum )?aumentos?(?: (?:de preco )?(?:nas|de|em) (?:minhas )?(?:assinaturas|mensalidades|contas))?)$`);
const IGNORE = [
  /^(?:ignorar|esquecer|remover|tirar|apagar|excluir) (?:a |da lista a )?(?:assinatura|mensalidade) (?:d[aeo] )?(.+)$/,
  /^(.+?) nao (?:e|era) (?:uma )?(?:assinatura|mensalidade)$/,
];
const RESTORE = /^(?:acompanhar|voltar|mostrar) (?:a )?(?:assinatura|mensalidade) (?:d[aeo] )?(.+)$/;
const CANCEL = /^cancelar (?:a |minha )?(?:assinatura|mensalidade) (?:d[aeo] )?(.+)$/;
// Sem a palavra "assinatura", só vale para nome conhecido: "cancelar cobrança" é outra coisa.
const CANCEL_NAMED = /^(?:(?:quero|vou|queria|preciso|como|devo)(?: faco para| faz para| posso)? )?cancel(?:a|ar|e|o) (?:a |o |minha |meu )?(.{2,30})$/;

function parseSubscriptionCommand(text) {
  const command = normalizedCommand(text);
  const ignored = IGNORE.map((pattern) => command.match(pattern)).find(Boolean);

  if (LIST.test(command)) {
    return { action: 'list' };
  }

  if (ignored) {
    return { action: 'ignore', name: ignored[1] };
  }

  if (RESTORE.test(command)) {
    return { action: 'restore', name: command.match(RESTORE)[1] };
  }

  if (CANCEL.test(command)) {
    return { action: 'cancel', name: command.match(CANCEL)[1] };
  }

  const [, named] = command.match(CANCEL_NAMED) || [];

  return named && findBrand(named)?.assinatura ? { action: 'cancel', name: named } : null;
}

function changeLine({ cents, label, mudou }) {
  const difference = cents - mudou.antes;

  return difference > 0
    ? `🔺 *${label}* subiu de ${formatCents(mudou.antes)} para ${formatCents(cents)} por mês. São ${formatCents(difference * 12)} a mais por ano.`
    : `🔻 *${label}* baixou de ${formatCents(mudou.antes)} para ${formatCents(cents)} por mês.`;
}

function itemLine({ cents, day, label, mudou, varia }, index) {
  return `${index + 1}. ${label} · ${varia ? 'uns ' : ''}${formatCents(cents)}${day ? ` · dia ${day}` : ''}${mudou ? ` · ${cents > mudou.antes ? '🔺' : '🔻'} era ${formatCents(mudou.antes)}` : ''}`;
}

// Acha o que se repete todo mês, avisa quando muda de valor e separa o dinheiro antes do salário.
function createSubscriptionService({ dateUtils, financeData, now = () => new Date() }) {
  const today = () => dateUtils.todayIso(now());

  function isIgnored(rules, { cents, key }) {
    return rules.some(({ chave, valor }) => chave === key && (!valor || Math.abs(toCents(valor) - cents) <= cents * 0.1));
  }

  // `expenses` traz o que o banco mostrou e ainda não foi lançado.
  async function load(tag, { activeFrom, expenses = [], fixed = null } = {}) {
    const day = today();
    const [history, savedFixed, saved, annual] = await Promise.all([
      financeData.listExpenses(tag, { from: addMonthsIso(day, -HISTORY_MONTHS), to: day }),
      fixed || financeData.read(tag, 'fixos'),
      financeData.read(tag, NODE),
      financeData.read(tag, 'despesasAnuais'),
    ]);
    const rules = Object.values(saved?.ignoradas || {}).filter(Boolean);
    // IPVA em três parcelas não é mensalidade.
    const annualNames = Object.values(annual || {}).map((item) => item?.nome).filter(Boolean);

    return {
      fixed: savedFixed || {},
      items: withFixed(findRecurring([...history, ...expenses.filter(({ path }) => !path)], day, activeFrom), savedFixed)
        .filter((item) => !isIgnored(rules, item) && !annualNames.some((name) => nameMatches(item.label, name))),
      warned: saved?.avisos || {},
    };
  }

  // O que ainda vai ser cobrado até o próximo salário. Conta fixa já entra por outro caminho. Sem o banco,
  // `unseenFrom` é o dia da última conta que a pessoa fez: a cobrança de antes já saiu do saldo, e a de
  // depois que não foi anotada continua separada.
  async function upcoming(tag, { expenses, fixed, payday, today: day, unseenFrom = null }) {
    const [activeFrom] = [addDaysIso(day, -LATE_DAYS), unseenFrom].filter(Boolean).sort();
    const { items } = await load(tag, { activeFrom, expenses, fixed });
    const isUnpaid = ({ fixo, nextDate, noCartao }) => !fixo && nextDate < payday && (noCartao || !unseenFrom || nextDate >= unseenFrom);

    return {
      items: items.filter(isUnpaid).map(({ cents, label, nextDate, noCartao }) => ({
        cents, date: nextDate < day ? day : nextDate, desc: label, noCartao, tipo: 'conta',
      })),
      labels: items.map(({ label }) => label),
      // Quem recebe cada conta fixa: "Joao da Silva" é o aluguel, mesmo depois do reajuste.
      recebedores: Object.fromEntries(items.filter(({ fixo }) => fixo).map(({ fixo, label }) => [fixo.id, label])),
    };
  }

  async function warn(tag, { items, warned }) {
    const day = today();
    const idOf = ({ cents, key }) => shortHash(`${key}|${cents}`, 16);
    const fresh = items.filter((item) => item.mudou && item.mudou.data >= addDaysIso(day, -NEWS_DAYS) &&
      (!warned[idOf(item)] || warned[idOf(item)].data >= addDaysIso(day, -REPEAT_DAYS)));

    await financeData.commit(tag, Object.fromEntries(fresh.filter((item) => !warned[idOf(item)])
      .map((item) => [`${NODE}/avisos/${idOf(item)}`, { data: day, nome: item.label, valor: fromCents(item.cents) }])));

    return fresh.map(changeLine);
  }

  // Aumentos e quedas para o fechamento da semana, inclusive no que o banco acabou de mostrar.
  async function news(tag, expenses) {
    return await warn(tag, await load(tag, { expenses }));
  }

  // Quem anota "netflix 59,90" fica sabendo do aumento na hora.
  async function afterExpense(session, { desc }) {
    const key = merchantKey(desc);

    if (!findBrand(key)?.assinatura) {
      return '';
    }

    const tag = sessionTag(session);
    const { items, warned } = await load(tag);

    return (await warn(tag, { items: items.filter((item) => item.key === key && item.lastDate === today()), warned })).join('\n');
  }

  // Assinaturas primeiro, depois as outras contas que se repetem.
  async function list(tag) {
    const { fixed, items } = await load(tag);
    // Assinatura cadastrada como conta fixa, mas sem cobrança anotada ainda.
    const registered = Object.entries(fixed).filter(([id, item]) => item?.desc && toCents(item.value) > 0 &&
      !items.some(({ fixo }) => fixo?.id === id) && (findBrand(merchantKey(item.desc))?.assinatura || SUBSCRIPTION_CATEGORIES.has(item.cat)))
      .map(([id, item]) => ({
        cents: toCents(item.value), day: validDay(item.dia), fixo: { desatualizado: false, id, nome: item.desc }, grupo: 'assinatura',
        key: merchantKey(item.desc), label: item.desc, mudou: null, varia: false,
      }));
    const all = [...items.map((item) => ({ ...item, day: Number(item.lastDate.slice(8)) })), ...registered];
    const inGroup = (grupo) => all.filter((item) => item.grupo === grupo).sort((a, b) => b.cents - a.cents);

    return [...inGroup('assinatura'), ...inGroup('conta').filter(({ fixo, mudou }) => !fixo || mudou)];
  }

  async function show(session) {
    const items = await list(sessionTag(session));

    if (!items.length) {
      return [
        'Ainda não encontrei cobranças que se repetem.',
        'Eu reconheço uma mensalidade depois de três meses seguidos (ou dois, para Netflix, Spotify e outras conhecidas).',
        'Para cadastrar agora: *fixo Netflix 55,90 dia 10*.',
      ].join('\n');
    }

    const subscriptions = items.filter(({ grupo }) => grupo === 'assinatura');
    const bills = items.slice(subscriptions.length);
    const total = subscriptions.reduce((sum, { cents }) => sum + cents, 0);
    const outdated = items.filter(({ fixo }) => fixo?.desatualizado);
    const names = outdated.map(({ cents, fixo }) => `*${fixo.nome}* para ${formatCents(cents)}`).join(' e ');

    return {
      message: [
        subscriptions.length ? [
          '🔁 *Suas assinaturas*', '', ...subscriptions.map(itemLine), '',
          `Total: *${formatCents(total)} por mês*, ou ${formatCents(total * 12)} por ano.`,
        ] : [],
        bills.length ? ['🧾 *Contas que se repetem todo mês*', '', ...bills.map((item, index) => itemLine(item, subscriptions.length + index))] : [],
        ['Já separo esses valores quando você pergunta *quanto posso gastar?*', `Se algum não se repete: *ignorar assinatura ${items.length}*.`],
        outdated.length ? [`Quer que eu atualize a conta fixa ${names}? Responda *SIM*.`] : [],
      ].filter((lines) => lines.length).map((lines) => lines.join('\n')).join('\n\n'),
      ...(outdated.length ? {
        pending: { acao: 'assinaturas', fixos: Object.fromEntries(outdated.map(({ cents, fixo }) => [fixo.id, fromCents(cents)])) },
      } : {}),
    };
  }

  async function reply(session, pending, { no, yes }) {
    if (no) {
      return { clear: true, message: 'Tudo bem, deixei as contas fixas como estavam.' };
    }

    if (!yes) {
      return null;
    }

    const tag = sessionTag(session);
    const fixed = (await financeData.read(tag, 'fixos')) || {};
    const changes = Object.entries(pending.fixos || {}).filter(([id]) => fixed[id]);

    await financeData.commit(tag, Object.fromEntries(changes.map(([id, value]) => [`fixos/${id}/value`, value])));

    return { clear: true, message: changes.length ? 'Pronto ✅ Contas fixas atualizadas com o valor novo.' : 'Essa conta fixa não existe mais.' };
  }

  async function ignore(session, name) {
    const tag = sessionTag(session);
    const items = await list(tag);
    const item = /^\d+$/.test(name) ? items[Number(name) - 1] : items.find(({ label }) => sameMerchant(label, name));

    if (!item) {
      return 'Não achei essa assinatura. Para ver todas: *minhas assinaturas*.';
    }

    if (!item.lastDate) {
      return `*${item.label}* está cadastrada como conta fixa. Para tirar: *apagar fixo ${item.label}*.`;
    }

    // Com duas cobranças no mesmo lugar, só a escolhida sai da lista.
    const isOnly = items.filter(({ key }) => key === item.key).length === 1;
    const valor = isOnly ? null : fromCents(item.cents);

    await financeData.commit(tag, {
      [`${NODE}/ignoradas/${shortHash(`${item.key}|${valor || ''}`, 16)}`]: { chave: item.key, nome: item.label, valor },
    });

    return `Certo, *${item.label}* não aparece mais como assinatura. Para voltar: *acompanhar assinatura ${item.label}*.`;
  }

  async function cancel(session, name) {
    const item = (await list(sessionTag(session))).find(({ label }) => sameMerchant(label, name));

    return [
      ...(item ? [`Sem *${item.label}*, sobram ${formatCents(item.cents)} por mês, ou ${formatCents(item.cents * 12)} por ano.`] : []),
      'Eu não consigo cancelar por você: isso é feito no site ou aplicativo dela. Depois que a cobrança parar, ela sai da lista sozinha.',
    ].join('\n');
  }

  async function restore(session, name) {
    const tag = sessionTag(session);
    const ignored = Object.entries((await financeData.read(tag, `${NODE}/ignoradas`)) || {}).filter(([, item]) => item && sameMerchant(item.nome, name));

    await financeData.commit(tag, Object.fromEntries(ignored.map(([id]) => [`${NODE}/ignoradas/${id}`, null])));

    return ignored.length ? `Pronto, voltei a acompanhar *${ignored[0][1].nome}*.` : 'Essa assinatura não estava ignorada.';
  }

  async function process(session, text) {
    const command = parseSubscriptionCommand(text);

    if (!command) {
      return null;
    }

    const actions = {
      cancel: () => cancel(session, command.name),
      ignore: () => ignore(session, command.name),
      list: () => show(session),
      restore: () => restore(session, command.name),
    };

    return await actions[command.action]();
  }

  return { afterExpense, list, news, process, reply, upcoming };
}

module.exports = { createSubscriptionService, parseSubscriptionCommand };
