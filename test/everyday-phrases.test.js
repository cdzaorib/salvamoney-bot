'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { everydayCommand, plainWords, smallTalkReply, thanksReply, withoutCourtesy } = require('../src/bot/everyday-phrases');
const { TOPICS, createHelp } = require('../src/bot/help');
const { TERMS, glossaryReply } = require('../src/bot/money-glossary');

const title = (reply) => reply?.split('\n')[0].replace(/[^\p{L}\p{N} ,?+()/-]/gu, '').trim() || null;

const QUESTIONS = {
  'quanto eu gasto por mês em média?': 'minha média de gastos',
  'quanto sobra por mês?': 'minha média de gastos',
  'me ajuda a montar um orçamento': 'montar orçamento',
  'qual foi meu maior gasto?': 'maior gasto do mês',
  'quanto guardar para emergências?': 'minha reserva de emergência',
  'qual a taxa selic hoje?': 'taxa selic hoje',
  'quanto veio a fatura do nubank?': 'minha fatura',
  'quando vence minha fatura?': 'minha fatura',
  'que contas vencem essa semana?': 'contas a pagar',
  'quais são meus gastos fixos?': 'listar fixos',
  'meus fixos': 'listar fixos',
  'relatório semanal': 'resumo da semana',
  'planejamento da semana': 'plano da semana',
  'como está meu orçamento?': 'quanto posso gastar?',
  'minha saúde financeira': 'fechamento semanal',
  'minha renda': 'meu perfil financeiro',
  'posso pagar a fatura?': 'minha fatura',
  'tem algo duplicado?': 'revisar duplicadas',
  // Os botões do painel web mandam estas frases. Elas valem também com a IA desligada.
  'Como estão meus gastos neste mês e o que mais pesa no meu orçamento?': 'raio-x',
  'Quanto tenho em parcelas nos próximos meses?': 'minhas parcelas',
  'Como está o progresso das minhas metas?': 'minhas metas',
  'Quais são as minhas assinaturas e quanto custam?': 'minhas assinaturas',
  'Quais lançamentos preciso revisar? Há possíveis duplicidades?': 'revisar duplicadas',
  'como estão meus gastos?': 'raio-x',
  'o que mais pesa no meu bolso?': 'raio-x',
  'quais assinaturas eu pago?': 'minhas assinaturas',
  'o spotify aumentou?': 'minhas assinaturas',
  'quanto eu tenho guardado?': 'quanto já guardei?',
  'quanto falta pra minha meta?': 'minha meta',
  'quanto eu devia guardar por mês?': 'quanto devo guardar?',
  'o que eu faço com meu salário?': 'quanto devo guardar?',
  'meu dinheiro acaba antes do mês': 'onde posso economizar?',
  'como estou indo esse mês?': 'resumo do mês',
  'pra onde tá indo meu dinheiro?': 'resumo do mês',
  'qual minha situação financeira?': 'fechamento semanal',
  'vai sobrar dinheiro esse mês?': 'quanto posso gastar?',
  'saldo do mês': 'quanto posso gastar?',
  'vou fechar o mês no azul?': 'quanto posso gastar?',
  'o dinheiro vai dar até o salário?': 'quanto posso gastar?',
  'quantos dias faltam para o salário?': 'quanto posso gastar?',
  'previsão do mês': 'quanto posso gastar?',
  'qto posso gastar hj?': 'quanto posso gastar?',
  'posso pedir ifood hoje?': 'quanto posso gastar?',
  'to devendo quanto?': 'quanto eu devo?',
  'quem me deve?': 'cobranças',
  'onde deixo minha reserva?': 'como investir',
  'quais são minhas parcelas?': 'minhas parcelas',
  'quais são minhas metas?': 'minhas metas',
  'quanto já gastei do limite?': 'meus alertas',
  'quando cai meu salário?': 'meu perfil financeiro',
  'esqueci minha tag': 'minha tag',
  'tem site?': 'site',
};

