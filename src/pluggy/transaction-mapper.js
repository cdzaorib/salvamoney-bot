'use strict';

const { detectarCategoria } = require('../bot/categories');
const { categoryFromCatalog } = require('../bot/merchants');
const { normalizeText } = require('../bot/text-utils');

// Converte transações do Pluggy em gastos e entradas do SalvaMoney.
// Funções puras: decidem o que importar, o que ignorar e em qual categoria.

const DESCRIPTION_MAX = 60;
// Ids vindos da API viram chaves no banco de dados: só o formato esperado é aceito.
const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{2,79}$/;

// Categoria do Pluggy (nome em inglês) → categoria do SalvaMoney.
const CATEGORY_BY_NAME = [
  [/grocer|supermarket/, 'Alimentação'],
  [/food|eating out|restaurant|delivery|drinks/, 'Alimentação'],
  [/gym|fitness|wellness|sports practice/, 'Academia'],
  [/telecom|internet|mobile|\btv\b|housing|rent\b|utilit|electricity|water|houseware|urban land/, 'Moradia'],
  [/health|pharmac|dentist|hospital|optometr|clinic/, 'Saúde'],
  [/education|school|universit|course|bookstore/, 'Educação'],
  [/clothing|apparel/, 'Roupas'],
  [/transport|taxi|ride-?hailing|gas station|parking|toll|automotive|vehicle|car rental|bicycle|traffic/, 'Transporte'],
  [/leisure|entertainment|streaming|gaming|digital services|travel|airline|accom+odation|ticket|gambling|lottery|bet/, 'Lazer'],
];
// Dois primeiros dígitos do id de categoria do Pluggy, usados quando o nome não ajuda.
const CATEGORY_BY_PREFIX = {
  '09': 'Lazer',
  10: 'Alimentação',
  11: 'Alimentação',
  12: 'Lazer',
  14: 'Lazer',
  17: 'Moradia',
  18: 'Saúde',
  19: 'Transporte',
  21: 'Lazer',
};
const CARD_PAYMENT = /credit card payment/;
const CARD_PAYMENT_TEXT = /\b(?:pagamento|pagto|pgto|pag)\.?\s+(?:de\s+|da\s+)?fatura\b|\bfatura\s+(?:de\s+|do\s+|da\s+)?cartao\b|\b(?:pagamento|pagto|pgto)\.?\s+(?:de\s+|do\s+)?cartao\s+(?:de\s+)?credito\b|\bpgto fat\b|\bfatura paga\b/;
const OWN_TRANSFER = /same person transfer|same ownership/;
const OWN_TRANSFER_TEXT = /\b(?:mesma titularidade|entre contas proprias|transferencia entre contas|transf entre contas|resgate (?:de )?conta|guardado na caixinha|dinheiro guardado|dinheiro resgatado|reserva (?:guardada|resgatada))\b/;
const INVESTMENT = /^investments?\b|fixed income|mutual fund|variable income|\bpension\b|automatic investment|margin/;
const INVESTMENT_TEXT = /\b(?:aplicacao|aplic\.?|resgate|rdb|cdb|lci|lca|tesouro direto|fundo de investimento|compra de acoes|corretora|previdencia privada)\b/;
const REFUND_TEXT = /\b(?:estorno|estornado|devolucao|reembolso|chargeback|cancelamento de compra|pix devolvido)\b/;
const SALARY = /\bsalary\b|\bwages?\b|\bretirement\b/;
const SALARY_TEXT = /\b(?:salario|folha de pagamento|pagamento de salario|pgto salario|proventos|remuneracao|pro-?labore|credito de salario|liquido de vencimento|aposentadoria|beneficio inss)\b/;
const RETIREMENT = /\bretirement\b|\baposentadoria\b|\bbeneficio inss\b/;
// Prefixos de intermediários de pagamento nas faturas ("PAG*", "MP *"...).
const INTERMEDIARY_PREFIX = /^(?:mercado\s?pago|mp|pagseguro|pag|pg|picpay|sumup|iz|zp|ebanx|ebn|dl|paypal|stone|cielo|infinitepay|ton|hotmart|htm|eduzz|kiwify|pagarme|pgme|asaas|stripe|sq)\s*\*\s*/;

