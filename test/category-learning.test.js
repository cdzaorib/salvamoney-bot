'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detectarCategoria } = require('../src/bot/categories');
const { findCategory, parseCategoryCommand } = require('../src/bot/category-command');
const { createCategoryLearningService } = require('../src/bot/category-learning-service');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { CARD, connectedEnv, fakePluggy, onCard } = require('./helpers/fake-pluggy');

const { ana, bia } = USERS;
const NOW = new Date('2026-12-22T15:00:00.000Z');
const spent = (date, desc, value, cat, extra = {}) => ({ cat, createdAt: `${date}T12:00:00.000Z`, date, desc, origem: 'texto', user: ana.tag, value, ...extra });

function harness(gastos = {}, options = {}) {
  return createHarness({ now: NOW, seed: baseSeed({ [ana.tag]: { gastos: { '2026_11': gastos } } }), ...options });
}

const RIDES = {
  a: spent('2026-12-02', 'Uber', 20, 'Transporte'),
  b: spent('2026-12-10', 'uber', 30, 'Transporte'),
  c: spent('2026-12-15', 'Uber', 25, 'Transporte'),
};
const ruleOf = (userValue, user = ana) => Object.values(userValue(user, 'regrasEstabelecimento') || {}).filter(Boolean).map(({ cat, nome }) => `${nome}: ${cat}`);

test('entende o pedido de mudar a categoria e não confunde com outros assuntos', () => {
  const fields = (text) => {
    const command = parseCategoryCommand(text);

    return command && [command.target, command.name, command.always];
  };

  assert.deepEqual(fields('mover uber para Mercado'), ['uber', 'Mercado', false]);
  assert.deepEqual(fields('muda a compra de 50 no extra pra categoria Saúde'), ['a compra de 50 no extra', 'Saúde', false]);
  assert.deepEqual(fields('mudar a categoria do ifood para lazer'), ['do ifood', 'lazer', false]);
  assert.deepEqual(fields('categoria do uber é trabalho'), ['uber', 'trabalho', false]);
  assert.deepEqual(fields('coloca o almoço em trabalho'), ['o almoço', 'trabalho', false]);
  assert.deepEqual(fields('mover para mercado'), ['', 'mercado', false]);
  assert.deepEqual(fields('essa compra foi de mercado'), ['', 'mercado', false]);
  assert.deepEqual(fields('sempre coloca uber em trabalho'), ['uber', 'trabalho', true]);
  assert.deepEqual(fields('sempre que for no uber, coloca em trabalho'), ['uber', 'trabalho', true]);
  assert.deepEqual(fields('uber é sempre trabalho'), ['uber', 'trabalho', true]);
  assert.equal(parseCategoryCommand('minhas regras').action, 'rules');
  assert.deepEqual(parseCategoryCommand('esquecer regra do uber'), { action: 'forget', name: 'uber' });
  assert.equal(parseCategoryCommand('organizar categorias').action, 'organize');
  ['gastei 30 no mercado', 'mercado 30', 'resumo', 'adicionar categoria Pets', 'apagar uber', 'revisar'].forEach((text) => assert.equal(parseCategoryCommand(text), null, text));
});

test('o nome da categoria aceita plural, falta de acento e erro de digitação', () => {
  const custom = { v: { nome: 'Viagem', palavras: ['viagem'] } };

  assert.equal(findCategory('saude', custom), 'Saúde');
  assert.equal(findCategory('transprote', custom), 'Transporte');
  assert.equal(findCategory('viagens', custom), 'Viagem');
  assert.equal(findCategory('comida', custom), 'Alimentação');
  assert.equal(findCategory('mercado', custom), null);
});

test('mover uma compra cria a categoria, muda só ela e oferece a regra', async () => {
  const { say, userValue } = harness(RIDES);
  const reply = await say(ana, 'mover uber para Trabalho');

  assert.match(reply, /Criei a categoria \*Trabalho\*[\s\S]*\*Uber\* de 15\/12 \(R\$ 25,00\) agora está em \*Trabalho\*/);
  assert.match(reply, /Quando aparecer \*Uber\* de novo[\s\S]*as outras 2 deste mês/);
  assert.deepEqual(Object.values(userValue(ana, 'gastos/2026_11')).map(({ cat }) => cat), ['Transporte', 'Transporte', 'Trabalho']);
  assert.deepEqual(ruleOf(userValue), [], 'nada é aprendido antes do SIM');

  assert.match(await say(ana, 'sim'), /As próximas compras em \*Uber\* vão para \*Trabalho\*/);
  assert.deepEqual(ruleOf(userValue), ['Uber: Trabalho']);
  assert.equal(userValue(ana, 'gastos/2026_11/a/cat'), 'Transporte');
  assert.match(await say(ana, 'gastei 18 no uber'), /\(Trabalho\)/);
  assert.match(await say(ana, 'gastei 9 no uber eats'), /\((?!Trabalho\))[^)]+\)/, 'outra marca não herda a regra');
});

