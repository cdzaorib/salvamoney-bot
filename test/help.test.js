'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { createFakePluggy } = require('./helpers/fake-pluggy');

const NEW_SECTIONS = [
  'Raio-x dos gastos:',
  'Salário e investimentos:',
  'Aprender sobre dinheiro:',
  'Banco (Open Finance, somente leitura):',
  'Do seu jeito:',
];
const NOT_UNDERSTOOD = /Não entendi|Não reconheci|Não conheço|não está disponível/i;

function expense(desc, value, cat, date) {
  return { cat, createdAt: `${date}T15:00:00.000Z`, date, desc, origem: 'texto', user: '111111', value };
}

function seed() {
  return baseSeed({
    111111: {
      gastos: {
        '2026_7': { a: expense('ifood', 40, 'Alimentação', '2026-08-03'), b: expense('netflix', 44.9, 'Lazer', '2026-08-08') },
        '2026_8': {
          a: expense('ifood', 62.5, 'Alimentação', '2026-09-03'),
          b: expense('mercado assai', 310, 'Alimentação', '2026-09-05'),
          c: expense('netflix', 44.9, 'Lazer', '2026-09-08'),
        },
      },
      perfilFinanceiro: { despesasEssenciais: 1800, dividasInformadas: true, rendaMensal: 3500, reservaAtual: 900, tipoRenda: 'fixa' },
    },
  });
}

function bankHarness(options = {}) {
  return createHarness({
    configOverrides: { appSecret: 'segredo-do-app', pluggy: { webhookToken: 'tok' }, publicBaseUrl: 'https://bot.example' },
    pluggyClient: createFakePluggy().client,
    seed: seed(),
    ...options,
  });
}

// Seções e exemplos ("- a · b") do texto de ajuda.
function helpSections(help) {
  const sections = new Map();
  let current = null;

  for (const line of help.split('\n')) {
    if (/^[^-\s].*:$/.test(line)) {
      current = line;
      sections.set(current, []);
    } else if (current && line.startsWith('- ')) {
      sections.get(current).push(...line.slice(2).split(' · '));
    }
  }

  return sections;
}

test('ajuda: mostra os recursos novos quando estão ligados', async () => {
  const harness = bankHarness();
  const help = await harness.say(USERS.ana, 'ajuda');
  const sections = helpSections(help);

  NEW_SECTIONS.forEach((title) => assert.ok(sections.get(title)?.length >= 3, title));
  assert.match(help, /apagar meus dados\n\nSite:\n/);
});

test('ajuda: cada exemplo dos recursos novos é entendido pelo bot', async () => {
  const sections = helpSections(await bankHarness().say(USERS.ana, 'ajuda'));

  for (const title of NEW_SECTIONS) {
    for (const example of sections.get(title)) {
      // Um bot novo por exemplo: nenhum comando depende da resposta do anterior.
      const reply = await bankHarness().say(USERS.ana, example);

      assert.ok(reply && reply.length > 20, `${title} ${example}`);
      assert.doesNotMatch(reply, NOT_UNDERSTOOD, `${title} ${example}`);
    }
  }
});

test('ajuda: recurso desligado ou sem configuração não aparece', async () => {
  const off = createHarness({
    features: { ...ALL_FEATURES, bankSync: false, education: false, insights: false, personalization: false, salaryPlan: false },
    seed: seed(),
  });
  const offSections = helpSections(await off.say(USERS.ana, 'ajuda'));

  NEW_SECTIONS.forEach((title) => assert.equal(offSections.has(title), false, title));
  assert.ok(offSections.has('Amigos:'));

  // Banco ligado sem as chaves da Pluggy: a seção não é oferecida.
  const unconfigured = helpSections(await createHarness({ seed: seed() }).say(USERS.ana, 'ajuda'));

  assert.equal(unconfigured.has('Banco (Open Finance, somente leitura):'), false);
  assert.ok(unconfigured.has('Do seu jeito:'));
});
