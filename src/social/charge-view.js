'use strict';

const { byCreation, chargeTitle, confirmedPayments } = require('../bot/charge-list');
const { ACEITE, ESTADOS, aceiteDe, hasInvoice, isOpen, isPayable, saldoCents, situationOf, storedEstado, valorCobradoCents, valorPagoCents, wasAccepted } = require('../bot/charge-state');
const { toCents } = require('../bot/finance-utils');
const { requestIdOf, sum } = require('./charge-ledger');

// Como as cobranças aparecem para cada pessoa. Nada aqui lê ou grava no banco: o WhatsApp, a central de
// pendências e a API partem todos destas mesmas respostas.
const DECIDE_REFUSAL_MS = 14 * 24 * 60 * 60 * 1000;
const NEXT_INSTALLMENT_MS = 31 * 24 * 60 * 60 * 1000;

const isContested = (charge) => storedEstado(charge) === ESTADOS.CONTESTADA;
const isInformed = (charge) => storedEstado(charge) === ESTADOS.INFORMADO;
// Quem cobrou disse que já recebeu, mas a pessoa nunca reconheceu a despesa: falta ela dizer.
const isUnrecognized = (charge) => valorPagoCents(charge) > 0 && storedEstado(charge) === ESTADOS.PAGA && !wasAccepted(charge) &&
  charge.modelo >= 3 && !charge.naoReconhecidaEm;
const awaitsAnswer = (charge) => aceiteDe(charge) === ACEITE.AGUARDANDO || isUnrecognized(charge) || Boolean(charge.ajuste && isOpen(charge));
const paymentIdOf = (charge) => charge.pagamentoInformado?.id || charge.id;

// O que um "aceito" confirma agora, e por quanto: o novo valor que alguém pediu ou o que ainda espera resposta. Quem
// contestou e mudou de ideia também aceita, com o valor que estava. Null quando não há nada para aceitar.
function askedIn(charges) {
  const raised = charges.filter((charge) => charge.ajuste && isOpen(charge));
  const waiting = charges.filter((charge) => isUnrecognized(charge) || isContested(charge) || storedEstado(charge) === ESTADOS.AGUARDANDO_ACEITE);

  return raised.length ? { cents: sum(raised, ({ ajuste }) => toCents(ajuste.para)), charges: raised, isRaise: true }
    : waiting.length ? { cents: sum(waiting, valorCobradoCents), charges: waiting, isRaise: false } : null;
}

function groupBy(items, keyOf) {
  const groups = new Map();

  items.forEach((item) => groups.set(keyOf(item), [...(groups.get(keyOf(item)) || []), item]));

  return groups;
}

// As cobranças de um pedido, na ordem das parcelas.
const inOrder = (charges) => [...charges].sort((a, b) => (Number(a.parcelaNum) || 0) - (Number(b.parcelaNum) || 0) || byCreation(a, b));

// Um pedido visto por um dos dois lados. Os valores são os que ainda valem: o que foi recusado ou cancelado sai.
function viewRequest(list, viewer, day) {
  const charges = inOrder(list);
  const [first] = charges;
  const role = first.tagDestino === viewer ? 'devedor' : 'credor';
  const alive = charges.filter((charge) => isOpen(charge, day) || storedEstado(charge) === ESTADOS.PAGA);
  const counted = alive.length ? alive : charges;
  const open = charges.filter((charge) => isOpen(charge, day));
  // A próxima parcela a pagar diz quando fecha e quando vence.
  const next = open[0] || counted[0];

  return {
    charges,
    date: first.data || null,
    description: first.descricao || 'Cobrança',
    id: requestIdOf(first),
    next,
    open,
    other: role === 'devedor' ? first.tagOrigem : first.tagDestino,
    otherName: role === 'devedor' ? first.nomeOrigem : first.nomeDestino,
    paidCents: sum(counted, valorPagoCents),
    people: Number(first.pessoas) || null,
    purchaseCents: first.valorTotal === null || first.valorTotal === undefined ? null : toCents(first.valorTotal),
    remainingCents: sum(open, saldoCents),
    role,
    splitId: first.divisaoId || null,
    // Um pedido inteiro leva o nome da compra; uma parcela sozinha leva o número dela.
    title: charges.length > 1 ? first.descricao || 'Cobrança' : chargeTitle(first),
    values: counted.map(valorCobradoCents),
  };
}