test('a regra fica só no perfil de quem corrigiu', async () => {
  const { say, userValue } = harness(RIDES);

  await say(ana, 'mover uber para lazer');
  await say(ana, '1');
  assert.match(await say(bia, 'gastei 18 no uber'), /\(Transporte\)/);
  assert.equal(userValue(bia, 'regrasEstabelecimento'), undefined);
});

test('a resposta pode mudar também as outras do mês, ou nenhuma', async () => {
  const all = harness({ ...RIDES, z: spent('2026-12-01', 'Uber Eats', 40, 'Alimentação') });

  await all.say(ana, 'mover uber para lazer');
  assert.match(await all.say(ana, '2'), /Mudei também mais 2 compras/);
  assert.deepEqual(Object.values(all.userValue(ana, 'gastos/2026_11')).map(({ cat }) => cat), ['Lazer', 'Lazer', 'Lazer', 'Alimentação']);

  const one = harness(RIDES);

  await one.say(ana, 'mover uber para lazer');
  assert.match(await one.say(ana, 'não'), /mudei só esta/);
  assert.deepEqual(ruleOf(one.userValue), []);
  assert.match(await one.say(ana, 'gastei 18 no uber'), /\(Transporte\)/);
});

test('uma mensagem no meio da pergunta segue o caminho normal', async () => {
  const { say, sessions } = harness(RIDES);

  await say(ana, 'mover uber para lazer');
  assert.match(await say(ana, 'gastei 30 no mercado'), /✅ (?:Anot|Pronto, anot)/);
  assert.equal(sessions[ana.phone].pendingAction.passo, 'regra', 'a pergunta continua em aberto');
});

test('"isso é lazer" vale para o gasto que acabou de ser anotado', async () => {
  const { clock, say, userValue } = harness();

  assert.match(await say(ana, 'gastei 50 na zoolandia'), /\(Outros\)\nNão achei uma categoria melhor\. Para mudar, responda assim: _isso é lazer_/);
  assert.match(await say(ana, 'isso é lazer'), /agora está em \*Lazer\*[\s\S]*SIM ou NÃO/);
  assert.equal(Object.values(userValue(ana, 'gastos/2026_11'))[0].cat, 'Lazer');
  await say(ana, 'não');

  assert.doesNotMatch(await say(ana, 'foi show'), /Lazer/);
  assert.doesNotMatch(await say(ana, 'é verdade'), /agora está/);
  clock.now = new Date(NOW.getTime() + 3 * 3600000);
  assert.doesNotMatch(await say(ana, 'isso é saúde'), /agora está/);
  assert.match(await say(ana, 'o último é saúde'), /agora está em \*Saúde\*/);
});

test('com lojas diferentes pergunta qual é, e valor ou dia ajudam a escolher', async () => {
  const { say, userValue } = harness({
    a: spent('2026-12-17', 'Mercado Extra', 90, 'Alimentação'),
    b: spent('2026-12-18', 'Mercado Dia', 40, 'Alimentação'),
    c: spent('2026-12-18', 'Uber', 90, 'Transporte'),
  });

  assert.match(await say(ana, 'mover mercado para casa'), /Qual delas\?[\s\S]*1\. 18\/12 · Mercado Dia · R\$ 40,00\n2\. 17\/12 · Mercado Extra/);
  assert.match(await say(ana, '7'), /número de 1 a 2/);
  assert.match(await say(ana, '2'), /\*Mercado Extra\* de 17\/12 .* agora está em \*Moradia\*/);
  assert.match(await say(ana, 'mover a compra de 40 do mercado para lazer'), /\*Mercado Dia\*/);
  assert.match(await say(ana, 'mover mercado do dia 17 para saúde'), /\*Mercado Extra\*/);
  assert.equal(userValue(ana, 'gastos/2026_11/c/cat'), 'Transporte');
});

