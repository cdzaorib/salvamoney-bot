'use strict';

const { createHash } = require('node:crypto');
const { isRefundDescription } = require('../bank/classify');
const { parseBrlCents } = require('./brl-cents');
const { normalizedCommand } = require('./finance-utils');
const { normalizeText } = require('./text-utils');

const MAX_BYTES = 64 * 1024;
const MAX_ROWS = 150;
const HEADERS = {
  date: ['data', 'date', 'data da compra'],
  description: ['descricao', 'description', 'title', 'lancamento'],
  amount: ['valor', 'amount', 'valor brl'],
  status: ['situacao'],
  type: ['tipo', 'type'],
};
const BILL_PAYMENT = /^(?:pagamento (?:da |de )?fatura|pagamento recebido|recebemos seu pagamento)/;
const CREDIT = /^(?:estorno|credito em fatura)\b/;

// A identidade de uma linha importada: a mesma compra tem a mesma chave, venha de CSV ou de OFX.
function fingerprint(row, ...extra) {
  const label = normalizedCommand(row.description).replace(/[^a-z0-9]+/g, ' ').trim();
  const hash = createHash('sha256').update(JSON.stringify([row.date, row.cents, label, ...extra]));

  return `fatura_${hash.digest('hex').slice(0, 32)}`;
}

function decodeAttachment(base64) {
  if (typeof base64 !== 'string' || base64.length > Math.ceil(MAX_BYTES / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 === 1) return null;
  try {
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length > MAX_BYTES) return null;
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function readCsv(text, delimiter) {
  const rows = [];
  let row = [];
  let value = '';
  let state = 'plain';
  const finishField = () => {
    row.push(value.trim());
    value = '';
    state = 'plain';
  };
  const finishRow = () => {
    finishField();
    if (row.some(Boolean)) rows.push(row);
    row = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (state === 'quoted') {
      if (char === '"' && text[index + 1] === '"') {
        value += '"';
        index += 1;
      } else if (char === '"') {
        state = 'closed';
      } else {
        value += char;
      }
    } else if (char === delimiter) {
      finishField();
    } else if (char === '\n') {
      finishRow();
      if (rows.length > MAX_ROWS + 1) return null;
    } else if (char === '"' && state === 'plain' && !value) {
      state = 'quoted';
    } else if (char === '"' || (state === 'closed' && char !== ' ' && char !== '\t')) {
      return null;
    } else if (state === 'plain') {
      value += char;
    }
  }
  if (state === 'quoted') return null;
  finishRow();
  return rows.length <= MAX_ROWS + 1 ? rows : null;
}

function calendarDate(value) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  const date = match ? `${match[3]}-${match[2]}-${match[1]}` : value;
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(date)) return null;
  const utc = new Date(date + 'T12:00:00Z');
  return Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 10) === date ? date : null;
}

function parseInvoiceCsv(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source) > MAX_BYTES || source.includes('\0')) return null;
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  const header = text.split('\n', 1)[0];
  const table = readCsv(text, header.includes(';') ? ';' : ',');
  if (!table || table.length < 2) return null;
  const [head, ...records] = table;
  const keys = head.map((value) => normalizeText(value));
  const cols = Object.fromEntries(Object.entries(HEADERS).map(([key, variants]) => [
    key, keys.findIndex((value) => variants.includes(value)),
  ]));
  if (['date', 'description', 'amount'].some((key) => cols[key] === -1)) return null;

  const rows = [];
  const credits = [];
  let excluded = 0;
  let invalid = 0;
  for (const fields of records) {
    const date = calendarDate(fields[cols.date] ?? '');
    const description = fields[cols.description]?.replace(/\s+/g, ' ').trim();
    const amount = fields[cols.amount] ?? '';
    const type = normalizeText(fields[cols.type] || '');
    const label = normalizeText(description || '');
    const isPayment = BILL_PAYMENT.test(label) || /^(?:pagamento|transferencia|payment)$/.test(type);
    const isCredit = amount.startsWith('-') || CREDIT.test(label) || /^(?:credito|estorno|refund|credit)$/.test(type);
    const knownType = !type || /^(?:compra|debito|despesa|purchase|debit)$/.test(type);
    // Na planilha exportada pelo próprio bot, a parte de uma conta dividida que ainda não foi paga não é um gasto.
    const isUnpaid = normalizeText(fields[cols.status] || '') === 'a pagar';
    const absolute = amount.replace(/^-\s*/, '');
    const cents = parseBrlCents(/^\d+\.\d{1,2}$/.test(absolute) ? absolute.replace('.', ',') : absolute);
    if (isPayment || isCredit || isUnpaid) {
      excluded += 1;
      if (!isPayment && !isUnpaid && date && description && cents) {
        credits.push({ date, description, cents, named: isRefundDescription(description) || /^(?:estorno|refund)$/.test(type) });
      }
      continue;
    }
    if (fields.length !== head.length || !date || !description || description.length > 100 ||
        !cents || cents > 100000000 || !knownType) {
      invalid += 1;
      continue;
    }
    rows.push({ date, description, cents });
  }
  // Só o sinal de menos não basta: há bancos que exportam as próprias compras com valor negativo.
  const refunds = credits.filter(({ named }) => named || credits.length <= rows.length)
    .map(({ named: _named, ...row }) => row);
  return { rows, refunds, excluded, invalid };
}

module.exports = { decodeAttachment, fingerprint, parseInvoiceCsv };
