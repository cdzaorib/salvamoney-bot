'use strict';

const { merchantLabel } = require('../bank/merchant');
const { addMonthsIso, daysInMonth, parseIso } = require('./card-cycle');
const { formatShort, fromCents, normalizedCommand } = require('./finance-utils');
const { roundFriendly, savingsLadder } = require('./savings-ladder');
const { HARD_TO_CUT, MONTHS, matchingExpenses, paidExpenses } = require('./spending-habit');
const { sessionTag } = require('./user-data');

const MAX_SPOTS = 3;
const MIN_MONTHLY_CENTS = 5000;
// Comida e transporte são do dia a dia: dá para gastar menos, não para gastar pouco.
const EASY_CUT = 20;
const DAILY_CUT = 10;
const DAILY = new Set(['Alimentação', 'Transporte']);
// Mensalidade de academia não encolhe 20%, e "Outros" ninguém sabe o que é.
const NOT_A_SPOT = new Set([...HARD_TO_CUT, 'Academia', 'Outros']);
// Só avisa que passou do normal quando a diferença é grande de verdade.
const FAST_PACE = 1.25;
const MIN_EXCESS_CENTS = 3000;

const ABOUT_ONE = /\bgastando muito (?:com|em|de|no|na|nos|nas) (?:o |a |os |as |meu |minha )?(.{2,40}?)(?: (?:n?esse|n?este) mes| ultimamente)?$/;
const ABOUT_SAVING = /\b(?:economizar|gastando muito|melhorar (?:meus )?gastos)\b/;

// De dez em dez reais, para as contas da resposta baterem entre si.
const about = (cents) => `uns ${formatShort(Math.max(Math.round(cents / 1000), 1) * 1000)}`;
const sum = (items) => items.reduce((total, { cents }) => total + cents, 0);

function parseSpotsQuestion(text) {
  const command = normalizedCommand(text);
  const [, name] = command.match(ABOUT_ONE) || [];

  return name ? { name } : ABOUT_SAVING.test(command) ? {} : null;
}

// Os maiores gastos em que dá para mexer e quanto sobra com um corte pequeno.
function findSpots({ categories }) {
  return categories.filter(({ cents, nome }) => !NOT_A_SPOT.has(nome) && cents >= MIN_MONTHLY_CENTS).slice(0, MAX_SPOTS)
    .map(({ cents, nome }) => {
      const percent = DAILY.has(nome) ? DAILY_CUT : EASY_CUT;

      return { cents, cut: roundFriendly(cents * percent / 100, Math.floor), nome, percent };
    });
}

function resultLines(total, { incomeCents, profile, surplusCents }) {
  const lines = [`Somando tudo: *${formatShort(total)} por mês*, ou ${formatShort(total * 12)} por ano.`];

  if (surplusCents === null) {
    return incomeCents > 0 ? lines : [...lines, 'Me conte quanto você ganha e eu digo se isso é bom para a sua renda: *recebo 3000 todo dia 5*.'];
  }

  const after = surplusCents + total;
  const level = savingsLadder(incomeCents, profile.faixasEconomia).filter(({ cents }) => cents <= after).pop();

  if (after <= 0) {
    return [...lines, `Hoje faltam ${about(-surplusCents)} por mês. Com esses cortes, faltariam ${about(Math.max(-after, 1))}. Olhe também as contas fixas: plano de celular, internet e assinaturas.`];
  }

  return [...lines, `${surplusCents < 0 ? `Hoje faltam ${about(-surplusCents)} por mês; com esses cortes, sobrariam` : 'Com o que já sobra, você poderia guardar'} ${about(after)}${level ? `. Para a sua renda, isso é *${level.nivel}*` : ''}.`];
}

// Categoria que, neste mês, corre bem mais rápido que o costume.
function paceLine({ categories }, spent, today) {
  const { day, monthIndex, year } = parseIso(today);
  const share = day / daysInMonth(year, monthIndex);
  const [fast] = categories.filter(({ nome }) => !HARD_TO_CUT.has(nome))
    .map(({ cents, nome }) => ({ expected: cents * share, nome, now: spent.get(nome) || 0 }))
    .filter(({ expected, now }) => now > expected * FAST_PACE && now - expected >= MIN_EXCESS_CENTS)
    .sort((a, b) => (b.now - b.expected) - (a.now - a.expected));

  return fast ? `⚠️ Neste mês, *${fast.nome}* está acima do seu normal: ${formatShort(fast.now)} até hoje. O comum seria ${about(fast.expected)}.` : '';
}

function subscriptionLine(items) {
  return items.length
    ? `🔁 ${items.length === 1 ? 'Você tem 1 assinatura' : `Você tem ${items.length} assinaturas`}, ${formatShort(sum(items))} por mês. Cancelar o que você não usa é o corte mais fácil: *minhas assinaturas*.`
    : '';
}

