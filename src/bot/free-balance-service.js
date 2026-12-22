'use strict';

const { TIPOS, daysBetween } = require('../bank/classify');
const { addDaysIso, addMonthsIso, isoFrom, parseIso, validDay } = require('./card-cycle');
const {
  MONEY_TEXT, formatCents, formatDateBr, formatShort, normalizedCommand, parseMoneyToken, parsePositiveMoney, toCents,
} = require('./finance-utils');
const { incomeInfo } = require('./financial-planner');
const { freeBalance } = require('./free-balance');
const { goalCents, listSavings } = require('./month-goal');
const { nextPayday, previousPayday } = require('./payday');
const { sessionTag } = require('./user-data');

const HALF_CYCLE_DAYS = 15;
const INFORMED_DAYS = 7;
const LATE_SALARY_DAYS = 5;
const BILLS_SHOWN = 6;
const MAX_BALANCE = 10000000;

const VIEW = /^(?:quanto (?:eu )?(?:ainda )?(?:posso gastar|(?:me )?sobra|tenho livre|tenho (?:pra|para) gastar|da (?:pra|para) gastar)|(?:meu )?(?:saldo|dinheiro) livre|saldo ate o (?:pagamento|salario))(?: (?:ate|antes do?) .{1,30}| (?:este|esse|no) mes| hoje| agora)?$/;
const BALANCE = [
  new RegExp(`^(?:meu |o )?saldo(?: (?:atual|de hoje|na conta|no banco|em conta|agora))?(?: (?:e|esta|ta|ficou))?(?: (?:em|de))? (-?\\s?${MONEY_TEXT})(?: (?:reais|hoje|agora))?$`, 'i'),
  new RegExp(`^(?:tenho|estou com|to com) (${MONEY_TEXT})(?: reais)? (?:na|no|em) (?:minha )?(?:conta|banco|carteira)(?: (?:hoje|agora))?$`, 'i'),
];
const CHECK = [
  new RegExp(`^(?:posso|(?:da|daria) (?:pra|para)|consigo|devo|cabe) (?:eu )?(gastar|guardar|investir|separar) (?:mais )?(${MONEY_TEXT})(?: reais)?(?: (?:com|em|no|na|num|numa|nesse|nessa|hoje|agora)\\b.{0,60})?$`, 'i'),
  new RegExp(`^(?:posso|(?:da|daria) (?:pra|para)|consigo|devo) comprar()(?: .{1,50})? (?:de |por )(${MONEY_TEXT})(?: reais)?$`, 'i'),
];

const GROUPS = [
  ['conta', 'contas'], ['fatura', 'fatura do cartão'], ['parcela', 'parcelas'], ['cobranca', 'cobranças de amigos'],
  ['anual', 'despesas anuais'],
];

function parseFreeBalanceCommand(text) {
  const command = normalizedCommand(text);

  if (VIEW.test(command)) {
    return { action: 'view' };
  }

  const balance = BALANCE.map((pattern) => command.match(pattern)).find(Boolean);

  if (balance) {
    const value = parseMoneyToken(balance[1].replace(/^-\s?/, ''));

    return value === null || value > MAX_BALANCE ? null : { action: 'inform', value: balance[1].startsWith('-') ? -value : value };
  }

  const check = !/\b\d{1,2} ?x\b/.test(command) && CHECK.map((pattern) => command.match(pattern)).find(Boolean);
  const value = check ? parsePositiveMoney(check[2]) : null;

  return value ? { action: 'check', value, verb: check[1] || 'gastar' } : null;
}

