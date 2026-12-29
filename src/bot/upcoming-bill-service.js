'use strict';

const { daysBetween, isUtility } = require('../bank/classify');
const { parsearParcelamento } = require('../expense-parser');
const { YEARLY, nameMatches } = require('./annual-expense');
const { isBillName, isMonthlyName } = require('./bill-names');
const { ANY_BILL } = require('./bill-payment');
const { invoiceOf } = require('./card-bill-name');
const { parseIso } = require('./card-cycle');
const { HABITS, detectarCategoria, isHabitName } = require('./categories');
const { chargesIn } = require('./charge-list');
const { isOpen } = require('./charge-state');
const { fixedCommand } = require('./command-builder');
const { MONTH_NAMES } = require('./date-text');
const { formatDateBr, formatShort, normalizedCommand, plainValue, toCents } = require('./finance-utils');
const { afterBill, fitOf, moneyLine, paidCommand, untilText } = require('./free-balance-service');
const { normalizeNickname } = require('./friend-matcher');
const { parseAmountAnswer } = require('./goals');
const { billLine, billQuestion } = require('./monthly-bills');
const { NODE, firstDay, payOneOffs, readOneOffs } = require('./one-off-bill');
const { fixedOccurrences } = require('./payday');
const { takeWhen } = require('./relative-date');
const { SIM, annualSuggestion, fixedSuggestion, goalSuggestion, savedSuggestion } = require('./suggestions');
const { cleanLabel, normalizeText } = require('./text-utils');
const { NO_NAME, dayAnswer, eitherAnswer, parseBillCommand, readArrived, readDebt, readEither, readReminder, readUpcoming } = require('./upcoming-bill');
const { sessionTag } = require('./user-data');

const ACTION = 'conta_avulsa';
const MAX_LENGTH = 300;
const MAX_OPEN = 50;
const WEEK_DAYS = 7;
const SOON_DAYS = 20;
const EXACT_DAYS = 60;
const NOT_YET = '📅 Ainda não é gasto, então não anotei.';

const BILL_KIND = /^(?:conta|boleto|fatura|mensalidade|carn[eê]) d[eoa]s? /i;
// "Guardar 300 para o aluguel" é para já. "Para a faculdade" pode ser um plano de anos.
const DUE_SOON = /\b(?:boletos?|contas?|carnes?|aluguel|condominio|luz|energia|agua|gas|internet|telefone|celular|dividas?|multas?|prestac(?:ao|oes)|parcelas?|taxas?|impostos?|guias?)\b/;

const EVERY = /^(?:(?:e|eh|vem|vence|sim|pago) )*(?:(?:todo|cada|por) mes(?:(?: no)? dia (\d{1,2}))?|todos os meses|mensal(?:mente)?|todos? (?:os |santo )?dias? (\d{1,2})(?: .*)?)$/;
const ONCE = /^(?:nao )?(?:(?:e|eh|so|apenas|somente) )*(?:(?:n?ess[ae]|n?est[ae]|dess[ae]|dest[ae]|uma|1) vez|(?:n?ess|n?est|dess|dest)e mes|(?:conta )?avulsa)(?: so)?$/;
const ANOTHER = /^(?:(?:e|eh|nao e|sim) )*(?:outr[oa]|diferente|(?:um|uma) nov[oa]|nov[oa])(?: (?:conta|boleto))?$/;
const PAID = /^(?:sim )?(?:(?:eu )?ja )?(?:paguei|quitei|(?:foi |esta |ta )?pag[oa])(?: ja| hoje)?$/;
const UNPAID = /^(?:(?:eu )?(?:ainda )?nao(?: (?:ainda|paguei|quitei|foi|esta|ta|pag[oa]))*|(?:ainda )?(?:falta(?: pagar)?|vou pagar)(?: ainda)?)$/;
const NOT_SURE = /^(?:(?:eu )?nao (?:sei|lembro|tenho certeza)|sei la|depende|tanto faz|qualquer (?:um|dia))\b/;

const clean = (value) => String(value || '').normalize('NFC').trim().replace(/[!.\s]+$/, '').replace(/[^\S\n]+/g, ' ');
const plainAnswer = (text) => normalizedCommand(String(text || '').replace(/[,;]/g, ' '));
const amountOf = ({ valor }) => formatShort(toCents(valor));
const dayMonth = (iso) => formatDateBr(iso).slice(0, 5);
const isBill = (nome) => isBillName(nome) || nome === NO_NAME;
const isComplete = ({ due, valor }) => Boolean(due && valor);
const isHabit = (nome) => !isBill(nome) && isHabitName(nome);
const isSameName = (a, b) => normalizeText(a) === normalizeText(b);
const fixedOf = ({ due, nome, valor }) => fixedCommand({ dia: due ? parseIso(due).day : 1, nome, valor: valor || 1 });
const asExpense = ({ nome, valor }) => ({ desc: nome.toLowerCase(), valor });

