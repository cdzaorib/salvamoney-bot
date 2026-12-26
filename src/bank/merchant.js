'use strict';

const { normalizeText } = require('../bot/text-utils');
const { findBrand } = require('./brands');

const MAX_KEY_TOKENS = 4;
const MAX_INSTALLMENTS = 60;
const SAME_NAME = 0.6;

// Intermediadores de pagamento: o nome da loja vem depois do asterisco.
const GATEWAY = /^(?:(?:compra|cartao|cart|debito|deb|credito|cred|aprovada|nacional|no|de|com)\s+)*(?:pag(?:seguro|s)?|mp|mercado ?pago|mercpago|ifd|ifood|pg|pagar ?me|sumup|stone|ton|zp|ec|ebw|htm|hotmart|kiwify|eduzz|picpay|nupay|asaas|iugu|cielo|rede|getnet|payu|paypal|ebanx|dl|dm|google|vindi|pagbank)\s*\*\s*/;

// Palavras do banco, não da loja.
const LEADING_NOISE = new Set([
  'a', 'agendado', 'aprovada', 'aut', 'automatico', 'boleto', 'cancelada', 'cancelamento', 'cartao', 'code', 'com', 'compra',
  'compras', 'conta', 'credito', 'de', 'deb', 'debito', 'devolucao', 'doc', 'efetuada', 'efetuado', 'em', 'emitido', 'enviada',
  'enviado', 'est', 'estabelecimento', 'estornada', 'estorno', 'internacional', 'nacional', 'no', 'na', 'pagamento', 'pagto',
  'para', 'pgto', 'pix', 'qr', 'qrcode', 'qrs', 'realizada', 'realizado', 'recebido', 'reembolso', 'saida', 'ted', 'titulo',
  'transf', 'transferencia', 'via',
]);
const TRAILING_NOISE = new Set(['br', 'bra', 'brasil', 'com', 'eireli', 'epp', 'ltda', 'me', 'sa']);
const DROPPED = new Set(['www', 'http', 'https', 'help', 'ltda', 'eireli', 'epp', 'filial', 'lj']);
const CONNECTORS = new Set(['da', 'das', 'de', 'do', 'dos', 'e']);
// Tipo de comércio: "Padaria do Zé" e "Padaria do João" só têm isto em comum.
const GENERIC = new Set([
  'academia', 'auto', 'bar', 'cafe', 'casa', 'clinica', 'comercio', 'farmacia', 'lanchonete', 'loja', 'lojas', 'mercado',
  'mercearia', 'padaria', 'pizzaria', 'posto', 'restaurante',
]);
// O extrato corta e o usuário resume: "SUPERMERC", "mercado" e "supermercado" se equivalem.
const SYNONYMS = [
  ['mercado', /^(?:(?:super|hiper|mini)?merc(?:ad\w*)?|superm\w*)$/],
  ['restaurante', /^rest(?:aur\w*)?$/],
  ['farmacia', /^(?:farm(?:ac\w*)?|drog(?:aria)?s?)$/],
  ['padaria', /^(?:padar\w*|panif\w*)$/],
  ['lanchonete', /^lanch\w*$/],
  ['pizzaria', /^pizz\w*$/],
];
// "IFD*RESTAURANTE SABOR" é o pedido que a pessoa anota como "ifood".
const IFOOD_ORDER = /(?:^|\s)(?:ifd|ifood)\s*\*/;
const CITY_COUNTRY = /\b(?:sao paulo|rio de janeiro|belo horizonte|porto alegre|curitiba|brasilia|salvador|fortaleza|recife|osasco|barueri|campinas|guarulhos|florianopolis|goiania)\s+(?:br|bra|brasil)\s*$/;

const INSTALLMENT_PATTERNS = [
  /\((\d{1,2})\s*\/\s*(\d{1,2})\s*x?\)/,
  /\b(?:parcela|parc|pcl)\.?\s*(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})\b/,
];
const BARE_INSTALLMENT = /(?:^|\s)(\d{1,2})\/(\d{1,2})\s*$/;
const INSTALLMENT_OR_DATE = [
  /\(\s*\d{1,2}\s*\/\s*\d{1,2}\s*x?\s*\)/g,
  /\b(?:parcela|parc|pcl)\.?\s*\d{1,2}\s*(?:\/|de)\s*\d{1,2}\b/g,
  /(?<!\d)\d{1,2}\/\d{1,2}(?:\/\d{2,4})?(?!\d)/g,
];

function validInstallment(match) {
  const num = Number(match?.[1]);
  const total = Number(match?.[2]);

  return Number.isInteger(num) && Number.isInteger(total) && num >= 1 && total >= 2 &&
    total <= MAX_INSTALLMENTS && num <= total
    ? { num, total }
    : null;
}

