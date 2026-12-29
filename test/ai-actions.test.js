'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ACTION_INTENTS, QUESTIONS, REQUESTS, actionLines, resolveAction } = require('../src/bot/ai-actions');
const { VALUE_SLOT } = require('../src/bot/command-builder');
const { factsMessage } = require('../src/bot/money-facts');
const { hasMadeUpNumbers } = require('../src/bot/reply-check');

const TODAY = '2026-09-25';

function resolve(action, text, extra = {}) {
  return resolveAction(action, { customCategories: {}, features: {}, said: text, text, today: TODAY, ...extra });
}

test('a lista que a IA lê sai das mesmas tabelas que executam', () => {
  const { questions, requests } = actionLines({ webPanel: true });

  assert.deepEqual([...questions, ...requests].map((line) => line.split(':')[0]), [...Object.keys(QUESTIONS), ...Object.keys(REQUESTS)]);
  assert.ok(!actionLines({}).questions.some((line) => line.startsWith('panel')));
  assert.equal(resolve({ intent: 'panel' }, 'me mostra no computador'), null);
  assert.equal(new Set(ACTION_INTENTS).size, ACTION_INTENTS.length);
});

test('a pergunta vira um comando do bot, com os dados que a pessoa citou', () => {
  const rows = [
    [{ intent: 'can_spend', valor: 300 }, 'rola um tênis de 300?', 'posso gastar 300?'],
    [{ intent: 'can_spend', valor: 300 }, 'rola um tênis?', 'quanto posso gastar?'],
    [{ intent: 'category_spending', categoria: 'alimentacao' }, 'quanto foi embora em alimentação', 'quanto gastei com alimentação esse mês?'],
    [{ categoria: 'games', intent: 'category_spending' }, 'e os games, pesaram?', 'quanto gastei com games esse mês?'],
    [{ intent: 'investments', valor: 2000 }, 'sobrou 2 mil, faço o quê?', 'tenho 2000 para investir'],
    [{ intent: 'simulate_investment', meses: 12, valor: 200 }, 'se eu pingar 200 por mês durante um ano?', 'simular investimento 200 por mês por 12 meses'],
    [{ assunto: 'cartão', intent: 'help' }, 'não saquei a parte do cartão', 'ajuda cartão'],
    [{ assunto: 'criptografia', intent: 'help' }, 'me explica isso', 'ajuda'],
  ];

  rows.forEach(([action, text, command]) => assert.deepEqual(resolve(action, text), { command }, text));
});

