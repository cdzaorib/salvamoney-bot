'use strict';

const { parseMoney } = require('../expense-parser');
const { createTransactionStore, splitExpensesByPaymentStatus } = require('../services/transaction-store');
const { DEFAULT_GROUP, normalizeAccessTag } = require('../services/user-service');
const { detectarCategoria, validCategories } = require('./categories');
const { normalizeText } = require('./text-utils');

const MONTH_WORDS = /^(?:mes|meses|total|tudo|geral|(?:os |todos os )?(?:meus )?gastos?|orcamento|mensal)\b/;
const ALERT_REQUIRED_MESSAGE = 'Para isso você precisa estar na sua conta. Envie *entrar* para voltar ou *criar conta* para começar.';
const MONEY_PATTERN = /(?:R\$\s*)?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:[,.]\d{1,2})?/i;

const CATEGORY_ALIASES = [{
  category: 'Alimentação',
  terms: ['alimentacao', 'comida', 'delivery', 'ifood', 'mercado', 'restaurante', 'supermercado'],
}, {
  category: 'Transporte',
  terms: ['99', 'combustivel', 'gasolina', 'onibus', 'taxi', 'transporte', 'uber'],
}, {
  category: 'Academia',
  terms: ['academia', 'gym', 'musculacao', 'pilates'],
}, {
  category: 'Roupas',
  terms: ['roupa', 'roupas', 'sapato', 'tenis', 'vestuario'],
}, {
  category: 'Lazer',
  terms: ['cinema', 'jogo', 'lazer', 'netflix', 'show'],
}, {
  category: 'Saúde',
  terms: ['farmacia', 'medico', 'remedio', 'saude'],
}, {
  category: 'Moradia',
  terms: ['aluguel', 'casa', 'condominio', 'moradia'],
}];

function normalizedCommand(value) {
  return normalizeText(value).trim().replace(/[?!.]+$/g, '').replace(/\s+/g, ' ');
}

