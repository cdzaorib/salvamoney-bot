'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

const { ana } = USERS;
const spent = (date, desc, value, cat = 'Alimentação') => ({ cat, date, desc, user: ana.tag, value });

function start() {
  return createHarness({
    features: { conversationalAi: false },
    seed: baseSeed({
      [ana.tag]: {
        gastos: {
          '2025_11': { d1: spent('2025-12-10', 'presente', 120, 'Outros') },
          '2026_7': { a1: spent('2026-08-08', 'farmácia', 45.5, 'Saúde') },
          '2026_8': { s1: spent('2026-09-10', 'mercado', 312.45), s2: spent('2026-09-12', 'uber', 27.3, 'Transporte') },
        },
      },
    }),
  });
}

test('consulta de gastos: o nome do mês é um período, e não o nome de um gasto', async () => {
  const chat = start();

  assert.match(await chat.say(ana, 'quanto gastei em setembro?'), /^Você gastou R\$ 339,75 em setembro\./);
  assert.match(await chat.say(ana, 'quanto gastei em agosto?'), /^Você gastou R\$ 45,50 em agosto\. Foi um gasto só: farmácia/);
  // Hoje é setembro de 2026: dezembro, sem o ano, é o que já passou.
  assert.match(await chat.say(ana, 'quanto gastei em dezembro?'), /^Você gastou R\$ 120,00 em dezembro de 2025\./);
  assert.match(await chat.say(ana, 'quanto gastei em dezembro de 2025?'), /^Você gastou R\$ 120,00 em dezembro de 2025\./);
  assert.equal(await chat.say(ana, 'quanto gastei em julho?'), 'Não encontrei gastos em julho.');
});

test('consulta de gastos: "no total" e "até agora" pedem a soma, e não um gasto com esse nome', async () => {
  const chat = start();

  for (const text of ['quanto gastei esse mês no total?', 'quanto gastei no total esse mês?', 'quanto gastei ao todo esse mês?']) {
    assert.match(await chat.say(ana, text), /^Você gastou R\$ 339,75 neste mês\./, text);
  }

  assert.doesNotMatch(await chat.say(ana, 'quanto gastei até agora?'), /Não encontrei gastos/);
  // Com o nome de um gasto, a busca continua sendo por ele.
  assert.match(await chat.say(ana, 'quanto gastei com uber esse mês?'), /R\$ 27,30/);
});
