'use strict';

const crypto = require('node:crypto');

const BRAZIL = '55';

function digitsOf(value) {
  return String(value || '').replace(/\D/g, '');
}

function isBrazilian(phone) {
  const digits = digitsOf(phone);

  return digits.startsWith(BRAZIL) && (digits.length === 12 || digits.length === 13);
}

// O WhatsApp de contas antigas não tem o 9 na frente do celular. A mesma pessoa pode aparecer
// como 55 31 98888-7777 ou 55 31 8888-7777, então as duas formas valem. Fixo (8 dígitos começando
// de 2 a 5) nunca ganhou o 9.
function brazilianForms(area, local) {
  if (local.length === 9 && local.startsWith('9')) {
    return [`${BRAZIL}${area}${local}`, `${BRAZIL}${area}${local.slice(1)}`];
  }

  return local.length === 8 && /^[6-9]/.test(local)
    ? [`${BRAZIL}${area}9${local}`, `${BRAZIL}${area}${local}`]
    : [`${BRAZIL}${area}${local}`];
}

// O número que a pessoa digitou, em todas as formas em que ele pode estar guardado.
// Sem DDD, vale o DDD de quem pediu. Devolve { variants } ou { error: 'short' | 'invalid' }.
function phoneVariants(input, { ownerPhone = '' } = {}) {
  const typed = String(input || '');
  const international = /^\s*(?:\+|00)/.test(typed);
  let digits = digitsOf(typed).replace(/^0+/, '');

  if (!digits) {
    return { error: 'invalid' };
  }

  if (digits.length < 8) {
    return { error: 'short' };
  }

  if (digits.length > 15) {
    return { error: 'invalid' };
  }

  if (digits.startsWith(BRAZIL) && (digits.length === 12 || digits.length === 13)) {
    return { variants: brazilianForms(digits.slice(2, 4), digits.slice(4)) };
  }

  // Número de outro país, escrito com + na frente.
  if (international) {
    return { variants: [digits] };
  }

  if (digits.length === 10 || digits.length === 11) {
    return { variants: brazilianForms(digits.slice(0, 2), digits.slice(2)) };
  }

  if (digits.length === 8 || digits.length === 9) {
    const owner = digitsOf(ownerPhone);

    return isBrazilian(owner) ? { variants: brazilianForms(owner.slice(2, 4), digits) } : { error: 'short' };
  }

  return { error: 'invalid' };
}

// A mesma chave para as duas formas do número: serve para comparar e para guardar sem expor.
function phoneKey(phone) {
  const digits = digitsOf(phone);

  return isBrazilian(digits) ? brazilianForms(digits.slice(2, 4), digits.slice(4))[0] : digits;
}

function phoneHash(phone) {
  return crypto.createHash('sha256').update(`salvamoney:telefone:${phoneKey(phone)}`).digest('hex').slice(0, 40);
}

function samePhone(a, b) {
  const [left, right] = [phoneKey(a), phoneKey(b)];

  return Boolean(left) && left === right;
}

// "(11) 98888-7777", como a pessoa costuma ler.
function formatPhone(phone) {
  const digits = digitsOf(phone);

  if (!isBrazilian(digits)) {
    return digits ? `+${digits}` : '';
  }

  const local = digits.slice(4);

  return `(${digits.slice(2, 4)}) ${local.slice(0, local.length - 4)}-${local.slice(-4)}`;
}

// Só o final, para a pessoa reconhecer o número sem ele aparecer inteiro.
function phoneEnding(phone) {
  return digitsOf(phone).slice(-4);
}

// Um texto que é só um número de telefone, com DDD: "11 98888-7777", "+55 (11) 98888-7777".
const PHONE_TEXT = '\\+?\\(?\\d{2,3}\\)?[\\s.-]*(?:\\(?\\d{2}\\)?[\\s.-]*)?9?[\\s.-]*\\d{4}[\\s.-]*\\d{4}';

module.exports = { PHONE_TEXT, digitsOf, formatPhone, isBrazilian, phoneEnding, phoneHash, phoneKey, phoneVariants, samePhone };
