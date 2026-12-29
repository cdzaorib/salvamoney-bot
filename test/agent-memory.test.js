'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { call, consented, createAgentHarness, everythingSent, say, toolResults } = require('./helpers/agent-harness');
const { USERS } = require('./helpers/assistant-harness');

// Memória de cada pessoa: a conversa recente (com prazo), o resumo automático do que saiu da janela
// e o que ela pediu para lembrar. Tudo pode ser visto, corrigido, apagado e desligado por ela.

const ana = USERS.ana;
const DAY = 24 * 60 * 60 * 1000;
const memoryOf = (harness, user = ana) => harness.userValue(user, 'memoria') || {};
const itemsOf = (harness, user = ana) => Object.values(memoryOf(harness, user).itens || {}).filter(Boolean);
const historyOf = (request) => request.messages.slice(2).map(({ content, role }) => `${role}: ${content}`);
const later = (harness, ms) => { harness.clock.now = new Date(harness.clock.now.getTime() + ms); };

test('memória: a conversa fica guardada com data, e a mensagem seguinte chega ao modelo com o que veio antes', async () => {
  const harness = createAgentHarness({ script: [say('Tudo certo. E você?'), say('Imagino. Quer olhar o mês comigo?')] });

  await harness.say(ana, 'e aí, beleza?');
  await harness.say(ana, 'tô meio cansada de conta');

  assert.deepEqual(historyOf(harness.model.requests[1]), [
    'user: e aí, beleza?',
    'assistant: Tudo certo. E você?',
    'user: tô meio cansada de conta',
  ]);
  assert.deepEqual(memoryOf(harness).conversa.mensagens.map(({ em, p, t }) => [em, p, t]), [
    ['2026-09-25T15:00:00.000Z', 'u', 'e aí, beleza?'],
    ['2026-09-25T15:00:00.000Z', 'a', 'Tudo certo. E você?'],
    ['2026-09-25T15:00:00.000Z', 'u', 'tô meio cansada de conta'],
    ['2026-09-25T15:00:00.000Z', 'a', 'Imagino. Quer olhar o mês comigo?'],
  ]);
});

test('memória: a conversa continua depois que o servidor reinicia, porque fica no banco de dados', async () => {
  const before = createAgentHarness({ script: [say('Trocar de carro é um passo grande. Já pensou em valor?')] });

  await before.say(ana, 'tô pensando em trocar de carro ano que vem');

  const after = createAgentHarness({ script: [say('Sobre o carro: quer simular quanto guardar por mês?')], seed: JSON.parse(JSON.stringify(before.firebase.getValue(''))) });

  await after.say(ana, 'lembra do que eu falei?', { messageId: 'depois-do-reinicio' });

  assert.deepEqual(historyOf(after.model.requests[0]), [
    'user: tô pensando em trocar de carro ano que vem',
    'assistant: Trocar de carro é um passo grande. Já pensou em valor?',
    'user: lembra do que eu falei?',
  ]);
});

test('memória: dados pessoais são trocados antes de a conversa ser guardada', async () => {
  const harness = createAgentHarness({ script: [say('Certo.')] });

  await harness.say(ana, 'meu email é ana@exemplo.com e meu CPF é 123.456.789-09, tá?');

  assert.equal(memoryOf(harness).conversa.mensagens[0].t, 'meu email é [email] e meu CPF é [documento], tá?');
});

test('memória: o que passa do prazo não é mais usado, e a limpeza diária apaga de verdade', async () => {
  const harness = createAgentHarness({ script: [say('Oi!'), say('Oi de novo!')] });

  await harness.say(ana, 'e aí, beleza?');
  later(harness, 31 * DAY);
  assert.equal(await harness.service.memory.purgeExpired(), 1);
  assert.equal(memoryOf(harness).conversa, null);

  await harness.say(ana, 'opa, voltei');
  assert.deepEqual(historyOf(harness.model.requests[1]), ['user: opa, voltei']);
  assert.equal(await harness.service.memory.purgeExpired(), 0, 'conversa dentro do prazo fica');
});

