'use strict';

const { requestIdOf } = require('../social/charge-ledger');
const { amountText, named, shortDate } = require('../social/charge-texts');
const { formatCents, formatDateBr } = require('./finance-utils');
const { ESTADOS, hasInvoice } = require('./charge-state');

// O que a pessoa lê depois de mexer em uma cobrança. Cada resultado das regras (src/social/charges.js) vira uma
// resposta que diz de qual conta se trata, com quem ela é e o que mudou de verdade. Nada aqui lê ou grava no banco.
//
// `context`: { dateOf, day, reminds, result, view, who, why }. `reminds` diz se este servidor envia lembretes
// sozinho: sem isso, o bot não promete lembrar ninguém.
const NOT_FOUND = 'Não encontrei essa conta. Para ver o que está em aberto: *cobranças*';
const text = (...lines) => lines.flat().filter(Boolean).join('\n');
const total = (view) => view.values.reduce((all, value) => all + value, 0);
// "*Almoço* — de Carlos", ou "3 contas de Carlos" quando a mudança valeu para mais de uma compra.
const which = (view, who) => (new Set(view.charges.map(requestIdOf)).size > 1
  ? `${view.charges.length} contas ${view.role === 'devedor' ? 'para' : 'de'} ${who}` : named(view, who));
// Só diz que avisou quando o aviso saiu mesmo. O que não saiu fica na fila (src/social/outbox.js) e vai depois.
const told = ({ result }, line) => (result.notified === false ? 'O aviso não saiu agora: vou tentar de novo daqui a pouco.' : line);

// Para onde foi o valor que deixou de ser cobrado, ou que passou a ser. Sem `moved`, nenhum gasto mudou.
function movedLine({ moved }, view) {
  if (!moved?.cents) {
    return '';
  }

  if (moved.cents < 0) {
    return `Saíram ${formatCents(-moved.cents)} do seu gasto de ${view.description}.`;
  }

  return moved.created
    ? `Os ${formatCents(moved.cents)} ficaram como gasto seu: ${view.description}.`
    : `Os ${formatCents(moved.cents)} voltaram para o seu gasto de ${view.description}.`;
}

// A cobrança já não está no ponto que a ação pede. Diz onde ela está e o que dá para fazer.
function whyNot({ result, view, who }) {
  const mine = view?.role === 'devedor';
  const name = view ? which(view, who) : '';

  switch (result.code) {
    case 'answered_before': return `Você já tinha respondido sobre esse pagamento. ${name}: pago ${formatCents(view.paidCents)}, saldo ${formatCents(view.remainingCents)}.`;
    case 'busy': return 'Outra mudança nessa conta ainda está em andamento. Tente de novo em alguns segundos.';
    case 'cancelled': return `Essa cobrança já foi cancelada: ${name}.`;
    case 'refused_before': return mine ? `Você já tinha recusado essa cobrança: ${name}.` : `${who} não reconheceu essa cobrança: ${name}.`;
    case 'paid_before': return `Essa conta já está quitada: ${name}.`;
    case 'payment_waiting': return mine
      ? `Você já informou o pagamento de ${name}. Falta ${who} confirmar.`
      : `${who} já informou o pagamento de *${view.title}*. O dinheiro chegou? Responda *recebi* ou *não recebi*.`;
    case 'contested': return mine
      ? `Você contestou o valor de ${name}. Falta ${who} responder.`
      : `${who} contestou o valor de *${view.title}*. Resolva isso primeiro em *pendências*.`;
    case 'accepted_before': return mine
      ? `Você já aceitou essa cobrança: ${name}. Se o valor estiver errado, envie *contestar ${view.description}*.`
      : `${who} já aceitou essa cobrança: ${name}.`;
    case 'awaiting_answer': return mine
      ? `Essa cobrança ainda espera a sua resposta: ${name}. Envie *aceitar ${view.description}*, *recusar ${view.description}* ou *contestar ${view.description}*.`
      : `${who} ainda não respondeu a essa cobrança: ${name}.`;
    default: return NOT_FOUND;
  }
}

// O valor digitado não serve para esta conta.
function valueProblem({ result, view, who }) {
  switch (result.code) {
    case 'too_high': return result.balanceCents !== undefined
      ? `O saldo ${view.charges.length > 1 ? 'dessas contas' : 'dessa cobrança'} é ${formatCents(result.balanceCents)}. Informe um valor até esse limite.`
      : `A conta toda foi ${formatCents(result.limitCents)}, então essa parte não pode passar disso.`;
    case 'same_value': return view.role === 'devedor'
      ? `${formatCents(total(view))} já é o valor da sua parte.${view.charges.some(({ estado }) => estado === ESTADOS.AGUARDANDO_ACEITE) ? ' Se está certo, é só responder *aceito*.' : ''}`
      : `${formatCents(total(view))} já é o valor que está valendo para ${who}.`;
    case 'below_paid': return `Já foram pagos ${formatCents(result.paidCents)} dessa conta, então o valor não pode ficar abaixo disso.`;
    case 'invalid': return 'Não entendi esse valor. Mande só o número, como *50* ou *49,90*.';
    default: return null;
  }
}

