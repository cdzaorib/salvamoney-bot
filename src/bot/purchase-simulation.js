'use strict';

const { BRL_AMOUNT, parseBrlCents } = require('./brl-cents');
const { settingsFromDue } = require('./card-bills');
const { addMonthsIso, computeCycle, validDay } = require('./card-cycle');
const { MESES } = require('./date-utils');
const { everydayCommand } = require('./everyday-phrases');
const { formatDateBr, formatShort, fromCents, normalizedCommand, plainValue, toCents } = require('./finance-utils');
const { incomeInfo } = require('./financial-planner');
const { joinPt, untilText, wholeReais } = require('./free-balance-service');
const { goalCents } = require('./month-goal');
const { MONTHS, monthlyHabit } = require('./spending-habit');
const { sessionTag } = require('./user-data');

const MAX_INSTALLMENTS = 72;
const MAX_AMOUNT_CENTS = 10000000000;
// Depois disso quase não há parcela anotada, e os meses ficam iguais.
const MONTHS_READ = 24;
const SLIM_SHARE = 0.05;
const AMOUNT = BRL_AMOUNT.source;
// "Posso comprar uma bicicleta?", sem parcelas, tem outra resposta.
const PREFIX = /^(?:simular compra(?:\s|$)|posso comprar .*\b\d{1,2} ?x\b)/;
const PATTERN = new RegExp(
  `^(?:simular compra|posso comprar) (${AMOUNT}) em (\\d{1,2})\\s*x` +
  `(?: (mes que vem))?(?: gastos (${AMOUNT}))?(?: guardando (${AMOUNT}))?(?: ou a vista (${AMOUNT}))?$`,
  'i'
);
const USAGE = [
  'Exemplo: *simular compra 1200 em 6x*.',
  'Dá para completar: *simular compra 1200 em 6x mês que vem gastos 1800 guardando 500 ou à vista 1100*.',
  'Em “gastos” vai quanto você costuma gastar por mês, sem as parcelas que já estão no SalvaMoney.',
].join('\n');

const sum = (items) => items.reduce((total, { value }) => total + toCents(value), 0);
const sumCents = (items) => items.reduce((total, { cents }) => total + cents, 0);
const lowest = (rows, valueOf) => rows.reduce((found, row) => (found && valueOf(found) <= valueOf(row) ? found : row), null);

function parsePurchaseSimulation(text) {
  const command = normalizedCommand(text).replace(/(\d) reais\b/g, '$1');
  if (!PREFIX.test(command)) return null;
  const match = command.match(PATTERN);
  // Com o nome do produto, a frase ainda vai ser traduzida para este comando.
  if (!match) return everydayCommand(text) ? null : { error: USAGE };

  const [, rawPrice, count, nextMonth, rawExpenses, rawGoal, rawCash] = match;
  const price = parseBrlCents(rawPrice);
  const installments = Number(count);
  const expenses = rawExpenses === undefined ? undefined : parseBrlCents(rawExpenses);
  const goal = rawGoal === undefined ? undefined : parseBrlCents(rawGoal);
  const cash = rawCash === undefined ? undefined : parseBrlCents(rawCash);
  if (installments < 1 || installments > MAX_INSTALLMENTS || price === null || price < installments ||
      cash === 0 || [price, expenses, goal, cash].some((value) => value === null || value > MAX_AMOUNT_CENTS)) {
    return { error: `Informe um valor válido e de 1 a ${MAX_INSTALLMENTS} parcelas de pelo menos R$ 0,01.\n${USAGE}` };
  }
  return { price, installments, nextMonth: Boolean(nextMonth), expenses, goal, cash };
}

function monthName(month) {
  return `${MESES[Number(month.slice(5, 7)) - 1]}/${month.slice(0, 4)}`;
}

function inText(month) {
  return monthName(month).toLowerCase();
}

function range(first, last) {
  if (first === last) {
    return monthName(first);
  }

  return first.slice(0, 4) === last.slice(0, 4) ? `${monthName(first).split('/')[0]} a ${inText(last)}` : `${monthName(first)} a ${inText(last)}`;
}

// `leftCents` já desconta a meta: é o mesmo "livre" de "quanto posso gastar?".
function leftText({ goal, leftCents, until = '' }) {
  if (leftCents >= 0) {
    return `sobram ${wholeReais(leftCents)}${until && ` ${until}`}`;
  }

  return leftCents + goal >= 0 ? `faltam ${formatShort(-leftCents)} para a meta` : `faltam ${formatShort(-(leftCents + goal))} para pagar tudo`;
}

function rowText({ budgetGap, installment, ...row }) {
  return [`+${formatShort(installment)}`, leftText(row), budgetGap > 0 && `${formatShort(budgetGap)} acima do orçamento`].filter(Boolean).join(' · ');
}

// Meses seguidos com o mesmo resultado viram uma linha só.
function rowLines(rows) {
  const groups = [];

  rows.forEach((row) => {
    const text = rowText(row);
    const last = groups[groups.length - 1];

    if (last?.text === text) {
      last.to = row.month;
    } else {
      groups.push({ from: row.month, text, to: row.month });
    }
  });

  return groups.map(({ from, text, to }) => `${range(from, to)}: ${text}`);
}