test('memória: a pessoa pede para lembrar, o item entra com a frase dela, a origem e a data, e aparece na conversa seguinte', async () => {
  const harness = createAgentHarness({
    script: [
      call('lembrar', { citacao: 'prefiro resposta curta', texto: 'Prefere respostas curtas e sem emoji', tipo: 'preferencia' }),
      say('Combinado.'),
      say('Certo.'),
    ],
  });

  assert.equal(await harness.say(ana, 'ó, prefiro resposta curta e sem emoji, pode ser?'), 'Combinado.');

  const [item] = itemsOf(harness);

  assert.deepEqual(item, {
    citacao: 'prefiro resposta curta',
    confianca: 'declarado',
    criadoEm: '2026-09-25T15:00:00.000Z',
    origem: 'dito_pela_pessoa',
    texto: 'Prefere respostas curtas e sem emoji',
    tipo: 'preferencia',
  });

  await harness.say(ana, 'e aí?');
  assert.match(harness.model.requests[2].messages[1].content, /O que a pessoa pediu para lembrar[^\n]*\n1\. \[preferência, 25\/09\/2026\] Prefere respostas curtas e sem emoji/);
});

test('memória: suposição do modelo não vira fato; sem um trecho que a pessoa escreveu, nada é guardado', async () => {
  const results = [];
  const harness = createAgentHarness({
    script: [
      call(['lembrar', { citacao: 'ganho mal e gasto demais', texto: 'Tem problemas com dinheiro', tipo: 'fato' }], ['lembrar', { citacao: 'conta', texto: 'Está endividada', tipo: 'fato' }]),
      (request) => { results.push(...toolResults(request)); return say('Entendi. Quer olhar o mês comigo?'); },
    ],
  });

  await harness.say(ana, 'tô meio cansada de conta');

  assert.deepEqual(results.map(({ isError }) => isError), [true, true]);
  assert.match(results[0].data.erro, /não está no que a pessoa escreveu/);
  assert.deepEqual(itemsOf(harness), []);
});

test('memória: ver, corrigir, esquecer um item e apagar tudo são comandos fixos, sem depender da IA', async () => {
  const harness = createAgentHarness({
    script: [
      call(['lembrar', { citacao: 'sou autônoma', texto: 'É autônoma', tipo: 'fato' }], ['lembrar', { citacao: 'não me chama de senhora', texto: 'Não quer ser chamada de senhora', tipo: 'preferencia' }]),
      say('Anotado.'),
    ],
  });

  await harness.say(ana, 'sou autônoma e não me chama de senhora, por favor');

  const calls = harness.model.requests.length;
  const view = await harness.say(ana, 'o que você lembra de mim?');

  assert.match(view, /^🧠 O que eu guardo para conversar com você:/);
  assert.match(view, /1\. É autônoma _\(25\/09\/2026\)_\n2\. Não quer ser chamada de senhora _\(25\/09\/2026\)_/);
  assert.match(view, /\*Conversa recente:\* 2 mensagens, apagadas depois de 30 dias\./);
  assert.match(view, /Seus números \(renda, gastos, metas\) não ficam aqui/);

  assert.equal(await harness.say(ana, 'corrigir lembrança 1 para Sou MEI desde 2024'), '✅ Lembrança 1 corrigida: Sou MEI desde 2024');
  assert.deepEqual(itemsOf(harness).map(({ origem, texto }) => [texto, origem]), [['Sou MEI desde 2024', 'corrigido_pela_pessoa'], ['Não quer ser chamada de senhora', 'dito_pela_pessoa']]);

  assert.equal(await harness.say(ana, 'esquecer lembrança 2'), '✅ Esqueci: Não quer ser chamada de senhora');
  assert.equal(itemsOf(harness).length, 1);
  assert.match(await harness.say(ana, 'esquecer lembrança 7'), /Não achei essa lembrança/);

  assert.match(await harness.say(ana, 'apagar memória'), /^✅ Memória apagada/);
  assert.deepEqual(itemsOf(harness), []);
  assert.equal(memoryOf(harness).conversa, null);
  assert.equal(harness.model.requests.length, calls, 'nenhum desses comandos chamou o modelo');
  assert.equal(harness.model.fastRequests.length, 0, 'e as respostas deles não são reescritas');
});

test('memória: os comandos não atropelam os que já existiam', async () => {
  const harness = createAgentHarness({ script: [say('Deixa pra lá então.')] });

  await harness.say(ana, 'gastei 30 no mercado');
  await harness.say(ana, 'gastei 12 no café');
  // "apagar 2" e "esquece" já queriam dizer outra coisa no bot.
  assert.doesNotMatch(await harness.say(ana, 'apagar último'), /Memória|lembrança/i);
  assert.equal(await harness.say(ana, 'esquece'), 'Deixa pra lá então.');
  assert.equal(Object.values(harness.userValue(ana, 'gastos/2026_8')).filter(Boolean).length, 1);
});

