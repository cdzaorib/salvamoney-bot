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

// Estas também são contas para pagar, mas cada uma vem quando vem.
const OTHER_BILLS = new RegExp(`\\b(?:${[
  'boletos?', 'titulos?', 'guias? d[aeo]', 'multas?', 'taxas?', 'impostos?', 'dividas?', '(?:re)?matriculas?', 'anuidades?', 'iptu', 'ipva', 'licenciamento', 'darf', 'das mei', 'inss',
].join('|')})\\b`);
// Sem o acento, o carnê da loja vira a carne do açougue.
const CARNE = /(?<!\p{L})carnês?(?!\p{L})/iu;

// "Aluguel", "luz" e "Netflix" vêm todo mês. "Dentista" não.
function isMonthlyName(value) {
  const text = normalizeText(value);

  return MONTHLY.test(text) || Boolean(findBrand(text)?.assinatura);
}

// Uma conta para pagar, e não uma compra: "aluguel", "boleto da escola" e "fatura do Nubank".
function isBillName(value) {
  return isMonthlyName(value) || OTHER_BILLS.test(normalizeText(value)) || CARNE.test(String(value || '').normalize('NFC')) || isBillDescription(value);
}

module.exports = { isBillName, isMonthlyName };
