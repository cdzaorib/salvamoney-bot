'use strict';

const { randomUUID } = require('node:crypto');
const { parseMoney } = require('../expense-parser');
const { createTransactionStore, isImported, isPendingChargeCommitment, isShared, splitExpensesByPaymentStatus, withPlainName } = require('../services/transaction-store');
const {
  categoriaFinal,
  customCategoryId,
  normalizeCategoryName,
  normalizeCustomCategories,
  validCategories,
} = require('./categories');
const { isoFrom, parseIso } = require('./card-cycle');
const { MESES } = require('./date-utils');
const { expenseRecord, installmentRecords, withoutPlan } = require('./expense-record');
const { MONEY_TEXT, formatDateBr } = require('./finance-utils');
const { takeDate } = require('./relative-date');
const { normalizeText } = require('./text-utils');
const { currentStyle, expenseSaved } = require('./voice');

const JUST_SAVED_MS = 3 * 24 * 60 * 60 * 1000;
const MEANS_LATEST = /\b(?:ultim[oa]|desfaz(?:er)?|cancelar|errado|duplicado|repetido|duas vezes|ja tinha)\b/;
// O que sobra sem as palavras do pedido é o nome do gasto.
const REQUEST_WORDS = new RegExp(`\\b(?:${[
  'apag(?:ar|a|ue)', 'delet(?:ar|a|e)', 'exclu(?:ir|i|a)', 'remov(?:er|e|a)', 'desfaz(?:er)?', 'cancelar', 'errado', 'duplicado', 'repetido',
  'duas vezes', 'lancei', 'anotei', 'registrei', 'coloquei', 'marquei', 'ultim[oa]', 'valor(?:es)?', 'gastos?', 'lancamentos?', 'compras?', 'registros?',
  'ja', 'tinha', 'pago', 'esta', 'foi', 'saiu', 'ficou', 'era', 'isso', 'isto', 'aquilo', 'ess[ea]', 'est[ea]', 'aquel[ea]', 'meus?', 'minhas?',
  'que', 'dos', 'das', 'por favor', 'favor',
].join('|')})\\b`, 'g');

// O que o pedido diz sobre o gasto: a data, o valor e o nome. Sem nada disso, "apagar último" e "lancei
// errado" falam do que acabou de ser anotado.
function readDeletion(text, today) {
  const { date, rest } = takeDate(text, today);
  const message = normalizeText(rest);
  const value = parseMoney((rest.match(new RegExp(MONEY_TEXT, 'i')) || [])[0]);
  const words = message.replace(REQUEST_WORDS, ' ').replace(/[^a-z\s]+/g, ' ').split(/\s+/).filter((word) => word.length >= 3);

  return { date, isLatest: MEANS_LATEST.test(message) && !date && !value && !words.length, value, words };
}

const meansLatest = (text, today) => readDeletion(text, today).isLatest;