test('o pedido que grava sempre espera o SIM ou pergunta o que falta', () => {
  const previews = [
    [{ intent: 'annual_expense', mes: 1, nome: 'IPVA', valor: 1800 }, 'todo janeiro vem o ipva, 1800', 'despesa anual IPVA 1800 em janeiro'],
    [{ categoria: 'Lazer', intent: 'change_category', nome: 'bar' }, 'aquele bar é lazer', 'mover Bar para Lazer'],
    [{ intent: 'change_value', nome: 'uber', valor: 30 }, 'o uber na verdade deu 30', 'mudar Uber para 30'],
    [{ intent: 'create_goal', nome: 'viagem', prazo: '2027-07', valor: 5000 }, 'queria ver o mar, uns 5000', 'criar meta Viagem 5000 até 31/07/2027'],
    [{ dia: 10, intent: 'fixed_expense', nome: 'internet', valor: 99 }, 'a internet é 99, vem dia 10', 'gasto fixo Internet 99 dia 10'],
    [{ intent: 'monthly_goal', valor: 500 }, 'bora separar 500 todo mês', 'guardar 500 por mês'],
    [{ intent: 'saved_money', valor: 300 }, 'pinguei 300 na caixinha', 'guardei 300'],
    [{ intent: 'set_balance', valor: 900 }, 'restam 900 no banco', 'meu saldo é 900'],
    [{ dia: 5, intent: 'set_income', valor: 3500 }, 'agora tiro 3500, cai dia 5', 'recebo 3500 todo dia 5'],
    [{ categoria: 'Lazer', intent: 'spending_limit', valor: 400 }, 'me trava em 400 de lazer', 'me avise quando eu gastar mais de 400 com Lazer'],
  ];

  previews.forEach(([action, text, command]) => {
    const resolved = resolve(action, text);

    assert.equal(resolved.command, command, text);
    assert.match(resolved.message, /Responda \*SIM\* ou \*NÃO\*/, text);
  });

  // Falta só o valor: a resposta da pessoa completa o comando.
  assert.deepEqual(resolve({ intent: 'saved_money' }, 'guardei um dinheirinho'), { message: 'Boa! 👏 Quanto você guardou?', template: `guardei ${VALUE_SLOT}` });
  // Conta do mês: o próprio comando pergunta o valor ou o dia.
  assert.deepEqual(resolve({ dia: 10, intent: 'fixed_expense', nome: 'internet' }, 'a internet vem dia 10'), { command: 'gasto fixo Internet dia 10' });
  assert.deepEqual(resolve({ intent: 'fixed_expense', nome: 'internet', valor: 99 }, 'a internet leva 99'), { command: 'gasto fixo Internet 99' });
  assert.deepEqual(resolve({ intent: 'fixed_expense', valor: 99 }, 'toda vez vão 99 embora'), { message: 'Qual é a conta? Exemplo: *gasto fixo internet 99 dia 10*.' });
  // Falta mais: um exemplo com o que já se sabe.
  assert.deepEqual(resolve({ intent: 'annual_expense', nome: 'IPVA' }, 'tem o ipva'), {
    message: 'Em que mês você paga, e quanto? Exemplo: *despesa anual IPVA 1800 em janeiro*.',
  });
  assert.match(resolve({ categoria: 'games', intent: 'spending_limit', valor: 100 }, 'me segura nos games, 100').message, /Não conheço a categoria \*games\*/);
  // Apagar roda na hora porque o comando só lista e pergunta. "Último" apagaria direto, então fica de fora.
  assert.deepEqual(resolve({ intent: 'delete_expense', nome: 'uber' }, 'o uber não fui eu'), { command: 'apagar Uber' });
  assert.match(resolve({ intent: 'delete_expense', nome: 'último' }, 'tira o último').message, /Qual gasto\?/);
});

test('o que a pessoa não disse não entra no comando', () => {
  assert.equal(resolve({ intent: 'saved_money', valor: 500 }, 'guardei um dinheirinho').template, `guardei ${VALUE_SLOT}`);
  assert.equal(resolve({ intent: 'saved_money', nome: 'Paris', valor: 100 }, 'guardei 100').command, 'guardei 100');
  assert.equal(resolve({ intent: 'saved_money', nome: 'PESSOA_1', valor: 100 }, 'guardei 100 com PESSOA_1').command, 'guardei 100');
  assert.match(resolve({ intent: 'change_value', nome: 'padaria', valor: 30 }, 'aquele lá foi 30').message, /Qual gasto/);
  assert.equal(resolve({ intent: 'create_goal', nome: 'viagem', prazo: '2020-01', valor: 5000 }, 'viajar com 5000').command, 'criar meta Viagem 5000');
  assert.equal(resolve({ intent: 'monthly_goal', valor: 99999999 }, 'guardar 99999999'), null);
  // O valor pode ter vindo na mensagem anterior.
  assert.equal(resolve({ intent: 'can_spend', valor: 300 }, 'e no mês que vem?', { said: 'cabe um tênis de 300?\ne no mês que vem?' }).command, 'posso gastar 300?');
});

