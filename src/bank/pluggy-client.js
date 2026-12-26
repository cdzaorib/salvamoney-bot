'use strict';

const { createHash } = require('node:crypto');
const { addDaysIso, addMonthsIso } = require('../bot/card-cycle');
const { MAX_INSTALLMENTS, merchantKey, parseInstallment } = require('./merchant');

const PLUGGY_URL = 'https://api.pluggy.ai';
const TIMEOUT_MS = 25000;
const MAX_ACCOUNTS = 10;
const MAX_PAGES = 20;
const MAX_DESCRIPTION = 120;
// Quem data todas as parcelas no dia da compra só aparece buscando desde a compra.
const CARD_LOOKBACK_MONTHS = 11;
const DATE_BR = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });
const TRANSFER_OPERATIONS = new Set(['DOC', 'PIX', 'TED', 'TRANSFERENCIA_MESMA_INSTITUICAO']);

function shortHash(value, size = 24) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, size);
}

function digits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

// Data pura ou meia-noite UTC já é o dia do extrato; com horário, vale o dia no Brasil.
function calendarDate(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    return null;
  }

  return /^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.0+)?Z)?$/.test(value)
    ? value.slice(0, 10)
    : DATE_BR.format(new Date(value));
}

function moneyCents(value) {
  const cents = typeof value === 'number' ? Math.round(value * 100) : NaN;

  return Number.isSafeInteger(cents) ? cents : null;
}