test('não inventa categoria com o que não é uma', async () => {
  const { say, userValue } = harness({ ...RIDES, d: spent('2026-12-20', 'Almoço', 200, 'Alimentação') });

  for (const text of ['mudar uber para débito', 'passa o almoço para a Bia', 'mover 200 para a poupança', 'muda meu nome para João']) {
    await say(ana, text);
  }

  assert.equal(userValue(ana, 'categorias'), undefined);
  assert.deepEqual(Object.values(userValue(ana, 'gastos/2026_11')).map(({ cat }) => cat), ['Transporte', 'Transporte', 'Transporte', 'Alimentação']);
  assert.match(await say(ana, 'mover padaria para lazer'), /Não achei nenhuma compra parecida com \*padaria\*/);
});

test('"mudar uber para 30" corrige o valor em vez de criar um gasto', async () => {
  const { say, userValue } = harness({ ...RIDES, d: spent('2026-12-20', 'Loja Azul', 50, 'Outros', { origem: 'banco' }) });

  assert.match(await say(ana, 'mudar uber para 32,50'), /\*Uber\* de 15\/12 agora é de \*R\$ 32,50\* \(antes, R\$ 25,00\)/);
  assert.match(await say(ana, 'mudar loja azul para 10'), /o valor não muda por aqui/);
  assert.deepEqual(Object.values(userValue(ana, 'gastos/2026_11')).map(({ value }) => value), [20, 30, 32.5, 50]);
});

test('parcelamento muda inteiro e conta fixa também pode mudar', async () => {
  const { say, userValue } = harness();

  await say(ana, 'comprei um tênis de 300 em 3x');
  await say(ana, 'fixo internet 100 dia 10');
  assert.match(await say(ana, 'mudar o tênis para academia'), /\*tênis\* \(3x de R\$ 100,00\) agora está em \*Academia\*/);
  assert.deepEqual(['2026_11', '2027_0', '2027_1'].map((key) => Object.values(userValue(ana, `gastos/${key}`))[0].cat), ['Academia', 'Academia', 'Academia']);
  assert.match(await say(ana, 'mudar a internet para educação'), /conta fixa \*internet\* agora está em \*Educação\*/i);
  assert.equal(Object.values(userValue(ana, 'fixos'))[0].cat, 'Educação');
});

test('"sempre" guarda a regra na hora', async () => {
  const { say, userValue } = harness(RIDES);

  assert.match(await say(ana, 'uber é sempre lazer'), /vão direto para \*Lazer\*[\s\S]*as 3 compras deste mês/);
  assert.deepEqual(ruleOf(userValue), ['Uber: Lazer']);
  assert.equal(userValue(ana, 'gastos/2026_11/c/cat'), 'Transporte');
  assert.match(await say(ana, 'sim'), /Mudei mais 3 compras/);
  assert.equal(userValue(ana, 'gastos/2026_11/a/cat'), 'Lazer');
  assert.match(await say(ana, 'spotify é sempre educação'), /Quando aparecer \*Spotify\*, coloco em \*Educação\*/);
  assert.match(await say(ana, 'gastei 22 no spotify'), /\(Educação\)/);
});

test('ver, trocar e apagar regras, inclusive ao apagar a categoria', async () => {
  const { say, userValue } = harness(RIDES);

  assert.match(await say(ana, 'minhas regras'), /Ainda não aprendi/);
  await say(ana, 'mover uber para Trabalho');
  await say(ana, 'sim');
  assert.match(await say(ana, 'minhas regras'), /1\. Uber: Trabalho/);
  assert.match(await say(ana, 'mover uber do dia 10 para trabalho'), /já vão direto para lá/);
  await say(ana, 'não');
  assert.match(await say(ana, 'mover uber do dia 2 para lazer'), /Hoje eu coloco \*Uber\* em \*Trabalho\*/);
  await say(ana, 'não');
  await say(ana, 'apagar categoria Trabalho');
  assert.deepEqual(ruleOf(userValue), []);
  await say(ana, 'uber é sempre lazer');
  await say(ana, 'não');
  assert.match(await say(ana, 'esquecer regra 1'), /Regra apagada/);
  assert.match(await say(ana, 'gastei 18 no uber'), /\(Transporte\)/);
});

