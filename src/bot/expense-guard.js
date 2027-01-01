'use strict';

const { daysBetween, isBillDescription, namesIssuer } = require('../bank/classify');
const { bestFirst } = require('../bank/match');
const { sameMerchant } = require('../bank/merchant');
const { isCardPurchase, isImported } = require('../services/transaction-store');
const { nameMatches } = require('./annual-expense');
const { billTitle, findNickname, invoiceOf, isSameInvoice, isStoreName, readCardBill } = require('./card-bill-name');
const { isAbout } = require('./card-bills');
const { addDaysIso } = require('./card-cycle');
const { parseObligationCommand } = require('./charge-commands');
const { compareExpenses } = require('./duplicate-finder');
const { MONEY_TEXT, formatCents, formatDateBr, formatMoney, fromCents, normalizedCommand, parsePositiveMoney, plainValue, toCents } = require('./finance-utils');
const { parseFriendCommand } = require('./friend-commands');
const { normalizeText } = require('./text-utils');
const { sessionTag } = require('./user-data');
const { saysItIsWrong, saysNeverMind } = require('./value-fix');

const BILL_DAYS = 20;
const CARD_HISTORY_DAYS = 45;
const TWIN_DAYS = 10;
const SAME_PAYMENT_DAYS = 5;
const UNPAID_DAYS = 31;
const REVERT_MS = 60 * 60 * 1000;
const ANSWER_MINUTES = 10;
const CARD = 'cartão';
// "Gastei 300 no cartão" e "50 no crédito" não dizem com o quê.
const JUST_CARD = /^(?:meu )?(?:cartao(?: de credito)?|credito)$/;
const PREFERENCE = 'preferencias/faturaComoGasto';

const NOT_PAID = [
  /^(?:(?:eu )?quero )?(?:apag(?:ar|a|ue)|cancel(?:ar|a|e)|delet(?:ar|a|e)|desfaz(?:er)?|exclu(?:ir|i|a)|remov(?:er|e|a)|tir(?:ar|a|e)) (?:o |esse |meu )?(?:ultimo )?pagamento d[aeo]s? (?:minha |meu )?(.{2,40})$/,
  /^(?:eu )?(?:ainda )?nao (?:paguei|foi pag[ao]) (?:ainda )?(?:a |o )?(?:minha |meu )?(.{2,40})$/,
];

function parseBillPreference(text) {
  const match = normalizedCommand(text).match(/^(nao )?(?:contar|somar|conte|some) (?:a )?fatura (?:como gasto|nos gastos)$/);

  return match ? { count: !match[1] } : null;
}

// "Apagar pagamento da fatura do nubank" e "não paguei a fatura": qual fatura voltou a ficar em aberto.
function readUnpaidBill(text) {
  const command = normalizedCommand(text).replace(/ ainda$/, '');

  return NOT_PAID.map((pattern) => (command.match(pattern) || [])[1]).find(Boolean) || null;
}

// "Uber no nubank" e "lanche no cartão nubank" dizem em qual fatura a compra entra.
function takeCard({ conta, desc }, cards) {
  const words = desc.split(' ');
  const plain = words.map(normalizeText);

  for (const { apelido, id } of cards) {
    const { at, size } = findNickname(words, apelido);
    const isLinked = /^(?:n[oa]|pel[oa]|com)$/.test(plain[at - 1]);
    const isFirst = at === 0 && /^(?:n?[oa]s?|em|com|d[eoa]s?|uma?|uns|umas)$/.test(plain[size]);

    if (at >= 0 && (isLinked || isFirst || (at > 0 && conta === 'cartao'))) {
      const rest = [...words.slice(0, isLinked ? at - 1 : at), ...words.slice(at + size + Number(isFirst))].join(' ');

      return rest ? { cartaoId: id, cartaoNome: apelido, conta: 'cartao', desc: rest } : null;
    }
  }

  return null;
}

