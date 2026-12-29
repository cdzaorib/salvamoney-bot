'use strict';

const { detectarCategoria } = require('./categories');
const { addMonthsIso, computeCycle, isoFrom, parseIso } = require('./card-cycle');
const { chargeTitle, createChargeNumbers, shareByWeight, shareOut } = require('./charge-list');
const {
  ESTADOS,
  FINAL_STATES,
  baseEstado,
  canTransition,
  estadoDe,
  isOpen,
  isPayable,
  label,
  legacyStatusFor,
  saldoCents,
  storedEstado,
  valorCobradoCents,
  valorPagoCents,
} = require('./charge-state');
const {
  firstName,
  formatCents,
  formatDateBr,
  fromCents,
  normalizedCommand,
  parsePositiveMoney,
  toCents,
} = require('./finance-utils');
const { normalizeNickname } = require('./friend-matcher');
const { hasOpenQuestion, sessionTag, userPath } = require('./user-data');

const REMINDER_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MONEY = '(?:r\\$\\s*)?\\d{1,3}(?:\\.\\d{3})*(?:,\\d{1,2})?|(?:r\\$\\s*)?\\d+(?:[.,]\\d{1,2})?';

function sentPath(tag, id) {
  return `${userPath(tag)}/cobrancasEnviadas/${id}`;
}

function receivedPath(tag, id) {
  return `${userPath(tag)}/cobrancasRecebidas/${id}`;
}

function chargeExpenseId(chargeId) {
  return `cob_${String(chargeId || '').replace(/[.#$[\]/]/g, '_')}`;
}

