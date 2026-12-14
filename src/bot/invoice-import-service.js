'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { isCountableExpense } = require('../services/transaction-store');
const { formatBrlCents } = require('./brl-cents');
const { detectarCategoria } = require('./categories');
const { formatDateBr, normalizedCommand } = require('./finance-utils');
const { decodeAttachment, parseInvoiceCsv } = require('./invoice-csv');
const { hasValidAccessSession, sessionTag, userPath } = require('./user-data');

const DRAFT_TTL = 15 * 60 * 1000;
const EXAMPLE = 'Envie um CSV UTF-8 com a legenda “prévia fatura” ou cole “prévia fatura” numa linha, seguida do CSV. Colunas: data;descricao;valor. Valores positivos são compras.';

function fingerprint(row) {
  const label = normalizedCommand(row.description).replace(/[^a-z0-9]+/g, ' ').trim();
  const hash = createHash('sha256').update(JSON.stringify([row.date, row.cents, label]));
  return 'fatura_' + hash.digest('hex').slice(0, 32);
}

function reconcile(rows, expenses, monthKey) {
  const candidates = [];
  const dates = new Map();
  const seen = new Set();
  let possible = 0;
  let already = 0;

  for (const buckets of Object.values(expenses)) {
    for (const expense of Object.values(buckets || {}).filter(isCountableExpense)) {
      const key = `${expense.date}:${Math.round(Number(expense.value) * 100)}`;
      const descriptions = dates.get(key) || new Set();
      descriptions.add(fingerprint({ date: expense.date, cents: Math.round(Number(expense.value) * 100), description: expense.desc }));
      dates.set(key, descriptions);
    }
  }

  for (const row of rows) {
    const id = fingerprint(row);
    const month = monthKey(new Date(row.date + 'T12:00:00Z'));
    const matches = dates.get(`${row.date}:${row.cents}`);
    if (seen.has(id) || expenses[month]?.[id] || matches?.has(id)) {
      already += 1;
    } else if (matches) {
      possible += 1;
    } else {
      candidates.push({ ...row, id, month });
    }
    seen.add(id);
  }
  return { candidates, possible, already };
}

function createInvoiceImportService({ db, firebaseOps, dateUtils, now, logger }) {
  const { get, ref, transaction } = firebaseOps;
  const drafts = new Map();

  async function process(session, phone, text, media) {
    const [first, ...lines] = String(text).split(/\r?\n/);
    const cmd = normalizedCommand(first);
    const preview = /^(previa|revisar) fatura$/.test(cmd);
    const confirmation = /^(confirmar|cancelar) fatura ([a-f0-9]{6})$/.exec(cmd);
    if (!preview && !confirmation && media?.type !== 'invoice-csv') return null;
    if (!hasValidAccessSession(session)) return 'Entre na sua conta para revisar a fatura.';
    if (!preview && !confirmation) return EXAMPLE;

    const tag = sessionTag(session);
    const key = `${phone}:${tag}`;
    const date = now();
    for (const [owner, draft] of drafts) {
      if (draft.expiresAt <= date.getTime()) drafts.delete(owner);
    }
    const expenses = ref(db, `${userPath(tag)}/gastos`);

    try {
      if (confirmation) {
        const draft = drafts.get(key);
        if (!draft || draft.code !== confirmation[2]) return 'Prévia indisponível ou expirada. Envie o CSV novamente.';
        if (confirmation[1] === 'cancelar') {
          drafts.delete(key);
          return 'Prévia cancelada.';
        }
        if (typeof transaction !== 'function') return 'O armazenamento atual não pode importar a fatura.';
        let imported = 0;
        const result = await transaction(expenses, (current) => {
          const existing = current || {};
          const { candidates } = reconcile(draft.rows, existing, dateUtils.monthKey);
          imported = candidates.length;
          if (!imported) return undefined;
          const next = { ...existing };
          for (const { month, id, ...row } of candidates) {
            next[month] = {
              ...next[month],
              [id]: {
                date: row.date, desc: row.description, value: row.cents / 100,
                cat: detectarCategoria(row.description), user: tag, origem: 'fatura_csv',
                viaBot: true, createdAt: date.toISOString(),
              },
            };
          }
          return next;
        });
        if (drafts.get(key) === draft) drafts.delete(key);
        if (!result.committed) return 'As compras da prévia já constam no SalvaMoney ou precisam de revisão.';
        return `Importei ${imported} compra(s). ${draft.rows.length - imported} ficaram de fora na nova conferência.`;
      }

      const source = media?.type === 'invoice-csv' ? decodeAttachment(media.base64) : lines.join('\n');
      const parsed = parseInvoiceCsv(source);
      if (!parsed) return `CSV inválido ou indisponível. Limite de 64 KB e 150 compras. ${EXAMPLE}`;
      const current = (await get(expenses)).val() || {};
      const { candidates, possible, already } = reconcile(parsed.rows, current, dateUtils.monthKey);
      const total = candidates.reduce((sum, row) => sum + row.cents, 0);
      const code = randomBytes(3).toString('hex');
      drafts.delete(key);
      if (candidates.length) {
        if (drafts.size >= 50) drafts.delete(drafts.keys().next().value);
        drafts.set(key, { code, rows: candidates, expiresAt: date.getTime() + DRAFT_TTL });
      }
      return [
        `Prévia da fatura · ${candidates.length} compra(s) nova(s) · ${formatBrlCents(total)}`,
        `Já registradas ou repetidas no CSV: ${already}. Mesmo dia e valor com descrição diferente: ${possible}. Créditos/pagamentos: ${parsed.excluded}. Linhas inválidas: ${parsed.invalid}.`,
        ...candidates.slice(0, 6).map((row) => `${formatDateBr(row.date)} · ${row.description} · ${formatBrlCents(row.cents)}`),
        candidates.length > 6 ? `Outras ${candidates.length - 6} compras incluídas no total.` : '',
        candidates.length ? `Envie “confirmar fatura ${code}” para importar as novas ou “cancelar fatura ${code}”. A prévia vale 15 minutos.` : '',
      ].filter(Boolean).join('\n');
    } catch {
      logger?.error?.('Falha ao processar prévia da fatura.');
      return 'Ocorreu uma falha ao processar a fatura. Tente novamente.';
    }
  }

  return { process };
}

module.exports = { createInvoiceImportService };
