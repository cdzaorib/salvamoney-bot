'use strict';

const { parseMoney } = require('../expense-parser');
const { normalizeText } = require('./text-utils');

const MONEY_TEXT = '(?:R\\$\\s*)?(?:\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,2})?|\\d+(?:[,.]\\d{1,2})?)';

// "Cadastrar", "mudar", "atualizar"… no começo de um pedido, já sem acentos.
const TELL_VERB = '(?:(?:quero|queria|pode) )?(?:adicion|cadastr|atualiz|mud|troc|alter|corrig|corrij|inform|coloc|bot|anot|registr|defin|inclu|edit|ajust)\\w*';

function normalizedCommand(value) {
  return normalizeText(value)
    .trim()
    .replace(/[?!.]+$/g, '')
    .replace(/\s+/g, ' ');
}

function toCents(value) {
  const number = Number(value);

  return Number.isFinite(number) ? Math.round(number * 100) : 0;
}

function fromCents(cents) {
  return Math.round(Number(cents || 0)) / 100;
}

function roundMoney(value) {
  return fromCents(toCents(value));
}

// Do jeito que a pessoa digita: 99,90 e 1200.
function plainValue(value) {
  const amount = roundMoney(value);

  return (Number.isInteger(amount) ? String(amount) : amount.toFixed(2)).replace('.', ',');
}

function formatMoney(value) {
  return `R$ ${Number(value || 0).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatCents(cents) {
  return formatMoney(fromCents(cents));
}

// Valor redondo sem os centavos: "R$ 620" em vez de "R$ 620,00".
function formatShort(cents) {
  return formatCents(cents).replace(/,00$/, '');
}

function parseMoneyToken(raw) {
  const clean = String(raw || '')
    .replace(/R\$/gi, '')
    .replace(/\s/g, '')
    .trim();

  if (!clean) {
    return null;
  }

  if (/^\d{1,3}(?:\.\d{3})+$/.test(clean)) {
    return Number(clean.replace(/\./g, ''));
  }

  const value = parseMoney(clean);

  return Number.isFinite(value) ? value : null;
}

function parsePositiveMoney(raw) {
  const value = parseMoneyToken(raw);

  return value !== null && value > 0 ? roundMoney(value) : null;
}

function firstName(value) {
  return String(value || '').trim().split(/\s+/)[0] || '';
}

function formatDateBr(iso) {
  const match = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);

  return match ? `${match[3]}/${match[2]}/${match[1]}` : '-';
}

function formatPercent(value) {
  return `${Math.round(Number(value || 0))}%`;
}

// Limita respostas comuns a poucas linhas para leitura rápida no WhatsApp.
function limitLines(text, maxLines = 6, maxChars = 700) {
  const lines = String(text || '').split('\n').filter((line, index, all) =>
    !(line.trim() === '' && all[index - 1]?.trim() === '')
  );
  const limited = lines.slice(0, maxLines).join('\n');

  return limited.length > maxChars ? `${limited.slice(0, maxChars - 1).trimEnd()}…` : limited;
}

// "Carlos", "Carlos e Bia", "Carlos, Bia e João".
function joinNames(names) {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}` : names[0] || '';
}

module.exports = {
  MONEY_TEXT,
  TELL_VERB,
  firstName,
  formatCents,
  formatDateBr,
  formatMoney,
  formatPercent,
  formatShort,
  fromCents,
  joinNames,
  limitLines,
  normalizedCommand,
  parseMoneyToken,
  parsePositiveMoney,
  plainValue,
  roundMoney,
  toCents,
};
