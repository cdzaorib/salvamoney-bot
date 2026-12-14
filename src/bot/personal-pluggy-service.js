'use strict';

const { formatBrlCents } = require('./brl-cents');
const { renderBankReview } = require('./bank-reconciliation');
const { normalizedCommand } = require('./finance-utils');
const { hasValidAccessSession, sessionTag } = require('./user-data');

const PLUGGY_URL = 'https://api.pluggy.ai';
const DATE_BR = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });

function parseConnections(value) {
  if (!value) return {};
  const connections = JSON.parse(value);
  const ids = new Set();

  if (!connections || typeof connections !== 'object' || Array.isArray(connections)) {
    throw new Error('PLUGGY_PERSONAL_CONNECTIONS deve ser um objeto JSON.');
  }

  const normalized = {};
  for (const [phone, connection] of Object.entries(connections)) {
    const itemIds = connection?.itemIds ?? [connection?.itemId];
    if (!/^\d{10,15}$/.test(phone) || !/^\d{6}$/.test(connection?.tag) ||
      !['clientId', 'clientSecret'].every((key) => typeof connection[key] === 'string' && connection[key].trim()) ||
      (connection.itemIds !== undefined && connection.itemId !== undefined) ||
      !Array.isArray(itemIds) || itemIds.length < 1 || itemIds.length > 5 ||
      itemIds.some((id) => typeof id !== 'string' || !id.trim() || ids.has(id.trim())) ||
      new Set(itemIds.map((id) => id.trim())).size !== itemIds.length) {
      throw new Error('Revise os titulares, chaves e conexões de PLUGGY_PERSONAL_CONNECTIONS.');
    }
    const cleanIds = itemIds.map((id) => id.trim());
    cleanIds.forEach((id) => ids.add(id));
    normalized[phone] = { ...connection, itemIds: cleanIds };
  }
  return normalized;
}

