'use strict';

const { chargeTitle, chargesIn } = require('../bot/charge-list');
const { ESTADOS, isOpen, isPayable, saldoCents, storedEstado, wasAccepted } = require('../bot/charge-state');
const { firstName, formatCents } = require('../bot/finance-utils');
const { requestIdOf, sum } = require('./charge-ledger');
const { AGREE_OPTIONS, PAY_OPTIONS, amountText, askedCents, decisionText, detailsText, dueCents, informedCents, optionsFor, parcelLines, planText, shortDate } = require('./charge-texts');
const { parcelsOf } = require('./charge-plan');
const { awaitsAnswer, isContested, isInformed, isUnrecognized, paymentIdOf, viewRequest } = require('./charge-view');

// O que uma pessoa lê quando a outra mexe em uma conta das duas. O texto é escrito na hora de enviar, com a
// cobrança como ela está: um aviso atrasado nunca fala de algo que já mudou.
const SUBJECT = 'cobranca';
// O que está em andamento não é uma decisão: a pessoa vê como a conta está e o que dá para fazer com ela.
const STANDING = new Set(['acerto', 'receber']);

// "• Gabriel: TV (1/10), R$ 150,00", para um aviso que fala de várias cobranças. Uma dívida em parcelas mostra a da vez.
const listed = (charges, withWho) => charges.map((charge) => {
  const due = dueCents(charge);

  return `• ${withWho(charge)}${chargeTitle(charge)}: ${formatCents(due)}${due < saldoCents(charge) ? ` (parcela da vez, faltam ${formatCents(saldoCents(charge))} no total)` : ''}`;
});

// "Almoço", ou "3 contas" quando o aviso fala de várias.
const nameOf = (charges, view) => (new Set(charges.map(requestIdOf)).size > 1 ? `${charges.length} contas` : view.title);

// Os dados do aviso para um modelo aprovado. O valor e a conta só vão quando o aviso é mesmo "esta é a sua parte" ou
// "já paguei": um pedido para mudar o valor tem os mesmos botões, e aceitar ali quer dizer outra coisa.
function templateParams(kind, charges, view, who) {
  const isRequest = kind === 'cobranca' && !charges.some((charge) => charge.ajuste || isUnrecognized(charge));
  const valor = kind === 'pagamento' ? formatCents(informedCents(charges)) : isRequest ? amountText(view.values) : '';

  return { quem: who, ...(valor ? { conta: nameOf(charges, view), valor } : {}) };
}