test('perguntas do dia a dia viram o comando que responde cada uma', () => {
  Object.entries({
    ...QUESTIONS,
    'bom dia': 'oi',
    'dá pra comprar um celular de 1500 em 10x?': 'simular compra 1500 em 10x',
    'posso comprar celular 1500 em 10x ou 1300 à vista?': 'simular compra 1500 em 10x ou à vista 1300',
    'posso comprar tv de 2000 à vista ou em 5x de 450?': 'simular compra 2250 em 5x ou à vista 2000',
    'posso parcelar 900 em 3x a partir do mês que vem?': 'simular compra 900 em 3x mês que vem',
    'simular 1200 em 6x': 'simular compra 1200 em 6x',
    'simular sofá de 2400 em 12 vezes': 'simular compra 2400 em 12x',
    'lazer no máximo 300': 'me avise quando eu gastar mais de 300 com lazer',
    'me segura nos rolês, no máximo 400': 'me avise quando eu gastar mais de 400 com roles',
    'não quero gastar mais de 2000 no mês': 'me avise quando eu gastar mais de 2000 no mês',
    'no máximo 300 com ifood': 'me avise quando eu gastar mais de 300 com ifood',
    'posso gastar no máximo 300 hoje?': 'posso gastar 300?',
    'quanto gasto com ifood por mês?': 'quanto gastei com ifood esse mês?',
    'quem ganha 3000 deve guardar quanto?': 'quanto devo guardar ganhando 3000?',
    'quero gastar no máximo 400 com lazer': 'me avise quando eu gastar mais de 400 com lazer',
    'quero um limite de 500 pra mercado': 'me avise quando eu gastar mais de 500 com mercado',
    'sobrou 1000 o que faço?': 'tenho 1000 para investir',
    'teto de 500': 'me avise quando eu gastar mais de 500 no mês',
    'teto pro uber 100': 'me avise quando eu gastar mais de 100 com uber',
    'tô gastando muito com delivery': 'estou gastando muito com delivery?',
  }).forEach(([text, command]) => assert.equal(everydayCommand(text), command, text));
});

test('um comando pronto não vira outro comando', () => {
  [...new Set(Object.values(QUESTIONS))].forEach((command) => assert.equal(everydayCommand(command) ?? command, command));
});

test('gasto, renda, resposta e pedido com dados passam direto', () => {
  ['gastei 50 no mercado', 'paguei a luz', 'meu salário é 3000', 'uber 20', 'sim', '1', 'conta de luz 120', 'minha fatura fecha dia 5', 'fatura 850',
    'paguei a fatura', 'guardei 200', 'minha mãe me deu 100', 'cobrar 50 da tag 123456', 'aluguel', 'apagar mercado', 'quero viajar em julho',
    'posso comprar 600 em 2x guardando 500?', 'saldo do mês 1000', 'saldo do cartão', 'vou fechar a conta', 'fechar o painel', 'previsão do tempo',
    'gastei 50\nuber 20', 'x'.repeat(200)]
    .forEach((text) => assert.equal(everydayCommand(text), null, text));
});

test('cumprimento e "por favor" não atrapalham o pedido', () => {
  Object.entries({
    'Oi! gastei 30 no mercado por favor': 'gastei 30 no mercado',
    'bom dia, quanto posso gastar?': 'quanto posso gastar?',
    'opa, tudo bem? uber 20': 'uber 20',
    'salvamoney, quanto devo guardar? obrigada': 'quanto devo guardar',
    'oi fibra 100': 'oi fibra 100',
    Olá: 'Olá',
    'e aí, beleza?': 'e aí, beleza?',
    'valeu!': 'valeu!',
    // O jeito de chamar, a risada e o emoji são da conversa, não do pedido.
    'eai mano blz? gastei 30 no mercado kkk': 'gastei 30 no mercado',
    'fala mano, uber 25': 'uber 25',
    'salve! quanto posso gastar?': 'quanto posso gastar?',
    'gastei 30 no mercado 😂': 'gastei 30 no mercado',
    'ifood 40 😅😅': 'ifood 40',
    'uber 25 kkkkk valeu': 'uber 25',
    'mercado 30 hahaha': 'mercado 30',
    // "rs" também é como se escreve "reais", e "fala" pode ser o pedido.
    'paguei 50 rs': 'paguei 50 rs',
    'fala mais formal': 'fala mais formal',
    'fala com o Carlos': 'fala com o Carlos',
    'eai mano blz?': 'eai mano blz?',
    kkk: 'kkk',
  }).forEach(([text, rest]) => assert.equal(withoutCourtesy(text), rest, text));
  assert.match(smallTalkReply('eai mano blz?', { name: 'Ana' }), /^Oi, Ana! 👋 Tudo certo por aqui\./);
  assert.match(thanksReply('muito obrigada!'), /Por nada/);
  assert.equal(thanksReply('gastei 30 no top'), null);
  assert.match(smallTalkReply('e aí, beleza?'), /Oi!/);
  assert.match(smallTalkReply('sim'), /nenhuma pergunta em aberto/);
  assert.match(smallTalkReply('deixa pra lá'), /Tudo bem![^]*envie \*desfazer\*/);
  assert.equal(smallTalkReply('uber 20'), null);
});

