'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { createSafeLog } = require('../src/safe-log');
const { createSendMessage } = require('../src/providers/whatsapp');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

const detailed = createSafeLog(true);

test('sem o log detalhado, só o tamanho do texto aparece', () => {
  const { logText, maskPhone } = createSafeLog(false);

  assert.equal(logText('meu saldo é 1000'), '[16 chars]');
  assert.equal(logText(''), '');
  assert.equal(maskPhone('5521999990001'), '*********0001');
});

test('o log detalhado mostra o pedido, mas não o valor, a tag nem o código', () => {
  Object.entries({
    'aceitar amigo 123456': 'aceitar amigo ••••••',
    'ganho cinco mil por mês': 'ganho •••• por mês',
    'gastei 50 no mercado': 'gastei •• no mercado',
    'guardei trezentos': '[dados financeiros]',
    'meu saldo é 1.234,56': 'meu saldo é •.•••,••',
    'prévia fatura\ndata;descricao;valor\n2026-09-01;Mercado;10': '[dados financeiros]',
    'quanto posso gastar?': 'quanto posso gastar?',
    'uma viagem com a Bia': 'uma viagem com a Bia',
  }).forEach(([text, logged]) => assert.equal(detailed.logText(text), logged, text));
});

test('o PIN de amizade não aparece no log, nem com o log detalhado', () => {
  for (const text of ['adicionar amigo SM-7K4P9X', 'adicionar amigo sm 7k4p9x', 'Seu PIN de amizade é *SM-7K4P9X*', 'https://wa.me/5511900001234?text=adicionar%20amigo%20SM-7K4P9X']) {
    assert.doesNotMatch(detailed.logText(text, 500), /7\W?K|K4P|4P9X/i, text);
  }

  assert.equal(detailed.logText('adicionar amigo SM-7K4P9X'), 'adicionar amigo SM-••••••');
  assert.equal(detailed.logText('comprei um smartphone'), 'comprei um smartphone');
});

test('nenhuma resposta com número da pessoa vai para o log detalhado', async () => {
  const chat = createHarness({
    seed: baseSeed({
      111111: {
        fixos: { luz: { desc: 'Luz', dia: 28, value: 90 } },
        gastos: { '2026_8': { a: { cat: 'Alimentação', createdAt: '2026-09-20T12:00:00.000Z', date: '2026-09-20', desc: 'Mercado', value: 300 } } },
        perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 4000 },
      },
    }),
  });

  for (const text of [
    'quanto posso gastar?', 'fechamento semanal', 'quanto devo guardar?', 'meu saldo é 1000', 'recebo 5000 todo dia 5', 'guardei 300',
    'criar meta viagem 5000 até dezembro', 'minhas metas', 'despesa anual IPVA 1800 em janeiro', 'minhas parcelas', 'resumo', 'minha tag', 'revisar', 'exportar meus dados',
  ]) {
    assert.doesNotMatch(detailed.logText(await chat.say(USERS.ana, text), 500), /\d|R\$/, text);
  }
});

test('o envio pelo WhatsApp segue a mesma regra', async (t) => {
  const lines = [];

  t.mock.method(console, 'log', (...parts) => lines.push(parts.join(' ')));
  t.mock.method(axios, 'post', async () => ({ status: 200 }));

  assert.equal(await createSendMessage({ evolutionApiUrl: 'https://evolution.example', evolutionInstance: 'bot' }, detailed)(
    '5521999990001', '💰 Você ainda tem *R$ 620* livres até o dia 5.'
  ), true);
  assert.ok(lines.length);
  assert.doesNotMatch(lines.join('\n'), /620|livres/);
});

test('o envio pela Evolution devolve o id da mensagem, que é o que liga uma resposta citada ao aviso', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});

  const answers = [{ data: { key: { id: 'EVO-1' } }, status: 201 }, { data: {}, status: 201 }, { data: { key: { id: 'X' } }, status: 500 }];

  t.mock.method(axios, 'post', async () => answers.shift());

  const send = createSendMessage({ evolutionApiUrl: 'https://evolution.example', evolutionInstance: 'bot' }, detailed);

  assert.deepEqual(await send.tracked('5521999990001', 'oi'), { id: 'EVO-1', ok: true });
  assert.deepEqual(await send.tracked('5521999990001', 'oi'), { id: null, ok: true });
  assert.deepEqual(await send.tracked('5521999990001', 'oi'), { id: null, ok: false });
  assert.deepEqual(await send.tracked('5521999990001', ''), { id: null, ok: false });
});

test('a mensagem com link sai sem miniatura: com ela, a Evolution diz que entregou e o celular não mostra nada', async (t) => {
  t.mock.method(console, 'log', () => {});

  const bodies = [];

  t.mock.method(axios, 'post', async (_, body) => {
    bodies.push(body);

    return { data: { key: { id: 'EVO-1' } }, status: 201 };
  });

  const message = '🔗 Seu link para conectar o banco:\nhttps://bot.example/banco/conectar#segredo';

  await createSendMessage({ evolutionApiUrl: 'https://evolution.example', evolutionInstance: 'bot' }, detailed)('5521999990001', message);
  assert.deepEqual(bodies, [{ linkPreview: false, number: '5521999990001', text: message }]);
});