function withIntro(intro, result) {
  return typeof result === 'string' ? `${intro}\n\n${result}` : { ...result, message: `${intro}\n\n${result.message}` };
}

const answerOf = (result) => (typeof result === 'string' ? { message: result } : result);

function lineOf({ due, nome, todoMes, valor }) {
  return `• *${nome}*: ${amountOf({ valor })}, ${todoMes ? `todo dia ${parseIso(due).day}` : `para ${dayMonth(due)}`}`;
}

function whenPaid({ nome, valor }) {
  const command = paidCommand({ cents: toCents(valor), desc: nome, tipo: 'conta' });

  return command && `Quando pagar, envie *${command}*.`;
}

// Pergunta o que falta, uma conta por vez.
function questionFor(bills) {
  const { due, mes, nome, valor } = bills.find((bill) => !isComplete(bill));

  return valor
    ? `Para que dia${mes ? ` de ${MONTH_NAMES[parseIso(mes).monthIndex]}` : ''} é *${nome}*, ${amountOf({ valor })}? Responda só o dia, como *28*. Com ele eu já separo esse dinheiro.`
    : `De quanto é *${nome}*${due ? `, para ${dayMonth(due)}` : ''}? Responda só o valor, como *300*. Com ele eu já separo esse dinheiro.`;
}

// O que a conta faz com o dinheiro até o salário. Sem renda nem saldo, não há o que dizer.
function verdict(balance, { due, valor }) {
  if (!balance) {
    return '';
  }

  if (due >= balance.pagamento) {
    return afterBill(balance, due);
  }

  const { isTight, left, lines } = fitOf(balance, { value: valor, verb: 'pagar' });

  if (left >= 0) {
    return lines.slice(0, isTight ? 2 : 1).join('\n');
  }

  return left + balance.metaCents >= 0
    ? `⚠️ *Cabe, mas tira da sua meta.* Depois de pagar, faltam ${formatShort(-left)} para guardar o que você planejou.`
    : `⚠️ *Vai faltar dinheiro.* Depois de pagar, faltam ${formatShort(-(left + balance.metaCents))} ${untilText(balance)}.`;
}

