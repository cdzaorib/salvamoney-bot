'use strict';

const { samePayee } = require('../bank/bill-kinds');
const { daysBetween, isBillDescription } = require('../bank/classify');
const { isCardPurchase, isPendingChargeCommitment } = require('../services/transaction-store');
const { paysBill, unpaidBills } = require('./bill-payment');
const { invoiceOf, isSameInvoice } = require('./card-bill-name');
const { cardBills, invoicePayments, unnotedBills, unseenPayments } = require('./card-bills');
const { addDaysIso, addMonthsIso } = require('./card-cycle');
const { chargesIn, confirmedPayments, shareOut } = require('./charge-list');
const { fromCents, toCents } = require('./finance-utils');
const { savedTowardsGoal } = require('./month-goal');
const { payOneOffs } = require('./one-off-bill');
const { fixedOccurrences } = require('./payday');

// O banco leva alguns dias para mostrar um pagamento.
const BANK_DELAY_DAYS = 5;
const CARD_HABIT_DAYS = 60;
const OVERDUE_DAYS = 20;
const PACE_DAYS = 28;
const PACE_MIN_DAYS = 14;
const PACE_MIN_EXPENSES = 8;
// Os gastos chegam aqui de dois meses para trás até dois para a frente.
const WINDOW_MONTHS = 2;

function sumCents(items) {
  return items.reduce((total, { cents }) => total + cents, 0);
}

function expenseTotal(expenses) {
  return expenses.reduce((total, { value }) => total + toCents(value), 0);
}

// Quem pagou a conta dividida desembolsou o valor cheio, não só a parte dele.
function paidCents({ value, valorBruto }) {
  return toCents(valorBruto ?? value);
}

// ─── GASTOS FIXOS ─────────────────────────────────────────
// A última cobrança no cartão diz em qual fatura a próxima entra.
function lastOnCard({ desc }, expenses, today) {
  return expenses.filter((expense) => isCardPurchase(expense) && !expense.parcelaId && expense.date <= today &&
    daysBetween(expense.date, today) <= CARD_HABIT_DAYS && samePayee(expense.desc, desc))
    .sort((a, b) => b.date.localeCompare(a.date))[0] || null;
}

// Desde que dia uma conta vencida e sem pagamento ainda conta. Com o saldo informado, desde a leitura:
// ou ela ainda vai sair, ou saiu e a pessoa não anotou. Sem saldo, desde o último salário.
function unpaidSince({ data, tipo }, { previousPayday, today }) {
  if (tipo === 'banco') {
    return addDaysIso(today, -BANK_DELAY_DAYS);
  }

  return (tipo === 'renda' ? previousPayday : data) || today;
}

// Passados esses dias, só dá para dizer que ela não foi paga quando o banco mostrou o pagamento do mês anterior.
function overdueBills(bills, expenses, isSeen) {
  const paidByAccount = expenses.filter((expense) => isSeen(expense) && expense.conta !== 'cartao');

  return unpaidBills(bills, expenses).filter((item) => paidByAccount.some((expense) => paysBill(expense, { ...item, date: addMonthsIso(item.date, -1) })));
}

// ─── RITMO ────────────────────────────────────────────────
// Gasto médio por dia nas últimas semanas, sem o que se repete, parcelas e a compra que foge do padrão.
function dailyPace(expenses, recurring, today) {
  const start = addDaysIso(today, 1 - PACE_DAYS);
  const values = expenses.filter((expense) => expense.date >= start && expense.date <= today && !expense.parcelaId &&
    !isPendingChargeCommitment(expense) && !isBillDescription(expense.desc) &&
    !recurring.some((name) => name && samePayee(name, expense.desc)));
  const first = values.map(({ date }) => date).sort()[0];
  const days = first ? daysBetween(first, today) + 1 : 0;

  if (values.length < PACE_MIN_EXPENSES || days < PACE_MIN_DAYS) {
    return null;
  }

  const total = expenseTotal(values);
  const biggest = Math.max(...values.map(({ value }) => toCents(value)));

  return Math.round((biggest > total * 0.4 ? total - biggest : total) / days);
}

