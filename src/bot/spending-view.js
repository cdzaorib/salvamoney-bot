'use strict';

const { addMonthsIso, validDay } = require('./card-cycle');
const { formatDateBr, formatShort, normalizedCommand, toCents } = require('./finance-utils');
const { about, findSpots } = require('./savings-spots');
const { roundFriendly, savingsLadder } = require('./savings-ladder');
const { MONTHS, matchingExpenses, paidExpenses } = require('./spending-habit');
const { cleanLabel, normalizeText } = require('./text-utils');
const { sessionTag } = require('./user-data');

const CATEGORIES_SHOWN = 6;
const BIGGEST_SHOWN = 3;
const TEN_REAIS = 1000;
const PRICE = /^quanto (?:pago (?:de|com|n[oa]|em|pel[oa]|[oa])|(?:e|custa|vem|sai) (?:a |o )?(?:minha|meu)) (?:minha |meu )?(.{2,30}?)(?: (?:por|todo) mes)?$/;
// "Quanto é minha fatura?" tem resposta própria.
const NOT_A_BILL = /^(?:fatura|salario|renda|metas?|saldo|dividas?|reserva|limite|orcamento|parcelas?|cartao|media)\b/;

const toTen = (cents) => Math.round(cents / TEN_REAIS) * TEN_REAIS;
const sum = (items) => items.reduce((total, { cents }) => total + cents, 0);
const monthsText = (months) => (months === 1 ? 'No último mês' : `Nos últimos ${months} meses`);

function parseSpendingView(text) {
  const command = normalizedCommand(text);
  const [, name] = command.match(PRICE) || [];

  if (name) {
    return NOT_A_BILL.test(name) ? null : { action: 'price', name };
  }

  return {
    'maior gasto do mes': { action: 'biggest' },
    'minha media de gastos': { action: 'average' },
    'montar orcamento': { action: 'budget' },
  }[command] || null;
}

// Junta o que passa do limite de linhas em "Resto", para a lista sempre somar o total.
function shownCategories(categories) {
  const known = categories.filter(({ nome }) => nome !== 'Outros');
  const shown = known.slice(0, CATEGORIES_SHOWN);
  const rest = sum(categories) - sum(shown);

  return [...shown, ...(toTen(rest) > 0 ? [{ cents: rest, nome: 'Resto' }] : [])];
}

function averageMessage({ habit, incomeCents, surplusCents }) {
  if (!habit) {
    return 'Ainda não tenho um mês completo de gastos anotados para calcular a sua média. Por enquanto, veja como está este mês: *resumo do mês*.';
  }

  const left = surplusCents === null
    ? ['Me conte quanto você ganha e eu digo quanto sobra: *recebo 3000 todo dia 5*.']
    : surplusCents > 0
      ? [`Você recebe ${formatShort(incomeCents)}, então sobram *${about(surplusCents)} por mês*.`, 'Para usar bem essa sobra: *quanto devo guardar?*']
      : [`Você recebe ${formatShort(incomeCents)}, então ${surplusCents < 0 ? `faltam *${about(-surplusCents)} por mês*` : 'não sobra nada'}.`, 'Para ver onde cortar: *onde posso economizar?*'];

  return [
    '📊 *Seu mês normal*',
    `${monthsText(habit.months)} você gastou *${about(habit.cents)} por mês*:`,
    ...shownCategories(habit.categories).map(({ cents, nome }) => `• ${nome}: ${formatShort(toTen(cents))}`),
    '',
    ...left,
  ].join('\n');
}

// Sem histórico, a regra conhecida é o ponto de partida; os números próprios vêm depois de um mês.
function starterBudget({ incomeCents, profile }) {
  const share = (percent) => formatShort(roundFriendly(incomeCents * percent / 100));
  const [good] = savingsLadder(incomeCents, profile.faixasEconomia);

  return [
    `🧮 *Um começo para a sua renda de ${formatShort(incomeCents)}*`,
    `• até ${share(50)} para o essencial: casa, comida, transporte e saúde`,
    `• até ${share(30)} para o que você quer: lazer, roupas, delivery`,
    `• ${share(20)} para guardar e pagar dívidas`,
    '',
    `Se for muito agora, comece guardando ${formatShort(good.cents)}: para a sua renda, já é *bom*.`,
    'Com um mês de gastos anotados, eu refaço com os seus números.',
  ].join('\n');
}

