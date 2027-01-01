'use strict';

const { parseBrlCents } = require('./brl-cents');
const { MAX_ROWS, calendarDate } = require('./statement-rows');
const { normalizeText } = require('./text-utils');

// Lê a tabela de um CSV de banco. Cada banco exporta do seu jeito: separador, nomes das colunas, linhas de
// apresentação antes da tabela e até arquivo sem cabeçalho. Aqui só se descobre onde está cada coisa.
const HEADER_LINES = 30;
const COLUMNS = {
  amount: ['amount', 'transaction net amount', 'valor', 'valor brl', 'valor da transacao', 'valor em r', 'valor em reais', 'valor r'],
  balance: ['partial balance', 'saldo', 'saldo do dia', 'saldo do dia r', 'saldo em r', 'saldo r'],
  date: [
    'data', 'data da compra', 'data da transacao', 'data de compra', 'data de lancamento', 'data do lancamento', 'data e hora', 'data hora', 'data lancamento',
    'data mov', 'data movimentacao', 'data movimento', 'data transacao', 'date', 'release date',
  ],
  entry: ['credito', 'credito em r', 'credito r', 'creditos', 'entrada', 'entrada r', 'entradas', 'entradas r'],
  exit: ['debito', 'debito em r', 'debito r', 'debitos', 'saida', 'saida r', 'saidas', 'saidas r'],
  installment: ['parcela', 'parcelas'],
  status: ['situacao'],
  type: ['d c', 'deb cred', 'natureza', 'tipo', 'tipo de lancamento', 'tipo lancamento', 'type'],
};
// Alguns bancos dividem a descrição em duas colunas: "Pix enviado" em uma, o nome em outra.
const DESCRIPTIONS = new Set([
  'descricao', 'description', 'detalhamento', 'detalhes', 'estabelecimento', 'historico', 'lancamento', 'title', 'titulo', 'transaction type',
]);
const label = (value) => normalizeText(value).replace(/[^a-z0-9]+/g, ' ').trim();

function readCells(text, delimiter) {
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

    if (row.some(Boolean)) {
      rows.push(row);
    }

    row = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (state === 'quoted') {
      if (char !== '"') {
        value += char;
      } else if (text[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        state = 'closed';
      }
    } else if (char === delimiter) {
      finishField();
    } else if (char === '\n') {
      finishRow();
    } else if (char === '"' && state === 'plain' && !value.trim()) {
      state = 'quoted';
    } else {
      // Há banco que não protege as aspas que já estavam no nome da loja: elas são parte do texto.
      value += char;
    }
  }

  // Aspas que nunca fecham engolem o resto do arquivo.
  if (state === 'quoted') {
    return null;
  }

  finishRow();

  return rows;
}

// "05/12/2026", "05-12-26", "2026-12-05", "20261205", com ou sem a hora depois.
function readDate(value) {
  const [, year, month, day] = /^(20\d{2})-?(\d{2})-?(\d{2})(?:\D.*)?$/.exec(value) || [];
  const [, localDay, localMonth, localYear] = /^(\d{2})[/.-](\d{2})[/.-](\d{4}|\d{2})(?:\D.*)?$/.exec(value) || [];

  return year ? calendarDate(year, month, day) : localDay ? calendarDate(localYear.padStart(4, '20'), localMonth, localDay) : null;
}

// "-1.234,56", "-R$ 12,00", "R$ -12,00", "12.34", "1,234.56", "50,00 D". Em centavos inteiros, sem passar por número quebrado.
function readAmount(value) {
  const text = value.replace(/R\$|\s/gi, '').replace(/[−–]/g, '-');
  const [, digits, mark = ''] = /^[+-]?([\d.,]+)-?([cd]?)$/i.exec(text) || [];

  if (!digits) {
    return null;
  }

  const brl = /^\d+\.\d{1,2}$/.test(digits) || /^\d{1,3}(?:,\d{3})+\.\d{2}$/.test(digits) ? digits.replace(/,/g, '').replace('.', ',') : digits;
  const cents = parseBrlCents(brl);

  return cents === null ? null : { cents, negative: text.includes('-') || /d/i.test(mark) };
}

function columnsOf(head) {
  const names = head.map(label);
  const columns = Object.fromEntries(Object.entries(COLUMNS).map(([key, options]) => [key, names.findIndex((name) => options.includes(name))]));
  const descriptions = names.flatMap((name, index) => (DESCRIPTIONS.has(name) ? [index] : []));

  return columns.date !== -1 && descriptions.length && [columns.amount, columns.entry, columns.exit].some((index) => index !== -1)
    ? { ...columns, descriptions }
    : null;
}

// { columns, names, records, width } ou { error }: 'colunas' (não achei data, descrição e valor) ou 'linhas' (arquivo grande).
function readTable(source) {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  let table = null;

  for (const delimiter of [';', ',', '\t']) {
    const rows = readCells(text, delimiter) || [];
    const at = rows.slice(0, HEADER_LINES).findIndex(columnsOf);

    if (at !== -1) {
      table = { columns: columnsOf(rows[at]), names: rows[at].map(label), records: rows.slice(at + 1), width: rows[at].length };
      break;
    }

    // Sem cabeçalho: "02/12/2026;PIX TRANSF FULANO;-50,00".
    if (rows[0]?.length === 3 && readDate(rows[0][0]) && readAmount(rows[0][2])) {
      const none = Object.fromEntries(Object.keys(COLUMNS).map((key) => [key, -1]));

      table = { columns: { ...none, amount: 2, date: 0, descriptions: [1] }, names: [], records: rows, width: 3 };
      break;
    }
  }

  return !table?.records.length ? { error: 'colunas' } : table.records.length > MAX_ROWS ? { error: 'linhas' } : table;
}

module.exports = { label, readAmount, readDate, readTable };
