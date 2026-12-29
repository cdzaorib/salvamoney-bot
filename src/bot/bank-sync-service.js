'use strict';

const { createHmac } = require('node:crypto');
const {
  accountSummary,
  categorizeExpense,
  classifyTransaction,
  investmentSummary,
  safeKey,
} = require('../pluggy/transaction-mapper');
const { splitExpensesByPaymentStatus } = require('../services/transaction-store');
const { toCents } = require('./finance-utils');
const { incomeInfo } = require('./financial-planner');
const { userPath } = require('./user-data');

// Sincronização dos dados bancários (Pluggy → Firebase). Só lê do Pluggy.
// Cada transação tem um id fixo, então repetir a sincronização nunca duplica nada.

const EXPENSE_RECONCILE_DAYS = 2;
const INCOME_RECONCILE_DAYS = 3;
const INSTALLMENT_TOLERANCE_CENTS = 2;
const OVERLAP_DAYS = 7;
const MANUAL_HISTORY_MIN = 5;
const WRITE_CHUNK = 300;
const MAX_SYNC_ROUNDS = 3;
const SALARY_MIN = 500;
const SALARY_TOLERANCE = 0.1;
const READY_STATUS = new Set(['UPDATED', 'OUTDATED']);
const NEEDS_USER_STATUS = new Set(['LOGIN_ERROR', 'WAITING_USER_INPUT', 'WAITING_USER_ACTION']);
// Estado local: a conexão existe, mas não foi possível confirmar que pertence a esta pessoa.
const UNVERIFIED_STATUS = 'NAO_RECONHECIDA';
const BANK_ID_PREFIX = 'pg_';

// Identificador opaco enviado ao Pluggy no lugar de telefone, tag ou nome.
function opaqueUserId(tag, secret) {
  return createHmac('sha256', String(secret || '')).update(`pluggy-user:${tag}`).digest('hex').slice(0, 40);
}

function addDays(iso, days) {
  const date = new Date(`${iso}T12:00:00.000Z`);

  date.setUTCDate(date.getUTCDate() + days);

  return date.toISOString().slice(0, 10);
}

function dayDiff(a, b) {
  return Math.round((Date.parse(`${a}T12:00:00.000Z`) - Date.parse(`${b}T12:00:00.000Z`)) / 86400000);
}

function isoDay(value) {
  const match = String(value || '').match(/^\d{4}-\d{2}-\d{2}/);

  return match ? match[0] : null;
}

function emptyImport() {
  return {
    billPaymentCents: 0,
    billPayments: 0,
    expenseCents: 0,
    expenses: 0,
    ignored: 0,
    incomeCents: 0,
    incomes: 0,
    reconciled: 0,
    repeated: 0,
    salaries: [],
  };
}