function formatMoney(value) {
  return `R$ ${Number(value || 0).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function normalizeMoneyValue(raw) {
  const clean = String(raw || '')
    .replace(/R\$/gi, '')
    .replace(/\s/g, '')
    .trim();

  if (/^\d{1,3}(?:\.\d{3})+$/.test(clean)) {
    return Number(clean.replace(/\./g, ''));
  }

  return parseMoney(clean);
}

function extractLimit(text) {
  const match = String(text || '').match(MONEY_PATTERN);

  if (!match) {
    return null;
  }

  const value = normalizeMoneyValue(match[0]);

  return Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
}

function removeLimitText(command) {
  return command.replace(new RegExp(`(?:\\b(?:mais |acima |passar )?(?:d[eo]s?|que|do que) )?${MONEY_PATTERN.source}`, 'i'), ' ').replace(/\s+/g, ' ').trim();
}

// O nome exato de uma categoria, pronta ou criada pela pessoa, vale antes dos apelidos.
function resolveCategory(value, customCategories = {}) {
  const spaced = (text) => ` ${normalizeText(text).replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const isNamed = (name) => spaced(value).includes(spaced(name));
  const named = validCategories(customCategories).filter(isNamed).sort((a, b) => b.length - a.length)[0];

  return named || CATEGORY_ALIASES.find(({ terms }) => terms.some(isNamed))?.category || null;
}

function isAlertListCommand(command) {
  return ['alertas', 'listar alertas', 'meus alertas'].includes(command);
}

function parseAlertRemoveCommand(command) {
  const match = command.match(/^(remover|apagar|excluir)\s+alerta(?:\s+(.+))?$/);

  if (!match) {
    return null;
  }

  const query = String(match[2] || '').trim();

  return {
    action: 'remove',
    index: /^\d+$/.test(query) ? Number(query) : null,
    query,
  };
}

function looksLikeAlertCreateCommand(command) {
  return /^me avise\b/.test(command) ||
    /^(criar\s+)?alerta\b/.test(command) ||
    /^limite\b/.test(command);
}

// "Mais de 200 com games": sem saber o que é "games", o aviso não pode virar um limite do mês todo.
function limitTarget(commandWithoutLimit) {
  const [, target] = commandWithoutLimit.match(/\b(?:com|em|para|pra|no|na|de) (?:o |a )?([a-z0-9][a-z0-9 ]{1,29})$/) || [];

  return target && !MONTH_WORDS.test(target) ? target : null;
}

function parseAlertCreateCommand(command, customCategories) {
  if (!looksLikeAlertCreateCommand(command)) {
    return null;
  }

  const limit = extractLimit(command);

  if (!limit) {
    return {
      action: 'create',
      error: 'Informe um limite positivo. Exemplo: alerta de 300 para alimentação',
    };
  }

  const commandWithoutLimit = removeLimitText(command);
  const target = limitTarget(commandWithoutLimit);
  const detected = target ? detectarCategoria(target, customCategories) : 'Outros';
  const category = resolveCategory(commandWithoutLimit, customCategories) || (detected === 'Outros' ? null : detected);

  if (target && !category) {
    return {
      action: 'create',
      error: `Não conheço a categoria *${target}*. Veja as que existem: *minhas categorias*. Para criar a sua: *criar categoria ${target}*.`,
    };
  }

  return {
    action: 'create',
    alerta: category
      ? {
          tipo: 'categoria',
          categoria: category,
          limite: limit,
        }
      : {
          tipo: 'orcamento_mensal',
          limite: limit,
        },
  };
}

function parseAlertCommand(text, customCategories = {}) {
  const command = normalizedCommand(text);

  if (isAlertListCommand(command)) {
    return {
      action: 'list',
    };
  }

  return parseAlertRemoveCommand(command) || parseAlertCreateCommand(command, customCategories);
}

function alertasPath(session) {
  const tag = normalizeAccessTag(session?.tag || session?.user);

  return `grupos/${DEFAULT_GROUP}/usuarios/${tag}/alertas`;
}

function alertaPath(session, id) {
  return `${alertasPath(session)}/${id}`;
}

function isActiveAlert(alerta) {
  return alerta && alerta.ativo !== false;
}

function alertLine(alerta, index) {
  const name = alerta.tipo === 'categoria' ? alerta.categoria || 'Categoria' : 'Orçamento mensal';
  const spent = Number.isFinite(alerta.total) ? ` · ${formatMoney(alerta.total)} até agora` : '';

  return `${index + 1}. ${name} acima de ${formatMoney(alerta.limite)}${spent}`;
}

function createdAlertMessage(alerta, { changed, total }) {
  return [
    `Alerta ${changed ? 'atualizado' : 'criado'} ✅`,
    alerta.tipo === 'categoria'
      ? `Vou te avisar quando ${alerta.categoria} passar de ${formatMoney(alerta.limite)} no mês.`
      : `Vou te avisar quando seus gastos do mês passarem de ${formatMoney(alerta.limite)}.`,
    ...(total > 0 ? [`Neste mês ${total > alerta.limite ? 'já passou: são' : 'são'} ${formatMoney(total)} até agora.`] : []),
  ].join('\n');
}

function listAlertsMessage(alertas) {
  if (!alertas.length) {
    return 'Você ainda não tem alertas ativos.';
  }

  return [
    'Seus alertas ativos:',
    ...alertas.map(alertLine),
  ].join('\n');
}

function removedAlertMessage(alerta) {
  if (alerta.tipo === 'categoria') {
    return `Alerta de ${alerta.categoria || 'categoria'} removido.`;
  }

  return 'Alerta de orçamento mensal removido.';
}

function ambiguousAlertMessage(alertas) {
  return [
    'Encontrei mais de um alerta:',
    ...alertas.map(alertLine),
    '',
    'Envie o número. Exemplo: remover alerta 1',
  ].join('\n');
}

function categoryTotal(expenses, category) {
  const normalizedCategory = normalizeText(category);

  return expenses
    .filter((expense) => normalizeText(expense.cat || 'Outros') === normalizedCategory)
    .reduce((total, expense) => total + Number(expense.value || 0), 0);
}

function monthlyTotal(expenses) {
  return expenses.reduce((total, expense) => total + Number(expense.value || 0), 0);
}

function triggerMessage(alerta, total) {
  if (alerta.tipo === 'categoria') {
    return [
      'Alerta financeiro ⚠️',
      `Você passou de ${formatMoney(alerta.limite)} em ${alerta.categoria} neste mês.`,
      `Total atual: ${formatMoney(total)}.`,
    ].join('\n');
  }

  return [
    'Alerta financeiro ⚠️',
    `Seus gastos do mês passaram de ${formatMoney(alerta.limite)}.`,
    `Total atual: ${formatMoney(total)}.`,
  ].join('\n');
}

function totalFor({ categoria, tipo }, expenses) {
  return tipo === 'categoria' ? categoryTotal(expenses, categoria) : monthlyTotal(expenses);
}

function sortAlerts(alertas) {
  return [...alertas].sort((a, b) =>
    String(a.createdAt || '').localeCompare(String(b.createdAt || '')) ||
    String(a.id || '').localeCompare(String(b.id || ''))
  );
}

function createAlertService({
  dateUtils,
  db,
  firebaseOps,
  now = () => new Date().toISOString(),
  // Um limite acabou de passar: entra nos avisos da conta (src/bot/account-notices.js).
  onPassed = async () => {},
  remember = async () => {},
  transactionStore: providedTransactionStore,
}) {
  const { get, push, ref, update } = firebaseOps;
  const transactionStore = providedTransactionStore || createTransactionStore({
    db,
    firebaseOps: { get, push, ref },
    monthKey: dateUtils.monthKey,
  });

  function hasValidAccessSession(session) {
    const tag = normalizeAccessTag(session?.tag || session?.user);

    return Boolean(tag && session?.group === DEFAULT_GROUP && session?.user === tag);
  }

  async function listAlerts(session) {
    const snap = await get(ref(db, alertasPath(session)));

    return sortAlerts(
      Object.entries(snap.val() || {})
        .map(([id, alerta]) => ({ id, ...alerta }))
        .filter(isActiveAlert)
    );
  }

  async function readCategories(session) {
    const tag = normalizeAccessTag(session?.tag || session?.user);

    return (await get(ref(db, `grupos/${DEFAULT_GROUP}/usuarios/${tag}/categorias`))).val() || {};
  }

  async function withTotals(session, alertas) {
    const expenses = alertas.length ? await monthExpenses(session) : [];

    return alertas.map((alerta) => ({ ...alerta, total: totalFor(alerta, expenses) }));
  }

  // Só o que já foi gasto. A parte de uma conta dividida entra quando for paga, como no resumo do mês.
  async function monthExpenses(session) {
    return splitExpensesByPaymentStatus(await transactionStore.listMonthlyExpensesWithIds({
      date: new Date(now()),
      group: DEFAULT_GROUP,
      user: normalizeAccessTag(session.tag || session.user),
    })).paidExpenses;
  }

  async function createAlert(session, alerta) {
    const timestamp = new Date(now()).toISOString();
    const sameTarget = ({ categoria = '', tipo }) => tipo === alerta.tipo && normalizeText(categoria) === normalizeText(alerta.categoria || '');
    const current = (await listAlerts(session)).find(sameTarget);

    // Dois avisos para a mesma categoria mandariam a mesma mensagem duas vezes.
    if (current) {
      await remember(session, [`alertas/${current.id}`]);
      await update(ref(db, alertaPath(session, current.id)), { limite: alerta.limite, ultimoDisparoMes: null, updatedAt: timestamp });
    } else {
      const { key } = (await push(ref(db, alertasPath(session)), { ...alerta, ativo: true, createdAt: timestamp, updatedAt: timestamp })) || {};

      await remember(session, key ? [`alertas/${key}`] : [], { isNew: true });
    }

    return createdAlertMessage(alerta, { changed: Boolean(current), total: totalFor(alerta, await monthExpenses(session)) });
  }

  async function deactivateAlert(session, alerta) {
    await remember(session, [`alertas/${alerta.id}`]);
    await update(ref(db, alertaPath(session, alerta.id)), {
      ativo: false,
      updatedAt: new Date(now()).toISOString(),
    });

    return removedAlertMessage(alerta);
  }

  async function removeAlert(session, command, customCategories) {
    const alertas = await listAlerts(session);

    if (!alertas.length) {
      return 'Você ainda não tem alertas ativos.';
    }

    if (command.index) {
      const selected = alertas[command.index - 1];

      return selected
        ? await deactivateAlert(session, selected)
        : 'Não encontrei esse alerta ativo.';
    }

    const category = resolveCategory(command.query, customCategories);
    const monthly = /\b(orcamento|mensal|mes)\b/.test(normalizeText(command.query));
    const candidates = alertas.filter((alerta) => {
      if (category) {
        return alerta.tipo === 'categoria' && normalizeText(alerta.categoria) === normalizeText(category);
      }

      return monthly && alerta.tipo === 'orcamento_mensal';
    });

    if (!candidates.length) {
      return 'Não encontrei esse alerta ativo.';
    }

    if (candidates.length > 1) {
      return ambiguousAlertMessage(candidates);
    }

    return await deactivateAlert(session, candidates[0]);
  }

  async function processarComandoAlerta(session, text) {
    const isAlert = parseAlertCommand(text);

    if (!isAlert) {
      return null;
    }

    if (!hasValidAccessSession(session)) {
      return ALERT_REQUIRED_MESSAGE;
    }

    const customCategories = isAlert.action === 'list' ? {} : await readCategories(session);
    const command = parseAlertCommand(text, customCategories);

    if (command.error) {
      return command.error;
    }

    if (command.action === 'list') {
      return listAlertsMessage(await withTotals(session, await listAlerts(session)));
    }

    if (command.action === 'remove') {
      return await removeAlert(session, command, customCategories);
    }

    if (command.action === 'create') {
      return await createAlert(session, command.alerta);
    }

    return null;
  }

  async function verificarAlertas(session) {
    if (!hasValidAccessSession(session)) {
      return [];
    }

    const alertas = await listAlerts(session);
    const referenceDate = new Date(now());
    const currentMonthKey = dateUtils.monthKey(referenceDate);
    const pendingAlerts = alertas.filter((alerta) => alerta.ultimoDisparoMes !== currentMonthKey);

    if (!pendingAlerts.length) {
      return [];
    }

    const expenses = await monthExpenses(session);
    const messages = [];

    for (const alerta of pendingAlerts) {
      const total = totalFor(alerta, expenses);

      if (total <= Number(alerta.limite || 0)) {
        continue;
      }

      await update(ref(db, alertaPath(session, alerta.id)), {
        ultimoDisparoMes: currentMonthKey,
        updatedAt: new Date(now()).toISOString(),
      });
      messages.push(triggerMessage(alerta, Math.round(total * 100) / 100));
      await onPassed(session, alerta, Math.round(total * 100) / 100);
    }

    return messages;
  }

  // O texto de um limite que continua passado, com o total de agora. Null: o gasto foi corrigido, ou o limite mudou.
  async function passedText(session, id) {
    const [alerta] = await withTotals(session, (await listAlerts(session)).filter((item) => item.id === id));

    return alerta && alerta.total > Number(alerta.limite || 0) ? triggerMessage(alerta, Math.round(alerta.total * 100) / 100) : null;
  }

  return {
    passedText,
    processarComandoAlerta,
    verificarAlertas,
  };
}

module.exports = {
  ALERT_REQUIRED_MESSAGE,
  createAlertService,
  parseAlertCommand,
};