// O que espera uma decisão da pessoa agora. O tipo é o mesmo dos avisos no WhatsApp:
//   cobranca      alguém pediu uma parte de uma conta (ou um novo valor): aceitar, recusar ou contestar
//   contestacao   alguém não concordou com o valor que a pessoa cobrou
//   pagamento     alguém disse que pagou: falta confirmar que chegou
//   recusa        alguém não reconheceu a conta: o que fazer com aquela parte
function decisions({ received = [], sent = [] }, { day, nowMs }) {
  const byRequest = (list, kind) => [...groupBy(list, requestIdOf)].map(([id, charges]) => ({ charges: inOrder(charges), id, kind }));

  return [
    ...byRequest(received.filter(awaitsAnswer), 'cobranca'),
    ...byRequest(sent.filter(isContested), 'contestacao'),
    ...[...groupBy(sent.filter(isInformed), paymentIdOf)].map(([id, charges]) => ({ charges: inOrder(charges), id, kind: 'pagamento' })),
    ...byRequest(sent.filter((charge) => storedEstado(charge) === ESTADOS.RECUSADA && charge.recusa?.decidir === true &&
      nowMs - Date.parse(charge.recusa.em) < DECIDE_REFUSAL_MS), 'recusa'),
  ].map((item) => ({ ...item, day }));
}

// Uma parcela que ainda não é hora de pagar: a fatura está aberta ou, sem cartão, ela só vence depois da próxima.
function isFuture(charge, day) {
  return hasInvoice(charge) ? String(charge.fechamentoPrevisto) > day
    : (Number(charge.parcelaTotal) > 1 || Boolean(charge.plano)) && Boolean(charge.vencimento) && Date.parse(charge.vencimento) - Date.parse(day) > NEXT_INSTALLMENT_MS;
}

// Tudo o que está em aberto, uma linha por assunto e na ordem em que importa. Cada linha tem um `kind` (o que
// dá para responder a ela), um `id` que não muda e a seção em que aparece:
//   responder   falta a pessoa aceitar, recusar ou contestar
//   decidir     falta a pessoa confirmar um pagamento ou resolver uma contestação ou uma recusa
//   pagar       aceito, e já dá para pagar
//   receber     aceito pela outra pessoa, e já dá para receber
//   esperando   falta a outra pessoa responder ou confirmar
//   futuras     aceito, mas a fatura ainda não fechou ou a parcela é dos próximos meses
const SECTIONS = ['responder', 'decidir', 'pagar', 'receber', 'esperando', 'futuras'];

function openItems({ received = [], sent = [] }, { day, nowMs }) {
  const decided = decisions({ received, sent }, { day, nowMs });
  const used = new Set(decided.flatMap(({ charges }) => charges.map(({ id }) => id)));
  const rest = (list) => list.filter((charge) => isOpen(charge, day) && !used.has(charge.id));
  const sectionOf = (charge, own) => (isInformed(charge) || isContested(charge) || !wasAccepted(charge) ? 'esperando' : isFuture(charge, day) ? 'futuras' : own);
  const standing = (list, kind, own) => {
    const keyOf = (charge) => {
      const section = sectionOf(charge, own);

      // Uma parcela que já dá para pagar tem a sua linha. O que anda junto fica em uma linha só.
      return `${section}|${isInformed(charge) ? paymentIdOf(charge) : section === own ? charge.id : requestIdOf(charge)}`;
    };

    return [...groupBy(rest(list), keyOf)].map(([key, charges]) => {
      const [section, id] = key.split('|');

      return { charges: inOrder(charges), day, id: section === 'futuras' ? `${id}_futuras` : id, kind, section };
    });
  };

  const items = [
    ...decided.map((item) => ({ ...item, section: item.kind === 'cobranca' ? 'responder' : 'decidir' })),
    ...standing(received, 'acerto', 'pagar'),
    ...standing(sent, 'receber', 'receber'),
  ];

  return SECTIONS.flatMap((section) => items.filter((item) => item.section === section)
    .sort((a, b) => byDue(a.charges[0], b.charges[0]) || byCreation(a.charges[0], b.charges[0])));
}

// As linhas que combinam com um período (`fits` olha uma cobrança). Um pedido continua inteiro, porque se responde a ele
// de uma vez só. Das parcelas dos próximos meses ficam só as do período.
const linesIn = (entries, fits) => entries.flatMap((entry) => {
  const charges = entry.charges.filter(fits);

  return !charges.length ? [] : [entry.section === 'futuras' ? { ...entry, charges } : entry];
});

