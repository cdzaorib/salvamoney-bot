'use strict';

const { detectarCategoria } = require('../bot/categories');
const { chargeTitle } = require('../bot/charge-list');
const { ACEITE, ESTADOS, aceiteDe, hasInvoice, saldoCents, storedEstado, valorCobradoCents } = require('../bot/charge-state');
const { formatCents, formatDateBr, toCents } = require('../bot/finance-utils');
const { emojiFor } = require('../bot/spending-insights');
const { requestIdOf, sum } = require('./charge-ledger');
const { dueCents, parcelsOf, planOf } = require('./charge-plan');
const { historyOf, isContested, isFuture, isInformed, isUnrecognized } = require('./charge-view');

// As palavras das cobranças: o pedido, a pergunta, a linha da lista e os detalhes. Só recebe dados prontos e
// devolve texto. Quem é a outra pessoa (`who`) vem de fora, com o apelido que cada um usa.
// Um valor ao lado do nome: "(R$ 75,00)". O parcelado já tem parênteses, e vem depois de dois-pontos.
const aside = (amount) => (amount.includes('(') ? `: ${amount}` : ` (${amount})`);
const shortDate = (iso) => formatDateBr(iso).slice(0, 5);

// "R$ 60,00", "10x de R$ 150,00 (R$ 1.500,00 no total)" ou "R$ 100,00 em 3 parcelas, a primeira de R$ 33,34".
function amountText(values) {
  const total = values.reduce((all, value) => all + value, 0);

  if (values.length < 2) {
    return formatCents(total);
  }

  const kinds = [...new Set(values)];

  if (kinds.length === 1) {
    return `${values.length}x de ${formatCents(values[0])} (${formatCents(total)} no total)`;
  }

  // Quando a conta não divide certo, sobra um centavo em algumas parcelas: diz quantas são de cada valor.
  return `${formatCents(total)} em ${values.length} parcelas${kinds.length === 2
    ? `: ${kinds.map((kind) => `${values.filter((value) => value === kind).length} de ${formatCents(kind)}`).join(' e ')}`
    : `, a primeira de ${formatCents(values[0])}`}`;
}

const suggestedCents = (charges) => charges.reduce((total, charge) => total + toCents(charge.contestacao?.valorSugerido), 0);
const askedCents = (charges) => sum(charges, valorCobradoCents);
const raisedCents = (charges) => sum(charges, (charge) => toCents(charge.ajuste?.para ?? charge.valorCobrado));
const informedCents = (charges) => sum(charges, (charge) => toCents(charge.pagamentoInformado?.valor));

// "*Almoço* — para Ana" ou "*Almoço* — de Carlos": toda resposta diz qual é a conta e com quem ela é.
const named = (view, who) => `*${view.title}* — ${view.role === 'devedor' ? 'para' : 'de'} ${who}`;

// ─── AS RESPOSTAS POSSÍVEIS ───────────────────────────────
// Cada decisão mostra as mesmas opções no aviso, nos botões e quando o bot pergunta de novo. `say` é o que a
// pessoa escreve quando não dá para responder com um número.
const DETAILS = { action: 'detalhes', label: 'Ver detalhes', say: 'ver detalhes' };
const CONTEST = { action: 'contestar', label: 'Contestar valor', say: 'contestar valor' };
// Um lembrete chega com estas respostas.
const PAY_OPTIONS = [
  { action: 'paguei', label: 'Já paguei', say: 'já paguei' },
  { action: 'outro_dia', label: 'Vou pagar outro dia', say: 'vou pagar outro dia' },
  { action: 'silenciar', label: 'Parar de lembrar', say: 'parar de lembrar' },
];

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
      CONTEST,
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

  // O que já foi aceito, e o que falta a outra pessoa resolver, também têm o que fazer.
  if (kind === 'acerto') {
    return charges.some(isInformed) ? [DETAILS]
      : charges.some(isContested) ? [{ action: 'aceitar', label: `Aceitar ${formatCents(askedCents(charges))}`, say: 'aceito' }, DETAILS]
        : [...PAY_OPTIONS.slice(0, 2), CONTEST, DETAILS];
  }

  return [
    { action: 'recebi', label: 'Já recebi', say: 'recebi' },
    { action: 'lembrar', label: 'Enviar lembrete', say: 'lembrar' },
    { action: 'propor', label: 'Mudar o valor', say: 'mudar o valor' },
    { action: 'cancelar', label: 'Cancelar a cobrança', say: 'cancelar a cobrança' },
    DETAILS,
  ];
}

