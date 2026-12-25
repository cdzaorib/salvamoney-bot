'use strict';

const { normalizeText } = require('../bot/text-utils');

// O que cada movimentação representa. Só GASTO entra na conta do mês: pagar a
// fatura ou mover dinheiro entre as próprias contas não é gastar de novo.
const TIPOS = {
  CREDITO: 'credito',
  ESTORNO: 'estorno',
  FATURA: 'fatura',
  FATURA_PARCELADA: 'fatura_parcelada',
  GASTO: 'gasto',
  INVESTIMENTO: 'investimento',
  PROPRIA: 'transferencia',
  RENDA: 'renda',
  RESGATE: 'resgate',
};

const DAY_MS = 86400000;
const SAME_PAYMENT_DAYS = 20;
const UTILITIES = /\b(?:energia|luz|agua|gas|internet|telefone|telefonia|celular|movel|claro|vivo|tim|oi|net|sky|enel|cemig|copel|light|sabesp|copasa|condominio|escola|faculdade|plano de saude)\b/;
// Um nome destes sozinho já fala do cartão. Os outros também são lojas, seguradoras e companhias.
const BANK_NAMES = 'nubank|nu pagamentos|nu financeira|itau|itaucard|bradesco|bradescard|santander|c6|inter|xp|btg|ourocard|banco do brasil|bb|neon|next|digio|credicard';
const ISSUER_NAMES = `${BANK_NAMES}|caixa|pan|will|porto|carrefour|picpay|mercado pago|renner|riachuelo|cea|latam`;
const FLAGS = 'visa|master|mastercard|elo|amex|hipercard';
const ISSUER = new RegExp(`\\b(?:${ISSUER_NAMES})\\b`);
const ISSUERS = new RegExp(`\\b(?:${ISSUER_NAMES}|${FLAGS})\\b`);
const ISSUER_WORDS = new RegExp(`\\b(?:${ISSUER_NAMES}|${FLAGS}|banco|bank|card|black|gold|platinum|infinite|internacional|ultravioleta)\\b`, 'g');
const PAYMENT = '(?:pagamento|pagto|pgto|pag|paga|debito|deb|quitacao)';
const BILL_CARD = /\bcart(?:ao|oes)?(?: de)? cred(?:ito)?\b|\bfat(?:ura)?s? (?:do |de |da )?cart(?:ao)?\b|\bcredit card payment\b/;
const BILL_ALONE = new RegExp(`^(?:${PAYMENT}\\s+)?(?:efetuado |automatico |antecipado |online )?(?:de |da )?fatura(?: (?:efetuado|automatico|paga))?$`);
const BILL_PAYMENT = new RegExp(`\\b${PAYMENT}\\b.*\\bfat(?:ura)?\\b|\\bfatura paga\\b`);
// "Parte da fatura de setembro", "o mínimo do cartão" e "conta do cartão" ainda são a fatura.
const BILL_WORDS = new RegExp(`\\b(?:${[
  'faturas?', 'cart(?:ao|oes)', 'credito', 'boletos?', 'contas?', 'pagamentos?', 'pagto', 'pgto', 'pagando', 'quitacao', 'debito automatico',
  'd?[aeo]s?', 'n[ao]', 'meu', 'minha', 'valor', 'minimo', 'total', 'parcial', 'parte', 'resto', 'restante', 'metade', 'tod[ao]', 'inteir[ao]',
  'mes', 'd?est[ea]', 'd?ess[ea]', 'atual', 'passad[ao]', 'anterior', 'atrasad[ao]', 'vencid[ao]', 'abert[ao]', 'fechad[ao]',
  'janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
].join('|')})\\b`, 'g');
// Dentro do cartão, "PAG*LOJA" é compra pelo PagSeguro; pagamento vem por extenso.
const CARD_PAYMENT = /\b(?:pagamentos?|pagto|pgto)\b|\bpag (?:de |da )?fat(?:ura)?\b/;
const OWN_TRANSFER = /\b(?:transferencia|transf|pix|ted|tef)\b.*\b(?:entre (?:minhas |suas )?contas|mesma titularidade|mesmo titular|contas? proprias?)\b|\btransfer between own accounts\b/;
const INVESTMENT = /\b(?:aplicacao|aplic|invest(?:imento|imentos)?|cdb|rdb|lci|lca|tesouro direto|poupanca|caixinha|cofrinho|porquinho|dinheiro guardado|guardar dinheiro)\b/;
const REFUND = /\b(?:estorno|estornada|devolucao|devolvid[oa]|reembolso|chargeback|cancelamento|compra cancelada)\b/;
const SALARY = /\b(?:salario|folha de pagamento|folha pagto|proventos?|remuneracao|cred salario|13o? salario|decimo terceiro)\b/;

const INVESTMENT_CATEGORIES = new Set(['investments', 'automatic investment', 'fixed income', 'mutual funds', 'variable income', 'margin', 'pension']);
const INCOME_CATEGORIES = new Set(['income', 'salary', 'retirement', 'government aid']);