const invoiceLine = (view, day) => (hasInvoice(view.next) && String(view.next.fechamentoPrevisto) > day
  ? `Você paga quando a fatura fechar, por volta de ${shortDate(view.next.fechamentoPrevisto)}.` : '');
const reminderLine = ({ reminds }) => (reminds ? 'Eu te lembro nesse dia.' : '');

// Por que uma dívida não pode ser acertada em parcelas agora. Null quando pode.
function planProblem({ day, result, view, who }) {
  switch (result.code) {
    case 'alone': return `${who} não tem mais conta aqui, então não há com quem combinar as parcelas.`;
    case 'closed': return `Essa conta já foi encerrada: ${which(view, who)}.`;
    case 'in_installments': return `*${view.title}* já é uma compra em parcelas, cada uma com a sua data.`;
    case 'invalid_count': return `Dá para combinar de 2 a ${result.max} parcelas, de pelo menos um centavo cada. Em quantas vezes?`;
    case 'invalid_date': return 'A primeira parcela precisa ficar entre hoje e daqui a um ano. A partir de que dia?';
    case 'said_before': return `Essa proposta já foi enviada. Falta ${who} responder.`;
    case 'invoice_open': return `A fatura dessa compra ainda não fechou${result.closesOn && result.closesOn > day ? ` (fecha por volta de ${shortDate(result.closesOn)})` : ''}. Depois disso, dá para combinar as parcelas.`;
    case 'value_open': return `O valor de ${which(view, who)} ainda está em discussão. Resolvendo isso, dá para parcelar.`;
    default: return whyNot({ result, view, who });
  }
}

