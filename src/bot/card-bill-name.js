'use strict';

const { isAccountName, isBankName, isBillDescription, isBillWord, isIssuerName } = require('../bank/classify');
const { isAbout, isSameCard } = require('./card-bills');
const { detectarCategoria } = require('./categories');
const { normalizeText, titleCase } = require('./text-utils');

const ANY_BANK = 'nubank';
const CALLED_SHE = /^(?:caixa|c&a|havan|marisa|pernambucanas|renner|riachuelo|xp)\b/i;
const PAID_TO = /^(?:pagamentos?|pagto|pgto|quitacao)(?: d[aeo]| n[ao]| para(?: [ao])?| pr[ao])? /;
const BOLETO_OF = /^boletos?(?: d[aeo])? /;
const PAYMENT_WORD = /^(?:pagamentos?|pagto|pgto|quita[cç][aã]o|pagando|d[eé]bito autom[aá]tico)\s+(?:(?:[dn][aeo]|[ao])\s+)?/i;

// Onde o apelido de um cartão aparece em uma frase já separada em palavras.
function findNickname(words, apelido) {
  const plain = words.map(normalizeText);
  const name = normalizeText(apelido).split(/\s+/).filter(Boolean);

  return { at: name.length ? plain.findIndex((_, index) => name.every((part, offset) => plain[index + offset] === part)) : -1, size: name.length };
}

// "Fatura do Roxinho" só é reconhecida como fatura com a palavra "cartão".
function billTitle(name) {
  const title = `Fatura ${CALLED_SHE.test(name) ? 'da' : 'do'} ${name || 'cartão'}`;

  return isBillDescription(title) ? title : `Fatura do cartão ${name}`;
}

// "Fatura do banco do brasil de outubro" fala do "banco do brasil".
function nameIn(words) {
  const start = words.findIndex((word) => !isBillWord(word));
  const end = words.findLastIndex((word) => !isBillWord(word));

  return start < 0 ? '' : titleCase(words.slice(start, end + 1).join(' '));
}

// O que um nome diz sobre a fatura do cartão. `isBill`: é ela. `isAlone`: só tem o nome do cartão, como em
// "nubank 300", ou é o boleto de um banco em que ela não tem cartão, e pode ser outra coisa. O apelido de um
// cartão cadastrado vale como o nome de um banco: "fatura do roxinho". `title` é como guardar, para ser
// reconhecida depois.
function readCardBill(value, cards = []) {
  const desc = String(value || '').trim();
  const words = desc.split(/\s+/);
  const [found] = cards.map((card) => ({ card, ...findNickname(words, card.apelido) })).filter(({ at }) => at >= 0).sort((a, b) => b.size - a.size);
  const said = normalizeText(found ? [...words.slice(0, found.at), ANY_BANK, ...words.slice(found.at + found.size)].join(' ') : words.join(' '));
  const payee = said.replace(PAID_TO, '');
  const isKnown = isBillDescription(desc);
  const short = desc.replace(PAYMENT_WORD, '') || desc;
  const boletoOf = said.replace(BOLETO_OF, '');
  const isBill = isKnown || isBillDescription(said) || (payee !== said && isBankName(payee)) || (Boolean(found) && boletoOf !== said && isBankName(boletoOf));
  const name = found?.card.apelido || nameIn(short.split(/\s+/));

  return {
    isAlone: !isBill && isBankName(boletoOf),
    isBill,
    name,
    title: isKnown ? short : billTitle(name),
  };
}

// "Renner 200", para quem tem o cartão da loja, continua sendo uma compra nela.
function isStoreName(name) {
  return !isAccountName(name) && (isIssuerName(name) || detectarCategoria(name) !== 'Outros');
}

// De qual cartão uma conta a pagar é a fatura: "nubank" e "fatura do nubank" são do Nubank. Volta vazio
// quando ela não diz qual e null quando é outra conta.
function invoiceOf(desc, cards) {
  const { isAlone, isBill, name } = readCardBill(desc, cards);

  return isBill || (isAlone && !isStoreName(name)) ? name : null;
}

// A conta de todo mês que é a fatura: `fatura` traz o cartão, e `isEstimate` diz que as compras dele já
// contam no lugar dela. "Caixa 900" também pode ser um financiamento, então precisa do cartão cadastrado.
function readFixedInvoice(desc, cards = []) {
  const fatura = invoiceOf(desc, cards);

  return { fatura, isEstimate: fatura !== null && (readCardBill(desc, cards).isBill || cards.some(({ apelido }) => isSameCard(apelido, fatura))) };
}

// "Paguei o cartão" serve para qualquer cartão, e "fatura do Nubank", só para o Nubank.
function isSameInvoice(desc, card) {
  const name = invoiceOf(desc);

  return name !== null && (!name || !card || isAbout(desc, card));
}

module.exports = { billTitle, findNickname, invoiceOf, isSameInvoice, isStoreName, readCardBill, readFixedInvoice };
