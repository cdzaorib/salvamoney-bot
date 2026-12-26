'use strict';

const { addMonthsIso, computeCycle, validDay } = require('./card-cycle');
const { readCardTalk } = require('./card-talk');
const { formatDateBr, normalizedCommand } = require('./finance-utils');
const { normalizeNickname } = require('./friend-matcher');
const { DAY_SLOT } = require('./missing-piece');
const { titleCase } = require('./text-utils');
const { sessionTag, userPath } = require('./user-data');

const MAX_CARDS = 10;
// Criado sozinho a partir do vencimento do perfil, antes de a pessoa dizer o nome do cartão.
const UNNAMED_CARD = 'Cartão principal';
const SENSITIVE_CARD_PATTERN = /\b(cvv|cvc|codigo de seguranca|validade|vencimento do plastico)\b/;

// Só guardamos apelido, dia estimado de fechamento, dia de vencimento e o
// indicador de cartão padrão. Número, validade e CVV nunca são armazenados.
function hasSensitiveCardData(text) {
  const digits = String(text || '').replace(/[\s.-]/g, '');

  return /\d{12,}/.test(digits) || SENSITIVE_CARD_PATTERN.test(normalizedCommand(text)) ||
    /\b\d{2}\/\d{2,4}\b/.test(String(text || ''));
}

function extractDay(command, words) {
  const match = command.match(new RegExp(`\\b(?:${words})(?:\\s+(?:no\\s+)?(?:dia|em))?\\s+(\\d{1,2})\\b`));

  return match ? validDay(Number(match[1])) : null;
}

function cleanCardName(raw) {
  return String(raw || '')
    .replace(/\b(fecha|fechamento|vence|vencimento|dia|no|em|e|com|todo|mes)\b.*$/i, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20);
}

function parseCardCommand(text) {
  const original = String(text || '').trim();
  const command = normalizedCommand(original);
  let match = command.match(/^(?:adicionar|cadastrar|novo|nova|criar|registrar)\s+(?:(?:um|o|meu)\s+)?cartao(?:\s+de\s+credito)?(?:\s+(.+))?$/);

  if (match) {
    const [, details = ''] = match;

    return {
      action: 'add',
      closingDay: extractDay(details, 'fecha|fechamento|fecha a fatura'),
      dueDay: extractDay(details, 'vence|vencimento'),
      name: titleCase(cleanCardName(details)),
      sensitive: hasSensitiveCardData(original),
    };
  }

  if (/^(meus cartoes|cartoes|listar cartoes|ver cartoes|meus cartoes de credito)$/.test(command)) {
    return { action: 'list' };
  }

  match = command.match(/^(?:definir\s+)?cartao\s+padrao\s+(?:o\s+)?(.+)$/) ||
    command.match(/^(?:definir|usar)\s+(?:o\s+)?(?:cartao\s+)?(.+?)\s+como\s+(?:cartao\s+)?padrao$/);

  if (match) {
    return { action: 'default', name: match[1] };
  }

  match = command.match(/^(?:remover|excluir|apagar)\s+cartao\s+(.+)$/);

  if (match) {
    return { action: 'remove', name: match[1] };
  }

  return null;
}

// "Nubank" acha o "Nubank Ultravioleta", se for o único com esse nome.
function matchCard(cards, name, { exactly = false } = {}) {
  const wanted = normalizeNickname(name).replace(/^cartao\s+/, '');
  const exact = cards.find((card) => normalizeNickname(card.apelido) === wanted);
  const words = wanted.split(' ').filter((word) => !['banco', 'bank'].includes(word));
  const similar = words.length && !exactly ? cards.filter(({ apelido }) => {
    const nickname = normalizeNickname(apelido).split(' ');

    return words.every((word) => nickname.includes(word)) || nickname.every((word) => words.includes(word));
  }) : [];

  return exact || (similar.length === 1 ? similar[0] : null);
}

