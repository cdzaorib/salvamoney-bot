'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FEATURE_FLAG_ENV, ON_BY_DEFAULT, featureWarnings, resolveFeatureFlags } = require('../src/config');
const { consentedSeed, createAiHarness } = require('./helpers/ai-harness');
const { USERS, baseSeed, createHarness, friendsSeed } = require('./helpers/assistant-harness');

test('integração: fluxo completo amigo → divisão no cartão → fechamento → pagamento → relatório', async () => {
  const harness = createHarness({ seed: baseSeed() });

  await harness.say(USERS.ana, 'adicionar amigo 222222');
  await harness.say(USERS.ana, 'sim');
  await harness.say(USERS.carlos, 'aceitar amigo 111111');
  await harness.say(USERS.ana, 'adicionar cartão Nubank fecha dia 3 vence dia 10');
  assert.match(await harness.say(USERS.ana, 'dividir 200 do jantar com Carlos'), /Se foi no cartão, é só me dizer qual\./);
  assert.match(await harness.say(USERS.ana, 'foi no Nubank'), /Pago por: Ana, no Nubank\nFatura: fecha por volta de 03\/10 e vence em 10\/10/);
  await harness.say(USERS.ana, 'sim');

  // O pedido chega e pode ser respondido antes de a fatura fechar.
  const request = harness.takeSent().at(-1);

  assert.equal(request.phone, USERS.carlos.phone);
  assert.match(request.message, /Aceitar agora só confirma que a despesa é sua\. Você paga quando a fatura fechar\.[^]*1\. Aceitar\n2\. Recusar\n3\. Contestar valor$/);
  assert.match(await harness.say(USERS.carlos, '1'), /^Cobrança aceita ✅ \*Jantar\* — para Ana, R\$ 100,00\.\nVocê paga quando a fatura fechar, por volta de 03\/10\./);
  assert.match(await harness.say(USERS.carlos, 'cobranças'), /Jantar[^\n]*fecha por volta de 03\/10/);

  harness.clock.now = new Date('2026-10-03T15:00:00.000Z');

  assert.match(await harness.say(USERS.carlos, 'cobranças'), /A pagar \(R\$ 100,00\)/);
  await harness.say(USERS.carlos, 'paguei');
  assert.match(await harness.say(USERS.ana, 'balanço'), /aguardando confirmação: R\$ 100,00 \(1\)/);
  await harness.say(USERS.ana, 'recebi');
  assert.match(await harness.say(USERS.carlos, 'cobranças'), /não tem cobranças em aberto/);

  const report = await harness.say(USERS.ana, 'balanço');

  assert.match(report, /Valores a receber: R\$ 0,00/);
  // O gasto da Ana foi lançado em setembro, na compra. O fechamento em
  // outubro não deve duplicar nem deslocar a despesa do mês original.
  assert.match(await harness.say(USERS.ana, 'resumo'), /Nenhum gasto registrado em Outubro/);
  harness.clock.now = new Date('2026-09-30T15:00:00.000Z');
  assert.match(await harness.say(USERS.ana, 'resumo'), /Gastos pagos: R\$ 100,00/);
});

test('integração: quem quiser pode pagar a sua parte antes de a fatura fechar', async () => {
  const harness = createHarness({ seed: friendsSeed() });

  for (const text of ['dividir 200 do jantar com Carlos', 'foi no Nubank', 'sim']) {
    await harness.say(USERS.ana, text);
  }

  await harness.say(USERS.carlos, 'aceito');
  assert.match(await harness.say(USERS.carlos, 'paguei cobrança 1'), /^Pagamento de R\$ 100,00 informado ✅ \*Jantar\* — para Ana/);
  assert.match(await harness.say(USERS.ana, 'recebi'), /quitada \(R\$ 100,00\)/);

  // O fechamento não cobra de novo o que já foi pago.
  harness.takeSent();
  harness.clock.now = new Date('2026-10-04T15:00:00.000Z');
  assert.match(await harness.say(USERS.carlos, 'cobranças'), /não tem cobranças em aberto/);
  assert.deepEqual(harness.takeSent(), []);
});