function spotsMessage({ situation, spent, subscriptions }) {
  const { habit, today } = situation;
  const spots = findSpots(habit);
  const [first] = spots;
  const unknown = habit.categories.find(({ nome }) => nome === 'Outros');
  const extra = [
    paceLine(habit, spent, today),
    subscriptionLine(subscriptions),
    unknown && unknown.cents >= habit.cents * 0.2 ? `🗂️ ${about(unknown.cents).replace(/^u/, 'U')} por mês estão em *Outros*. Separe para eu achar mais: *organizar categorias*.` : '',
  ].filter(Boolean).join('\n');

  if (!first) {
    return [
      '✂️ *Onde dá para economizar*',
      'Seus gastos são quase todos com o essencial. O caminho é pagar menos pelas mesmas contas: plano de celular, internet, tarifa do banco e juros.',
      extra,
    ].filter(Boolean).join('\n\n');
  }

  return [
    '✂️ *Onde dá para economizar*',
    [
      `Pelo que você gastou ${habit.months === 1 ? 'no último mês' : `nos últimos ${habit.months} meses`}:`,
      ...spots.map(({ cents, cut, nome, percent }) => `• *${nome}*: ${about(cents)} por mês. Gastando ${percent}% a menos, sobram ${formatShort(cut)}.`),
    ].join('\n'),
    resultLines(spots.reduce((total, { cut }) => total + cut, 0), situation).join('\n'),
    extra,
    `Quer que eu avise quando passar? *me avise quando eu gastar mais de ${formatShort(first.cents - first.cut).replace('R$ ', '')} com ${first.nome.toLowerCase()}*`,
  ].filter(Boolean).join('\n\n');
}

// "Estou gastando muito com delivery?": compara com o mesmo pedaço dos meses anteriores.
function oneSpotMessage(name, { expenses, incomeCents, today }) {
  const matching = matchingExpenses(expenses, name);
  const month = `${today.slice(0, 7)}-01`;
  const until = (start) => `${start.slice(0, 7)}${today.slice(7)}`;
  const inMonth = (items, start) => items.filter(({ date }) => date.slice(0, 7) === start.slice(0, 7));
  const upToToday = (start) => sum(inMonth(matching, start).filter(({ date }) => date <= until(start)));
  const current = inMonth(matching, month);
  const spent = sum(current);
  const past = Array.from({ length: MONTHS }, (_, index) => addMonthsIso(month, -1 - index)).filter((start) => inMonth(expenses, start).length);
  const usual = past.length ? past.reduce((total, start) => total + upToToday(start), 0) / past.length : null;
  const label = `*${merchantLabel(name)}*`;

  if (!spent && !usual) {
    return `Não achei gastos com ${label} neste mês nem nos últimos.`;
  }

  const difference = usual === null ? 0 : spent - usual;
  const verdict = usual === null
    ? 'Ainda não tenho outro mês anotado para comparar.'
    : `${past.length === 1 ? 'No mês passado' : `Nos últimos ${past.length} meses`}, até o dia ${Number(today.slice(8))}, ${past.length === 1 ? 'foram' : 'a média foi'} ${formatShort(Math.round(usual))}.`;
  const isMore = difference >= Math.max(usual * (FAST_PACE - 1), MIN_EXCESS_CENTS / 2);
  const isLess = -difference >= Math.max(usual * (FAST_PACE - 1), MIN_EXCESS_CENTS / 2);

  return [
    `🔎 ${label} neste mês: *${formatShort(spent)}* em ${current.length === 1 ? '1 compra' : `${current.length} compras`}${incomeCents > 0 && spent / incomeCents >= 0.01 ? `, ${Math.round(spent / incomeCents * 100)}% da sua renda` : ''}.`,
    verdict,
    ...(usual === null ? [] : [isMore
      ? `⚠️ Está *${formatShort(Math.round(difference))} acima* do seu normal.`
      : isLess ? `👏 Está ${formatShort(Math.round(-difference))} abaixo do seu normal.` : '👍 Está dentro do seu normal.']),
    '',
    `Para ver as compras: *quanto gastei com ${name} esse mês?*`,
  ].join('\n');
}

// Responde "onde posso economizar?" com os gastos da própria pessoa. Null quando ainda não há
// um mês fechado para comparar.
function createSavingsSpots({ financeData, loadSituation, subscriptions }) {
  async function expensesSince(tag, from, to) {
    return paidExpenses(await financeData.listExpenses(tag, { from, to }));
  }

  return async function advise(session, text) {
    const question = parseSpotsQuestion(text);

    if (!question) {
      return null;
    }

    const tag = sessionTag(session);
    const situation = await loadSituation(tag);
    const { habit, incomeCents, month, today } = situation;

    if (question.name) {
      const expenses = await expensesSince(tag, addMonthsIso(month, -MONTHS), today);

      return { message: oneSpotMessage(question.name, { expenses, incomeCents, today }) };
    }

    if (!habit) {
      return null;
    }

    const spent = new Map();

    (await expensesSince(tag, month, today)).forEach(({ cat, cents }) => spent.set(cat, (spent.get(cat) || 0) + cents));

    return {
      cuts: findSpots(habit).map(({ cents, cut, nome, percent }) => ({
        categoria: nome, economiaMensal: fromCents(cut), gastoMedioMensal: fromCents(cents), percentualDeCorte: percent,
      })),
      message: spotsMessage({
        situation,
        spent,
        subscriptions: (await subscriptions.list(tag)).filter(({ grupo }) => grupo === 'assinatura'),
      }),
    };
  };
}

module.exports = { about, createSavingsSpots, findSpots, parseSpotsQuestion };
