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

test('integração: explicação vem com os números do próprio usuário', async () => {
  const harness = createHarness({ seed: profileSeed() });
  const reserve = await harness.say(USERS.ana, 'o que é reserva de emergência?');

  assert.match(reserve, /\*Reserva de emergência\*/);
  assert.match(reserve, /No seu caso: meta de R\$ 13\.200,00 \(6 meses de R\$ 2\.200,00\)\. Você informou R\$ 3\.000,00 guardados — faltam R\$ 10\.200,00\./);

  const debts = await harness.say(USERS.ana, 'como sair das dívidas?');

  assert.match(debts, /Você registrou uma dívida de cartão de R\$ 2\.000,00 a 12% ao mês: é ela que vem primeiro\./);
  assert.match(debts, /Para ver o plano completo: _orientação financeira_/);

  const card = await harness.say(USERS.ana, 'como funciona o cartão de crédito?');

  assert.match(card, /Seu cartão Nubank fecha dia 3 e vence dia 10/);

  // Outro usuário, sem perfil: mesma explicação, sem a nota pessoal.
  const other = await harness.say(USERS.carlos, 'o que é reserva de emergência?');

  assert.match(other, /\*Reserva de emergência\*/);
  assert.doesNotMatch(other, /No seu caso/);
  assert.doesNotMatch(other, /13\.200/);
});

test('integração: comparações, trilha com progresso por usuário e dica do dia', async () => {
  const harness = createHarness({ seed: profileSeed() });
  const comparison = await harness.say(USERS.ana, 'poupança ou tesouro selic?');

  assert.match(comparison, /\*Poupança ou Tesouro Selic\?\*/);
  assert.match(comparison, /não é recomendação individual/);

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

test('integração: "onde investir" orienta por prazo e mantém a pesquisa só sob pedido', async () => {
  const harness = createHarness({ seed: profileSeed() });
  const reply = await harness.say(USERS.ana, 'onde devo investir?');

  assert.match(reply, /Não existe "o melhor investimento"/);
  assert.match(reply, /_pesquisar investimentos_/);

  const dayTrade = await harness.say(USERS.ana, 'o que é day trade?');

  assert.match(dayTrade, /Eu não recomendo esse tipo de operação/);
});

test('integração: tema desconhecido orienta em vez de "não entendi"; flag desligada preserva o fluxo antigo', async () => {
  const harness = createHarness({ seed: profileSeed() });
  const unknown = await harness.say(USERS.ana, 'o que é pix automático?');

  assert.match(unknown, /Ainda não tenho uma explicação pronta sobre "pix automatico"/);
  assert.match(unknown, /_temas_/);
  // Comandos já existentes continuam com seus donos.
  assert.match(await harness.say(USERS.ana, 'meu perfil de investidor'), /Seu perfil financeiro:/);
  assert.match(await harness.say(USERS.ana, 'mercado 45,90'), /registrado/);

  const off = createHarness({ features: { ...ALL_FEATURES, education: false }, seed: profileSeed() });

  assert.match(await off.say(USERS.ana, 'o que é CDB?'), /Não entendi/);
  assert.match(await off.say(USERS.ana, 'onde devo investir?'), /pesquisar investimentos/);
});
