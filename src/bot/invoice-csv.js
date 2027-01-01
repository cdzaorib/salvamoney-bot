'use strict';

const { isRefundDescription } = require('../bank/classify');
const { parseInstallment } = require('../bank/merchant');
const { label, readAmount, readDate, readTable } = require('./csv-table');
const { MAX_CENTS, cleanText, withKeys } = require('./statement-rows');

// Entende a tabela de um CSV de banco como extrato de conta ou como fatura de cartão. A diferença importa: na conta o gasto
// vem negativo e há entradas, pagamento de fatura e aplicação; na fatura a compra vem positiva.
const BILL_PAYMENT = /^(?:pagamentos? (?:(?:da |de )?fatura|debito automatico|efetuado|on ?line|recebido|validos)|inclusao de pagamento|recebemos seu pagamento)\b/;
const CREDIT = /^(?:estorno|credito em fatura)\b/;
const CREDIT_TYPE = /^(?:credito|estorno|refund|credit)$/;
const NOT_PURCHASE_TYPE = /^(?:pagamento|payment|transferencia|transfer|receita|recebimento|deposito|income)\b/;
const INSTALLMENT = /(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})/;
// Colunas e palavras que só um dos dois tem.
const ONLY_IN_BILL = ['data da compra', 'data de compra', 'final do cartao', 'nome no cartao', 'parcela', 'portador', 'situacao', 'title'];
const ONLY_IN_STATEMENT = ['deb cred', 'historico', 'identificador', 'release date', 'tipo lancamento'];
const ACCOUNT_WORDS = /\b(?:pix|ted|transferencias?|transf|salario|saque|resgate|aplicacao|rendimentos?)\b/;
const IN = /^(?:c|entradas?|creditos?)$/;
const OUT = /^(?:d|saidas?|debitos?)$/;
// Linhas de resumo no meio do extrato, que não são movimentação.
const SUMMARY = /^(?:s a l d o\b|saldo (?:anterior|atual|bloqueado|disponivel|do dia|em conta|final|inicial|parcial|total)\b|(?:saldo|total)$)/;
const SUMMARY_WITHOUT_DATE = /^(?:saldo|total|totais)\b/;

const cellOf = (record, index) => record[index] ?? '';

function descriptionOf(record, { descriptions }) {
  return cleanText([...new Set(descriptions.map((index) => cellOf(record, index)).filter(Boolean))].join(' - '));
}

// Uma vírgula de centavos sem aspas vira uma coluna a mais: o valor estaria cortado.
function hasExtraCells(record, width) {
  return record.slice(width).some(Boolean);
}

// O que o arquivo mostra por si só, ou null quando serviria para os dois.
function kindShown({ columns, names, records }) {
  const types = records.map((record) => label(cellOf(record, columns.type)));

  if ([columns.balance, columns.entry, columns.exit].some((index) => index !== -1) || names.some((name) => ONLY_IN_STATEMENT.includes(name)) ||
      types.some((type) => /^(?:c|d|entradas?|saidas?)$/.test(type))) {
    return 'extrato';
  }

  return names.some((name) => ONLY_IN_BILL.includes(name)) || types.some((type) => /^(?:compra|parcela)\b/.test(type)) ? 'fatura' : null;
}

// O arquivo sem cabeçalho com algum valor negativo é extrato. Com cabeçalho, um negativo também pode ser o estorno na fatura.
function kindGuessed({ columns, names, records }, negatives) {
  const isFromAccount = (record) => ACCOUNT_WORDS.test(label(descriptionOf(record, columns))) || IN.test(label(cellOf(record, columns.type)));

  return negatives > (names.length ? records.length / 2 : 0) || records.some(isFromAccount) ? 'extrato' : 'fatura';
}

// Há banco que exporta a fatura com as compras negativas. Pagamento e estorno, que têm nome, não contam nessa decisão.
function hasNegativePurchases({ columns, records }) {
  const amounts = records.filter((record) => {
    const text = label(descriptionOf(record, columns));

    return !BILL_PAYMENT.test(text) && !isRefundDescription(text);
  }).map((record) => readAmount(cellOf(record, columns.amount))).filter((amount) => amount?.cents);
  const negatives = amounts.filter(({ negative }) => negative).length;

  return negatives > 1 && negatives > amounts.length / 2;
}

