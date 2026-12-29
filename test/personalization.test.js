'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parsePersonalCommand } = require('../src/bot/personalization-service');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

const { ana, carlos } = USERS;
const expense = (desc, value, cat, date) => ({ cat, createdAt: `${date}T15:00:00.000Z`, date, desc, value });

function setup({ features = ALL_FEATURES, profile = {}, ...options } = {}) {
  return createHarness({
    features,
    seed: baseSeed({
      111111: {
        gastos: {
          '2026_7': { a: expense('ifood', 40, 'Alimentação', '2026-08-03'), b: expense('mercado', 250, 'Alimentação', '2026-08-05') },
          '2026_8': {
            a: expense('ifood', 162.5, 'Alimentação', '2026-09-03'), b: expense('ifood', 48, 'Alimentação', '2026-09-10'),
            c: expense('mercado', 310, 'Alimentação', '2026-09-05'), d: expense('uber', 23.9, 'Transporte', '2026-09-12'),
          },
        },
        perfilFinanceiro: { despesasEssenciais: 1800, dividasInformadas: true, rendaMensal: 3500, reservaAtual: 900, tipoRenda: 'fixa', ...profile },
      },
    }),
    ...options,
  });
}

test('reconhece nome, nível, foco e dicas sem tomar o lugar de outros pedidos', () => {
  for (const [text, action, value] of [
    ['me chame de Cris', 'name', 'Cris'], ['esquecer meu nome', 'name', null], ['sou iniciante', 'level', 'iniciante'], ['meu nível é avançado', 'level', 'avancado'],
    ['não entendo nada de investimentos', 'level', 'iniciante'], ['minhas dicas', 'tips'], ['minhas preferências', 'preferences'], ['qual é meu foco?', 'focus-view'],
  ]) {
    const command = parsePersonalCommand(text);

    assert.equal(command?.action, action, text);
    assert.equal(command?.value, value, text);
  }

  assert.equal(parsePersonalCommand('meu foco é jogar bola').value, false);
  assert.ok(parsePersonalCommand('meu foco é sair das dívidas').value);

  for (const text of ['sou conservador', 'mercado 50', 'minhas regras', 'meu perfil', 'minhas metas', 'bom dia', 'ifood é lazer']) {
    assert.equal(parsePersonalCommand(text), null, text);
  }
});

test('nome, nível e foco ficam guardados por pessoa', async () => {
  const chat = setup();

  assert.match(await chat.say(ana, 'me chame de Aninha'), /Combinado, Aninha!/);
  assert.match(await chat.say(ana, 'oi'), /Oi, Aninha! 👋/);
  assert.match(await chat.say(ana, 'sou intermediário'), /Nível: \*intermediário\*/);
  assert.match(await chat.say(ana, 'próxima aula'), /\*Aula \d+ de/);
  assert.match(await chat.say(ana, 'meu foco é sair das dívidas'), /Foco definido/);

  const mine = await chat.say(ana, 'minhas preferências');

  assert.match(mine, /Nome: Aninha/);
  assert.match(mine, /Nível: intermediário/);
  assert.doesNotMatch(await chat.say(carlos, 'minhas preferências'), /Aninha|intermediário ·/);
  assert.doesNotMatch(await chat.say(carlos, 'oi'), /Aninha/);
});

test('as dicas saem dos números da pessoa e seguem o foco', async () => {
  const chat = setup({ profile: { dividas: { d1: { jurosMensal: 12, saldo: 2000, tipo: 'cartao' } } } });
  const tips = await chat.say(ana, 'minhas dicas');

  assert.match(tips, /^💡 \*Dicas para você\*\n\n1\. 🧯 Você tem R\$ 2\.000 em dívida cara/);
  assert.ok((tips.match(/^\d\. /gm) || []).length <= 4);

  await chat.say(ana, 'meu foco é montar reserva');
  assert.match(await chat.say(ana, 'minhas dicas'), /1\. 🛟 Sua reserva está em \d+% da meta/);
  assert.match(await chat.say(carlos, 'minhas dicas'), /Ainda não tenho gastos seus em setembro/);
});

test('com a flag desligada nada muda', async () => {
  const chat = setup({ features: { ...ALL_FEATURES, personalization: false } });

  assert.doesNotMatch(await chat.say(ana, 'minhas dicas'), /Dicas para você/);
  // O cumprimento usa o nome do cadastro; o apelido é que depende da personalização.
  assert.doesNotMatch(await chat.say(ana, 'me chame de Aninha'), /Combinado, Aninha/);
  assert.match(await chat.say(ana, 'oi'), /^Oi, Ana! 👋/);
});
