'use strict';

const { samePayee } = require('../bank/bill-kinds');
const { TIPOS, daysBetween, isAccountName } = require('../bank/classify');
const { parsearGasto } = require('../expense-parser');
const { isCardPurchase, isImported, isPendingChargeCommitment } = require('../services/transaction-store');
const { nameMatches } = require('./annual-expense');
const { isBillName } = require('./bill-names');
const { isNamed } = require('./bill-payment');
const { addDaysIso, addMonthsIso, isoFrom, parseIso, validDay } = require('./card-cycle');
const {
  MONEY_TEXT, TELL_VERB, formatCents, formatDateBr, formatShort, fromCents, normalizedCommand, parseMoneyToken, parsePositiveMoney, plainValue, toCents,
} = require('./finance-utils');
const { incomeInfo } = require('./financial-planner');
const { freeBalance } = require('./free-balance');
const { goalCents, listSavings } = require('./month-goal');
const { NODE: ONE_OFF_BILLS, firstDay, readOneOffs } = require('./one-off-bill');
const { nextPayday, previousPayday } = require('./payday');
const { normalizeText } = require('./text-utils');
const { hasOpenQuestion, sessionTag } = require('./user-data');

const HALF_CYCLE_DAYS = 15;
const INFORMED_DAYS = 7;
const LATE_SALARY_DAYS = 5;
const BILLS_SHOWN = 6;
const ALL_BILLS_SHOWN = 20;
const BILLS_DAYS = 30;
const INVOICE_DAYS = 45;
const MAX_BALANCE = 10000000;
// Sem saber quanto a pessoa costuma gastar, aperta quando sobra menos que isto do que ela tinha.
const LITTLE_LEFT = 0.1;
// Respostas para "esse pagamento já tinha saído?".
const ALREADY = /^(?:(?:sim|ja|tinham?|saido|saiu|sairam|estavam?|tava|antes)(?:[\s,]+|$))+$/;
const CHOOSING = /^(?:so|somente|apenas|foi|foram|[oa]s?|d[oa]s?|e|ja|tinham?|saiu|sairam|saido|sim|conta|boleto|pagamento)$/;

const VIEW = /^(?:quanto (?:eu )?(?:ainda )?(?:posso gastar|(?:me )?sobra|tenho livre|tenho (?:pra|para) gastar|da (?:pra|para) gastar)|(?:meu )?(?:saldo|dinheiro) livre|saldo ate o (?:pagamento|salario))(?: (?:ate|antes do?) .{1,30}| (?:este|esse|no) mes| hoje| agora)?$/;
const BALANCE = new RegExp(`^(?:${TELL_VERB} )?(?:(?:meu|o|novo) )*saldo(?: (?:atual|de hoje|na conta|no banco|em conta|agora))?:?(?: (?:e|esta|ta|ficou))?(?: (?:em|de|para))? (-?\\s?${MONEY_TEXT})(?: (?:reais|hoje|agora))?$`, 'i');
const HAS = /^(?:(?:eu|hoje|agora|so) )*(?:tenho|tem|estou com|to com) (.+?)(?: (?:hoje|agora))?$/;
const JUST_MONEY = new RegExp(`^(${MONEY_TEXT})(?: reais)?$`, 'i');
const IN_PLACE = new RegExp(`^(${MONEY_TEXT})(?: reais)? (?:na|no|em) (?:minha |meu )?(.+)$`, 'i');
// Saldo, gastos que ainda não estão no bot e quanto guardar, tudo na mesma frase.
const WITH_BALANCE = new RegExp(`^(?:quanto (?:eu )?(?:ainda )?posso gastar|saldo ate o (?:pagamento|salario))(?: com)? saldo (?:de )?(${MONEY_TEXT})(?: reais)?` +
  `(?:,? (?:e )?extras (?:de )?(${MONEY_TEXT}))?(?:,? (?:e )?guardando (${MONEY_TEXT}))?$`, 'i');
