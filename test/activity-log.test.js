'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { call, createAgentHarness, say } = require('./helpers/agent-harness');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { TYPES } = require('../src/platform/audit-log');

// O registro de atividade da conta: o que entra, por qual canal, e o que nunca pode entrar.

const { ana, carlos } = USERS;
const eventsOf = (harness, user = ana) => Object.values(harness.userValue(user, 'auditoria') || {}).filter(Boolean)
  .sort((a, b) => a.em.localeCompare(b.em)).map(({ canal, detalhe = '', tipo }) => [tipo, canal, detalhe]);

test('atividade: aceitar e desligar a IA, exportar os dados e apagar a conversa ficam registrados', async () => {
  const harness = createHarness({ features: { ...ALL_FEATURES, conversationalAi: true }, seed: baseSeed() });

  await harness.say(ana, 'ativar IA');
  await harness.say(ana, 'aceito');
  await harness.say(ana, 'exportar meus dados');
  await harness.say(ana, 'meus dados');
  await harness.say(ana, 'limpar conversa');
  await harness.say(ana, 'desativar IA');

  assert.deepEqual(eventsOf(harness), [
    ['ia_aceita', 'whatsapp', ''],
    ['dados_exportados', 'whatsapp', ''],
    ['memoria_apagada', 'whatsapp', 'conversa'],
    ['ia_desligada', 'whatsapp', ''],
  ], 'só ver os dados não é registrado');
  assert.deepEqual(eventsOf(harness, carlos), [], 'nada vaza para a conta de outra pessoa');
});

test('atividade: recusar a IA não vira "IA aceita"', async () => {
  const harness = createHarness({ features: { ...ALL_FEATURES, conversationalAi: true }, seed: baseSeed() });

  await harness.say(ana, 'ativar IA');
  await harness.say(ana, 'não aceito');

  assert.deepEqual(eventsOf(harness), []);
});

test('atividade: conta nova registra o número só com o final', async () => {
  const harness = createHarness({ features: ALL_FEATURES, seed: baseSeed() });
  const stranger = { name: 'Zé', phone: '5511944443321', tag: '' };

  await harness.say(stranger, 'oi');
  await harness.say(stranger, 'sim');
  await harness.say(stranger, 'Zé');

  const created = Object.entries(harness.firebase.getValue('grupos/SALVAMONEY/usuarios') || {})
    .map(([tag, user]) => [tag, Object.values(user?.auditoria || {}).filter(Boolean)])
    .filter(([, events]) => events.some(({ tipo }) => tipo === 'whatsapp_vinculado'));

  assert.equal(created.length, 1, 'uma conta nova, um registro');
  assert.deepEqual(created[0][1].map(({ canal, detalhe, tipo }) => [tipo, canal, detalhe]), [['whatsapp_vinculado', 'whatsapp', 'número com final 3321']]);
  assert.doesNotMatch(JSON.stringify(created[0][1]), /5511944443321/, 'o número inteiro não fica no registro');

  // Quem já tem conta e volta a falar não ganha um segundo registro.
  await harness.say(stranger, 'oi');
  assert.equal(Object.values(harness.firebase.getValue(`grupos/SALVAMONEY/usuarios/${created[0][0]}/auditoria`) || {}).filter(Boolean).length, 1);
});

test('atividade: lembrança apagada entra sem o texto dela; apagar tudo também', async () => {
  const harness = createAgentHarness({
    script: [
      call(['lembrar', { citacao: 'tenho medo de dívida', texto: 'Tem medo de dívida', tipo: 'fato' }]),
      say('Anotado.'),
    ],
  });

  await harness.say(ana, 'tenho medo de dívida');
  await harness.say(ana, 'esquecer lembrança 1');
  await harness.say(ana, 'apagar memória');

  const events = eventsOf(harness).filter(([tipo]) => tipo === 'memoria_apagada');

  assert.deepEqual(events, [['memoria_apagada', 'whatsapp', 'uma lembrança'], ['memoria_apagada', 'whatsapp', 'tudo']]);
  assert.doesNotMatch(JSON.stringify(harness.userValue(ana, 'auditoria')), /d[ií]vida/i, 'o que foi apagado não reaparece no registro');
});

test('atividade: o que é feito pelo aplicativo fica marcado como aplicativo', async () => {
  const harness = createHarness({ features: { ...ALL_FEATURES, conversationalAi: true }, seed: baseSeed() });

  await harness.service.processarMensagem(ana.phone, 'exportar meus dados', null, { channel: 'app', messageId: 'app:aparelho-1:mensagem-0001' });
  await harness.say(ana, 'exportar meus dados');

  assert.deepEqual(eventsOf(harness), [['dados_exportados', 'app', ''], ['dados_exportados', 'whatsapp', '']]);
});

test('atividade: apagar a conta leva o registro junto', async () => {
  const harness = createHarness({ features: ALL_FEATURES, seed: baseSeed() });

  await harness.say(ana, 'exportar meus dados');
  assert.equal(eventsOf(harness).length, 1);

  const asked = await harness.say(ana, 'apagar meus dados');
  const phrase = asked.match(/APAGAR MEUS DADOS \S+/)?.[0];

  assert.ok(phrase, 'o bot diz a frase exata de confirmação');
  assert.match(await harness.say(ana, phrase), /Seus dados foram apagados/);
  assert.ok(!harness.userValue(ana, 'auditoria'), 'a lista some com a conta');
  assert.ok(!TYPES.has('dados_apagados'), 'não existe evento para algo que apaga o próprio registro');
});

test('atividade: nenhum registro guarda valor em dinheiro, texto de conversa ou telefone inteiro', async () => {
  const harness = createHarness({ features: { ...ALL_FEATURES, conversationalAi: true }, seed: baseSeed() });

  await harness.say(ana, 'mercado 45,90');
  await harness.say(ana, 'ativar IA');
  await harness.say(ana, 'aceito');
  await harness.say(ana, 'exportar meus dados');
  await harness.say(ana, 'limpar conversa');

  const stored = JSON.stringify(harness.userValue(ana, 'auditoria'));

  assert.doesNotMatch(stored, /45[,.]9|mercado|R\$/i);
  assert.doesNotMatch(stored, new RegExp(ana.phone));
  Object.values(harness.userValue(ana, 'auditoria')).filter(Boolean).forEach((event) => {
    assert.deepEqual(Object.keys(event).sort().filter((key) => !['canal', 'detalhe', 'em', 'tipo'].includes(key)), [], 'só os quatro campos previstos');
    assert.ok(TYPES.has(event.tipo));
  });
});