const AMOUNT_ANSWER = new RegExp(`^(?:(?:foi|foram|deu|custou|paguei|gastei|uns|umas|mais ou menos|cerca de|e|so) )*(${MONEY_TEXT})(?: reais)?$`, 'i');
const NAME_START = /^(?:(?:foi|gastei|paguei|comprei) )?(?:(?:com|em|n[oa]s?|numa?|d[eoa]s?|pr[ao]|para) )?(?:(?:os?|as?|uma?) )?/i;
// Outro pedido no lugar da resposta: "ajuda", "meus gastos", "quanto posso gastar".
const NOT_A_NAME = /[\d?]|^(?:ajuda|menu|comandos|ver|meus?|minhas?|quant[oa]s?|qua(?:l|is)|como|onde|quando|resumo|relatorio|fechamento|revisar|painel|metas?|perfil|gastos?|list\w+|hoje|apagar|desfazer|conciliar|assinaturas|simular|investir|guard\w+|receb\w+|ganh\w+|entrou|saldo|tenho|nada|nenhum\w*|ativar|desativar|sair|oi|ola|bom|boa|obrigad[oa]|valeu|ok|sim|nao|talvez|acho|sei la|depende|tanto faz)\b/;
// "800" e, depois da pergunta, "recebi" ou "poupança": o valor não era de um gasto.
const MEANT = [
  ['(?:recebi|ganhei|entrou|caiu)(?: (?:hoje|agora|na conta))*', (value) => `recebi ${value}`],
  ['(?:guardei|poupei|juntei|(?:(?:n[ao]|para|pr[ao]|d[ao]|[oa]|minha|meu) )*(?:poupanca|caixinha|cofrinho|reserva))', (value) => `guardei ${value}`],
  ['(?:d[eo] )?(?:salario|renda)', (value) => `meu salário é ${value}`],
  ['(?:(?:saldo|tenho)(?: (?:hoje|agora|[nd]a conta|no banco))*|n[ao] (?:minha )?(?:conta|banco))', (value) => `tenho ${value} na conta`],
].map(([meaning, command]) => [new RegExp(`^(?:(?:foi|e|era|eu|que|isso|[oa]|meu|minha) )*${meaning}$`), command]);

// "Pendências", "minhas cobranças" e "meus amigos" também são outro pedido.
function isAboutFriends(answer) {
  const charge = parseObligationCommand(answer);

  return Boolean(parseFriendCommand(answer) || (charge && !charge.natural && !charge.soft));
}

function answeredName(text) {
  const answer = String(text || '').trim().replace(/[.!]+$/, '');
  const name = answer.replace(NAME_START, '');
  // "Errei" e "não era isso" desistem do valor: não dizem com o que foi o gasto.
  const isName = !NOT_A_NAME.test(normalizeText(answer)) && !saysItIsWrong(answer) && !saysNeverMind(answer) && !isAboutFriends(answer);

  return name && name.split(/\s+/).length <= 4 && isName ? name : '';
}