// ─── CONTA PRINCIPAL ──────────────────────────────────────
// No dia da leitura, a hora decide. Um gasto com data marcada pode ter sido anotado bem antes dela.
// `jaSaiu` são os pagamentos que a pessoa disse que tinham saído antes, mesmo anotados depois.
function isAfterReading({ data, em, jaSaiu }, date, savedAt, id) {
  return !jaSaiu?.has(id) && (date > data || (date === data && Date.parse(savedAt) > Date.parse(em)));
}

function leftAfter(reading, { createdAt, date, id, origem, paidAt }) {
  // A compra importada guarda a hora da conferência, não a hora em que aconteceu.
  return origem === 'banco' ? date > reading.data : isAfterReading(reading, String(paidAt || date).slice(0, 10), paidAt || createdAt, id);
}

// O que saiu da conta depois que o saldo foi lido e, por isso, ainda não está nele.
function spentAfter(reading, expenses, payments) {
  return expenses.filter((expense) => !isCardPurchase(expense) && leftAfter(reading, expense))
    .reduce((total, expense) => total + paidCents(expense), 0) +
    sumCents(payments.filter((payment) => isAfterReading(reading, payment.date, payment.em, payment.id)));
}

function savedAfter(reading, savings) {
  return sumCents(savings.filter(({ date, em }) => isAfterReading(reading, date, em)));
}

// O que os amigos devolveram depois da leitura: o dinheiro voltou para a conta e o saldo lido não sabia.
function receivedAfter({ data, em }, sentCharges) {
  const isAfter = (payment) => (em ? Date.parse(payment.em) > Date.parse(em) : String(payment.em).slice(0, 10) > data);

  return sumCents(chargesIn(sentCharges).flatMap(confirmedPayments).filter(isAfter));
}

// Quem pagou a conta inteira sem ter parte nela não tem gasto anotado, mas o dinheiro saiu da conta dele.
// Aqui a saída entra só na conta do que sobra: nas listas não aparece um gasto de R$ 0,00.
function outflowsWithoutShare(splits, expenses, today) {
  const [from, to] = [addMonthsIso(today, -WINDOW_MONTHS), addMonthsIso(today, WINDOW_MONTHS)];

  return Object.entries(splits || {}).flatMap(([id, split]) => {
    if (!split?.data || (split.gastoIds || []).length) {
      return [];
    }

    const count = Number(split.parcelas) || 1;

    return shareOut(toCents(split.valorTotal), count).map((cents, index) => ({
      createdAt: split.criadoEm,
      date: addMonthsIso(split.data, index),
      desc: split.descricao,
      divisaoId: id,
      id: `${id}_p${index + 1}`,
      value: 0,
      valorBruto: fromCents(cents),
      ...(split.cartaoId ? { cartaoId: split.cartaoId } : {}),
      ...(count > 1 ? { parcelaId: id, parcelaNum: index + 1, parcelaTotal: count } : {}),
    })).filter(({ date, parcelaNum, valorBruto }) => valorBruto > 0 && date >= from && date <= to &&
      // Se a parte que ninguém pagou voltou para ele, o gasto de verdade já carrega o valor que saiu.
      !expenses.some((expense) => expense.divisaoId === id && (count === 1 || Number(expense.parcelaNum) === parcelaNum)));
  });
}

