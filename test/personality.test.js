'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  FORBIDDEN_WORDS,
  PERSONALITIES,
  containsForbiddenWord,
  economicoComment,
  promptStyle,
  resolvePersonality,
} = require('../src/bot/personality-service');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { consented, createAgentHarness, say } = require('./helpers/agent-harness');

test('personalidades: seis opções com lista, teste e troca por comandos naturais', async () => {
  const harness = createHarness();
  const list = await harness.say(USERS.ana, 'quais são as personalidades?');

  ['Equilibrado', 'Econômico', 'Estrategista', 'Motivador', 'Professor', 'Sincerão'].forEach((name) => {
    assert.match(list, new RegExp(name));
  });
  assert.equal(Object.keys(PERSONALITIES).length, 6);
  assert.equal(
    await harness.say(USERS.ana, 'testar personalidade professor'),
    '📚 Professor: explica conceitos de forma didática.\nNão tenho frase pronta para mostrar: quem escreve é a IA, seguindo o jeito que você escolher.\n\nPara usar: _mudar personalidade para professor_'
  );
  assert.equal(
    await harness.say(USERS.ana, 'quero o modo sincerão'),
    'Personalidade trocada para 😎 Sincerão ✅\nVale para as respostas escritas pela IA. Avisos, relatórios e cálculos automáticos continuam iguais para todo mundo.'
  );
  assert.equal(harness.userValue(USERS.ana, 'preferencias/personalidade/id'), 'sincerao');
  assert.match(await harness.say(USERS.ana, 'minha personalidade'), /Sincerão/);

  for (const text of ['personalidade', 'mudar personalidade', 'quero trocar de personalidade', 'mudar minha personalidade', 'quais as personalidades?']) {
    assert.match(await harness.say(USERS.ana, text), /Personalidades disponíveis:[^]*Sincerão[^\n]*\(atual\)/, text);
  }
});

test('personalidades: reconhece erros de digitação e recusa nomes desconhecidos', async () => {
  assert.equal(resolvePersonality('sincerao'), 'sincerao');
  assert.equal(resolvePersonality('estrategsta'), 'estrategista');
  assert.equal(resolvePersonality('motivadro'), 'motivador');
  assert.equal(resolvePersonality('pirata'), null);

  const harness = createHarness();

  assert.match(await harness.say(USERS.ana, 'mudar personalidade para pirata'), /Não reconheci/);
});

test('personalidades: são só uma preferência para a IA — não existem aberturas, encerramentos nem frases prontas', () => {
  Object.entries(PERSONALITIES).forEach(([id, personality]) => {
    assert.deepEqual(Object.keys(personality).sort(), ['aliases', 'descricao', 'emoji', 'nome', 'prompt'], id);
    assert.match(promptStyle(id), /Não mude números/);
    assert.match(promptStyle(id), new RegExp(`^Personalidade: ${personality.nome}\\.`));
  });
});

test('personalidades: nenhuma descrição insulta ou humilha (inclusive o Sincerão)', () => {
  Object.values(PERSONALITIES).forEach((personality) => {
    [personality.descricao, personality.prompt.replace(/sem insult\w+|sem humilhar|sem julgamento moral|Nunca julgue moralmente[^.;]*/gi, '')]
      .forEach((text) => assert.equal(containsForbiddenWord(text), false, text));
  });
  assert.ok(FORBIDDEN_WORDS.includes('burro'));
  assert.equal(containsForbiddenWord('isso foi burro'), true);
});

test('Econômico: só critica com orçamento, meta ou prioridade e explica o impacto objetivo', () => {
  assert.equal(economicoComment('economico', { totalMes: 900 }), '');
  assert.equal(economicoComment('equilibrado', { orcamentoMensal: 1000, totalMes: 950 }), '');

  const budget = economicoComment('economico', { orcamentoMensal: 1000, totalMes: 920 });

  assert.match(budget, /92% do orçamento do mês\. Restam R\$ 80,00/);
  assert.equal(containsForbiddenWord(budget), false);
  assert.match(economicoComment('economico', { faltaParaMeta: 300, totalMes: 100, valorMeta: 500 }), /faltam R\$ 300,00 para guardar os R\$ 500,00/);
  assert.match(economicoComment('economico', { prioridades: ['quitar o carro'], totalMes: 100 }), /quitar o carro/);
});

test('Econômico: comentário aparece ao registrar gasto somente com orçamento definido', async () => {
  const harness = createHarness();

  await harness.say(USERS.ana, 'mudar personalidade para econômico');
  assert.doesNotMatch(await harness.say(USERS.ana, 'gastei 50 no mercado'), /Impacto/);

  await harness.say(USERS.ana, 'definir orçamento 100');
  assert.match(await harness.say(USERS.ana, 'gastei 40 no mercado'), /Impacto: com esse gasto você usou 90% do orçamento/);
});

test('personalidade não muda os textos automáticos: alerta e relatório semanal são iguais para todo mundo', async () => {
  const run = async (personality) => {
    const harness = createHarness();

    if (personality) {
      await harness.say(USERS.ana, `mudar personalidade para ${personality}`);
    }

    await harness.say(USERS.ana, 'gastei 50 no mercado');
    await harness.say(USERS.ana, 'alerta de 60 para alimentação');

    return {
      alert: await harness.say(USERS.ana, 'gastei 20 no mercado'),
      report: await harness.service.gerarRelatorioSemanal({ group: 'SALVAMONEY', tag: USERS.ana.tag, user: USERS.ana.tag }),
    };
  };
  const standard = await run(null);
  const motivated = await run('motivador');

  assert.deepEqual(motivated, standard);
  assert.match(standard.alert, /\n\nAlerta financeiro/);
  assert.doesNotMatch(standard.alert, /Ei, vale um olhar aqui|Aviso rápido/);
  assert.match(standard.report, /^📊 \*Resumo da semana\*\nGastos dos últimos 7 dias: R\$ 70,00 \(2 registros\)/);
  assert.match(standard.report, /🎯 Prioridade:/);
  assert.doesNotMatch(standard.report, /bora ver o progresso|Boa semana!/);
  assert.ok((standard.report.match(/^\d\. /gm) || []).length <= 3, 'no máximo três ações');
});

test('personalidade: com a IA, a escolha chega ao modelo como preferência da pessoa, e quem escreve é ele', async () => {
  const harness = createAgentHarness({
    script: [say('Papo reto: me conta o que você quer ver primeiro.')],
    seed: consented(baseSeed({ [USERS.ana.tag]: { preferencias: { personalidade: { id: 'sincerao' } } } })),
  });

  assert.equal(await harness.say(USERS.ana, 'e aí, beleza?'), 'Papo reto: me conta o que você quer ver primeiro.');

  const sent = harness.model.requests[0].messages.map(({ content }) => String(content)).join('\n');

  assert.match(sent, /Preferências que a pessoa configurou:\n- Ela escolheu este jeito de conversa: direto e bem-humorado, sem insultar ou humilhar\./);
});