function formatMoney(value) {
  return `R$ ${Number(value || 0).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

// O dia que a foto ou a IA leu pode não existir ou ainda não ter chegado. Sem um dia bom, vale hoje.
function purchaseDay(value, today) {
  const iso = String(value || '').replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1').slice(0, 10);
  const { day, monthIndex, year } = parseIso(iso) || {};

  return day && iso === isoFrom(year, monthIndex, day) && iso <= today ? iso : today;
}

function noonOf(iso) {
  return new Date(`${iso}T15:00:00.000Z`);
}

function sumExpenses(expenses) {
  return expenses.reduce((total, expense) => total + Number(expense.value || 0), 0);
}

function categoryLines(expenses, prefix = '') {
  const byCategory = {};

  expenses.forEach((expense) => {
    byCategory[expense.cat || 'Outros'] =
      (byCategory[expense.cat || 'Outros'] || 0) + Number(expense.value || 0);
  });

  return Object.entries(byCategory)
    .sort((a, b) => b[1] - a[1])
    .map(([category, value]) => `${prefix}${category}: ${formatMoney(value)}`);
}

function candidateLine(expense, index) {
  return `${index + 1}. ${expense.desc || 'Gasto'} — ${formatMoney(expense.value)} — ${expense.cat || 'Outros'} — ${expense.date ? formatDateBr(expense.date) : ''}`;
}

function selectionMessage(candidates) {
  return [
    'Encontrei estes gastos parecidos:',
    '',
    ...candidates.map(candidateLine),
    '',
    "Responda com o número do gasto que deseja apagar ou 'cancelar'.",
  ].join('\n');
}

function pendingCandidate(expense, expenseMonthKey) {
  return {
    id: expense.id,
    monthKey: expenseMonthKey,
    desc: expense.desc || 'Gasto',
    value: Number(expense.value || 0),
    cat: expense.cat || 'Outros',
    date: expense.date || '',
    ...(expense.parcelaId ? { parcelaId: expense.parcelaId } : {}),
  };
}

function deletedMessage(expense) {
  if (expense.parcelaId) {
    return [
      '🗑️ Apaguei somente esta parcela:',
      `*${expense.desc || 'Gasto'}* — ${formatMoney(expense.value)} (${expense.cat || 'Outros'})`,
      '',
      'Para apagar as parcelas restantes, envie: apagar parcelas [nome da compra].',
    ].join('\n');
  }

  return `🗑️ Apaguei:
*${expense.desc || 'Gasto'}* — ${formatMoney(expense.value)} (${expense.cat || 'Outros'})
Se foi engano, envie *desfazer*.`;
}

function parseInstallmentDeleteCommand(text) {
  const normalized = normalizeText(text);

  if (!/^(apagar|excluir|remover)\b/.test(normalized)) {
    return null;
  }

  if (!/\b(parcelas?|parcelamento)\b/.test(normalized)) {
    return null;
  }

  const query = normalized
    .replace(/^(apagar|excluir|remover)\b/, '')
    .replace(/\b(todas?|todos?|as|os|da|do|de|das|dos|parcelas?|parcelamento)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return { query };
}

const installmentBaseDescription = (desc) => withoutPlan(desc || 'Gasto parcelado').trim();

function installmentMatchesQuery(installment, query) {
  const words = String(query || '')
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word.length >= 2);

  if (!words.length) {
    return false;
  }

  const searchable = normalizeText(`${installment.desc} ${installment.cat || ''}`);

  return words.every((word) => searchable.includes(word));
}

function groupInstallmentsByParcelaId(expenses) {
  const grouped = new Map();

  expenses.forEach((expense) => {
    if (!expense.parcelaId) {
      return;
    }

    const group = grouped.get(expense.parcelaId) || {
      parcelaId: expense.parcelaId,
      desc: installmentBaseDescription(expense.desc),
      cat: expense.cat || 'Outros',
      total: 0,
      parcelaTotal: Number(expense.parcelaTotal || 0),
      installments: [],
    };

    group.installments.push(expense);
    group.total += Number(expense.value || 0);
    group.parcelaTotal = Math.max(group.parcelaTotal, Number(expense.parcelaTotal || 0));
    grouped.set(expense.parcelaId, group);
  });

  return Array.from(grouped.values()).map((installment) => ({
    ...installment,
    parcelasEncontradas: installment.installments.length,
    parcelaTotal: installment.parcelaTotal || installment.installments.length,
  }));
}

function installmentSelectionLine(installment, index) {
  return `${index + 1}. ${installment.desc} — ${installment.parcelaTotal} parcelas — ${formatMoney(installment.total)} total`;
}

function installmentChoice({ cat, desc, parcelaId, parcelaTotal, parcelasEncontradas, total }) {
  return { cat, desc, parcelaId, parcelaTotal, parcelasEncontradas, total: Math.round(total * 100) / 100 };
}

function installmentSelectionMessage(candidates) {
  const title = candidates.length === 1
    ? 'Encontrei este parcelamento:'
    : 'Encontrei estes parcelamentos:';

  return [
    title,
    '',
    ...candidates.map(installmentSelectionLine),
    '',
    "Responda o número para selecionar ou 'cancelar'.",
  ].join('\n');
}

function installmentConfirmationMessage(installment) {
  return [
    `Tem certeza que deseja apagar as parcelas restantes de ${installment.desc}?`,
    'As parcelas com data anterior a hoje serão preservadas.',
    'Responda SIM para confirmar ou CANCELAR.',
  ].join('\n');
}

function customCategoriesPath(group, user) {
  return `grupos/${group}/usuarios/${user}/categorias`;
}

function customCategoryPath(group, user, id) {
  return `${customCategoriesPath(group, user)}/${id}`;
}

function parseCustomCategoryCommand(text) {
  const original = String(text || '').trim();
  const normalized = normalizeText(original);

  if (['categorias', 'minhas categorias', 'listar categorias', 'ver categorias'].includes(normalized)) {
    return { action: 'list' };
  }

  let match = original.match(/^(?:adicionar|criar|nova|novo)\s+(?:nova\s+)?categoria\s+(.+)$/i) ||
    original.match(/^categoria\s+nova\s+(.+)$/i);

  if (match) {
    const raw = String(match[1] || '').trim();
    const [namePart, wordsPart = ''] = raw.split(/\s+(?:com|para|palavras?|keywords?)\s+/i);
    const name = normalizeCategoryName(namePart);
    const words = wordsPart
      .split(/[,;]/)
      .flatMap((part) => part.split(/\s+e\s+/i))
      .map((word) => word.trim())
      .filter(Boolean);

    return {
      action: 'add',
      name,
      words,
    };
  }

  match = original.match(/^(?:apagar|excluir|remover)\s+categoria\s+(.+)$/i);

  if (match) {
    return {
      action: 'remove',
      name: normalizeCategoryName(match[1]),
    };
  }

  return null;
}

function formatCategoryList(categories) {
  const custom = normalizeCustomCategories(categories);

  if (!custom.length) {
    return [
      `📂 Categorias prontas: ${validCategories().join(', ')}.`,
      '',
      'Você ainda não tem categorias personalizadas. Exemplo:',
      'adicionar categoria Pets com ração, veterinário, petshop',
    ].join('\n');
  }

  return [
    `📂 Categorias prontas: ${validCategories().join(', ')}.`,
    '',
    'Suas categorias personalizadas:',
    '',
    ...custom.map((category, index) => {
      const words = category.palavras
        .filter((word) => normalizeText(word) !== normalizeText(category.nome))
        .join(', ');

      return `${index + 1}. ${category.nome}${words ? ` — ${words}` : ''}`;
    }),
  ].join('\n');
}

function compareExpenseDate(expense, today, currentMonthKey) {
  const date = String(expense?.date || '').slice(0, 10);

  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return date.localeCompare(today);
  }

  const [expenseYear, expenseMonth] = String(expense?.monthKey || '').split('_').map(Number);
  const [currentYear, currentMonth] = String(currentMonthKey || '').split('_').map(Number);

  if ([expenseYear, expenseMonth, currentYear, currentMonth].some((value) => !Number.isFinite(value))) {
    return 0;
  }

  return (expenseYear * 12 + expenseMonth) - (currentYear * 12 + currentMonth);
}

function createExpenseService({
  dateUtils,
  db,
  firebaseOps,
  // Guarda os gastos por um tempo antes de apagar, para a pessoa poder recuperar no painel.
  keepDeleted = async () => {},
  learnedCategory = async () => null,
  now = () => new Date(),
  onCategoryRemoved = async () => {},
  onSaved = async () => {},
  // A fila da pessoa, a mesma do painel: apagar aqui e corrigir lá ao mesmo tempo deixaria um gasto pela metade.
  queue = async (session, task) => await task(),
  remember = async () => {},
  seeMore = '',
  transactionStore: providedTransactionStore,
  // Por que um gasto não pode sair agora: ele é parte de uma conta dividida que ainda está em aberto.
  whyKeep = async () => null,
}) {
  const oneAtATime = (work) => async (session, ...args) => await queue(session, async () => await work(session, ...args));
  const moreLines = seeMore ? `\n\n${seeMore}` : '';
  const dateParts = (date = now()) => dateUtils.dateParts(date);
  const monthKey = (date = now()) => dateUtils.monthKey(date);
  const todayIso = (date = now()) => dateUtils.todayIso(date);
  const { get, ref, remove, set } = firebaseOps;
  const transactionStore = providedTransactionStore || createTransactionStore({
    db,
    firebaseOps,
    monthKey,
  });

  async function getCategoriasPersonalizadas(session) {
    const snap = await get(ref(db, customCategoriesPath(session.group, session.user)));

    return normalizeCustomCategories(snap.val() || {});
  }

  // O que a pessoa ensinou vale mais do que as palavras conhecidas e do que a sugestão da IA.
  async function categoryFor(session, description, suggested) {
    return await learnedCategory(session, description) ||
      categoriaFinal(description, suggested, await getCategoriasPersonalizadas(session));
  }

  async function processarCategoriaPersonalizada(session, text) {
    const command = parseCustomCategoryCommand(text);

    if (!command) {
      return null;
    }

    if (command.action === 'list') {
      return formatCategoryList(await getCategoriasPersonalizadas(session));
    }

    if (!command.name) {
      return 'Informe o nome da categoria. Exemplo: adicionar categoria Pets com ração, veterinário, petshop';
    }

    const id = customCategoryId(command.name);

    if (!id) {
      return 'Informe um nome válido para a categoria.';
    }

    await remember(session, [`categorias/${id}`]);

    if (command.action === 'remove') {
      await remove(ref(db, customCategoryPath(session.group, session.user, id)));
      await onCategoryRemoved(session, command.name);

      return `Categoria ${command.name} removida.`;
    }

    const category = {
      nome: command.name,
      palavras: normalizeCustomCategories([{
        nome: command.name,
        palavras: command.words,
      }])[0]?.palavras || [normalizeText(command.name)],
      createdAt: now().toISOString(),
    };

    await set(ref(db, customCategoryPath(session.group, session.user, id)), category);

    return [
      `Categoria ${command.name} adicionada ✅`,
      '',
      `Vou usar essa categoria quando aparecer: ${category.palavras.join(', ')}`,
    ].join('\n');
  }

  async function getGastosMesComIds(group, user, date) {
    return await transactionStore.listMonthlyExpensesWithIds({ date, group, user });
  }

  async function getResumoTexto(group, user) {
    const items = await getGastosMesComIds(group, user);

    if (!items.length) {
      return 'Nenhum gasto registrado este mês ainda.';
    }

    const { paidExpenses, pendingCommitments } = splitExpensesByPaymentStatus(items);
    const paidTotal = sumExpenses(paidExpenses);
    const pendingTotal = sumExpenses(pendingCommitments);
    const categories = categoryLines(paidExpenses).join(', ') || 'nenhum gasto pago';

    return [
      `Mês: ${MESES[Number(dateParts().month) - 1]}.`,
      `Gastos pagos: ${formatMoney(paidTotal)}.`,
      `Cobranças pendentes: ${formatMoney(pendingTotal)}.`,
      `Total comprometido: ${formatMoney(paidTotal + pendingTotal)}.`,
      `Gastos pagos por categoria: ${categories}.`,
    ].join(' ');
  }

  async function montarResumoFormatado(session) {
    const items = await getGastosMesComIds(session.group, session.user);
    const month = MESES[Number(dateParts().month) - 1];

    if (!items.length) {
      return `📭 Nenhum gasto registrado em ${month} ainda.${moreLines}`;
    }

    const { paidExpenses, pendingCommitments } = splitExpensesByPaymentStatus(items);
    const paidTotal = sumExpenses(paidExpenses);
    const pendingTotal = sumExpenses(pendingCommitments);
    const totalCommitted = paidTotal + pendingTotal;
    const categories = categoryLines(paidExpenses, '  • ').join('\n');
    const recentExpenses = paidExpenses
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 5)
      .map((expense, index) =>
        `  ${index + 1}. ${expense.desc || 'Gasto'} — ${formatMoney(expense.value)} (${expense.cat || 'Outros'})`
      )
      .join('\n');
    const pendingLines = pendingCommitments
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 5)
      .map((expense, index) => `  ${index + 1}. ${expense.desc || 'Cobrança'} — ${formatMoney(expense.value)}`)
      .join('\n');
    // Sem cobrança pendente, o total do mês é só o que foi gasto: as outras duas linhas não dizem nada.
    const lines = [
      `📊 *Resumo de ${month}*`,
      '',
      `💸 *Gastos pagos: ${formatMoney(paidTotal)}*`,
      ...(pendingTotal > 0 ? [
        `⏳ *Cobranças pendentes: ${formatMoney(pendingTotal)}*`,
        `📌 *Total comprometido: ${formatMoney(totalCommitted)}*`,
      ] : []),
    ];

    if (categories) {
      lines.push('', '📂 *Gastos pagos por categoria:*', categories);
    }

    if (recentExpenses) {
      lines.push('', '🧾 *Últimos gastos pagos:*', recentExpenses);
    }

    if (pendingLines) {
      lines.push('', '⏳ *Pendências:*', pendingLines);
    }

    lines.push(
      ...(seeMore ? ['', seeMore] : []),
      '',
      `Para apagar: _apagar último_${deleteExample(paidExpenses[0])}`
    );

    return lines.join('\n');
  }

  // O exemplo de como apagar usa um gasto da própria pessoa, não um modelo com colchetes.
  function deleteExample(expense, { byName = false } = {}) {
    const amount = Number(expense?.value) > 0 ? String(formatMoney(expense.value)).replace('R$ ', '').replace(/,00$/, '') : '';
    const name = byName ? String(expense?.desc || '').trim().split(/\s+/)[0] : '';

    return [amount ? ` ou _apagar ${amount}_` : '', name && amount ? ` ou _apagar ${name}_` : ''].join('').replace(/ ou (_apagar [^_]+_) ou /, ', $1 ou ');
  }

  async function montarListaGastos(session) {
    const items = await getGastosMesComIds(session.group, session.user);
    const month = MESES[Number(dateParts().month) - 1];

    if (!items.length) {
      return `📭 Nenhum gasto registrado em ${month} ainda.`;
    }

    const lines = items
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 10)
      .map((expense, index) =>
        `${index + 1}. ${formatDateBr(expense.date || todayIso()).slice(0, 5)} · ${expense.desc || 'Gasto'}${isPendingChargeCommitment(expense) ? ' (a pagar)' : ''} · ${formatMoney(expense.value)} · ${expense.cat || 'Outros'}`
      );
    // O exemplo é de um gasto que dá para apagar: o de uma conta dividida acompanha a cobrança.
    const [latest] = items.filter((expense) => !isShared(expense)).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    return [
      `🧾 *Últimos gastos de ${month}*`,
      '',
      ...lines,
      '',
      `Para apagar um deles: _apagar último_${deleteExample(latest, { byName: true })}`,
    ].join('\n');
  }

  async function montarResumoHoje(session) {
    const today = todayIso();
    const items = (await getGastosMesComIds(session.group, session.user))
      .filter((item) => item.date === today);

    if (!items.length) {
      return '📭 Nenhum gasto registrado hoje ainda.';
    }

    const { paidExpenses, pendingCommitments } = splitExpensesByPaymentStatus(items);
    const linesOf = (list) => list
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 5)
      .map((item) => `  • ${item.desc || 'Gasto'}: ${formatMoney(item.value)} (${item.cat || 'Outros'})`);

    return [
      '📅 *Gastos de hoje*',
      `💸 *Total: ${formatMoney(sumExpenses(paidExpenses))}*`,
      ...(paidExpenses.length ? ['', ...linesOf(paidExpenses)] : []),
      ...(pendingCommitments.length ? ['', `⏳ *Ainda a pagar: ${formatMoney(sumExpenses(pendingCommitments))}*`, ...linesOf(pendingCommitments)] : []),
      '',
      'Para ver o mês inteiro: _resumo_.',
    ].join('\n');
  }

  async function registrarParcelamento(session, { cartaoId, cartaoNome, desc, parcelas, valor }, referenceDate = now()) {
    const totalCents = Math.round(valor * 100);
    if (!Number.isSafeInteger(totalCents) || totalCents <= 0) {
      return 'Qual foi o valor total? 💸';
    }

    if (!Number.isInteger(parcelas) || parcelas < 2 || parcelas > 60) {
      return 'Parcelas devem ser entre 2 e 60.';
    }

    const category = await categoryFor(session, desc);
    if (totalCents < parcelas) {
      return 'Cada parcela precisa ter pelo menos R$ 0,01.';
    }
    const baseCents = Math.floor(totalCents / parcelas);
    const extraCentCount = totalCents % parcelas;
    const records = installmentRecords({
      at: now().toISOString(), cardId: cartaoId, category, count: parcelas, day: todayIso(referenceDate), desc, planId: randomUUID(), source: 'bot', totalCents, user: session.user,
    });

    for (const expense of records) {
      await transactionStore.saveExpense({ date: noonOf(expense.date), expense, group: session.group, phone: session.phone, user: session.user });
    }

    const last = dateParts(noonOf(records.at(-1).date));
    const chargeLine = extraCentCount
      ? `${extraCentCount}x de ${formatMoney((baseCents + 1) / 100)} + ${parcelas - extraCentCount}x de ${formatMoney(baseCents / 100)}`
      : `${parcelas}x de ${formatMoney(baseCents / 100)}`;

    return `💳 *${desc}* parcelado${cartaoNome ? ` no cartão ${cartaoNome}` : ''}!
💸 Total: ${formatMoney(totalCents / 100)}
📅 ${chargeLine}
📂 Categoria: ${category}

A última parcela está prevista para ${MESES[Number(last.month) - 1].toLowerCase()}/${last.year}.${moreLines}`;
  }

  async function registrarGasto(session, expense, source = 'texto') {
    const value = Number(expense.valor || expense.value || 0);
    const description = String(expense.desc || expense.descricao || 'Gasto').trim();

    if (!value || value <= 0) {
      return 'Qual foi o valor? 💸';
    }

    const category = await categoryFor(session, description, expense.cat);

    const recordedAt = now();
    const today = todayIso(recordedAt);
    const day = purchaseDay(expense.data, today);
    const isToday = day === today;
    // A compra de ontem fica no mês de ontem.
    const date = isToday ? recordedAt : noonOf(day);
    const saved = await transactionStore.saveExpense({
      date,
      group: session.group,
      phone: session.phone,
      user: session.user,
      expense: expenseRecord({
        at: recordedAt.toISOString(), cardId: expense.cartaoId, category, day, desc: description, isCard: expense.conta === 'cartao', source, user: session.user, value,
      }),
    });

    if (saved?.key) {
      await onSaved(session, `gastos/${monthKey(date)}/${saved.key}`);
    }

    return expenseSaved(currentStyle(), {
      card: expense.cartaoNome,
      category,
      date: isToday ? '' : day,
      desc: description,
      extra: seeMore,
      isCard: expense.conta === 'cartao',
      value,
    });
  }

  // Guarda os gastos antes de apagar, para "desfazer" trazer de volta e para o painel recuperar depois.
  async function rememberExpenses(session, expenses) {
    await remember(session, expenses.map(({ id, monthKey: month }) => `gastos/${month}/${id}`));
    await keepDeleted(session, expenses);
  }

  // Lê o gasto de novo: a cobrança pode ter mudado desde que a pessoa viu a lista.
  async function whyKeepSaved(session, id, expenseMonthKey) {
    const saved = await get(ref(db, `${transactionStore.legacyMonthlyExpensesPathByMonthKey(session.group, session.user, expenseMonthKey)}/${id}`));

    return saved.exists() ? await whyKeep(session.user, [saved.val()]) : null;
  }

  // Apaga e devolve null. Quando o gasto não pode sair, não apaga nada e devolve o motivo.
  async function apagarGastoPorId(session, id, expenseMonthKey = monthKey(now())) {
    const reason = await whyKeepSaved(session, id, expenseMonthKey);

    if (reason) {
      return reason;
    }

    await keepDeleted(session, [{ id, monthKey: expenseMonthKey }]);
    await transactionStore.removeExpenseById({
      expenseMonthKey,
      group: session.group,
      id,
      phone: session.phone,
      removePhoneCopy: true,
      user: session.user,
    });

    return null;
  }

  async function whyKeepInstallments(session, { parcelaId }) {
    return await whyKeep(session.user, await transactionStore.listExpensesByParcelaId({ group: session.group, parcelaId, user: session.user }));
  }

  // Os gastos do mês e o que acabou de ser anotado em meses passados, como "paguei o IPVA em janeiro".
  async function listDeletableExpenses(session) {
    const thisMonth = monthKey(now());
    const [current, all] = await Promise.all([
      getGastosMesComIds(session.group, session.user, now()),
      transactionStore.listAllExpensesWithIds({ group: session.group, user: session.user }),
    ]);

    return [
      ...current.map((expense) => ({ ...expense, monthKey: thisMonth })),
      ...all.filter((expense) => expense.monthKey !== thisMonth && expense.date < todayIso() && isJustSaved(expense)),
    ];
  }

  function isJustSaved({ createdAt }) {
    return String(createdAt || '') >= new Date(now().getTime() - JUST_SAVED_MS).toISOString();
  }

  // Apagar só a parcela deste mês deixaria as outras somando nos próximos.
  async function confirmLatestInstallment(session, latest) {
    const expenses = await transactionStore.listAllExpensesWithIds({ group: session.group, user: session.user });
    const [found] = groupInstallmentsByParcelaId(expenses.filter(({ parcelaId }) => parcelaId === latest.parcelaId));
    const installment = { ...installmentChoice(found), inteiro: isJustSaved(latest) };

    return {
      message: installment.inteiro ? [
        `*${installment.desc}* foi parcelado em ${installment.parcelasEncontradas}x, ${formatMoney(installment.total)} no total.`,
        'Apago todas as parcelas?',
        'Responda SIM para confirmar ou CANCELAR.',
      ].join('\n') : installmentConfirmationMessage(installment),
      pendingDelete: { type: 'installment_confirmation', installment },
    };
  }

  // O gasto como ele está agora. Entre a lista e a escolha, o painel pode ter corrigido, mudado de mês ou apagado.
  async function currentOf(session, { id, monthKey: month }) {
    const saved = (await get(ref(db, `${transactionStore.legacyMonthlyExpensesPathByMonthKey(session.group, session.user, month)}/${id}`))).val();

    return saved ? { ...withPlainName(saved), id, monthKey: month }
      : (await transactionStore.listAllExpensesWithIds({ group: session.group, user: session.user })).find((expense) => expense.id === id) || null;
  }

  async function apagarGastoSelecionado(session, chosen) {
    const expense = await currentOf(session, chosen);

    if (!expense) {
      return 'Esse gasto já não está mais na sua lista. Nada mudou.';
    }

    const reason = await whyKeep(session.user, [expense]);

    if (reason) {
      return reason;
    }

    await rememberExpenses(session, [expense]);
    await transactionStore.removeExpenseById({
      group: session.group,
      user: session.user,
      phone: session.phone,
      expenseMonthKey: expense.monthKey,
      id: expense.id,
      removePhoneCopy: true,
    });

    return deletedMessage(expense);
  }

  async function apagarGastoPorTexto(session, text, options = {}) {
    const items = await listDeletableExpenses(session);

    if (!items.length) {
      return '📭 Não encontrei nenhum gasto para apagar neste mês.';
    }

    const { date, isLatest, value: informedValue, words } = readDeletion(text, todayIso());

    // Só vale o último quando a pessoa não disse qual: "já tinha pago a luz" fala da luz.
    if (isLatest) {
      // O que veio do banco entrou de uma vez: entre essas compras, nenhuma é a última.
      // Os gastos de uma lista entram no mesmo instante: o último é o que veio por último.
      const latest = items.filter((item) => !isImported(item))
        .reduce((last, item) => (last && String(last.createdAt || '') > String(item.createdAt || '') ? last : item), null);

      if (!latest) {
        return 'As compras deste mês vieram do banco ou da fatura. Diga qual apagar, como *apagar mercado*.\nPara tirar tudo o que entrou da última vez: *desfazer conciliação* ou *desfazer importação*.';
      }

      const reason = await whyKeep(session.user, [latest]);

      if (reason) {
        return reason;
      }

      if (latest.parcelaId && options.createPendingSelection) {
        return await confirmLatestInstallment(session, latest);
      }

      return await apagarGastoSelecionado(session, latest);
    }

    const similar = items.filter((item) => {
      const description = normalizeText(`${item.desc || ''} ${item.cat || ''}`);

      return (!informedValue || Math.abs(Number(item.value) - informedValue) < 0.01) &&
        (!words.length || words.some((word) => description.includes(word)));
    });
    const sameDay = similar.filter((item) => item.date === date);
    const candidates = date && (sameDay.length || !(informedValue || words.length)) ? sameDay : similar;

    if (!candidates.length) {
      return 'Não encontrei nenhum gasto parecido. Nenhum gasto foi apagado.';
    }

    const reason = candidates.length === 1 ? await whyKeep(session.user, candidates) : null;

    if (reason) {
      return reason;
    }

    if (candidates.length === 1 && candidates[0].parcelaId && isJustSaved(candidates[0]) && options.createPendingSelection) {
      return await confirmLatestInstallment(session, candidates[0]);
    }

    const selectedCandidates = candidates
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 5)
      .map((expense) => pendingCandidate(expense, expense.monthKey));

    if (!options.createPendingSelection) {
      return selectionMessage(selectedCandidates);
    }

    return {
      message: selectionMessage(selectedCandidates),
      pendingDelete: {
        type: 'expense_selection',
        candidates: selectedCandidates,
      },
    };
  }

  async function buscarParcelamentosParaApagar(session, text, options = {}) {
    const command = parseInstallmentDeleteCommand(text);

    if (!command) {
      return null;
    }

    const installments = groupInstallmentsByParcelaId(
      await transactionStore.listAllExpensesWithIds({
        group: session.group,
        user: session.user,
      })
    )
      .filter((installment) => installmentMatchesQuery(installment, command.query))
      .sort((a, b) => String(a.desc).localeCompare(String(b.desc)))
      .slice(0, 5)
      .map(installmentChoice);

    if (!installments.length) {
      return 'Não encontrei nenhum parcelamento parecido. Nenhum gasto foi apagado.';
    }

    const reason = installments.length === 1 ? await whyKeepInstallments(session, installments[0]) : null;

    if (reason) {
      return reason;
    }

    if (!options.createPendingSelection) {
      return installmentSelectionMessage(installments);
    }

    return {
      message: installmentSelectionMessage(installments),
      pendingDelete: {
        type: 'installment_selection',
        candidates: installments,
      },
    };
  }

  async function apagarParcelamentoSelecionado(session, installment) {
    const { parcelaId } = installment;
    const reason = await whyKeepInstallments(session, installment);

    if (reason) {
      return reason;
    }

    const shouldRemoveExpense = (expense) => installment.inteiro === true || compareExpenseDate(expense, todayIso(), monthKey()) >= 0;

    await rememberExpenses(session, (await transactionStore.listExpensesByParcelaId({ group: session.group, parcelaId, user: session.user }))
      .filter(shouldRemoveExpense));

    const removed = await transactionStore.removeExpensesByParcelaId({
      group: session.group,
      user: session.user,
      phone: session.phone,
      parcelaId,
      removePhoneCopy: true,
      shouldRemoveExpense,
    });

    if (!removed.length) {
      return [
        'Não encontrei parcelas restantes para apagar.',
        `As parcelas anteriores de *${installment.desc || 'Gasto parcelado'}* foram preservadas.`,
      ].join('\n');
    }

    if (installment.inteiro) {
      return `🗑️ Apaguei as ${removed.length} parcelas de *${installment.desc}*.`;
    }

    return [
      `🗑️ Apaguei ${removed.length} parcela(s) restante(s) do parcelamento:`,
      `*${installment.desc || 'Gasto parcelado'}*`,
      '',
      'As parcelas anteriores foram preservadas.',
    ].join('\n');
  }

  return {
    apagarGastoPorId: oneAtATime(apagarGastoPorId),
    apagarGastoSelecionado: oneAtATime(apagarGastoSelecionado),
    apagarGastoPorTexto: oneAtATime(apagarGastoPorTexto),
    apagarParcelamentoSelecionado: oneAtATime(apagarParcelamentoSelecionado),
    buscarParcelamentosParaApagar,
    categoryFor,
    installmentConfirmationMessage,
    getGastosMesComIds,
    getCategoriasPersonalizadas,
    getResumoTexto,
    montarListaGastos,
    montarResumoFormatado,
    montarResumoHoje,
    processarCategoriaPersonalizada,
    registrarGasto,
    registrarParcelamento,
    // A cópia do gasto guardada pelo telefone: sai junto com ele.
    removeCopy: async ({ phone }, { id, monthKey: expenseMonthKey }) => await transactionStore.removeCopyByPhone({ expenseMonthKey, id, phone }),
  };
}

module.exports = {
  MEANS_LATEST,
  createExpenseService,
  meansLatest,
};