function text(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function safeKey(value) {
  const key = String(value ?? '').trim();

  return SAFE_KEY.test(key) ? key : null;
}

function roundMoney(value) {
  return Math.round(Number(value) * 100) / 100;
}

function moneyOrNull(value) {
  return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? roundMoney(value) : null;
}

// Datas do Pluggy costumam vir como meia-noite UTC: nesse caso vale o dia informado,
// sem converter para o fuso local (que voltaria um dia).
function transactionDate(value, toLocalIso) {
  const raw = value instanceof Date ? value.toISOString() : String(value || '');
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}):(\d{2}))?/);

  if (!match) {
    return null;
  }

  if (!match[2] || (match[2] === '00' && match[3] === '00' && match[4] === '00')) {
    return match[1];
  }

  const date = new Date(raw);

  return Number.isNaN(date.getTime()) ? match[1] : toLocalIso(date);
}

function pluggyCategoryToLocal(category, categoryId) {
  const name = normalizeText(category);

  if (name) {
    const found = CATEGORY_BY_NAME.find(([pattern]) => pattern.test(name));

    if (found) {
      return found[1];
    }
  }

  const id = String(categoryId || '');

  if (/^\d{8}$/.test(id)) {
    if (id.startsWith('0703')) {
      return 'Academia';
    }

    if (id.startsWith('0701')) {
      return 'Moradia';
    }

    if (id.startsWith('0702')) {
      return 'Educação';
    }

    if (id.startsWith('0804')) {
      return 'Roupas';
    }

    return CATEGORY_BY_PREFIX[id.slice(0, 2)] || null;
  }

  return null;
}

// Ordem: regras e categorias do usuário, estabelecimento conhecido, categoria do
// Pluggy e, por último, palavras-chave do catálogo.
function categorizeExpense({ category, categoryId, customCategories = [], description }) {
  const normalized = normalizeText(description);
  const withoutPrefix = normalized.replace(INTERMEDIARY_PREFIX, '');

  if (customCategories.length) {
    const custom = detectarCategoria(description, customCategories);

    if (custom !== detectarCategoria(description, [])) {
      return custom;
    }
  }

  return categoryFromCatalog(normalized, { keywords: false }) ||
    pluggyCategoryToLocal(category, categoryId) ||
    categoryFromCatalog(withoutPrefix) ||
    'Outros';
}

function displayDescription(transaction) {
  const base = text(transaction.description) || text(transaction.descriptionRaw) || text(transaction.merchant?.name) || 'Lançamento do banco';
  const meta = transaction.creditCardMetadata || {};
  const installments = Number(meta.totalInstallments) > 1 && Number(meta.installmentNumber) > 0
    ? ` (${Number(meta.installmentNumber)}/${Number(meta.totalInstallments)})`
    : '';
  const hasSuffix = installments && /\b\d{1,2}\s*\/\s*\d{1,2}\b/.test(base);

  return `${base.slice(0, DESCRIPTION_MAX - (hasSuffix ? 0 : installments.length))}${hasSuffix ? '' : installments}`;
}

function isDebit(transaction, account) {
  const type = String(transaction.type || '').toUpperCase();

  if (type === 'DEBIT') {
    return true;
  }

  if (type === 'CREDIT') {
    return false;
  }

  // Sem o tipo: em conta, saída é negativa; em cartão, compra é positiva.
  return account?.type === 'CREDIT' ? Number(transaction.amount) > 0 : Number(transaction.amount) < 0;
}

// "Pagamento de fatura Enel" é conta de consumo; fatura de cartão não cita estabelecimento.
function isCardBillPayment(category, searchable) {
  if (CARD_PAYMENT.test(category)) {
    return true;
  }

  return CARD_PAYMENT_TEXT.test(searchable) && !categoryFromCatalog(searchable, { keywords: false });
}

