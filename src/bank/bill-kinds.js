'use strict';

const { normalizeText } = require('../bot/text-utils');
const { sameMerchant } = require('./merchant');

const words = (...list) => new RegExp(`\\b(?:${list.join('|')})\\b`);

const TELECOM = words(
  'vivo', 'telefonica', 'claro', 'tim', 'oi', 'sky', 'algar', 'nextel', 'embratel', 'desktop', 'sumicity', 'unifique', 'ligga', 'vero', 'giga\\w*',
  '\\w*(?:net|telecom\\w*|fibra|fiber|link)'
);
const SCHOOLS = words(
  'col', 'inst', 'instituto', 'educa\\w*', 'ensino', 'facul\\w*', 'univer\\w*', 'escola', 'colegio', 'anhanguera', 'unip', 'estacio', 'uninove', 'unopar', 'uninter',
  'unicesumar', 'mackenzie', 'puc', 'fmu', 'cruzeiro do sul', 'senac', 'senai', 'sesi', 'objetivo', 'anglo', 'poliedro', 'positivo', 'maple bear', 'kumon', 'wizard',
  'ccaa', 'cna', 'fisk', 'yazigi', 'cultura inglesa'
);

// Como a pessoa chama a conta (`names`) e quem aparece no extrato (`payees`): "luz" vira "ENEL
// DISTRIBUICAO SP". `steady` marca a que cobra quase sempre o mesmo valor, e `parcelas`, em até quantas
// vezes o imposto pode ser pago.
const BILLS = [
  { names: words('luz', 'energia', 'eletrica', 'eletricidade'), payees: words(
    'enel', 'eletropaulo', 'cemig', 'copel', 'celpe', 'coelba', 'cosern', 'energisa', 'cpfl', 'rge', 'equatorial', 'neoenergia', 'edp', 'celesc', 'ceee', 'elektro',
    'light', 'celg', 'ceb', 'eletro\\w*'
  ) },
  { names: words('agua', 'esgoto'), payees: words(
    'sabesp', 'copasa', 'cedae', 'corsan', 'embasa', 'compesa', 'cagece', 'caesb', 'casan', 'caern', 'cagepa', 'caema', 'cesan', 'cosanpa', 'saae', 'semae', 'dmae', 'daae',
    'samae', 'aegea', 'brk', 'igua', 'aguas', 'sane\\w*', 'sanasa'
  ) },
  { names: words('gas', 'botijao'), payees: words('naturgy', 'ceg', '\\w*ga[sz]', '\\w*gasbras') },
  { names: words('internet', 'wi ?fi', 'fibra', 'banda larga'), payees: TELECOM },
  { names: words('celular', 'telefone', 'telefonia', 'linha', 'plano'), payees: TELECOM },
  { names: words('tv', 'televisao'), payees: TELECOM },
  { names: words('aluguel', 'locacao'), payees: words('quinto ?andar', 'loft', 'imob\\w*', 'imove\\w*', 'locac\\w*', 'predial'), steady: true },
  { names: words('condominio'), payees: words('cond', 'condom\\w*', 'edif\\w*', 'resid\\w*', 'superlogica', 'lello', 'administradora') },
  { names: words('escola', 'escolinha', 'colegio', 'creche', 'bercario', 'matricula', 'rematricula'), payees: SCHOOLS, steady: true },
  { names: words('faculdade', 'universidade', 'graduacao', 'pos', 'mestrado', 'matricula', 'rematricula'), payees: SCHOOLS, steady: true },
  { names: words('cursos?', 'cursinho', 'ingles', 'espanhol', 'idiomas'), payees: SCHOOLS, steady: true },
  { names: words('academia', 'personal', 'crossfit', 'pilates', 'natacao', 'musculacao'), payees: words(
    'acad\\w*', '(?:smart|blue)? ?fit\\w*', '\\w*fit', 'gym\\w*', 'studio', 'wellhub', 'total ?pass', 'bodytech', 'panobianco'
  ), steady: true },
  { names: words('plano', 'convenio'), payees: words(
    'unimed', 'amil', 'hapvida', 'notre ?dame', 'intermedica', 'gndi', 'sul ?america', 'prevent', 'qualicorp', 'golden cross', 'cassi', 'geap', 'care plus', 'saude',
    'odonto\\w*', 'medic\\w*'
  ), steady: true },
  { names: words('seguro'), payees: words(
    'segur\\w*', 'porto', 'azul', 'tokio', 'allianz', 'mapfre', 'liberty', 'yelum', 'hdi', 'sul ?america', 'youse', 'zurich', 'suhai', 'ituran', 'sompo', 'bradesco',
    'itau', 'caixa', 'bb'
  ), steady: true },
  { names: words('financiamento', 'prestacao', 'parcela', 'consorcio', 'emprestimo'), payees: words(
    'financ\\w*', 'consorcios', 'emprest\\w*', 'prest\\w*', 'habitacional', 'banco', 'bv', 'votorantim', 'aymore', 'santander', 'bradesco', 'itau', 'caixa', 'pan', 'safra',
    'creditas', 'crefisa', 'omni', 'porto', 'embracon', 'rodobens', 'honda', 'yamaha', 'volkswagen', 'toyota', 'gmac', 'renault', 'hyundai', 'daycoval', 'bmg', 'agibank',
    'losango', 'cred\\w*'
  ), steady: true },
  { names: words('ipva'), parcelas: 6, payees: words('sefaz', 'fazenda'), steady: true },
  { names: words('iptu'), parcelas: 12, payees: words('pref\\w*', 'municip\\w*'), steady: true },
  { names: words('licenciamento'), payees: words('detran', 'sefaz'), steady: true },
];

// "Saque Caixa" e "Tarifa Itaú" não são a prestação.
const NOT_A_BILL = words('saque', 'tarifa', 'juros', 'iof', 'loterias?', 'multa');

const clean = (value) => normalizeText(value).replace(/[^a-z0-9]+/g, ' ').trim();

// O tipo de conta que os dois nomes têm em comum. Um deles precisa ser o nome comum: "Vivo" e
// "Claro" são contas diferentes, "internet" e "Claro" podem ser a mesma.
function billKind(a, b) {
  const [first, second] = [clean(a), clean(b)];

  return NOT_A_BILL.test(first) || NOT_A_BILL.test(second) ? null : BILLS.find(({ names, payees }) =>
    (names.test(first) && (names.test(second) || payees.test(second))) || (names.test(second) && payees.test(first))) || null;
}

function isAnyBill(value) {
  const text = clean(value);

  return BILLS.some(({ names, payees }) => names.test(text) || payees.test(text));
}

// A empresa de luz não recebe o condomínio, mesmo que o valor seja igual.
function isAnotherBill(a, b) {
  return isAnyBill(a) && isAnyBill(b) && !billKind(a, b);
}

function samePayee(a, b) {
  return sameMerchant(a, b) || Boolean(billKind(a, b));
}

module.exports = { billKind, isAnotherBill, samePayee };