test('o valor que a IA manda só vale se a pessoa escreveu esse número', () => {
  // Ela disse 5 mil: 7000 é descartado, e a própria meta pergunta o valor.
  assert.equal(resolve({ intent: 'create_goal', nome: 'viagem', valor: 7000 }, 'quero juntar 5 mil pra viagem').command, 'criar meta Viagem');
  assert.equal(resolve({ intent: 'create_goal', nome: 'viagem', valor: 5000 }, 'quero juntar cinco mil pra viagem').command, 'criar meta Viagem 5000');
  assert.equal(resolve({ intent: 'monthly_goal', valor: 800 }, 'quero guardar 500 por mês').command, 'quanto devo guardar?');
  assert.equal(resolve({ intent: 'saved_money', valor: 250 }, 'guardei 200 hoje').template, `guardei ${VALUE_SLOT}`);
  assert.equal(resolve({ intent: 'can_spend', valor: 900 }, 'cabe um tênis de 300?').command, 'quanto posso gastar?');
  // Valor conferido por outro caminho (a calculadora do servidor) vale sem estar na frase.
  assert.match(resolveAction({ intent: 'monthly_goal', valor: 450 }, { checkedValue: true, said: 'dez por cento do que eu ganho', text: 'dez por cento do que eu ganho', today: TODAY }).message, /guardar R\$ 450 por mês/);
});

test('a resposta da IA só pode citar números que existem', () => {
  const data = {
    assinaturas: { porMes: 90, quantidade: 3 }, ateOSalario: { livre: 620, porDia: 31 }, gastoMedio: { maiores: [{ categoria: 'Lazer', porMes: 380 }], porMes: 2400 },
    guardarPorMes: { bom: 150, excelente: 450, muitoBom: 300 }, mes: { percentualOrcamento: 72 },
  };
  const rows = [
    [false, 'Você tem R$ 620 livres, uns 31 por dia.'],
    [false, 'Guardando R$ 300 por mês, em 6 meses você junta R$ 1.800 e em 2 anos 7,2 mil reais.'],
    [false, 'Lazer leva R$ 380 e você já usou 72% do orçamento.'],
    [false, 'Reserve de 3 a 6 meses de gastos até o dia 5 de 2027.'],
    [false, 'Para um gasto de R$ 1.000, espere o salário.', 'cabe 1000 num celular?'],
    [true, 'Você pode gastar R$ 1.000.'],
    [true, 'Tente gastar 50 por dia.'],
    [true, 'Você gasta 45% da renda com lazer.'],
    // 72 é a porcentagem do orçamento e 3 é a quantidade de assinaturas: nenhum dos dois é dinheiro.
    [true, 'Faltam R$ 72 para fechar o mês.'],
    [true, 'Você paga R$ 3 de assinaturas.'],
    // Sem falar em ano, 12 vezes o valor não aparece do nada.
    [true, 'Você gasta R$ 4.560 com lazer.'],
    [false, 'Em um ano, o lazer leva R$ 4.560.'],
    [true, 'O Tesouro Selic rende 14% ao ano.'],
    [false, 'Se o CDB paga 12% ao ano, compare com a dívida.', 'um cdb de 12% ao ano é bom?'],
  ];

  rows.forEach(([madeUp, reply, said]) => assert.equal(hasMadeUpNumbers(reply, { data, said }), madeUp, reply));

  // Conselho geral, sem os dados da pessoa: a regra comum passa, a taxa de rendimento não.
  assert.equal(hasMadeUpNumbers('Uma regra comum é guardar 20% da renda.'), false);
  assert.equal(hasMadeUpNumbers('Hoje a Selic está em 14,25%.'), true);
  assert.equal(hasMadeUpNumbers('Guarde R$ 500 por mês.'), true);
});

test('sem resposta da IA, a pessoa recebe os números dela', () => {
  const message = factsMessage({
    ateOSalario: { livre: 620 }, gastoMedio: { porMes: 2400, sobraPorMes: 1600 }, guardarPorMes: { bom: 150, excelente: 450, muitoBom: 300 }, paraRevisar: 2,
  });

  assert.match(message, /Livre até o próximo salário: \*R\$ 620\*[^]*R\$ 2\.400 por mês, e sobram uns R\$ 1\.600[^]*R\$ 150 é bom, R\$ 300 é muito bom e R\$ 450 é excelente[^]*2 compras ou contas em \*revisar\*/);
  assert.match(factsMessage({ ateOSalario: { livre: -80 } }), /faltam \*R\$ 80\*/);
  assert.match(factsMessage({}), /\*recebo 3000 todo dia 5\*/);
});
