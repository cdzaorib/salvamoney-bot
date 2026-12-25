'use strict';

const { daysBetween, isBankName, isIssuerName } = require('../bank/classify');
const { NO_CARD, isSameCard } = require('./card-bills');
const { computeCycle, validDay } = require('./card-cycle');
const { UNNAMED_CARD, cardInTalk, cardRecord, matchCard } = require('./card-service');
const { readCardTalk } = require('./card-talk');
const { VALUE_SLOT } = require('./command-builder');
const { MONEY_TEXT, formatDateBr, formatShort, normalizedCommand, parsePositiveMoney, plainValue, toCents } = require('./finance-utils');
const { takeWhen } = require('./relative-date');
const { titleCase } = require('./text-utils');
const { sessionTag } = require('./user-data');

const EARLY_CLOSING_DAYS = 7;
const ANSWER_MINUTES = 10;
const PAID = '(?:(?:eu|ja|acabei de) )*(?:paguei|pagamos|quitei|quitamos|pagar)';
const PAID_CARD = [
  new RegExp(`^${PAID} (?:o |a |meu |minha )?(?<name>\\D+?|\\D*c6\\D*?)(?: de| deu)? (?<value>${MONEY_TEXT})(?: reais)?$`, 'i'),
  new RegExp(`^${PAID} (?<value>${MONEY_TEXT})(?: reais)? (?<link>d[oea]|n[oa]|para o|pr[oa]) (?<name>\\D+|\\D*c6\\D*)$`, 'i'),
];
const DUE_ANSWER = /^(?:(?:vence|e|eh|no|todo|em|acho que|la pelo) )*(?:dia )?(\d{1,2})(?: ?\/ ?\d{1,2})?(?: d[eo] (?:todo |cada )?mes)?$/;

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
// O valor vira conta a pagar e é comparado com as compras já anotadas.
function createToldInvoiceService({ balances, canSaveCards = false, dateUtils, financeData, now = () => new Date(), registerExpense }) {
  const today = () => dateUtils.todayIso(now());

  async function listCards(tag) {
    return Object.entries((await financeData.read(tag, 'cartoes')) || {})
      .filter(([, card]) => card?.apelido && computeCycle(card, today())).map(([id, card]) => ({ ...card, id }));
  }

  // "Paguei o nubank 1200" paga a fatura: não compra nada no Nubank.
  async function paidCard(session, text) {
    const { date, rest } = takeWhen(text, today());
    const { link, name, value } = PAID_CARD.map((pattern) => normalizedCommand(rest).match(pattern)).find(Boolean)?.groups || {};
    const valor = value && parsePositiveMoney(value);

    if (!valor || /\b(?:fatura|cartao)\b/.test(name)) {
      return null;
    }

    const card = matchCard(await listCards(sessionTag(session)), name, { exactly: true });

    if (!card && !isBankName(name)) {
      return null;
    }

    const label = card?.apelido || titleCase(name);

    // "Paguei 80 no nubank" também pode ser uma compra passada no cartão.
    if (/^n[oa]$/.test(link)) {
      return {
        message: `💳 ${formatShort(toCents(valor))} no *${label}*: foi o pagamento da fatura? Responda *SIM*.\nSe foi uma compra, me conte qual: *gastei ${plainValue(valor)} no mercado no cartão*.`,
        pending: { acao: 'gasto', ...(date ? { data: date } : {}), desc: `Fatura do ${label}`, sugestao: valor, validadeMin: ANSWER_MINUTES },
      };
    }

    return await registerExpense(session, { ...(date ? { data: date } : {}), desc: `Fatura do ${label}`, valor });
  }

  // O nome e os dias ditos na mesma frase já corrigem ou cadastram o cartão. Volta o cartão atualizado.
  async function learnCard(tag, said, { card, name, rename }) {
    const known = validDay(card ? card.diaVencimento : (await financeData.read(tag, 'perfilFinanceiro'))?.vencimentoCartao);
    const dueDay = validDay(said.dueDay) || known || validDay(said.dueSoon);

    if (card) {
      const fields = { ...card, apelido: rename || card.apelido, diaVencimento: dueDay };
      const updated = { ...fields, diaFechamento: closingDayFor(fields, said, today()) };
      const changed = Object.entries(updated).filter(([field, value]) => value !== card[field]);

      await financeData.commit(tag, Object.fromEntries(changed.map(([field, value]) => [`cartoes/${card.id}/${field}`, value])));

      return updated;
    }

    if (dueDay && name && canSaveCards) {
      const id = `card_${now().getTime().toString(36)}`;
      const guess = cardRecord({ dueDay, isDefault: true, name }, now());
      const record = { ...guess, diaFechamento: closingDayFor(guess, said, today()) };

      await financeData.commit(tag, { [`cartoes/${id}`]: record });

      return { ...record, id };
    }

    if (dueDay && dueDay !== known) {
      await financeData.commit(tag, { 'perfilFinanceiro/vencimentoCartao': dueDay });
    }

    return null;
  }

  async function told(session, phone, said, options) {
    const tag = sessionTag(session);
    const card = await learnCard(tag, said, options);
    const name = card?.apelido || options.name;
    const label = name && name !== UNNAMED_CARD ? ` do ${name}` : '';
    const isMine = ({ desc }) => !name || desc === 'Fatura do cartão' || isSameCard(desc.replace('Fatura ', ''), name);
    const cents = toCents(said.amount);
    const before = (await balances.openInvoices(session, phone, { withReadings: false })).invoices.filter(isMine);

    await financeData.commit(tag, {
      ...(card ? { [`faturasInformadas/${NO_CARD}`]: null } : {}),
      [`faturasInformadas/${card?.id || NO_CARD}`]: { data: today(), em: now().toISOString(), ...(card || !name ? {} : { nome: name }), valor: said.amount },
    });

    const mine = (await balances.openInvoices(session, phone)).invoices.filter(isMine);
    const bill = mine.find(({ informada }) => informada);

    if (!bill && mine.length) {
      return mine.length > 1
        ? '💳 O banco conectado já me diz o valor das suas faturas, e ele se atualiza sozinho. Para ver: *minha fatura*.'
        : `💳 No banco conectado, a sua fatura${label} está em *${formatShort(mine[0].cents)}* e vence em ${formatDateBr(mine[0].date).slice(0, 5)}. Uso esse valor, que se atualiza sozinho.`;
    }

    if (!cents) {
      return `💳 Certo, a fatura${label} está zerada. Não separei nada para ela.`;
    }

    if (!bill && !said.dueDay) {
      return {
        message: `💳 Fatura${label}: *${formatShort(cents)}*. Que dia ela vence? Responda só o dia, como *12*, e eu deixo separado esse valor.`,
        pending: { acao: 'fatura_informada', falta: 'dia', fechou: said.hasClosed, nome: name || null, validadeMin: ANSWER_MINUTES, valor: said.amount },
      };
    }

    const noted = bill && before.find(({ date }) => date === bill.date);

    return [
      `💳 Fatura${label}: *${formatShort(cents)}*${bill ? `, vence em ${formatDateBr(bill.date).slice(0, 5)}` : ''}. Deixei como conta a pagar, sem somar nos seus gastos.`,
      difference(cents, noted ? noted.cents - (noted.previstoCents || 0) : 0),
      options.card && options.card.diaFechamento !== card.diaFechamento ? `Acertei também o fechamento: perto do dia ${card.diaFechamento}.` : '',
      `Quando pagar, me conte: *paguei a fatura${label} ${plainValue(said.amount)}*.`,
    ].filter(Boolean).join('\n');
  }

  // Responde "de qual cartão?" e "que dia ela vence?".
  async function reply(session, phone, { falta, fechou, nome, valor }, { no, text }) {
    if (no) {
      return { clear: true, message: 'Tudo bem, não mudei nada. Quando quiser, envie *minha fatura está em 800*.' };
    }

    if (falta === 'cartao') {
      const card = matchCard(await listCards(sessionTag(session)), normalizedCommand(text).replace(/^(?:e |foi )?(?:d?[oa] |n[oa] )?/, ''));

      return card ? { clear: true, message: await told(session, phone, { amount: valor, hasClosed: fechou }, { card }) } : null;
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

    if (said?.payDay && !said.isQuestion && said.isValid && (!said.name || isIssuerName(said.name))) {
      return {
        message: '💳 De quanto ela é? Responda só o valor, como *1200*, e eu deixo esse dinheiro separado até o dia do pagamento.',
        pending: { acao: 'valor', comando: `fatura ${said.name ? `${said.name} ` : ''}${VALUE_SLOT} para o dia ${said.payDay}`, validadeMin: ANSWER_MINUTES },
      };
    }

    if (!said || said.isQuestion || said.amount === null) {
      return await paidCard(session, text);
    }

    const cards = await listCards(sessionTag(session));
    const { card, rename } = cardInTalk(cards, said);
    const name = said.label;

    if (said.needsCard && (!card || rename)) {
      return null;
    }

    // "A fatura da luz veio 120" e "o cartão da minha mãe veio 300" falam de outra conta.
    if (said.name && (!card || rename) && !isIssuerName(said.name)) {
      return null;
    }

    if (said.isPast) {
      return `Essa fatura já passou, então não mudei nada. Se você pagou agora, envie *paguei a fatura ${plainValue(said.amount)}*. Para a próxima, conte assim: *minha fatura está em 800*.`;
    }

    if (!card && cards.length && name) {
      return `Ainda não tenho o cartão *${name}*. Me conte os dias: *${name} fecha dia 3 e vence dia 10*. Depois, envie o valor de novo.`;
    }

    if (!card && cards.length) {
      return {
        message: `Fatura de *${formatShort(toCents(said.amount))}* de qual cartão? Responda só o nome: ${cards.map(({ apelido }) => `*${apelido}*`).join(', ')}.`,
        pending: { acao: 'fatura_informada', falta: 'cartao', fechou: said.hasClosed, validadeMin: ANSWER_MINUTES, valor: said.amount },
      };
    }

    return await told(session, phone, said, { card, name, rename });
  }

  return { process, reply };
}

module.exports = { createToldInvoiceService };