function createPersonalPluggyService({ env = process.env, fetchImpl = fetch, now = () => new Date(), listExpenses } = {}) {
  const connections = parseConnections(env.PLUGGY_PERSONAL_CONNECTIONS);

  async function read(path, signal, headers, body) {
    const response = await fetchImpl(PLUGGY_URL + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body,
      redirect: 'error',
      signal,
    });
    if (!response.ok) throw new Error('Falha na consulta ao Pluggy.');
    return await response.json();
  }

  async function monthlyActivity(account, today, readApi, reviewStart) {
    const firstDay = reviewStart || today.slice(0, 7) + '-01';
    const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
    const params = new URLSearchParams({ accountId: account.id, dateFrom: firstDay, dateTo: tomorrow });
    const seen = new Set();
    const cursors = new Set();
    const rows = [];
    let total = 0;
    let count = 0;

    for (let page = 0; page < 10; page += 1) {
      const data = await readApi('/v2/transactions?' + params);
      if (!Array.isArray(data.results)) throw new Error('Movimentações indisponíveis.');

      for (const row of data.results) {
        if (row?.status !== 'POSTED' || row.type !== 'DEBIT' || row.currencyCode !== 'BRL' ||
            row.accountId !== account.id || typeof row.id !== 'string' || seen.has(row.id) ||
            !Number.isFinite(row.amount) || !Number.isFinite(Date.parse(row.date))) continue;

        const calendarDate = /^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.0+)?Z)?$/.test(row.date);
        const date = calendarDate ? row.date.slice(0, 10) : DATE_BR.format(new Date(row.date));
        if (date < firstDay || date > today) continue;

        // No Pluggy, despesas de cartão são débitos positivos, enquanto saídas bancárias são negativas.
        const debit = account.type === 'CREDIT' ? row.amount : -row.amount;
        if (debit <= 0) continue;
        const cents = Math.round(debit * 100);
        if (!Number.isSafeInteger(cents + total)) throw new Error('Valor fora do intervalo.');
        seen.add(row.id);
        total += cents;
        count += 1;
        if (reviewStart) rows.push({ date, cents, kind: account.type,
          description: typeof row.description === 'string' ? row.description.slice(0, 200) : '',
          category: typeof row.category === 'string' ? row.category.slice(0, 120) : '' });
      }

      if (!data.next) return { total, count, rows, partial: false };
      const cursor = typeof data.next === 'string' && data.next.startsWith('?')
        ? new URLSearchParams(data.next).get('after') : null;
      if (!cursor || cursors.has(cursor)) throw new Error('Paginação inválida.');
      cursors.add(cursor);
      params.set('after', cursor);
    }
    return { total, count, rows, partial: true };
  }

  async function connectionActivity(itemId, today, readApi, reviewStart) {
    const unavailable = (message) => ({ message, rows: [], partial: true, available: false });
    try {
      const item = await readApi('/items/' + encodeURIComponent(itemId));
      const expires = item.consentExpiresAt ? Date.parse(item.consentExpiresAt) : null;
      if (item.id !== itemId || item.status !== 'UPDATED' ||
          (expires !== null && (!Number.isFinite(expires) || expires <= now().getTime()))) {
        return unavailable('A conexão precisa ser atualizada. Confira a autorização no Meu Pluggy.');
      }
      const { results } = await readApi('/accounts?' + new URLSearchParams({ itemId }));
      if (!Array.isArray(results)) throw new Error('Contas indisponíveis.');
      const compatible = results.filter((account) => typeof account?.id === 'string' && account.itemId === itemId &&
        (account.type === 'BANK' || (account.type === 'CREDIT' && account.subtype === 'CREDIT_CARD')));
      if (!compatible.length) return unavailable('O Meu Pluggy ainda não retornou contas ou cartões compatíveis.');
      const lines = [];
      const rows = [];
      let incomplete = item.executionStatus === 'PARTIAL_SUCCESS' || compatible.length > 10;
      for (const [index, account] of compatible.slice(0, 10).entries()) {
        const { count, partial, total, rows: accountRows } = await monthlyActivity(account, today, readApi, reviewStart);
        rows.push(...accountRows);
        incomplete ||= partial;
        const type = account.type === 'BANK' ? 'Saídas da conta' : 'Compras lançadas no cartão';
        lines.push(`${type} ${index + 1}: ${formatBrlCents(total)} (${count} registros${partial ? ', parcial' : ''})`);
      }
      if (incomplete) {
        lines.push('O provedor retornou dados parciais ou há mais contas que o limite da consulta.');
      }
      return { message: lines.join('\n'), rows, partial: incomplete, available: true };
    } catch {
      return unavailable('O Meu Pluggy não respondeu a tempo para esta conexão. Confira no aplicativo e tente novamente.');
    }
  }

  async function process(session, phone, text) {
    const command = normalizedCommand(text);
    const review = command === 'revisar gastos do banco' || command === 'fechamento financeiro';
    if (command !== 'gastos do banco' && !review) return null;

    const ownerPhone = String(phone || '').replace(/\D/g, '');
    const connection = Object.hasOwn(connections, ownerPhone) ? connections[ownerPhone] : null;
    if (!hasValidAccessSession(session) || !connection || connection.tag !== sessionTag(session)) {
      return 'Nenhuma conexão bancária habilitada para este número e esta conta do SalvaMoney.';
    }

    const { clientId, clientSecret, itemIds } = connection;
    const signal = AbortSignal.timeout(12000);
    try {
      const { apiKey } = await read('/auth', signal, { 'Content-Type': 'application/json' },
        JSON.stringify({ clientId, clientSecret }));
      if (typeof apiKey !== 'string' || !apiKey) throw new Error('Credencial temporária ausente.');
      const readApi = (path) => read(path, signal, { 'X-API-KEY': apiKey });
      const today = DATE_BR.format(now());
      const firstDay = review ? new Date(Date.parse(today) - 6 * 86400000).toISOString().slice(0, 10) : undefined;
      const banks = await Promise.all(itemIds.map((itemId) => connectionActivity(itemId, today, readApi, firstDay)));
      if (review) {
        if (!banks.some((bank) => bank.available)) return 'Nenhuma conexão retornou dados para a revisão. Confira as autorizações no Meu Pluggy.';
        const dates = [...new Set([firstDay.slice(0, 7), today.slice(0, 7)])];
        const expenses = (await Promise.all(dates.map((month) => listExpenses({
          date: new Date(month + '-15T12:00:00Z'), group: session.group, user: session.user,
        })))).flat();
        return renderBankReview({ banks, expenses, firstDay, today });
      }
      return [
        '🏦 Movimentações em reais neste mês pelo Meu Pluggy',
        ...banks.map(({ message }, index) => itemIds.length > 1 ? `\n*Conexão ${index + 1}*\n${message}` : message),
        '',
        'As saídas incluem transferências e pagamentos de fatura. Compare os totais de conta e cartão separadamente.',
      ].join('\n');
    } catch {
      return 'O Meu Pluggy não respondeu a tempo ou a configuração precisa de atenção. Confira no aplicativo e tente novamente.';
    }
  }

  return { process };
}

module.exports = { createPersonalPluggyService };