function readInvoice(table) {
  const { columns, records, width } = table;
  const isReversed = hasNegativePurchases(table);
  const rows = [];
  const credits = [];
  let excluded = 0;
  let invalid = 0;

  for (const record of records) {
    const date = readDate(cellOf(record, columns.date));
    const amount = readAmount(cellOf(record, columns.amount));
    const type = label(cellOf(record, columns.type));
    const name = descriptionOf(record, columns);
    const text = label(name);
    const part = INSTALLMENT.exec(cellOf(record, columns.installment)) || (type.startsWith('parcela') && INSTALLMENT.exec(cellOf(record, columns.type)));
    const description = part && !parseInstallment(name, { allowBare: true }) ? cleanText(`${name} - Parcela ${part[1]}/${part[2]}`) : name;
    const isPayment = BILL_PAYMENT.test(text) || NOT_PURCHASE_TYPE.test(type);
    const isCredit = (amount && amount.negative !== isReversed) || CREDIT.test(text) || CREDIT_TYPE.test(type);
    // Na planilha exportada pelo próprio bot, a parte de uma conta dividida que ainda não foi paga não é um gasto.
    const isUnpaid = label(cellOf(record, columns.status)) === 'a pagar';

    if (isPayment || isCredit || isUnpaid) {
      excluded += 1;

      if (!isPayment && !isUnpaid && date && description && amount?.cents) {
        credits.push({ cents: amount.cents, date, description, named: isRefundDescription(description) || /^(?:estorno|refund)$/.test(type) });
      }
    } else if (hasExtraCells(record, width) || !date || !description || !amount?.cents || amount.cents > MAX_CENTS) {
      invalid += 1;
    } else {
      rows.push({ cents: amount.cents, date, description });
    }
  }

  // Só o sinal não basta: com mais créditos do que compras, o arquivo pode estar com o sinal trocado.
  const refunds = credits.filter(({ named }) => named || credits.length <= rows.length)
    .map(({ named: _named, ...row }) => row);

  return { excluded, invalid, refunds, rows };
}

// O valor e o sentido: colunas separadas de entrada e saída, uma coluna que diz o sentido, ou só o sinal.
function movementOf(record, columns) {
  const exit = readAmount(cellOf(record, columns.exit));
  const entry = readAmount(cellOf(record, columns.entry));
  const amount = exit?.cents ? exit : entry?.cents ? entry : readAmount(cellOf(record, columns.amount));
  const type = label(cellOf(record, columns.type));
  const flow = exit?.cents || OUT.test(type) ? 'saida' : entry?.cents || IN.test(type) ? 'entrada' : amount?.negative ? 'saida' : 'entrada';
  const isZero = [exit, entry, amount].some((value) => value?.cents === 0) && !amount?.cents;

  return { cents: amount?.cents || 0, flow, isZero };
}

// As linhas no mesmo formato do OFX, para passar pelo mesmo classificador.
function readStatement({ columns, records, width }) {
  const rows = [];
  let invalid = 0;
  let last = null;

  for (const [index, record] of records.entries()) {
    const date = readDate(cellOf(record, columns.date));
    const description = descriptionOf(record, columns);
    const { cents, flow, isZero } = movementOf(record, columns);

    if (SUMMARY.test(label(description)) || (!date && SUMMARY_WITHOUT_DATE.test(label(record.find(Boolean))))) {
      last = null;
    } else if (!date && !cents) {
      // Há banco que continua a descrição na linha de baixo. O cabeçalho repetido também cai aqui.
      if (last && description && label(cellOf(record, columns.date)) === '') {
        last.description = cleanText(`${last.description} ${description}`);
      }

      last = null;
    } else if (date && isZero) {
      last = null;
    } else if (hasExtraCells(record, width) || !date || !description || !cents || cents > MAX_CENTS) {
      invalid += 1;
      last = null;
    } else {
      last = {
        account: 'csv', category: '', cents, counterpart: null, date, description, flow, holder: null, kind: 'BANK', open: false, operation: '', otherCredit: '', parcela: null, transfer: false,
        // No extrato do banco, duas linhas iguais são duas movimentações: a posição no arquivo separa uma da outra.
        fitid: `linha-${index}`,
      };
      rows.push(last);
    }
  }

  return { invalid, rows: withKeys(rows) };
}

// `asked`: o que a pessoa disse que é ('extrato', 'fatura' ou ''). Só decide quando o arquivo serviria para os dois.
// `doubt`: o que avisar na prévia. 'sem_sinal' é o extrato sem nenhum valor negativo nem coluna que diga o que saiu.
function parseBankCsv(source, asked = '') {
  const table = typeof source === 'string' && !source.includes('\0') ? readTable(source) : { error: 'colunas' };

  if (table.error) {
    return { error: table.error };
  }

  const shown = kindShown(table);
  const negatives = table.records.filter((record) => readAmount(cellOf(record, table.columns.amount))?.negative).length;
  const kind = shown || asked || kindGuessed(table, negatives);
  const parsed = kind === 'extrato' ? readStatement(table) : readInvoice(table);
  const isUnsigned = !negatives && kind === 'extrato' && parsed.rows.every(({ flow }) => flow === 'entrada');
  // Só compras com valor positivo: fatura ou uma lista feita à mão, tanto faz.
  const isPlain = !negatives && kind === 'fatura';

  return { ...parsed, doubt: shown ? '' : isUnsigned ? 'sem_sinal' : asked || isPlain ? '' : kind, kind };
}

module.exports = { parseBankCsv };