function cleanText(value, size = MAX_DESCRIPTION) {
  return typeof value === 'string'
    ? value.replace(/[\p{C}_~`]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, size)
    : '';
}

function person(name, document) {
  const cleanName = cleanText(name, 80);
  const cleanDocument = digits(document);

  return cleanName || cleanDocument ? { document: cleanDocument, name: cleanName } : null;
}

function installmentOf(raw, kind) {
  const meta = raw.creditCardMetadata || {};
  const num = Number(meta.installmentNumber);
  const total = Number(meta.totalInstallments);
  const parsed = Number.isInteger(num) && Number.isInteger(total) && total >= 2 && total <= MAX_INSTALLMENTS &&
    num >= 1 && num <= total
    ? { num, total }
    : parseInstallment(raw.description, { allowBare: kind === 'CREDIT' });

  return parsed && kind === 'CREDIT' ? { ...parsed, compra: calendarDate(meta.purchaseDate) } : null;
}

// Alguns bancos repetem a data da compra em todas as parcelas: a 5/10 pertence a
// quatro meses depois, não ao mês da compra.
function chargeDate(raw, installment) {
  const date = calendarDate(raw.date);

  if (!date || !installment || installment.num === 1) {
    return date;
  }

  const posted = calendarDate(raw.creditCardMetadata?.billPostDate);

  if (posted) {
    return posted;
  }

  return installment.compra && installment.compra === date
    ? addMonthsIso(date, installment.num - 1)
    : date;
}

// Mesmo caso, quando o banco não informa a data da compra: a 1/10 e a 2/10 vêm no
// mesmo dia. Sem a primeira junto é antecipação de parcelas, e a data está certa.
function spreadInstallments(rows) {
  const planKey = (row) => [row.account, merchantKey(row.description), row.parcela.total, row.date].join('|');
  const plans = new Map();

  rows.filter((row) => row.parcela && !row.parcela.compra).forEach((row) => {
    const plan = plans.get(planKey(row)) || new Set();

    plans.set(planKey(row), plan.add(row.parcela.num));
  });

  return rows.map((row) => {
    const nums = row.parcela && !row.parcela.compra ? plans.get(planKey(row)) : null;

    return nums?.has(1) && nums.size > 1
      ? { ...row, date: addMonthsIso(row.date, row.parcela.num - 1), parcela: { ...row.parcela, compra: row.date } }
      : row;
  });
}

function describe(raw, counterpart) {
  const description = cleanText(raw.description) || cleanText(raw.descriptionRaw);

  // "PIX ENVIADO" sozinho não diz nada: o nome de quem recebeu identifica a compra.
  return counterpart?.name && !merchantKey(description)
    ? cleanText(`${description} - ${counterpart.name}`)
    : description;
}

function normalizeRow(raw, account) {
  if (raw?.accountId !== account.id || typeof raw.id !== 'string' || !['DEBIT', 'CREDIT'].includes(raw.type)) {
    return null;
  }

  // Compra pendente no cartão é a fatura ainda aberta e já é gasto. Na conta, é só
  // agendamento ou bloqueio e pode nem acontecer.
  if (raw.status === 'PENDING' && account.kind !== 'CREDIT') {
    return null;
  }

  const amount = moneyCents(raw.currencyCode === 'BRL' ? raw.amount : raw.amountInAccountCurrency);
  const parcela = installmentOf(raw, account.kind);
  const date = chargeDate(raw, parcela);

  if (!date) {
    return null;
  }

  if (!amount) {
    return raw.currencyCode === 'BRL' ? null : { date, semValor: true };
  }

  const flow = raw.type === 'DEBIT' ? 'saida' : 'entrada';
  const payment = raw.paymentData || {};
  const other = flow === 'saida' ? payment.receiver : payment.payer;
  const counterpart = person(other?.name || raw.merchant?.name || raw.merchant?.businessName, other?.documentNumber?.value);
  const operation = cleanText(raw.operationType, 60).toUpperCase();
  const category = cleanText(raw.category, 80);

  return {
    account: account.key,
    category,
    cents: Math.abs(amount),
    counterpart,
    date,
    description: describe(raw, counterpart),
    flow,
    holder: account.holder,
    kind: account.kind,
    key: shortHash(raw.id),
    open: raw.status === 'PENDING',
    operation,
    otherCredit: cleanText(raw.creditCardMetadata?.otherCreditsType, 40).toUpperCase(),
    parcela,
    transfer: TRANSFER_OPERATIONS.has(operation) || /^(?:PIX|TED|DOC)$/i.test(payment.paymentMethod || '') ||
      /^(?:transfer|same person)/i.test(category),
  };
}

function normalizeAccount(raw, item) {
  const kind = raw?.type;

  if (typeof raw?.id !== 'string' || raw.itemId !== item.id ||
      !(kind === 'BANK' || (kind === 'CREDIT' && raw.subtype === 'CREDIT_CARD'))) {
    return null;
  }

  return {
    balanceCents: kind === 'BANK' && (raw.currencyCode ?? 'BRL') === 'BRL' ? moneyCents(raw.balance) : null,
    closingDate: calendarDate(raw.creditData?.balanceCloseDate),
    dueDate: calendarDate(raw.creditData?.balanceDueDate),
    holder: person(raw.owner, raw.taxNumber),
    id: raw.id,
    // Item e conta ganham novo id quando a autorização anual é renovada; o número não muda.
    key: shortHash([kind, item.connector?.id ?? '', cleanText(raw.number, 60) || raw.id], 12),
    kind,
    name: cleanText(raw.marketingName, 40) || cleanText(raw.name, 40) || (kind === 'BANK' ? 'Conta' : 'Cartão'),
    savings: raw.subtype === 'SAVINGS_ACCOUNT',
  };
}

function normalizeBill(raw, account) {
  const dueDate = calendarDate(raw?.dueDate);
  const totalCents = moneyCents(raw?.totalAmount);

  if (!dueDate || totalCents === null || (raw.totalAmountCurrencyCode && raw.totalAmountCurrencyCode !== 'BRL')) {
    return null;
  }

  return {
    account: account.key,
    closingDate: calendarDate(raw.billClosingDate),
    dueDate,
    payments: (Array.isArray(raw.payments) ? raw.payments : [])
      .map((payment) => ({ cents: moneyCents(payment?.amount), date: calendarDate(payment?.paymentDate) }))
      .filter((payment) => payment.cents > 0 && payment.date),
    totalCents: Math.max(totalCents, 0),
  };
}

function nextCursor(next) {
  if (!next) {
    return null;
  }

  try {
    return new URL(next, PLUGGY_URL).searchParams.get('after') || null;
  } catch {
    return null;
  }
}

// Consulta somente leitura. Nada do que volta daqui é gravado ou escrito em log.
function createPluggyClient({ fetchImpl = fetch, now = () => new Date(), timeoutMs = TIMEOUT_MS } = {}) {
  async function request(path, { body, headers, signal }) {
    const response = await fetchImpl(PLUGGY_URL + path, {
      body,
      headers,
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal,
    });

    if (!response.ok) {
      throw new Error('Falha na consulta ao Pluggy.');
    }

    return await response.json();
  }

  async function listMovements(account, period, read) {
    const from = account.kind === 'CREDIT' ? addMonthsIso(period.from, -CARD_LOOKBACK_MONTHS) : period.from;
    const query = new URLSearchParams({ accountId: account.id, dateFrom: from, dateTo: period.queryTo });
    const cursors = new Set();
    const found = new Map();
    let partial = true;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const data = await read(`/v2/transactions?${query}`);

      if (!Array.isArray(data?.results)) {
        throw new Error('Movimentações indisponíveis.');
      }

      data.results.forEach((raw) => {
        const row = normalizeRow(raw, account);

        if (row) {
          found.set(row.key || raw.id, row);
        }
      });

      const cursor = nextCursor(data.next);

      if (!cursor || cursors.has(cursor)) {
        partial = Boolean(data.next);
        break;
      }

      cursors.add(cursor);
      query.set('after', cursor);
    }

    const inPeriod = ({ date }) => date >= period.from && date <= period.to;
    const all = [...found.values()];

    return {
      missingValue: all.filter((row) => row.semValor && inPeriod(row)).length,
      partial,
      rows: spreadInstallments(all.filter((row) => !row.semValor)).filter(inPeriod),
    };
  }

  // Nem todo banco publica faturas; sem elas a conciliação continua valendo.
  async function listBills(account, read) {
    try {
      const data = await read(`/bills?${new URLSearchParams({ accountId: account.id })}`);

      return (Array.isArray(data?.results) ? data.results : [])
        .map((raw) => normalizeBill(raw, account))
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  async function readItem(itemId, period, read) {
    const item = await read(`/items/${encodeURIComponent(itemId)}`);
    const expires = item?.consentExpiresAt ? Date.parse(item.consentExpiresAt) : null;

    if (item?.id !== itemId || !['UPDATED', 'UPDATING'].includes(item.status) ||
        (expires !== null && !(expires > now().getTime()))) {
      return { problem: 'autorizacao' };
    }

    const { results } = await read(`/accounts?${new URLSearchParams({ itemId })}`);

    if (!Array.isArray(results)) {
      throw new Error('Contas indisponíveis.');
    }

    const accounts = results.map((raw) => normalizeAccount(raw, item)).filter(Boolean);

    if (!accounts.length) {
      return { problem: 'sem_contas' };
    }

    const loaded = await Promise.all(accounts.slice(0, MAX_ACCOUNTS).map(async (account) => {
      const [movements, bills] = await Promise.all([
        listMovements(account, period, read),
        account.kind === 'CREDIT' ? listBills(account, read) : [],
      ]);

      return { account, bills, movements };
    }));

    return {
      accounts: loaded.map(({ account }) => account),
      bills: loaded.flatMap(({ bills }) => bills),
      missingValue: loaded.reduce((total, { movements }) => total + movements.missingValue, 0),
      partial: item.status === 'UPDATING' || item.executionStatus === 'PARTIAL_SUCCESS' ||
        accounts.length > MAX_ACCOUNTS || loaded.some(({ movements }) => movements.partial),
      rows: loaded.flatMap(({ movements }) => movements.rows),
      syncedAt: Number.isFinite(Date.parse(item.lastUpdatedAt)) ? new Date(item.lastUpdatedAt).toISOString() : null,
    };
  }

  async function fetchSnapshot(connection, { from, to }) {
    const signal = AbortSignal.timeout(timeoutMs);
    const { apiKey } = await request('/auth', {
      body: JSON.stringify({ clientId: connection.clientId, clientSecret: connection.clientSecret }),
      headers: { 'Content-Type': 'application/json' },
      signal,
    });

    if (typeof apiKey !== 'string' || !apiKey) {
      throw new Error('Credencial temporária ausente.');
    }

    const read = (path) => request(path, { headers: { 'X-API-KEY': apiKey }, signal });
    // O filtro final é por dia no Brasil; pedir um dia a mais evita perder a noite de hoje.
    const period = { from, queryTo: addDaysIso(to, 1), to };
    const items = await Promise.all(connection.itemIds.map((itemId) => readItem(itemId, period, read)
      .catch(() => ({ problem: 'indisponivel' }))));
    const loaded = items.filter((item) => !item.problem);

    return {
      accounts: loaded.flatMap((item) => item.accounts),
      available: loaded.length > 0,
      bills: loaded.flatMap((item) => item.bills),
      from,
      missingValue: loaded.reduce((total, item) => total + item.missingValue, 0),
      partial: items.some((item) => item.problem || item.partial),
      problems: items.map((item) => item.problem).filter(Boolean),
      rows: loaded.flatMap((item) => item.rows).sort((a, b) => a.date.localeCompare(b.date)),
      // O banco mais atrasado diz até quando os saldos estão certos.
      syncedAt: loaded.map((item) => item.syncedAt).filter(Boolean).sort()[0] || null,
      to,
    };
  }

  return { fetchSnapshot };
}

module.exports = {
  createPluggyClient,
  shortHash,
};