// Quando as parcelas param de apertar. Sem conhecer os gastos do dia a dia, mostra só quanto sobra.
function laterLine(rows, isShort, { balance, knowsHabit }) {
  const index = rows.findLastIndex(isShort) + 1;

  if (index >= rows.length) {
    return '';
  }

  const left = knowsHabit ? 'cabe' : `sobram ${wholeReais(rows[index].leftCents)} para o dia a dia`;

  if (index > 1 || !rows[0].isNow) {
    return `De ${inText(rows[index].month)} em diante, ${left}.`;
  }

  if (balance.semDia) {
    return `Se a primeira parcela for só no mês que vem, ${left}.`;
  }

  return `Se a primeira parcela vencer ${balance.esperandoSalario ? 'depois que o salário cair' : `depois do dia ${Number(balance.pagamento.slice(8))}`}, ${left}.`;
}

function verdictLines(rows, context) {
  const { balance, budget, hasBills, income, knowsHabit, pace } = context;
  const where = ({ isNow, month }) => (isNow ? 'Neste mês' : `Em ${inText(month)}`);
  const isUnpaid = ({ goal, leftCents }) => leftCents + goal < 0;
  const isShort = ({ leftCents }) => leftCents < 0;
  const unpaid = lowest(rows.filter(isUnpaid), ({ goal, leftCents }) => leftCents + goal);
  const short = lowest(rows.filter(isShort), ({ leftCents }) => leftCents);
  const over = lowest(rows.filter(({ budgetGap }) => budgetGap > 0), ({ budgetGap }) => -budgetGap);
  // Até o salário ainda vem o gasto de todo dia. Nos outros meses ele já foi descontado.
  const tightest = lowest(rows, ({ isNow, leftCents }) => leftCents - (isNow ? pace * balance.dias : 0));
  const perDay = Math.floor(rows[0].leftCents / balance.dias);
  const left = `${wholeReais(tightest.leftCents)}${tightest.until && ` ${tightest.until}`}`;
  const isSteady = !tightest.isNow && rows.every(({ leftCents }) => wholeReais(leftCents) === wholeReais(tightest.leftCents));
  const when = tightest.isNow ? 'Neste mês' : isSteady ? 'Por mês' : `No mês mais apertado, ${inText(tightest.month)}`;

  if (unpaid) {
    return ['🚫 *Não cabe.*', `${where(unpaid)} faltariam ${formatShort(-(unpaid.leftCents + unpaid.goal))} para pagar tudo.`, laterLine(rows, isUnpaid, context)];
  }

  if (short) {
    return ['⚠️ *Cabe nas contas, mas tira da sua meta.*',
      `${where(short)} faltariam ${formatShort(-short.leftCents)} para guardar os ${formatShort(short.goal)} que você planejou.`, laterLine(rows, isShort, context)];
  }

  if (!knowsHabit) {
    return ['🤔 *Depende dos seus gastos do dia a dia*, que ainda não conheço.',
      `${when}, sobrariam ${left} para ${hasBills ? '' : 'contas, '}mercado, transporte e o resto.`];
  }

  if (over) {
    return ['⚠️ *Passa do seu orçamento.*', `${where(over)} seriam ${formatShort(over.budgetGap)} acima dos ${formatShort(budget)} que você definiu.`];
  }

  if (rows[0].isNow && perDay < pace) {
    return ['⚠️ *Cabe, mas aperta agora.*', `Ficam ${wholeReais(perDay)} por dia ${rows[0].until}, e você costuma gastar ${wholeReais(pace)}.`];
  }

  return [tightest.leftCents < income * SLIM_SHARE ? '⚠️ *Cabe, mas fica justo.*' : '✅ *Cabe.*', `${when}, ainda sobram ${left}.`];
}

// Comprando hoje no cartão, quando vence a primeira parcela. Com mais de um cartão, vale o que dá mais prazo.
function firstInvoice(cards, today) {
  return cards.filter(Boolean).map((card) => ({ due: computeCycle(card, today)?.vencimento, name: card.apelido || '' }))
    .filter(({ due }) => due).sort((a, b) => b.due.localeCompare(a.due))[0] || null;
}

function firstInstallmentLine(invoice) {
  return invoice
    ? `No cartão${invoice.name ? ` *${invoice.name}*` : ''}, a primeira parcela vem na fatura de ${formatDateBr(invoice.due).slice(0, 5)}.`
    : 'No cartão, a primeira parcela pode cair só na próxima fatura. Para eu acertar o mês, conte: *meu cartão vence dia 12*.';
}