function joinPt(items) {
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}` : items[0] || '';
}

// Reais inteiros: quem lê quer saber se dá, não os centavos da estimativa.
function wholeReais(cents) {
  return formatShort(Math.floor(cents / 100) * 100);
}

function untilText({ esperandoSalario, pagamento, semDia }) {
  if (esperandoSalario) {
    return 'até o salário cair';
  }

  return semDia ? 'até o fim do mês' : `até o dia ${Number(pagamento.slice(8))}`;
}

function headline(balance) {
  const { livreCents, metaCents } = balance;
  const until = untilText(balance);

  if (livreCents >= 100) {
    return `Você ainda tem *${wholeReais(livreCents)} livres* ${until}.`;
  }

  if (livreCents >= 0) {
    return `Seu dinheiro está todo comprometido ${until}.`;
  }

  return livreCents + metaCents >= 0
    ? `Suas contas estão cobertas ${until}, mas faltam *${formatShort(-livreCents)}* para guardar o que você planejou.`
    : `⚠️ Faltam *${formatShort(-(livreCents + metaCents))}* para pagar tudo ${until}.`;
}

function setAsideLine({ contas, contasCents, metaCents }) {
  const present = GROUPS.filter(([tipo]) => contas.some((item) => item.tipo === tipo)).map(([, label]) => label);
  const goal = metaCents > 0 ? `${formatShort(metaCents)} para a sua meta` : '';

  if (contasCents > 0) {
    return `Separei ${formatShort(contasCents)} para ${joinPt(present)}${goal ? ` e ${goal}` : ''}.`;
  }

  return goal ? `Separei ${goal}. Não há contas cadastradas até lá.` : 'Não há contas nem parcelas cadastradas até lá.';
}

// Compara o que sobra por dia com o jeito que a pessoa costuma gastar.
function paceLine({ dias, livreCents, porDiaCents, ritmoCents }) {
  if (livreCents < 100) {
    return '';
  }

  if (!ritmoCents) {
    return dias > 1 ? `Dá uns ${wholeReais(porDiaCents)} por dia.` : '';
  }

  const end = livreCents - ritmoCents * dias;

  return end >= 0
    ? `No seu ritmo de ${wholeReais(ritmoCents)} por dia, ainda sobram uns ${wholeReais(end)}.`
    : `⚠️ Seu ritmo é de ${wholeReais(ritmoCents)} por dia. Para não faltar, fique em até ${wholeReais(porDiaCents)}.`;
}

function billLine({ atrasada, cents, date, desc, guardar }) {
  return guardar ? `• Guardar para ${desc} · ${formatCents(cents)}` : `• ${formatDateBr(date).slice(0, 5)} · ${desc} · ${formatCents(cents)}${atrasada ? ' · ⚠️ venceu e não achei o pagamento' : ''}`;
}

function billLines({ contas }, limit = BILLS_SHOWN) {
  return [...contas.slice(0, limit).map(billLine), ...(contas.length > limit ? [`• e mais ${contas.length - limit}`] : [])];
}

function sourceLine({ base, bankFailed }) {
  const failed = bankFailed ? 'Não consegui falar com o banco agora. ' : '';

  if (base.tipo === 'banco') {
    return 'Usei o saldo das suas contas no banco. Poupança e investimentos não entram.';
  }

  return base.tipo === 'informado'
    ? `${failed}Usei o saldo que você informou em ${formatDateBr(base.data).slice(0, 5)} e descontei o que anotou depois.`
    : `${failed}Estimei pela sua renda. Com o saldo real fica mais exato: *meu saldo é 1000*.`;
}

function hintLines({ esperandoSalario, semDia, semVencimento }) {
  return [
    ...(esperandoSalario ? [`O salário do dia ${Number(esperandoSalario.slice(8))} ainda não apareceu no banco.`] : []),
    ...(semDia ? ['Me diga quando você recebe: *recebo 3000 todo dia 5*.'] : []),
    ...semVencimento.map(({ cents, nome }) =>
      `💳 ${nome} tem ${formatCents(cents)} em compras recentes, mas não sei quando vence. Envie: *meu cartão vence dia 12*.`),
  ];
}

function isYield(row) {
  return row.operation === 'RENDIMENTO_APLIC_FINANCEIRA' || /rendimento/i.test(row.description);
}

function missingData(bankFailed) {
  return [
    ...(bankFailed ? ['Não consegui falar com o banco agora.'] : []),
    'Para calcular quanto sobra, preciso de um destes dados:',
    '• quanto e quando você recebe: *recebo 3000 todo dia 5*',
    '• ou seu saldo de hoje: *meu saldo é 1000*',
  ].join('\n');
}

// Reúne perfil, contas, metas e banco e entrega o valor livre até o próximo salário.
function createFreeBalanceService({
  bankSync, dateUtils, extrasFor = async () => ({ items: [], labels: [], notes: [] }), financeData, now = () => new Date(),
}) {
  const today = () => dateUtils.todayIso(now());

  // Quem não informou o dia, mas tem o salário no banco, não precisa informar.
  function salaryDay(profile, movements) {
    const informed = validDay(profile.diaRecebimento);

    if (informed) {
      return informed;
    }

    const salary = movements.filter(({ tipo }) => tipo === TIPOS.RENDA)
      .sort((a, b) => b.cents - a.cents || b.date.localeCompare(a.date))[0];

    return salary ? Number(salary.date.slice(8)) : null;
  }

  // O que o banco mostrou indo para a poupança ou para investimentos no período.
  function movedToSavings({ accounts = [] }, movements, since) {
    const savings = new Set(accounts.filter((account) => account.savings).map(({ key }) => key));

    return Math.max(movements.filter(({ date }) => date >= since).reduce((total, row) => {
      if (row.tipo === TIPOS.INVESTIMENTO || (row.tipo === TIPOS.PROPRIA && row.flow === 'entrada' && savings.has(row.account))) {
        return total + row.cents;
      }

      return row.tipo === TIPOS.RESGATE && !isYield(row) ? total - row.cents : total;
    }, 0), 0);
  }

  function validInformed(informed, since) {
    const data = String(informed?.data || '');

    // Depois que o salário cai, o saldo antigo não diz mais nada.
    return data >= since && daysBetween(data, today()) <= INFORMED_DAYS && Number.isFinite(Number(informed.valor))
      ? { cents: toCents(informed.valor), data, em: informed.em }
      : null;
  }

  // O período vai do último pagamento ao próximo. Se o salário costuma aparecer no banco
  // e ainda não caiu, o período anterior continua valendo até ele chegar.
  function salaryPeriod(profile, movements) {
    const day = salaryDay(profile, movements);
    const { year, monthIndex } = parseIso(today());
    const payday = day ? nextPayday(today(), day) : isoFrom(year, monthIndex + 1, 1);
    const since = previousPayday(payday, day || 1);
    const salaries = movements.filter(({ tipo }) => tipo === TIPOS.RENDA);
    const isLate = day && daysBetween(since, today()) <= LATE_SALARY_DAYS &&
      salaries.some(({ date }) => date < addDaysIso(since, -20)) && !salaries.some(({ date }) => date >= addDaysIso(since, -6));

    return isLate
      ? { esperandoSalario: since, payday: addDaysIso(today(), 1), semDia: false, since: previousPayday(since, day) }
      : { esperandoSalario: null, payday, semDia: !day, since };
  }

  // `sync` evita consultar o banco duas vezes quando quem chama já consultou.
  async function calculate(session, phone, { sync = null } = {}) {
    const tag = sessionTag(session);
    const bank = sync || await bankSync.refresh(session, phone);
    const { plan = null, snapshot = null } = bank?.plan ? bank : {};
    const movements = plan?.movimentos || [];
    const [saved, [profile, fixed, cards, goals, informed, payments, savings]] = await Promise.all([
      financeData.listExpenses(tag, { from: addMonthsIso(today(), -2), to: addMonthsIso(today(), 2) }),
      financeData.readAll(tag, [
        'perfilFinanceiro', 'fixos', 'cartoes', 'metasEconomia', 'saldoInformado', 'pagamentosFatura', 'economias',
      ]),
    ]);
    // O que o banco mostrou e ainda não foi lançado também conta: já saiu ou já está na fatura.
    const expenses = plan && !bank.applied ? [...saved, ...plan.importadas] : saved;
    const { esperandoSalario, payday, semDia, since } = salaryPeriod(profile || {}, movements);
    // Quem recebe dia 5 ainda está usando o salário de dezembro no dia 2 de janeiro: vale a meta de dezembro.
    const goalMonth = financeData.monthKeyOf(addDaysIso(since, HALF_CYCLE_DAYS));
    const extras = await extrasFor(tag, { expenses, fixed: fixed || {}, payday, since, today: today() });
    const balance = freeBalance({
      bank: snapshot && {
        accounts: snapshot.accounts,
        bills: snapshot.bills,
        data: snapshot.syncedAt ? dateUtils.todayIso(new Date(snapshot.syncedAt)) : null,
        em: snapshot.syncedAt,
        rows: movements,
      },
      cards: Object.entries(cards || {}).filter(([, card]) => validDay(card?.diaVencimento) && validDay(card?.diaFechamento))
        .map(([id, card]) => ({ ...card, id })),
      dueDay: validDay(profile?.vencimentoCartao),
      expenses,
      extras: extras.items,
      fixed: fixed || {},
      goalCents: goalCents(profile, goals?.[goalMonth]),
      incomeCents: toCents(incomeInfo(profile).conservadora),
      informed: validInformed(informed, since),
      linked: new Set(bank?.applied ? [] : plan?.ligados),
      movedCents: movedToSavings(snapshot || {}, movements, since),
      payday,
      payments: Object.values(payments || {}).filter((payment) => payment?.data)
        .map((payment) => ({ cents: toCents(payment.valor), date: payment.data, desc: payment.desc, em: payment.criadoEm })),
      previousPayday: since,
      recurring: extras.labels,
      savings: listSavings(savings).filter(({ date }) => date >= since && date <= today()),
      today: today(),
    });

    return {
      balance: balance && { ...balance, bankFailed: Boolean(bank && !plan), esperandoSalario, semDia },
      bankFailed: Boolean(bank && !plan),
      expenses,
      notes: extras.notes,
    };
  }

  async function view(session, phone) {
    const { balance, bankFailed, notes } = await calculate(session, phone);

    if (!balance) {
      return missingData(bankFailed);
    }

    const bills = billLines(balance);

    return [
      `${balance.livreCents >= 0 ? '💰 ' : ''}${headline(balance)}`,
      setAsideLine(balance),
      paceLine(balance),
      ...(bills.length ? ['', '🧾 *O que vence até lá*', ...bills] : []),
      ...notes.flatMap((note) => ['', note]),
      '',
      sourceLine(balance),
      ...hintLines(balance),
    ].filter((line, index, all) => line || all[index - 1]).join('\n');
  }

  async function inform(session, phone, value) {
    // Com o banco conectado o saldo vem de lá; o informado fica como reserva se ele falhar.
    await financeData.commit(sessionTag(session), {
      saldoInformado: { data: today(), em: now().toISOString(), valor: value },
    });

    return `Saldo anotado ✅\n\n${await view(session, phone)}`;
  }

  async function check(session, phone, { value, verb }) {
    const { balance, bankFailed } = await calculate(session, phone);

    if (!balance) {
      return missingData(bankFailed);
    }

    const cents = toCents(value);
    const left = balance.livreCents - cents;
    const perDay = Math.floor(left / balance.dias);
    const until = untilText(balance);

    if (left < 0) {
      return [
        `🚫 *Não cabe agora.* ${headline(balance)}`,
        `Se ${verb} ${formatShort(cents)}, vão faltar ${formatShort(-left)}.`,
        balance.semDia || balance.esperandoSalario ? '' : `Se der para esperar, veja de novo no dia ${Number(balance.pagamento.slice(8))}.`,
      ].filter(Boolean).join('\n');
    }

    const tight = balance.ritmoCents && perDay < balance.ritmoCents;

    return [
      `${tight ? '⚠️ *Cabe, mas aperta.*' : '✅ *Cabe.*'} Depois de ${verb} ${formatShort(cents)}, sobram ${wholeReais(left)} ${until}.`,
      tight
        ? `São ${wholeReais(perDay)} por dia, e você costuma gastar ${wholeReais(balance.ritmoCents)}.`
        : `São ${wholeReais(perDay)} por dia, com as contas já separadas.`,
      sourceLine(balance),
    ].join('\n');
  }

  async function process(session, phone, text) {
    const command = parseFreeBalanceCommand(text);

    if (!command) {
      return null;
    }

    if (command.action === 'inform') {
      return await inform(session, phone, command.value);
    }

    return command.action === 'check' ? await check(session, phone, command) : await view(session, phone);
  }

  return { calculate, process };
}

module.exports = {
  GROUPS,
  billLines,
  createFreeBalanceService,
  headline,
  hintLines,
  joinPt,
  missingData,
  paceLine,
  parseFreeBalanceCommand,
  setAsideLine,
  sourceLine,
  wholeReais,
};