const REPLIES = {
  absorbed: ({ view, who }) => (view.splitId
    ? `Certo, essa parte de *${view.title}* fica com você: ${amountText(view.values)}.`
    : `Certo, deixei como está. ${who} continua sem reconhecer *${view.title}*.`),
  accepted: (context) => {
    const { day, result, view, who } = context;

    return text(
      `Cobrança aceita ✅ ${which(view, who)}, ${amountText(view.values)}.`,
      result.promised ? [told(context, `Avisei que você paga em ${shortDate(result.promised)}.`), reminderLine(context)].filter(Boolean).join(' ') : invoiceLine(view, day),
    );
  },
  adjusted: ({ result, view, who }) => `Combinado ✅ A sua parte em ${named(view, who)} agora é ${formatCents(result.cents)}.`,
  approved: (context) => {
    const { result, view, who } = context;

    return text(`Combinado ✅ ${named(view, who)} ficou em ${formatCents(result.cents)}. ${told(context, `Avisei ${who}.`)}`, movedLine(result, view));
  },
  cancelled_now: (context) => {
    const { result, view, who } = context;

    return text(
      `Cobrança cancelada: ${which(view, who)}.`,
      movedLine(result, view),
      result.paidCents ? `Os ${formatCents(result.paidCents)} que você já recebeu continuam no histórico.` : '',
      told(context, ''),
    );
  },
  contested: (context) => {
    const { result, view, who } = context;

    return text(
      `Contestação enviada: ${named(view, who)}.`,
      result.cents ? `Você sugeriu ${formatCents(result.cents)} no lugar de ${formatCents(total(view))}.` : '',
      `Nada muda até ${who} responder.`,
      told(context, ''),
    );
  },
  denied: (context) => `Ok, marquei que o pagamento ainda não chegou: ${which(context.view, context.who)}. ${told(context, 'Avisei a pessoa.')}`,
  kept: (context) => {
    const { result, view, who } = context;

    return view.role === 'devedor'
      ? `Certo, a sua parte em ${named(view, who)} continua em ${formatCents(result.cents)}. ${told(context, `Avisei ${who}.`)}`
      : `Valor mantido ✅ ${named(view, who)}, ${formatCents(result.cents)}. ${told(context, `Avisei ${who}.`)}`;
  },
  limit: ({ who }) => `Essa cobrança já foi refeita algumas vezes. Vale conversar com ${who} antes de tentar de novo.`,
  lowered: (context) => {
    const { result, view, who } = context;

    return text(
      `Pronto: a parte de ${who} em *${view.title}* caiu de ${formatCents(result.fromCents)} para ${formatCents(result.cents)}. ${told(context, `Avisei ${who}.`)}`,
      movedLine(result, view),
    );
  },
  muted: ({ view, who }) => `Lembretes silenciados 🔕 ${view ? which(view, who) : 'para suas cobranças'}. A pendência continua visível em: *cobranças*`,
  not_friends: ({ who }) => `Você e ${who} não são amigos por aqui agora, então não dá para refazer essa cobrança.`,
  paid: ({ result, view, who }) => (view.charges.length > 1
    ? `Recebimento confirmado ✅ ${which(view, who)}: tudo quitado (${formatCents(result.amountCents)}).`
    : `Recebimento confirmado ✅ ${named(view, who)} está quitada (${amountText(view.values)}).`),
  partially_paid: ({ result, view, who }) => text(
    `Pagamento parcial registrado ✅ ${which(view, who)}`,
    `Original ${formatCents(total(view))} · pago ${formatCents(view.paidCents)} · saldo ${formatCents(result.remainingCents)}`,
  ),
  promised: (context) => {
    const { result, view, who } = context;

    return [
      'Combinado 🤝', told(context, `Avisei ${who} que você paga *${view.title}* em ${shortDate(result.promised)}.`), reminderLine(context),
    ].filter(Boolean).join(' ');
  },
  proposed: (context) => {
    const { result, view, who } = context;

    return text(
      `Pedi para ${who} aprovar o novo valor de *${view.title}*: de ${formatCents(result.fromCents)} para ${formatCents(result.cents)}.`,
      'Até lá, continua valendo o valor de antes.',
      told(context, ''),
    );
  },
  recognized: ({ view, who }) => `Certo, pagamento reconhecido ✅ ${named(view, who)} entrou nos seus gastos como pago.`,
  refused: (context) => [
    `Cobrança recusada: ${named(context.view, context.who)}.`, context.why ? 'Motivo registrado.' : '', told(context, 'Avisei quem enviou.'),
  ].filter(Boolean).join(' '),
  reminded: (context) => (context.result.notified === false
    ? `Lembrete de ${which(context.view, context.who)} preparado. ${told(context, '')}`
    : `Lembrete enviado ✅ ${which(context.view, context.who)} (máximo de um por cobrança a cada 24 horas).`),
  reported: (context) => {
    const { result, view, who } = context;

    return text(
      `Pagamento de ${formatCents(result.amountCents)} informado ✅ ${which(view, who)}.`,
      `${told(context, 'Avisei quem recebe.')} A conta só encerra depois da confirmação.`,
      result.remainingCents ? `Depois dela, ainda faltam ${formatCents(result.remainingCents)}.` : '',
    );
  },
  resent: (context) => {
    const { result, view, who } = context;

    return text(
      result.notified === false ? told(context, '') : `Enviei para ${who}: *${view.title}*, ${amountText(view.values)}. Falta a resposta.`,
      movedLine(result, view),
    );
  },
  said_before: ({ result, view, who }) => (result.promised
    ? `Já estava combinado ✅ ${named(view, who)}, para ${shortDate(result.promised)}.`
    : `Isso já estava registrado ✅ ${named(view, who)}. Falta ${who} responder.`),
  settled_alone: ({ result, view, who }) => `Pagamento de ${formatCents(result.amountCents)} anotado ✅ ${which(view, who)}. Essa pessoa não tem mais conta aqui, então já considerei pago.`,
  shared: (context) => told(context, 'Pronto, enviei os novos valores ✅ Quem já tinha aceitado precisa concordar com a diferença, e eu te aviso das respostas.'),
  silenced: ({ who }) => `🔕 ${who} silenciou os lembretes dessa cobrança, e continua vendo a pendência em *cobranças*.`,
  too_soon: ({ dateOf, result, who }) => `Você já lembrou ${who} nas últimas 24 horas. Próximo lembrete a partir de ${formatDateBr(dateOf(result.until))}.`,
  unmuted: ({ view, who }) => `Lembretes reativados 🔔${view ? ` ${which(view, who)}.` : ''}`,
  unrecognized: (context) => `Certo, anotei que você não reconhece esse pagamento. Nada entrou nos seus gastos. ${told(context, `Avisei ${context.who}.`)}`,
};

function replyTo(context) {
  const { result, view } = context;

  // `estado` só vem quando nada mudou: diz em que ponto a cobrança já estava.
  if (result.estado) {
    return whyNot(context);
  }

  return REPLIES[result.code]?.(context) ?? (view && valueProblem(context)) ?? whyNot(context);
}

module.exports = { NOT_FOUND, planProblem, replyTo };
