'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { matchQuestion } = require('../src/bot/education-service');
const { COMPARISONS, TIPS, TOPICS, TRAIL, futureValue, getTopic, topicLines } = require('../src/bot/education-topics');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

function topicId(text) {
  const match = matchQuestion(text);

  return match?.type === 'topic' ? match.topic.id : match?.type || null;
}

function profileSeed() {
  return baseSeed({
    111111: {
      cartoes: { c1: { apelido: 'Nubank', diaFechamento: 3, diaVencimento: 10, padrao: true } },
      perfilFinanceiro: {
        despesasEssenciais: 2200,
        dividas: { d1: { jurosMensal: 12, saldo: 2000, tipo: 'cartao' } },
        dividasInformadas: true,
        rendaMensal: 4000,
        reservaAtual: 3000,
      },
    },
  });
}

test('educação: a base é consistente (trilha, relacionados, comparações e termos únicos)', () => {
  const seen = new Map();

  assert.ok(TOPICS.length >= 45);
  assert.ok(TRAIL.every((id) => getTopic(id)));
  assert.ok(TIPS.length >= 20);

  TOPICS.forEach((topic) => {
    assert.ok(topic.resumo && topic.titulo && topic.emoji && topic.rotulo, topic.id);
    assert.ok(topicLines(topic).length >= 3, topic.id);
    (topic.relacionados || []).forEach((id) => assert.ok(getTopic(id), `${topic.id} → ${id}`));
    topic.terms.forEach((term) => {
      assert.ok(!seen.has(term) || seen.get(term) === topic.id, `termo repetido: ${term}`);
      seen.set(term, topic.id);
    });
  });

  COMPARISONS.forEach(({ par }) => par.forEach((id) => assert.ok(getTopic(id), id)));
});

test('educação: conteúdo não promete retorno nem cita taxa do dia', () => {
  const all = TOPICS.map((topic) => [topic.resumo, ...topicLines(topic), topic.cuidado].join('\n')).join('\n');

  assert.doesNotMatch(all, /lucro garantido|sem risco nenhum|retorno certo de|rende \d+% ao (mes|mês|ano) hoje/i);
  assert.doesNotMatch(all, /selic (está|esta) em \d/i);
  // O exemplo de juros compostos é calculado, não digitado: confere com a simulação mês a mês.
  let balance = 0;

  for (let month = 0; month < 120; month++) {
    balance = balance * 1.008 + 300;
  }

  assert.ok(Math.abs(futureValue(300, 0.008, 120) - balance) < 0.01);
  assert.equal(futureValue(300, 0, 12), 3600);
  assert.match(topicLines(getTopic('juros-compostos')).join('\n'), /cerca de R\$ 60\.100 acumulados/);
});

test('educação: entende perguntas em vários formatos', () => {
  assert.equal(topicId('o que é CDB?'), 'cdb');
  assert.equal(topicId('oq é o tesouro selic mesmo?'), 'tesouro-selic');
  assert.equal(topicId('Por que investir?'), 'por-que-investir');
  assert.equal(topicId('como começar a investir'), 'como-comecar');
  assert.equal(topicId('me explica juros compostos'), 'juros-compostos');
  assert.equal(topicId('quero entender sobre fundos imobiliários'), 'fiis');
  assert.equal(topicId('vale a pena investir em bitcoin?'), 'cripto');
  assert.equal(topicId('e se o banco quebrar?'), 'fgc');
  assert.equal(topicId('o que é melhor: quitar a dívida ou investir?'), 'divida-ou-investir');
  assert.equal(topicId('um investimento que rende 10% ao mês'), 'golpes');
  assert.equal(topicId('reserva de emergência'), 'reserva-de-emergencia');
  assert.equal(topicId('pgbl ou vgbl'), 'previdencia');
  assert.equal(topicId('cdb ou lci?'), 'comparison');
  assert.equal(topicId('o que é pix automático'), 'unknown');
});

test('educação: não captura gastos nem comandos de outros recursos', () => {
  for (const text of ['mercado 45,90', '35 uber', 'tesouro selic 500', 'dívida cartão 2000 juros 12% ao mês', 'renda fixa',
    'liquidez alta', 'perfil conservador', 'meu perfil de investidor', 'objetivo viagem 6000 em 12 meses', 'resumo', 'orçamento',
    'ifood ou uber', 'minha fatura Nubank fechou hoje', 'bom dia']) {
    assert.equal(matchQuestion(text), null, text);
  }
});