test('integração: IA conversacional com DeepSeek simulada registra gasto só após prévia', async () => {
  const harness = createAiHarness({
    deepseekChat: async () => ({
      text: JSON.stringify({ categoria: 'Lazer', confidence: 0.92, intent: 'register_expense', valor: 55 }),
      usage: { inputTokens: 400, outputTokens: 40 },
    }),
  });
  const preview = await harness.say(USERS.ana, 'ontem lá se foram uns 55 conto no boliche com a galera');

  assert.match(preview, /Registrar este gasto\? boliche galera — R\$ 55,00 \(Lazer\) em 24\/09\/2026/);
  assert.equal(Object.keys(harness.userValue(USERS.ana, 'gastos') || {}).length, 0);
  assert.match(await harness.say(USERS.ana, 'sim'), /✅ (?:Anot|Pronto, anot)/);

  const ledger = harness.firebase.getValue('sistema/custosIA/2026-09');

  assert.equal(ledger.buckets.deepseek.chamadas, 1);
  assert.ok(ledger.total > 0);
});

test('integração: divisão interpretada pela IA usa placeholders e mapeia de volta para o amigo', async () => {
  const harness = createAiHarness({
    deepseekChat: async ({ messages }) => {
      const userText = messages.at(-1).content;

      assert.doesNotMatch(userText, /Carlos/);

      return {
        text: JSON.stringify({ confidence: 0.9, intent: 'split', meio: 'pix', pessoas: ['PESSOA_1'], total: 120 }),
        usage: {},
      };
    },
  });
  const preview = await harness.say(USERS.ana, 'a gente foi no japa, eu e o Carlos, ficou 120 no total');

  assert.match(preview, /Pago por: Ana, no Pix\n\nSua parte: R\$ 60,00\nCarlos: R\$ 60,00\n/);
  assert.ok(harness.prompts.length >= 1);
});

test('integração: timeout da IA cai no fallback e, se tudo falhar, a resposta local segue funcionando', async () => {
  const harness = createAiHarness({
    deepseekChat: () => new Promise(() => {}),
    groqChat: async () => ({ text: JSON.stringify({ confidence: 0.9, intent: 'smalltalk', resposta: 'Oi! Tudo certo por aqui.' }), usage: {} }),
  });

  assert.match(await harness.say(USERS.ana, 'faz aquela coisa lá'), /Tudo certo/);

  const failing = createAiHarness({ deepseekChat: () => new Promise(() => {}) });

  assert.match(await failing.say(USERS.ana, 'faz aquela coisa lá'), /Não entendi/);
  assert.match(await failing.say(USERS.ana, 'gastei 18 no pão de queijo'), /✅ (?:Anot|Pronto, anot)/);
});

test('integração: prompt enviado à IA não contém nome, telefone, tag nem apelidos', async () => {
  const harness = createAiHarness({
    deepseekChat: async () => ({ text: JSON.stringify({ confidence: 0.9, intent: 'question', precisaDados: false, resposta: 'Priorize a reserva.' }), usage: {} }),
  });

  await harness.say(USERS.ana, 'sou a Ana, minha tag é 111111 e o Carlos disse que devo investir, o que acha? meu zap 11 91111-1111');

  const sent = JSON.stringify(harness.prompts);

  assert.doesNotMatch(sent, /Ana|111111|Carlos|91111|Souza/);
});

test('integração: resposta da IA com insulto é descartada e resposta de schema inválido é ignorada', async () => {
  const insulting = createAiHarness({
    deepseekChat: async () => ({ text: JSON.stringify({ confidence: 0.9, intent: 'smalltalk', resposta: 'Que gasto burro, hein' }), usage: {} }),
  });

  assert.doesNotMatch(await insulting.say(USERS.ana, 'comprei um videogame'), /burro/);

  const invalid = createAiHarness({
    deepseekChat: async () => ({ text: JSON.stringify({ confidence: 'alta', intent: 'apagar_tudo' }), usage: {} }),
  });

  assert.match(await invalid.say(USERS.ana, 'faz aquela coisa lá'), /Não entendi/);
});

test('integração: limite de custo atingido bloqueia a IA e preserva as funções locais', async () => {
  const seed = consentedSeed();

  seed.sistema = { custosIA: { '2026-09': { alertas: { limite: 'x', p80: 'x' }, total: 60 } } };

  let calls = 0;
  const harness = createAiHarness({
    deepseekChat: async () => {
      calls += 1;
      return { text: '{}', usage: {} };
    },
    seed,
  });

  assert.match(await harness.say(USERS.ana, 'faz aquela coisa lá'), /Não entendi/);
  assert.equal(calls, 0);
  assert.match(await harness.say(USERS.ana, 'gastei 10 no café'), /✅ (?:Anot|Pronto, anot)/);
  assert.match(await harness.say(USERS.ana, 'dividir 40 no pix com Carlos'), /Carlos: R\$ 20,00[^]*Posso enviar a solicitação\?$/);
});