function createChargeNotices({ canShare = () => false, inbox, nicknamesOf, notify, today, userData }) {
  async function nameFor(viewer, charge) {
    const other = charge.tagDestino === viewer ? { name: charge.nomeOrigem, tag: charge.tagOrigem } : { name: charge.nomeDestino, tag: charge.tagDestino };

    return (await nicknamesOf(viewer)).get(other.tag) || firstName(other.name) || 'Alguém';
  }

  // Um assunto e as respostas possíveis, com o nome da outra pessoa como quem vai ler a conhece.
  async function describe(viewer, item) {
    const day = today();
    const view = viewRequest(item.charges, viewer, day);
    const who = await nameFor(viewer, item.charges[0]);

    return {
      options: optionsFor({ ...item, canShare: item.kind === 'recusa' && await canShare(viewer, item.charges[0]) }),
      text: STANDING.has(item.kind)
        ? `${detailsText(view, who, { day, history: false, viewer })}\n\nO que você quer fazer?`
        : decisionText({ ...item, day }, view, who),
      view,
      who,
    };
  }

  // Um aviso que espera resposta. `lead` vem antes, quando há algo a explicar.
  async function askAbout(contact, kind, id, charges, lead = []) {
    if (!charges.length) {
      return null;
    }

    const { options, text, view, who } = await describe(contact.tag, { charges, kind });

    return await inbox.ask(contact, {
      id, kind, options, params: templateParams(kind, charges, view, who), text: [...lead, ...(lead.length ? [''] : []), text].join('\n'),
    });
  }

  // Hora de acertar: a pessoa responde com um número, com "já paguei" ou com o dia em que vai pagar.
  const askToPay = async (contact, id, charges, lines) => await inbox.ask(contact, {
    id, itens: charges.map((charge) => charge.id), kind: 'acerto', options: PAY_OPTIONS,
    params: { conta: nameOf(charges, viewRequest(charges, contact.tag, today())), quem: await nameFor(contact.tag, charges[0]), valor: formatCents(sum(charges, dueCents)) },
    text: [...lines, ...listed(charges, () => '')].join('\n'),
  });

  const tell = async (contact, lines) => await notify.tracked(contact.phone, lines.filter((line) => line !== null && line !== undefined && line !== '').join('\n'));

  // O que cada mudança diz para a outra pessoa. Devolver null descarta o aviso: ele deixou de fazer sentido.
  const WRITE = {
    // ─── Para quem deve ───
    ajuste_pedido: ({ charges, contact, id }) => askAbout(contact, 'cobranca', id, charges.filter((charge) => charge.ajuste)),
    cobranca_cancelada: async ({ contact, dados, title, who }) => await tell(contact, [
      `*${who}* cancelou a cobrança de ${title}${dados.saldo ? ` (${formatCents(dados.saldo)})` : ''}. Você não precisa pagar mais nada.`,
      dados.pago ? `Os ${formatCents(dados.pago)} que você já pagou continuam anotados.` : '',
    ]),
    cobranca_mantida: async ({ charges, contact, id, title, who }) => {
      const asked = formatCents(askedCents(charges));

      return charges.some(awaitsAnswer)
        ? await askAbout(contact, 'cobranca', id, charges.filter(awaitsAnswer), [`*${who}* manteve o valor de ${title} em ${asked}.`])
        : await tell(contact, [`*${who}* manteve o valor de ${title} em ${asked}. Se não estiver certo, vale conversar e contestar de novo.`]);
    },
    cobranca_nova: ({ charges, contact, id }) => askAbout(contact, 'cobranca', id, charges.filter(awaitsAnswer)),
    cobranca_novo_valor: ({ charges, contact, dados, id, title, who }) => askAbout(contact, 'cobranca', id, charges.filter(awaitsAnswer),
      [`*${who}* mudou a sua parte em ${title}: de ${formatCents(dados.de)} para *${formatCents(dados.para)}*.`]),
    cobranca_reduzida: async ({ contact, dados, title, who }) => await tell(contact, [
      `*${who}* corrigiu a sua parte em ${title}: caiu de ${formatCents(dados.de)} para *${formatCents(dados.para)}*.`,
    ]),
    fatura_fechada: async ({ charges, contact, id, who }) => {
      const open = charges.filter((charge) => isPayable(charge, today()) && wasAccepted(charge));
      const due = open.find((charge) => charge.vencimento)?.vencimento;

      return open.length ? await askToPay(contact, id, open, [`🧾 A fatura fechou. Agora dá para acertar com *${who}*${due ? ` até ${shortDate(due)}` : ''}:`]) : null;
    },
    lembrete: async ({ charges, contact, dados, id, who }) => {
      const waiting = charges.filter(awaitsAnswer);
      const open = charges.filter((charge) => isPayable(charge, today()) && wasAccepted(charge));

      if (waiting.length) {
        return await askAbout(contact, 'cobranca', id, waiting, [dados.motivo === 'fatura' ? '🔔 A fatura desta compra já fechou, e falta a sua resposta.' : `🔔 *${who}* ainda espera a sua resposta.`]);
      }

      const due = open[0]?.vencimento;

      return open.length ? await askToPay(contact, id, open, [
        dados.motivo === 'antes' ? `📅 O acerto com *${who}* vence em ${shortDate(due)}:`
          : dados.motivo === 'atraso' ? `📅 O acerto com *${who}* venceu em ${shortDate(due)} e continua em aberto:`
          : dados.motivo === 'vencimento' ? `📅 Hoje vence o acerto com *${who}*:`
          : dados.motivo === 'promessa' ? `📅 Você combinou de pagar hoje para *${who}*:`
            : `🔔 *${who}* pediu para lembrar:`,
      ]) : null;
    },
    pagamento_confirmado: async ({ charges, contact, dados, id, title, who }) => {
      const unrecognized = charges.filter(isUnrecognized);

      if (unrecognized.length) {
        return await askAbout(contact, 'cobranca', id, unrecognized);
      }

      return await tell(contact, [
        `✅ *${who}* confirmou que recebeu ${formatCents(dados.valor)} de ${title}.`,
        dados.falta ? `Ainda faltam ${formatCents(dados.falta)}.` : 'Essa conta está quitada!',
      ]);
    },
    pagamento_negado: async ({ contact, dados, title, who }) => await tell(contact, [
      `*${who}* ainda não encontrou o seu pagamento de ${formatCents(dados.valor)} de ${title}.`,
      'Confira o comprovante. Quando estiver tudo certo, me avise de novo: *já paguei*',
    ]),
    valor_aceito: async ({ contact, dados, title, who }) => await tell(contact, [
      `✅ *${who}* concordou com você: a sua parte em ${title} ficou em *${formatCents(dados.para)}*.`,
    ]),

    // ─── Para os dois ───
    plano_combinado: async ({ charges, contact, title, who }) => await tell(contact, [
      `✅ *${who}* concordou: ${title} fica em ${parcelsOf(charges[0].plano).length} vezes.`, ...parcelLines(parcelsOf(charges[0].plano)),
    ]),
    plano_proposto: async ({ charges, contact, id, who }) => {
      const charge = charges.find(({ planoProposto }) => planoProposto && planoProposto.por !== contact.tag);

      return charge ? await inbox.ask(contact, { id, kind: 'prazo', options: AGREE_OPTIONS, text: planText(charge, contact.tag, who) }) : null;
    },
    plano_recusado: async ({ contact, title, who }) => await tell(contact, [
      `*${who}* não concordou em parcelar ${title}. A conta continua como estava. Dá para propor de outro jeito.`,
    ]),

    // ─── Para quem cobrou ───
    ajuste_aceito: async ({ contact, dados, title, who }) => await tell(contact, [`✅ *${who}* aceitou o novo valor de ${title}: *${formatCents(dados.para)}*.`]),
    ajuste_recusado: async ({ contact, dados, title, who }) => await tell(contact, [
      `*${who}* preferiu manter ${title} em ${formatCents(dados.para)}. A diferença de ${formatCents(dados.de - dados.para)} continua com você.`,
    ]),
    cobranca_aceita: async ({ contact, dados, title, values, who }) => await tell(contact, [
      `✅ *${who}* aceitou ${title}: ${amountText(values)}.`,
      dados.promessa ? `Disse que paga em ${shortDate(dados.promessa)}.` : '',
    ]),
    cobranca_contestada: ({ charges, contact, id }) => askAbout(contact, 'contestacao', id, charges.filter(isContested)),
    cobranca_recusada: ({ charges, contact, id }) => askAbout(contact, 'recusa', id,
      charges.filter((charge) => storedEstado(charge) === ESTADOS.RECUSADA && charge.recusa?.decidir)),
    divida_anotada: async ({ charges, contact, dados, title, who }) => await tell(contact, [
      `🤝 *${who}* anotou que deve *${formatCents(sum(charges, saldoCents))}* para você: ${title}.${dados?.promessa ? ` Disse que paga em ${shortDate(dados.promessa)}.` : ''}`,
      'Já está nas suas contas a receber. Se não for isso, envie *cancelar cobrança*.',
    ]),
    faturas_fechadas: async ({ charges, contact }) => {
      const open = charges.filter((charge) => isOpen(charge, today()));
      const names = await nicknamesOf(contact.tag);

      return open.length ? await tell(contact, [
        '🧾 A fatura fechou, e estes acertos já podem ser pagos para você:',
        ...listed(open, (charge) => `${names.get(charge.tagDestino) || firstName(charge.nomeDestino) || 'Alguém'}: `),
      ]) : null;
    },
    pagamento_informado: ({ charges, contact, id }) => askAbout(contact, 'pagamento', id, charges.filter(isInformed)),
    pagamento_nao_reconhecido: async ({ contact, dados, title, who }) => await tell(contact, [
      `*${who}* disse que não reconhece o pagamento de ${formatCents(dados.valor)} que você confirmou em ${title}. Vale conferir com a pessoa.`,
    ]),
    promessa: async ({ contact, dados, title, who }) => await tell(contact, [`*${who}* disse que paga ${title} em ${shortDate(dados.promessa)}.`]),
  };

  async function send(record) {
    const { dados = {}, para, pedido, tipo } = record;
    const contact = await userData.getContact(para);

    if (!contact?.phone || !WRITE[tipo]) {
      return null;
    }

    const all = chargesIn(await userData.readChild(para, dados.lado === 'credor' ? 'cobrancasEnviadas' : 'cobrancasRecebidas'));
    const ids = new Set(dados.ids || []);
    const charges = all.filter((charge) => (ids.size ? ids.has(charge.id) : requestIdOf(charge) === pedido || paymentIdOf(charge) === pedido));

    if (!charges.length) {
      return null;
    }

    const view = viewRequest(charges, para, today());

    return await WRITE[tipo]({ charges: view.charges, contact, dados, id: pedido, title: `*${nameOf(charges, view)}*`, values: view.values, who: await nameFor(para, charges[0]) });
  }

  return { describe, send };
}

module.exports = { SUBJECT, createChargeNotices };