// ─── PARSER ───────────────────────────────────────────────
function parseIndex(command) {
  const match = command.match(/\b(?:cobranca|#)\s*(\d{1,3})\b/) || command.match(/#(\d{1,3})\b/);

  return match ? Number(match[1]) : null;
}

function parseAmount(command) {
  const cleaned = command.replace(/\b(?:cobranca|#)\s*\d{1,3}\b/g, ' ');
  const match = cleaned.match(new RegExp(`(?:^|\\s)(r\\$\\s*\\d[\\d.,]*|\\d[\\d.,]*\\s*(?:reais|real)|\\d+,\\d{1,2}|\\d+\\.\\d{1,2})(?=\\s|$)`));

  if (!match) {
    return null;
  }

  return parsePositiveMoney(match[1].replace(/\s*(reais|real)$/, ''));
}

function parseReason(original) {
  const match = String(original || '').match(/\b(?:motivo|porque|pois)\s*:?\s*(.+)$/i);

  return match ? match[1].trim().slice(0, 140) : '';
}

function parsePaymentForms(command, { bareVerbs, connectors, friendVerbs }) {
  let match = command.match(new RegExp(`^${bareVerbs}(?:\\s+(?:a\\s+)?cobranca)?$`));

  if (match) {
    return { amount: null, index: null, name: null };
  }

  match = command.match(new RegExp(`^${bareVerbs}\\s+(?:a\\s+)?(cobranca\\s+|#)?(\\d{1,3})$`));

  if (match) {
    // "recebi 2" (legado) indica o número da cobrança; se não existir, vira valor.
    return { ambiguousNumber: !match[1], amount: null, index: Number(match[2]), name: null };
  }

  match = command.match(new RegExp(`^${bareVerbs}\\s+(${MONEY})(?:\\s+reais)?(?:\\s+(?:da|na|de)\\s+cobranca\\s+(\\d{1,3}))?$`));

  if (match && /r\$|[.,]\d{1,2}$|reais/.test(match[0]) || (match && match[2])) {
    return { amount: parsePositiveMoney(match[1]), index: match[2] ? Number(match[2]) : null, name: null };
  }

  match = command.match(new RegExp(`^${friendVerbs}(?:\\s+(${MONEY})(?:\\s+reais)?)?\\s+${connectors}\\s+(.+)$`));

  if (match && !/\d/.test(match[2])) {
    return { amount: match[1] ? parsePositiveMoney(match[1]) : null, index: null, name: match[2] };
  }

  return null;
}

function parseObligationCommand(text) {
  const original = String(text || '').trim();
  const command = normalizedCommand(original);
  let match;

  if (/^(cobrancas|minhas cobrancas|pendencias|minhas pendencias|a receber|a pagar|valores a receber|valores a pagar|o que tenho a receber|o que tenho a pagar|quem me deve|quanto me devem|quanto eu devo)$/.test(command)) {
    return { action: 'list' };
  }

  if (/^cobrancas recebidas$/.test(command)) {
    return { action: 'list', role: 'devedor' };
  }

  if (/^cobrancas enviadas$/.test(command)) {
    return { action: 'list', role: 'credor' };
  }

  // Comando antigo "marcar cobrança N como paga": segue o fluxo de confirmação.
  match = command.match(/^marcar\s+(?:a\s+)?cobranca\s+(\d{1,3})\s+como\s+paga$/) ||
    command.match(/^marcar\s+como\s+paga\s+(\d{1,3})$/);

  if (match) {
    return { action: 'mark_paid_auto', index: Number(match[1]) };
  }

  match = command.match(/^(?:cobrancas|extrato|pendencias|historico)\s+com\s+(?:o\s+|a\s+)?(.+)$/);

  if (match) {
    return { action: 'list_with', name: match[1] };
  }

  match = command.match(/^(?:cobrar novamente|lembrar|cobrar de novo|reenviar lembrete)\s+(?:o\s+|a\s+|para\s+)?(.+)$/);

  if (match) {
    const index = parseIndex(match[1]);

    // "Lembrar Carlos" também pode ser um pedido sobre uma conta: sem cobrança aberta para ele, a frase segue adiante.
    return { action: 'remind', index, name: index ? null : match[1], ...(!index && /^lembrar\b/.test(command) ? { soft: true } : {}) };
  }

  // "Cobrar o Carlos de novo" e "cobrar Carlos", sem valor: havendo cobrança aberta para ele, é o lembrete dela.
  match = command.match(/^cobrar\s+(?:o\s+|a\s+)?(\D+?)(?:\s+(?:de novo|novamente|outra vez|mais uma vez))?$/);

  if (match) {
    return { action: 'remind', index: null, name: match[1], soft: true };
  }

  if (/^silenciar\s+lembretes?\b/.test(command)) {
    return { action: 'silence', index: parseIndex(command), value: true };
  }

  if (/^(reativar|ativar)\s+lembretes?\b/.test(command)) {
    return { action: 'silence', index: parseIndex(command), value: false };
  }

  if (/^(nao recebi|ainda nao recebi)\b/.test(command)) {
    return { action: 'deny_receipt', index: parseIndex(command) };
  }

  match = command.match(/^(aprovar|aceitar)\s+(?:a\s+)?sugestao(?:\s+(?:da\s+)?(?:cobranca\s+)?(\d{1,3}))?$/);

  if (match) {
    return { action: 'approve_suggestion', index: match[2] ? Number(match[2]) : null };
  }

  match = command.match(/^manter\s+(?:a\s+)?cobranca\s+(\d{1,3})$/);

  if (match) {
    return { action: 'keep', index: Number(match[1]) };
  }

  // "Aceitar 1" e "aceitar cobrança": sem o número, vale a cobrança que estiver esperando resposta.
  match = command.match(/^aceitar(?:\s+(?:a\s+)?(cobranca))?(?:\s+(\d{1,3}))?$/);

  if (match && (match[1] || match[2])) {
    return { action: 'accept', index: match[2] ? Number(match[2]) : null };
  }

  match = command.match(/^recusar(?:\s+(?:a\s+)?(cobranca))?(?:\s+(\d{1,3})\b|(?=$|\s+(?:motivo|porque|pois)\b))/);

  if (match && (match[1] || match[2])) {
    return { action: 'refuse', index: match[2] ? Number(match[2]) : null, reason: parseReason(original) };
  }

  // Respostas do jeito que a pessoa fala, sem o número (`natural`): só valem quando dá para saber de qual
  // cobrança ela fala. Em qualquer outro caso a frase segue para o resto do bot.
  if (/^(?:(?:ok|sim|ta bom|tudo bem)[, ]+)?(?:eu )?aceito(?: sim)?$|^aceitar$/.test(command)) {
    return { action: 'accept', index: null, natural: true };
  }

  if (/^(?:(?:eu )?(?:recuso|nao aceito)|recusar)(?=$|\s+(?:motivo|porque|pois)\b)/.test(command)) {
    return { action: 'refuse', index: null, natural: true, reason: parseReason(original) };
  }

  // "Contesto, era 50" é o mesmo pedido de "contestar valor 50". Sem cobrança para contestar, segue adiante (`soft`).
  match = command.match(/^contest(ar|o)\b,?(?:\s+(?:a\s+)?cobranca\s+(\d{1,3}))?/);

  if (match) {
    const suggested = command.match(new RegExp(`\\b(?:valor|sugiro|sugestao|seria|era)\\s*(?:de\\s*)?(${MONEY})`));

    return {
      action: 'contest',
      index: match[2] ? Number(match[2]) : null,
      reason: parseReason(original),
      suggested: suggested ? parsePositiveMoney(suggested[1]) : null,
      ...(match[1] === 'o' ? { soft: true } : {}),
    };
  }

  // Cancelar, apagar ou excluir a cobrança: pelo número, pelo nome dela ou pelo nome do amigo.
  match = command.match(/^(?:cancelar|apagar|excluir|remover)\s+(?:a\s+)?cobranca(?:\s+(.+))?$/);

  if (match) {
    const byNumber = /^\d{1,3}$/.test(match[1] || '');

    return { about: byNumber ? '' : (match[1] || '').trim(), action: 'cancel', index: byNumber ? Number(match[1]) : null };
  }

  // Devedor informa pagamento (formas explícitas para não confundir com gastos).
  const payment = parsePaymentForms(command, {
    friendVerbs: '(?:ja\\s+)?(?:paguei|fiz o pix|mandei o pix|mandei|transferi)',
    bareVerbs: '(?:ja\\s+)?(?:paguei|fiz o pix|mandei o pix|transferi)',
    connectors: '(?:pro|pra|para o|para a|para|ao|a|o)',
  });

  if (payment) {
    return { action: 'inform_payment', ...payment, raw: original };
  }

  // Credor confirma recebimento. "Recebi o pagamento da cobrança 1" é o mesmo que "recebi cobrança 1".
  const receipt = parsePaymentForms(command.replace(/^((?:ja\s+)?recebi)\s+o\s+pagamento(?=$|\s)/, '$1').replace(/^((?:ja\s+)?recebi)\s+da\s+cobranca\b/, '$1 cobranca'), {
    friendVerbs: '(?:ja\\s+)?recebi',
    bareVerbs: '(?:ja\\s+)?recebi',
    connectors: '(?:do|da|de)',
  });

  if (receipt) {
    return { action: 'confirm_receipt', ...receipt, raw: original };
  }

  match = command.match(new RegExp(`^(.+?)\\s+(?:ja\\s+)?me\\s+(?:pagou|pagaram|transferiu|mandou|fez o pix)(?:\\s+(${MONEY})(?:\\s+reais)?)?$`));

  if (match) {
    return {
      action: 'confirm_receipt',
      amount: match[2] ? parsePositiveMoney(match[2]) : null,
      index: null,
      name: match[1].replace(/^(o|a)\s+/, ''),
      raw: original,
    };
  }

  // Quem cobrou responde ao aviso de pagamento: "recebi sim", "chegou", "não chegou", "o Carlos pagou".
  if (/^(?:(?:sim|ja)[, ]+)?(?:recebi sim|(?:chegou|caiu)(?: sim| aqui)?)$|^sim[, ]+recebi$|^(?:o )?(?:pix|pagamento|dinheiro) (?:ja )?(?:chegou|caiu)$|^(?:ja )?(?:chegou|caiu) o (?:pix|pagamento|dinheiro)$/.test(command)) {
    return { action: 'confirm_receipt', amount: null, index: null, name: null, natural: true, raw: original };
  }

  if (/^(?:ainda )?nao (?:chegou|caiu)(?: nada| ainda)?$|^(?:o )?(?:pix|pagamento|dinheiro) (?:ainda )?nao (?:chegou|caiu)$|^(?:ainda )?nao (?:chegou|caiu) o (?:pix|pagamento|dinheiro)$/.test(command)) {
    return { action: 'deny_receipt', index: null, natural: true };
  }

  match = command.match(/^(?:o |a )?(\D+?) (?:ja )?pagou$/);

  if (match) {
    return { action: 'confirm_receipt', amount: null, index: null, name: match[1], natural: true, raw: original };
  }

  return null;
}

// ─── SERVIÇO ──────────────────────────────────────────────
function createObligationService({
  dateUtils,
  db,
  firebaseOps,
  friendService,
  idGenerator = () => `ob_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
  notify,
  now = () => new Date(),
  userData,
}) {
  const { get, ref, transaction, update } = firebaseOps;

  function today() {
    return dateUtils.todayIso(now());
  }

  // Lista numerada única (a pagar, a receber e aguardando fechamento) e os números que os avisos já mostraram.
  const numbers = createChargeNumbers({ db, firebaseOps, now, today });
  const listCharges = numbers.list;
  const numberedOpen = numbers.numbered;
  // O número que vai escrito em um aviso: a pessoa pode responder com ele mesmo depois de a lista andar.
  const indexFor = numbers.quote;

  async function nicknameMap(tag) {
    const friends = friendService ? await friendService.listFriends(tag) : [];

    return new Map(friends.filter((friend) => friend.apelido).map((friend) => [friend.tag, friend.apelido]));
  }

  function counterpartName(charge, role, nicknames) {
    const tag = role === 'devedor' ? charge.tagOrigem : charge.tagDestino;
    const name = role === 'devedor' ? charge.nomeOrigem : charge.nomeDestino;

    return nicknames.get(tag) || firstName(name) || 'alguém';
  }

  // "*Uber* — para Ana": toda confirmação diz qual é a cobrança e com quem ela é.
  function named(charge, role, nicknames) {
    return `*${chargeTitle(charge)}* — ${role === 'devedor' ? 'para' : 'de'} ${counterpartName(charge, role, nicknames)}`;
  }

  async function namedFor(tag, charge) {
    return named(charge, charge.tagDestino === tag ? 'devedor' : 'credor', await nicknameMap(tag));
  }

  // ─── ESCRITA ATÔMICA NAS DUAS CÓPIAS ───────────────────
  function copyFields(multipath, charge, fields) {
    Object.entries(fields).forEach(([key, value]) => {
      multipath[`${sentPath(charge.tagOrigem, charge.id)}/${key}`] = value;
      multipath[`${receivedPath(charge.tagDestino, charge.id)}/${key}`] = value;
    });
  }

  function linkedDate(charge) {
    return Number(charge.parcelaTotal) > 1 && charge.vencimento ? charge.vencimento : (charge.data || today());
  }

  function monthKeyForIso(iso) {
    return dateUtils.monthKey(new Date(`${iso}T12:00:00.000Z`));
  }

  function newLinkedExpense(charge, estado, timestamp) {
    const legacy = legacyStatusFor(estado);
    const date = linkedDate(charge);

    return {
      cancelado: legacy === 'recusada' || legacy === 'cancelada',
      cat: detectarCategoria(charge.descricao || '') || 'Outros',
      cobrancaId: charge.id,
      cobrancaStatus: legacy,
      createdAt: charge.createdAt || timestamp,
      date,
      desc: legacy === 'paga'
        ? `Pagamento cobrança - ${chargeTitle(charge)}`
        : `Cobrança ${legacy === 'aceita' ? 'aceita' : 'pendente'} - ${chargeTitle(charge)}`,
      origem: 'cobranca',
      pendente: legacy === 'pendente' || legacy === 'aceita',
      updatedAt: timestamp,
      user: charge.tagDestino,
      value: fromCents(valorCobradoCents(charge)),
    };
  }

  // O gasto de quem deve acompanha a cobrança (mesma convenção das cobranças antigas). O que falta pagar fica
  // pendente e cada pagamento confirmado vira um gasto pago: o resumo mostra as duas coisas, e cancelar ou
  // recusar o resto não apaga o que a pessoa já pagou.
  async function linkedExpenseUpdate(multipath, before, after, estado, timestamp, paymentId) {
    const monthKey = before.pendenteGastoMes || monthKeyForIso(linkedDate(before));
    const expenseId = before.pendenteGastoId || chargeExpenseId(before.id);
    const monthPath = `${userPath(before.tagDestino)}/gastos/${monthKey}`;
    const path = `${monthPath}/${expenseId}`;
    const month = (await get(ref(db, monthPath))).val() || {};
    const existing = month[expenseId] || null;
    const legacy = legacyStatusFor(estado);
    const settled = estado === ESTADOS.PAGA;
    // O que já foi pago e já tem o seu gasto pago (os pagamentos parciais de antes).
    const recorded = Object.entries(month)
      .filter(([id, item]) => id !== expenseId && item?.origem === 'cobranca' && item.cobrancaId === before.id && item.cancelado !== true)
      .reduce((total, [, item]) => total + toCents(item.value), 0);
    // Ao quitar, o próprio gasto pendente vira o último pagamento: não nasce outro gasto.
    const mainCents = settled ? Math.max(valorCobradoCents(after) - recorded, 0) : saldoCents(after);
    const unrecorded = settled ? 0 : valorPagoCents(after) - recorded;

    if (existing && existing.cobrancaId && existing.cobrancaId !== before.id) {
      throw new Error('gasto vinculado pertence a outra cobrança');
    }

    if (!existing) {
      multipath[path] = {
        ...newLinkedExpense(after, estado, timestamp),
        ...(settled ? { paidAt: timestamp } : {}),
        value: fromCents(mainCents),
      };
    } else {
      multipath[`${path}/cobrancaStatus`] = legacy;
      multipath[`${path}/pendente`] = legacy === 'pendente' || legacy === 'aceita';
      multipath[`${path}/cancelado`] = legacy === 'recusada' || legacy === 'cancelada';
      multipath[`${path}/updatedAt`] = timestamp;

      if (settled) {
        multipath[`${path}/desc`] = `Pagamento cobrança - ${chargeTitle(after)}`;
        multipath[`${path}/paidAt`] = timestamp;
      }

      if (toCents(existing.value) !== mainCents) {
        multipath[`${path}/value`] = fromCents(mainCents);
      }
    }

    if (unrecorded > 0) {
      multipath[`${path}_${paymentId || 'pg00'}`] = {
        ...newLinkedExpense(after, ESTADOS.PAGA, timestamp),
        cat: existing?.cat || detectarCategoria(after.descricao || '') || 'Outros',
        date: existing?.date || linkedDate(after),
        paidAt: timestamp,
        value: fromCents(unrecorded),
      };
    }

    copyFields(multipath, before, {
      pendenteGastoId: expenseId,
      pendenteGastoMes: monthKey,
    });
  }

  // Os gastos de quem pagou a conta dividida, na ordem das parcelas.
  async function payerExpenses(charge) {
    const base = `${userPath(charge.tagOrigem)}/gastos`;
    const months = (await get(ref(db, base))).val() || {};

    return Object.entries(months)
      .flatMap(([monthKey, items]) => Object.entries(items || {}).map(([id, item]) => ({ item, path: `${base}/${monthKey}/${id}` })))
      .filter(({ item }) => item?.origem === 'divisao' && item.divisaoId === charge.divisaoId)
      .sort((a, b) => (Number(a.item.parcelaNum) || 0) - (Number(b.item.parcelaNum) || 0) ||
        String(a.item.date || '').localeCompare(String(b.item.date || '')) || a.path.localeCompare(b.path));
  }

  // Quem pagou sem ter parte na conta não tinha gasto anotado: o que não vai receber passa a ser gasto dele.
  async function addPayerExpenses(multipath, charge, cents, timestamp) {
    const split = (await get(ref(db, `${userPath(charge.tagOrigem)}/divisoes/${charge.divisaoId}`))).val();

    // Com parte própria e sem o gasto, foi a pessoa que apagou: ele não volta a aparecer.
    if (!split?.data || (split.gastoIds || []).length) {
      return null;
    }

    const count = Number(split.parcelas) || 1;
    const gross = shareOut(toCents(split.valorTotal), count);
    const wanted = count > 1 && charge.parcelaNum ? [Number(charge.parcelaNum) - 1] : gross.map((_, index) => index);
    const parts = shareByWeight(cents, wanted.map((index) => gross[index]));
    const desc = split.descricao || charge.descricao || 'Divisão';

    wanted.forEach((index, position) => {
      const date = addMonthsIso(split.data, index);

      multipath[`${userPath(charge.tagOrigem)}/gastos/${monthKeyForIso(date)}/${charge.divisaoId}_p${index + 1}`] = {
        cat: detectarCategoria(desc) || 'Outros',
        compartilhado: true,
        createdAt: split.criadoEm || timestamp,
        date,
        desc: count > 1 ? `${desc} (${index + 1}/${count}x)` : desc,
        divisaoId: charge.divisaoId,
        origem: 'divisao',
        updatedAt: timestamp,
        user: charge.tagOrigem,
        value: fromCents(parts[position]),
        valorBruto: fromCents(gross[index]),
        viaBot: true,
        ...(split.meioPagamento ? { meioPagamento: split.meioPagamento } : {}),
        ...(split.cartaoId ? { cartaoId: split.cartaoId } : {}),
        ...(count > 1 ? { parcelaId: charge.divisaoId, parcelaNum: index + 1, parcelaTotal: count } : {}),
      };
    });

    return { cents, created: true };
  }

  // O que não vai mais ser cobrado do amigo volta para o gasto de quem pagou a conta. Cobrança direta, sem
  // conta dividida, não tem gasto para onde voltar.
  async function returnToPayer(multipath, charge, cents, timestamp) {
    if (!charge.divisaoId || cents <= 0) {
      return null;
    }

    const own = await payerExpenses(charge);
    const sameInstallment = own.filter(({ item }) => charge.parcelaNum && Number(item.parcelaNum) === Number(charge.parcelaNum));
    const targets = sameInstallment.length ? sameInstallment : own;

    if (!targets.length) {
      return await addPayerExpenses(multipath, charge, cents, timestamp);
    }

    // Cada parcela recebe de volta o que os amigos deviam nela: o valor cheio de nenhuma parcela muda.
    const owed = targets.map(({ item }) => Math.max(toCents(item.valorBruto ?? item.value) - toCents(item.value), 0));

    shareByWeight(cents, owed).forEach((part, index) => {
      const { item, path } = targets[index];
      const value = toCents(item.value) + part;

      multipath[`${path}/value`] = fromCents(value);
      multipath[`${path}/updatedAt`] = timestamp;

      if (item.valorBruto !== undefined && toCents(item.valorBruto) < value) {
        multipath[`${path}/valorBruto`] = fromCents(value);
      }
    });

    return { cents, created: false };
  }

  function returnedLine(moved, charge) {
    if (!moved) {
      return '';
    }

    return moved.created
      ? `Os ${formatCents(moved.cents)} ficaram como gasto seu: ${charge.descricao || 'Divisão'}.`
      : `Os ${formatCents(moved.cents)} voltaram para o seu gasto de ${charge.descricao || 'Divisão'}.`;
  }

  // `returned`: centavos que deixam de ser cobrados nesta mudança. Devolve o que voltou para quem pagou.
  async function applyState(charge, estado, fields = {}, { paymentId = null, returned = 0 } = {}) {
    const multipath = {};
    const timestamp = now().toISOString();
    const after = { ...charge, ...fields, estado, status: legacyStatusFor(estado) };

    copyFields(multipath, charge, {
      ...fields,
      estado,
      status: legacyStatusFor(estado),
      updatedAt: timestamp,
    });

    if (legacyStatusFor(estado) !== legacyStatusFor(storedEstado(charge)) || !charge.pendenteGastoId ||
      valorPagoCents(after) !== valorPagoCents(charge) || valorCobradoCents(after) !== valorCobradoCents(charge)) {
      await linkedExpenseUpdate(multipath, charge, after, estado, timestamp, paymentId);
    }

    const moved = await returnToPayer(multipath, charge, returned, timestamp);

    await update(ref(db), multipath);

    return moved;
  }

  // ─── CRIAÇÃO (usada pelas divisões) ─────────────────────
  function buildCharge({
    cardId = null,
    cents,
    creditor,
    data,
    debtor,
    descricao,
    divisaoId = null,
    estado,
    fechamentoPrevisto = null,
    grupoParcelasId = null,
    id,
    meioPagamento = null,
    parcelaNum = null,
    parcelaTotal = null,
    valorTotal = null,
    vencimento = null,
  }) {
    const timestamp = now().toISOString();
    const value = fromCents(cents);

    return {
      cartaoId: cardId,
      createdAt: timestamp,
      data,
      descricao,
      divisaoId,
      estado,
      fechamentoPrevisto,
      grupoParcelasId,
      id,
      meioPagamento,
      modelo: 2,
      nomeDestino: debtor.firstName,
      nomeOrigem: creditor.firstName,
      origem: divisaoId ? 'divisao' : 'cobranca_amigo',
      parcelaNum,
      parcelaTotal,
      percentual: null,
      respondedAt: null,
      status: legacyStatusFor(estado),
      tagDestino: debtor.tag,
      tagOrigem: creditor.tag,
      updatedAt: timestamp,
      valorCobrado: value,
      valorOriginal: value,
      valorPago: 0,
      valorTotal: valorTotal === null ? value : valorTotal,
      vencimento,
    };
  }

  function addChargeCreation(multipath, charge) {
    const expenseId = chargeExpenseId(charge.id);
    const monthKey = monthKeyForIso(linkedDate(charge));
    const record = { ...charge, pendenteGastoId: expenseId, pendenteGastoMes: monthKey };

    multipath[sentPath(charge.tagOrigem, charge.id)] = record;
    multipath[receivedPath(charge.tagDestino, charge.id)] = record;
    multipath[`${userPath(charge.tagDestino)}/gastos/${monthKey}/${expenseId}`] =
      newLinkedExpense(record, charge.estado, charge.createdAt);

    return record;
  }

  // ─── MENSAGENS ─────────────────────────────────────────
  function actionsLine(index) {
    return index
      ? `Responda: paguei cobrança ${index} · contestar cobrança ${index} · silenciar lembretes cobrança ${index}`
      : 'Responda: paguei · contestar · silenciar lembretes';
  }

  async function debtorNotice(charge, title, extraLines = []) {
    const contact = await userData.getContact(charge.tagDestino);
    const index = await indexFor(charge.tagDestino, charge.id);
    const creditorName = (await nicknameMap(charge.tagDestino)).get(charge.tagOrigem) || firstName(charge.nomeOrigem) || 'Seu amigo';
    const settled = saldoCents(charge) === 0 || FINAL_STATES.has(storedEstado(charge));
    const lines = [
      title,
      settled
        ? `${chargeTitle(charge)} — ${formatCents(valorCobradoCents(charge))} com ${creditorName}`
        : `${chargeTitle(charge)} — saldo ${formatCents(saldoCents(charge))} para ${creditorName}`,
      ...extraLines,
      settled ? '' : actionsLine(index),
    ];

    return await notify(contact?.phone, lines.filter(Boolean).join('\n'));
  }

  async function noticeTo(tag, lines) {
    const contact = await userData.getContact(tag);

    return await notify(contact?.phone, lines.filter(Boolean).join('\n'));
  }

  async function creditorNotice(charge, lines) {
    return await noticeTo(charge.tagOrigem, lines);
  }

  function listLine(entry, nicknames) {
    const { charge, estado, index, role } = entry;
    const person = counterpartName(charge, role, nicknames);
    const total = valorCobradoCents(charge);
    const balance = saldoCents(charge);
    const amount = balance !== total
      ? `saldo ${formatCents(balance)} de ${formatCents(total)}`
      : formatCents(total);
    const direction = role === 'devedor' ? `para ${person}` : `de ${person}`;
    const extras = [];

    if (estado === ESTADOS.AGUARDANDO_FECHAMENTO && charge.fechamentoPrevisto) {
      extras.push(`fecha ~${formatDateBr(charge.fechamentoPrevisto)}`);
    }

    if (charge.vencimento && estado !== ESTADOS.AGUARDANDO_FECHAMENTO) {
      extras.push(`vence ${formatDateBr(charge.vencimento)}`);
    }

    if (estado === ESTADOS.INFORMADO && charge.pagamentoInformado?.valor) {
      extras.push(`informado ${formatCents(toCents(charge.pagamentoInformado.valor))}`);
    }

    if (estado === ESTADOS.CONTESTADA && charge.contestacao?.valorSugerido) {
      extras.push(`sugestão ${formatCents(toCents(charge.contestacao.valorSugerido))}`);
    }

    return `${index}. ${chargeTitle(charge)} — ${amount} ${direction} — ${label(estado)}${extras.length ? ` · ${extras.join(' · ')}` : ''}`;
  }

  async function listMessage(session, { onlyRole = null, withTag = null } = {}) {
    const tag = sessionTag(session);

    await processClosingsFor(tag, { notifyParties: false });

    const nicknames = await nicknameMap(tag);
    const entries = (await numberedOpen(tag)).filter(({ charge, role }) =>
      (!withTag || (role === 'devedor' ? charge.tagOrigem : charge.tagDestino) === withTag) &&
      (!onlyRole || role === onlyRole));

    // Quem vê a lista passa a usar os números dela, não os de um aviso antigo.
    await numbers.forget(tag);

    if (!entries.length) {
      return withTag
        ? 'Não há cobranças em aberto entre vocês.'
        : 'Você não tem cobranças em aberto ✅';
    }

    const toPay = entries.filter((entry) => entry.role === 'devedor' && entry.estado !== ESTADOS.AGUARDANDO_FECHAMENTO);
    const toReceive = entries.filter((entry) => entry.role === 'credor' && entry.estado !== ESTADOS.AGUARDANDO_FECHAMENTO);
    const waiting = entries.filter((entry) => entry.estado === ESTADOS.AGUARDANDO_FECHAMENTO);
    const lines = ['📋 Cobranças em aberto'];

    if (toPay.length) {
      lines.push('', `A pagar (${formatCents(toPay.reduce((sum, entry) => sum + saldoCents(entry.charge), 0))}):`, ...toPay.map((entry) => listLine(entry, nicknames)));
    }

    if (toReceive.length) {
      lines.push('', `A receber (${formatCents(toReceive.reduce((sum, entry) => sum + saldoCents(entry.charge), 0))}):`, ...toReceive.map((entry) => listLine(entry, nicknames)));
    }

    if (waiting.length) {
      lines.push('', 'Aguardando fechamento da fatura:', ...waiting.map((entry) => `${listLine(entry, nicknames)} (${entry.role === 'devedor' ? 'você paga' : 'você recebe'})`));
    }

    lines.push('', 'Ex.: paguei cobrança 1 · recebi cobrança 2 · contestar cobrança 1 valor 50 · cobrar novamente cobrança 2');

    return lines.join('\n');
  }

  // ─── SELEÇÃO ───────────────────────────────────────────
  async function resolveAmbiguousNumber(tag, command) {
    if (!command.ambiguousNumber) {
      return command;
    }

    return (await numbers.find(tag, command.index))
      ? command
      : { ...command, amount: command.index, ambiguousNumber: false, index: null };
  }

  // "Cancelar cobrança do almoço" ou "da Bia": procura no nome da cobrança e no de quem está do outro lado.
  function isAbout(text, { charge, role }, nicknames) {
    const wanted = text.replace(/^(?:(?:d[oa]s?|de|com|para|pra|pro|[oa])\s+)+/, '');

    return normalizedCommand(`${chargeTitle(charge)} ${counterpartName(charge, role, nicknames)}`).includes(wanted);
  }

  // O amigo que a pessoa chama por esse nome ("Carlos", "o Carlos").
  async function friendNamed(tag, name) {
    const friends = friendService ? await friendService.listFriends(tag) : [];
    const normalized = normalizeNickname(name);
    const withoutArticle = normalized.replace(/^(o|a)\s+/, '');

    return friends.find((item) => item.apelido && [normalized, withoutArticle].includes(normalizeNickname(item.apelido))) || null;
  }

  // Entre várias cobranças possíveis, vale a do aviso mais recente (até dois dias), se ela for uma delas.
  async function pointedBy(tag, candidates) {
    if (candidates.length < 2) {
      return candidates[0] || null;
    }

    const note = await numbers.latest(tag);

    return (note && candidates.find(({ charge }) => charge.id === note.id)) || null;
  }

  // `commandFor` diz o comando de cada linha quando há mais de uma cobrança para escolher. Com `command.byNotice`,
  // a resposta sem número ("paguei") vale para a cobrança do último aviso.
  async function selectEntry(tag, command, role, filter = () => true, commandFor = null) {
    const all = await numberedOpen(tag);
    const entries = all.filter((entry) => entry.role === role && filter(entry));

    if (command.index || command.chargeId) {
      const selected = command.chargeId
        ? all.find((entry) => entry.charge.id === command.chargeId)
        : await numbers.find(tag, command.index, all);

      if (!selected) {
        return { error: 'Não encontrei essa cobrança. Veja a lista: cobranças' };
      }

      if (selected.role !== role) {
        return {
          error: role === 'devedor'
            ? 'Essa cobrança é um valor a receber, não a pagar. Veja: cobranças'
            : 'Essa cobrança é um valor a pagar, não a receber. Veja: cobranças',
        };
      }

      return { entry: selected };
    }

    let candidates = entries;

    if (command.name) {
      const friend = await friendNamed(tag, command.name);

      if (!friend) {
        return { none: true, unknownName: true };
      }

      candidates = entries.filter(({ charge }) => (role === 'devedor' ? charge.tagOrigem : charge.tagDestino) === friend.tag);
    }

    if (command.about) {
      const names = await nicknameMap(tag);

      candidates = candidates.filter((entry) => isAbout(command.about, entry, names));
    }

    if (candidates.length === 1) {
      return { entry: candidates[0] };
    }

    if (!candidates.length) {
      return { error: null, none: true };
    }

    const pointed = command.byNotice ? await pointedBy(tag, candidates) : null;

    if (pointed) {
      return { entry: pointed };
    }

    const nicknames = await nicknameMap(tag);

    await numbers.forget(tag);

    return {
      error: [
        'Encontrei mais de uma cobrança. Qual delas?',
        ...candidates.slice(0, 8).flatMap((entry) => [listLine(entry, nicknames), ...(commandFor ? [`   Envie: ${commandFor(entry.index)}`] : [])]),
        ...(commandFor ? [] : ['', `Responda usando o número. Ex.: ${role === 'devedor' ? 'paguei' : 'recebi'} cobrança 1`]),
      ].join('\n'),
    };
  }

  // "Paguei 50 pro Carlos" e "recebi 600" dizem um valor. Sem cobrança aberta, é um gasto ou dinheiro que entrou, e
  // outro serviço responde. "Recebi 1" é o número da lista.
  function saysValue(command, { ambiguousNumber }) {
    return Boolean(command.amount) && !command.index && !(ambiguousNumber && command.amount < 10);
  }

  // Sem dizer de quem, só conta a cobrança em que esse valor caiba.
  function mayBeAbout(command, charge, hasValue) {
    return !hasValue || Boolean(command.name) || toCents(command.amount) <= saldoCents(charge);
  }

  // "Paguei" e "recebi", sem número, nome ou valor.
  function isBare(command) {
    return !command.index && !command.name && !command.amount && !command.chargeId;
  }

  // ─── AÇÕES DO DEVEDOR ──────────────────────────────────
  async function informPayment(session, rawCommand) {
    const tag = sessionTag(session);
    const command = await resolveAmbiguousNumber(tag, rawCommand);
    const hasValue = saysValue(command, rawCommand);
    const selection = await selectEntry(tag, { ...command, byNotice: isBare(command) }, 'devedor',
      ({ charge, estado }) => (isPayable(charge, today()) || estado === ESTADOS.INFORMADO) && mayBeAbout(command, charge, hasValue));

    if (selection.unknownName) {
      return null;
    }

    if (selection.none) {
      return !hasValue && (command.index || command.amount || command.name)
        ? 'Não encontrei cobrança em aberto para informar pagamento. Veja: cobranças'
        : null;
    }

    if (selection.error) {
      return selection.error;
    }

    const { charge, estado } = selection.entry;

    if (estado === ESTADOS.INFORMADO) {
      return `Você já informou o pagamento de ${await namedFor(tag, charge)}. Aguardando a confirmação de quem recebeu.`;
    }

    if (!isPayable(charge, today())) {
      return `Essa cobrança está ${label(estado)} e não aceita pagamento agora.`;
    }

    const balance = saldoCents(charge);
    const amount = command.amount ? toCents(command.amount) : balance;

    if (amount > balance) {
      return `O saldo dessa cobrança é ${formatCents(balance)}. Informe um valor até esse limite.`;
    }

    // Valor digitado sem cobrança explícita é confirmado antes de avisar o credor.
    if (command.amount && !command.index && !command.confirmed) {
      return {
        message: [
          `Informar pagamento de ${formatCents(amount)} em ${await namedFor(tag, charge)} (saldo ${formatCents(balance)})?`,
          'Responda SIM para avisar quem recebe ou CANCELAR.',
        ].join('\n'),
        pendingAction: {
          amount: fromCents(amount),
          chargeId: charge.id,
          tipo: 'inform_payment',
        },
      };
    }

    return await registerInformedPayment(tag, charge, amount);
  }

  async function registerInformedPayment(tag, charge, amount) {
    const current = estadoDe(charge, today());

    if (!canTransition(current, ESTADOS.INFORMADO) && current !== ESTADOS.INFORMADO) {
      return `Essa cobrança está ${label(current)} e não aceita pagamento agora.`;
    }

    const timestamp = now().toISOString();

    await applyState(charge, ESTADOS.INFORMADO, {
      estadoAnterior: current,
      pagamentoInformado: {
        em: timestamp,
        valor: fromCents(amount),
      },
    });

    const creditorIndex = await indexFor(charge.tagOrigem, charge.id);
    const debtorName = (await nicknameMap(charge.tagOrigem)).get(charge.tagDestino) || firstName(charge.nomeDestino) || 'Seu amigo';

    await creditorNotice(charge, [
      `💸 ${debtorName} informou pagamento de ${formatCents(amount)}.`,
      `${chargeTitle(charge)} — saldo atual ${formatCents(saldoCents(charge))}`,
      `Confirme quando o dinheiro chegar: recebi cobrança ${creditorIndex || ''}`.trim(),
      `Se não chegou: não recebi cobrança ${creditorIndex || ''}`.trim(),
    ]);

    return [
      `Pagamento de ${formatCents(amount)} informado ✅ ${await namedFor(tag, charge)}.`,
      'Avisei quem recebe. A cobrança só encerra depois da confirmação.',
    ].join('\n');
  }

  async function withSelectedReceived(session, command, allowedStates, handler, verb) {
    const tag = sessionTag(session);
    const selection = await selectEntry(tag, { ...command, byNotice: Boolean(command.soft) }, 'devedor', ({ estado }) => allowedStates.includes(estado),
      (index) => `${verb} cobrança ${index}`);

    if (selection.none) {
      return command.soft ? null : 'Não encontrei essa cobrança entre as que você deve. Veja: cobranças';
    }

    if (selection.error) {
      return selection.error;
    }

    if (!allowedStates.includes(selection.entry.estado)) {
      return `Essa cobrança está ${label(selection.entry.estado)} e não permite essa ação.`;
    }

    return await handler(selection.entry.charge, selection.entry.estado);
  }

  async function acceptCharge(session, command) {
    return await withSelectedReceived(session, command, [ESTADOS.AGUARDANDO_ACEITE, ESTADOS.CONTESTADA], async (charge) => {
      const timestamp = now().toISOString();
      const next = charge.cartaoId && charge.fechamentoPrevisto
        ? baseEstado(charge, today())
        : ESTADOS.ACEITA;

      await applyState(charge, next, { aceitaEm: timestamp, respondedAt: timestamp });
      await creditorNotice(charge, [
        `${firstName(charge.nomeDestino) || 'Seu amigo'} aceitou a cobrança de ${formatCents(saldoCents(charge))} — ${chargeTitle(charge)} ✅`,
      ]);

      return `Cobrança aceita ✅ ${await namedFor(charge.tagDestino, charge)}, ${formatCents(saldoCents(charge))}.`;
    }, 'aceitar');
  }

  async function refuseCharge(session, command) {
    return await withSelectedReceived(session, command,
      [ESTADOS.AGUARDANDO_ACEITE, ESTADOS.AGUARDANDO_FECHAMENTO, ESTADOS.CONTESTADA],
      async (charge) => {
        const timestamp = now().toISOString();

        const moved = await applyState(charge, ESTADOS.RECUSADA, {
          motivoRecusa: command.reason || null,
          respondedAt: timestamp,
        }, { returned: saldoCents(charge) });

        const creditorIndexName = (await nicknameMap(charge.tagOrigem)).get(charge.tagDestino) || firstName(charge.nomeDestino) || 'Seu amigo';

        await creditorNotice(charge, [
          `${creditorIndexName} recusou a cobrança de ${formatCents(valorCobradoCents(charge))} — ${chargeTitle(charge)}.`,
          command.reason ? `Motivo: ${command.reason}` : '',
          `${returnedLine(moved, charge) || 'Nada foi apagado.'} Se for o caso, crie uma nova cobrança com outro valor.`,
        ]);

        return `Cobrança recusada: ${await namedFor(charge.tagDestino, charge)}.${command.reason ? ' Motivo registrado.' : ''} Avisei quem enviou.`;
      }, 'recusar');
  }

  async function contestCharge(session, command) {
    return await withSelectedReceived(session, command,
      [ESTADOS.AGUARDANDO_ACEITE, ESTADOS.ACEITA, ESTADOS.AGUARDANDO_FECHAMENTO, ESTADOS.DISPONIVEL, ESTADOS.PARCIAL],
      async (charge, estado) => {
        if (command.suggested !== null && toCents(command.suggested) >= valorCobradoCents(charge)) {
          return 'A sugestão precisa ser menor que o valor cobrado. Para recusar tudo: recusar cobrança N motivo ...';
        }

        await applyState(charge, ESTADOS.CONTESTADA, {
          contestacao: {
            em: now().toISOString(),
            motivo: command.reason || null,
            valorSugerido: command.suggested,
          },
          estadoAnterior: estado,
        });

        const creditorIndex = await indexFor(charge.tagOrigem, charge.id);
        const debtorName = (await nicknameMap(charge.tagOrigem)).get(charge.tagDestino) || firstName(charge.nomeDestino) || 'Seu amigo';

        await creditorNotice(charge, [
          `⚖️ ${debtorName} contestou a cobrança ${chargeTitle(charge)} (${formatCents(valorCobradoCents(charge))}).`,
          command.suggested !== null ? `Sugestão: ${formatCents(toCents(command.suggested))}` : '',
          command.reason ? `Motivo: ${command.reason}` : '',
          command.suggested !== null
            ? `Responda: aprovar sugestão ${creditorIndex} · manter cobrança ${creditorIndex} · cancelar cobrança ${creditorIndex}`
            : `Responda: manter cobrança ${creditorIndex} · cancelar cobrança ${creditorIndex}`,
        ]);

        return `Contestação enviada: ${await namedFor(charge.tagDestino, charge)}. Nada muda até quem cobrou aprovar e reenviar.`;
      }, 'contestar');
  }

  async function setSilenced(session, command) {
    const tag = sessionTag(session);
    const all = await numberedOpen(tag);
    const entries = all.filter((entry) => entry.role === 'devedor');
    const chosen = command.index ? await numbers.find(tag, command.index, all) : null;
    const targets = command.index ? entries.filter((entry) => entry === chosen) : entries;

    if (!targets.length) {
      return command.index ? 'Não encontrei essa cobrança entre as que você deve.' : 'Você não tem cobranças em aberto.';
    }

    const multipath = {};

    targets.forEach(({ charge }) => copyFields(multipath, charge, {
      lembretesSilenciados: command.value,
      updatedAt: now().toISOString(),
    }));

    if (!command.index) {
      multipath[`${userPath(tag)}/preferencias/lembretes/silenciados`] = command.value;
    }

    await update(ref(db), multipath);

    const which = command.index ? await namedFor(tag, targets[0].charge) : 'para suas cobranças';

    return command.value
      ? `Lembretes silenciados 🔕 ${which}. A pendência continua visível em: cobranças`
      : `Lembretes reativados 🔔${command.index ? ` ${which}.` : ''}`;
  }

  // ─── AÇÕES DO CREDOR ───────────────────────────────────
  async function confirmReceipt(session, rawCommand) {
    const tag = sessionTag(session);
    const command = await resolveAmbiguousNumber(tag, rawCommand);
    const hasValue = saysValue(command, rawCommand);
    const selection = await selectEntry(tag, { ...command, byNotice: isBare(command) }, 'credor',
      ({ charge, estado }) => (estado === ESTADOS.INFORMADO || isPayable(charge, today())) && mayBeAbout(command, charge, hasValue));

    if (selection.unknownName) {
      return null;
    }

    if (selection.none) {
      return !hasValue && (command.index || command.amount || command.name)
        ? 'Não encontrei cobrança em aberto para confirmar recebimento. Veja: cobranças'
        : null;
    }

    if (selection.error) {
      return selection.error;
    }

    const { charge, estado } = selection.entry;
    const informed = estado === ESTADOS.INFORMADO ? toCents(charge.pagamentoInformado?.valor || 0) : 0;
    const balance = saldoCents(charge);
    const amount = command.amount ? toCents(command.amount) : (informed || balance);

    if (amount > balance) {
      return `O saldo dessa cobrança é ${formatCents(balance)}. Informe um valor até esse limite.`;
    }

    if (estado !== ESTADOS.INFORMADO && !isPayable(charge, today())) {
      return `Essa cobrança está ${label(estado)} e não aceita confirmação de pagamento.`;
    }

    // Recebimento espontâneo (sem aviso do devedor) mostra confirmação antes de encerrar.
    if (estado !== ESTADOS.INFORMADO && !command.confirmed) {
      const debtorName = (await nicknameMap(tag)).get(charge.tagDestino) || firstName(charge.nomeDestino) || 'seu amigo';

      return {
        message: [
          `Confirmar recebimento de ${formatCents(amount)} de ${debtorName}?`,
          `${chargeTitle(charge)} — saldo ${formatCents(balance)} → ${formatCents(balance - amount)}${balance - amount === 0 ? ' (quitada)' : ''}`,
          'Responda SIM para confirmar ou CANCELAR.',
        ].join('\n'),
        pendingAction: {
          amount: fromCents(amount),
          chargeId: charge.id,
          tipo: 'confirm_receipt',
        },
      };
    }

    return await registerReceipt(charge, amount);
  }

  async function registerReceipt(charge, amount) {
    const balance = saldoCents(charge);

    if (amount <= 0 || amount > balance) {
      return 'Valor inválido para essa cobrança.';
    }

    const paid = valorPagoCents(charge) + amount;
    const total = valorCobradoCents(charge);
    const estado = paid >= total ? ESTADOS.PAGA : ESTADOS.PARCIAL;
    const timestamp = now().toISOString();
    const paymentId = `pg${String(Object.keys(charge.pagamentos || {}).length + 1).padStart(2, '0')}_${now().getTime().toString(36)}`;
    const fields = {
      estadoAnterior: null,
      pagamentoInformado: null,
      [`pagamentos/${paymentId}`]: {
        confirmadoEm: timestamp,
        informadoEm: charge.pagamentoInformado?.em || null,
        valor: fromCents(amount),
      },
      valorPago: fromCents(paid),
    };

    if (estado === ESTADOS.PAGA) {
      fields.paidAt = timestamp;
    }

    await applyState(charge, estado, fields, { paymentId });

    const updated = { ...charge, valorPago: fromCents(paid) };
    const remaining = saldoCents(updated);

    await debtorNotice(updated, estado === ESTADOS.PAGA
      ? '✅ Pagamento confirmado. Cobrança quitada!'
      : `✅ Recebimento de ${formatCents(amount)} confirmado (pagamento parcial).`,
    estado === ESTADOS.PAGA ? [] : [`Valor original ${formatCents(total)} · pago ${formatCents(paid)}`]).catch(() => false);

    const which = await namedFor(charge.tagOrigem, charge);

    return estado === ESTADOS.PAGA
      ? `Recebimento confirmado ✅ ${which} está quitada (${formatCents(total)}).`
      : [
        `Pagamento parcial registrado ✅ ${which}`,
        `Original ${formatCents(total)} · pago ${formatCents(paid)} · saldo ${formatCents(remaining)}`,
      ].join('\n');
  }

  async function denyReceipt(session, command) {
    const tag = sessionTag(session);
    const selection = await selectEntry(tag, command, 'credor', ({ estado }) => estado === ESTADOS.INFORMADO);

    if (selection.none) {
      return 'Não há pagamento informado aguardando sua confirmação.';
    }

    if (selection.error) {
      return selection.error;
    }

    const { charge, estado } = selection.entry;

    if (estado !== ESTADOS.INFORMADO) {
      return 'Essa cobrança não tem pagamento informado.';
    }

    const previous = charge.estadoAnterior && !FINAL_STATES.has(charge.estadoAnterior)
      ? charge.estadoAnterior
      : baseEstado(charge, today());

    await applyState(charge, previous, { estadoAnterior: null, pagamentoInformado: null });
    await debtorNotice(charge, '⚠️ Quem recebe ainda não identificou seu pagamento.', ['Confira o comprovante e informe de novo quando puder.']);

    return `Ok, marquei que o pagamento ainda não chegou: ${await namedFor(tag, charge)}. Avisei a pessoa.`;
  }

  async function withSelectedSent(session, command, allowedStates, handler, verb) {
    const tag = sessionTag(session);
    const selection = await selectEntry(tag, command, 'credor', ({ estado }) => allowedStates.includes(estado),
      (index) => `${verb} ${index}`);

    if (selection.none) {
      return 'Não encontrei essa cobrança entre as que você enviou. Veja: cobranças';
    }

    if (selection.error) {
      return selection.error;
    }

    if (!allowedStates.includes(selection.entry.estado)) {
      return `Essa cobrança está ${label(selection.entry.estado)} e não permite essa ação.`;
    }

    return await handler(selection.entry.charge, selection.entry.estado);
  }

  async function approveSuggestion(session, command) {
    return await withSelectedSent(session, command, [ESTADOS.CONTESTADA], async (charge) => {
      const suggested = charge.contestacao?.valorSugerido;

      if (!suggested) {
        return 'Essa contestação não tem valor sugerido. Use: manter cobrança N ou cancelar cobrança N';
      }

      return {
        message: [
          `Reenviar ${await namedFor(charge.tagOrigem, charge)} com o valor sugerido?`,
          `${formatCents(valorCobradoCents(charge))} → ${formatCents(toCents(suggested))} (o valor original fica no histórico)`,
          'Responda SIM para aprovar e reenviar ou CANCELAR.',
        ].join('\n'),
        pendingAction: {
          chargeId: charge.id,
          tipo: 'approve_suggestion',
        },
      };
    }, 'aprovar sugestão');
  }

  async function resendWithValue(charge, cents) {
    const paid = valorPagoCents(charge);

    if (cents <= paid) {
      return 'O valor sugerido é menor ou igual ao que já foi pago. Cancele a cobrança ou mantenha o valor.';
    }

    let next = charge.cartaoId && charge.fechamentoPrevisto ? baseEstado(charge, today()) : ESTADOS.AGUARDANDO_ACEITE;

    // Pagamentos já confirmados continuam valendo sobre o novo valor.
    if (paid > 0) {
      next = ESTADOS.PARCIAL;
    }

    const timestamp = now().toISOString();
    const moved = await applyState(charge, next, {
      [`historicoValores/h${String(Object.keys(charge.historicoValores || {}).length + 1).padStart(2, '0')}_${now().getTime().toString(36)}`]: {
        de: fromCents(valorCobradoCents(charge)),
        em: timestamp,
        para: fromCents(cents),
      },
      contestacao: { ...(charge.contestacao || {}), resolvidaEm: timestamp, resultado: 'aprovada' },
      estadoAnterior: null,
      valorCobrado: fromCents(cents),
      valorOriginal: charge.valorOriginal ?? charge.valorCobrado,
    }, { returned: valorCobradoCents(charge) - cents });

    const updated = { ...charge, valorCobrado: fromCents(cents) };

    await debtorNotice(updated, `🔁 Cobrança reenviada com o valor sugerido: ${formatCents(cents)}.`);

    return [
      `Sugestão aprovada e cobrança reenviada com ${formatCents(cents)} ✅ ${await namedFor(charge.tagOrigem, charge)}.`,
      returnedLine(moved, charge),
    ].filter(Boolean).join('\n');
  }

  async function keepCharge(session, command) {
    return await withSelectedSent(session, command, [ESTADOS.CONTESTADA], async (charge) => {
      const previous = charge.estadoAnterior && !FINAL_STATES.has(charge.estadoAnterior) && charge.estadoAnterior !== ESTADOS.CONTESTADA
        ? charge.estadoAnterior
        : baseEstado(charge, today());

      await applyState(charge, previous, {
        contestacao: { ...(charge.contestacao || {}), resolvidaEm: now().toISOString(), resultado: 'mantida' },
        estadoAnterior: null,
      });
      await debtorNotice(charge, `Quem cobrou manteve o valor de ${formatCents(valorCobradoCents(charge))}.`);

      return `Valor mantido e cobrança reenviada ✅ ${await namedFor(charge.tagOrigem, charge)}.`;
    }, 'manter cobrança');
  }

  async function cancelCharge(session, command) {
    const tag = sessionTag(session);
    const chosen = command.index ? await numbers.find(tag, command.index) : null;

    // Quem recebeu a cobrança não cancela: recusa ou pede outro valor.
    if (chosen?.role === 'devedor') {
      return [
        `Só ${counterpartName(chosen.charge, 'devedor', await nicknameMap(tag))} pode cancelar essa cobrança.`,
        `Você pode recusar (recusar cobrança ${command.index}) ou pedir outro valor (contestar cobrança ${command.index} valor 50).`,
      ].join('\n');
    }

    return await withSelectedSent(session, command,
      [ESTADOS.AGUARDANDO_ACEITE, ESTADOS.ACEITA, ESTADOS.AGUARDANDO_FECHAMENTO, ESTADOS.DISPONIVEL, ESTADOS.CONTESTADA, ESTADOS.PARCIAL, ESTADOS.INFORMADO],
      async (charge) => (command.confirmed ? await executeCancel(charge) : {
        message: [
          `Cancelar a cobrança ${await namedFor(tag, charge)} (saldo ${formatCents(saldoCents(charge))})?`,
          'Pagamentos já confirmados continuam no histórico.',
          'Responda SIM para cancelar ou NÃO para manter.',
        ].join('\n'),
        pendingAction: {
          chargeId: charge.id,
          tipo: 'cancel_charge',
        },
      }), 'cancelar cobrança');
  }

  async function executeCancel(charge) {
    const moved = await applyState(charge, ESTADOS.CANCELADA, { canceladaEm: now().toISOString() }, { returned: saldoCents(charge) });
    const paid = valorPagoCents(charge);
    const creditor = (await nicknameMap(charge.tagDestino)).get(charge.tagOrigem) || firstName(charge.nomeOrigem) || 'quem cobrou';

    // Aviso de cobrança encerrada: sem saldo e sem comandos de pagamento.
    await noticeTo(charge.tagDestino, [
      `A cobrança ${chargeTitle(charge)} foi cancelada por ${creditor}. Você não precisa pagar mais nada.`,
      paid > 0 ? `Os ${formatCents(paid)} que você já pagou continuam anotados.` : '',
    ]).catch(() => false);

    return [`Cobrança cancelada: ${await namedFor(charge.tagOrigem, charge)}.`, returnedLine(moved, charge)].filter(Boolean).join('\n');
  }

  function remindersSilenced(charge, debtorPreferences) {
    return charge.lembretesSilenciados === true || debtorPreferences?.silenciados === true;
  }

  async function claimReminder(charge, field, { minIntervalMs = null } = {}) {
    const path = `${sentPath(charge.tagOrigem, charge.id)}/lembretes/${field}`;
    const nowMs = now().getTime();
    let blockedUntil = null;
    const result = await transaction(ref(db, path), (current) => {
      if (current) {
        const last = new Date(current).getTime();

        if (minIntervalMs === null || (Number.isFinite(last) && nowMs - last < minIntervalMs)) {
          blockedUntil = Number.isFinite(last) && minIntervalMs !== null ? new Date(last + minIntervalMs) : null;
          return undefined;
        }
      }

      return now().toISOString();
    });

    if (result?.committed === true) {
      await update(ref(db), {
        [`${receivedPath(charge.tagDestino, charge.id)}/lembretes/${field}`]: now().toISOString(),
      });
    }

    return { blockedUntil, claimed: result?.committed === true };
  }

  async function remindAgain(session, command) {
    const tag = sessionTag(session);
    const selection = await selectEntry(tag, command, 'credor', () => true, (index) => `cobrar novamente cobrança ${index}`);

    if (selection.none) {
      return command.soft ? null : 'Não encontrei cobrança em aberto com essa pessoa. Veja: cobranças';
    }

    if (selection.error) {
      return selection.error;
    }

    const { charge, estado } = selection.entry;

    if (estado === ESTADOS.INFORMADO) {
      return 'Essa pessoa já informou o pagamento. Confirme com: recebi cobrança N (ou não recebi).';
    }

    if (estado === ESTADOS.CONTESTADA) {
      return 'Essa cobrança está contestada. Responda à contestação antes de lembrar.';
    }

    const debtorPreferences = await userData.readChild(charge.tagDestino, 'preferencias/lembretes');

    if (remindersSilenced(charge, debtorPreferences)) {
      return '🔕 A pessoa silenciou os lembretes dessa cobrança. Ela continua vendo a pendência em "cobranças".';
    }

    const claim = await claimReminder(charge, 'ultimoManualEm', { minIntervalMs: REMINDER_INTERVAL_MS });

    if (!claim.claimed) {
      return `Você já lembrou essa pessoa nas últimas 24 horas.${claim.blockedUntil ? ` Próximo lembrete a partir de ${formatDateBr(dateUtils.todayIso(claim.blockedUntil))}.` : ''}`;
    }

    await debtorNotice(charge, '🔔 Lembrete de cobrança', [
      charge.vencimento ? `Vencimento: ${formatDateBr(charge.vencimento)}` : '',
    ]);

    return `Lembrete enviado ✅ ${await namedFor(tag, charge)} (máximo de um por cobrança a cada 24 horas).`;
  }

  // ─── FECHAMENTO E LEMBRETES AUTOMÁTICOS ────────────────
  // Transição (aguardando fechamento → disponível) e aviso ficam separados: uma
  // consulta do usuário pode transicionar antes do scheduler, sem perder o aviso.
  async function processClosingsFor(creditorTag, { notifyParties = true, force = null } = {}) {
    const { sent } = await listCharges(creditorTag);
    const day = today();
    const due = sent.filter((charge) =>
      storedEstado(charge) === ESTADOS.AGUARDANDO_FECHAMENTO &&
      charge.fechamentoPrevisto &&
      (force ? force.has(charge.id) : String(charge.fechamentoPrevisto) <= day));
    let closed = 0;

    if (due.length) {
      const multipath = {};

      due.forEach((charge) => copyFields(multipath, charge, {
        estado: ESTADOS.DISPONIVEL,
        status: legacyStatusFor(ESTADOS.DISPONIVEL),
        updatedAt: now().toISOString(),
      }));
      await update(ref(db), multipath);
      closed = due.length;
    }

    if (!notifyParties) {
      return { closed };
    }

    const dueIds = new Set(due.map((charge) => charge.id));
    const recentLimit = new Date(`${day}T12:00:00Z`).getTime() - 3 * 86400000;
    const toNotify = sent
      .map((charge) => (dueIds.has(charge.id) ? { ...charge, estado: ESTADOS.DISPONIVEL } : charge))
      .filter((charge) =>
        storedEstado(charge) === ESTADOS.DISPONIVEL &&
        charge.fechamentoPrevisto &&
        String(charge.fechamentoPrevisto) <= day &&
        new Date(`${charge.fechamentoPrevisto}T12:00:00Z`).getTime() >= recentLimit &&
        !charge.lembretes?.fechamentoEnviadoEm);

    for (const charge of toNotify) {
      const claim = await claimReminder(charge, 'fechamentoEnviadoEm');

      if (!claim.claimed) {
        continue;
      }

      const debtorPreferences = await userData.readChild(charge.tagDestino, 'preferencias/lembretes');

      if (!remindersSilenced(charge, debtorPreferences)) {
        await debtorNotice(charge, '🧾 A fatura fechou: cobrança disponível para pagamento.', [
          charge.vencimento ? `Vencimento (cartão de quem pagou): ${formatDateBr(charge.vencimento)}` : '',
        ]);
      }

      const debtorName = (await nicknameMap(creditorTag)).get(charge.tagDestino) || firstName(charge.nomeDestino) || 'seu amigo';

      await creditorNotice(charge, [
        `🧾 Fatura fechada: ${chargeTitle(charge)} agora está em valores a receber.`,
        `${debtorName} — ${formatCents(saldoCents(charge))}${charge.vencimento ? ` · vence ${formatDateBr(charge.vencimento)}` : ''}`,
      ]);
    }

    return { closed };
  }

  async function processDueRemindersFor(creditorTag) {
    const { sent } = await listCharges(creditorTag);
    const day = today();
    let sentCount = 0;

    for (const charge of sent) {
      const estado = estadoDe(charge, day);

      if (!charge.vencimento || !isPayable(charge, day) || estado === ESTADOS.AGUARDANDO_FECHAMENTO) {
        continue;
      }

      // Lembrete automático somente no dia do vencimento (ou no dia seguinte, se o
      // processo estava parado). Depois disso, só lembretes manuais.
      const dueMs = new Date(`${charge.vencimento}T12:00:00Z`).getTime();
      const todayMs = new Date(`${day}T12:00:00Z`).getTime();
      const daysLate = Math.round((todayMs - dueMs) / 86400000);

      if (daysLate < 0 || daysLate > 1 || charge.lembretes?.vencimentoEnviadoEm) {
        continue;
      }

      const debtorPreferences = await userData.readChild(charge.tagDestino, 'preferencias/lembretes');

      if (remindersSilenced(charge, debtorPreferences)) {
        continue;
      }

      const claim = await claimReminder(charge, 'vencimentoEnviadoEm');

      if (claim.claimed) {
        await debtorNotice(charge, '📅 Hoje é o vencimento desta cobrança.');
        sentCount += 1;
      }
    }

    return { sent: sentCount };
  }

  // "minha fatura Nubank fechou hoje": antecipa as cobranças do ciclo pendente.
  async function closeCardCycle(session, card, closingIso) {
    const tag = sessionTag(session);
    const { sent } = await listCharges(tag);
    const pending = sent
      .filter((charge) => charge.cartaoId === card.id && storedEstado(charge) === ESTADOS.AGUARDANDO_FECHAMENTO && charge.fechamentoPrevisto)
      .sort((a, b) => String(a.fechamentoPrevisto).localeCompare(String(b.fechamentoPrevisto)));

    if (!pending.length) {
      return { closed: 0 };
    }

    const firstClosing = pending[0].fechamentoPrevisto;
    const limitMs = new Date(`${closingIso}T12:00:00Z`).getTime() + 40 * 86400000;
    const current = pending.filter((charge) =>
      charge.fechamentoPrevisto === firstClosing && new Date(`${firstClosing}T12:00:00Z`).getTime() <= limitMs);
    const dayBefore = new Date(`${closingIso}T12:00:00Z`);

    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);

    const newCycle = computeCycle(card, dayBefore.toISOString().slice(0, 10));
    const multipath = {};

    current.forEach((charge) => copyFields(multipath, charge, {
      fechamentoPrevisto: closingIso,
      vencimento: newCycle?.vencimento || charge.vencimento,
    }));

    // Parcelas futuras passam a usar o novo dia de fechamento.
    pending.filter((charge) => !current.includes(charge)).forEach((charge) => {
      const parsed = parseIso(charge.fechamentoPrevisto);

      if (parsed) {
        copyFields(multipath, charge, {
          fechamentoPrevisto: isoFrom(parsed.year, parsed.monthIndex, Number(card.diaFechamento)),
        });
      }
    });

    if (Object.keys(multipath).length) {
      await update(ref(db), multipath);
    }

    const refreshed = new Set(current.map((charge) => charge.id));

    return await processClosingsFor(tag, { force: refreshed, notifyParties: true });
  }

  async function findCharge(tag, chargeId) {
    const { received, sent } = await listCharges(tag);

    return sent.find((charge) => charge.id === chargeId) || received.find((charge) => charge.id === chargeId) || null;
  }

  // Executa ações que exigiram confirmação ("sim").
  async function executePending(session, pending) {
    const tag = sessionTag(session);
    const charge = await findCharge(tag, pending.chargeId);

    if (!charge) {
      return 'Essa cobrança não está mais disponível.';
    }

    if (pending.tipo === 'inform_payment') {
      if (charge.tagDestino !== tag) {
        return 'Só quem deve pode informar pagamento.';
      }

      return await registerInformedPayment(tag, charge, Math.min(toCents(pending.amount), saldoCents(charge)));
    }

    if (charge.tagOrigem !== tag) {
      return 'Só quem criou a cobrança pode fazer isso.';
    }

    if (pending.tipo === 'confirm_receipt') {
      if (!isPayable(charge, today()) && estadoDe(charge, today()) !== ESTADOS.INFORMADO) {
        return `Essa cobrança está ${label(estadoDe(charge, today()))}.`;
      }

      return await registerReceipt(charge, Math.min(toCents(pending.amount), saldoCents(charge)));
    }

    if (pending.tipo === 'approve_suggestion') {
      if (estadoDe(charge, today()) !== ESTADOS.CONTESTADA || !charge.contestacao?.valorSugerido) {
        return 'Essa contestação já foi resolvida.';
      }

      return await resendWithValue(charge, toCents(charge.contestacao.valorSugerido));
    }

    if (pending.tipo === 'cancel_charge') {
      if (!isOpen(charge, today())) {
        return `Essa cobrança já está ${label(estadoDe(charge, today()))}.`;
      }

      return await executeCancel(charge);
    }

    return null;
  }

  async function process(session, text) {
    const command = parseObligationCommand(text);

    if (!command) {
      return null;
    }

    await processClosingsFor(sessionTag(session), { notifyParties: false });

    return await run(session, command, text);
  }

  // O fluxo antigo entrega aqui, pelo código, as cobranças que nasceram no fluxo novo.
  // `action`: accept, refuse, cancel ou paid (quem deve informa o pagamento; quem cobrou confirma que recebeu).
  async function actOn(session, chargeId, action) {
    const tag = sessionTag(session);

    await processClosingsFor(tag, { notifyParties: false });

    const entry = (await numberedOpen(tag)).find(({ charge }) => charge.id === chargeId);

    if (!entry) {
      const charge = await findCharge(tag, chargeId);

      return charge ? `Essa cobrança já está ${label(estadoDe(charge, today()))}.` : 'Essa cobrança não está mais disponível.';
    }

    const paid = entry.role === 'devedor' ? 'inform_payment' : 'confirm_receipt';

    return await run(session, {
      action: action === 'paid' ? paid : action, amount: null, chargeId, confirmed: true, index: null, name: null, reason: '',
    }, '');
  }

  // ─── RESPOSTAS SOLTAS ──────────────────────────────────
  // O que cada resposta pede da cobrança: de que lado a pessoa está e em que ponto a cobrança espera por ela.
  const ANSWERS = {
    accept: { role: 'devedor', states: [ESTADOS.AGUARDANDO_ACEITE, ESTADOS.CONTESTADA] },
    confirm_receipt: { role: 'credor', states: [ESTADOS.INFORMADO] },
    deny_receipt: { role: 'credor', states: [ESTADOS.INFORMADO] },
    refuse: { role: 'devedor', states: [ESTADOS.AGUARDANDO_ACEITE, ESTADOS.AGUARDANDO_FECHAMENTO, ESTADOS.CONTESTADA] },
  };

  // "Aceito", "chegou", "o Carlos pagou": vale quando uma cobrança só espera essa resposta (ou o último aviso fala
  // de uma delas) e a pessoa não tem outra pergunta em aberto. Senão devolve null, e o resto do bot responde.
  async function answer(session, command, text) {
    if (hasOpenQuestion(session, now())) {
      return null;
    }

    const tag = sessionTag(session);
    const { role, states } = ANSWERS[command.action];
    const friend = command.name ? await friendNamed(tag, command.name) : null;

    if (command.name && !friend) {
      return null;
    }

    const mine = (await numberedOpen(tag)).filter((entry) => entry.role === role && (!friend || entry.charge.tagDestino === friend.tag));
    const waiting = mine.filter(({ estado }) => states.includes(estado));
    // "O Carlos pagou" sem o Carlos ter avisado: vale para a cobrança dele que já pode ser paga, com confirmação.
    const candidates = waiting.length || !friend ? waiting : mine.filter(({ charge }) => isPayable(charge, today()));
    const entry = await pointedBy(tag, candidates);

    return entry ? await run(session, { ...command, chargeId: entry.charge.id, name: null, natural: false }, text) : null;
  }

  async function run(session, command, text) {
    const tag = sessionTag(session);

    if (command.natural) {
      return await answer(session, command, text);
    }

    switch (command.action) {
      case 'list':
        return await listMessage(session, { onlyRole: command.role || null });
      case 'mark_paid_auto': {
        const entry = await numbers.find(tag, command.index);

        if (!entry) {
          return 'Não encontrei essa cobrança. Veja a lista: cobranças';
        }

        return entry.role === 'devedor'
          ? await informPayment(session, { amount: null, index: command.index, name: null, raw: text })
          : await confirmReceipt(session, { amount: null, index: command.index, name: null, raw: text });
      }
      case 'list_with': {
        const friends = friendService ? await friendService.listFriends(tag) : [];
        const friend = friends.find((item) => item.apelido && normalizeNickname(item.apelido) === normalizeNickname(command.name));

        return friend
          ? await listMessage(session, { withTag: friend.tag })
          : `Não encontrei o amigo "${command.name}".`;
      }
      case 'inform_payment':
        return await informPayment(session, command);
      case 'confirm_receipt':
        return await confirmReceipt(session, command);
      case 'deny_receipt':
        return await denyReceipt(session, command);
      case 'accept':
        return await acceptCharge(session, command);
      case 'refuse':
        return await refuseCharge(session, command);
      case 'contest':
        return await contestCharge(session, command);
      case 'approve_suggestion':
        return await approveSuggestion(session, command);
      case 'keep':
        return await keepCharge(session, command);
      case 'cancel':
        return await cancelCharge(session, command);
      case 'remind':
        return await remindAgain(session, command);
      case 'silence':
        return await setSilenced(session, command);
      default:
        return null;
    }
  }

  return {
    actOn,
    addChargeCreation,
    buildCharge,
    closeCardCycle,
    executePending,
    forgetNumbers: numbers.forget,
    idGenerator,
    indexFor,
    notedEntry: numbers.noted,
    listCharges,
    numberedOpen,
    process,
    processClosingsFor,
    processDueRemindersFor,
    debtorNotice,
  };
}

module.exports = {
  chargeExpenseId,
  createObligationService,
  parseObligationCommand,
};