// Cuida do gasto digitado: pagar a fatura não é gastar de novo e o que já veio do
// banco não deve entrar outra vez.
function createExpenseGuard({
  balanceLine = async () => '', dateUtils, financeData, findBillPayment = async () => null, findOpenBill = async () => null, now = () => new Date(), openInvoices = async () => ({ invoices: [] }),
}) {
  function paymentChanges({ data, desc, valor }) {
    const id = `m${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

    return { [`pagamentosFatura/${id}`]: { criadoEm: now().toISOString(), data, desc, valor } };
  }

  function savedMessage({ desc, valor }) {
    return [
      `💳 Anotei o pagamento de *${desc}*: ${formatMoney(valor)}.`,
      'Não somei nos gastos, porque as compras do cartão já contam quando são feitas.',
      'Se preferir somar, envie *contar fatura como gasto*.',
    ].join('\n');
  }

  // "Paguei a fatura 800" e, no dia seguinte, "fatura do nubank 800" costumam ser o mesmo pagamento.
  async function findSamePayment(tag, { data, desc, valor }) {
    return Object.values((await financeData.read(tag, 'pagamentosFatura')) || {}).find((payment) => payment && toCents(payment.valor) === toCents(valor) &&
      Math.abs(daysBetween(payment.data, data)) <= SAME_PAYMENT_DAYS && isSameInvoice(payment.desc, invoiceOf(desc)));
  }

  // O pagamento mais novo do cartão, entre os que ainda podem ser desta fatura. `card` vazio vale para qualquer um.
  async function findPayment(tag, card) {
    const today = dateUtils.todayIso(now());

    return Object.entries((await financeData.read(tag, 'pagamentosFatura')) || {}).map(([id, payment]) => ({ ...payment, id }))
      .filter(({ data, desc }) => data && Math.abs(daysBetween(data, today)) <= UNPAID_DAYS && isSameInvoice(desc, card))
      .sort((a, b) => b.data.localeCompare(a.data) || String(b.criadoEm).localeCompare(String(a.criadoEm)))[0] || null;
  }

  // "Apagar fatura", quando não há valor guardado, pode ser o pagamento que a pessoa anotou.
  async function askUnpaid(session, card) {
    const payment = await findPayment(sessionTag(session), card);

    return payment && {
      message: `Quer tirar o pagamento de *${payment.desc}*, ${formatMoney(payment.valor)}? Responda *SIM* ou *NÃO*.`,
      pending: { acao: 'comando', comando: `apagar pagamento da fatura ${invoiceOf(payment.desc) || ''}`.trim() },
    };
  }

  async function forgetPayment(session, phone, bill) {
    const tag = sessionTag(session);
    const card = invoiceOf(bill, await listCards(tag));
    const payment = card === null ? null : await findPayment(tag, card);

    if (!payment) {
      return null;
    }

    const { desc, id, valor } = payment;

    await financeData.note(tag, { [`pagamentosFatura/${id}`]: null });

    return { clear: true, message: [`🗑️ Tirei o pagamento de *${desc}*, ${formatMoney(valor)}.`, await balanceLine(session, phone), 'Se foi engano, envie *desfazer*.'].filter(Boolean).join('\n') };
  }

  async function hasCardPurchases(tag, date) {
    const expenses = await financeData.listExpenses(tag, { from: addDaysIso(date, -CARD_HISTORY_DAYS), to: date });

    return expenses.some((expense) => isCardPurchase(expense) && expense.date <= date &&
      daysBetween(expense.date, date) <= CARD_HISTORY_DAYS);
  }

  async function listCards(tag) {
    return Object.entries((await financeData.read(tag, 'cartoes')) || {})
      .filter(([, card]) => card?.apelido).map(([id, { apelido }]) => ({ apelido, id }))
      .sort((a, b) => b.apelido.length - a.apelido.length);
  }

  // Completa o gasto com o cartão que a pessoa citou, entre os que ela cadastrou. O pagamento da fatura fica
  // com um nome só, e `soCartao` marca o gasto que não diz mais nada além do cartão: "nubank 300".
  async function withCard(session, expense) {
    const desc = String(expense.desc || expense.descricao || '').trim();
    const tag = sessionTag(session);
    const cards = desc && !isBillDescription(desc) ? await listCards(tag) : [];
    const { isAlone, isBill, name, title } = readCardBill(desc, cards);
    const isOnCard = expense.conta === 'cartao';
    const soCartao = (isOnCard && JUST_CARD.test(normalizeText(desc)) && CARD) || (isAlone && (isOnCard || !isStoreName(name)) && name);

    // Quem conta a fatura como gasto não anota as compras do cartão.
    if (soCartao && await financeData.read(tag, PREFERENCE) !== true) {
      return { ...expense, soCartao };
    }

    return isBill || soCartao ? { ...expense, desc: title } : { ...expense, ...takeCard({ ...expense, desc }, cards) };
  }

  // O pagamento da fatura, ou só o nome do cartão no lugar da compra: as compras dela já contam como gasto. Quem prefere
  // contar a fatura inteira não anota as compras, e aí ela é um gasto como outro qualquer.
  async function isCardBill(session, { conta = null, desc }) {
    return await financeData.read(sessionTag(session), PREFERENCE) !== true && (isBillDescription(desc) || Boolean((await withCard(session, { conta, desc })).soCartao));
  }

  // "Gastei 300 no cartão" e "nubank 300" não dizem se foi uma compra ou o pagamento da fatura.
  function askWhat({ conta = null, data = null, onde = CARD, valor }) {
    return {
      message: `💳 ${formatMoney(valor)} no ${onde === CARD ? CARD : `*${onde}*`}, com o quê? Responda, por exemplo: *mercado*.\nSe foi o pagamento da fatura, responda *fatura*.`,
      pending: { acao: 'gasto', ...(conta ? { conta } : {}), ...(data ? { data } : {}), onde, validadeMin: ANSWER_MINUTES, valor },
    };
  }

  async function beforeExpense(session, expense) {
    const desc = String(expense.desc || expense.descricao || '').trim();
    const valor = Number(expense.valor || expense.value || 0);

    if (valor > 0 && expense.soCartao) {
      return askWhat({ conta: expense.conta, data: expense.data, onde: expense.soCartao, valor });
    }

    if (!(valor > 0) || !isBillDescription(desc)) {
      return null;
    }

    const tag = sessionTag(session);
    const preference = await financeData.read(tag, PREFERENCE);

    if (preference === true) {
      return null;
    }

    const payment = { data: expense.data || dateUtils.todayIso(now()), desc, valor };
    const seen = await findBillPayment(session, session.phone, { cents: toCents(valor), date: payment.data });

    if (seen) {
      return [
        `💳 O banco já mostrou esse pagamento em ${formatDateBr(seen.date).slice(0, 5)}: ${formatCents(seen.cents)}. Não precisa anotar.`,
        'Ele não soma nos gastos, porque as compras do cartão já contam quando são feitas.',
      ].join('\n');
    }

    const noted = await findSamePayment(tag, payment);

    if (noted) {
      return {
        message: `💳 Já anotei o pagamento de *${noted.desc}*, ${formatMoney(valor)}, em ${formatDateBr(noted.data).slice(0, 5)}. Esse é outro? Responda *SIM* ou *NÃO*.`,
        pending: { ...payment, acao: 'fatura_repetida' },
      };
    }

    if (preference === false || await hasCardPurchases(tag, payment.data)) {
      await financeData.note(tag, paymentChanges(payment));

      return { message: savedMessage(payment), paid: true };
    }

    return {
      message: [
        `💳 *${desc}* · ${formatMoney(valor)}`,
        'Você já anota aqui as compras desse cartão?',
        '',
        '*1* - Sim. Então a fatura não soma de novo',
        '*2* - Não. Conte a fatura como gasto',
      ].join('\n'),
      pending: { ...payment, acao: 'fatura_manual' },
    };
  }

  async function replyBill(session, pending, { later, leave, no, sure, text }) {
    const command = normalizedCommand(text);
    const tag = sessionTag(session);

    if (leave || later) {
      return { clear: true, message: 'Tudo bem, não anotei nada.' };
    }

    if (sure || command === '1') {
      // Desfazer o pagamento não muda o que a pessoa respondeu sobre as compras.
      await financeData.commit(tag, { [PREFERENCE]: false });
      await financeData.note(tag, paymentChanges(pending));

      return { clear: true, message: savedMessage(pending), paid: true };
    }

    if (no || command === '2') {
      await financeData.commit(tag, { [PREFERENCE]: true });

      return {
        clear: true,
        expense: { data: pending.data, desc: pending.desc, valor: pending.valor },
        message: 'Certo. Vou contar as próximas faturas como gasto também. Para mudar: *não contar fatura como gasto*.',
      };
    }

    return /^\d+$/.test(command) ? 'Responda *1* ou *2*.' : null;
  }

  async function replyRepeated(session, payment, { no, yes }) {
    if (no) {
      return { clear: true, message: 'Tudo bem, não anotei de novo.' };
    }

    if (!yes) {
      return null;
    }

    await financeData.note(sessionTag(session), paymentChanges(payment));

    return { clear: true, message: savedMessage(payment), paid: true };
  }

  // O valor que a pessoa provavelmente pagou: o da conta guardada, o da conta fixa ou o da fatura em aberto.
  async function expectedValue(session, desc) {
    if (isBillDescription(desc)) {
      const { invoices } = await openInvoices(session, session.phone);
      const [bill] = [...invoices.filter((item) => isAbout(desc, item.desc)), ...(namesIssuer(desc) ? [] : invoices)]
        .filter(({ date }) => daysBetween(dateUtils.todayIso(now()), date) <= BILL_DAYS);

      return bill ? { value: fromCents(bill.cents), where: 'como estava em aberto' } : null;
    }

    const open = await findOpenBill(session, desc);

    if (open) {
      return { value: fromCents(open.cents), where: 'como nas contas a pagar' };
    }

    const fixed = Object.values((await financeData.read(sessionTag(session), 'fixos')) || {})
      .find((item) => item?.desc && toCents(item.value) > 0 && nameMatches(desc, item.desc));

    return fixed ? { value: Number(fixed.value), where: 'como no gasto fixo' } : null;
  }

  // "Gastei 50" e "paguei a luz": pergunta só o que falta. Conta fixa já tem o valor.
  async function askMissing(session, known) {
    const pending = { ...known, acao: 'gasto', validadeMin: ANSWER_MINUTES };

    if (known.solto) {
      return {
        message: `${formatMoney(known.valor)} de quê? 💸 Se foi um gasto, responda o nome, como *mercado*.\nSe não foi, responda *recebi*, *guardei* ou *tenho na conta*.`,
        pending,
      };
    }

    if (known.valor) {
      return known.conta === 'cartao' ? askWhat(known) : { message: `${formatMoney(known.valor)} com o quê? 💸 Responda, por exemplo: *mercado*.`, pending };
    }

    const { isBill, title } = readCardBill(known.desc, await listCards(sessionTag(session)));
    const desc = isBill ? title : known.desc;
    const expected = await expectedValue(session, desc);

    return {
      message: `Quanto foi *${desc}*? 💸${expected ? `\nSe foi ${formatMoney(expected.value)}, ${expected.where}, responda *sim*.` : ''}`,
      pending: { ...pending, desc, ...(expected ? { sugestao: expected.value } : {}) },
    };
  }

  // Devolve o gasto completo, uma mensagem ou null, se a pessoa mudou de assunto.
  function completeExpense({ conta, data, desc, onde, solto, sugestao, valor }, text, { yes }) {
    const known = { ...(conta ? { conta } : {}), ...(data ? { data } : {}) };
    const [, command] = (solto && MEANT.find(([pattern]) => pattern.test(normalizedCommand(text)))) || [];

    if (command) {
      return { again: command(plainValue(valor)) };
    }

    if (valor && onde && (yes || isBillDescription(answeredName(text)))) {
      return { expense: { ...(data ? { data } : {}), desc: billTitle(onde === CARD ? '' : onde), valor } };
    }

    if (valor) {
      const name = answeredName(text);

      return name ? { expense: { ...known, desc: onde && onde !== CARD ? `${name} no ${onde}` : name, valor } } : null;
    }

    const typed = normalizedCommand(text).match(AMOUNT_ANSWER);
    const amount = typed ? parsePositiveMoney(typed[1]) : yes && sugestao;

    return amount ? { expense: { ...known, desc, valor: amount } } : yes && 'Quanto foi? Responda só o valor, como *50*.';
  }

  async function process(session, phone, text) {
    const command = parseBillPreference(text);

    if (!command) {
      const unpaid = readUnpaidBill(text);

      return unpaid && await forgetPayment(session, phone, unpaid);
    }

    const tag = sessionTag(session);
    const changes = { [PREFERENCE]: command.count };

    if (!command.count) {
      await financeData.note(tag, changes);

      return 'Certo. Pagamento de fatura não soma mais nos gastos: só as compras contam.';
    }

    // Quem muda de ideia logo depois de anotar quer que aquele pagamento também conte.
    const recent = Object.entries((await financeData.read(tag, 'pagamentosFatura')) || {})
      .filter(([, payment]) => now().getTime() - Date.parse(payment?.criadoEm) <= REVERT_MS)
      .sort(([, a], [, b]) => b.criadoEm.localeCompare(a.criadoEm))[0];

    if (recent) {
      changes[`pagamentosFatura/${recent[0]}`] = null;
    }

    await financeData.commit(tag, changes);

    return {
      ...(recent ? { expense: { data: recent[1].data, desc: recent[1].desc, valor: recent[1].valor } } : {}),
      message: 'Certo. A fatura paga passa a contar como gasto. Para não contar duas vezes, não anote as compras desse cartão.',
    };
  }

  // A mesma compra anotada na conversa e também no painel: cada canal guardou a sua, e só a pessoa sabe se foram duas. Duas
  // iguais no mesmo canal ficam como estão: quem mandou duas vezes viu as duas respostas.
  function otherChannelWarning({ date, desc, value }, expenses, isPanel) {
    const same = expenses.find((other) => (other.origem === 'painel') !== isPanel && !isImported(other) && !other.previsto && !other.parcelaId &&
      other.date === date && toCents(other.value) === toCents(value) && sameMerchant(other.desc, desc));

    return same ? `⚠️ Você já tinha anotado *${same.desc}* de ${formatMoney(same.value)} nesse mesmo dia, ${isPanel ? 'pela conversa' : 'pelo painel'}. ${
      isPanel ? 'Se for a mesma compra, apague uma das duas.' : 'Se for a mesma compra, envie *apagar último*.'}` : '';
  }

  // Avisa na hora, em vez de esperar o fechamento da semana.
  async function duplicateWarning(session, expense) {
    const manual = {
      cat: expense.cat, createdAt: now().toISOString(), date: expense.data || dateUtils.todayIso(now()),
      desc: expense.desc || expense.descricao || '', origem: 'texto', value: expense.valor || expense.value,
    };
    const expenses = await financeData.listExpenses(sessionTag(session), {
      from: addDaysIso(manual.date, -TWIN_DAYS), to: manual.date,
    });
    const [twin] = expenses.filter((other) => isImported(other) && !other.previsto)
      .map((other) => ({ ...compareExpenses(manual, other), other })).filter(({ tipo }) => tipo).sort(bestFirst);

    if (!twin) {
      return otherChannelWarning(manual, expenses, expense.origem === 'painel');
    }

    const { other, rounding } = twin;

    return `⚠️ ${rounding ? `Uma compra de ${formatMoney(other.value)}` : 'Esse valor'} já ${other.origem === 'banco' ? 'veio do banco' : 'veio da fatura'} em ${formatDateBr(other.date).slice(0, 5)} como *${other.desc}*. Se for a mesma compra, envie *revisar*.`;
  }

  return { askMissing, askUnpaid, beforeExpense, completeExpense, duplicateWarning, isCardBill, process, replyBill, replyRepeated, withCard };
}

module.exports = { createExpenseGuard };