function clean(value) {
  return normalizeText(value).replace(/[^a-z0-9]+/g, ' ').trim();
}

function isCardBillPayment(text) {
  if (BILL_CARD.test(text) || BILL_ALONE.test(text)) {
    return true;
  }

  // "Pagamento fatura Claro" é conta de telefone; "fatura Nubank" é cartão.
  return BILL_PAYMENT.test(text) && ISSUERS.test(text) && !UTILITIES.test(text);
}

// "Fatura da luz" e "fatura da Claro" são contas da casa, não a fatura do cartão.
function isUtility(value) {
  return UTILITIES.test(clean(value));
}

// "Nubank", "banco inter" e "itaú black": só o nome de quem emite o cartão.
function isIssuerName(value) {
  const text = clean(value);

  return ISSUERS.test(text) && !text.replace(ISSUER_WORDS, '').trim();
}

// Quem escreve "paguei o nubank 1200" está pagando a fatura.
function isBankName(value) {
  return new RegExp(`^(?:banco |cartao )?(?:${BANK_NAMES}|nu)(?: bank)?$`).test(clean(value));
}

// Onde a pessoa deixa dinheiro: "tenho 500 no picpay". Loja e bandeira de cartão ficam de fora.
function isAccountName(value) {
  return isBankName(value) || /^(?:banco )?(?:caixa(?: economica| tem)?|pan|will|picpay|mercado pago|pagbank|pagseguro|sicoob|sicredi|banrisul)$/.test(clean(value));
}

// Como a pessoa escreve: "fatura nubank", "cartão", "fatura de setembro" ou só "fatura".
function isBillDescription(value) {
  const text = clean(value);

  if (UTILITIES.test(text.replace(ISSUER_WORDS, ' '))) {
    return false;
  }

  return isCardBillPayment(text) || (/\bfaturas?\b/.test(text) && (/\bcart(?:ao|oes)\b/.test(text) || ISSUERS.test(text))) ||
    (/\b(?:faturas?|cart(?:ao|oes))\b/.test(text) && !text.replace(ISSUER_WORDS, ' ').replace(BILL_WORDS, ' ').trim());
}

// Uma palavra que fala da fatura ou só liga a frase, e não o nome de um cartão.
function isBillWord(word) {
  return !clean(word).replace(BILL_WORDS, '').trim();
}

function isRefundDescription(value) {
  return REFUND.test(clean(value));
}

function sameHolder(row) {
  const { holder, counterpart } = row;

  if (holder?.document && counterpart?.document) {
    return holder.document === counterpart.document;
  }

  const name = clean(holder?.name);

  return Boolean(name) && name.includes(' ') && name === clean(counterpart?.name);
}

function classifyCard(row, text, category) {
  if (row.flow === 'entrada') {
    if (row.operation === 'ESTORNO' || REFUND.test(text)) {
      return TIPOS.ESTORNO;
    }

    return row.operation === 'PAGAMENTO_FATURA' || row.operation === 'PAGAMENTO' ||
      category === 'credit card payment' || CARD_PAYMENT.test(text)
      ? TIPOS.FATURA
      : TIPOS.CREDITO;
  }

  // Parcelar a fatura refinancia compras que já contaram como gasto.
  if (['BILL_INSTALLMENT', 'REVOLVING_CREDIT'].includes(row.otherCredit) ||
      /\b(?:parcelamento|parcelam) (?:de |da )?fatura\b|\bcredito rotativo\b/.test(text)) {
    return TIPOS.FATURA_PARCELADA;
  }

  return TIPOS.GASTO;
}

function classifyBank(row, text, category) {
  if (category.startsWith('same person transfer') || OWN_TRANSFER.test(text) || sameHolder(row)) {
    return TIPOS.PROPRIA;
  }

  if (row.flow === 'saida') {
    if (category === 'credit card payment' || isCardBillPayment(text)) {
      return TIPOS.FATURA;
    }

    return INVESTMENT_CATEGORIES.has(category) || INVESTMENT.test(text)
      ? TIPOS.INVESTIMENTO
      : TIPOS.GASTO;
  }

  if (['FOLHA_PAGAMENTO', 'PORTABILIDADE_SALARIO'].includes(row.operation) || INCOME_CATEGORIES.has(category) || SALARY.test(text)) {
    return TIPOS.RENDA;
  }

  if (['RESGATE_APLIC_FINANCEIRA', 'RENDIMENTO_APLIC_FINANCEIRA'].includes(row.operation) ||
      INVESTMENT_CATEGORIES.has(category) || INVESTMENT.test(text) || /\b(?:resgate|rendimento)\b/.test(text)) {
    return TIPOS.RESGATE;
  }

  return REFUND.test(text) ? TIPOS.ESTORNO : TIPOS.CREDITO;
}

