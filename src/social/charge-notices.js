'use strict';

const { detectarCategoria } = require('../bot/categories');
const { chargeTitle, chargesIn } = require('../bot/charge-list');
const { ESTADOS, hasInvoice, isOpen, isPayable, saldoCents, storedEstado, valorCobradoCents, wasAccepted } = require('../bot/charge-state');
const { firstName, formatCents, formatDateBr, toCents } = require('../bot/finance-utils');
const { emojiFor } = require('../bot/spending-insights');
const { requestIdOf, sum } = require('./charge-ledger');
const { awaitsAnswer, isContested, isInformed, isUnrecognized, paymentIdOf, viewRequest } = require('./charge-view');

// O que uma pessoa lê quando a outra mexe em uma conta das duas. O texto é escrito na hora de enviar, com a
// cobrança como ela está: um aviso atrasado nunca fala de algo que já mudou.
const SUBJECT = 'cobranca';
const shortDate = (iso) => formatDateBr(iso).slice(0, 5);

// "R$ 60,00", "10x de R$ 150,00 (R$ 1.500,00 no total)" ou "R$ 100,00 em 3 parcelas, a primeira de R$ 33,34".
function amountText(values) {
  const total = values.reduce((all, value) => all + value, 0);

  if (values.length < 2) {
    return formatCents(total);
  }

  return values.every((value) => value === values[0])
    ? `${values.length}x de ${formatCents(values[0])} (${formatCents(total)} no total)`
    : `${formatCents(total)} em ${values.length} parcelas, a primeira de ${formatCents(values[0])}`;
}

const suggestedCents = (charges) => charges.reduce((total, charge) => total + toCents(charge.contestacao?.valorSugerido), 0);
const askedCents = (charges) => sum(charges, valorCobradoCents);
const raisedCents = (charges) => sum(charges, (charge) => toCents(charge.ajuste?.para ?? charge.valorCobrado));

// ─── AS RESPOSTAS POSSÍVEIS ───────────────────────────────
// Cada decisão mostra as mesmas opções no aviso, nos botões e quando o bot pergunta de novo. `say` é o que a
// pessoa escreve quando não dá para responder com um número.
function optionsFor({ canShare = false, charges, kind }) {
  if (kind === 'cobranca' && charges.some((charge) => charge.ajuste)) {
    return [
      { action: 'aceitar', label: 'Aceitar', say: 'aceito' },
      { action: 'recusar', label: `Manter ${formatCents(askedCents(charges))}`, say: 'recuso' },
    ];
  }

  if (kind === 'cobranca' && charges.every(isUnrecognized)) {
    return [
      { action: 'aceitar', label: 'Reconheço', say: 'aceito' },
      { action: 'recusar', label: 'Não reconheço', say: 'recuso' },
    ];
  }

  if (kind === 'cobranca') {
    return [
      { action: 'aceitar', label: 'Aceitar', say: 'aceito' },
      { action: 'recusar', label: 'Recusar', say: 'recuso' },
      { action: 'contestar', label: 'Contestar valor', say: 'contestar valor' },
    ];
  }

  if (kind === 'contestacao') {
    const suggestion = suggestedCents(charges);
    const keep = { action: 'manter', label: `Manter ${formatCents(askedCents(charges))}`, say: 'manter o valor' };

    return suggestion
      ? [{ action: 'concordar', label: `Aceitar ${formatCents(suggestion)}`, say: 'aceito a sugestão' }, { action: 'propor', label: 'Propor outro valor', say: 'propor outro valor' }, keep]
      : [{ action: 'propor', label: 'Corrigir o valor', say: 'corrigir o valor' }, keep, { action: 'cancelar', label: 'Cancelar a cobrança', say: 'cancelar a cobrança' }];
  }

  if (kind === 'pagamento') {
    return [
      { action: 'recebi', label: 'Recebi', say: 'recebi' },
      { action: 'nao_recebi', label: 'Ainda não recebi', say: 'não recebi' },
    ];
  }

  if (kind === 'recusa') {
    return [
      { action: 'ficar', label: charges[0].divisaoId ? 'Deixar comigo' : 'Deixar assim', say: 'deixa comigo' },
      ...(canShare ? [{ action: 'redistribuir', label: 'Dividir entre todos', say: 'dividir entre todos' }] : []),
      { action: 'propor', label: 'Cobrar outro valor', say: 'cobrar outro valor' },
    ];
  }

  const details = { action: 'detalhes', label: 'Ver detalhes', say: 'ver detalhes' };

  // O que falta a outra pessoa resolver, e o que já foi aceito, também têm o que fazer.
  if (kind === 'acerto') {
    return charges.some((charge) => isInformed(charge) || isContested(charge)) ? [details] : [...PAY_OPTIONS.slice(0, 2), { action: 'contestar', label: 'Contestar valor', say: 'contestar valor' }, details];
  }

  return [
    ...(charges.every(wasAccepted) ? [{ action: 'recebi', label: 'Já recebi', say: 'recebi' }] : []),
    { action: 'lembrar', label: 'Enviar lembrete', say: 'lembrar' },
    { action: 'propor', label: 'Mudar o valor', say: 'mudar o valor' },
    { action: 'cancelar', label: 'Cancelar a cobrança', say: 'cancelar a cobrança' },
    details,
  ];
}