test('feature flags: tudo desligado mantém o comportamento antigo (rollback)', async () => {
  const harness = createHarness({ features: {} });

  assert.match(await harness.say(USERS.ana, 'dividir 150 com Carlos'), /código de 6 dígitos da pessoa/);
  assert.doesNotMatch(await harness.say(USERS.ana, 'personalidades'), /Sincerão/);
  assert.doesNotMatch(await harness.say(USERS.ana, 'ajuda'), /Amigos:|Divisões/);
  assert.match(await harness.say(USERS.ana, 'gastei 20 no uber'), /✅ (?:Anot|Pronto, anot)/);
});

test('feature flags: cada subsistema liga e desliga de forma independente', async () => {
  const onlyCards = createHarness({ features: { cards: true } });

  assert.match(await onlyCards.say(USERS.ana, 'meus cartões'), /Nubank/);
  assert.doesNotMatch(await onlyCards.say(USERS.ana, 'personalidades'), /Sincerão/);
  assert.doesNotMatch(await onlyCards.say(USERS.ana, 'meus amigos'), /Carlos/);

  const onlyPersonalities = createHarness({ features: { personalities: true } });

  assert.match(await onlyPersonalities.say(USERS.ana, 'personalidades'), /Sincerão/);
  assert.doesNotMatch(await onlyPersonalities.say(USERS.ana, 'meus cartões'), /Nubank/);
});

test('config: o que funciona sozinho já vem ligado em produção; o que depende de fora exige "true"', () => {
  const all = (value) => Object.fromEntries(Object.values(FEATURE_FLAG_ENV).map((name) => [name, value]));
  const production = resolveFeatureFlags({}, 'production');
  const on = Object.keys(production).filter((key) => production[key]).sort();

  assert.deepEqual(on, ['accountNotices', 'advisor', 'cards', 'education', 'friends', 'insights', 'personalities', 'personalization', 'sharedGoals', 'splits']);
  assert.deepEqual(on, [...ON_BY_DEFAULT].sort());
  // IA, pesquisa na internet, mensagens automáticas, painel, banco, a API do aplicativo e a leitura por
  // outros programas dependem de chaves ou de uma decisão de quem publica.
  assert.deepEqual(
    ['appApi', 'bankLink', 'conversationalAi', 'investmentResearch', 'proactive', 'publicApi', 'webPanel'].map((key) => production[key]),
    Array(7).fill(false)
  );
  assert.deepEqual(Object.values(resolveFeatureFlags(all('true'), 'production')), Array(17).fill(true));
  assert.deepEqual(Object.values(resolveFeatureFlags(all('false'), 'production')), Array(17).fill(false), 'qualquer recurso pode ser desligado');
  assert.deepEqual(Object.values(resolveFeatureFlags(all(' FALSE '), 'production')), Array(17).fill(false));

  // Um valor estranho não liga o que vem desligado nem desliga o que vem ligado.
  const odd = resolveFeatureFlags(all('1'), 'production');

  assert.deepEqual([odd.conversationalAi, odd.webPanel, odd.bankLink, odd.proactive, odd.investmentResearch, odd.appApi, odd.publicApi], Array(7).fill(false));
  assert.deepEqual([odd.splits, odd.friends, odd.cards], [true, true, true]);
  assert.equal(resolveFeatureFlags({ FEATURE_SPLITS: '0' }, 'production').splits, false);
  assert.equal(resolveFeatureFlags({}, 'development').conversationalAi, true, 'em desenvolvimento tudo fica ligado');
  assert.equal(resolveFeatureFlags({ FEATURE_SPLITS: 'false' }, 'development').splits, false);
  assert.equal(Object.keys(FEATURE_FLAG_ENV).length, 17);
});

test('config: avisos de configuração não expõem segredos', () => {
  const warnings = featureWarnings({
    brave: { apiKey: '' },
    deepseek: { apiKey: '' },
    features: { conversationalAi: true, investmentResearch: true, splits: true },
    pricing: { usdBrlRate: null },
  });

  assert.ok(warnings.length >= 3);
  assert.ok(warnings.every((warning) => !/sk-|secret|=\S/.test(warning)));
});
