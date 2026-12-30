'use strict';

// Exportação de gastos em CSV, no formato que as planilhas do Brasil abrem direto: ponto e vírgula
// entre as colunas, vírgula nos centavos e marca de UTF-8 no começo. As colunas data, descricao e
// valor são as mesmas que a importação lê, então o arquivo exportado pode ser importado de volta.
//
// Um texto que começa com =, +, -, @, tabulação ou retorno de carro vira FÓRMULA quando o arquivo
// é aberto em uma planilha. A descrição de um gasto vem de fora (banco, fatura, mensagem), então
// toda célula de texto assim recebe um apóstrofo na frente e é lida como texto.
const FORMULA = /^[=+\-@\t\r]/;
const HEADER = ['data', 'descricao', 'categoria', 'valor', 'origem', 'situacao'];
const SOURCES = { banco: 'banco', fatura_csv: 'fatura' };

function textCell(value) {
  const clean = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
  const safe = FORMULA.test(clean) ? `'${clean}` : clean;

  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

// Centavos inteiros para "1234,56": número gerado aqui, nunca texto de fora.
function moneyCell(cents) {
  const value = Math.abs(Math.trunc(cents));

  return `${cents < 0 ? '-' : ''}${Math.floor(value / 100)},${String(value % 100).padStart(2, '0')}`;
}

function dateCell(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));

  return match ? `${match[3]}/${match[2]}/${match[1]}` : '';
}

// items: [{ category, cents, date, description, pending, source }]
function expensesCsv(items) {
  const lines = items.map(({ category, cents, date, description, pending, source }) => [
    dateCell(date), textCell(description), textCell(category), moneyCell(cents), textCell(SOURCES[source] || 'anotado'), pending ? 'a pagar' : 'pago',
  ].join(';'));

  return `\uFEFF${[HEADER.join(';'), ...lines].join('\r\n')}\r\n`;
}

module.exports = { expensesCsv, moneyCell, textCell };