// ─── O PEDIDO E AS PERGUNTAS ──────────────────────────────
function invoiceLines({ charges, next, open }, day) {
  if (!hasInvoice(next) || String(next.fechamentoPrevisto) <= day) {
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
function requestText(view, who, day) {
  const icon = emojiFor(detectarCategoria(view.description) || 'Outros');

  return [
    view.splitId ? `🧾 *${who}* dividiu uma conta com você!` : `🧾 *${who}* te enviou uma cobrança.`,
    '',
    `${icon} ${view.description}`,
    ...(view.splitId && view.purchaseCents ? [`💰 Valor total: ${formatCents(view.purchaseCents)}`] : []),
    ...(view.people ? [`👥 Participantes: ${view.people}`] : []),
    `💳 ${view.splitId ? 'Sua parte' : 'Valor'}: ${amountText(view.values)}`,
    ...(view.date ? [`📅 Data: ${formatDateBr(view.date)}`] : []),
    ...invoiceLines(view, day),
    '',
    'Você reconhece essa despesa?',
  ].join('\n');
}

// As parcelas de um combinado, uma por linha. Muitas parcelas iguais viram "e mais 9, uma por mês".
function parcelLines(parcels, max = 6) {
  const shown = parcels.length > max ? parcels.slice(0, 3) : parcels;

  return [
    ...shown.map(({ cents, date, leftCents }) => `• ${formatDateBr(date)}: ${formatCents(cents)}${leftCents === 0 ? ' ✅' : ''}`),
    ...(parcels.length > shown.length ? [`• e mais ${parcels.length - shown.length}, uma por mês, até ${formatDateBr(parcels.at(-1).date)}`] : []),
  ];
}

const AGREE_OPTIONS = [{ action: 'concordar', label: 'Concordar', say: 'concordo' }, { action: 'recusar', label: 'Não concordar', say: 'não concordo' }];

// A proposta de acertar uma dívida em parcelas, para quem vai responder.
function planText(charge, viewer, who) {
  const parcels = parcelsOf(charge.planoProposto);
  const title = `*${chargeTitle(charge)}*`;

  return [
    charge.tagDestino === viewer
      ? `🗓️ *${who}* propôs que você acerte ${title} em ${parcels.length} vezes:`
      : `🗓️ *${who}* quer acertar ${title} em ${parcels.length} vezes:`,
    ...parcelLines(parcels),
    '',
    `O total continua ${formatCents(saldoCents(charge))}. Você concorda?`,
  ].join('\n');
}

const reasonLine = (text) => (text ? [`Motivo: ${text}`] : []);

// A decisão que está com a pessoa, escrita para ela. Serve para o aviso e para quando o bot pergunta de novo.
function decisionText({ charges, day, kind }, view, who) {
  const title = `*${view.title}*`;

  if (kind === 'cobranca' && charges.some((charge) => charge.ajuste)) {
    const why = charges.find((charge) => charge.ajuste)?.ajuste.motivo;

    return [
      `*${who}* pediu para mudar a sua parte em ${title} de ${formatCents(askedCents(charges))} para *${formatCents(raisedCents(charges))}*.`,
      ...(why === 'redistribuicao' ? ['Uma das pessoas não reconheceu a despesa, e a parte dela está sendo dividida entre quem ficou.'] : reasonLine(why)),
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
    return requestText(view, who, day);
  }

  if (kind === 'contestacao') {
    const suggestion = suggestedCents(charges);

    return [
      `⚖️ *${who}* não concorda com o valor de ${title}.`,
      suggestion
        ? `Você pediu ${amountText(charges.map(valorCobradoCents))}, e a sugestão é *${amountText(charges.map((charge) => toCents(charge.contestacao.valorSugerido)))}*.`
        : `Você pediu ${amountText(charges.map(valorCobradoCents))}. A pessoa não disse qual seria o valor certo.`,
      ...reasonLine(charges.find((charge) => charge.contestacao?.motivo)?.contestacao.motivo),
      '',
      'O que você quer fazer?',
    ].join('\n');
  }

  if (kind === 'pagamento') {
    const informed = informedCents(charges);
    const left = sum(charges, saldoCents) - informed;

    return [
      `💸 *${who}* disse que pagou *${formatCents(informed)}* de ${charges.length > 1 ? `${charges.length} contas: ${charges.map(chargeTitle).join(', ')}` : `*${chargeTitle(charges[0])}*`}.`,
      ...(left > 0 ? [`Com esse pagamento, ainda faltam ${formatCents(left)}.`] : []),
      '',
      'O dinheiro chegou?',
    ].join('\n');
  }

  return [
    `*${who}* não reconheceu ${title}${aside(amountText(charges.map(valorCobradoCents)))}.`,
    ...reasonLine(charges[0].recusa?.motivo),
    ...(view.splitId ? ['Por enquanto, esse valor voltou para a sua parte da conta.'] : []),
    '',
    'O que você quer fazer?',
  ].join('\n');
}

// ─── A LISTA ──────────────────────────────────────────────
const SECTION_TITLES = {
  responder: ['🧾', 'Esperando a sua resposta'],
  decidir: ['⏳', 'Para você confirmar'],
  pagar: ['💳', 'A pagar'],
  receber: ['💸', 'A receber'],
  esperando: ['⌛', 'Esperando a outra pessoa'],
  futuras: ['📆', 'Próximas parcelas'],
};

// Só o que já é certo leva o total: um pedido sem resposta não é dinheiro a pagar nem a receber.
function sectionTitle(section, items) {
  const [icon, title] = SECTION_TITLES[section];

  return `${icon} *${title}${['pagar', 'receber'].includes(section) ? ` (${formatCents(sum(items.flatMap(({ charges }) => charges), saldoCents))})` : ''}*`;
}

// Quando fecha, quando vence ou para quando a pessoa prometeu. Só o que ajuda a decidir agora.
function whenText(charge, day) {
  if (charge.promessa?.data && charge.promessa.data >= day) {
    return ` · combinado para ${shortDate(charge.promessa.data)}`;
  }

  if (hasInvoice(charge) && String(charge.fechamentoPrevisto) > day) {
    return ` · fecha por volta de ${shortDate(charge.fechamentoPrevisto)}`;
  }

  return charge.vencimento ? ` · ${charge.vencimento < day ? 'venceu' : 'vence'} em ${shortDate(charge.vencimento)}` : '';
}

// Uma linha por assunto. Quem lê entende o que está em aberto, com quem e quanto, sem abrir nada.
function itemLine({ charges, day, kind, section }, view, who) {
  const [first] = charges;
  const asked = amountText(view.values);
  const several = new Set(charges.map(requestIdOf)).size > 1;
  const title = several ? charges.map(chargeTitle).join(', ') : view.title;

  if (kind === 'cobranca') {
    return charges.some((charge) => charge.ajuste) ? `${title}: ${who} pediu para mudar de ${formatCents(askedCents(charges))} para ${formatCents(raisedCents(charges))}`
      : charges.every(isUnrecognized) ? `${title}: ${who} anotou que recebeu ${formatCents(view.paidCents)} de você`
        : `${title}: ${asked} para ${who}`;
  }

  if (kind === 'contestacao') {
    const suggestion = suggestedCents(charges);

    return `${who} contestou ${title}: ${suggestion ? `sugere ${formatCents(suggestion)} no lugar de ${formatCents(askedCents(charges))}` : formatCents(askedCents(charges))}`;
  }

  if (kind === 'pagamento') {
    return `${who} informou um pagamento de ${formatCents(informedCents(charges))} (${title})`;
  }

  if (kind === 'recusa') {
    return `${who} não reconheceu ${title} (${formatCents(askedCents(charges))})`;
  }

  if (section === 'esperando') {
    if (isInformed(first)) {
      return `${who} ainda não confirmou o seu pagamento de ${formatCents(informedCents(charges))} (${title})`;
    }

    if (isContested(first)) {
      return `${who} ainda não respondeu à sua contestação: ${title}, ${asked}`;
    }

    return `${who} ainda não respondeu: ${title}, ${asked}`;
  }

  const remaining = sum(charges, saldoCents);

  const plan = charges.length === 1 ? planOf(first) : null;

  if (plan) {
    return `${who}: ${title}, parcela ${plan.number} de ${plan.count}: ${formatCents(plan.current.leftCents)}${whenText(first, day)} (${plan.current.leftCents < remaining ? `faltam ${formatCents(remaining)} no total` : 'a última'})`;
  }

  if (section === 'futuras') {
    return `${who}: ${title}, ${charges.length === 1 ? formatCents(remaining) : `faltam ${charges.length} parcelas (${formatCents(remaining)})`}${whenText(first, day)}`;
  }

  return `${who}: ${title}, ${view.paidCents ? `faltam ${formatCents(remaining)} de ${formatCents(askedCents(charges))}` : formatCents(remaining)}${whenText(first, day)}`;
}

// ─── OS DETALHES ──────────────────────────────────────────
// Em que ponto a conta está, em uma frase curta: "falta Gabriel responder", "aceita, falta você pagar".
function statusText({ charges, open, role }, who, day) {
  const mine = role === 'devedor';
  const [charge] = open.length ? open : charges;

  if (!open.length) {
    return { [ESTADOS.CANCELADA]: 'cancelada', [ESTADOS.PAGA]: 'quitada', [ESTADOS.RECUSADA]: mine ? 'você não reconheceu essa despesa' : `${who} não reconheceu essa despesa` }[storedEstado(charge)] || 'encerrada';
  }

  if (charge.ajuste) {
    return mine ? 'falta você responder ao novo valor' : `falta ${who} aceitar o novo valor, ${formatCents(raisedCents(open))}`;
  }

  if (aceiteDe(charge) === ACEITE.AGUARDANDO) {
    return mine ? 'falta você responder' : `falta ${who} responder`;
  }

  if (isContested(charge)) {
    return mine ? `você contestou o valor, falta ${who} responder` : `${who} contestou o valor`;
  }

  if (open.some(isInformed)) {
    return mine ? `você informou o pagamento, falta ${who} confirmar` : `${who} informou o pagamento, falta você confirmar`;
  }

  if (charge.vencimento && charge.vencimento < day) {
    return `aceita, venceu em ${shortDate(charge.vencimento)}`;
  }

  return isFuture(charge, day) ? 'aceita, ainda não é hora de pagar' : `aceita, falta ${mine ? 'você' : who} pagar`;
}

const WHAT_HAPPENED = {
  aceita: (quem) => `${quem} aceitou`,
  ajuste_pedido: (quem, valor) => `${quem} pediu para mudar para ${valor}`,
  ajuste_recusado: (quem) => `${quem} preferiu manter o valor`,
  compensada: (quem, valor) => `as contas de vocês se compensaram${valor ? ` em ${valor}` : ''}`,
  plano_cancelado: (quem) => `${quem} desistiu da proposta de parcelar`,
  plano_combinado: (quem) => `${quem} concordou em parcelar`,
  plano_proposto: (quem) => `${quem} propôs parcelar`,
  plano_recusado: (quem) => `${quem} não concordou em parcelar`,
  assumida: (quem) => `${quem} ficou com essa parte`,
  cancelada: (quem) => `${quem} cancelou`,
  contestada: (quem, valor) => `${quem} contestou${valor ? ` e sugeriu ${valor}` : ''}`,
  criada: (quem, valor) => `${quem} enviou o pedido${valor ? ` de ${valor}` : ''}`,
  divida_anotada: (quem, valor) => `${quem} anotou essa dívida${valor ? ` de ${valor}` : ''}`,
  fatura_fechada: () => 'a fatura fechou',
  lembrete: (quem) => `${quem} enviou um lembrete`,
  mantida: (quem) => `${quem} manteve o valor`,
  pagamento_confirmado: (quem, valor) => `${quem} confirmou o recebimento${valor ? ` de ${valor}` : ''}`,
  pagamento_informado: (quem, valor) => `${quem} informou o pagamento${valor ? ` de ${valor}` : ''}`,
  pagamento_nao_reconhecido: (quem) => `${quem} não reconheceu o pagamento`,
  pagamento_negado: (quem) => `${quem} disse que o pagamento não chegou`,
  promessa: (quem) => `${quem} combinou um dia para pagar`,
  recusada: (quem) => `${quem} não reconheceu a despesa`,
  redistribuida: (quem) => `${quem} dividiu essa parte entre quem ficou`,
  valor_alterado: (quem, valor) => `o valor passou para ${valor}`,
};

// As parcelas de um pedido mudam juntas: o mesmo acontecimento vira uma linha só, com o valor somado.
function historyLines(charges, viewer, who, { dateOf, max = 8 }) {
  const events = new Map();

  charges.flatMap(historyOf).forEach(({ em, por, tipo, valor }) => {
    const key = `${em}|${tipo}|${por || ''}`;
    const known = events.get(key);

    events.set(key, { cents: (known?.cents || 0) + toCents(valor), em, por, tipo });
  });

  return [...events.values()]
    .filter(({ tipo }) => WHAT_HAPPENED[tipo])
    .sort((a, b) => String(a.em).localeCompare(String(b.em)))
    .slice(-max)
    .map(({ cents, em, por, tipo }) => `• ${shortDate(dateOf(em))}: ${WHAT_HAPPENED[tipo](por === viewer ? 'você' : who, cents ? formatCents(cents) : '')}`);
}

// Tudo o que as duas pessoas já sabem sobre uma conta delas. Os outros participantes aparecem só como um número.
function detailsText(view, who, { dateOf = (iso) => String(iso).slice(0, 10), day, history = true, viewer }) {
  const mine = view.role === 'devedor';
  const total = view.values.reduce((all, value) => all + value, 0);
  const lines = history ? historyLines(view.charges, viewer, who, { dateOf }) : [];
  const { next } = view;
  const plan = view.open.length === 1 ? planOf(next) : null;

  return [
    `🧾 ${named(view, who)}`,
    ...(view.splitId && view.purchaseCents ? [`💰 Conta toda: ${formatCents(view.purchaseCents)}${view.people ? `, entre ${view.people} pessoas` : ''}`] : []),
    `💳 ${view.splitId ? (mine ? 'Sua parte' : `Parte de ${who}`) : 'Valor'}: ${amountText(view.values)}`,
    ...(view.paidCents && total ? [`✅ Já pago: ${formatCents(view.paidCents)}${view.remainingCents ? ` · faltam ${formatCents(view.remainingCents)}` : ''}`] : []),
    ...(view.date ? [`📅 Data: ${formatDateBr(view.date)}`] : []),
    ...(view.open.length && hasInvoice(next) && String(next.fechamentoPrevisto) > day
      ? [`🗓️ A ${view.open.length > 1 ? 'próxima ' : ''}fatura fecha por volta de ${shortDate(next.fechamentoPrevisto)}${next.vencimento ? ` e vence em ${shortDate(next.vencimento)}` : ''}`]
      : plan ? [`🗓️ Combinado em ${plan.count} vezes:`, ...parcelLines(plan.rows)]
      : view.open.length && next.vencimento && next.vencimento >= day ? [`🗓️ Vence em ${shortDate(next.vencimento)}`] : []),
    ...(view.open.length && next.promessa?.data >= day ? [`🤝 Pagamento combinado para ${shortDate(next.promessa.data)}`] : []),
    `📌 Situação: ${statusText(view, who, day)}`,
    ...(lines.length ? ['', '*Histórico*', ...lines] : []),
  ].join('\n');
}

module.exports = {
  AGREE_OPTIONS,
  PAY_OPTIONS,
  WHAT_HAPPENED,
  amountText,
  askedCents,
  decisionText,
  detailsText,
  dueCents,
  informedCents,
  itemLine,
  named,
  optionsFor,
  parcelLines,
  planText,
  raisedCents,
  sectionTitle,
  shortDate,
  statusText,
  suggestedCents,
};