const NEXT_PLACE = new RegExp(`,? (?:e |mais |e mais )?(?=${MONEY_TEXT}(?: reais)? (?:na|no|em) )`, 'i');
const OWN_PLACE = /^(?:conta(?: corrente| bancaria)?|banco|carteira|dinheiro(?: vivo)?|especie)$/;
const CHECK = [
  new RegExp(`^(?:(?:hoje|amanha|agora) )?(?:vou|vamos|quero|queria|preciso|pretendo|tenho que) (gastar) (?:mais |uns )?(${MONEY_TEXT})(?: reais)?(?: (?:hoje|amanha|agora))?$`, 'i'),
  new RegExp(`^(?:posso|(?:da|daria) (?:pra|para)|consigo|devo|cabe) (?:eu )?(gastar|guardar|investir|separar) (?:mais )?(${MONEY_TEXT})(?: reais)?(?: (?:com|em|no|na|num|numa|nesse|nessa|hoje|agora)\\b.{0,60})?$`, 'i'),
  new RegExp(`^(?:posso|(?:da|daria) (?:pra|para)|consigo|devo) comprar()(?: .{1,50})? (?:de |por )(${MONEY_TEXT})(?: reais)?(?: (?:a vista|n[oa] (?:pix|debito|dinheiro)))?$`, 'i'),
];

const WHEN_DUE = '(?: (?:(?:n?ess|n?est|dess|dest)[ea] (?:mes|semana)|d[ao] (?:mes|semana)|hoje|amanha|agora|(?:(?:para|n?o|ate) )*dia \\d{1,2}|ate .{3,25}|(?:(?:n|d|para )?[ao] )?(?:(?:mes|semana) que vem|proxim[ao] (?:mes|semana))))?';
const BILLS = new RegExp(`^(?:(?:ver |mostrar )?(?:as |os )?(?:minhas |meus )?(?:contas|boletos) (?:a|pra|para|por) (?:pagar|vencer)|(?:as |os )?(?:minhas |meus )?proxim[ao]s (?:contas|boletos|vencimentos)(?: (?:a|para) (?:pagar|vencer))?)${WHEN_DUE}$`);
const INVOICE = /^(?:ver |mostrar )?(?:minhas? |a |as )?faturas?(?: (?:do (?:meu )?cartao|atual|aberta))?$/;

const GROUPS = [
  ['conta', 'contas'], ['fatura', 'fatura do cartão'], ['parcela', 'parcelas'], ['cobranca', 'cobranças de amigos'],
  ['anual', 'despesas anuais'], ['extra', 'gastos extras'],
];

// "Tenho 500 no nubank e 300 na carteira": o saldo é a soma dos lugares. Volta null se algum deles não guarda dinheiro.
function heldTotal(command) {
  const [, list] = command.match(HAS) || [];
  const values = (list ? list.split(NEXT_PLACE) : []).map((part) => {
    const [, money, place] = part.match(IN_PLACE) || [];

    return place && (OWN_PLACE.test(place) || isAccountName(place.replace(/^conta (?:d[aeo] )?/, ''))) ? parseMoneyToken(money) : null;
  });

  return values.length && !values.includes(null) ? fromCents(values.reduce((sum, value) => sum + toCents(value), 0)) : null;
}

