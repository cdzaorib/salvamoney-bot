'use strict';

const { namesIn } = require('../ai/link-guard');
const { plainAmounts } = require('../bot/amount-text');
const { MONEY_TEXT, parsePositiveMoney } = require('../bot/finance-utils');
const { normalizeText } = require('../bot/text-utils');

// Os números que podem aparecer numa resposta: o que as ferramentas devolveram, o que a pessoa
// escreveu e o resultado das contas feitas pelo servidor. Cada tipo fica na sua lista, para
// "3 assinaturas" não confirmar "R$ 3" nem "dia 10" confirmar "10%".

const AMOUNT = `(?<![\\d.,/])(${MONEY_TEXT})`;
// "R$ 50", "50 reais" e "50 por dia" falam de dinheiro.
const MARKED_MONEY = new RegExp([
  `R\\$\\s*(${MONEY_TEXT})`, `${AMOUNT}\\s*reais(?!\\p{L})`, `(?=[\\d.,]{2})${AMOUNT}\\s*(?:por|ao|a cada|/)\\s*(?:dia|semana|m[eê]s|ano)(?!\\p{L})`,
].join('|'), 'giu');
const ANY_NUMBER = new RegExp(AMOUNT, 'gi');
const PERCENT = /(\d+(?:[.,]\d+)?)\s?%/g;
const SLASH_DATE = /(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?![\d/])/g;
const MONTHS = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const LONG_DATE = new RegExp(`(\\d{1,2})(?:º|o)? de (${MONTHS.join('|')})(?![a-z])`, 'g');
const DAY = /\bdia (\d{1,2})(?![\d/,.]\d|\d)/g;
const ISO_DATE = /^(\d{4})-(\d{2})(?:-(\d{2}))?/;
const PERCENT_KEY = /percent|porcent|taxa|pct/i;
const COUNT_KEY = /^(?:quant|dias?$|meses$|prazoMeses$|vencimento|paraRevisar$|parcelas?$|vezes$|itens$|pessoas$|ano$|mes$)/;

const captured = (text, pattern) => [...text.matchAll(pattern)].map((match) => match.slice(1).find(Boolean));
const dayMonth = (day, month) => `${String(Number(day)).padStart(2, '0')}/${String(Number(month)).padStart(2, '0')}`;

function sameAmount(a, b) {
  return Math.abs(a - b) <= Math.max(0.5, Math.abs(b) * 0.005);
}

// O que um texto diz em números. `plain` já passou por plainAmounts ("2 mil" virou "2000").
function readText(text) {
  const plain = plainAmounts(String(text || ''));
  const folded = normalizeText(plain);

  return {
    dates: [
      ...[...plain.matchAll(SLASH_DATE)].filter(([, day, month]) => day >= 1 && day <= 31 && month >= 1 && month <= 12).map(([, day, month]) => dayMonth(day, month)),
      ...[...folded.matchAll(LONG_DATE)].map(([, day, month]) => dayMonth(day, MONTHS.indexOf(month) + 1)),
    ],
    days: captured(folded, DAY).map(Number),
    marked: captured(plain, MARKED_MONEY).map(parsePositiveMoney).filter(Boolean),
    numbers: captured(plain, ANY_NUMBER).map(parsePositiveMoney).filter(Boolean),
    percents: captured(plain, PERCENT).map((percent) => Number(percent.replace(',', '.'))),
    plain,
  };
}

function createFacts() {
  const money = [];
  const percents = [];
  const numbers = new Set();
  const dates = new Set();
  const sites = new Set();

  function addNumber(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value === 0) {
      return;
    }

    money.push(Math.abs(value));
    percents.push(Math.abs(value));

    if (Number.isInteger(value)) {
      numbers.add(Math.abs(value));
    }
  }

  // Número que entrou numa conta da calculadora: pode ser citado como percentual ou quantidade
  // ("10% de...", "em 12 meses"), mas não vira um valor em reais por isso.
  function addOperand(value) {
    if (!Number.isFinite(value)) {
      return;
    }

    percents.push(Math.abs(value));

    if (Number.isInteger(value)) {
      numbers.add(Math.abs(value));
    }
  }

  // Texto pronto do bot ou de uma ferramenta. Com `own`, é o que a própria pessoa escreveu: aí
  // qualquer número pode ser um valor ("gastei 30"). Com `written`, foi a IA que escreveu: um site citado por ela
  // antes não confirma nada.
  function addText(text, { own = false, written = false } = {}) {
    const read = readText(text);

    if (!written) {
      namesIn(text).forEach((name) => sites.add(name));
    }

    money.push(...(own ? read.numbers : read.marked));
    percents.push(...read.percents);
    read.dates.forEach((date) => dates.add(date));
    [...read.numbers, ...read.days].filter(Number.isInteger).forEach((number) => numbers.add(number));
    // "10/12" também diz o dia 10.
    read.dates.forEach((date) => numbers.add(Number(date.slice(0, 2))));
  }

  // Dado estruturado devolvido por uma ferramenta.
  function addData(value, key = '') {
    if (Array.isArray(value)) {
      value.forEach((item) => addData(item, key));
      return;
    }

    if (value && typeof value === 'object') {
      Object.entries(value).forEach(([name, item]) => addData(item, name));
      return;
    }

    if (typeof value === 'number' && Number.isFinite(value) && value !== 0) {
      const amount = Math.abs(value);

      if (PERCENT_KEY.test(key)) {
        percents.push(amount);
      } else if (!COUNT_KEY.test(key)) {
        money.push(amount);
      }

      if (Number.isInteger(amount)) {
        numbers.add(amount);
      }

      return;
    }

    if (typeof value === 'string') {
      const [, , month, day] = value.match(ISO_DATE) || [];

      if (month && day) {
        dates.add(dayMonth(day, month));
        numbers.add(Number(day));
      } else if (!month) {
        addText(value);
      }
    }
  }

  const hasMoney = (amount, counts = [1]) => money.some((value) => counts.some((count) => sameAmount(amount, value * count) || sameAmount(amount, value / count)));
  const hasPercent = (percent) => percents.some((value) => Math.abs(value - percent) < 0.05);
  const hasNumber = (number) => numbers.has(number) || money.some((value) => Math.round(value) === number || Math.trunc(value) === number);
  const hasDate = (date) => dates.has(date);
  const isEmpty = () => !money.length && !percents.length && !numbers.size && !dates.size;

  return { addData, addNumber, addOperand, addText, hasDate, hasMoney, hasNumber, hasPercent, isEmpty, sites };
}

module.exports = { createFacts, dayMonth, readText, sameAmount };