// Lê "Parcela 3/10", "PARC 03/10" ou "(3/10x)". O formato solto "03/10" só vale
// no cartão: na conta corrente ele costuma ser uma data.
function parseInstallment(description, { allowBare = false } = {}) {
  const text = normalizeText(description);

  for (const pattern of INSTALLMENT_PATTERNS) {
    const installment = validInstallment(text.match(pattern));

    if (installment) {
      return installment;
    }
  }

  return allowBare ? validInstallment(text.match(BARE_INSTALLMENT)) : null;
}

// Apaga mantendo o tamanho, para achar o texto original (com acento) pela posição.
function blank(text, pattern) {
  return text.replace(pattern, (match) => ' '.repeat(match.length));
}

function tokensOf(value) {
  const source = String(value || '').normalize('NFC');
  let text = normalizeText(source);
  const original = text.length === source.length ? source : text;

  INSTALLMENT_OR_DATE.forEach((pattern) => {
    text = blank(text, pattern);
  });

  const withoutGateway = blank(text, GATEWAY);

  text = blank(withoutGateway.trim() ? withoutGateway : text, CITY_COUNTRY);

  const tokens = [...text.matchAll(/[a-z0-9]+/g)]
    .map((match) => ({ key: match[0], label: original.slice(match.index, match.index + match[0].length) }))
    .filter(({ key }, index) => !DROPPED.has(key) &&
      (key.match(/\d/g) || []).length < 3 && (!/^\d+$/.test(key) || index === 0));

  while (tokens.length > 1 && LEADING_NOISE.has(tokens[0].key)) {
    tokens.shift();
  }

  while (tokens.length > 1 && TRAILING_NOISE.has(tokens[tokens.length - 1].key)) {
    tokens.pop();
  }

  // Só sobrou ruído ("PIX ENVIADO"): não há estabelecimento para identificar.
  return tokens.length === 1 && LEADING_NOISE.has(tokens[0].key) ? [] : tokens.slice(0, MAX_KEY_TOKENS);
}

function brandOf(description) {
  return findBrand(normalizeText(description).replace(/[^a-z0-9]+/g, ' ').trim());
}

// Chave estável do estabelecimento, sem número de parcela, data, filial ou intermediador.
function merchantKey(description) {
  return brandOf(description)?.key || tokensOf(description).map(({ key }) => key).join(' ');
}

function merchantLabel(description) {
  const brand = brandOf(description);

  if (brand) {
    return brand.label;
  }

  return tokensOf(description)
    .map(({ key, label }, index) => (index > 0 && CONNECTORS.has(key)
      ? key
      : `${label[0].toUpperCase()}${label.slice(1).toLowerCase()}`))
    .join(' ') || 'Sem nome';
}

function tokensMatch(a, b) {
  if (a === b) {
    return true;
  }

  const [short, long] = a.length <= b.length ? [a, b] : [b, a];

  return (short.length >= 4 && long.startsWith(short)) || (short.length >= 5 && long.includes(short));
}

function isFoodOrder(description, otherKey) {
  return otherKey === 'ifood' && IFOOD_ORDER.test(normalizeText(description));
}

// 0 = nada em comum, 1 = mesmo estabelecimento.
function merchantSimilarity(a, b) {
  const keyA = merchantKey(a);
  const keyB = merchantKey(b);

  if (!keyA || !keyB) {
    return 0;
  }

  if (keyA === keyB || isFoodOrder(a, keyB) || isFoodOrder(b, keyA)) {
    return 1;
  }

  const branded = brandOf(a) || brandOf(b);
  const relevant = (key) => key.split(' ').filter((token) => !CONNECTORS.has(token))
    .map((token) => SYNONYMS.find(([, pattern]) => pattern.test(token))?.[0] || token);
  const tokensA = relevant(keyA);
  const tokensB = relevant(keyB);
  const matchedA = tokensA.filter((token) => tokensB.some((other) => tokensMatch(token, other)));
  const matchedB = tokensB.filter((token) => tokensA.some((other) => tokensMatch(token, other)));

  if (!matchedA.length) {
    return 0;
  }

  // "mercado" não é "Mercado Livre" e "Uber" não é "Uber Eats": parecido, não igual.
  if (branded) {
    return 0.5;
  }

  const onlyGeneric = matchedA.every((token) => GENERIC.has(token)) || matchedB.every((token) => GENERIC.has(token));

  // Os dois lados têm nome próprio e ele não bate: são lojas diferentes.
  if (onlyGeneric && matchedA.length < tokensA.length && matchedB.length < tokensB.length) {
    return 0.3;
  }

  return Math.min(1, matchedA.length / Math.min(tokensA.length, tokensB.length));
}

function sameMerchant(a, b) {
  return merchantSimilarity(a, b) >= SAME_NAME;
}

module.exports = {
  MAX_INSTALLMENTS,
  SAME_NAME,
  merchantKey,
  merchantLabel,
  merchantSimilarity,
  parseInstallment,
  sameMerchant,
};