test('a ajuda responde um assunto por vez e só mostra o que está ligado', () => {
  const siteUrl = 'https://site.example/';
  const all = createHelp({ features: { cards: true, friends: true, sharedGoals: true, splits: true, webPanel: true }, seeMore: () => `🌐 Site:\n${siteUrl}` });
  const none = createHelp({});

  assert.match(all('oi'), /envie \*criar conta\*\. Leva uns segundos e não tem senha/);
  assert.doesNotMatch(all('oi'), /tag|123456/);
  assert.match(all('oi', { hasAccount: true }), /Oi! 👋/);
  assert.doesNotMatch(all('ajuda', { hasAccount: true }), /criar conta/);
  TOPICS.forEach(({ name }) => {
    assert.match(all(`ajuda ${name}`), /^\S+ \*.+\*\n\n• /, name);
    assert.match(all('ajuda'), new RegExp(name));
  });
  assert.match(all('ajuda com metas'), /convidar Carlos para a meta viagem/);
  assert.doesNotMatch(none('ajuda com metas'), /convidar/);
  assert.match(all('ajuda amigos'), /dividir 150 com Carlos/);
  assert.doesNotMatch(none('ajuda amigos'), /dividir 150/);
  // "Conta", no singular, é a conta da pessoa. "Contas" são as contas a pagar.
  ['ajuda conta', 'ajuda com minha conta', 'ajuda com a conta', 'ajuda login'].forEach((text) => assert.match(all(text), /^👤 \*Sua conta\*/, text));
  ['ajuda contas', 'ajuda com as contas', 'ajuda conta fixa', 'ajuda contas a pagar', 'ajuda boletos'].forEach((text) => assert.match(all(text), /^🧾 \*Contas e assinaturas\*/, text));
  assert.equal(all('me ajude a economizar'), null);
  assert.equal(all('gastei 30 no mercado'), null);

  Object.entries({
    'como faço pra registrar um gasto?': 'ajuda gastos',
    'como adiciono meu cartão?': 'ajuda cartão',
    'como conecto meu banco?': 'ajuda banco',
    'como crio uma meta?': 'ajuda guardar',
    'como divido uma conta com um amigo?': 'ajuda amigos',
    'como mudo a categoria de um gasto?': 'ajuda categorias',
    'o que você faz?': 'ajuda',
    'como funciona?': 'ajuda',
  }).forEach(([text, command]) => assert.equal(everydayCommand(text), command, text));
});

test('o glossário explica o termo e não atende o que é outra coisa', () => {
  Object.entries({
    'o que é cdb?': 'CDB',
    'cdb ou tesouro selic?': 'CDB ou Tesouro?',
    'diferença entre lci e cdb': 'CDB ou LCI?',
    'vale a pena investir em ações?': 'Ações',
    'é seguro investir no nubank?': 'FGC',
    'é seguro investir em ações?': 'Ações',
    'qual o melhor cdb?': 'CDB',
    'devo comprar bitcoin?': 'Criptomoedas',
    'regra 50 30 20': 'Regra 50-30-20',
    'como sair das dívidas?': 'Como sair das dívidas',
    'não vou conseguir pagar a fatura toda, o que faço?': 'Quando a fatura não cabe no mês',
    'devo pagar só o mínimo da fatura?': 'Quando a fatura não cabe no mês',
    'vale a pena parcelar a fatura de 900 em 3x?': 'Quando a fatura não cabe no mês',
    'quitar a dívida ou investir?': 'Quitar a dívida ou investir?',
    'parcelar ou à vista?': 'Parcelar ou pagar à vista?',
    'comprei ações': null,
    'gastei 50 em ações': null,
    'quero investir em day trade': null,
    'como investir': null,
    'o que é amor?': null,
    'mercado ou padaria': null,
  }).forEach(([text, expected]) => assert.equal(title(glossaryReply(plainWords(text))), expected, text));
  assert.equal(glossaryReply('reserva de emergencia', { alone: false }), null, 'sozinha, pode ser a resposta de outra pergunta');
  // Taxa muda todo mês: as explicações não podem prometer rendimento.
  TERMS.forEach(({ lines, title: name }) => assert.doesNotMatch(lines.join(' '), /\b(?:rende|rendendo|garante) (?:uns |cerca de )?\d+(?:,\d+)?%(?! do CDI)/, name));
});

test('"o Carlos me deve algo?" mostra as cobranças; com valor, segue para a cobrança', () => {
  for (const text of ['o Carlos me deve algo?', 'o Carlos e a Bia me devem alguma coisa?', 'quanto o Carlos me deve?', 'a Bia ainda me deve?', 'quem me deve']) {
    assert.equal(everydayCommand(text), 'cobranças', text);
  }

  for (const text of ['Carlos me deve 150', 'Carlos me deve', 'Carlos me deve 50 do almoço']) {
    assert.equal(everydayCommand(text), null, text);
  }
});