// Decide o destino de uma transação: gasto, entrada ou ignorada (com o motivo).
function classifyTransaction(transaction, account, { toLocalIso } = {}) {
  const amount = Math.abs(Number(transaction?.amountInAccountCurrency ?? transaction?.amount));
  const id = safeKey(transaction?.id);
  const status = String(transaction?.status || 'POSTED').toUpperCase();
  const date = transactionDate(transaction?.date, toLocalIso || ((value) => value.toISOString().slice(0, 10)));

  if (!id || !Number.isFinite(amount) || amount <= 0 || !date) {
    return { kind: 'ignored', reason: 'invalida' };
  }

  if (status !== 'POSTED') {
    return { kind: 'ignored', reason: 'pendente' };
  }

  const category = normalizeText(transaction.category);
  const searchable = normalizeText([transaction.description, transaction.descriptionRaw, transaction.merchant?.name, transaction.merchant?.businessName].filter(Boolean).join(' '));
  const debit = isDebit(transaction, account);
  const value = roundMoney(amount);
  const meta = transaction.creditCardMetadata || {};
  const base = {
    accountId: safeKey(account?.id || transaction.accountId),
    category: transaction.category || null,
    categoryId: transaction.categoryId || null,
    date,
    description: displayDescription(transaction),
    id,
    installment: Number(meta.totalInstallments) > 1,
    installments: Number(meta.totalInstallments) > 1 ? Math.min(Math.round(Number(meta.totalInstallments)), 999) : null,
    searchable,
    value,
  };
  const ignored = (reason) => ({ date, id, kind: 'ignored', reason, value });

  if (account?.type === 'CREDIT') {
    // No cartão, crédito é pagamento da fatura ou estorno: não é entrada de dinheiro.
    return debit
      ? { ...base, kind: 'expense' }
      : ignored(REFUND_TEXT.test(searchable) ? 'estorno' : 'pagamento_fatura');
  }

  if (OWN_TRANSFER.test(category) || OWN_TRANSFER_TEXT.test(searchable)) {
    return ignored('transferencia_propria');
  }

  if (INVESTMENT.test(category) || (!category && INVESTMENT_TEXT.test(searchable))) {
    return ignored('investimento');
  }

  if (debit) {
    // A fatura não vira gasto: as compras do cartão é que contam (importadas do cartão
    // conectado ou registradas pelo usuário). Contar a fatura seria contar em dobro.
    return isCardBillPayment(category, searchable)
      ? ignored('pagamento_fatura')
      : { ...base, kind: 'expense' };
  }

  if (REFUND_TEXT.test(searchable)) {
    return ignored('estorno');
  }

  const salary = SALARY.test(category) || SALARY_TEXT.test(searchable);

  return {
    ...base,
    kind: 'income',
    salary,
    salaryLabel: salary && (RETIREMENT.test(category) || RETIREMENT.test(searchable)) ? 'aposentadoria' : 'salário',
  };
}

// Só o que o bot precisa da conta: nunca o número completo nem dados do titular.
function accountSummary(account, { now }) {
  const number = String(account?.number || '').replace(/\D/g, '');
  const credit = account?.creditData || {};
  const summary = {
    atualizadoEm: now.toISOString(),
    final: number ? number.slice(-4) : null,
    itemId: safeKey(account?.itemId),
    moeda: text(account?.currencyCode) || 'BRL',
    nome: text(account?.marketingName || account?.name).slice(0, 60) || 'Conta',
    saldo: moneyOrNull(account?.balance),
    subtipo: text(account?.subtype) || null,
    tipo: account?.type === 'CREDIT' ? 'CREDIT' : 'BANK',
  };

  if (summary.tipo === 'CREDIT') {
    summary.bandeira = text(credit.brand) || null;
    summary.limite = moneyOrNull(credit.creditLimit);
    summary.limiteDisponivel = moneyOrNull(credit.availableCreditLimit);
    summary.fechamento = transactionDate(credit.balanceCloseDate, (value) => value.toISOString().slice(0, 10));
    summary.vencimento = transactionDate(credit.balanceDueDate, (value) => value.toISOString().slice(0, 10));
    summary.pagamentoMinimo = moneyOrNull(credit.minimumPayment);
  }

  return summary;
}

function investmentSummary(investment, { now }) {
  return {
    atualizadoEm: now.toISOString(),
    emissor: text(investment?.issuer).slice(0, 60) || null,
    itemId: safeKey(investment?.itemId),
    nome: text(investment?.name).slice(0, 80) || 'Investimento',
    saldo: moneyOrNull(investment?.balance),
    status: text(investment?.status) || null,
    subtipo: text(investment?.subtype) || null,
    tipo: text(investment?.type) || 'OTHER',
    indexador: text(investment?.rateType).slice(0, 20) || null,
    rendimento: moneyOrNull(investment?.amountProfit),
    taxa: moneyOrNull(investment?.rate),
    valorAplicado: moneyOrNull(investment?.amountOriginal),
    vencimento: transactionDate(investment?.dueDate, (value) => value.toISOString().slice(0, 10)),
  };
}

module.exports = {
  accountSummary,
  categorizeExpense,
  classifyTransaction,
  displayDescription,
  investmentSummary,
  pluggyCategoryToLocal,
  safeKey,
  transactionDate,
};