function availableBase({ bank, expenses, incomeCents, informed, isSeen, movedCents, payments, previousPayday, savings, sentCharges, today }) {
  const settled = expenses.filter((expense) => !isPendingChargeCommitment(expense) && expense.date <= today);
  const accounts = (bank?.accounts || []).filter(({ balanceCents, kind, savings }) =>
    kind === 'BANK' && !savings && balanceCents !== null);

  if (accounts.length) {
    const balance = accounts.reduce((total, { balanceCents }) => total + balanceCents, 0);
    const missing = settled.filter((expense) => !isSeen(expense));
    // Se o banco já mostrou a transferência para a poupança, ela não sai duas vezes.
    const saved = Math.min(savedAfter(bank, savings), Math.max(sumCents(savings) - movedCents, 0));

    return { cents: balance - spentAfter(bank, missing, unseenPayments(payments, bank)) - saved, saldoCents: balance, tipo: 'banco' };
  }

  if (informed) {
    const before = { rows: (bank?.rows || []).filter(({ date }) => date < informed.data) };

    return {
      cents: informed.cents - spentAfter(informed, settled, unseenPayments(payments, before)) - savedAfter(informed, savings) +
        receivedAfter(informed, sentCharges),
      data: informed.data,
      saldoCents: informed.cents,
      tipo: 'informado',
    };
  }

  // A parte que um amigo ainda não pagou saiu da conta e não é dinheiro disponível: ela só volta quando ele paga.
  const spent = settled.filter(({ date }) => date >= previousPayday).reduce((total, expense) => total + paidCents(expense), 0);

  return incomeCents > 0
    ? { cents: incomeCents - spent - sumCents(savings) + receivedAfter({ data: addDaysIso(previousPayday, -1) }, sentCharges), tipo: 'renda' }
    : null;
}

// Tudo o que entra nas faturas: compras, parcelas e as mensalidades que ainda vão ser cobradas.
function cardPurchases(expenses, onCard, { isSeen, today }) {
  return [
    ...expenses.filter((expense) => expense.date && isCardPurchase(expense) && !isPendingChargeCommitment(expense))
      .map((expense) => ({ ...expense, cents: paidCents(expense), visto: isSeen(expense) })),
    ...onCard.map(({ cents, date, desc }) => {
      const { cartaoId, contaId } = lastOnCard({ desc }, expenses, today) || {};

      return { cartaoId, cents, contaId, date, desc };
    }),
  ];
}

// Quem prefere somar a fatura nos gastos também está pagando a fatura.
function billExpenses(expenses, { isSeen, today }) {
  return expenses.filter((expense) => expense.date <= today && !isCardPurchase(expense) && !isSeen(expense) && isBillDescription(expense.desc))
    .map((expense) => ({ cents: paidCents(expense), date: expense.date, desc: expense.desc, em: expense.createdAt }));
}

