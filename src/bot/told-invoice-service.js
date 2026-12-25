'use strict';

const { daysBetween, isBankName, isIssuerName } = require('../bank/classify');
const { billTitle } = require('./card-bill-name');
const { NO_CARD, isSameCard, settingsFromDue } = require('./card-bills');
const { computeCycle, parseIso, validDay } = require('./card-cycle');
const { UNNAMED_CARD, cardInTalk, cardRecord, matchCard } = require('./card-service');
const { readCardTalk } = require('./card-talk');
const { VALUE_SLOT } = require('./command-builder');
const { MONEY_TEXT, formatDateBr, formatShort, normalizedCommand, parsePositiveMoney, plainValue, toCents } = require('./finance-utils');
const { afterBill, moneyLine } = require('./free-balance-service');
const { takeWhen } = require('./relative-date');
const { titleCase } = require('./text-utils');
const { sessionTag } = require('./user-data');

const EARLY_CLOSING_DAYS = 7;
const ANSWER_MINUTES = 10;
const PAID = '(?:(?:eu|ja) )*(?:paguei|pagamos|quitei|quitamos|acab(?:ei|o) de (?:pagar|quitar))';
const PAID_CARD = [
  new RegExp(`^${PAID} (?:o |a |meu |minha )?(?<name>\\D+?|\\D*c6\\D*?)(?: de| deu)? (?<value>${MONEY_TEXT})(?: reais)?$`, 'i'),
  new RegExp(`^${PAID} (?<value>${MONEY_TEXT})(?: reais)? (?:d[oea]|para o|pr[oa]) (?<name>\\D+|\\D*c6\\D*)$`, 'i'),
  new RegExp(`^${PAID} (?:o |a |meu |minha )(?<name>\\D+|\\D*c6\\D*)$`, 'i'),
];
const DUE_ANSWER = /^(?:(?:vence|e|eh|no|todo|em|acho que|la pelo) )*(?:dia )?(\d{1,2})(?: ?\/ ?\d{1,2})?(?: d[eo] (?:todo |cada )?mes)?$/;

const dayMonth = (iso) => formatDateBr(iso).slice(0, 5);

// "A fatura fechou em 1200" dias antes do fechamento estimado: o cartão fecha mais cedo.
function closingDayFor(card, { closed, hasClosed }, today) {
  if (closed?.date) {
    return Number(closed.date.slice(8));
  }

  return hasClosed && daysBetween(today, computeCycle(card, today).fechamento) <= EARLY_CLOSING_DAYS ? Number(today.slice(8)) : card.diaFechamento;
}

function difference(cents, noted) {
  if (!noted) {
    return '';
  }

  if (Math.abs(cents - noted) < Math.max(100, cents / 100)) {
    return '👏 Bate com as compras que você anotou nesse cartão.';
  }

  return cents > noted
    ? `As compras anotadas nesse cartão somam ${formatShort(noted)}: faltam ${formatShort(cents - noted)}. Para achar quais, envie o arquivo CSV da fatura.`
    : `As compras anotadas nesse cartão somam ${formatShort(noted)}, ${formatShort(noted - cents)} a mais. Pode ter alguma repetida: envie *revisar*.`;
}