function parseFreeBalanceCommand(text) {
  const command = normalizedCommand(text);

  if (VIEW.test(command)) {
    return { action: 'view' };
  }

  if (BILLS.test(command) || INVOICE.test(command)) {
    return { action: INVOICE.test(command) ? 'invoice' : 'bills' };
  }

  const [, now, extras, saving] = command.replace(/ reais\b/g, '').match(WITH_BALANCE) || [];

  if (now) {
    return {
      action: 'inform', extraCents: toCents(parseMoneyToken(extras || '0')), savingCents: saving ? toCents(parseMoneyToken(saving)) : null, value: parseMoneyToken(now),
    };
  }

  const [, balance] = command.match(BALANCE) || [];
  const held = balance ? parseMoneyToken(balance.replace(/^-\s?/, '')) : heldTotal(command);

  if (held !== null) {
    return held > MAX_BALANCE ? null : { action: 'inform', value: balance?.startsWith('-') ? -held : held };
  }

  const check = !/\b\d{1,2} ?x\b/.test(command) && CHECK.map((pattern) => command.match(pattern)).find(Boolean);
  const value = check ? parsePositiveMoney(check[2]) : null;

  if (value) {
    return { action: 'check', value, verb: check[1] || 'gastar' };
  }

  // "Tenho 2500", sem dizer onde: quase sempre é o que está na conta, mas é a pessoa quem confirma.
  const [, loose] = (command.match(HAS)?.[1] || '').match(JUST_MONEY) || [];
  const has = loose ? parsePositiveMoney(loose) : null;

  return has && has <= MAX_BALANCE ? { action: 'where', value: has } : null;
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

function moneyLine(balance) {
  return `${balance.livreCents >= 0 ? '💰 ' : ''}${headline(balance)}`;
}

// O que uma conta que vence nesse dia faz com o dinheiro de agora.
function afterBill(balance, due) {
  return due < balance.pagamento
    ? moneyLine(balance)
    : `Vence depois ${balance.semDia ? 'deste mês' : 'do próximo salário'}, então não mexe no que está livre agora.`;
}

// Quanto falta para guardar a meta depois de pagar as contas.
function goalGapCents({ livreCents, metaCents }) {
  return Math.min(Math.max(-livreCents, 0), metaCents);
}

function setAsideLine({ contas, contasCents, metaCents }) {
  const present = GROUPS.filter(([tipo]) => contas.some((item) => item.tipo === tipo)).map(([, label]) => label);
  const goal = metaCents > 0 ? `${formatShort(metaCents)} para a sua meta` : '';

  if (contasCents > 0) {
    return `Separei ${formatShort(contasCents)} para ${joinPt(present)}${goal ? ` e ${goal}` : ''}.`;
  }

  return goal ? `Separei ${goal}. Não há contas cadastradas até lá.` : 'Não há contas nem parcelas cadastradas até lá.';
}

// Se um valor cabe no que está livre, e o que dizer disso.
function fitOf(balance, { value, verb }) {
  const cents = toCents(value);
  const left = balance.livreCents - cents;
  const perDay = Math.floor(left / balance.dias);
  const isTight = balance.ritmoCents ? perDay < balance.ritmoCents : left < balance.livreCents * LITTLE_LEFT;

  return {
    isTight,
    left,
    lines: left < 0 ? [
      `🚫 *Não cabe agora.* ${headline(balance)}`,
      `Se ${verb} ${formatShort(cents)}, vão faltar ${formatShort(-left)}.`,
    ] : [
      `${isTight ? '⚠️ *Cabe, mas aperta.*' : '✅ *Cabe.*'} Depois de ${verb} ${formatShort(cents)}, sobram ${wholeReais(left)} ${untilText(balance)}.`,
      isTight && balance.ritmoCents
        ? `São ${wholeReais(perDay)} por dia, e você costuma gastar ${wholeReais(balance.ritmoCents)}.`
        : `São ${wholeReais(perDay)} por dia${isTight ? ' para todo o resto' : ', com as contas já separadas'}.`,
    ],
  };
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
    ? `${dias > 1 ? `Dá uns ${wholeReais(porDiaCents)} por dia. ` : ''}No seu ritmo de ${wholeReais(ritmoCents)}, ainda sobram uns ${wholeReais(end)}.`
    : `⚠️ Seu ritmo é de ${wholeReais(ritmoCents)} por dia. Para não faltar, fique em até ${wholeReais(porDiaCents)}.`;
}

function comingText({ previstoCents }) {
  return previstoCents ? `${formatCents(previstoCents)} ainda vão entrar` : '';
}

function billLine(bill) {
  const { anotadoCents, atrasada, cents, date, desc, guardar, tipo } = bill;
  const detail = anotadoCents > 0 ? 'só o que faltava anotar' : comingText(bill);

  if (tipo === 'extra') {
    return `• ${desc} · ${formatCents(cents)}`;
  }

  return guardar
    ? `• Guardar para ${desc} · ${formatCents(cents)}`
    : `• ${formatDateBr(date).slice(0, 5)} · ${desc} · ${formatCents(cents)}${detail && ` (${detail})`}${atrasada ? ' · ⚠️ venceu e não achei o pagamento' : ''}`;
}

// "paguei aluguel 900": a frase pronta para avisar do pagamento, quando o bot entende o nome da conta.
function paidCommand({ cents, desc, tipo }) {
  const nome = desc.replace(/ \(\d+ de \d+\)$/, '').toLowerCase();
  const command = `paguei ${tipo === 'fatura' ? 'a ' : ''}${nome} ${plainValue(fromCents(cents))}`;
  const parsed = parsearGasto(command);

  return parsed && toCents(parsed.valor) === cents && normalizeText(parsed.desc) === normalizeText(nome) ? command : '';
}

function billLines({ contas }, limit = BILLS_SHOWN) {
  const shown = contas.slice(0, limit);
  const late = shown.filter(({ atrasada }) => atrasada);
  const paid = late.map(paidCommand).find(Boolean);
  const once = late.find(({ avulsa }) => avulsa);

  return [
    ...shown.map(billLine),
    ...(contas.length > limit ? [`• e mais ${contas.length - limit}`] : []),
    ...(paid ? [`Já pagou? Envie *${paid}* e eu acerto a conta.`] : []),
    ...(once ? [`Não vai mais pagar *${once.desc}*? Envie *apagar conta ${once.desc.toLowerCase()}*.`] : []),
  ];
}

function sourceLine({ base, bankFailed }) {
  const failed = bankFailed ? 'Não consegui falar com o banco agora. ' : '';

  if (base.tipo === 'banco') {
    const later = base.cents === base.saldoCents ? '' : ', e descontei o que você anotou e ainda não apareceu lá';

    return `Usei o saldo das suas contas no banco, ${formatShort(base.saldoCents)}${later}. Poupança e investimentos não entram.`;
  }

  return base.tipo === 'informado'
    ? `${failed}Usei os ${formatShort(base.saldoCents)} que você informou em ${formatDateBr(base.data).slice(0, 5)} e descontei o que anotou depois.`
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

// "Só o aluguel" escolhe um pagamento. "Apagar aluguel" e "aluguel 900" falam de outra coisa.
function onlyNamed(text, items) {
  const said = normalizedCommand(String(text || '').replace(/[,;]/g, ' ')).split(/\s+/);
  const named = items.filter(({ nome }) => nameMatches(said.join(' '), nome));
  const words = named.flatMap(({ nome }) => normalizeText(nome).split(/[^a-z0-9]+/));

  return said.every((word) => words.includes(word) || CHOOSING.test(word)) ? named : [];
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
    return data >= since && daysBetween(data, today()) <= INFORMED_DAYS && Number.isFinite(Number(informed.valor)) ? {
      cents: toCents(informed.valor), data, em: informed.em,
      jaSaiu: new Set(Object.entries(informed.saidas || {}).filter(([, quando]) => quando === 'antes').map(([id]) => id)),
    } : null;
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

  async function oneOffBills(tag) {
    return readOneOffs(await financeData.read(tag, ONE_OFF_BILLS), { localDate: (iso) => dateUtils.todayIso(new Date(iso)), today: today() });
  }

  // `sync` evita consultar o banco duas vezes quando quem chama já consultou. `billsUntil` lista
  // só o que vence, mesmo sem renda nem saldo, e com a fatura do cartão separada. `withReadings`
  // em falso soma a fatura só pelas compras, para comparar com o valor que a pessoa contou.
  async function calculate(session, phone, { billsUntil = null, extraCents = 0, savingCents = null, sync = null, withReadings = true } = {}) {
    const tag = sessionTag(session);
    const [bank, avulsas] = await Promise.all([sync || bankSync.refresh(session, phone), oneOffBills(tag)]);
    const { plan = null, snapshot = null } = bank?.plan ? bank : {};
    const movements = plan?.movimentos || [];
    const [saved, [profile, fixed, savedCards, goals, informed, payments, savings, readings, sentCharges, splits]] = await Promise.all([
      financeData.listExpenses(tag, { from: [addMonthsIso(today(), -2), firstDay(avulsas)].filter(Boolean).sort()[0], to: addMonthsIso(today(), 2) }),
      financeData.readAll(tag, [
        'perfilFinanceiro', 'fixos', 'cartoes', 'metasEconomia', 'saldoInformado', 'pagamentosFatura', 'economias', 'faturasInformadas',
        'cobrancasEnviadas', 'divisoes',
      ]),
    ]);
    const cards = Object.entries(savedCards || {}).filter(([, card]) => validDay(card?.diaVencimento) && validDay(card?.diaFechamento))
      .map(([id, card]) => ({ ...card, id }));
    // O que o banco mostrou e ainda não foi lançado também conta: já saiu ou já está na fatura.
    const expenses = plan && !bank.applied ? [...saved, ...plan.importadas, ...plan.previstas] : saved;
    // O que ainda depende da resposta da pessoa quase sempre já está no banco: não conta duas vezes.
    const doubtful = (plan?.duvidas || []).map(({ candidatos }) => candidatos[0]).filter(Boolean);
    const period = salaryPeriod(profile || {}, movements);
    const { esperandoSalario, semDia, since } = period;
    const payday = billsUntil ? billsUntil(period) : period.payday;
    // Quem recebe dia 5 ainda está usando o salário de dezembro no dia 2 de janeiro: vale a meta de dezembro.
    const goalMonth = financeData.monthKeyOf(addDaysIso(since, HALF_CYCLE_DAYS));
    const reading = validInformed(informed, since);
    const extras = await extrasFor(tag, {
      expenses, fixed: fixed || {}, payday, since, today: today(), unseenFrom: plan ? null : reading?.data || since,
    });
    const balance = freeBalance({
      avulsas,
      bank: snapshot && {
        accounts: snapshot.accounts,
        bills: snapshot.bills,
        data: snapshot.syncedAt ? dateUtils.todayIso(new Date(snapshot.syncedAt)) : null,
        em: snapshot.syncedAt,
        rows: movements,
      },
      cards,
      dueDay: validDay(profile?.vencimentoCartao),
      expenses,
      extras: [...extras.items, ...(extraCents > 0 ? [{ cents: extraCents, date: today(), desc: 'Gastos extras', tipo: 'extra' }] : [])],
      fixed: fixed || {},
      goalCents: goalCents(profile, goals?.[goalMonth]),
      incomeCents: toCents(incomeInfo(profile).conservadora),
      informed: billsUntil ? { cents: 0, data: reading?.data || today(), em: reading?.em || now().toISOString() } : reading,
      linked: new Set([...doubtful, ...(bank?.applied ? [] : plan?.ligados || [])]),
      movedCents: movedToSavings(snapshot || {}, movements, since),
      payday,
      payments: Object.entries(payments || {}).filter(([, payment]) => payment?.data)
        .map(([id, payment]) => ({ cents: toCents(payment.valor), date: payment.data, desc: payment.desc, em: payment.criadoEm, id })),
      previousPayday: since,
      readings: Object.fromEntries(Object.entries(readings || {}).filter(([, reading]) => withReadings && reading?.data)
        .map(([id, { data, em, nome, pagarEm = null, valor }]) => [id, { cents: toCents(valor), date: data, em, nome, pagarEm }])),
      recebedores: extras.recebedores,
      recurring: extras.labels,
      savingCents,
      savings: listSavings(savings).filter(({ date }) => date >= since && date <= today()),
      sentCharges: sentCharges || {},
      splits: splits || {},
      today: today(),
    });

    return {
      balance: balance && { ...balance, bankFailed: Boolean(bank && !plan), esperandoSalario, semDia },
      bankFailed: Boolean(bank && !plan),
      // Compras que o banco mostrou e só entram nos gastos depois do SIM da pessoa.
      bankWaiting: plan && !bank.applied && plan.importadas.length
        ? { cents: plan.importadas.reduce((total, { value }) => total + toCents(value), 0), count: plan.importadas.length }
        : null,
      cards,
      expenses,
      notes: extras.notes,
    };
  }

  async function view(session, phone, { isNewReading = false, ...options } = {}) {
    const { balance, bankFailed, notes } = await calculate(session, phone, options);

    if (!balance) {
      return missingData(bankFailed);
    }

    const bills = billLines(balance);
    const unpaid = isNewReading && balance.contas.filter(({ anotada, tipo }) => !anotada && ['conta', 'fatura'].includes(tipo)).map(paidCommand).find(Boolean);

    return [
      moneyLine(balance),
      setAsideLine(balance),
      paceLine(balance),
      ...(bills.length ? ['', '🧾 *O que vence até lá*', ...bills] : []),
      ...(unpaid ? [`Já tinha pago alguma? Me conte assim: *${unpaid}*.`] : []),
      ...notes.flatMap((note) => ['', note]),
      '',
      sourceLine(balance),
      ...hintLines(balance),
    ].filter((line, index, all) => line || all[index - 1]).join('\n');
  }

  async function bills(session, phone) {
    const hasPayday = ({ esperandoSalario, semDia }) => !semDia && !esperandoSalario;
    const { balance, notes } = await calculate(session, phone, {
      billsUntil: (period) => (hasPayday(period) ? period.payday : addDaysIso(today(), BILLS_DAYS)),
    });
    const until = hasPayday(balance) ? untilText(balance) : `nos próximos ${BILLS_DAYS} dias`;
    const later = balance.adiante.length ? ['', '📅 *Mais para frente*', ...balance.adiante.map(billLine)] : [];

    if (!balance.contas.length) {
      return [
        `🎉 Não achei nenhuma conta para vencer ${until}.`,
        ...(later.length ? later : ['Para eu acompanhar uma conta, conte assim: *luz 120 todo dia 10*. Se é uma vez só: *boleto 300 dia 28*.']),
      ].join('\n');
    }

    return [
      `🧾 *O que vence ${until}*`,
      ...billLines(balance, ALL_BILLS_SHOWN),
      '',
      `Total: *${formatCents(balance.contasCents)}*. Isso já fica separado no *quanto posso gastar?*.`,
      ...later,
      ...notes.flatMap((note) => ['', note]),
      ...hintLines({ ...balance, semDia: false }),
    ].join('\n');
  }

  // As faturas dos próximos dias, com o que cada cartão já tem anotado ou informado.
  async function openInvoices(session, phone, options) {
    const { balance, cards } = await calculate(session, phone, { ...options, billsUntil: () => addDaysIso(today(), INVOICE_DAYS) });

    return { balance, cards, invoices: balance.contas.filter(({ tipo }) => tipo === 'fatura') };
  }

  async function invoice(session, phone) {
    const { balance, cards, invoices } = await openInvoices(session, phone);

    if (!invoices.length) {
      return [
        ...cards.map(({ apelido, diaFechamento, diaVencimento }) => `💳 *${apelido}* fecha perto do dia ${diaFechamento} e vence dia ${diaVencimento}.`),
        'Não achei compras no cartão para as próximas faturas.',
        ...(balance.semVencimento.length ? hintLines({ ...balance, esperandoSalario: null, semDia: false }) : [
          `Para eu somar a sua fatura, ${cards.length ? '' : 'conte o vencimento e '}diga quando a compra for no cartão:`,
          ...(cards.length ? [] : ['• *meu cartão vence dia 12*']),
          '• *gastei 50 no mercado no cartão*',
          'Ou conte o valor que aparece no aplicativo do cartão: *minha fatura está em 800*.',
        ]),
      ].join('\n');
    }

    return [
      `💳 *${invoices.length > 1 ? 'Suas próximas faturas' : 'Sua fatura'}*`,
      ...invoices.map((bill) => {
        const notes = [
          bill.fechamento > today() && 'ainda aberta', bill.informada && 'valor que você contou', comingText(bill), bill.atrasada && 'não achei o pagamento',
        ].filter(Boolean);

        return `• ${bill.desc.replace(/^Fatura (?!do )/, '')} · ${formatCents(bill.cents)} · ${bill.atrasada ? 'venceu' : 'vence'} ${formatDateBr(bill.date).slice(0, 5)}${notes.length ? ` (${notes.join(', ')})` : ''}`;
      }),
      '',
      'Somei o que está anotado no SalvaMoney. O valor certo é o do aplicativo do cartão.',
    ].join('\n');
  }

  async function inform(session, phone, { extraCents, savingCents, value }) {
    // Com o banco conectado o saldo vem de lá; o informado fica como reserva se ele falhar.
    await financeData.note(sessionTag(session), {
      saldoInformado: { data: today(), em: now().toISOString(), valor: value },
    });

    return `Saldo anotado ✅\n\n${await view(session, phone, { extraCents, isNewReading: true, savingCents })}`;
  }

  // Quem conta o saldo e, no mesmo dia, avisa que pagou o aluguel pode ter pago antes de olhar o saldo.
  // Descontar de novo deixaria o número errado, então a pessoa diz.
  async function askAlreadyOut(session, phone) {
    const tag = sessionTag(session);
    const informed = await financeData.read(tag, 'saldoInformado');

    if (informed?.data !== today()) {
      return null;
    }

    const [expenses, [fixed, annual, oneOffs, payments]] = await Promise.all([
      financeData.listExpenses(tag, { from: today(), to: today() }),
      financeData.readAll(tag, ['fixos', 'despesasAnuais', ONE_OFF_BILLS, 'pagamentosFatura']),
    ]);
    const names = [fixed, annual, oneOffs].flatMap((node) => Object.values(node || {})).map((item) => item?.desc || item?.nome).filter(Boolean);
    const paid = [
      ...expenses.filter((expense) => !isCardPurchase(expense) && !isImported(expense) && !isPendingChargeCommitment(expense) &&
        (isBillName(expense.desc) || names.some((name) => isNamed(expense.desc, name) || samePayee(expense.desc, name))))
        .map(({ createdAt, date, desc, id }) => ({ date, em: createdAt, id, nome: desc })),
      ...Object.entries(payments || {}).map(([id, payment]) => ({ date: payment?.data, em: payment?.criadoEm, id, nome: payment?.desc })),
    ].filter(({ date, em, id }) => date === today() && Date.parse(em) > Date.parse(informed.em) && !informed.saidas?.[id]);

    // Com o banco conectado, é ele que diz o que já saiu.
    if (!paid.length || (await calculate(session, phone)).balance?.base.tipo !== 'informado') {
      return null;
    }

    const total = `dos *${formatShort(toCents(informed.valor))}* que você me contou hoje`;

    return {
      message: paid.length === 1
        ? `Esse pagamento já tinha saído ${total}? Responda *SIM* ou *NÃO*.`
        : `Esses pagamentos (${joinPt(paid.map(({ nome }) => `*${nome}*`))}) já tinham saído ${total}? Responda *SIM*, *NÃO* ou o nome do que já tinha saído.`,
      pending: { acao: 'ja_saiu', itens: paid.map(({ id, nome }) => ({ id, nome })) },
    };
  }

  async function replyAlreadyOut(session, phone, { itens }, { no, text, yes }) {
    const items = Object.values(itens || {});
    const out = yes || ALREADY.test(normalizedCommand(text)) ? items : onlyNamed(text, items);

    if (!out.length && !no) {
      return null;
    }

    await financeData.commit(sessionTag(session), Object.fromEntries(
      items.map((item) => [`saldoInformado/saidas/${item.id}`, out.includes(item) ? 'antes' : 'depois'])
    ));

    const { balance } = await calculate(session, phone);

    return { clear: true, message: [out.length ? 'Certo, não descontei de novo.' : 'Certo, já descontei.', balance && moneyLine(balance)].filter(Boolean).join('\n') };
  }

  async function check(session, phone, { value, verb }) {
    const { balance, bankFailed } = await calculate(session, phone);

    if (!balance) {
      return missingData(bankFailed);
    }

    const { left, lines } = fitOf(balance, { value, verb });
    const waitUntil = balance.semDia || balance.esperandoSalario ? '' : `Se der para esperar, veja de novo no dia ${Number(balance.pagamento.slice(8))}.`;

    return [...lines, left < 0 ? waitUntil : sourceLine(balance)].filter(Boolean).join('\n');
  }

  // Com uma pergunta em aberto, "tenho 17" pode ser a idade que ela pediu.
  function where(session, { value }) {
    const typed = plainValue(value);

    return hasOpenQuestion(session, now()) ? null : {
      message: `Esses *${formatShort(toCents(value))}* são o que você tem na conta hoje? Responda *SIM* ou *NÃO*.\nSe for para investir: *tenho ${typed} para investir*.`,
      pending: { acao: 'comando', comando: `tenho ${typed} na conta` },
    };
  }

  async function process(session, phone, text) {
    const command = parseFreeBalanceCommand(text);

    if (!command) {
      return null;
    }

    const actions = {
      bills: () => bills(session, phone),
      check: () => check(session, phone, command),
      inform: () => inform(session, phone, command),
      invoice: () => invoice(session, phone),
      view: () => view(session, phone),
      where: () => where(session, command),
    };

    return await actions[command.action]();
  }

  return { askAlreadyOut, calculate, openInvoices, process, replyAlreadyOut };
}

module.exports = {
  GROUPS,
  afterBill,
  billLines,
  createFreeBalanceService,
  fitOf,
  goalGapCents,
  headline,
  hintLines,
  joinPt,
  missingData,
  moneyLine,
  paceLine,
  paidCommand,
  parseFreeBalanceCommand,
  setAsideLine,
  sourceLine,
  untilText,
  wholeReais,
};