// Quanto dá para gastar até o próximo salário sem faltar para o que já está comprometido.
// Com saldo (do banco ou informado), conta o dinheiro que ainda vai sair. Sem saldo, parte
// da renda e desconta o que já foi gasto desde o último pagamento. `savings` é o que a pessoa
// anotou que guardou no período; `movedCents`, o que o banco mostrou indo para a poupança;
// `extras`, o que não está cadastrado como conta fixa; `recurring`, os nomes do que se repete;
// `recebedores`, o nome de quem costuma receber cada conta fixa; `avulsas`, as contas que se pagam uma vez só;
// `readings`, o valor da fatura que ela contou, por cartão; `savingCents`, quanto ela disse que
// quer guardar agora, no lugar do que falta para a meta; `sentCharges`, as cobranças que ela enviou aos
// amigos; `splits`, as contas que ela dividiu.
function freeBalance({
  avulsas = [], bank = null, cards = [], dueDay = null, expenses = [], extras = [], fixed = {}, goalCents = 0, incomeCents = 0,
  informed = null, linked = new Set(), movedCents = 0, payday, payments = [], previousPayday, readings = {}, recebedores = {}, recurring = [],
  savingCents = null, savings = [], sentCharges = {}, splits = {}, today,
}) {
  const isSeen = (expense) => Boolean(expense.bancoId || linked.has(expense.path));
  // Só para saber o que saiu da conta e o que entra na fatura: no resto, valem os gastos anotados.
  const outflows = [...expenses, ...outflowsWithoutShare(splits, expenses, today)];
  const base = availableBase({
    bank, expenses: outflows, incomeCents, informed, isSeen, movedCents, payments, previousPayday, savings, sentCharges, today,
  });

  if (!base) {
    return null;
  }

  const fromIncome = base.tipo === 'renda';
  const hasBankCard = (bank?.accounts || []).some(({ kind }) => kind === 'CREDIT');
  // Sem saldo, a compra no cartão já foi descontada da renda no dia em que aconteceu.
  const hasBills = !fromIncome && (hasBankCard || cards.length > 0 || Boolean(dueDay));
  const since = unpaidSince(base, { previousPayday, today });
  const occurrences = (from, to) => fixedOccurrences(fixed, from, to, cards).map((bill) => ({ ...bill, recebedor: recebedores[bill.id] }));
  const paidOnce = payOneOffs(avulsas, expenses, { monthly: occurrences, today });
  const owed = avulsas.filter((bill) => !paidOnce.has(bill));
  const payers = new Set(avulsas.map((bill) => paidOnce.get(bill)));
  // O gasto que pagou o boleto não é também o pagamento de uma conta do mês com o mesmo valor.
  const others = expenses.filter((expense) => !payers.has(expense));
  // Pagar a fatura não é um gasto, mas paga a conta de quem cadastrou "fatura do Nubank 800 todo dia 10".
  const paid = [...others, ...invoicePayments(bank, payments).map(({ cents, date, desc }) => ({ date, desc, pagaFatura: true, value: fromCents(cents) }))];
  const due = unpaidBills(occurrences(since, payday), paid);
  const upcoming = extras.filter(({ date }) => date < payday);
  // A mensalidade no cartão sai junto com a fatura, não do saldo de agora.
  const onCard = hasBills ? [
    ...due.filter((item) => item.fatura === null && lastOnCard(item, expenses, today)),
    ...upcoming.filter(({ noCartao }) => noCartao),
  ] : [];
  const spent = billExpenses(expenses, { isSeen, today });
  const toPay = { bank, cards, dueDay, payday, payments, purchases: cardPurchases(outflows, onCard, { isSeen, today }), readings, today };
  const told = fromIncome ? unnotedBills({ ...toPay, from: previousPayday, spent }) : [];
  const { items, unknown } = fromIncome
    ? { items: told.filter(({ date, paga }) => !paga && date >= today), unknown: [] }
    : cardBills({ ...toPay, payments: [...payments, ...spent], since });
  // A parcela que já venceu está anotada: saiu do saldo, só não aparece nele.
  const isPastInstallment = ({ date, tipo }) => tipo === 'parcela' && date < today;
  const bills = items.filter((item) => !isPastInstallment(item));
  // De quem não anota as compras do cartão, a fatura paga é o que saiu do salário.
  const notesCard = expenses.some((expense) => isCardPurchase(expense) && expense.date <= today && daysBetween(expense.date, today) <= CARD_HABIT_DAYS);
  const paidBills = [
    ...items.filter(isPastInstallment),
    ...told.filter((bill) => !bills.includes(bill)),
    ...(fromIncome && !notesCard && !told.length ? payments.filter(({ date }) => date >= previousPayday && date <= today) : []),
  ];
  // A fatura cadastrada como conta fixa é uma estimativa: vale só enquanto não se sabe o valor certo.
  const isKnown = ({ fatura, isEstimate }) => fatura !== null && ((isEstimate && (fromIncome ? notesCard : hasBankCard)) ||
    [...bills, ...told].some(({ desc, tipo }) => tipo === 'fatura' && (isEstimate || invoiceOf(desc)) && isSameInvoice(desc, fatura)));
  const pending = due.filter((item) => !onCard.includes(item) && !isKnown(item));
  const scheduled = expenses.filter((expense) => expense.date > today && expense.date < payday &&
    !isPendingChargeCommitment(expense) && (fromIncome || !isCardPurchase(expense)));
  const charges = expenses.filter((expense) => isPendingChargeCommitment(expense) && expense.date < payday);
  const commitment = (tipo) => ({ cents, date, desc }) => ({ ...(date < today ? { atrasada: true } : {}), cents, date, desc, tipo });
  const expenseItem = (tipo) => (expense) => ({
    cents: paidCents(expense), date: expense.date, desc: expense.desc, tipo: tipo || (expense.parcelaId ? 'parcela' : 'conta'),
  });
  const oneOffs = owed.map((bill) => ({ ...commitment('conta')(bill), avulsa: true, id: bill.id }));
  const contas = [
    ...bills,
    ...(base.tipo === 'banco' ? overdueBills(occurrences(addDaysIso(today, -OVERDUE_DAYS), since), paid, isSeen) : []).map(commitment('conta')),
    ...pending.filter(({ date }) => !fromIncome || date >= today).map(commitment('conta')),
    ...oneOffs.filter(({ date }) => date < payday),
    ...scheduled.map((expense) => ({ ...expenseItem()(expense), anotada: true })),
    ...charges.map(expenseItem('cobranca')),
    ...upcoming.filter((item) => !onCard.includes(item)),
  ].filter(({ cents }) => cents > 0).sort((a, b) => a.date.localeCompare(b.date) || b.cents - a.cents);
  // Conta do ciclo que já venceu e não foi anotada: a renda estimada precisa descontar.
  const baseCents = base.cents - sumCents([...(fromIncome ? pending.filter(({ date }) => date < today) : []), ...paidBills]);
  const contasCents = sumCents(contas);
  const forGoal = savedTowardsGoal(savings, { from: previousPayday });
  const savedCents = Math.max(forGoal, movedCents - (sumCents(savings) - forGoal), 0);
  const metaCents = savingCents ?? Math.max(goalCents - savedCents, 0);
  const livreCents = baseCents - contasCents - metaCents;
  const dias = Math.max(daysBetween(today, payday), 1);

  return {
    // Vencem só depois do próximo salário: não mexem no que está livre agora.
    adiante: oneOffs.filter(({ date }) => date >= payday),
    base: { ...base, cents: baseCents },
    contas,
    contasCents,
    dias,
    guardadoCents: savedCents,
    livreCents,
    metaCents,
    metaTotalCents: goalCents,
    pagamento: payday,
    porDiaCents: Math.max(Math.floor(livreCents / dias), 0),
    ritmoCents: dailyPace(others, [...Object.values(fixed).map((item) => item?.desc), ...recurring], today),
    semVencimento: unknown,
  };
}