// "Minha fatura veio 1200" não é um gasto nem um pagamento: é quanto vai sair da conta no vencimento.
// O valor vira conta a pagar e é comparado com as compras já anotadas. `askAmount` pergunta quanto foi pago.
function createToldInvoiceService({ askAmount, balances, canSaveCards = false, dateUtils, financeData, now = () => new Date(), registerExpense }) {
  const today = () => dateUtils.todayIso(now());

  async function listCards(tag) {
    return Object.entries((await financeData.read(tag, 'cartoes')) || {})
      .filter(([, card]) => card?.apelido && computeCycle(card, today())).map(([id, card]) => ({ ...card, id }));
  }

  // "Paguei o nubank 1200" paga a fatura: não compra nada no Nubank. "Paguei 80 no nubank" pode ser uma compra.
  async function paidCard(session, text) {
    const { date, rest } = takeWhen(text, today());
    const { name, value } = PAID_CARD.map((pattern) => normalizedCommand(rest).match(pattern)).find(Boolean)?.groups || {};
    const valor = value && parsePositiveMoney(value);

    if (!name || (value ? !valor : /\?\s*$/.test(text)) || /\b(?:fatura|cartao)\b/.test(name)) {
      return null;
    }

    const card = matchCard(await listCards(sessionTag(session)), name, { exactly: true });

    if (!card && !isBankName(name)) {
      return null;
    }

    const payment = { ...(date ? { data: date } : {}), desc: billTitle(card?.apelido || titleCase(name)) };

    return valor ? await registerExpense(session, { ...payment, valor }) : await askAmount(session, payment);
  }

  // O nome e os dias ditos na mesma frase já corrigem ou cadastram o cartão. Volta o cartão atualizado e
  // `guessed`, o vencimento que a pessoa não disse: só se sabe em que dia ela vai pagar.
  async function learnCard(tag, said, { card, cards = [], name, rename }) {
    const known = validDay(card ? card.diaVencimento : (await financeData.read(tag, 'perfilFinanceiro'))?.vencimentoCartao);
    const isNew = !card && Boolean(name) && canSaveCards;
    const told = validDay(said.dueDay) || (!(isNew && cards.length) && known) || validDay(said.dueSoon);
    const dueDay = told || (said.payDate ? parseIso(said.payDate).day : null);
    const guessed = told ? null : dueDay;

    if (card) {
      // Mudou o vencimento, o fechamento muda junto.
      const fields = { ...card, apelido: rename || card.apelido, ...(dueDay === card.diaVencimento ? {} : settingsFromDue(dueDay)) };
      const updated = { ...fields, diaFechamento: closingDayFor(fields, said, today()) };
      const changed = Object.entries(updated).filter(([field, value]) => value !== card[field]);

      await financeData.commit(tag, Object.fromEntries(changed.map(([field, value]) => [`cartoes/${card.id}/${field}`, value])));

      return { card: updated, guessed };
    }

    if (dueDay && isNew) {
      const id = `card_${now().getTime().toString(36)}`;
      const guess = cardRecord({ dueDay, isDefault: !cards.length, name }, now());
      const record = { ...guess, diaFechamento: closingDayFor(guess, said, today()) };

      await financeData.commit(tag, { [`cartoes/${id}`]: record });

      return { card: { ...record, id }, guessed };
    }

    if (dueDay && dueDay !== known) {
      await financeData.commit(tag, { 'perfilFinanceiro/vencimentoCartao': dueDay });
    }

    return { card: null, guessed };
  }

  async function told(session, phone, said, options) {
    const tag = sessionTag(session);
    const { card, guessed } = await learnCard(tag, said, options);
    const name = card?.apelido || options.name;
    const label = name && name !== UNNAMED_CARD ? ` do ${name}` : '';
    const isMine = ({ desc }) => !name || desc === 'Fatura do cartão' || isSameCard(desc.replace('Fatura ', ''), name);
    const cents = toCents(said.amount);
    const before = (await balances.openInvoices(session, phone, { withReadings: false })).invoices.filter(isMine);

    await financeData.commit(tag, {
      ...(card ? { [`faturasInformadas/${NO_CARD}`]: null } : {}),
      [`faturasInformadas/${card?.id || NO_CARD}`]: {
        data: today(), em: now().toISOString(), ...(card || !name ? {} : { nome: name }), ...(said.payDate ? { pagarEm: said.payDate } : {}), valor: said.amount,
      },
    });

    const mine = (await balances.openInvoices(session, phone)).invoices.filter(isMine);
    const bill = mine.find(({ informada }) => informada);

    if (!bill && mine.length) {
      return mine.length > 1
        ? '💳 O banco conectado já me diz o valor das suas faturas, e ele se atualiza sozinho. Para ver: *minha fatura*.'
        : `💳 No banco conectado, a sua fatura${label} está em *${formatShort(mine[0].cents)}* e vence em ${dayMonth(mine[0].date)}. Uso esse valor, que se atualiza sozinho.`;
    }

    if (!cents) {
      return `💳 Certo, a fatura${label} está zerada. Não separei nada para ela.`;
    }

    if (!bill && !said.dueDay && !said.payDate) {
      return {
        message: `💳 Fatura${label}: *${formatShort(cents)}*. Que dia ela vence? Responda só o dia, como *12*, e eu deixo separado esse valor.`,
        pending: { acao: 'fatura_informada', falta: 'dia', fechou: said.hasClosed, nome: name || null, validadeMin: ANSWER_MINUTES, valor: said.amount },
      };
    }

    const noted = bill && before.find(({ fechamento }) => fechamento === bill.fechamento);
    const when = said.payDate ? `, para pagar em ${dayMonth(said.payDate)}` : bill && `, vence em ${dayMonth(bill.date)}`;
    const summary = `💳 Fatura${label}: *${formatShort(cents)}*${when || ''}. Deixei como conta a pagar, sem somar nos seus gastos.`;

    if (options.isShort) {
      return summary;
    }

    const { balance } = await balances.calculate(session, phone);

    return [
      summary,
      balance && bill ? afterBill(balance, bill.date) : '',
      difference(cents, noted ? noted.cents - (noted.previstoCents || 0) : 0),
      options.card && options.card.diaFechamento !== card.diaFechamento ? `Acertei também o fechamento: perto do dia ${card.diaFechamento}.` : '',
      guessed ? `Guardei o dia ${guessed} como vencimento desse cartão. Se for outro, me conte: *${name || 'meu cartão'} vence dia ${guessed === 10 ? 15 : 10}*.` : '',
      `Quando pagar, me conte: *paguei a fatura${label} ${plainValue(said.amount)}*.`,
    ].filter(Boolean).join('\n');
  }

  // "Vou pagar a fatura dia 28": falta dizer quanto.
  function askValue({ name, payDate }) {
    const command = [payDate ? 'fatura' : 'minha fatura', name, VALUE_SLOT, payDate && `dia ${dayMonth(payDate)}`].filter(Boolean).join(' ');

    return {
      message: '💳 De quanto ela é? Responda só o valor, como *1200*, e eu deixo esse dinheiro separado até o dia do pagamento.',
      pending: { acao: 'valor', comando: command, validadeMin: ANSWER_MINUTES },
    };
  }

  // Guarda o valor de uma fatura que ainda vai ser paga, ou pergunta de qual cartão ela é.
  async function tell(session, phone, said, { card, cards, isShort = false, name, rename = null }) {
    if (!card && cards.length && !name) {
      return {
        message: `Fatura de *${formatShort(toCents(said.amount))}* de qual cartão? Responda só o nome: ${cards.map(({ apelido }) => `*${apelido}*`).join(', ')}.`,
        pending: {
          acao: 'fatura_informada', falta: 'cartao', fechou: Boolean(said.hasClosed), ...(said.payDate ? { pagarEm: said.payDate } : {}), validadeMin: ANSWER_MINUTES, valor: said.amount,
        },
      };
    }

    return !card && cards.length && !(canSaveCards && (said.dueDay || said.payDate))
      ? `Ainda não tenho o cartão *${name}*. Me conte os dias: *${name} fecha dia 3 e vence dia 10*. Depois, envie o valor de novo.`
      : await told(session, phone, said, { card, cards, isShort, name, rename });
  }

  // "Nubank 800 dia 28" e "luz 120 e fatura 800 dia 28", lidas junto com as outras contas a pagar. Com
  // `isOnly` em falso a resposta é só uma linha, porque as outras contas vêm depois.
  async function tellBill(session, phone, { isOnly = true, name, payDate, valor }) {
    const cards = await listCards(sessionTag(session));
    const { card, rename } = cardInTalk(cards, { label: name, name: normalizedCommand(name), saysCard: true });

    return valor ? await tell(session, phone, { amount: valor, payDate }, { card, cards, isShort: !isOnly, name, rename }) : askValue({ name, payDate });
  }

  // "Apagar fatura do nubank" e "não vou mais pagar o nubank": esquece o valor que a pessoa contou. Volta null
  // quando não há nenhum em aberto.
  async function forget(session, phone, name) {
    const tag = sessionTag(session);
    const cards = await listCards(tag);
    const listOpen = async () => (await balances.openInvoices(session, phone)).invoices;
    const open = (await listOpen()).filter(({ informada }) => informada);
    const readings = Object.entries((await financeData.read(tag, 'faturasInformadas')) || {}).filter(([, saved]) => saved)
      .map(([id, { nome, valor }]) => ({ id, nome: cards.find((card) => card.id === id)?.apelido || nome || '', valor }))
      .filter(({ nome }) => (!name || !nome || isSameCard(nome, name)) && open.some(({ desc }) => !nome || isSameCard(desc, nome)));
    const [found] = readings;

    if (!found) {
      return null;
    }

    if (readings.length > 1) {
      return `Qual fatura? Envie com o nome do cartão: ${readings.map(({ nome }) => `*apagar fatura do ${nome || 'cartão'}*`).join(' ou ')}.`;
    }

    await financeData.commit(tag, { [`faturasInformadas/${found.id}`]: null });

    const { balance } = await balances.calculate(session, phone);
    const label = found.nome && found.nome !== UNNAMED_CARD ? ` do ${found.nome}` : '';
    const noted = (await listOpen()).find(({ desc }) => !found.nome || isSameCard(desc, found.nome));

    return [
      `🗑️ Esqueci o valor da fatura${label}, ${formatShort(toCents(found.valor))}.`,
      noted ? `As compras anotadas nesse cartão continuam contando: ${formatShort(noted.cents)}, para ${dayMonth(noted.date)}.` : '',
      balance ? moneyLine(balance) : '',
      `Se foi engano, envie *minha fatura${label} está em ${plainValue(found.valor)}*.`,
    ].filter(Boolean).join('\n');
  }

  // Responde "de qual cartão?" e "que dia ela vence?".
  async function reply(session, phone, { falta, fechou, nome, pagarEm = null, valor }, { no, text }) {
    if (no) {
      return { clear: true, message: 'Tudo bem, não mudei nada. Quando quiser, envie *minha fatura está em 800*.' };
    }

    if (falta === 'cartao') {
      const card = matchCard(await listCards(sessionTag(session)), normalizedCommand(text).replace(/^(?:e |foi )?(?:d?[oa] |n[oa] )?/, ''));

      return card ? { clear: true, message: await told(session, phone, { amount: valor, hasClosed: fechou, payDate: pagarEm }, { card }) } : null;
    }

    const [, day] = normalizedCommand(text).match(DUE_ANSWER) || [];

    if (!day) {
      return null;
    }

    return validDay(day)
      ? { clear: true, message: await told(session, phone, { amount: valor, dueDay: Number(day), hasClosed: fechou }, { name: nome }) }
      : 'Responda com um dia entre 1 e 31.';
  }

  async function process(session, phone, text) {
    const said = readCardTalk(text, today());

    if (!said || said.isQuestion || (said.amount === null && !said.payDate)) {
      return await paidCard(session, text);
    }

    const cards = await listCards(sessionTag(session));
    const { card, rename } = cardInTalk(cards, said);

    if (said.needsCard && (!card || rename)) {
      return null;
    }

    // "A fatura da luz veio 120" e "o cartão da minha mãe veio 300" falam de outra conta.
    if (said.name && (!card || rename) && !isIssuerName(said.name)) {
      return null;
    }

    if (said.amount === null) {
      return askValue(said);
    }

    if (said.isPast) {
      return `Essa fatura já passou, então não mudei nada. Se você pagou agora, envie *paguei a fatura ${plainValue(said.amount)}*. Para a próxima, conte assim: *minha fatura está em 800*.`;
    }

    return await tell(session, phone, said, { card, cards, name: said.label, rename });
  }

  return { forget, process, reply, tellBill };
}

module.exports = { createToldInvoiceService };