// Qual cartão a frase cita. O primeiro nome que a pessoa diz é o do cartão criado só com o vencimento.
function cardInTalk(cards, { dueDay, label, name, saysCard }) {
  const [first] = cards;
  const found = name ? matchCard(cards, name) : cards.length === 1 && first;
  const isFirstName = !found && Boolean(name) && saysCard && cards.length === 1 && first.apelido === UNNAMED_CARD &&
    (!dueDay || dueDay === first.diaVencimento);

  return { card: found || (isFirstName ? first : null), rename: isFirstName ? label : null };
}

// Sem o fechamento, ele costuma ser uns sete dias antes do vencimento.
function cardRecord({ closingDay, dueDay, isDefault, name }, now) {
  return {
    apelido: name,
    atualizadoEm: now.toISOString(),
    diaFechamento: closingDay || (((dueDay - 7 - 1 + 31) % 31) + 1),
    diaVencimento: dueDay,
    padrao: isDefault,
  };
}

function cardLine(card, index) {
  return `${index + 1}. ${card.apelido}${card.padrao ? ' (padrão)' : ''} — fecha ~dia ${card.diaFechamento}, vence dia ${card.diaVencimento}`;
}

function createCardService({
  dateUtils,
  db,
  firebaseOps,
  idGenerator = () => `card_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
  now = () => new Date(),
  onCardClosed = async () => ({ closed: 0 }),
  remember = async () => {},
  userData,
}) {
  const { ref, update } = firebaseOps;

  // `changes` usa caminhos dentro do usuário. O que havia antes fica guardado para "desfazer".
  async function change(session, changes, { canUndo = true } = {}) {
    const root = userPath(sessionTag(session));

    await remember(session, canUndo ? Object.keys(changes) : []);
    await update(ref(db), Object.fromEntries(Object.entries(changes).map(([path, value]) => [`${root}/${path}`, value])));
  }

  async function listCards(tag) {
    const cards = (await userData.readChild(tag, 'cartoes')) || {};

    return Object.entries(cards)
      .filter(([, card]) => card && card.apelido)
      .map(([id, card]) => ({ id, ...card }))
      .sort((a, b) => Number(Boolean(b.padrao)) - Number(Boolean(a.padrao)) || a.apelido.localeCompare(b.apelido));
  }

  async function findCard(tag, name) {
    return matchCard(await listCards(tag), name);
  }

  async function addCard(session, command) {
    const tag = sessionTag(session);

    if (command.sensitive) {
      return '🔒 Não guardo número do cartão, validade ou CVV. Envie só um apelido e os dias. Exemplo: adicionar cartão Nubank fecha dia 3 vence dia 10';
    }

    if (!command.name || command.name.length < 2) {
      return 'Qual é o nome do cartão, e que dia ele vence? Responda assim: *Nubank vence dia 10*.';
    }

    if (!command.dueDay) {
      return {
        message: `Que dia vence a fatura do *${command.name}*? Responda só o dia, como *10*.`,
        template: `adicionar cartão ${command.name}${command.closingDay ? ` fecha dia ${command.closingDay}` : ''} vence dia ${DAY_SLOT}`,
      };
    }

    const cards = await listCards(tag);

    if (cards.some((card) => normalizeNickname(card.apelido) === normalizeNickname(command.name))) {
      return `Você já tem um cartão chamado ${command.name}. Use outro apelido ou corrija os dias com: ${command.name} vence dia 10`;
    }

    if (cards.length >= MAX_CARDS) {
      return `Você já tem ${MAX_CARDS} cartões cadastrados. Remova um antes de adicionar outro.`;
    }

    const isDefault = cards.length === 0;
    const isUnnamed = command.name === UNNAMED_CARD;
    const card = cardRecord({ ...command, isDefault }, now());

    await change(session, { [`cartoes/${idGenerator()}`]: card });

    return [
      `Cartão ${isUnnamed ? '' : `${command.name} `}cadastrado ✅${isDefault && !isUnnamed ? ' (padrão)' : ''}`,
      `Fechamento estimado: dia ${card.diaFechamento}${command.closingDay ? '' : ' (estimei 7 dias antes do vencimento)'} · Vencimento: dia ${command.dueDay}`,
      isUnnamed
        ? `Para dar um nome a ele: *Nubank vence dia ${command.dueDay}*`
        : `Quando a fatura fechar, você pode corrigir: minha fatura ${command.name} fechou hoje`,
    ].join('\n');
  }

  async function setDefault(session, name) {
    const tag = sessionTag(session);
    const card = await findCard(tag, name);

    if (!card) {
      return `Não encontrei o cartão "${name}". Veja seus cartões: meus cartões`;
    }

    await change(session, {
      ...Object.fromEntries((await listCards(tag)).map(({ id }) => [`cartoes/${id}/padrao`, id === card.id])),
      [`cartoes/${card.id}/atualizadoEm`]: now().toISOString(),
    });

    return `${card.apelido} agora é seu cartão padrão ✅`;
  }

  async function removeCard(session, name) {
    const tag = sessionTag(session);
    const card = await findCard(tag, name);

    if (!card) {
      return `Não encontrei o cartão "${name}".`;
    }

    const remaining = (await listCards(tag)).filter((item) => item.id !== card.id);
    await change(session, {
      [`cartoes/${card.id}`]: null,
      [`faturasInformadas/${card.id}`]: null,
      ...(card.padrao && remaining.length ? { [`cartoes/${remaining[0].id}/padrao`]: true } : {}),
    });

    return `Cartão ${card.apelido} removido. Divisões e cobranças já registradas continuam com as datas calculadas.`;
  }

  async function closed(session, card, date) {
    const closingIso = date || dateUtils.todayIso(now());
    const day = Number(closingIso.slice(8, 10));

    const result = await onCardClosed(session, { ...card, diaFechamento: day }, closingIso);

    // As cobranças que ficaram disponíveis já foram avisadas aos amigos.
    await updateCard(session, card, { diaFechamento: day }, { canUndo: !result?.closed });

    const dayBefore = new Date(`${closingIso}T12:00:00Z`);

    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);

    const cycle = computeCycle({ ...card, diaFechamento: day }, dayBefore.toISOString().slice(0, 10));

    return [
      `Fechamento do ${card.apelido} corrigido para dia ${day} ✅`,
      cycle ? `Vencimento desta fatura: ${formatDateBr(cycle.vencimento)}` : '',
      result?.closed
        ? `${result.closed} cobrança(s) ligada(s) a esse cartão agora estão disponíveis para pagamento.`
        : 'Nenhuma cobrança aguardava esse fechamento.',
      date ? '' : `Se foi em outro dia: *${card.apelido} fechou dia ${day > 1 ? day - 1 : 28}*.`,
    ].filter(Boolean).join('\n');
  }

  async function updateCard(session, card, fields, options) {
    await change(session, Object.fromEntries(Object.entries({ ...fields, atualizadoEm: now().toISOString() })
      .map(([field, value]) => [`cartoes/${card.id}/${field}`, value])), options);
  }

  async function updateDays(session, card, { closingDay, dueDay, rename }) {
    await updateCard(session, card, {
      ...(rename ? { apelido: rename } : {}),
      ...(closingDay ? { diaFechamento: closingDay } : {}),
      ...(dueDay ? { diaVencimento: dueDay } : {}),
    });

    const name = rename || card.apelido;

    if (closingDay && dueDay) {
      return `*${name}* fecha perto do dia ${closingDay} e vence dia ${dueDay} ✅`;
    }

    return `${name}: ${dueDay ? 'vencimento' : 'fechamento estimado'} agora é dia ${dueDay || closingDay} ✅`;
  }

  // Responde com a data da próxima fatura, e não só com o dia: é o que a pessoa quer saber.
  function describeCard(card, { wantsBestDay }) {
    const today = dateUtils.todayIso(now());
    const open = computeCycle(card, today);
    const closing = computeCycle(card, addMonthsIso(today, -1));

    if (!open) {
      return `*${card.apelido}*: ainda não sei os dias. Me conte: *${card.apelido} fecha dia 3 e vence dia 10*.`;
    }

    return wantsBestDay
      ? `🛒 No *${card.apelido}*, compre a partir do dia ${card.diaFechamento}: a compra entra na fatura seguinte. Hoje ela entra na que vence em ${formatDateBr(open.vencimento)}.`
      : [
        `💳 *${card.apelido}* fecha perto do dia ${card.diaFechamento} e vence dia ${card.diaVencimento}.`,
        ...(closing.vencimento >= today ? [`A fatura fechada vence em ${formatDateBr(closing.vencimento)}.`] : []),
        `O que você comprar hoje entra na que vence em ${formatDateBr(open.vencimento)}.`,
      ].join('\n');
  }

  async function closedByTalk(session, said, { card, cards, name }) {
    if (card) {
      return await closed(session, card, said.closed.date);
    }

    const day = Number((said.closed.date || dateUtils.todayIso(now())).slice(8));

    return cards.length && !name
      ? `De qual cartão? Por exemplo: *${cards[0].apelido} fechou ${said.closed.date ? `dia ${day}` : 'hoje'}*.`
      : `Para eu saber em qual fatura cada compra entra, me conte os dias: *${name || 'Nubank'} fecha dia ${day} e vence dia ${(day + 6) % 31 + 1}*.`;
  }

  // "Nubank fecha dia 10 e vence dia 17", "que dia fecha o nubank?", "minha fatura fechou hoje".
  async function talk(session, text) {
    const said = readCardTalk(text, dateUtils.todayIso(now()));
    const hasDays = said?.closingDay || said?.dueDay;

    if (!said || said.amount !== null || (said.isQuestion && !said.asksDays) || !(hasDays || said.closed || said.asksDays)) {
      return null;
    }

    const cards = await listCards(sessionTag(session));
    const { card, rename } = cardInTalk(cards, said);
    const name = said.label;

    // Uma loja também "fecha" e uma conta também "vence".
    if (!card && !said.saysCard && !(said.closingDay && said.dueDay)) {
      return null;
    }

    if (said.asksDays) {
      if (card || (!name && cards.length)) {
        return (card ? [card] : cards).map((item) => describeCard(item, said)).join('\n\n');
      }

      return name ? `Ainda não sei os dias do *${name}*. Me conte assim: *${name} fecha dia 3 e vence dia 10*.` : null;
    }

    if (said.closed) {
      return await closedByTalk(session, said, { card, cards, name });
    }

    if (!said.isValid) {
      return 'Informe um dia entre 1 e 31.';
    }

    if (card) {
      return await updateDays(session, card, { ...said, rename });
    }

    if (!name && cards.length) {
      return `De qual cartão? Por exemplo: *${cards[0].apelido} ${said.closingDay ? `fecha dia ${said.closingDay}` : `vence dia ${said.dueDay}`}*.`;
    }

    if (said.dueDay && (name || said.closingDay)) {
      return await addCard(session, { ...said, name: name || UNNAMED_CARD });
    }

    // Sem cartão cadastrado e sem o nome, o vencimento continua indo para o perfil financeiro.
    return said.dueDay ? null : `Para eu saber em qual fatura cada compra entra, falta o vencimento. Me conte: *${name || 'Nubank'} fecha dia ${said.closingDay} e vence dia ${(said.closingDay + 6) % 31 + 1}*.`;
  }

  async function process(session, text) {
    const command = parseCardCommand(text);

    if (!command) {
      return await talk(session, text);
    }

    if (command.action === 'add') {
      return await addCard(session, command);
    }

    if (command.action === 'list') {
      const cards = await listCards(sessionTag(session));

      return cards.length
        ? ['💳 Seus cartões:', ...cards.map(cardLine), '', 'Fechamento é estimado; corrija com: minha fatura NOME fechou hoje'].join('\n')
        : 'Você ainda não tem cartões. Exemplo: adicionar cartão Nubank fecha dia 3 vence dia 10';
    }

    if (command.action === 'default') {
      return await setDefault(session, command.name);
    }

    return await removeCard(session, command.name);
  }

  return {
    findCard,
    listCards,
    process,
  };
}

module.exports = {
  UNNAMED_CARD,
  cardInTalk,
  cardRecord,
  createCardService,
  hasSensitiveCardData,
  matchCard,
};