test('organizar categorias resolve um lugar por vez e aprende', async () => {
  const seed = {
    a: spent('2026-12-02', 'Loja Azul', 50, 'Outros', { origem: 'banco' }),
    b: spent('2026-12-09', 'LOJA AZUL', 70, 'Outros', { origem: 'banco' }),
    c: spent('2026-12-10', 'Zarpo', 90, 'Outros'),
    d: spent('2026-12-11', 'Kiro', 10, 'Outros'),
  };
  const { say, userValue } = harness(seed);

  assert.match(await say(ana, 'organizar categorias'), /\*Loja Azul\*: 2 compras, R\$ 120,00[\s\S]*faltam 3[\s\S]*5\. Lazer/);
  assert.match(await say(ana, 'mercado'), /responda \*nova mercado\*/);
  assert.match(await say(ana, 'nova Presentes'), /\*Loja Azul\* fica em \*Presentes\*[\s\S]*\*Zarpo\*/);
  assert.equal(userValue(ana, 'gastos/2026_11/a/cat'), 'Presentes');
  assert.match(await say(ana, 'pular'), /\*Kiro\*/);
  assert.match(await say(ana, 'outros'), /Por enquanto é só/);
  assert.deepEqual(ruleOf(userValue).sort(), ['Kiro: Outros', 'Loja Azul: Presentes']);
  assert.match(await say(ana, 'organizar categorias'), /\*Zarpo\*/, 'o que foi pulado volta; o que é "outros" não');
  assert.match(await say(ana, '5'), /\*Zarpo\* fica em \*Lazer\*[\s\S]*Tudo organizado/);
});

test('a próxima conferência do banco já usa o que foi ensinado', async () => {
  const pluggy = fakePluggy({
    accounts: [CARD],
    pages: [[onCard('z1', 'ZOOLANDIA SP', 60, '2026-12-20'), onCard('k1', 'KIRO STORE', 45, '2026-12-21')]],
  });
  const { say, userValue } = harness({ a: spent('2026-12-05', 'Zoolandia SP', 80, 'Outros') }, { env: connectedEnv(ana), fetchImpl: pluggy.fetchImpl });

  await say(ana, 'mover zoolandia para lazer');
  await say(ana, 'sim');
  await say(ana, 'conciliar banco');
  assert.match(await say(ana, 'sim'), /1 compra ficou sem categoria\. Para organizar: \*organizar categorias\*/);

  const synced = Object.values(userValue(ana, 'gastos/2026_11')).filter(({ origem }) => origem === 'banco');

  assert.deepEqual(synced.map(({ cat, desc }) => `${desc}: ${cat}`).sort(), ['Kiro Store: Outros', 'Zoolandia Sp: Lazer']);
});

test('se as regras não puderem ser lidas, o gasto é registrado do mesmo jeito', async () => {
  const errors = [];
  const service = createCategoryLearningService({
    dateUtils: { todayIso: () => '2026-12-22' },
    logger: { error: (text) => errors.push(text) },
    rules: { load: async () => { throw new Error('sem acesso'); } },
  });

  assert.equal(await service.learnedCategory({ tag: ana.tag }, 'Uber'), null);
  assert.deepEqual(errors, ['[categorias] falha ao ler as regras.']);
});

test('palavras de comida do dia a dia têm categoria, sem confundir quem só se parece', () => {
  const food = ['água de coco', 'pão', 'janta', 'cerveja', 'pipoca do cinema', 'bolo da festa', 'vinho', 'frutas', 'açougue'];

  assert.deepEqual(food.filter((desc) => detectarCategoria(desc) !== 'Alimentação'), []);
  assert.equal(detectarCategoria('conta de água'), 'Moradia');
  assert.equal(detectarCategoria('coisas de casa'), 'Moradia');
  assert.deepEqual(['presente de casamento', 'presente do Flavinho', 'símbolo'].map(detectarCategoria), ['Outros', 'Outros', 'Outros']);
});

test('outras palavras comuns têm categoria, e um pedaço de palavra não vale', () => {
  const words = {
    Alimentação: ['leite', 'sobremesa', 'carne', 'refeição fora', 'feira'],
    Educação: ['creche', 'aula de inglês', 'papelaria'],
    Lazer: ['hotel', 'mega sena', 'viagem'],
    Moradia: ['sofá', 'faxina', 'botijão', 'recarga do celular'],
    Outros: ['imposto', 'Paula', 'primeira parcela', 'mercado livre', 'Mercado Pago', 'carnê', 'plano do celular', 'saque', 'conferência'],
    Roupas: ['casaco', 'jaqueta', 'chinelo'],
    Saúde: ['psicóloga', 'vacina', 'óculos', 'plano de saúde', 'plano odontológico'],
    Transporte: ['pneu', 'mecânico', 'lava jato', 'bilhete único', 'troca do óleo', 'posto shell'],
  };

  Object.entries(words).forEach(([category, names]) => {
    assert.deepEqual(names.filter((name) => detectarCategoria(name) !== category), [], category);
  });
});
