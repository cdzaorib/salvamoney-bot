'use strict';

const { addMonthsIso, computeCycle } = require('./card-cycle');
const { detectarCategoria } = require('./categories');
const { ESTADOS } = require('./charge-state');
const { firstName, formatCents, formatDateBr, fromCents, joinNames, normalizedCommand, plainValue } = require('./finance-utils');
const { normalizeNickname } = require('./friend-matcher');
const { takeWhen } = require('./relative-date');
const { parseSplitMessage, personReferences } = require('./split-parser');
const { sessionTag, userPath } = require('./user-data');

const ALREADY_SPLIT = /\b(?:dividi|dividimos|rachei|rachamos|cobrei|paguei|pagamos|gastei|gastamos|comprei|foi|deu)\b/i;
const METHOD_LABELS = {
  cartao: 'Cartão',
  debito: 'Débito',
  pix: 'Pix',
};

// Distribui centavos entre parcelas sem perder valor (parcelas iniciais recebem o resto).
function splitAcrossInstallments(cents, count) {
  const base = Math.floor(cents / count);
  const remainder = cents - base * count;

  return Array.from({ length: count }, (_, index) => base + (index < remainder ? 1 : 0));
}

// O id da ação pendente também identifica a divisão gravada.
function splitIdOf({ id }) {
  return String(id || '').replace(/[.#$[\]/]/g, '_');
}

// Quem dividiu a conta mas não está no app não recebe cobrança: a parte dessas pessoas fica com quem pagou.
function outsidersLine({ outsiders, outsidersCents }) {
  const who = outsiders === 1 ? 'Outra pessoa não está aqui: a parte dela' : `Outras ${outsiders} pessoas não estão aqui: a parte delas`;

  return `• ${who} (${formatCents(outsidersCents)}) fica com você`;
}

function paymentLabel(payment, cycle) {
  if (!payment?.tipo) {
    return 'não informado';
  }

  if (payment.tipo !== 'cartao') {
    return METHOD_LABELS[payment.tipo];
  }

  const name = payment.cardName ? `Cartão ${payment.cardName}` : 'Cartão (sem ciclo cadastrado)';

  return cycle
    ? `${name} · fecha ~${formatDateBr(cycle.fechamento)} · vence ${formatDateBr(cycle.vencimento)}`
    : name;
}

function createSplitService({
  cardService,
  categoryFor = async (session, description) => detectarCategoria(description),
  dateUtils,
  db,
  features = {},
  firebaseOps,
  friendService,
  notify,
  now = () => new Date(),
  obligationService,
  userData,
}) {
  const { ref, update } = firebaseOps;

  function today() {
    return dateUtils.todayIso(now());
  }

  async function cardsFor(tag) {
    return features.cards && cardService ? await cardService.listCards(tag) : [];
  }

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

  // Quem está falando não pagou a conta. Quem pagou é que registra, para a cobrança não sair ao contrário.
  async function askPayerToRegister(session, { apelido, description, others, shareCents, totalCents }) {
    const me = await userData.getContact(sessionTag(session));
    const name = me?.firstName && me.firstName !== 'Alguém' ? me.firstName : firstName(session.name);
    const what = description ? description.toLowerCase() : '';
    const command = `*dividir ${totalCents ? plainValue(fromCents(totalCents)) : '100'}${what ? ` de ${what}` : ''} com ${[name, ...others].join(' e ')}*`;
    const where = what ? `com ${what}` : 'no almoço';

    // Sem saber quantas pessoas eram ("dividiu com a gente"), a parte de cada um não é conta que o bot possa fazer:
    // as duas mensagens viram exemplos, e não um valor que parece certo.
    return [
      'Quem pagou a conta é quem registra a divisão.',
      !name ? `Peça para ${apelido} registrar a divisão por aqui.`
        : totalCents && shareCents ? `Peça para ${apelido} enviar: ${command}` : `Peça para ${apelido} enviar o valor e com quem dividiu. Exemplo: ${command}`,
      shareCents
        ? `Para anotar só a sua parte como gasto: *gastei ${plainValue(fromCents(shareCents))} ${where}*`
        : `Para anotar só a sua parte como gasto, envie o valor dela. Exemplo: *gastei 30 ${where}*`,
    ].join('\n');
  }

  async function start(session, text) {
    const tag = sessionTag(session);
    const friends = await friendService.activeFriends(tag);
    const cards = await cardsFor(tag);
    // "Dia 10" diz quando foi: não é o nome da compra nem a parte do amigo.
    const when = takeWhen(text, today());
    const parsed = await parse(session, when.rest, { cards, friends });

    if (!parsed) {
      return null;
    }

    if (parsed.paidBy) {
      return await askPayerToRegister(session, parsed.paidBy);
    }

    // "Dividi dia 28", dito no dia 25, é do mês passado. "Dividir dia 28" ainda não tem data: fica hoje.
    const date = when.date && (!when.ahead || ALREADY_SPLIT.test(text)) ? when.date : today();

    if (parsed.template) {
      return { message: parsed.error, template: `${parsed.template}${date === today() ? '' : ` dia ${formatDateBr(date).slice(0, 5)}`}` };
    }

    if (parsed.error || parsed.ambiguity) {
      return parsed.error || parsed.ambiguity;
    }

    const draft = {
      ...parsed.draft,
      date,
      installmentMode: parsed.draft.installments ? null : 'unica',
    };

    if (draft.installments && draft.payment.tipo && draft.payment.tipo !== 'cartao') {
      draft.installments = null;
      draft.installmentMode = 'unica';
    }

    if (draft.kind === 'charge') {
      draft.payment = { cardId: null, cardName: null, tipo: null };
      draft.installments = null;
      draft.installmentMode = 'unica';
    }

    // Cada parcela vira uma cobrança, e nenhuma pode sair zerada.
    const small = draft.installments ? draft.participants.find((person) => person.cents < draft.installments) : null;

    if (small) {
      return `O valor é pequeno demais para ${draft.installments} parcelas: a parte de ${small.apelido} (${formatCents(small.cents)}) daria menos de R$ 0,01 por parcela. Envie de novo sem parcelar ou com menos parcelas.`;
    }

    return await nextStep(session, draft);
  }

  async function nextStep(session, draft) {
    const tag = sessionTag(session);

    if (draft.kind === 'split' && !draft.payment.tipo) {
      const cards = await cardsFor(tag);
      const defaultCard = cards.find((card) => card.padrao);

      return {
        message: [
          `Como você pagou ${formatCents(draft.totalCents)}?`,
          '1. Pix',
          '2. Débito',
          `3. Cartão${defaultCard ? ` (padrão: ${defaultCard.apelido})` : ''}`,
          ...cards.filter((card) => !card.padrao).map((card, index) => `${index + 4}. Cartão ${card.apelido}`),
        ].join('\n'),
        pendingAction: { draft, step: 'metodo', tipo: 'split' },
      };
    }

    if (draft.kind === 'split' && draft.payment.tipo === 'cartao' && !draft.payment.cardId && !draft.payment.cardless) {
      const cards = await cardsFor(tag);

      if (!cards.length) {
        draft.payment.cardless = true;
      } else if (cards.length === 1) {
        draft.payment.cardId = cards[0].id;
        draft.payment.cardName = cards[0].apelido;
      } else {
        const defaultCard = cards.find((card) => card.padrao) || cards[0];

        return {
          message: [
            'Qual cartão?',
            ...cards.map((card, index) => `${index + 1}. ${card.apelido}${card.padrao ? ' (padrão)' : ''}`),
            '',
            `Atalho: responda "padrão" para usar o ${defaultCard.apelido}.`,
          ].join('\n'),
          pendingAction: { draft, step: 'cartao', tipo: 'split' },
        };
      }
    }

    if (draft.installments && !draft.installmentMode) {
      return {
        message: [
          `Compra parcelada em ${draft.installments}x. Como será o acerto com os amigos?`,
          '1. Por parcela (padrão) — cada fatura gera a cobrança da parcela',
          '2. Pelo total — uma cobrança única no primeiro fechamento',
        ].join('\n'),
        pendingAction: { draft, step: 'parcelamento', tipo: 'split' },
      };
    }

    return {
      message: await preview(session, draft),
      pendingAction: { draft, step: 'confirmar', tipo: 'split' },
    };
  }

  async function cardFor(tag, draft) {
    if (draft.payment?.tipo !== 'cartao' || !draft.payment.cardId) {
      return null;
    }

    return (await cardsFor(tag)).find((card) => card.id === draft.payment.cardId) || null;
  }

  async function preview(session, draft) {
    const tag = sessionTag(session);
    const card = await cardFor(tag, draft);
    const cycle = card ? computeCycle(card, draft.date, 0) : null;
    const installments = draft.installments && draft.installmentMode !== 'unica' ? draft.installments : 1;
    const lines = [];

    if (draft.kind === 'charge') {
      lines.push(
        `🧾 ${draft.description} — cobrança direta`,
        ...draft.participants.map((person) => `• ${person.apelido}: ${formatCents(person.cents)} a cobrar`),
        'Nada entra nos seus gastos: é só a cobrança.',
      );
    } else {
      const outsiders = draft.outsiders || 0;
      // O lançamento de quem pagou soma a parte dele e a de quem não está no app; aqui as duas aparecem separadas.
      const ownCents = draft.payerCents - (draft.outsidersCents || 0);
      const names = [
        draft.includePayer ? 'você' : null,
        ...draft.participants.map((person) => person.apelido),
        outsiders ? `mais ${outsiders} ${outsiders === 1 ? 'pessoa' : 'pessoas'}` : null,
      ].filter(Boolean);

      lines.push(
        `🧾 ${draft.description} — total ${formatCents(draft.totalCents)}${draft.date === today() ? '' : ` em ${formatDateBr(draft.date)}`}`,
        `👥 Quem divide: ${names.join(', ')}${draft.includePayer ? '' : ' (você só pagou)'}`,
        // Quem só pagou e não ficou com nada da conta não precisa de uma linha com R$ 0,00.
        ...(draft.includePayer || ownCents > 0
          ? [`• Você: ${formatCents(ownCents)}${draft.includePayer ? ' (sua parte)' : ' (arredondamento)'}`]
          : []),
        ...draft.participants.map((person) => `• ${person.apelido}: ${formatCents(person.cents)} a cobrar${person.mode === 'igual' ? '' : ` (${person.mode})`}`),
        ...(outsiders ? [outsidersLine(draft)] : []),
        `💳 Pagamento: ${paymentLabel(draft.payment, cycle)}`,
      );

      if (installments > 1) {
        lines.push(`📆 ${installments}x — acerto ${draft.installmentMode === 'total' ? 'pelo total' : 'por parcela'}`);
        draft.participants.forEach((person) => {
          const parts = draft.installmentMode === 'total' ? [person.cents] : splitAcrossInstallments(person.cents, installments);

          lines.push(draft.installmentMode === 'total'
            ? `  ${person.apelido}: ${formatCents(person.cents)} de uma vez`
            : `  ${person.apelido}: ${parts.length}x a partir de ${formatCents(parts[0])}`);
        });
      }

      lines.push(draft.payerCents > 0
        ? `📌 O seu gasto fica em ${formatCents(draft.payerCents)}${installments > 1 ? ` (${installments}x no seu cartão)` : ''}`
        : '📌 Nada entra nos seus gastos: você recebe tudo de volta.');

      if (draft.payment.cardless) {
        lines.push('Obs.: sem cartão cadastrado, a cobrança não espera a fatura fechar. Para cadastrar: *adicionar cartão Nubank fecha dia 21 vence dia 28*');
      }
    }

    const friends = joinNames(draft.participants.map((person) => person.apelido));

    lines.push('', draft.kind === 'charge'
      ? `Está certo? Responda *SIM* para eu cobrar ${friends}, ou *CANCELAR*.`
      : `Está certo? Responda *SIM* para eu registrar e avisar ${friends}, ou *CANCELAR*.`);

    return lines.join('\n');
  }

  async function handleReply(session, pending, { no, text, yes }) {
    const command = normalizedCommand(text);
    const draft = { ...pending.draft, payment: { ...(pending.draft.payment || {}) } };
    const tag = sessionTag(session);

    if (no) {
      return { clearPending: true, message: 'Tudo bem, cancelei. Nada foi registrado.' };
    }

    // "sim" numa etapa de escolha: pede a opção em vez de seguir outro fluxo.
    if (pending.step !== 'confirmar' && yes) {
      return {
        message: pending.step === 'parcelamento'
          ? 'Me diga *1* (por parcela) ou *2* (pelo total). Para desistir: *CANCELAR*.'
          : 'Me diga o número da opção, como *1* para Pix. Para desistir: *CANCELAR*.',
      };
    }

    if (pending.step === 'metodo') {
      const cards = await cardsFor(tag);
      const others = cards.filter((card) => !card.padrao);
      const byName = cards.find((card) => normalizeNickname(card.apelido) === normalizeNickname(command.replace(/^cartao\s+/, '')));
      const option = /^\d+$/.test(command) ? Number(command) : null;

      if (option === 1 || command === 'pix') {
        draft.payment = { tipo: 'pix' };
      } else if (option === 2 || /^debito$/.test(command)) {
        draft.payment = { tipo: 'debito' };
      } else if (option === 3 || /^(cartao|credito|cartao de credito)$/.test(command)) {
        draft.payment = { tipo: 'cartao' };
      } else if (option && option >= 4 && others[option - 4]) {
        draft.payment = { cardId: others[option - 4].id, cardName: others[option - 4].apelido, tipo: 'cartao' };
      } else if (byName) {
        draft.payment = { cardId: byName.id, cardName: byName.apelido, tipo: 'cartao' };
      } else if (command === 'padrao' && cards.find((card) => card.padrao)) {
        const defaultCard = cards.find((card) => card.padrao);

        draft.payment = { cardId: defaultCard.id, cardName: defaultCard.apelido, tipo: 'cartao' };
      } else {
        return null;
      }

      if (draft.payment.tipo !== 'cartao') {
        draft.installments = null;
        draft.installmentMode = 'unica';
      }

      return await nextStep(session, draft);
    }

    if (pending.step === 'cartao') {
      const cards = await cardsFor(tag);
      const option = /^\d+$/.test(command) ? Number(command) : null;
      const selected = command === 'padrao'
        ? cards.find((card) => card.padrao) || cards[0]
        : option ? cards[option - 1] : cards.find((card) => normalizeNickname(card.apelido) === normalizeNickname(command));

      if (!selected) {
        return null;
      }

      draft.payment = { cardId: selected.id, cardName: selected.apelido, tipo: 'cartao' };

      return await nextStep(session, draft);
    }

    if (pending.step === 'parcelamento') {
      if (['1', 'por parcela', 'parcela', 'padrao'].includes(command)) {
        draft.installmentMode = 'parcela';
      } else if (['2', 'pelo total', 'total', 'no total'].includes(command)) {
        draft.installmentMode = 'total';
      } else {
        return null;
      }

      return await nextStep(session, draft);
    }

    if (pending.step === 'confirmar') {
      return yes ? { execute: true } : null;
    }

    return null;
  }

  // Grava tudo em uma única atualização multipath: gastos de quem pagou,
  // cópias das cobranças nos dois usuários, gastos vinculados e o registro da divisão.
  async function execute(session, pending) {
    const tag = sessionTag(session);
    const { draft } = pending;
    const splitId = splitIdOf(pending) || `div_${now().getTime().toString(36)}`;
    const friends = await friendService.activeFriends(tag);
    const inactive = draft.participants.filter((person) => !friends.some((friend) => friend.tag === person.tag));

    if (inactive.length) {
      return `A amizade com ${inactive.map((person) => person.apelido).join(', ')} não está mais ativa. Nada foi gravado.`;
    }

    const card = await cardFor(tag, draft);
    const count = draft.installments && draft.installmentMode !== 'unica' ? draft.installments : 1;
    const creditor = await userData.getContact(tag);
    const multipath = {};
    const chargeIds = [];
    const expenseIds = [];
    const timestamp = now().toISOString();
    const phone = String(session.phone || creditor?.phone || '').replace(/\D/g, '');

    if (draft.kind === 'split' && draft.payerCents > 0) {
      const category = await categoryFor(session, draft.description);
      const payerParts = splitAcrossInstallments(draft.payerCents, count);
      const grossParts = splitAcrossInstallments(draft.totalCents, count);

      payerParts.forEach((cents, index) => {
        const date = addMonthsIso(draft.date, index);
        const monthKey = dateUtils.monthKey(new Date(`${date}T12:00:00.000Z`));
        const expenseId = `${splitId}_p${index + 1}`;
        const expense = {
          cat: category || 'Outros',
          compartilhado: true,
          createdAt: timestamp,
          date,
          desc: count > 1 ? `${draft.description} (${index + 1}/${count}x)` : draft.description,
          divisaoId: splitId,
          meioPagamento: draft.payment.tipo,
          origem: 'divisao',
          user: tag,
          value: fromCents(cents),
          valorBruto: fromCents(grossParts[index]),
          viaBot: true,
          ...(draft.payment.cardId ? { cartaoId: draft.payment.cardId } : {}),
          ...(count > 1 ? { parcelaId: splitId, parcelaNum: index + 1, parcelaTotal: count } : {}),
        };

        multipath[`${userPath(tag)}/gastos/${monthKey}/${expenseId}`] = expense;

        if (phone) {
          multipath[`transactionsByUser/${phone}/${monthKey}/${expenseId}`] = {
            ...expense,
            legacyExpenseId: expenseId,
            legacyGroup: 'SALVAMONEY',
            legacyUser: tag,
            migrated: false,
            sourcePath: `${userPath(tag)}/gastos/${monthKey}/${expenseId}`,
          };
        }

        expenseIds.push(expenseId);
      });
    }

    for (const person of draft.participants) {
      const debtor = await userData.getContact(person.tag);
      const perCharge = draft.installmentMode === 'parcela' && count > 1
        ? splitAcrossInstallments(person.cents, count)
        : [person.cents];

      perCharge.forEach((cents, index) => {
        const cycle = card ? computeCycle(card, draft.date, index) : null;
        const id = `${splitId}_${person.tag}_${index + 1}`;
        const charge = obligationService.buildCharge({
          cardId: card?.id || null,
          cents,
          creditor: { firstName: creditor?.firstName || 'Alguém', tag },
          data: draft.date,
          debtor: { firstName: debtor?.firstName || person.apelido, tag: person.tag },
          descricao: draft.description,
          divisaoId: draft.kind === 'split' ? splitId : null,
          estado: cycle ? ESTADOS.AGUARDANDO_FECHAMENTO : ESTADOS.AGUARDANDO_ACEITE,
          fechamentoPrevisto: cycle?.fechamento || null,
          grupoParcelasId: perCharge.length > 1 ? splitId : null,
          id,
          meioPagamento: draft.payment?.tipo || null,
          parcelaNum: perCharge.length > 1 ? index + 1 : null,
          parcelaTotal: perCharge.length > 1 ? perCharge.length : null,
          valorTotal: draft.totalCents !== null ? fromCents(draft.totalCents) : null,
          vencimento: cycle?.vencimento || null,
        });

        obligationService.addChargeCreation(multipath, charge);
        chargeIds.push(id);
      });
    }

    if (draft.kind === 'split') {
      multipath[`${userPath(tag)}/divisoes/${splitId}`] = {
        cartaoId: card?.id || null,
        cobrancaIds: chargeIds,
        criadoEm: timestamp,
        data: draft.date,
        descricao: draft.description,
        gastoIds: expenseIds,
        meioPagamento: draft.payment.tipo,
        modoParcelamento: count > 1 ? draft.installmentMode : null,
        parcelas: count,
        participantes: Object.fromEntries(draft.participants.map((person) => [person.tag, fromCents(person.cents)])),
        pagadorParticipa: draft.includePayer,
        valorLiquidoPagador: fromCents(draft.payerCents),
        valorTotal: fromCents(draft.totalCents),
      };
    }

    await update(ref(db), multipath);

    // Quem recebeu o aviso, para a resposta só dizer "já avisei" quando a mensagem saiu mesmo.
    const told = [];

    for (const person of draft.participants) {
      const first = chargeIds.find((id) => id.startsWith(`${splitId}_${person.tag}_`));
      const charge = first ? {
        cartaoId: card?.id || null,
        descricao: draft.description,
        id: first,
        nomeOrigem: creditor?.firstName,
        tagDestino: person.tag,
        tagOrigem: tag,
        valorCobrado: fromCents(draft.installmentMode === 'parcela' && count > 1
          ? splitAcrossInstallments(person.cents, count)[0]
          : person.cents),
        valorPago: 0,
        ...(draft.installmentMode === 'parcela' && count > 1 ? { parcelaNum: 1, parcelaTotal: count } : {}),
      } : null;

      if (charge) {
        const cycle = card ? computeCycle(card, draft.date, 0) : null;
        const index = cycle ? null : await obligationService.indexFor(person.tag, first);

        const who = `*${creditor?.firstName || 'Um amigo'}*`;
        const sent = await obligationService.debtorNotice(charge, draft.kind === 'charge' ? `🧾 ${who} te enviou uma cobrança.` : `🧾 ${who} dividiu uma conta com você.`, [
          draft.kind === 'split' && draft.totalCents !== null ? `A conta toda deu ${formatCents(draft.totalCents)}.` : '',
          count > 1 && draft.installmentMode === 'parcela'
            ? `Foi parcelado em ${count}x: ${cycle ? 'chega uma cobrança a cada fatura' : `são ${count} cobranças, uma de cada parcela`}.`
            : '',
          cycle ? `Foi no cartão: dá para pagar quando a fatura fechar, por volta de ${formatDateBr(cycle.fechamento)}. Vence em ${formatDateBr(cycle.vencimento)}.` : '',
          index ? `Está certo? *aceitar cobrança ${index}*. Não reconhece? *recusar cobrança ${index}*.` : '',
        ]).catch(() => false);

        if (sent) {
          told.push(person.apelido);
        }
      }
    }

    const untold = draft.participants.map((person) => person.apelido).filter((name) => !told.includes(name));
    const notice = [
      told.length ? `Já avisei ${joinNames(told)}.` : '',
      untold.length ? `Não consegui avisar ${joinNames(untold)} por aqui: vale mandar uma mensagem.` : '',
    ].filter(Boolean).join(' ');

    if (draft.kind === 'charge') {
      return `Cobrança criada ✅ ${draft.participants.map((person) => `${person.apelido}: ${formatCents(person.cents)}`).join(' · ')}. ${notice}\nPara acompanhar: *cobranças*`;
    }

    const toReceive = formatCents(draft.participants.reduce((sum, person) => sum + person.cents, 0));

    return [
      `Divisão registrada ✅ ${draft.description} — ${formatCents(draft.totalCents)}`,
      draft.payerCents > 0
        ? `O seu gasto ficou em ${formatCents(draft.payerCents)}, e você tem ${toReceive} a receber.`
        : `Nada entrou nos seus gastos, e você tem ${toReceive} a receber.`,
      `${notice} Para acompanhar: *cobranças*`,
    ].join('\n');
  }

  return {
    execute,
    handleReply,
    preview,
    start,
  };
}

module.exports = {
  createSplitService,
  splitAcrossInstallments,
  splitIdOf,
};