function createBankSyncService({
  config,
  dateUtils,
  db,
  firebaseOps,
  getCustomCategories,
  logger = console,
  now = () => new Date(),
  pluggyClient,
  userData,
}) {
  const settings = config?.pluggy || {};
  const { ref, update } = firebaseOps;
  const running = new Map();

  function monthKeyOf(iso) {
    return dateUtils.monthKey(new Date(`${iso}T12:00:00.000Z`));
  }

  function today() {
    return dateUtils.todayIso(now());
  }

  function userId(tag) {
    return opaqueUserId(tag, config?.appSecret);
  }

  // Gravações em lotes; os caminhos de um mesmo lançamento ficam sempre no mesmo lote.
  function createWriter() {
    const batches = [{}];

    return {
      add(paths) {
        let current = batches[batches.length - 1];

        if (Object.keys(current).length + Object.keys(paths).length > WRITE_CHUNK) {
          current = {};
          batches.push(current);
        }

        Object.assign(current, paths);
      },
      async flush() {
        for (const batch of batches) {
          if (Object.keys(batch).length) {
            await update(ref(db), batch);
          }
        }
      },
    };
  }

  async function bankData(tag) {
    return (await userData.readChild(tag, 'bancos')) || {};
  }

  function connectedItemIds(data) {
    return Object.entries(data?.itens || {}).filter(([, item]) => item).map(([id]) => id);
  }

  // Meses anteriores sem histórico manual entram na primeira importação (até o limite
  // configurado); onde o usuário já registrava à mão, vale o registro dele.
  async function initialFrom(tag) {
    const todayIso = today();
    const maxDays = Math.min(Math.max(Number(settings.initialDays) || 90, 1), 365);
    let start = `${todayIso.slice(0, 8)}01`;

    for (let step = 0; step < 12; step += 1) {
      const previous = `${addDays(start, -1).slice(0, 8)}01`;

      if (dayDiff(todayIso, previous) > maxDays) {
        break;
      }

      const expenses = Object.values((await userData.readChild(tag, `gastos/${monthKeyOf(previous)}`)) || {});

      if (expenses.filter((expense) => expense && expense.origem !== 'banco').length >= MANUAL_HISTORY_MIN) {
        break;
      }

      start = previous;
    }

    return start;
  }

  async function loadMonths(tag, months) {
    const loaded = {};

    await Promise.all([...months].map(async (month) => {
      const [gastos, entradas, index] = await Promise.all([
        userData.readChild(tag, `gastos/${month}`),
        userData.readChild(tag, `entradas/${month}`),
        userData.readChild(tag, `bancos/transacoes/${month}`),
      ]);

      loaded[month] = { entradas: entradas || {}, gastos: gastos || {}, index: index || {} };
    }));

    return loaded;
  }

  // Lançamentos digitados pelo usuário ainda sem vínculo com o banco.
  function manualPools(loaded) {
    const linked = new Map();
    const expenses = [];
    const incomes = [];

    Object.entries(loaded).forEach(([month, data]) => {
      const typed = Object.entries(data.gastos)
        .filter(([, expense]) => expense && expense.origem !== 'banco' && isoDay(expense.date))
        .map(([id, expense]) => ({ ...expense, id }));

      // Cobrança ainda pendente não saiu da conta: não concilia.
      splitExpensesByPaymentStatus(typed).paidExpenses.forEach((expense) => {
        if (expense.bancoTransacaoId) {
          linked.set(String(expense.bancoTransacaoId), { id: expense.id, month });
          return;
        }

        expenses.push({
          // Numa divisão, o que saiu da conta foi o valor cheio, não só a parte do usuário.
          cents: toCents(expense.valorBruto ?? expense.value),
          date: isoDay(expense.date),
          id: expense.id,
          installment: Number(expense.parcelaTotal) > 1,
          month,
          used: false,
        });
      });

      Object.entries(data.entradas).forEach(([id, entry]) => {
        if (!entry || entry.origem === 'banco' || !isoDay(entry.data)) {
          return;
        }

        if (entry.bancoTransacaoId) {
          linked.set(String(entry.bancoTransacaoId), { id, month });
          return;
        }

        incomes.push({ cents: toCents(entry.valor), date: isoDay(entry.data), id, month, used: false });
      });
    });

    return { expenses, incomes, linked };
  }

  // Mesmo valor em data próxima: escolhe o mais perto, um para um.
  function takeMatch(pool, item, reach) {
    const cents = toCents(item.value);
    let best = null;

    pool.forEach((candidate) => {
      if (candidate.used) {
        return;
      }

      const distance = Math.abs(dayDiff(candidate.date, item.date));
      const sameValue = candidate.cents === cents && distance <= reach;
      // Parcela do cartão: a data da fatura não bate com a da compra, então vale o mês.
      const sameInstallment = Boolean(item.installment) && candidate.installment &&
        candidate.month === (item.month || monthKeyOf(item.date)) &&
        Math.abs(candidate.cents - cents) <= INSTALLMENT_TOLERANCE_CENTS;

      if ((sameValue || sameInstallment) && (!best || distance < best.distance)) {
        best = { candidate, distance };
      }
    });

    if (best) {
      best.candidate.used = true;
    }

    return best?.candidate || null;
  }

  function importedBankExpenses(loaded, { from } = {}) {
    return Object.entries(loaded).flatMap(([month, data]) => Object.entries(data.gastos)
      .filter(([id, expense]) => expense && expense.origem === 'banco' && id.startsWith(BANK_ID_PREFIX) &&
        isoDay(expense.date) && (!from || isoDay(expense.date) >= from))
      .map(([key, expense]) => ({
        date: isoDay(expense.date),
        description: expense.desc,
        id: safeKey(expense.banco?.transacao) || key.slice(BANK_ID_PREFIX.length),
        installment: Number(expense.banco?.parcelas) > 1,
        isNew: false,
        key,
        month,
        value: expense.value,
      })));
  }

  // O registro do usuário fica; o do banco vira só um vínculo.
  function linkExpense(writer, base, { item, month, twin }) {
    const paths = {
      [`${base}/gastos/${twin.month}/${twin.id}/bancoTransacaoId`]: item.id,
      [`${base}/bancos/transacoes/${month}/${item.id}`]: { id: twin.id, m: twin.month, t: 'c' },
    };

    if (!item.isNew) {
      paths[`${base}/gastos/${month}/${item.key}`] = null;
    }

    writer.add(paths);
  }

  // Importa as transações classificadas, conciliando com o que o usuário já registrou.
  async function importTransactions(tag, { accounts, classified, connectedItems, profile, window }) {
    const writer = createWriter();
    const base = userPath(tag);
    const months = new Set([monthKeyOf(window.from), monthKeyOf(today())]);
    const result = emptyImport();
    const fresh = classified.filter((item) => item.kind !== 'ignored');

    classified.filter((item) => item.kind === 'ignored').forEach((item) => {
      result.ignored += 1;

      if (item.reason === 'pagamento_fatura' && item.accountType !== 'CREDIT') {
        result.billPayments += 1;
        result.billPaymentCents += toCents(item.value);
      }
    });
    fresh.forEach((item) => {
      const reach = item.kind === 'income' ? INCOME_RECONCILE_DAYS : EXPENSE_RECONCILE_DAYS;

      [-reach, 0, reach].forEach((days) => months.add(monthKeyOf(addDays(item.date, days))));
    });

    const loaded = await loadMonths(tag, months);
    const indexed = (id) => Object.values(loaded).some((month) => month.index[id]);
    const customCategories = typeof getCustomCategories === 'function' ? await getCustomCategories(tag) : [];
    const accountById = new Map(accounts.map((account) => [account.id, account]));
    const manual = manualPools(loaded);
    // Lançamentos de uma conexão antiga (banco desconectado e conectado de novo): o Pluggy
    // gera ids novos, então o mesmo valor no mesmo dia é o mesmo lançamento, que passa a
    // pertencer à conexão atual em vez de ser importado outra vez.
    const orphan = (record) => record?.origem === 'banco' && record.banco?.item && !connectedItems.has(record.banco.item);
    const orphanExpenses = Object.entries(loaded).flatMap(([month, data]) => Object.entries(data.gastos)
      .filter(([, expense]) => orphan(expense) && isoDay(expense.date))
      .map(([id, expense]) => ({ cents: toCents(expense.value), date: isoDay(expense.date), id, month, used: false })));
    const orphanIncomes = Object.entries(loaded).flatMap(([month, data]) => Object.entries(data.entradas)
      .filter(([, entry]) => orphan(entry) && isoDay(entry.data))
      .map(([id, entry]) => ({ cents: toCents(entry.valor), date: isoDay(entry.data), id, month, used: false })));
    // Gastos do banco: os novos desta rodada e os já importados dentro da janela.
    const bankExpenses = [
      ...fresh.filter((item) => item.kind === 'expense' && !indexed(item.id)).map((item) => ({ ...item, isNew: true })),
      ...importedBankExpenses(loaded, { from: window.from }),
    ].sort((a, b) => a.date.localeCompare(b.date));

    bankExpenses.forEach((item) => {
      const month = item.month || monthKeyOf(item.date);
      const alreadyLinked = item.isNew ? manual.linked.get(item.id) : null;

      if (alreadyLinked) {
        // Vínculo gravado numa rodada anterior que não terminou: só completa o índice.
        writer.add({ [`${base}/bancos/transacoes/${month}/${item.id}`]: { id: alreadyLinked.id, m: alreadyLinked.month, t: 'c' } });
        return;
      }

      const account = accountById.get(item.accountId);
      const source = {
        conta: item.accountId,
        item: account?.itemId || null,
        ...(item.installment ? { parcelas: item.installments } : {}),
        transacao: item.id,
      };
      const repeated = item.isNew ? takeMatch(orphanExpenses, { ...item, installment: false }, 0) : null;

      if (repeated) {
        writer.add({
          [`${base}/gastos/${repeated.month}/${repeated.id}/banco`]: source,
          [`${base}/bancos/transacoes/${month}/${item.id}`]: { id: repeated.id, m: repeated.month, t: 'g' },
        });
        result.repeated += 1;
        return;
      }

      const twin = takeMatch(manual.expenses, { ...item, month }, EXPENSE_RECONCILE_DAYS);

      if (twin) {
        linkExpense(writer, base, { item, month, twin });
        result.reconciled += 1;
        return;
      }

      if (!item.isNew) {
        return;
      }

      writer.add({
        [`${base}/gastos/${month}/${BANK_ID_PREFIX}${item.id}`]: {
          banco: source,
          cat: categorizeExpense({
            category: item.category,
            categoryId: item.categoryId,
            customCategories,
            description: item.searchable || item.description,
          }),
          // Meio do dia da transação, e não a hora da importação.
          createdAt: `${item.date}T12:00:00.000Z`,
          date: item.date,
          desc: item.description,
          importadoEm: now().toISOString(),
          origem: 'banco',
          user: tag,
          value: item.value,
          viaBot: true,
        },
        [`${base}/bancos/transacoes/${month}/${item.id}`]: { t: 'g' },
      });
      result.expenses += 1;
      result.expenseCents += toCents(item.value);
    });

    const typicalIncome = incomeInfo(profile || {}).media;
    const salaryMonths = new Set(Object.entries(loaded)
      .filter(([, data]) => Object.values(data.entradas).some((entry) => entry?.tipo === 'salario'))
      .map(([month]) => month));

    fresh.filter((item) => item.kind === 'income' && !indexed(item.id)).forEach((item) => {
      const month = monthKeyOf(item.date);
      const alreadyLinked = manual.linked.get(item.id);

      if (alreadyLinked) {
        writer.add({ [`${base}/bancos/transacoes/${month}/${item.id}`]: { id: alreadyLinked.id, m: alreadyLinked.month, t: 'c' } });
        return;
      }

      const source = { conta: item.accountId, item: accountById.get(item.accountId)?.itemId || null, transacao: item.id };
      const repeated = takeMatch(orphanIncomes, item, 0);

      if (repeated) {
        writer.add({
          [`${base}/entradas/${repeated.month}/${repeated.id}/banco`]: source,
          [`${base}/bancos/transacoes/${month}/${item.id}`]: { id: repeated.id, m: repeated.month, t: 'e' },
        });
        result.repeated += 1;
        return;
      }

      const twin = takeMatch(manual.incomes, item, INCOME_RECONCILE_DAYS);

      if (twin) {
        writer.add({
          [`${base}/entradas/${twin.month}/${twin.id}/bancoTransacaoId`]: item.id,
          [`${base}/bancos/transacoes/${month}/${item.id}`]: { id: twin.id, m: twin.month, t: 'c' },
        });
        result.reconciled += 1;
        return;
      }

      // Sem a palavra "salário" no extrato: vale o valor parecido com a renda informada,
      // no máximo uma vez por mês.
      const nearIncome = Boolean(typicalIncome) && item.value >= SALARY_MIN && !salaryMonths.has(month) &&
        Math.abs(item.value - typicalIncome) / typicalIncome <= SALARY_TOLERANCE;
      const salary = item.salary || nearIncome;

      writer.add({
        [`${base}/entradas/${month}/${BANK_ID_PREFIX}${item.id}`]: {
          banco: source,
          createdAt: `${item.date}T12:00:00.000Z`,
          data: item.date,
          origem: 'banco',
          rotulo: salary ? (item.salaryLabel || 'salário') : item.description.slice(0, 40).toLowerCase(),
          tipo: salary ? 'salario' : 'outros',
          valor: item.value,
        },
        [`${base}/bancos/transacoes/${month}/${item.id}`]: { t: 'e' },
      });
      result.incomes += 1;
      result.incomeCents += toCents(item.value);

      if (salary) {
        salaryMonths.add(month);
        result.salaries.push({ data: item.date, provavel: !item.salary, valor: item.value });
      }
    });

    await writer.flush();

    return result;
  }

  // Depois que o usuário digita um gasto: se ele já veio do banco, junta os dois.
  // Não consulta o Pluggy; usa só o que já foi importado.
  async function reconcileManual(tag) {
    const todayIso = today();
    const months = new Set([monthKeyOf(todayIso), monthKeyOf(addDays(todayIso, -31))]);
    const loaded = await loadMonths(tag, months);
    const bankExpenses = importedBankExpenses(loaded).sort((a, b) => a.date.localeCompare(b.date));

    if (!bankExpenses.length) {
      return [];
    }

    const manual = manualPools(loaded);
    const writer = createWriter();
    const base = userPath(tag);
    const merged = [];

    bankExpenses.forEach((item) => {
      const twin = takeMatch(manual.expenses, item, EXPENSE_RECONCILE_DAYS);

      if (twin) {
        linkExpense(writer, base, { item, month: item.month, twin });
        merged.push({ date: item.date, description: item.description, value: item.value });
      }
    });

    await writer.flush();

    return merged;
  }

  async function runSync(tag, itemId) {
    const id = safeKey(itemId);
    const data = await bankData(tag);
    const stored = id ? data.itens?.[id] : null;

    if (!stored) {
      return { state: 'unknown' };
    }

    const base = userPath(tag);
    const timestamp = now().toISOString();
    const storedName = stored.conector?.nome || 'Banco';
    let item;

    try {
      item = await pluggyClient.getItem(id);
    } catch (err) {
      if (err.code === 'not_found') {
        await update(ref(db), {
          [`${base}/bancos/itens/${id}/atualizadoEm`]: timestamp,
          [`${base}/bancos/itens/${id}/status`]: 'REMOVIDO',
        });

        return { connectorName: storedName, previousStatus: stored.status || null, state: 'removed', status: 'REMOVIDO' };
      }

      throw err;
    }

    // A conexão precisa ter sido criada com o token emitido para este usuário.
    if (!ownsItem(tag, item)) {
      logger.warn?.('[banco] conexão recusada: não pertence ao usuário.');

      // Fica visível para a pessoa em vez de parecer "atualizando" para sempre.
      await update(ref(db), {
        [`${base}/bancos/itens/${id}/atualizadoEm`]: timestamp,
        [`${base}/bancos/itens/${id}/avisar`]: null,
        [`${base}/bancos/itens/${id}/avisarDesde`]: null,
        [`${base}/bancos/itens/${id}/status`]: UNVERIFIED_STATUS,
      });

      return { connectorName: storedName, previousStatus: stored.status || null, state: 'forbidden', status: UNVERIFIED_STATUS };
    }

    const status = String(item.status || '');
    const connectorName = String(item.connector?.name || storedName).slice(0, 60);
    const multipath = {
      [`${base}/bancos/itens/${id}/atualizadoEm`]: timestamp,
      [`${base}/bancos/itens/${id}/conector`]: { id: item.connector?.id ?? null, nome: connectorName },
      [`${base}/bancos/itens/${id}/consentimentoExpiraEm`]: item.consentExpiresAt ? new Date(item.consentExpiresAt).toISOString() : null,
      [`${base}/bancos/itens/${id}/dadosAtualizadosEm`]: item.lastUpdatedAt ? new Date(item.lastUpdatedAt).toISOString() : null,
      [`${base}/bancos/itens/${id}/erro`]: item.error?.code ? String(item.error.code).slice(0, 60) : null,
      [`${base}/bancos/itens/${id}/status`]: status,
    };
    const common = {
      // "avisar" fica marcado quando o usuário pediu a conexão ou uma atualização.
      announce: stored.avisar === true,
      announceSince: stored.avisar === true ? stored.avisarDesde || null : null,
      connectorName,
      first: !stored.importadoDesde,
      previousStatus: stored.status || null,
      status,
    };

    if (!READY_STATUS.has(status)) {
      await update(ref(db), multipath);

      return { ...common, state: NEEDS_USER_STATUS.has(status) ? 'needs_user' : 'waiting' };
    }

    const accounts = (await pluggyClient.listAccounts(id))
      .map((account) => ({ ...account, id: safeKey(account.id), itemId: id }))
      .filter((account) => account.id);
    const currentIds = new Set(accounts.map((account) => account.id));

    accounts.forEach((account) => {
      multipath[`${base}/bancos/contas/${account.id}`] = accountSummary(account, { now: now() });
    });
    // Contas que o banco deixou de informar para esta conexão saem da lista.
    Object.entries(data.contas || {}).forEach(([accountId, account]) => {
      if (account?.itemId === id && !currentIds.has(accountId)) {
        multipath[`${base}/bancos/contas/${accountId}`] = null;
      }
    });

    const importedFrom = stored.importadoDesde || await initialFrom(tag);
    const todayIso = today();
    const lastDay = isoDay(stored.sincronizadoAte);
    const from = lastDay && addDays(lastDay, -OVERLAP_DAYS) > importedFrom ? addDays(lastDay, -OVERLAP_DAYS) : importedFrom;
    const window = { from, to: addDays(todayIso, 1) };
    const importEnabled = settings.importExpenses !== false && data.preferencias?.importarLancamentos !== false;
    let imported = emptyImport();

    if (importEnabled) {
      const classified = [];

      for (const account of accounts) {
        const transactions = await pluggyClient.listTransactions(account.id, window);

        transactions.forEach((transaction) => {
          classified.push({
            ...classifyTransaction(transaction, account, { toLocalIso: (date) => dateUtils.todayIso(date) }),
            accountType: account.type,
          });
        });
      }

      imported = await importTransactions(tag, {
        accounts,
        classified: classified.filter((entry) => !entry.date || (entry.date >= window.from && entry.date <= window.to)),
        connectedItems: new Set(connectedItemIds(data)),
        profile: await userData.readChild(tag, 'perfilFinanceiro'),
        window,
      });
    }

    let investments = null;

    try {
      investments = await pluggyClient.listInvestments(id);
    } catch (_) {
      // Produto opcional: nem toda conexão informa investimentos.
      investments = null;
    }

    if (investments) {
      const investmentIds = new Set();

      investments.forEach((investment) => {
        const investmentId = safeKey(investment.id);

        if (investmentId) {
          investmentIds.add(investmentId);
          multipath[`${base}/bancos/investimentos/${investmentId}`] = investmentSummary({ ...investment, itemId: id }, { now: now() });
        }
      });
      Object.entries(data.investimentos || {}).forEach(([investmentId, investment]) => {
        if (investment?.itemId === id && !investmentIds.has(investmentId)) {
          multipath[`${base}/bancos/investimentos/${investmentId}`] = null;
        }
      });
    }

    multipath[`${base}/bancos/itens/${id}/avisar`] = null;
    multipath[`${base}/bancos/itens/${id}/avisarDesde`] = null;
    multipath[`${base}/bancos/itens/${id}/importadoDesde`] = importedFrom;
    multipath[`${base}/bancos/itens/${id}/sincronizadoAte`] = todayIso;
    multipath[`${base}/bancos/itens/${id}/ultimaSincronizacao`] = timestamp;
    await update(ref(db), multipath);

    return {
      ...common,
      accounts: accounts.map((account) => accountSummary(account, { now: now() })),
      importEnabled,
      imported,
      importedFrom,
      investments: investments ? investments.length : 0,
      state: 'ok',
    };
  }

  // A conexão só vale se foi criada com o token emitido para este usuário.
  function ownsItem(tag, item) {
    if (!config?.appSecret || !item) {
      return false;
    }

    if (item.clientUserId) {
      // O segredo anterior continua valendo durante a troca (APP_SECRET_OLD).
      return [config.appSecret, config.appSecretOld]
        .filter(Boolean)
        .some((secret) => item.clientUserId === opaqueUserId(tag, secret));
    }

    return settings.allowItemsWithoutUser === true;
  }

  // Junta o resultado de duas rodadas seguidas da mesma conexão.
  function mergeResults(previous, current) {
    if (!previous) {
      return current;
    }

    if (current.state !== 'ok') {
      return previous;
    }

    const imported = { ...current.imported };

    ['expenseCents', 'expenses', 'incomeCents', 'incomes', 'reconciled', 'repeated'].forEach((field) => {
      imported[field] = previous.imported[field] + current.imported[field];
    });
    imported.salaries = [...previous.imported.salaries, ...current.imported.salaries];

    return {
      ...current,
      announce: previous.announce || current.announce,
      announceSince: previous.announceSince || current.announceSince,
      first: previous.first,
      imported,
      previousStatus: previous.previousStatus,
    };
  }

  // Uma sincronização por conexão de cada vez. Pedido que chega no meio faz rodar de novo
  // ao final, para pegar o que mudou enquanto a primeira estava em andamento. Quem chegou
  // no meio recebe o mesmo resultado marcado como "joined": só quem iniciou avisa o usuário.
  async function syncItem(tag, itemId, { direct = false } = {}) {
    const key = `${tag}:${itemId}`;
    const current = running.get(key);

    if (current) {
      current.again = true;
      current.direct = current.direct || direct === true;

      return { ...(await current.promise), joined: true };
    }

    const entry = { again: false, direct: direct === true, promise: null };

    entry.promise = (async () => {
      try {
        let merged = null;

        for (let round = 0; round < MAX_SYNC_ROUNDS; round += 1) {
          entry.again = false;

          const result = await runSync(tag, itemId);

          merged = mergeResults(merged, result);

          if (!entry.again || result.state !== 'ok') {
            break;
          }
        }

        return { ...merged, direct: entry.direct };
      } finally {
        running.delete(key);
      }
    })();
    running.set(key, entry);

    return await entry.promise;
  }

  // Transações apagadas no banco (webhook transactions/deleted).
  async function removeTransactions(tag, transactionIds = []) {
    const ids = new Set((Array.isArray(transactionIds) ? transactionIds : []).map((id) => safeKey(id)).filter(Boolean));

    if (!ids.size) {
      return 0;
    }

    const base = userPath(tag);
    const index = (await userData.readChild(tag, 'bancos/transacoes')) || {};
    const multipath = {};
    let removed = 0;

    Object.entries(index).forEach(([month, entries]) => {
      Object.entries(entries || {}).forEach(([id, entry]) => {
        if (!ids.has(id) || !entry || entry.t === 'x') {
          return;
        }

        // Lançamento herdado de uma conexão anterior guarda o próprio id e mês no índice.
        const recordId = safeKey(entry.id) || `${BANK_ID_PREFIX}${id}`;
        const recordMonth = /^\d{4}_\d{1,2}$/.test(String(entry.m || '')) ? entry.m : month;

        if (entry.t === 'g') {
          multipath[`${base}/gastos/${recordMonth}/${recordId}`] = null;
        } else if (entry.t === 'e') {
          multipath[`${base}/entradas/${recordMonth}/${recordId}`] = null;
        }

        // O índice fica: uma transação apagada não volta a ser importada.
        multipath[`${base}/bancos/transacoes/${month}/${id}`] = { t: 'x' };
        removed += 1;
      });
    });

    if (removed) {
      await update(ref(db), multipath);
    }

    return removed;
  }

  // Apaga os dados de uma conexão. Com keepHistory, gastos e entradas já importados ficam.
  async function removeItemData(tag, itemId, { keepHistory = true } = {}) {
    const id = safeKey(itemId);

    if (!id) {
      return { removed: 0 };
    }

    const base = userPath(tag);
    const data = await bankData(tag);
    const writer = createWriter();
    const accountIds = new Set();
    let removed = 0;

    writer.add({ [`${base}/bancos/itens/${id}`]: null, [`pluggyItems/${id}`]: null });
    Object.entries(data.contas || {}).forEach(([accountId, account]) => {
      if (account?.itemId === id) {
        accountIds.add(accountId);
        writer.add({ [`${base}/bancos/contas/${accountId}`]: null });
      }
    });
    Object.entries(data.investimentos || {}).forEach(([investmentId, investment]) => {
      if (investment?.itemId === id) {
        writer.add({ [`${base}/bancos/investimentos/${investmentId}`]: null });
      }
    });

    if (!keepHistory) {
      const [gastos, entradas] = await Promise.all([userData.readChild(tag, 'gastos'), userData.readChild(tag, 'entradas')]);
      const fromItem = (record) => record?.origem === 'banco' && (record.banco?.item === id || accountIds.has(record.banco?.conta));

      Object.entries(gastos || {}).forEach(([month, items]) => {
        Object.entries(items || {}).forEach(([expenseId, expense]) => {
          if (fromItem(expense)) {
            writer.add({ [`${base}/gastos/${month}/${expenseId}`]: null });
            removed += 1;
          }
        });
      });
      Object.entries(entradas || {}).forEach(([month, items]) => {
        Object.entries(items || {}).forEach(([entryId, entry]) => {
          if (fromItem(entry)) {
            writer.add({ [`${base}/entradas/${month}/${entryId}`]: null });
            removed += 1;
          }
        });
      });
    }

    await writer.flush();

    return { removed };
  }

  return {
    bankData,
    connectedItemIds,
    ownsItem,
    reconcileManual,
    removeItemData,
    removeTransactions,
    syncItem,
    userId,
  };
}

module.exports = {
  BANK_ID_PREFIX,
  NEEDS_USER_STATUS,
  UNVERIFIED_STATUS,
  READY_STATUS,
  addDays,
  createBankSyncService,
  dayDiff,
  opaqueUserId,
};
