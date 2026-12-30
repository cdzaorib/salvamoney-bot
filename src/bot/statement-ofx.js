'use strict';

const { createHash } = require('node:crypto');
const { parseInstallment } = require('../bank/merchant');
const { fingerprint } = require('./invoice-csv');

// Leitura de extrato de conta ou fatura de cartão no formato OFX, o que os bancos exportam.
// O arquivo vem de fora e é tratado como dado não confiável: tamanho limitado, nada de binário,
// nenhuma biblioteca de XML (não há entidade externa para resolver) e só os campos conhecidos.
const MAX_BYTES = 300 * 1024;
const MAX_ROWS = 400;
const MAX_DESCRIPTION = 100;
// Começos de arquivo que não são texto: compactado, programa, PDF, imagem, planilha antiga.
const BINARY_SIGNATURES = [
  [0x50, 0x4b, 0x03, 0x04], [0x4d, 0x5a], [0x25, 0x50, 0x44, 0x46], [0x7f, 0x45, 0x4c, 0x46], [0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0xd0, 0xcf, 0x11, 0xe0],
  [0x1f, 0x8b], [0x52, 0x61, 0x72, 0x21], [0x47, 0x49, 0x46, 0x38], [0x37, 0x7a, 0xbc, 0xaf],
];

// O anexo em texto, ou o motivo de não servir: 'grande', 'binario' ou 'ilegivel'.
function decodeStatement(base64) {
  if (typeof base64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 === 1) {
    return { error: 'ilegivel' };
  }

  if (base64.length > Math.ceil(MAX_BYTES / 3) * 4) {
    return { error: 'grande' };
  }

  const bytes = Buffer.from(base64, 'base64');

  if (bytes.length > MAX_BYTES) {
    return { error: 'grande' };
  }

  if (bytes.includes(0) || BINARY_SIGNATURES.some((signature) => signature.every((byte, index) => bytes[index] === byte))) {
    return { error: 'binario' };
  }

  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    // Banco brasileiro costuma exportar em Windows-1252.
    return { text: new TextDecoder('windows-1252').decode(bytes) };
  }
}

function field(block, tag) {
  const match = new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i').exec(block);

  return match ? match[1].trim() : '';
}

function calendarDate(value) {
  const match = /^(20\d{2})(\d{2})(\d{2})/.exec(value);
  const date = match ? `${match[1]}-${match[2]}-${match[3]}` : '';
  const utc = new Date(`${date}T12:00:00Z`);

  return date && Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 10) === date ? date : null;
}

// "-1234.56", "+10,5", "32". Sempre em centavos inteiros, sem passar por número quebrado.
function signedCents(value) {
  const match = /^([+-]?)(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(value.replace(/\s/g, ''));

  if (!match) {
    return null;
  }

  const cents = Number(match[2]) * 100 + Number((match[3] || '').padEnd(2, '0'));

  return cents > 0 && cents <= 100000000 ? { cents, negative: match[1] === '-' } : null;
}

function cleanText(value) {
  return value.replace(/&amp;/gi, '&').replace(/[\p{C}<>]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION);
}

// { rows, invalid } ou { error }: 'formato' (não é OFX), 'perigoso', 'grande' ou 'vazio'.
function parseOfx(source) {
  if (typeof source !== 'string' || source.includes('\0') || !/<OFX>/i.test(source)) {
    return { error: 'formato' };
  }

  // OFX de banco não declara tipo de documento nem entidade: quem traz isso está tentando outra coisa.
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|<script/i.test(source)) {
    return { error: 'perigoso' };
  }

  const statements = [...source.matchAll(/<(CCSTMTRS|STMTRS)>([\s\S]*?)<\/\1>/gi)].map(([, tag, body]) => ({ body, kind: tag.toUpperCase() === 'CCSTMTRS' ? 'CREDIT' : 'BANK' }));
  // Alguns bancos não fecham os blocos: o arquivo inteiro vale como um extrato só.
  const blocks = statements.length ? statements : [{ body: source, kind: /<CREDITCARDMSGSRSV1>|<CCACCTFROM>/i.test(source) ? 'CREDIT' : 'BANK' }];
  const rows = [];
  let invalid = 0;

  for (const { body, kind } of blocks) {
    // O número da conta não é guardado: só um resumo, para separar uma conta da outra.
    const account = `ofx-${createHash('sha256').update(field(body, 'ACCTID') || 'conta').digest('hex').slice(0, 12)}`;
    const entries = [...body.matchAll(/<STMTTRN>([\s\S]*?)<\/STMTTRN>/gi)].map(([, entry]) => entry);

    if (rows.length + entries.length > MAX_ROWS) {
      return { error: 'grande' };
    }

    for (const entry of entries) {
      const amount = signedCents(field(entry, 'TRNAMT'));
      const date = calendarDate(field(entry, 'DTPOSTED'));
      const description = cleanText(field(entry, 'MEMO') || field(entry, 'NAME'));
      const type = field(entry, 'TRNTYPE').toUpperCase();

      if (!amount || !date || !description) {
        invalid += 1;
        continue;
      }

      // O sinal diz o sentido; DEBIT e CREDIT, quando vêm, valem mais que o sinal.
      const flow = type === 'DEBIT' ? 'saida' : type === 'CREDIT' ? 'entrada' : amount.negative ? 'saida' : 'entrada';
      const parcela = kind === 'CREDIT' && flow === 'saida' ? parseInstallment(description, { allowBare: true }) : null;

      rows.push({
        account, category: '', cents: amount.cents, counterpart: null, date, description, fitid: field(entry, 'FITID').slice(0, 80), flow, holder: null, kind, open: false,
        operation: '', otherCredit: '', parcela: parcela && { ...parcela, compra: null }, transfer: false,
      });
    }
  }

  if (!rows.length) {
    return invalid ? { error: 'vazio', invalid } : { error: 'vazio' };
  }

  // Duas compras iguais no mesmo dia são duas compras quando o banco deu um número a cada uma.
  // A primeira leva a mesma chave de um CSV com a mesma linha; as seguintes, uma chave própria.
  const seen = new Map();

  return {
    invalid,
    rows: rows.map(({ fitid, ...row }) => {
      const base = fingerprint(row, ...(row.flow === 'entrada' ? ['estorno'] : []));
      const ids = seen.get(base) || [];
      const index = fitid && ids.includes(fitid) ? ids.indexOf(fitid) : ids.push(fitid || `sem-numero-${ids.length}`) - 1;

      seen.set(base, ids);

      // Sem número do banco, a linha repetida é tratada como a mesma (como no CSV).
      return { ...row, key: index > 0 && fitid ? fingerprint(row, 'repetida', index) : base };
    }),
  };
}

module.exports = { MAX_BYTES, MAX_ROWS, decodeStatement, parseOfx };