// Contas que ainda vão vencer, contadas em uma conversa. As de todo mês viram gasto fixo; as que se
// pagam uma vez só (boleto, dentista) ficam guardadas aqui, com o dinheiro separado até o pagamento.
// `limitFor` sugere um limite para o gasto do dia a dia e `register` roda um comando do bot. A fatura do
// cartão tem o próprio lugar: `tellInvoice` guarda e `forgetInvoice` tira.
function createUpcomingBills({ balances, canCharge = false, dateUtils, financeData, forgetInvoice, limitFor, now = () => new Date(), register, tellInvoice }) {
  const today = () => dateUtils.todayIso(now());
  const dueText = (due) => (due === today() ? 'é para hoje' : `${due < today() ? 'venceu em' : 'é para'} ${dayMonth(due)}`);
  const calculate = async (session, phone) => (await balances.calculate(session, phone)).balance;

  // ─── O QUE JÁ ESTÁ GUARDADO ─────────────────────────────
  // As contas em aberto e o gasto que pagou cada uma das outras.
  async function load(tag) {
    const [node, fixed] = await financeData.readAll(tag, [NODE, 'fixos']);
    const bills = readOneOffs(node, { localDate: (iso) => dateUtils.todayIso(new Date(iso)), today: today() });
    const expenses = bills.length ? await financeData.listExpenses(tag, { from: firstDay(bills), to: today() }) : [];
    const payments = payOneOffs(bills, expenses, { monthly: (from, to) => fixedOccurrences(fixed || {}, from, to), today: today() });

    return { expenses, open: bills.filter((bill) => !payments.has(bill)), payments };
  }

  // "Paguei o dentista": a conta em aberto diz quanto.
  async function findOpen(session, nome) {
    const { open } = await load(sessionTag(session));

    return open.find(({ desc }) => isSameName(desc, nome)) || open.find(({ desc }) => nameMatches(nome, desc)) || null;
  }

  // ─── A FATURA DO CARTÃO ─────────────────────────────────
  // Em "luz 120 e nubank 800 dia 28", os R$ 800 são da fatura. `others` são as outras contas.
  async function splitInvoices(session, bills) {
    const cards = Object.values((await financeData.read(sessionTag(session), 'cartoes')) || {}).filter((card) => card?.apelido);
    const read = bills.map((bill) => ({ bill, card: invoiceOf(bill.nome, cards) }));

    return {
      invoices: read.filter(({ card }) => card !== null).map(({ bill: { due, hasDay = true, valor }, card }) => ({ name: card, payDate: hasDay ? due : null, valor })),
      others: read.filter(({ card }) => card === null).map(({ bill }) => bill),
    };
  }

  // Junto com outras contas só cabe uma pergunta, então a fatura que falta completar fica para depois.
  async function tellInvoices(session, phone, invoices, { isOnly }) {
    const answers = [];

    for (const invoice of invoices) {
      const told = answerOf(await tellInvoice(session, phone, { ...invoice, isOnly }));

      if (isOnly) {
        return told;
      }

      answers.push(told.pending ? `💳 A fatura, conte separado, com o cartão, o valor e o dia: *fatura ${invoice.name || 'Nubank'} ${plainValue(invoice.valor || 800)} dia 28*.` : told.message);
    }

    return { message: answers.join('\n') };
  }

  function newId(index) {
    return `c${now().getTime().toString(36)}${index}${Math.random().toString(36).slice(2, 6)}`;
  }

  // Grava as contas completas e conta como fica o dinheiro. `troca` é a que muda de valor ou de dia.
  async function save(session, phone, all, { troca = null } = {}) {
    const tag = sessionTag(session);
    const { invoices, others: bills } = await splitInvoices(session, all);

    if (invoices.length) {
      const told = await tellInvoices(session, phone, invoices, { isOnly: all.length === 1 });

      return bills.length ? withIntro(told.message, await save(session, phone, bills, { troca })) : told;
    }

    const fixed = bills.filter((bill) => bill.todoMes && fixedOf(bill));
    const once = bills.filter((bill) => !fixed.includes(bill));
    const { open } = await load(tag);
    const answers = [];

    if (open.length + once.length > MAX_OPEN) {
      return `Você já tem ${open.length} contas a pagar. Para tirar uma que não vale mais, envie *apagar conta boleto*.`;
    }

    for (const bill of fixed) {
      answers.push(await register(session, fixedOf(bill)));
    }

    if (once.length) {
      await financeData.note(tag, Object.fromEntries(once.map(({ due, nome, valor }, index) => {
        const old = open.find(({ cents, date, desc, id }) => id === troca || (isSameName(desc, nome) && cents === toCents(valor) && date === due));

        return [`${NODE}/${old?.id || newId(index)}`, { cat: detectarCategoria(nome), criadoEm: old?.em || now().toISOString(), desc: nome, valor, vencimento: due }];
      })));
    }

    if (fixed.length === 1 && !once.length) {
      return answers[0];
    }

    const balance = await calculate(session, phone);
    const [first] = bills;
    const [soonest] = bills.map(({ due }) => due).sort();
    const isNow = Boolean(balance) && soonest < balance.pagamento;
    const until = first.due === today() ? 'para pagar hoje' : `até ${first.due < today() ? 'você pagar' : dayMonth(first.due)}`;
    const single = isNow
      ? `📌 Separei *${amountOf(first)}* para *${first.nome}*, ${until}.`
      : `📌 Anotei *${first.nome}*: ${amountOf(first)}, para ${dayMonth(first.due)}.`;

    return [
      ...(bills.length > 1 ? [`📌 *${bills.length} contas anotadas*`, ...bills.map((bill) => lineOf({ ...bill, todoMes: fixed.includes(bill) }))] : [single]),
      balance ? afterBill(balance, soonest) : 'Quando você me contar seu saldo ou salário, eu já desconto esse valor.',
      whenPaid(once[0] || first),
    ].filter(Boolean).join('\n');
  }

  // ─── O QUE DIZER DE CADA CONTA ──────────────────────────
  // "Mês que vem" diz o mês, mas não o dia.
  function toItem({ due, hasDay, nome, valor }, isOnce = false) {
    const isPeriod = Boolean(due) && !hasDay && due.slice(0, 7) !== today().slice(0, 7) && daysBetween(today(), due) > WEEK_DAYS;

    return { due: isPeriod ? null : due, mes: isPeriod ? due : null, nome, todoMes: !isOnce && isMonthlyName(nome), valor };
  }

  // Venceu, ou é para hoje: talvez já seja um gasto.
  function askPaid(item) {
    return {
      message: `📅 *${item.nome}*, ${amountOf(item)}, ${dueText(item.due)}: já pagou?\nResponda *SIM* para eu anotar o gasto de hoje, ou *NÃO* para eu separar esse dinheiro até você pagar.`,
      pending: { acao: ACTION, contas: [item], espera: 'pago' },
    };
  }

  // A conta que vem todo mês fica cadastrada, e o dinheiro dela já sai do saldo livre em todos eles.
  async function monthlyBill(session, phone, item, { isUnpaid = false } = {}) {
    const { due, valor } = item;
    const short = cleanLabel(item.nome.replace(BILL_KIND, ''));
    const nome = isMonthlyName(short) ? short : item.nome;
    const dia = due ? parseIso(due).day : null;
    const bills = Object.values((await financeData.read(sessionTag(session), 'fixos')) || {}).filter((bill) => bill?.desc);
    const saved = bills.find(({ desc }) => nameMatches(nome, desc) || nameMatches(desc, nome) || isSameName(desc, nome));
    // Dois boletos podem ser contas diferentes. Dois aluguéis, não.
    const isSaved = saved && (!ANY_BILL.test(normalizeText(nome)) || dia === saved.dia || toCents(saved.value) === toCents(valor));

    if (!isSaved) {
      const bill = { dia, due, nome, termina: false, valor };

      if (!item.todoMes || !fixedOf({ due, nome, valor })) {
        return null;
      }

      if (due && valor && due <= today() && !isUnpaid) {
        return askPaid({ ...item, nome });
      }

      return {
        message: dia && valor ? [
          `📅 *${nome}*, ${amountOf(item)}, ${dueText(due)}. Ainda não é gasto, então não anotei.`,
          `Quer que eu cadastre para todo dia ${dia} e já separe esse dinheiro? ${SIM}`,
          'Se é só desta vez, responda *SÓ DESTA VEZ*.',
        ].join('\n') : `${NOT_YET}\n${billQuestion([bill])}`,
        pending: { acao: 'contas', contas: [bill] },
      };
    }

    const isSame = (!valor || toCents(saved.value) === toCents(valor)) && (!dia || dia === saved.dia);
    const command = !isSame && fixedCommand({ dia: dia || saved.dia, nome: saved.desc, valor: valor || saved.value });

    if (command) {
      return {
        message: `📅 *${saved.desc}* está nas suas contas com ${amountOf({ valor: saved.value })}, todo dia ${saved.dia}.\nQuer que eu mude para ${amountOf({ valor: valor || saved.value })}, todo dia ${dia || saved.dia}? ${SIM}`,
        pending: { acao: 'comando', comando: command },
      };
    }

    const balance = await calculate(session, phone);

    return [
      `📅 *${saved.desc}*, ${amountOf({ valor: saved.value })}, já está nas suas contas, todo dia ${saved.dia}. Quando pagar, envie *${saved.desc.toLowerCase()} ${plainValue(saved.value)}*.`,
      balance && moneyLine(balance),
    ].filter(Boolean).join('\n');
  }

  // Compra do dia a dia: saber se cabe já basta.
  async function justCheck(session, phone, { due, nome, valor }) {
    const check = await balances.process(session, phone, `posso gastar ${plainValue(valor)}?`);
    const command = `*${nome.toLowerCase()} ${plainValue(valor)}*`;

    return due
      ? `📅 *${nome}*, ${amountOf({ valor })}, é para ${dayMonth(due)}: ainda não anotei. Quando pagar, envie ${command}.\n\n${check}`
      : `${check}\n\nAinda não anotei. Quando gastar, envie ${command}.`;
  }

  // Já existe uma com este nome em aberto: é a mesma, a mesma com outro valor ou dia, ou outra conta?
  async function sameName(session, phone, item, twin) {
    const { nome } = item;
    const due = item.due || (item.mes ? null : twin.date);
    const valor = item.valor || twin.cents / 100;
    const [isSameValue, isSameDay] = [toCents(valor) === twin.cents, due === twin.date];

    if (isSameValue && isSameDay) {
      const balance = await calculate(session, phone);

      return [
        `📅 *${twin.desc}*, ${formatShort(twin.cents)}, já está nas contas a pagar, para ${dayMonth(twin.date)}.`, balance && moneyLine(balance), whenPaid({ nome: twin.desc, valor }),
      ].filter(Boolean).join('\n');
    }

    return due && (isSameValue || isSameDay || !ANY_BILL.test(normalizeText(nome))) ? {
      message: [
        `📅 *${twin.desc}* está nas contas a pagar: ${formatShort(twin.cents)} em ${dayMonth(twin.date)}.`,
        `Mudo para ${amountOf({ valor })} em ${dayMonth(due)}? ${SIM}`,
        'Se é outra conta, responda *OUTRA*.',
      ].join('\n'),
      pending: { acao: ACTION, contas: [{ due, nome, valor }], espera: 'sim', troca: twin.id },
    } : null;
  }

  // Separa o dinheiro de contas que se pagam uma vez só. Com `isAsked`, a pessoa já pediu.
  async function setAside(session, phone, items, { isAsked = false, isMonthly = false, notes = [] } = {}) {
    const [first] = items;
    const twin = items.length === 1 && (await load(sessionTag(session))).open.find(({ desc }) => isSameName(desc, first.nome));
    const known = twin && await sameName(session, phone, first, twin);
    const ask = (espera, lines) => ({ message: [...lines, ...notes].filter(Boolean).join('\n'), pending: { acao: ACTION, contas: items, espera } });

    if (known) {
      return known;
    }

    if (!items.every(isComplete)) {
      return ask('dado', [!isAsked && NOT_YET, questionFor(items)]);
    }

    if (isAsked) {
      return await save(session, phone, items);
    }

    if (items.length > 1) {
      return ask('sim', [`${NOT_YET} Separo o dinheiro destas contas até você pagar?`, ...items.map(lineOf), SIM]);
    }

    const { due, nome } = first;

    if (due <= today()) {
      return askPaid(first);
    }

    const balance = await calculate(session, phone);

    return ask('sim', [
      `📅 *${nome}*, ${amountOf(first)}, é para ${dayMonth(due)}: ainda não anotei.`,
      verdict(balance, first),
      `${balance && due >= balance.pagamento ? 'Anoto nas contas a pagar?' : 'Separo esse dinheiro até lá?'} ${SIM}`,
      (isMonthly || isBill(nome) || isUtility(nome)) && 'Se vem todo mês, responda *TODO MÊS*.',
    ]);
  }

  // "Aluguel 900 e boleto 300 dia 28": cada conta é guardada do seu jeito.
  async function severalBills(session, phone, { bills, kind }, { isAsked, isOnce, past }) {
    const items = bills.map((bill) => toItem(bill, isOnce));

    if (!isAsked && !kind && items.some(({ nome }) => isHabit(nome))) {
      return [
        '📅 Esse dia ainda não chegou, então não anotei nada.',
        ...(past ? [`Se já pagou, diga também o mês: *dia ${dayMonth(past)}*.`] : []),
        `Se vai pagar, envie uma conta por vez: *aluguel 900 dia ${parseIso(bills.find(({ due }) => due).due).day}*.`,
      ].join('\n');
    }

    if (!items.every((item) => item.todoMes && item.valor && fixedOf(item))) {
      return await setAside(session, phone, items, { isAsked });
    }

    // Só contas do mês: o cadastro delas sabe perguntar o que falta.
    const contas = items.map(({ due, nome, valor }) => ({ dia: due ? parseIso(due).day : null, due, nome, termina: false, valor }));

    return {
      message: contas.every(({ dia }) => dia)
        ? `${NOT_YET} Quer que eu cadastre estas contas e já separe o dinheiro todo mês?\n${contas.map(billLine).join('\n')}\n${SIM}`
        : `${NOT_YET}\n${billQuestion(contas)}`,
      pending: { acao: 'contas', contas },
    };
  }

  async function propose(session, phone, { bills: all, kind }, options = {}) {
    const { invoices, others: bills } = await splitInvoices(session, all);
    const told = invoices.length ? await tellInvoices(session, phone, invoices, { isOnly: all.length === 1 }) : null;
    const answered = bills.length ? await proposeBills(session, phone, { bills, kind }, options) : null;

    return told && answered ? withIntro(told.message, answered) : told || answered;
  }

  async function proposeBills(session, phone, { bills, kind }, { isAsked = false, isOnce = false, notes = [], past = null }) {
    if (bills.length > 1) {
      return await severalBills(session, phone, { bills, kind }, { isAsked, isOnce, past });
    }

    const [bill] = bills;
    const { due, hasDay, nome, valor } = bill;
    const item = toItem(bill, isOnce);
    const days = due ? daysBetween(today(), due) : 0;
    const isFar = days > SOON_DAYS && due.slice(0, 7) !== today().slice(0, 7) && !isBill(nome) && !(hasDay && days <= EXACT_DAYS);
    const monthly = isOnce ? null : await monthlyBill(session, phone, item, { isUnpaid: isAsked });

    if (monthly || (kind === 'costuma' && !due)) {
      return monthly;
    }

    if (!isAsked && valor && ((kind === 'gasta' && !due) || (isHabit(nome) && kind !== 'deve' && !isFar))) {
      return await justCheck(session, phone, bill);
    }

    // Longe e sem dia certo, dá para juntar antes.
    if (!isAsked && isFar) {
      return kind === 'costuma'
        ? annualSuggestion({ mes: parseIso(due).monthIndex + 1, nome, valor })
        : goalSuggestion({ nome, prazo: due, valor }, today(), `${NOT_YET} Que tal juntar antes?`);
    }

    return await setAside(session, phone, [item], { isAsked, isMonthly: kind === 'costuma', notes });
  }

  // ─── FRASES E PEDIDOS ───────────────────────────────────
  // Tem um dia que ainda vai chegar, ou diz que falta pagar. Só responde depois que nenhum comando entendeu.
  async function answer(session, phone, value) {
    const text = clean(value);

    if (!text || text.length > MAX_LENGTH) {
      return null;
    }

    const { ahead, date, rest } = takeWhen(text, today());
    const plan = ahead && parsearParcelamento(rest);

    if (plan) {
      const purchase = `${plainValue(plan.valor)} em ${plan.parcelas}x`;

      return `📅 Esse dia ainda não chegou, então não anotei. Se já comprou, envie *comprei ${plan.desc} ${purchase}*.\nPara ver se cabe: *simular compra ${purchase}*.`;
    }

    const found = readUpcoming(text, today());

    // "Cadastrar boleto 300 dia 28" já é o pedido. Gasto do dia a dia se anota quando acontece.
    return found && await propose(session, phone, found, { isAsked: found.kind === 'anota' && !found.bills.some(({ nome }) => isHabit(nome)), past: date });
  }

  // "A conta de luz veio 120" ainda pode estar por pagar: anotar sem perguntar contaria duas vezes depois.
  function arrived({ nome, valor }) {
    return {
      message: `📄 *${nome}*, ${amountOf({ valor })}: já pagou? Responda *SIM* para eu anotar o gasto de hoje.\nSe ainda não, responda o dia em que vence, como *dia 28*, e eu separo esse dinheiro.`,
      pending: { acao: ACTION, contas: [{ due: null, nome, valor }], espera: 'pago', validadeMin: 10 },
    };
  }

  // O bot não manda lembrete no dia. O que ele faz é mostrar a conta antes e já separar o dinheiro.
  async function remind(session, phone, { dia, nome, said, valor }) {
    const intro = 'Ainda não mando lembrete no dia do vencimento. Mas, com a conta cadastrada, ela aparece em *contas a pagar* e no *fechamento semanal*, e eu já separo o dinheiro dela.';
    const found = said && readUpcoming(`pagar ${said}`, today());
    const result = (found && await propose(session, phone, found)) || (valor && dia && fixedSuggestion({ dia, nome, valor }));

    return withIntro(intro, result || `Para cadastrar: *gasto fixo ${nome} 120 dia ${dia || 10}*`);
  }

  async function debt(session, phone, { nome, valor }) {
    return await propose(session, phone, { bills: [{ due: null, hasDay: false, nome, valor }], kind: 'deve' }, {
      notes: [
        `Se já pagou, envie *paguei ${plainValue(valor)} para ${nome}*.`,
        ...(canCharge && !isBill(nome) ? ['Se essa pessoa também usa o SalvaMoney, peça uma cobrança por aqui: ela fica guardada em *quanto eu devo?*'] : []),
      ],
    });
  }

  // "Lembrar Carlos", com cobrança aberta para o Carlos, é o lembrete da cobrança dele, e não o de uma conta:
  // quem responde é o serviço de cobranças.
  async function isChargeReminder(session, value) {
    const [, number, name] = normalizedCommand(value).match(/^lembrar (?:(?:a )?cobranca (\d{1,3})|(?:o |a )?(\D+))$/) || [];

    if (!canCharge || (!number && !name)) {
      return false;
    }

    const [friends, sent] = await financeData.readAll(sessionTag(session), ['amigos', 'cobrancasEnviadas']);
    const open = chargesIn(sent).filter((charge) => isOpen(charge, today()));
    const tag = Object.keys(friends || {}).find((key) => friends[key]?.apelido && normalizeNickname(friends[key].apelido) === normalizeNickname(name || ''));

    return number ? open.length > 0 : open.some((charge) => String(charge.tagDestino) === tag);
  }

  // A conta que chegou, o lembrete e a dívida com alguém.
  async function talk(session, phone, value) {
    if (String(value || '').length > MAX_LENGTH || String(value).includes('\n')) {
      return null;
    }

    const [bill, reminder, owed] = [readArrived(value), readReminder(value), readDebt(value, today())];

    if (bill) {
      return arrived(bill);
    }

    if (reminder && await isChargeReminder(session, value)) {
      return null;
    }

    return reminder ? await remind(session, phone, reminder) : owed && await debt(session, phone, owed);
  }

  // "Separar 300 para o boleto" guarda para pagar. "Para a viagem" é economia, e "para o mercado", um limite.
  async function keepFor(session, phone, { bills, isDone, isSaving }) {
    const [{ due, nome, valor }] = bills;

    // "Separar 800 para o cartão" fala da fatura. "Guardei 500 para a fatura" é dinheiro guardado.
    if (!isSaving && (await splitInvoices(session, bills)).invoices.length) {
      return await propose(session, phone, { bills, kind: 'deve' }, { isAsked: true });
    }

    const [goals, annual] = await financeData.readAll(sessionTag(session), ['metas', 'despesasAnuais']);
    const isPlanned = Boolean(nome) && [goals, annual].flatMap((node) => Object.values(node || {})).some((plan) => plan?.nome && nameMatches(nome, plan.nome));
    const isDue = isSaving
      ? DUE_SOON.test(normalizeText(nome))
      : isBillName(nome) || Boolean(due) || !['Outros', ...HABITS].includes(detectarCategoria(nome));

    if (bills.length > 1 || (isDue && nome && !isPlanned && !YEARLY.test(nome))) {
      return await propose(session, phone, { bills, kind: 'deve' }, { isAsked: true });
    }

    // "Guardei 300 para a viagem" e "separei 300" já têm quem cuide disso.
    if (isSaving || (isDone && !nome)) {
      return null;
    }

    return nome && !isPlanned && isHabit(nome) ? await limitFor(session, { nome, valor }) : savedSuggestion({ nome, valor });
  }

  async function takeOut(session, phone, { cents, desc, id }) {
    await financeData.note(sessionTag(session), { [`${NODE}/${id}`]: null });

    const balance = await calculate(session, phone);

    return [
      `🗑️ Tirei *${desc}*, ${formatShort(cents)}, das contas a pagar.`,
      balance && moneyLine(balance),
      'Se foi engano, envie *desfazer*.',
    ].filter(Boolean).join('\n');
  }

  async function remove(session, phone, { isBill: saidBill, isGivenUp = false, isToPay, nome }) {
    const tag = sessionTag(session);
    const isCalled = (desc) => normalizeText(desc) === nome || nameMatches(desc, nome) || nameMatches(nome, desc);
    const { open } = await load(tag);
    const found = open.filter(({ desc }) => !nome || isCalled(desc));

    if (found.length > 1 || (found.length && !nome)) {
      return {
        message: ['Qual conta você quer tirar? Responda o número:', ...found.map(({ cents, date, desc }, index) => `*${index + 1}* - ${desc}, ${formatShort(cents)}, ${dayMonth(date)}`)].join('\n'),
        pending: { acao: ACTION, espera: 'qual', opcoes: found.map(({ id }) => id) },
      };
    }

    const [invoice] = !found.length && nome ? (await splitInvoices(session, [{ nome }])).invoices : [];

    if (found.length || invoice) {
      // "Apagar boleto" também pode ser o gasto que ela anotou com esse nome.
      const isExpense = !saidBill && (await financeData.listExpenses(tag, { from: `${today().slice(0, 7)}-01`, to: today() })).some(({ desc }) => isCalled(desc));

      if (!invoice) {
        return isExpense ? null : await takeOut(session, phone, found[0]);
      }

      const forgotten = isExpense ? null : await forgetInvoice(session, phone, invoice.name);

      if (forgotten) {
        return forgotten;
      }
    }

    if (!isToPay || !nome) {
      return null;
    }

    const fixed = Object.values((await financeData.read(tag, 'fixos')) || {}).find((item) => item?.desc && isCalled(item.desc));

    if (!fixed) {
      return `Não achei *${nome}* nas suas contas. Para ver o que falta pagar, envie *contas a pagar*.`;
    }

    const command = `apagar fixo ${fixed.desc.toLowerCase()}`;

    return isGivenUp
      ? { message: `Tiro *${fixed.desc}*, ${amountOf({ valor: fixed.value })}, das suas contas de todo mês? ${SIM}`, pending: { acao: 'comando', comando: command } }
      : await register(session, command);
  }

  // "Dentista 200 sexta": anotar a sexta errada estraga dois meses de uma vez.
  function askWhen(bill) {
    return {
      message: `📅 *${bill.nome}*, ${amountOf(bill)}: já foi, em ${dayMonth(bill.data)}, ou vai ser em ${dayMonth(bill.due)}?\nResponda *JÁ FOI* para eu anotar o gasto, ou *VAI SER* para eu separar esse dinheiro.`,
      pending: { acao: ACTION, contas: [bill], espera: 'quando', validadeMin: 10 },
    };
  }

  async function process(session, phone, text) {
    const isShort = String(text || '').length <= MAX_LENGTH;
    const command = isShort ? parseBillCommand(text, today()) : null;

    if (!command) {
      const either = isShort && readEither(text, today());

      return either && !isHabit(either.nome) ? askWhen(either) : null;
    }

    if (command.action === 'remove') {
      return await remove(session, phone, command);
    }

    if (command.action === 'aside') {
      return await keepFor(session, phone, command);
    }

    return command.bills.length
      ? await propose(session, phone, { bills: command.bills, kind: 'deve' }, { isAsked: true, isOnce: command.isOnce })
      : '📅 Me conte o nome, o valor e o dia, assim: *boleto 300 dia 28*.\nO dinheiro fica separado até você pagar.';
  }

  // ─── RESPOSTAS ──────────────────────────────────────────
  // Se ainda falta algo, pergunta. Se não, guarda.
  async function complete(session, phone, bills, { troca = null } = {}) {
    return bills.every(isComplete)
      ? { clear: true, ...answerOf(await save(session, phone, bills, { troca })) }
      : { message: questionFor(bills), pending: { acao: ACTION, contas: bills, espera: 'dado', ...(troca ? { troca } : {}) } };
  }

  async function replyPaid(session, phone, [bill], { later, leave, no, text, yes }) {
    const plain = plainAnswer(text);
    // "Ainda não" diz que falta pagar, não que é para ver isso depois.
    const isUnpaid = UNPAID.test(plain) || (no && !later && !leave);

    if (no && !isUnpaid) {
      return { clear: true, message: 'Tudo bem, não anotei nada.' };
    }

    if (yes || PAID.test(plain)) {
      return { clear: true, expense: asExpense(bill) };
    }

    const due = isUnpaid ? bill.due : dayAnswer(text, today());

    if (!due && !isUnpaid) {
      return null;
    }

    const item = { ...bill, due, todoMes: isMonthlyName(bill.nome) };
    const monthly = await monthlyBill(session, phone, item, { isUnpaid: true });

    if (!monthly) {
      return await complete(session, phone, [{ ...item, todoMes: false }]);
    }

    return typeof monthly === 'string' ? { clear: true, message: monthly } : monthly;
  }

  async function replyWhen(session, phone, [bill], { leave, no, text }) {
    const when = leave ? null : eitherAnswer(text, bill);

    if (when === 'foi') {
      return { clear: true, expense: { ...asExpense(bill), data: bill.data } };
    }

    if (when === 'vai') {
      return await complete(session, phone, [{ due: bill.due, nome: bill.nome, valor: bill.valor }]);
    }

    return no ? { clear: true, message: 'Tudo bem, não anotei nada.' } : null;
  }

  async function replyWhich(session, phone, options, { no, text }) {
    if (no) {
      return { clear: true, message: 'Tudo bem, não tirei nada.' };
    }

    const chosen = Object.values(options || {})[Number(plainAnswer(text)) - 1];
    const bill = chosen && (await load(sessionTag(session))).open.find(({ id }) => id === chosen);

    return bill ? { clear: true, message: await takeOut(session, phone, bill) } : null;
  }

  async function reply(session, phone, { contas, espera, opcoes, troca }, given) {
    const { no, text, yes } = given;
    const bills = Object.values(contas || {}).map((bill) => ({ due: null, mes: null, valor: null, ...bill }));
    const plain = plainAnswer(text);
    const [every, ...days] = plain.match(EVERY) || [];

    if (espera === 'qual') {
      return await replyWhich(session, phone, opcoes, given);
    }

    if (espera === 'quando') {
      return await replyWhen(session, phone, bills, given);
    }

    if (every) {
      const day = days.find(Boolean);

      return await complete(session, phone, bills.map((bill) => ({ ...bill, due: (day && dayAnswer(day, today())) || bill.due, todoMes: true })));
    }

    if (espera === 'pago') {
      return await replyPaid(session, phone, bills, given);
    }

    if (no) {
      return { clear: true, message: 'Tudo bem, não separei nada.' };
    }

    if (PAID.test(plain) && bills.length === 1 && bills[0].valor) {
      return { clear: true, expense: asExpense(bills[0]) };
    }

    if (troca && ANOTHER.test(plain)) {
      return await complete(session, phone, bills);
    }

    const missing = bills.find((bill) => !isComplete(bill));

    if (!missing) {
      // "Dia 30", no lugar do SIM, corrige o dia.
      const due = bills.length === 1 && /\bdia\b|\//.test(plain) ? dayAnswer(text, today()) : null;

      return yes || due ? await complete(session, phone, due ? [{ ...bills[0], due }] : bills, { troca }) : null;
    }

    if (NOT_SURE.test(plain)) {
      return `Pode ser aproximado, como *${missing.valor ? 28 : 300}*. Para corrigir depois, é só contar de novo com o mesmo nome.`;
    }

    const found = missing.valor ? { due: dayAnswer(text, today(), missing.mes) } : { valor: parseAmountAnswer(text, today())?.valor || null };

    return found.due || found.valor ? await complete(session, phone, bills.map((bill) => (bill === missing ? { ...bill, ...found } : bill)), { troca }) : null;
  }

  // "Só desta vez" ou "já paguei", no lugar do SIM para cadastrar todo mês.
  async function replyMonthly(session, phone, { contas }, { text }) {
    const bills = Object.values(contas || {});
    const plain = plainAnswer(text);

    if (PAID.test(plain) && bills.length === 1 && bills[0].valor) {
      return { clear: true, expense: asExpense(bills[0]) };
    }

    return ONCE.test(plain) && bills.length
      ? await complete(session, phone, bills.map(({ dia, due, nome, valor }) => ({
        due: due || (dia ? dayAnswer(String(dia), today()) : null), nome, todoMes: false, valor: valor || null,
      })))
      : null;
  }

  // O gasto anotado era uma destas contas? Então ela sai da lista, e a pessoa fica sabendo.
  async function afterExpense(session, { desc, valor }) {
    const { expenses, payments } = await load(sessionTag(session));
    const [saved] = expenses.filter((expense) => isSameName(expense.desc, desc) && toCents(expense.valorBruto ?? expense.value) === toCents(valor))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const [bill] = (saved && [...payments].find(([{ avulsa }, payment]) => avulsa && payment === saved)) || [];

    return bill ? `📌 *${bill.desc}* saiu das contas a pagar.` : '';
  }

  return { afterExpense, answer, findOpen, process, reply, replyMonthly, talk };
}

module.exports = { ACTION, createUpcomingBills };