// O gasto médio de cada categoria, com um corte pequeno onde dá para mexer, e o que guardar.
function budgetMessage(situation) {
  const { goalCents, habit, incomeCents, profile, surplusCents } = situation;

  if (!incomeCents) {
    return 'Para montar o orçamento, preciso saber quanto você ganha: *recebo 3000 todo dia 5*. Depois envie *montar orçamento* de novo.';
  }

  if (!habit) {
    return starterBudget(situation);
  }

  const spots = findSpots(habit);
  const lines = shownCategories(habit.categories).map(({ cents, nome }) => {
    const cut = spots.find((spot) => spot.nome === nome)?.cut || 0;

    return { cents: toTen(cents - cut), hoje: cut ? cents : null, nome };
  });
  const room = surplusCents + sum(spots.map(({ cut }) => ({ cents: cut })));
  const fits = savingsLadder(incomeCents, profile.faixasEconomia).filter(({ cents }) => cents <= room).pop();
  const saving = goalCents > 0 ? goalCents : fits?.cents || (room > 0 ? roundFriendly(room / 2, Math.floor) : 0);
  const left = incomeCents - saving - sum(lines);
  const [first] = spots;
  const limit = first && lines.find(({ nome }) => nome === first.nome);

  return [
    `🧮 *Orçamento para a sua renda de ${formatShort(incomeCents)}*`,
    ...(saving ? [`• *Guardar: ${formatShort(saving)}*${goalCents > 0 ? ' (sua meta)' : fits ? `, que é *${fits.nivel}* para você` : ''}`] : []),
    ...lines.map(({ cents, hoje, nome }) => `• ${nome}: ${hoje ? 'até ' : ''}${formatShort(cents)}${hoje ? ` (hoje são ${about(hoje)})` : ''}`),
    '',
    left >= 0
      ? `Sobram ${formatShort(left)} para o que aparecer no mês.`
      : `Ainda faltam ${formatShort(-left)} para fechar a conta. Olhe primeiro as contas maiores: aluguel, plano de celular, internet e juros.`,
    ...(saving && !(goalCents > 0) ? [`Para usar como meta: *guardar ${formatShort(saving).replace('R$ ', '')} por mês*.`] : []),
    ...(limit ? [`Para eu avisar quando passar: *me avise quando eu gastar mais de ${formatShort(limit.cents).replace('R$ ', '')} com ${limit.nome.toLowerCase()}*.`] : []),
  ].join('\n');
}

function biggestMessage(expenses) {
  const [first, ...others] = [...expenses].sort((a, b) => b.cents - a.cents).slice(0, BIGGEST_SHOWN);

  if (!first) {
    return 'Você ainda não anotou gastos neste mês. Para anotar: *gastei 50 no mercado*.';
  }

  return [
    `Seu maior gasto neste mês foi *${first.desc}*: ${formatShort(first.cents)} em ${formatDateBr(first.date).slice(0, 5)} (${first.cat}).`,
    ...(others.length ? [`Depois ${others.length === 1 ? 'vem' : 'vêm'} ${others.map(({ cents, desc }) => `${desc}, ${formatShort(cents)}`).join(' e ')}.`] : []),
    'Para ver tudo por categoria: *resumo do mês*.',
  ].join('\n');
}

// "Quanto pago de internet?": a conta cadastrada, a última vez e a média.
function priceMessage(name, { expenses, fixed, today }) {
  const label = cleanLabel(name);
  const words = normalizeText(name).split(/\s+/);
  const registered = Object.values(fixed || {}).find((item) => item?.desc && words.every((word) => normalizeText(item.desc).includes(word)));
  const found = matchingExpenses(expenses, name).sort((a, b) => b.date.localeCompare(a.date));
  const month = `${today.slice(0, 7)}-01`;
  const past = found.filter(({ date }) => date < month);
  const months = new Set(past.map(({ date }) => date.slice(0, 7))).size;

  if (!registered && !found.length) {
    return `Não achei nenhum pagamento de *${label}*. Quando pagar, anote assim: *paguei 120 de ${name}*.`;
  }

  return [
    `💡 *${label}*`,
    ...(registered ? [`Conta fixa: ${formatShort(toCents(registered.value))} por mês${validDay(registered.dia) ? `, todo dia ${validDay(registered.dia)}` : ''}.`] : []),
    ...(found.length ? [`Última vez: ${formatShort(found[0].cents)} em ${formatDateBr(found[0].date).slice(0, 5)}.`] : []),
    ...(months > 1 ? [`Média: ${formatShort(Math.round(sum(past) / months))} por mês, nos ${months} meses em que apareceu.`] : []),
  ].join('\n');
}

// Perguntas sobre para onde o dinheiro vai: a média, o orçamento, o maior gasto e quanto custa cada conta.
function createSpendingView({ dateUtils, financeData, loadSituation, now = () => new Date() }) {
  const today = () => dateUtils.todayIso(now());

  async function expensesFrom(tag, from) {
    return paidExpenses(await financeData.listExpenses(tag, { from, to: today() }));
  }

  return {
    async process(session, text) {
      const command = parseSpendingView(text);

      if (!command) {
        return null;
      }

      const tag = sessionTag(session);
      const month = `${today().slice(0, 7)}-01`;
      const actions = {
        average: async () => averageMessage(await loadSituation(tag)),
        biggest: async () => biggestMessage(await expensesFrom(tag, month)),
        budget: async () => budgetMessage(await loadSituation(tag)),
        price: async () => priceMessage(command.name, {
          expenses: await expensesFrom(tag, addMonthsIso(month, -MONTHS)),
          fixed: await financeData.read(tag, 'fixos'),
          today: today(),
        }),
      };

      return await actions[command.action]();
    },
  };
}

module.exports = { createSpendingView, parseSpendingView };