// De onde vem o saldo de hoje. observado: lido no banco. informado: dito pela pessoa.
// calculado: conta feita com a renda que ela informou e o que ela anotou.
const BASE_NATURE = { banco: 'observado', informado: 'informado', renda: 'calculado' };

// A previsão até o próximo pagamento, com a natureza de cada número: ninguém deve tomar uma
// estimativa por fato. Não calcula nada novo: só rotula o que `freeBalance` já calculou.
function forecastView(balance) {
  if (!balance) {
    return null;
  }

  const { base, contasCents, dias, livreCents, metaCents, pagamento, ritmoCents } = balance;
  // Sem histórico suficiente não há ritmo, e sem ritmo não há previsão: melhor nenhuma do que uma inventada.
  const spendCents = ritmoCents ? ritmoCents * dias : null;

  return {
    ate: pagamento,
    compromissos: { contasCents, metaCents, natureza: 'informado' },
    dias,
    gastoAtePagamento: spendCents === null ? null : { cents: spendCents, diasDeHistorico: PACE_DAYS, natureza: 'previsto', ritmoPorDiaCents: ritmoCents },
    saldoDeHoje: { cents: base.cents, natureza: BASE_NATURE[base.tipo] || 'calculado' },
    sobraNoPagamento: spendCents === null ? null : { cents: livreCents - spendCents, natureza: 'previsto' },
  };
}

module.exports = {
  dailyPace,
  forecastView,
  freeBalance,
};
