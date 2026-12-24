'use strict';

const { findBrand } = require('../bank/brands');
const { normalizeText } = require('./text-utils');

// Uma conta com estes nomes se repete todo mês, mesmo sem a pessoa dizer.
const MONTHLY = new RegExp(`\\b(?:${[
  'aluguel', 'condominio', 'luz', 'energia', 'agua', 'gas', 'internet', 'wi-?fi', 'telefone', 'plano', 'convenio', 'academia', 'escola', 'colegio',
  'creche', 'faculdade', 'curso', 'mensalidade', 'assinatura', 'streaming', 'financiamento', 'prestacao', 'parcela', 'consorcio', 'emprestimo',
  'seguro', 'faxineira', 'diarista', 'baba', 'pensao', 'terapia',
].join('|')})\\b`);

// "Aluguel", "luz" e "Netflix" vêm todo mês. "Dentista" não.
function isMonthlyName(value) {
  const text = normalizeText(value);

  return MONTHLY.test(text) || Boolean(findBrand(text)?.assinatura);
}

module.exports = { isMonthlyName };
