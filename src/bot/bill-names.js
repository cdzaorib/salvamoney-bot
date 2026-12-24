'use strict';

const { findBrand } = require('../bank/brands');
const { isBillDescription } = require('../bank/classify');
const { normalizeText } = require('./text-utils');

// Uma conta com estes nomes se repete todo mês, mesmo sem a pessoa dizer.
const MONTHLY = new RegExp(`\\b(?:${[
  'aluguel', 'condominio', 'luz', 'energia', 'agua', 'gas', 'internet', 'wi-?fi', 'telefone', 'plano', 'convenio', 'academia', 'escola', 'colegio',
  'creche', 'faculdade', 'curso', 'mensalidade', 'assinatura', 'streaming', 'financiamento', 'prestacao', 'parcela', 'consorcio', 'emprestimo',
  'seguro', 'faxineira', 'diarista', 'baba', 'pensao', 'terapia',
].join('|')})\\b`);

const OTHER_BILLS = /\b(?:boletos?|iptu|ipva|licenciamento)\b/;

// "Aluguel", "luz" e "Netflix" vêm todo mês. "Dentista" não.
function isMonthlyName(value) {
  const text = normalizeText(value);

  return MONTHLY.test(text) || Boolean(findBrand(text)?.assinatura);
}

// Uma conta para pagar, e não uma compra: "aluguel", "boleto da escola" e "fatura do Nubank".
function isBillName(value) {
  return isMonthlyName(value) || OTHER_BILLS.test(normalizeText(value)) || isBillDescription(value);
}

module.exports = { isBillName, isMonthlyName };