function classifyMovement(row) {
  const text = clean(row.description);
  const category = clean(row.category);

  return row.kind === 'CREDIT' ? classifyCard(row, text, category) : classifyBank(row, text, category);
}

function daysBetween(a, b) {
  return Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
}

// Só há par quando existe exatamente um candidato de cada lado: valor igual por
// coincidência não pode esconder um gasto.
function uniquePairs(left, right, matches) {
  const pairs = [];

  left.forEach((a) => {
    const candidates = right.filter((b) => matches(a, b));

    if (candidates.length === 1 && left.filter((other) => matches(other, candidates[0])).length === 1) {
      pairs.push([a, candidates[0]]);
    }
  });

  return pairs;
}

// Pagamentos vistos do lado do cartão ou da fatura, sem repetir o mesmo pagamento.
function cardSettlements(rows, bills) {
  return [
    ...rows.filter((row) => row.kind === 'CREDIT' && row.tipo === TIPOS.FATURA)
      .map((row) => ({ cents: row.cents, date: row.date })),
    ...bills.flatMap((bill) => [...bill.payments, { cents: bill.totalCents, date: bill.dueDate }]),
  ].filter((item, index, all) => item.cents > 0 && all.findIndex((other) =>
    other.cents === item.cents && Math.abs(daysBetween(other.date, item.date)) <= 5) === index);
}

function knownStranger(row) {
  return Boolean(row.holder?.name && row.counterpart?.name) && !sameHolder(row);
}

// Boleto para emissor de cartão sem a fatura correspondente à vista: só o usuário sabe.
function looksLikeBill(row) {
  const text = clean(row.description);

  return row.kind === 'BANK' && row.flow === 'saida' && row.tipo === TIPOS.GASTO &&
    (row.operation === 'BOLETO' || /\b(?:boleto|titulo)\b/.test(text)) && ISSUERS.test(text) && !UTILITIES.test(text);
}

// "Fatura do Itaú" diz de qual cartão é. "Fatura Visa" ou só "fatura", não.
function namesIssuer(value) {
  return ISSUER.test(clean(value));
}

// Quem escreve "paguei a fatura 612" costuma deixar os centavos de fora.
function isRoughlySame(cents, other) {
  return Math.abs(cents - other) < 100;
}

// A fatura vence uma vez por mês: o mesmo valor em até 20 dias é o mesmo pagamento, mesmo que a
// pessoa só avise depois.
function isSameBillPayment(row, { cents, date }) {
  return row.tipo === TIPOS.FATURA && isRoughlySame(row.cents, cents) && Math.abs(daysBetween(row.date, date)) <= SAME_PAYMENT_DAYS;
}

// Segunda passada: usa os dois lados da operação quando a descrição não ajuda.
// É o que pega o boleto "NU PAGAMENTOS SA" ou o Pix para a própria conta em outro banco.
// `natureOf` traz o que o usuário já respondeu sobre aquele estabelecimento.
function classifyMovements(rows, bills = [], natureOf = () => null) {
  const typed = rows.map((row) => {
    const tipo = classifyMovement(row);

    return { ...row, tipo: tipo === TIPOS.GASTO ? natureOf(row) || tipo : tipo };
  });
  const bankOut = typed.filter((row) => row.kind === 'BANK' && row.flow === 'saida' && row.tipo === TIPOS.GASTO);

  cardSettlements(typed, bills).forEach((payment) => {
    const candidates = bankOut.filter((row) => row.tipo === TIPOS.GASTO && row.cents === payment.cents &&
      row.operation !== 'CARTAO' && !/^compra\b/.test(clean(row.description)) &&
      Math.abs(daysBetween(row.date, payment.date)) <= 5);
    const issuers = candidates.filter((row) => ISSUERS.test(clean(row.description)));
    const [match, ...others] = candidates.length > 1 ? issuers : candidates;

    if (match && !others.length) {
      match.tipo = TIPOS.FATURA;
    }
  });

  const transfer = (tipo, flow) => (row) => row.kind === 'BANK' && row.flow === flow && row.tipo === tipo &&
    row.transfer && !knownStranger(row);

  uniquePairs(
    typed.filter(transfer(TIPOS.GASTO, 'saida')),
    typed.filter(transfer(TIPOS.CREDITO, 'entrada')),
    (out, incoming) => out.account !== incoming.account && out.cents === incoming.cents &&
      Math.abs(daysBetween(out.date, incoming.date)) <= 1
  ).forEach((pair) => pair.forEach((row) => {
    row.tipo = TIPOS.PROPRIA;
  }));

  typed.filter((row) => looksLikeBill(row) && !natureOf(row)).forEach((row) => {
    row.talvezFatura = true;
  });

  return typed;
}

module.exports = {
  TIPOS,
  classifyMovement,
  classifyMovements,
  daysBetween,
  isAccountName,
  isBankName,
  isBillDescription,
  isBillWord,
  isIssuerName,
  isRefundDescription,
  isRoughlySame,
  isSameBillPayment,
  isUtility,
  namesIssuer,
};