// Quanto há em aberto entre a pessoa e os amigos. Só o que o outro lado reconheceu é "a receber" ou "a pagar": o que
// ainda espera uma resposta fica separado, e nunca conta como dinheiro disponível nem como dívida.
//   answer    { mine, others }: de quem é a vez de responder (um pedido, ou um valor contestado)
//   confirm   { mine, others }: pagamentos informados, por quem precisa confirmar
//   later     aceito, mas a fatura do cartão ainda não fechou
function balancesOf({ received = [], sent = [] }, day) {
  const empty = () => ({ cents: 0, count: 0 });
  const totals = {
    answer: { mine: empty(), others: empty() }, confirm: { mine: empty(), others: empty() },
    laterToPay: empty(), laterToReceive: empty(), toPay: empty(), toReceive: empty(),
  };
  const add = (total, cents) => Object.assign(total, { cents: total.cents + cents, count: total.count + 1 });

  [[received, 'devedor'], [sent, 'credor']].forEach(([list, role]) => list.filter((charge) => isOpen(charge, day)).forEach((charge) => {
    const isDebtor = role === 'devedor';
    const informed = isInformed(charge) ? toCents(charge.pagamentoInformado?.valor) : 0;
    const rest = saldoCents(charge) - informed;

    if (informed) {
      add(isDebtor ? totals.confirm.others : totals.confirm.mine, informed);
    }

    if (isContested(charge) || (!wasAccepted(charge) && !isInformed(charge))) {
      add(isDebtor === isContested(charge) ? totals.answer.others : totals.answer.mine, rest);
    } else if (rest > 0) {
      const isLater = hasInvoice(charge) && String(charge.fechamentoPrevisto) > day;

      add(totals[`${isLater ? 'laterTo' : 'to'}${isDebtor ? 'Pay' : 'Receive'}`], rest);
    }
  }));

  return totals;
}

// O dia que põe uma cobrança na fila: o combinado, o vencimento ou o da compra.
const dueOf = (charge) => charge.promessa?.data || charge.vencimento || charge.data || '';
const byDue = (a, b) => String(dueOf(a)).localeCompare(String(dueOf(b)));

// O que cada lado pode fazer com uma cobrança agora. A tela do painel mostra só estes botões.
function actionsFor(charge, viewer, day) {
  const { aceite, pagamento } = situationOf(charge, day);
  const open = isOpen(charge, day);

  if (charge.tagDestino === viewer) {
    // Quem contestou e mudou de ideia ainda pode aceitar o valor que estava, ou recusar o que nunca aceitou.
    const isDisputed = open && isContested(charge);

    return [
      ...(awaitsAnswer(charge) || isDisputed ? ['accept'] : []),
      ...(awaitsAnswer(charge) || (isDisputed && !wasAccepted(charge)) ? ['refuse'] : []),
      ...(open && pagamento !== 'informado' ? ['contest'] : []),
      ...(isPayable(charge, day) ? ['report_payment', 'promise'] : []),
      ...(open ? ['mute_reminders'] : []),
    ];
  }

  return [
    ...(aceite === ACEITE.CONTESTADA ? ['approve_value'] : []),
    ...(isContested(charge) ? ['keep_value'] : []),
    ...(pagamento === 'informado' ? ['confirm_payment', 'deny_payment'] : isPayable(charge, day) ? ['confirm_payment'] : []),
    ...((open && pagamento !== 'informado') || aceite === ACEITE.RECUSADA ? ['propose_value'] : []),
    ...(aceite === ACEITE.RECUSADA && charge.recusa?.decidir ? ['absorb', 'redistribute'] : []),
    ...(open && pagamento !== 'informado' && !isContested(charge) ? ['remind'] : []),
    ...(open ? ['cancel'] : []),
  ];
}

// Tudo o que já aconteceu com a cobrança, em ordem. As de antes, sem histórico, contam o que dá para saber.
function historyOf(charge) {
  const saved = Object.values(charge.historico || {}).filter((item) => item?.em && item.tipo);
  const known = saved.length ? saved : [
    { em: charge.createdAt, por: charge.tagOrigem, tipo: 'criada', valor: charge.valorOriginal ?? charge.valorCobrado },
    ...(charge.aceitaEm ? [{ em: charge.aceitaEm, por: charge.tagDestino, tipo: 'aceita' }] : []),
    ...confirmedPayments(charge).map(({ cents, em }) => ({ em, por: charge.tagOrigem, tipo: 'pagamento_confirmado', valor: cents / 100 })),
    ...(charge.canceladaEm ? [{ em: charge.canceladaEm, por: charge.tagOrigem, tipo: 'cancelada' }] : []),
  ];

  return known.filter(({ em }) => em).sort((a, b) => String(a.em).localeCompare(String(b.em)));
}

module.exports = {
  SECTIONS,
  actionsFor,
  askedIn,
  awaitsAnswer,
  balancesOf,
  decisions,
  dueOf,
  groupBy,
  historyOf,
  inOrder,
  isContested,
  isFuture,
  isInformed,
  isUnrecognized,
  linesIn,
  openItems,
  paymentIdOf,
  viewRequest,
};
