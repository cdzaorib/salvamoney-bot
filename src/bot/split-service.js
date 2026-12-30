'use strict';

const { amountText, shortDate } = require('../social/charge-texts');
const { partsOf, safeId, settleDraft } = require('../social/splits');
const { computeCycle } = require('./card-cycle');
const { detectarCategoria } = require('./categories');
const { wasAccepted } = require('./charge-state');
const { firstName, formatCents, formatDateBr, joinNames, normalizedCommand, parsePositiveMoney, plainValue, fromCents, toCents } = require('./finance-utils');
const { normalizeNickname } = require('./friend-matcher');
const { takeNext, takeWhen } = require('./relative-date');
const { emojiFor } = require('./spending-insights');
const { adjustSplitDraft } = require('./split-adjust');
const { parseSplitMessage, personReferences } = require('./split-parser');
const { readStart, takeRepeat } = require('./split-repeat');
const { sessionTag } = require('./user-data');

// A conversa de dividir uma conta: entende o pedido, mostra como ficou e só envia depois do "sim". Quem grava e
// avisa é src/social/splits.js, que o painel web também usa.
const ALREADY_SPLIT = /\b(?:dividi|dividimos|rachei|rachamos|cobrei|paguei|pagamos|gastei|gastamos|comprei|foi|deu)\b/i;
// "Devo 40", "tô devendo 30", "fiquei devendo 20".
const SAYS_I_OWE = /\b(?:devo|devendo)\b/;
// O nome que a conta recebe quando a pessoa não diz o que foi.
const UNNAMED = 'Divisão';
const UNNAMED_DEBT = 'Acerto';
// "Dia 10", e não "do dia 10".
const PLAIN_DAY = /(?<!\bd[eo] )\bdia \d/;
const METHODS = { debito: 'no débito', pix: 'no Pix' };
// "Manda", "pode enviar", "avisa eles": o sim de "Posso enviar as solicitações?".
const SEND_VERB = '(?:mand|envi|avis|cobr|solicit)[ae]r?';
const SEND = new RegExp(`^(?=.*\\b${SEND_VERB}\\b)(?:(?:${SEND_VERB}|sim|pode|ok|ja|isso|claro|certo|beleza|blz|fechado|perfeito|entao|por|favor|pfv|ai|la|pra|para|os|as|o|a|eles|elas|ele|ela|todos|todas|todo|mundo|(?:solicitac|cobranc|pedid|convit|avis)\\w+)(?: |$))+$`);
// "Tá errado", "errei": a pessoa quer mudar a prévia, e ainda não disse o quê.
const WRONG = /^(?:(?:nao|opa|eita|ih|ops)[ ,]+)*(?:(?:isso |ai )?(?:ta|esta|ficou|saiu) errad[oa]|(?:eu )?errei|errad[oa]|nao (?:e|eh|foi|era) (?:bem )?(?:isso|assim)(?: nao)?|(?:quero )?(?:corrigir|mudar|alterar|ajustar|editar))$/;
const VALUE_ONLY = /^(?:(?:foi|e|eh|deu|deram|uns|so|a minha parte (?:foi|e|eh|deu)|minha parte (?:foi|e|eh|deu)|nao)[ ,]+)*(?:r\$ ?)?(\d[\d.,]*)(?: reais| conto| pila)?$/;

// "Sem repetir", "só dessa vez": a divisão deixa de ser mensal.
const NO_REPEAT = /^(?:(?:mas|e|ah|na verdade)[, ]+)*(?:(?:nao|sem)(?: (?:precisa|quero|e pra|e para|eh pra))?[, ]+(?:se )?(?:repetir|repete|repita|repeticao)(?: (?:todo mes|nao|mais))?|(?:e |eh )?(?:so )?uma vez(?: so)?|(?:e |eh )?so (?:(?:n|d)?ess[ae]|(?:n|d)?est[ae]) (?:vez|mes))$/;
const FILLER = /^(?:(?:pode|quero|sim|ah|entao|por favor|pfv|isso|ela|e|mas|ok|a conta|essa conta|a divisao)(?: |$))+$/;
const ONLY_MONTHLY = 'Por enquanto só repito uma vez por mês, então esta vai uma vez só. Se quiser mensal: *todo mês*.';