test('educação: antes da IA, só a pergunta que é exatamente o tema', () => {
  const strict = (text) => matchQuestion(text, { strict: true })?.topic?.id || null;

  assert.equal(strict('como funciona o cartão de crédito?'), 'cartao-de-credito');
  assert.equal(strict('por que investir?'), 'por-que-investir');
  assert.equal(strict('compensa largar o aluguel e financiar um apê?'), null);
  assert.equal(strict('reserva de emergência'), null);
});

test('integração: explicação vem com os números do próprio usuário', async () => {
  const harness = createHarness({ seed: profileSeed() });
  const debts = await harness.say(USERS.ana, `aula ${TRAIL.indexOf('dividas') + 1}`);

  assert.match(debts, /Você registrou uma dívida de cartão de R\$ 2\.000,00 a 12% ao mês: é ela que vem primeiro\./);

  const card = await harness.say(USERS.ana, 'como funciona o cartão de crédito?');

  assert.match(card, /Seu cartão Nubank fecha dia 3 e vence dia 10/);
  // Outra pessoa, sem cadastro: mesma explicação, sem os números de ninguém.
  const other = await harness.say(USERS.carlos, 'como funciona o cartão de crédito?');

  assert.match(other, /\*Cartão de crédito e rotativo\*/);
  assert.doesNotMatch(other, /Seu cartão/);
});

test('integração: comparações, trilha com progresso por usuário e dica do dia', async () => {
  const harness = createHarness({ seed: profileSeed() });
  const comparison = await harness.say(USERS.ana, 'consórcio ou financiamento?');

  assert.match(comparison, /\*Consórcio ou financiamento\?\*/);

  const first = await harness.say(USERS.ana, 'próxima aula');

  assert.match(first, /\*Aula 1 de 23\*/);
  assert.match(first, /Com a sua renda de R\$ 4\.000,00: até R\$ 2\.000,00 para necessidades/);
  assert.match(await harness.say(USERS.ana, 'próxima aula'), /\*Aula 2 de 23\*/);
  assert.equal(harness.userValue(USERS.ana, 'preferencias/educacao/aula'), 2);
  assert.match(await harness.say(USERS.carlos, 'próxima aula'), /\*Aula 1 de 23\*/);
  assert.match(await harness.say(USERS.ana, 'temas'), /você está na aula 2 de 23/);
  assert.match(await harness.say(USERS.ana, 'aula 23'), /Você concluiu a trilha/);
  assert.match(await harness.say(USERS.ana, 'reiniciar trilha'), /Trilha reiniciada/);

  const tip = await harness.say(USERS.ana, 'dica do dia');

  assert.match(tip, /\*Dica do dia\*/);
  assert.equal(tip, await harness.say(USERS.ana, 'dica do dia'));
  assert.ok(TIPS.some((item) => tip.includes(item)));
});

test('integração: o que já tinha resposta continua igual e o tema desconhecido ganha uma saída', async () => {
  const harness = createHarness({ seed: profileSeed() });

  // O glossário responde primeiro, curto.
  assert.match(await harness.say(USERS.ana, 'o que é CDB?'), /É um empréstimo que você faz ao banco/);
  assert.match(await harness.say(USERS.ana, 'meu perfil de investidor'), /Seu perfil financeiro:/);
  assert.match(await harness.say(USERS.ana, 'mercado 45,90'), /✅ (?:Anot|Pronto, anot)/);

  const unknown = await harness.say(USERS.ana, 'o que é pix automático?');

  assert.match(unknown, /Ainda não tenho uma explicação pronta sobre "pix automatico"/);
  assert.match(unknown, /\*temas\*/);

  const off = createHarness({ features: { ...ALL_FEATURES, education: false }, seed: profileSeed() });

  assert.match(await off.say(USERS.ana, 'o que é CDB?'), /É um empréstimo que você faz ao banco/);
  assert.doesNotMatch(await off.say(USERS.ana, 'próxima aula'), /Aula 1/);
});