test('memória: desligada, nada é guardado nem enviado; o que já estava guardado some da conversa', async () => {
  const harness = createAgentHarness({
    script: [call('lembrar', { citacao: 'sou autônoma', texto: 'É autônoma', tipo: 'fato' }), say('Anotado.'), say('Oi.'), say('Oi de novo.')],
  });

  await harness.say(ana, 'sou autônoma, viu');
  assert.match(await harness.say(ana, 'desligar memória'), /^✅ Memória desligada/);
  assert.equal(memoryOf(harness).ativa, false);
  assert.equal(memoryOf(harness).conversa, null);

  await harness.say(ana, 'e aí, beleza?');

  const request = harness.model.requests.at(-1);

  assert.deepEqual(historyOf(request), ['user: e aí, beleza?']);
  assert.doesNotMatch(request.messages[1].content, /autônoma/);
  assert.ok(!memoryOf(harness).conversa, 'a troca nova não foi guardada');
  assert.match(await harness.say(ana, 'minha memória'), /Sua memória está \*desligada\*[\s\S]*Há 1 item guardado, sem uso\./);

  assert.match(await harness.say(ana, 'ligar memória'), /^✅ Memória ligada/);
  await harness.say(ana, 'voltei');
  assert.match(harness.model.requests.at(-1).messages[1].content, /É autônoma/);
  assert.equal(memoryOf(harness).conversa.mensagens.length, 2);
});

test('memória: quando a janela enche, a parte antiga vira um resumo sem valores em dinheiro', async () => {
  let summarized;
  const harness = createAgentHarness({
    config: { ai: { memory: { keepAfterSummary: 4, maxMessages: 6, retentionDays: 30 } } },
    script: Array.from({ length: 5 }, (_, index) => say(`resposta ${index + 1}`)),
    summarizer: (request) => {
      summarized = request;

      return 'A pessoa quer trocar de carro e comentou que guardou R$ 2.000,00 e mais 500 reais.';
    },
  });

  for (const text of ['penso em trocar de carro', 'acho que ano que vem', 'kkk mas tá caro', 'você acha loucura?']) {
    await harness.say(ana, text);
  }

  await harness.service.memory.idle();

  assert.deepEqual(memoryOf(harness).conversa.mensagens.map(({ t }) => t), ['kkk mas tá caro', 'resposta 3', 'você acha loucura?', 'resposta 4']);
  assert.equal(memoryOf(harness).resumo.texto, 'A pessoa quer trocar de carro e comentou que guardou [valor] e mais [valor].');
  assert.equal(memoryOf(harness).resumo.origem, 'resumo_automatico');
  assert.equal(summarized.model, 'rapido', 'o resumo usa o modelo barato');
  assert.match(summarized.messages.at(-1).content, /Pessoa: penso em trocar de carro\nAssistente: resposta 1/);

  await harness.say(ana, 'e aí?');
  assert.match(harness.model.requests.at(-1).messages[1].content, /Resumo automático[^\n]*\nA pessoa quer trocar de carro/);
});

test('memória: cada pessoa tem a sua, e apagar os dados da conta leva a memória junto', async () => {
  const harness = createAgentHarness({
    script: [call('lembrar', { citacao: 'sou autônoma', texto: 'É autônoma', tipo: 'fato' }), say('Anotado.'), say('Oi, tudo bem?')],
    seed: consented(undefined, ['111111', '222222']),
  });

  await harness.say(ana, 'sou autônoma, viu');
  await harness.say(USERS.carlos, 'e aí, beleza?');

  const carlosRequest = harness.model.requests.at(-1);

  assert.deepEqual(historyOf(carlosRequest), ['user: e aí, beleza?']);
  assert.doesNotMatch(JSON.stringify(carlosRequest.messages), /autônoma/);
  assert.equal(itemsOf(harness, USERS.carlos).length, 0);
  assert.match(await harness.say(ana, 'meus dados'), /Conversa com a IA: guardo as mensagens recentes[^\n]*\*minha memória\*/);
  assert.doesNotMatch(everythingSent(harness.model), /Ana|Carlos/);
});
