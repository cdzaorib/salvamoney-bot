'use strict';

const { createHash } = require('node:crypto');
const { normalizedCommand } = require('./finance-utils');

// O que CSV e OFX têm em comum: como uma linha é limpa, reconhecida e mostrada.
const MAX_CENTS = 100000000;
const MAX_DESCRIPTION = 100;
const MAX_ROWS = 400;
// "Transferência enviada pelo Pix - FULANO - •••.456.789-•• - BANCO (0000) Agência: 1 Conta: 2": o documento e a conta de
// quem recebeu não servem para nada aqui, e atrapalham reconhecer a compra que a pessoa já anotou. O texto pode vir cortado.
const OTHER_PERSON = /\s+-\s+(?:[•*\d]{2,3}\.[•*\d./-]*(?:\s.*)?|[•*]+)$/;
const PIX = /^(?:transfer[eê]ncia (?:enviada|recebida) pelo pix|pix(?: -)? (?:enviado|recebido)) - (?=\S)/i;
const BANK_WORDS = /^(?:compra (?:no|com) (?:d[eé]bito|cr[eé]dito|cart[aã]o)(?: via nupay)?|pagamento de boleto(?: efetuado)?) - (?:no estabelecimento )?(?=\S)/i;
const OWN_DATE = /^(Pix )?\d{2}\/\d{2}(?: \d{2}:\d{2})? (?=\S)/;

function calendarDate(year, month, day) {
  const date = `${year}-${month}-${day}`;
  const utc = new Date(`${date}T12:00:00Z`);

  return /^20\d{2}-/.test(date) && Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 10) === date ? date : null;
}

function cleanText(value) {
  return value.replace(/&amp;/gi, '&').replace(/[\p{C}<>]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION);
}

// O texto que vai para os gastos. A chave da linha e o tipo dela saem antes, do texto inteiro.
function shortDescription(value) {
  return value.replace(OTHER_PERSON, '').replace(PIX, 'Pix ').replace(BANK_WORDS, '').replace(OWN_DATE, '$1');
}

// A identidade de uma linha importada: a mesma compra tem a mesma chave, venha de CSV ou de OFX.
function fingerprint(row, ...extra) {
  const label = normalizedCommand(row.description).replace(/[^a-z0-9]+/g, ' ').trim();
  const hash = createHash('sha256').update(JSON.stringify([row.date, row.cents, label, ...extra]));

  return `fatura_${hash.digest('hex').slice(0, 32)}`;
}

// Duas compras iguais no mesmo dia são duas compras quando o banco deu um número (`fitid`) a cada uma.
// A primeira leva a mesma chave de um CSV com a mesma linha; as seguintes, uma chave própria.
function withKeys(rows) {
  const seen = new Map();

  return rows.map(({ fitid, ...row }) => {
    const base = fingerprint(row, ...(row.flow === 'entrada' ? ['estorno'] : []));
    const ids = seen.get(base) || [];
    const index = fitid && ids.includes(fitid) ? ids.indexOf(fitid) : ids.push(fitid || `sem-numero-${ids.length}`) - 1;

    seen.set(base, ids);

    // Sem número do banco, a linha repetida é tratada como a mesma.
    return { ...row, key: index > 0 && fitid ? fingerprint(row, 'repetida', index) : base };
  });
}

module.exports = { MAX_CENTS, MAX_ROWS, calendarDate, cleanText, fingerprint, shortDescription, withKeys };