// Um lembrete chega com estas respostas.
const PAY_OPTIONS = [
  { action: 'paguei', label: 'Já paguei', say: 'já paguei' },
  { action: 'outro_dia', label: 'Vou pagar outro dia', say: 'vou pagar outro dia' },
  { action: 'silenciar', label: 'Parar de lembrar', say: 'parar de lembrar' },
];

// ─── OS TEXTOS ────────────────────────────────────────────
function invoiceLines({ charges, next, open }) {
  if (!hasInvoice(next)) {
    return [];
  }

  const due = next.vencimento ? `, e o pagamento vence em ${shortDate(next.vencimento)}` : '';

  return [
    '',
    charges.length > 1 && open.length > 1
      ? `Foi no cartão: a primeira fatura fecha por volta de ${shortDate(next.fechamentoPrevisto)}${due}. As outras seguem mês a mês.`
      : `Foi no cartão: a fatura fecha por volta de ${shortDate(next.fechamentoPrevisto)}${due}.`,
    'Aceitar agora só confirma que a despesa é sua. Você paga quando a fatura fechar.',
  ];
}

// O pedido de uma parte da conta, com tudo o que a pessoa precisa para reconhecer (ou não) a despesa.
function requestText(view, who) {
  const icon = emojiFor(detectarCategoria(view.description) || 'Outros');

  return [
    view.splitId ? `🧾 *${who}* dividiu uma conta com você!` : `🧾 *${who}* te enviou uma cobrança.`,
    '',
    `${icon} ${view.description}`,
    ...(view.splitId && view.purchaseCents ? [`💰 Valor total: ${formatCents(view.purchaseCents)}`] : []),
    ...(view.people ? [`👥 Participantes: ${view.people}`] : []),
    `💳 ${view.splitId ? 'Sua parte' : 'Valor'}: ${amountText(view.values)}`,
    ...(view.date ? [`📅 Data: ${formatDateBr(view.date)}`] : []),
    ...invoiceLines(view),
    '',
    'Você reconhece essa despesa?',
  ].join('\n');
}

// A decisão que está com a pessoa, escrita para ela. Serve para o aviso e para quando o bot pergunta de novo.
function decisionText({ charges, kind }, view, who) {
  const title = `*${view.title}*`;
  const reason = (text) => (text ? [`Motivo: ${text}`] : []);

  if (kind === 'cobranca' && charges.some((charge) => charge.ajuste)) {
    const why = charges.find((charge) => charge.ajuste)?.ajuste.motivo;

    return [
      `*${who}* pediu para mudar a sua parte em ${title} de ${formatCents(askedCents(charges))} para *${formatCents(raisedCents(charges))}*.`,
      ...(why === 'redistribuicao' ? ['Uma das pessoas não reconheceu a despesa, e a parte dela está sendo dividida entre quem ficou.'] : reason(why)),
      '',
      'Você concorda?',
    ].join('\n');
  }

  if (kind === 'cobranca' && charges.every(isUnrecognized)) {
    return [
      `*${who}* anotou que recebeu ${formatCents(view.paidCents)} de você por ${title}.`,
      'Você ainda não tinha respondido essa conta, então nada entrou nos seus gastos.',
      '',
      'Você reconhece esse pagamento?',
    ].join('\n');
  }

  if (kind === 'cobranca') {
    return requestText(view, who);
  }

  if (kind === 'contestacao') {
    const suggestion = suggestedCents(charges);

    return [
      `⚖️ *${who}* não concorda com o valor de ${title}.`,
      suggestion
        ? `Você pediu ${amountText(charges.map(valorCobradoCents))}, e a sugestão é *${amountText(charges.map((charge) => toCents(charge.contestacao.valorSugerido)))}*.`
        : `Você pediu ${amountText(charges.map(valorCobradoCents))}. A pessoa não disse qual seria o valor certo.`,
      ...reason(charges.find((charge) => charge.contestacao?.motivo)?.contestacao.motivo),
      '',
      'O que você quer fazer?',
    ].join('\n');
  }

  if (kind === 'pagamento') {
    const informed = sum(charges, (charge) => toCents(charge.pagamentoInformado?.valor));
    const left = sum(charges, saldoCents) - informed;

    return [
      `💸 *${who}* disse que pagou *${formatCents(informed)}* de ${charges.length > 1 ? `${charges.length} contas: ${charges.map(chargeTitle).join(', ')}` : `*${chargeTitle(charges[0])}*`}.`,
      ...(left > 0 ? [`Com esse pagamento, ainda faltam ${formatCents(left)}.`] : []),
      '',
      'O dinheiro chegou?',
    ].join('\n');
  }

  if (kind === 'recusa') {
    return [
      `*${who}* não reconheceu ${title} (${amountText(charges.map(valorCobradoCents))}).`,
      ...reason(charges[0].recusa?.motivo),
      ...(view.splitId ? ['Por enquanto, esse valor voltou para a sua parte da conta.'] : []),
      '',
      'O que você quer fazer?',
    ].join('\n');
  }

  return `${title}: ${formatCents(view.remainingCents)} ${kind === 'acerto' ? 'para' : 'de'} *${who}*.`;
}

