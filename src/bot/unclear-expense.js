'use strict';

const { parseMoney, parsearGasto, parsearListaIncerta, parsearParcelaIncerta, parsearParcelamento, parsearPrecoIncerto } = require('../expense-parser');
const { MONEY_TEXT, formatMoney, plainValue } = require('./finance-utils');
const { readForeign } = require('./foreign-amount');

const ANSWER_MINUTES = 10;

const join = (items) => `${items.slice(0, -1).join(', ')} e ${items.at(-1)}`;

function ask(question, options) {
  return {
    message: [question, ...options.map(({ texto }, index) => `*${index + 1}* - ${texto}`), 'Responda o número.'].join('\n'),
    pending: { acao: 'opcao', opcoes: options.map(({ comando, palavras }) => ({ comando, palavras })), validadeMin: ANSWER_MINUTES },
  };
}

// "Seguro 12x 150": 150 pode ser cada parcela ou o total.
function askInstallment(text, today) {
  const readings = parsearParcelaIncerta(text, today);

  if (!readings) {
    return null;
  }

  const [each, total] = readings;

  return ask(`*${each.desc}*: ${formatMoney(total.valor)} é cada parcela ou o total? 🤔`, [
    { comando: each.texto, palavras: 'cada|parcelas?|por mes', texto: `Cada parcela: ${each.parcelas}x de ${formatMoney(total.valor)} (${formatMoney(each.valor)} no total)` },
    { comando: total.texto, palavras: 'total|tudo|inteiro', texto: `O total: ${formatMoney(total.valor)} em ${total.parcelas}x` },
  ]);
}

// "2 livros de 40": o preço de cada um ou dos dois juntos?
function askPrice(text, today) {
  const readings = parsearPrecoIncerto(text, today);

  if (!readings) {
    return null;
  }

  const [each, total] = readings;

  return ask(`*${total.desc}*: ${formatMoney(total.valor)} é o preço de cada ou o total? 🤔`, [
    { comando: each.texto, palavras: 'cada|unidade', texto: `De cada: ${formatMoney(each.valor)} no total` },
    { comando: total.texto, palavras: 'total|tudo|junt[oa]s?|as duas|os dois', texto: `O total: ${formatMoney(total.valor)}` },
  ]);
}

// "Almoço 35 sobremesa 12" pode ser uma lista sem vírgula ou o nome de um gasto só.
function askList(text, today) {
  const { gasto, gastos, lista } = parsearListaIncerta(text, today) || {};

  return gasto ? ask(`São ${gastos.length} gastos ou um só? 🤔`, [
    { comando: lista, palavras: 'dois|duas|tres|varios|separad[oa]s?', texto: join(gastos.map(({ desc, valor }) => `*${desc}* ${formatMoney(valor)}`)) },
    { comando: text, palavras: 'um so|uma so|unic[oa]|junto', texto: `Um só: *${gasto.desc}*, ${formatMoney(gasto.valor)}` },
  ]) : null;
}

// "Moto 1000 de entrada e 10x de 300": a entrada é um gasto e as parcelas, outro.
const DOWN_PAYMENT = new RegExp(`,?\\s*(?:(?:com|mais|e|dei)\\s+)?(?:uma\\s+)?(?:entrada\\s+de\\s+(${MONEY_TEXT})(?:\\s+reais)?|(${MONEY_TEXT})(?:\\s+reais)?\\s+(?:de|na)\\s+entrada)(?:\\s*(?:,|\\+|e\\b|mais\\b))?`, 'i');

function explainDownPayment(text, today) {
  const [whole, after, before] = text.match(DOWN_PAYMENT) || [];
  const plan = whole && parsearParcelamento(text.replace(whole, ' ').replace(/\s+/g, ' ').trim(), today);
  const name = plan && plan.desc.replace(/\s+\d[\d.,]{2,}$/, '');

  return name ? [
    'Anote a entrada e as parcelas em duas mensagens, para o total ficar certo:',
    `*${name} entrada ${plainValue(parseMoney(after || before))}*`,
    `*${name} em ${plan.parcelas}x de ${plainValue(plan.valor / plan.parcelas)}*`,
  ].join('\n') : null;
}

// Uma frase com duas leituras não vira gasto sem perguntar.
function readUnclear(text, today) {
  return explainDownPayment(text, today) || askInstallment(text, today) || askPrice(text, today) || askList(text, today);
}

const ASKS_RATE = /^(?:quant|qual|convert|cota)/i;

// "Steam 20 dólares": o valor em reais depende da cotação e das taxas do cartão, então a pessoa conta.
function askInReais(text, today) {
  const { amounts, rest } = readForeign(text) || {};

  if (!amounts) {
    return null;
  }

  const isBuying = /^(?:(?:eu|hoje|ontem)\s+)*comprei$/i.test(rest);
  const known = amounts.length === 1 && (isBuying ? { desc: amounts[0] } : parsearGasto(`${rest} 1`, today));

  if (!known) {
    return `Só faço contas em reais${ASKS_RATE.test(text) ? ' e não acompanho a cotação' : ''}. 💵 Envie de novo com o valor em reais.`;
  }

  const { conta, data, desc } = known;

  return {
    message: `Só anoto em reais. Quanto deu *${desc}* em reais? 💸`,
    pending: { acao: 'gasto', desc, ...(conta ? { conta } : {}), ...(data ? { data } : {}), validadeMin: ANSWER_MINUTES },
  };
}

module.exports = { askInReais, readUnclear };