// "Posso comprar um celular de 1500 em 10x?": diz se cabe e mostra mês a mês. Até o salário vale o
// saldo livre; depois, a renda menos os gastos de sempre, as parcelas, as despesas anuais e a meta.
function createPurchaseSimulation({ annual, balances, dateUtils, financeData, now = () => new Date() }) {
  async function simulate(session, phone, command) {
    const tag = sessionTag(session);
    const today = dateUtils.todayIso(now());
    const current = `${today.slice(0, 7)}-01`;
    const [profile, fixed, goals] = await financeData.readAll(tag, ['perfilFinanceiro', 'fixos', 'metasEconomia']);
    const income = toCents(incomeInfo(profile).conservadora);

    if (income <= 0) {
      return 'Cadastre sua renda líquida antes de simular. Exemplo: recebo 3000 todo dia 5.';
    }

    const [expenses, annualShare, { balance, cards }] = await Promise.all([
      financeData.listExpenses(tag, {
        from: addMonthsIso(current, -MONTHS), to: addMonthsIso(current, Math.min(command.installments + 1, MONTHS_READ)),
      }),
      annual.monthlyShare(tag),
      balances.calculate(session, phone, { savingCents: command.goal ?? null }),
    ]);
    const invoice = command.nextMonth ? null : firstInvoice(cards.length ? cards : [settingsFromDue(validDay(profile.vencimentoCartao))], today);
    const startsNow = !command.nextMonth && !(invoice?.due >= balance.pagamento);
    const start = startsNow ? current : invoice ? `${invoice.due.slice(0, 7)}-01` : addMonthsIso(current, 1);
    const habit = monthlyHabit({ cards, expenses: expenses.filter(({ parcelaId }) => !parcelaId), fixed: fixed || {}, today });
    const fixedCents = sum(Object.values(fixed || {}).filter(Boolean));
    const usual = command.expenses ?? habit?.cents ?? null;
    const daily = usual === null ? 0 : Math.round(Math.max(usual - fixedCents, 0) / 30);
    const budget = toCents(profile.orcamentoMensal);

    function measure(month, cents, isNow = false) {
      const key = financeData.monthKeyOf(month);
      const items = expenses.filter(({ monthKey }) => monthKey === key);
      const planned = sum(items.filter(({ parcelaId }) => parcelaId));
      const spending = Math.max(usual ?? fixedCents, sum(items) - planned) + planned + cents;
      const goal = isNow ? balance.metaCents : command.goal ?? goalCents(profile, goals?.[key]);
      const reserve = annualShare(month);
      const bills = sumCents(balance.adiante.filter(({ date }) => date.slice(0, 7) === month.slice(0, 7)));

      return {
        bills: isNow ? 0 : bills,
        budgetGap: budget > 0 ? spending - budget : 0,
        goal,
        installment: cents,
        isNow,
        leftCents: isNow ? balance.livreCents - cents : income - spending - reserve - goal - bills,
        month,
        planned,
        reserve,
        until: isNow ? untilText(balance) : '',
      };
    }

    const each = Math.floor(command.price / command.installments);
    const rows = Array.from({ length: command.installments }, (_, index) =>
      measure(addMonthsIso(start, index), each + Number(index < command.price % command.installments), startsNow && index === 0));
    const { goal } = rows[rows.length - 1];
    const knowsHabit = usual !== null;
    const discounts = [
      command.expenses !== undefined && `os ${formatShort(usual)} de gastos por mês que você informou`,
      command.expenses === undefined && habit && `seus gastos de sempre (${formatShort(usual)} por mês, sem parcelas)`,
      !knowsHabit && fixedCents > 0 && `as contas fixas (${formatShort(fixedCents)})`,
      rows.some(({ planned }) => planned > 0) && 'as parcelas que já existem',
      rows.some(({ bills }) => bills > 0) && 'as contas a pagar que você anotou',
      rows.some(({ reserve }) => reserve > 0) && 'a reserva das despesas anuais',
      goal > 0 && `${formatShort(goal)} para a sua meta`,
    ].filter(Boolean);
    const [verdict, ...reasons] = verdictLines(rows, {
      balance, budget, hasBills: fixedCents > 0, income, knowsHabit, pace: (command.expenses === undefined && balance.ritmoCents) || daily,
    });
    const cash = command.cash === undefined ? null : measure(current, command.cash, true);
    const difference = command.price - command.cash;

    return [
      `${verdict} ${command.installments}x de ${formatShort(each)}.`,
      ...reasons,
      '',
      ...rowLines(rows),
      ...(cash ? [[
        `À vista hoje: ${formatShort(command.cash)}`,
        difference ? `${formatShort(Math.abs(difference))} a ${difference > 0 ? 'menos' : 'mais'} no total` : 'mesmo custo total', leftText(cash),
      ].join(' · ')] : []),
      '',
      ...(discounts.length ? [`Já descontei ${joinPt(discounts)}.`] : []),
      ...(knowsHabit ? [] : [`Para a conta exata, diga quanto costuma gastar por mês: *simular compra ${plainValue(fromCents(command.price))} em ${command.installments}x gastos 1800*.`]),
      `Ainda não anotei a compra.${command.nextMonth ? '' : ` ${firstInstallmentLine(invoice)}`}`,
    ].filter((line, index, all) => line || all[index - 1]).join('\n');
  }

  async function process(session, phone, text) {
    const command = parsePurchaseSimulation(text);

    return command && (command.error || await simulate(session, phone, command));
  }

  return { process };
}

module.exports = { createPurchaseSimulation };