// "• Gabriel: TV (1/10), R$ 150,00", para um aviso que fala de várias cobranças.
const listed = (charges, withWho) => charges.map((charge) => `• ${withWho(charge)}${chargeTitle(charge)}: ${formatCents(saldoCents(charge))}`);

function createChargeNotices({ canShare = () => false, inbox, nicknamesOf, notify, today, userData }) {
  async function nameFor(viewer, charge) {
    const other = charge.tagDestino === viewer ? { name: charge.nomeOrigem, tag: charge.tagOrigem } : { name: charge.nomeDestino, tag: charge.tagDestino };

    return (await nicknamesOf(viewer)).get(other.tag) || firstName(other.name) || 'Alguém';
  }

  // Uma decisão, com o nome da outra pessoa como quem vai ler a conhece.
  async function describe(viewer, item) {
    const view = viewRequest(item.charges, viewer, today());
    const who = await nameFor(viewer, item.charges[0]);

    return { options: optionsFor({ ...item, canShare: item.kind === 'recusa' && await canShare(viewer, item.charges[0]) }), text: decisionText(item, view, who), view, who };
  }

  // Um aviso que espera resposta. `lead` vem antes, quando há algo a explicar.
  async function askAbout(contact, kind, id, charges, lead = []) {
    if (!charges.length) {
      return null;
    }

    const { options, text } = await describe(contact.tag, { charges, kind });

    return await inbox.ask(contact, { id, kind, options, text: [...lead, ...(lead.length ? [''] : []), text].join('\n') });
  }

  // Hora de acertar: a pessoa responde com um número, com "já paguei" ou com o dia em que vai pagar.
  const askToPay = async (contact, id, charges, lines) => await inbox.ask(contact, {
    id, itens: charges.map((charge) => charge.id), kind: 'acerto', options: PAY_OPTIONS, text: [...lines, ...listed(charges, () => '')].join('\n'),
  });

  const tell = async (contact, lines) => await notify(contact.phone, lines.filter((line) => line !== null && line !== undefined && line !== '').join('\n'));

  // O que cada mudança diz para a outra pessoa. Devolver null descarta o aviso: ele deixou de fazer sentido.
  const WRITE = {
    // ─── Para quem deve ───
    ajuste_pedido: ({ charges, contact, id }) => askAbout(contact, 'cobranca', id, charges.filter((charge) => charge.ajuste)),
    cobranca_cancelada: async ({ charges, contact, dados, title, who }) => await tell(contact, [
      `*${who}* cancelou a cobrança de ${title}${dados.saldo ? ` (${formatCents(dados.saldo)})` : ''}. Você não precisa pagar mais nada.`,
      dados.pago ? `Os ${formatCents(dados.pago)} que você já pagou continuam anotados.` : '',
      charges.length ? '' : null,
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

      return open.length ? await askToPay(contact, id, open, [
        dados.motivo === 'vencimento' ? `📅 Hoje vence o acerto com *${who}*:`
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
    divida_anotada: async ({ charges, contact, title, who }) => await tell(contact, [
      `🤝 *${who}* anotou que deve *${formatCents(sum(charges, saldoCents))}* para você: ${title}.`,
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

    return await WRITE[tipo]({ charges: view.charges, contact, dados, id: pedido, title: `*${view.title}*`, values: view.values, who: await nameFor(para, charges[0]) });
  }

  return { describe, send };
}

module.exports = { PAY_OPTIONS, SUBJECT, amountText, createChargeNotices, optionsFor, shortDate };