// O id da ação pendente também identifica a divisão gravada.
const splitIdOf = ({ id }) => safeId(id);

// O rascunho guardado na sessão volta sem os campos vazios, e uma lista pode voltar como objeto.
const draftOf = (pending) => ({
  installments: null,
  own: null,
  ...pending.draft,
  expenseRef: pending.draft?.expenseRef ? Object.values(pending.draft.expenseRef) : null,
  participants: Object.values(pending.draft?.participants || {}),
  payment: { cardId: null, cardName: null, tipo: null, ...pending.draft?.payment },
});

function createSplitService({
  cardService,
  categoryFor = async (session, description) => detectarCategoria(description),
  dateUtils,
  features = {},
  friendService,
  now = () => new Date(),
  recurring = null,
  // Este servidor envia mensagens sozinho? Só então o bot diz que vai perguntar no dia.
  reminds = false,
  // As compras que já estão anotadas (src/social/split-source.js), para "divide essa última compra".
  source,
  splits,
  userData,
}) {
  const today = () => dateUtils.todayIso(now());
  const cardsFor = async (tag) => (features.cards && cardService ? await cardService.listCards(tag) : []);
  const meOf = (session) => ({ phone: session.phone, tag: sessionTag(session) });

  // De quem é cada WhatsApp escrito na frase, para o número valer como o apelido do amigo.
  async function phoneOwners(session, phones) {
    const owners = {};

    for (const phone of phones) {
      owners[phone] = (await userData.getContactByPhone(phone, { ownerPhone: session.phone })).contact?.tag || null;
    }

    return owners;
  }

  // Só um pedido de dividir ou cobrar faz o WhatsApp da frase ser procurado entre as contas.
  async function parse(session, text, known) {
    const parsed = parseSplitMessage(text, known);
    const phones = parsed ? personReferences(text).flatMap(({ phone }) => (phone ? [phone] : [])) : [];

    return phones.length ? parseSplitMessage(text, { ...known, phoneOwners: await phoneOwners(session, phones) }) : parsed;
  }

  // A última compra da pessoa, com o nome do cartão para a prévia.
  async function lastExpense(tag, cards) {
    const last = await source.last(tag);

    return last && { ...last, cardName: cards.find(({ id }) => id === last.cardId)?.apelido || null };
  }

  // ─── O PEDIDO ─────────────────────────────────────────────
  async function read(session, typed) {
    const tag = sessionTag(session);
    const known = { cards: await cardsFor(tag), friends: await friendService.activeFriends(tag) };
    // "Todo mês dia 10" diz que a conta se repete, e "dia 10", sozinho, quando ela foi. Nenhum dos dois é o nome da
    // compra nem a parte do amigo.
    const { repeat, rest: text } = takeRepeat(typed, today());
    const when = takeWhen(text, today());
    const first = await parse(session, when.rest, known);
    const parsed = first?.needsLast ? await parse(session, when.rest, { ...known, lastExpense: await lastExpense(tag, known.cards) }) : first;

    return { parsed: parsed?.needsLast ? null : parsed, repeat, text, when };
  }

  // "Devo 40 pro Carlos do uber" é com o Carlos, e não uma conta para separar o dinheiro: por isso é lido antes delas.
  // Null quando a frase é outra ou quando a pessoa não está na lista de amigos.
  async function declared(session, typed) {
    if (!SAYS_I_OWE.test(normalizedCommand(typed))) {
      return null;
    }

    const { parsed, repeat, text, when } = await read(session, typed);

    return parsed?.owe ? await declare(session, parsed.owe, { repeat, text, when }) : null;
  }

  async function start(session, typed) {
    const { parsed, repeat, text, when } = await read(session, typed);

    if (!parsed) {
      return null;
    }

    // "Dividi dia 28", dito no dia 25, é do mês passado. "Dividir dia 28" ainda não tem data: fica hoje.
    const date = when.date && (!when.ahead || ALREADY_SPLIT.test(text)) ? when.date : today();

    if (parsed.owe) {
      return await declare(session, parsed.owe, { repeat, text, when });
    }

    if (parsed.paidBy) {
      return await friendPaid(session, { ...parsed.paidBy, date });
    }

    if (parsed.template) {
      return { message: parsed.error, template: `${parsed.template}${date === today() ? '' : ` dia ${formatDateBr(date).slice(0, 5)}`}` };
    }

    if (parsed.error || parsed.ambiguity) {
      return parsed.error || parsed.ambiguity;
    }

    const next = await nextStep(session, {
      ...parsed.draft, date: when.date ? date : parsed.draft.date || date, ...(repeat && !repeat.unsupported ? { recurring: repeat } : {}),
    });

    return repeat?.unsupported && next.message ? { ...next, message: `${ONLY_MONTHLY}\n\n${next.message}` } : next;
  }

  // O que falta saber antes de mostrar como ficou. O resto a pessoa corrige na própria prévia ("foi no pix").
  async function nextStep(session, wanted) {
    const { draft, small } = settleDraft(wanted);

    draft.recurring = repeatOf(draft);

    if (small) {
      return `O valor é pequeno demais para ${draft.installments} parcelas: a parte de ${small.apelido} (${formatCents(small.cents)}) daria menos de R$ 0,01 por parcela. Envie de novo sem parcelar ou com menos parcelas.`;
    }

    if ((draft.payment.tipo === 'cartao' || draft.installments) && !draft.payment.cardId && !draft.payment.cardless) {
      const cards = await cardsFor(sessionTag(session));

      if (cards.length > 1) {
        const byDefault = cards.find(({ padrao }) => padrao);

        return {
          message: [
            'Qual cartão foi?',
            ...cards.map(({ apelido, padrao }, index) => `${index + 1}. ${apelido}${padrao ? ' (padrão)' : ''}`),
            ...(byDefault ? ['', `Se foi o ${byDefault.apelido}, pode responder só *padrão*.`] : []),
          ].join('\n'),
          pendingAction: { draft, step: 'cartao', tipo: 'split' },
        };
      }

      draft.payment = cards.length ? { cardId: cards[0].id, cardName: cards[0].apelido, tipo: 'cartao' } : { ...draft.payment, cardless: true };
    }

    return { message: await preview(session, draft), pendingAction: { draft, step: 'confirmar', tipo: 'split' } };
  }

  // O dia de todo mês. Sem a pessoa dizer, é o dia desta compra. Uma compra parcelada já tem uma data para cada mês, e a
  // que já está anotada não espera o mês que vem.
  function repeatOf({ date, expenseRef, installments, recurring: wanted }) {
    if (!wanted || installments || !recurring) {
      return null;
    }

    const from = expenseRef?.length ? null : wanted.from || null;

    return { day: wanted.day || (from ? 1 : Number(date.slice(8))), from };
  }

  // ─── A PRÉVIA ─────────────────────────────────────────────
  const askToSend = ({ participants, recurring: repeats }) => (repeats?.from ? 'Posso deixar combinado?'
    : participants.length > 1 ? 'Posso enviar as solicitações?' : 'Posso enviar a solicitação?');

  // O que a repetição quer dizer, com a próxima data. Só promete perguntar no dia quando o servidor faz isso sozinho.
  function repeatLines({ date, recurring: repeats }) {
    if (!repeats) {
      return [];
    }

    const next = shortDate(recurring.firstAfter(repeats, date));
    const ask = reminds ? 'eu pergunto antes de enviar' : 'ela aparece em *pendências* para você confirmar';

    return [`🔁 Todo mês, no dia ${repeats.day}.`, repeats.from ? `Agora não envio nada. A primeira é em ${next}, e ${ask}.` : `Esta vai agora. A próxima é em ${next}, e ${ask}.`, ''];
  }

  // A mesma conta, já dividida hoje: a pessoa decide se é outra.
  async function repeatedLines(tag, draft) {
    const twin = await splits.sameSplit({ tag }, draft);

    return twin ? [`⚠️ Você já enviou uma conta igual a esta para ${joinNames(draft.participants.map(({ apelido }) => apelido))}. Se for a mesma, responda *cancelar*.`, ''] : [];
  }

  async function preview(session, draft) {
    const tag = sessionTag(session);
    const { count, owed, own } = partsOf(draft);
    const title = `${emojiFor(await categoryFor({ ...session, user: tag }, draft.description) || 'Outros')} *${draft.description}*`;
    const names = joinNames(draft.participants.map(({ apelido }) => apelido));
    const lineOf = ({ apelido, mode }, index) => `${apelido}: ${amountText(owed[index])}${mode === 'restante' ? ' (o restante)' : ''}`;

    if (draft.kind === 'charge') {
      return [
        title, '', ...draft.participants.map(lineOf), '', 'Nada entra nos seus gastos: é só a cobrança.', '',
        ...repeatLines(draft), ...await repeatedLines(tag, draft), askToSend(draft),
      ].join('\n');
    }

    const [contact, cards] = await Promise.all([userData.getContact(tag), cardsFor(tag)]);
    const card = cards.find(({ id }) => id === draft.payment.cardId);
    const cycle = card ? computeCycle(card, draft.date, 0) : null;
    const outsiders = draft.outsiders || 0;
    // O gasto de quem pagou soma a parte dele e a de quem não está no app: aqui as duas aparecem separadas.
    const ownCents = draft.payerCents - (draft.outsidersCents || 0);
    const toReceive = draft.participants.reduce((total, { cents }) => total + cents, 0);
    const payer = contact?.firstName && contact.firstName !== 'Alguém' ? contact.firstName : 'você';
    const how = card ? `, no ${card.apelido}` : draft.payment.tipo === 'cartao' ? ', no cartão' : METHODS[draft.payment.tipo] ? `, ${METHODS[draft.payment.tipo]}` : '';

    return [
      title,
      '',
      `Total: ${formatCents(draft.totalCents)}${count > 1 ? ` em ${count}x` : ''}`,
      `Pago por: ${payer}${how}`,
      ...(draft.date === today() ? [] : [`Data: ${formatDateBr(draft.date)}`]),
      ...(cycle ? [`Fatura: fecha por volta de ${formatDateBr(cycle.fechamento).slice(0, 5)} e vence em ${formatDateBr(cycle.vencimento).slice(0, 5)}`] : []),
      '',
      ...(draft.includePayer ? [`Sua parte: ${outsiders ? formatCents(ownCents) : amountText(own)}`] : ownCents > 0 ? [`Com você: ${formatCents(ownCents)} do arredondamento`] : []),
      ...draft.participants.map(lineOf),
      ...(outsiders ? [`${outsiders === 1 ? 'Outra pessoa que não está aqui' : `Outras ${outsiders} pessoas que não estão aqui`}: ${formatCents(draft.outsidersCents)}, que ${outsiders === 1 ? 'fica' : 'ficam'} com você`] : []),
      '',
      ...(draft.expenseRef?.length ? [`O gasto que já está anotado passa a contar só a sua parte: ${formatCents(draft.payerCents)}.`] : []),
      ...(draft.payerCents > 0 ? [] : ['Nada entra nos seus gastos: a conta toda volta para você.']),
      ...(count > 1 ? [draft.installmentMode === 'total'
        ? `${names} ${draft.participants.length > 1 ? 'acertam' : 'acerta'} tudo de uma vez. Para cobrar mês a mês: *por parcela*.`
        : `${names} ${draft.participants.length > 1 ? 'acertam' : 'acerta'} uma parcela por mês. Para cobrar tudo de uma vez: *pelo total*.`] : []),
      `Você terá ${formatCents(toReceive)} a receber, caso ${draft.participants.length > 1 ? 'todos aceitem' : `${names} aceite`}.`,
      ...(!draft.payment.tipo && !draft.expenseRef?.length && cards.length ? ['Se foi no cartão, é só me dizer qual.'] : []),
      '',
      ...repeatLines(draft),
      ...await repeatedLines(tag, draft),
      askToSend(draft),
    ].join('\n');
  }

  // ─── A CONTA QUE UM AMIGO PAGOU ───────────────────────────
  // "O João pagou, eu devo 45 para ele": quem deve anota a própria dívida, e o João fica sabendo.
  const askDebt = (owe, note = '') => ({
    message: [
      [
        `Anotar que você deve *${formatCents(owe.cents)}* para ${owe.apelido}`, owe.description ? `, de *${owe.description}*` : '',
        !owe.date || owe.date === today() ? '' : ` do dia ${shortDate(owe.date)}`, owe.promised ? `, para pagar em ${shortDate(owe.promised)}` : '', '?', note && ` ${note}`,
      ].join(''),
      '',
      `${owe.apelido} vai receber um aviso. Responda SIM para confirmar ou CANCELAR.`,
    ].join('\n'),
    pendingAction: { owe, step: 'divida', tipo: 'split' },
  });

  // "Devo 40 pro Carlos dia 10" diz quando pretende pagar; "devo 40 pro Carlos de ontem" e "do almoço dia 20", quando foi.
  function debtDates({ description }, { text, when }) {
    const promised = when.ahead && when.hasDay ? when.due : !description && PLAIN_DAY.test(normalizedCommand(text)) ? takeNext(text, today()).due : null;

    return { date: when.date && !when.ahead && !promised ? when.date : today(), promised };
  }

  async function declare(session, owe, said) {
    const wanted = { ...owe, ...debtDates(owe, said) };
    const { note = '', question } = await alreadyCharged(session, wanted);
    // Quem repete uma cobrança é quem recebe. A de agora é anotada do mesmo jeito.
    const monthly = said.repeat ? `Anoto só a de agora: para repetir todo mês, ${wanted.apelido} é quem cria, enviando a cobrança com *todo mês* no final.` : '';

    return question || askDebt(wanted, [note, monthly].filter(Boolean).join(' '));
  }

  // O amigo já cobrou esse mesmo valor? Então pode ser a mesma conta, e anotar de novo criaria uma dívida em dobro.
  async function alreadyCharged(session, wanted) {
    const [same] = await splits.sameDebt(meOf(session), { cents: wanted.cents, to: wanted.tag }) || [];
    const value = formatCents(wanted.cents);

    if (!same) {
      return {};
    }

    // Outra coisa, com outro nome: não é a mesma conta, mas a pessoa fica sabendo que já existe uma desse valor.
    if (wanted.description && detectarCategoria(wanted.description) !== detectarCategoria(same.descricao)) {
      return { note: `Essa é além dos ${value} de *${same.descricao}*, que já ${wasAccepted(same) ? 'estão em aberto' : 'esperam a sua resposta'}.` };
    }

    const question = {
      message: [
        wasAccepted(same) ? `Você já tem ${value} em aberto com ${wanted.apelido}, de *${same.descricao}*. É essa conta?`
          : `${wanted.apelido} já te cobrou ${value}, de *${same.descricao}*, e falta a sua resposta. É a mesma conta?`,
        '',
        '1. É a mesma',
        '2. É outra',
      ].join('\n'),
      pendingAction: { chargeId: same.id, owe: wanted, step: 'mesma', tipo: 'split', valendo: wasAccepted(same) },
    };

    return { question };
  }

  // "É a mesma" responde a cobrança que já existe. Só "é outra" cria uma dívida nova.
  function answerSame({ chargeId, owe, valendo }, { command, no, yes }) {
    if (/^(?:cancela(?:r)?|deixa(?: pra la| para la)?|esquece)$/.test(command)) {
      return { clearPending: true, message: 'Tudo bem, não anotei nada.' };
    }

    if (yes || /^(?:1|(?:e |eh )?(?:a |ess[ae] )?mesm[ao](?: conta)?|(?:e|eh) ess[ae](?: mesm[ao])?)$/.test(command)) {
      return valendo ? { clearPending: true, message: 'Então já está anotado, e não criei nada de novo. Quando pagar, é só me dizer *já paguei*.' } : { accept: chargeId };
    }

    return /^(?:2|(?:e |eh )?(?:uma )?outra(?: conta)?|(?:nao|n)[, ]+(?:e |eh )?(?:uma )?outra(?: conta)?)$/.test(command) || no ? askDebt(owe) : null;
  }

  async function friendPaid(session, { apelido, date, description, others, shareCents, tag, totalCents }) {
    if (shareCents) {
      const wanted = { apelido, cents: shareCents, date, description, tag };
      const { note, question } = await alreadyCharged(session, wanted);

      return question || {
        ...askDebt(wanted),
        message: [
          `${apelido} pagou ${formatCents(totalCents)}${description ? ` (*${description}*)` : ''}, e a sua parte fica em *${formatCents(shareCents)}*.${note ? ` ${note}` : ''}`,
          '',
          `Quer que eu anote que você deve esse valor para ${apelido}? ${apelido} vai receber um aviso.`,
        ].join('\n'),
      };
    }

    return {
      message: `Quanto ficou a sua parte${description ? ` em *${description}*` : ''}? Com o valor, eu anoto o que você deve para ${apelido} e aviso.`,
      pendingAction: { others, owe: { apelido, date, description, tag }, step: 'parte', tipo: 'split' },
    };
  }

  // Sem anotar a dívida, ainda dá para quem pagou registrar a divisão inteira.
  async function leaveToPayer(session, { apelido, cents, description }) {
    const me = await userData.getContact(sessionTag(session));
    const name = me?.firstName && me.firstName !== 'Alguém' ? me.firstName : firstName(session.name);

    return [
      'Tudo bem, não anotei nada.',
      name ? `Se preferir, ${apelido} pode registrar por aqui: *cobrar ${cents ? plainValue(fromCents(cents)) : '50'} de ${name}${description ? ` por ${description.toLowerCase()}` : ''}*` : '',
    ].filter(Boolean).join(' ');
  }

  // ─── A RESPOSTA ───────────────────────────────────────────
  // Devolve null quando a mensagem é de outro assunto, { execute } no "sim", ou o que responder. Sem uma pergunta nova
  // na resposta, a que está aberta continua valendo.
  async function handleReply(session, pending, { justAsked = true, no, text, yes }) {
    const command = normalizedCommand(text);
    const tag = sessionTag(session);

    if (pending.step === 'mesma') {
      return answerSame(pending, { command, no, yes });
    }

    if (pending.step === 'divida' || pending.step === 'parte') {
      return await answerDebt(session, pending, { command, no, yes });
    }

    const draft = draftOf(pending);

    if (justAsked && WRONG.test(command)) {
      const [first] = draft.participants;

      return {
        message: `O que eu mudo? Pode dizer do seu jeito: *foi no pix*, *o total foi ${plainValue(fromCents(draft.totalCents + 1000))}*, *a parte de ${first.apelido} é ${plainValue(fromCents(first.cents))}*.\nPara desistir: *cancelar*.`,
      };
    }

    if (no) {
      return { clearPending: true, message: 'Tudo bem, cancelei. Nada foi registrado.' };
    }

    if (pending.step === 'cartao') {
      return await answerCard(session, draft, { command, justAsked, text, yes });
    }

    if (yes || (justAsked && SEND.test(command))) {
      return pending.step === 'confirmar' ? { execute: true } : await nextStep(session, draft);
    }

    return await adjust(session, draft, text, { cards: await cardsFor(tag), justAsked });
  }

  // Uma correção da prévia, com as palavras da pessoa. Se a conversa já passou por outro assunto, "foi no débito" pode
  // ser sobre ele: só vale o que muda as pessoas ou a parte de alguém.
  async function adjust(session, draft, text, { cards, justAsked }) {
    const repeated = justAsked ? adjustRepeat(draft, text) : null;

    if (repeated) {
      return repeated.message ? repeated : await nextStep(session, repeated);
    }

    const adjusted = adjustSplitDraft(draft, text, { cards, friends: await friendService.activeFriends(sessionTag(session)), todayIso: today() });
    const partsIn = ({ participants, payerCents }) => JSON.stringify([payerCents, participants.map(({ cents, tag }) => [tag, cents])]);
    const sameTotal = adjusted?.draft && adjusted.draft.totalCents === draft.totalCents;

    if (!adjusted || (!justAsked && (adjusted.error || !sameTotal || partsIn(adjusted.draft) === partsIn(draft)))) {
      return null;
    }

    if (!adjusted.draft) {
      return { message: adjusted.error };
    }

    // "Todo dia 5" muda o dia, e não o mês em que a repetição começa.
    const { recurring: wanted } = adjusted.draft;

    return await nextStep(session, { ...adjusted.draft, ...(wanted ? { recurring: { ...draft.recurring, ...wanted, day: wanted.day || draft.recurring?.day || null } } : {}) });
  }

  // "Repete todo mês", "só essa vez", "a partir de janeiro". Null quando a correção é sobre outra coisa.
  function adjustRepeat(draft, text) {
    if (draft.recurring && NO_REPEAT.test(normalizedCommand(text))) {
      return { ...draft, recurring: null };
    }

    const { repeat, rest } = takeRepeat(text, today());
    const start = draft.recurring && !repeat ? readStart(text, today()) : null;
    const isWhole = (left) => !normalizedCommand(left).replace(/[,.!]/g, '') || FILLER.test(normalizedCommand(left).replace(/[,.!]/g, ''));

    if (start && isWhole(start.rest)) {
      return { ...draft, recurring: { day: start.day || draft.recurring.day, from: start.month } };
    }

    if (!repeat || !isWhole(rest)) {
      return null;
    }

    return repeat.unsupported ? { message: 'Por enquanto só repito uma vez por mês. Quer deixar *todo mês* ou enviar *só dessa vez*?' }
      : { ...draft, recurring: { day: repeat.day || draft.recurring?.day || null, from: repeat.from || draft.recurring?.from || null } };
  }

  async function answerCard(session, draft, { command, justAsked, text, yes }) {
    const cards = await cardsFor(sessionTag(session));
    const option = Number(command.match(/^(?:(?:o|numero|opcao) )*(\d{1,2})[ªº]?$/)?.[1]);
    const name = normalizeNickname(command.replace(/^(?:(?:foi|no|o|cartao|do|da) )+/, ''));
    const card = option ? cards[option - 1]
      : yes || command === 'padrao' ? cards.find(({ padrao }) => padrao) || (yes ? null : cards[0]) : cards.find(({ apelido }) => normalizeNickname(apelido) === name);

    if (card && !(yes && command !== 'padrao')) {
      return await nextStep(session, { ...draft, payment: { cardId: card.id, cardName: card.apelido, tipo: 'cartao' } });
    }

    if (/^(?:nenhum(?: deles)?|outro(?: cartao)?|nao esta (?:aqui|na lista))$/.test(command)) {
      return await nextStep(session, { ...draft, payment: { cardless: true, tipo: 'cartao' } });
    }

    // "Sim" não escolhe um cartão, e "foi no pix" muda a pergunta.
    if (yes) {
      return { message: 'Me diga o número ou o nome do cartão. Para desistir: *CANCELAR*.' };
    }

    return await adjust(session, draft, text, { cards, justAsked });
  }

  async function answerDebt(session, { owe, step }, { command, no, yes }) {
    const value = parsePositiveMoney(command.match(VALUE_ONLY)?.[1]);

    if (value) {
      return askDebt({ ...owe, cents: toCents(value) });
    }

    if (no) {
      return { clearPending: true, message: await leaveToPayer(session, owe) };
    }

    return yes && step === 'divida' ? { execute: true } : null;
  }

  // ─── GRAVAR ───────────────────────────────────────────────
  const failed = {
    busy: { busy: true, message: 'Ainda estou terminando outra mudança nas suas contas. Responda *sim* de novo em alguns segundos.' },
    created_before: 'Essa conta já foi registrada antes. Não criei nada de novo. Para acompanhar: *cobranças*',
    expense_changed: 'Esse gasto mudou ou já foi dividido enquanto a gente conversava. Nada foi gravado.',
  };

  // Quem foi avisado agora e quem ainda vai ser. O aviso que não saiu fica na fila e é enviado de novo.
  function toldLine(told = [], people) {
    const nameOf = ({ tag }) => people.find((person) => person.tag === tag)?.apelido;
    const [sent, waiting] = [told.filter(({ ok }) => ok).map(nameOf), told.filter(({ ok }) => !ok).map(nameOf)].map((list) => list.filter(Boolean));

    return [
      sent.length ? `Enviei ${sent.length > 1 ? 'as solicitações' : 'a solicitação'} para ${joinNames(sent)} e te conto assim que ${sent.length > 1 ? 'responderem' : 'responder'}.` : '',
      waiting.length ? `O aviso de ${joinNames(waiting)} não saiu agora, e vou tentar de novo daqui a pouco.` : '',
    ].filter(Boolean).join(' ');
  }

  async function execute(session, pending) {
    const id = splitIdOf(pending);

    if (pending.step === 'divida') {
      const { apelido, cents, date, description, promised = null, tag } = pending.owe;
      const { code, told } = await splits.declareDebt(meOf(session), { cents, date, description: description || UNNAMED_DEBT, id, promised, to: tag });

      return code === 'created'
        ? [
          `Anotado ✅ Você deve ${formatCents(cents)} para ${apelido}${description ? ` (*${description}*)` : ''}.`,
          told?.every(({ ok }) => ok) ? `Avisei ${apelido}.` : `O aviso de ${apelido} não saiu agora, e vou tentar de novo daqui a pouco.`,
          'Quando pagar, é só me dizer *já paguei*.',
        ].join(' ')
        : failed[code] || (code === 'not_friends' ? `A amizade com ${apelido} não está mais ativa. Nada foi gravado.` : 'Não consegui anotar essa conta. Nada foi gravado.');
    }

    const { expenseRef, recurring: repeats, ...draft } = draftOf(pending);

    if (repeats?.from) {
      return await keepRepeating(session, { draft: { ...draft, id }, repeats });
    }

    const { code, people, told } = await splits.create(meOf(session), { ...draft, id, ...(expenseRef?.length ? { expenseRefs: expenseRef } : {}) });

    // A repetição sai do mesmo código da divisão: confirmar de novo não cria outra, e recupera a que não chegou a ser gravada.
    const again = repeats && ['created', 'created_before'].includes(code) ? await keepRepeating(session, { draft: { ...draft, id }, repeats }) : '';

    if (code !== 'created') {
      return failed[code] || (code === 'not_friends'
        ? `A amizade com ${joinNames(people.map(({ apelido }) => apelido))} não está mais ativa. Nada foi gravado.`
        : 'As partes não fecharam com o total da conta. Nada foi gravado. Envie o pedido de novo.');
    }

    const notice = toldLine(told, draft.participants);
    const toReceive = draft.participants.reduce((total, { cents }) => total + cents, 0);

    return draft.kind === 'charge'
      ? [`Cobrança criada ✅ ${draft.participants.map(({ apelido, cents }) => `${apelido}: ${formatCents(cents)}`).join(' · ')}.`, `${notice} Para acompanhar: *cobranças*`, again].filter(Boolean).join('\n\n')
      : [
        `Divisão registrada ✅ ${draft.description === UNNAMED ? '' : `${draft.description} — `}${formatCents(draft.totalCents)}`,
        '',
        notice,
        `${draft.payerCents > 0 ? `O seu gasto ficou em ${formatCents(draft.payerCents)}` : 'Nada entrou nos seus gastos'}. Os ${formatCents(toReceive)} viram valor a receber ${draft.participants.length > 1 ? 'conforme cada um aceitar' : `quando ${draft.participants[0].apelido} aceitar`}. Para acompanhar: *cobranças*`,
        ...(again ? ['', again] : []),
      ].join('\n');
  }

  // Deixa a divisão combinada para os próximos meses. Nada é cobrado sozinho: cada uma espera o "sim" de quem paga.
  async function keepRepeating(session, { draft, repeats }) {
    const { code, rule } = await recurring.create(meOf(session), { day: repeats.day, draft, from: repeats.from });

    if (!rule) {
      return code === 'limit' ? 'Você já tem muitas divisões mensais, então esta não vai se repetir. Para encerrar alguma: *divisões mensais*.' : 'Não consegui guardar a repetição.';
    }

    const next = shortDate(rule.next);

    return [
      repeats.from ? `Combinado ✅ *${draft.description}* todo mês, no dia ${rule.dia}. Nada foi enviado agora.` : `🔁 *${draft.description}* se repete todo mês, no dia ${rule.dia}.`,
      reminds ? `Em ${next} eu pergunto se já posso enviar a ${repeats.from ? 'primeira' : 'próxima'}.` : `A ${repeats.from ? 'primeira' : 'próxima'}, de ${next}, vai aparecer em *pendências* para você confirmar.`,
      'Para ver, mudar ou encerrar: *divisões mensais*',
    ].join(' ');
  }

  return { declared, execute, handleReply, preview, start };
}

module.exports = { createSplitService, splitIdOf };
