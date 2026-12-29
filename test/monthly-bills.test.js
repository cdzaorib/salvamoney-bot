'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { plainAmounts } = require('../src/bot/amount-text');
const { parseMonthlyBills } = require('../src/bot/monthly-bills');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

const { ana } = USERS;

function read(text) {
  const parsed = parseMonthlyBills(plainAmounts(text));

  return parsed && { [parsed.kind]: parsed.bills.map(({ dia, nome, valor }) => [nome, valor, dia]) };
}

function chatWith(data = {}) {
  return createHarness({ seed: baseSeed({ 111111: { perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 4000 }, ...data } }) });
}

const fixed = (chat) => Object.values(chat.userValue(ana, 'fixos') || {}).map(({ cat, desc, dia, value }) => [desc, value, dia, cat]);
const expenses = (chat) => Object.values(chat.userValue(ana, 'gastos/2026_8') || {});

test('lê contas do mês do jeito que cada pessoa fala', () => {
  Object.entries({
    '1200 de aluguel todo dia 10': ['Aluguel', 1200, 10],
    'a luz vem uns 120 por mês': ['Luz', 120, null],
    'adicionar conta de luz de 120 dia 15': ['Luz', 120, 15],
    'aluguel 1200 todo mês': ['Aluguel', 1200, null],
    'aluguel de R$ 1.200,50 todo dia 05': ['Aluguel', 1200.5, 5],
    'aluguel vence dia 10': ['Aluguel', null, 10],
    'aluguel: 1200, todo dia 10': ['Aluguel', 1200, 10],
    'assinei a netflix por 55,90 por mês': ['Netflix', 55.9, null],
    'boleto 300 todo dia 20': ['Boleto', 300, 20],
    'conta fixa internet 99 dia 10': ['Internet', 99, 10],
    'dia 10 tenho que pagar 300 de luz': ['Luz', 300, 10],
    'dou 200 para minha mãe todo mês': ['Mãe', 200, null],
    'escola das crianças mil e quinhentos reais todo dia 10': ['Escola das crianças', 1500, 10],
    'financiamento do carro 900 por mês até 2028': ['Financiamento do carro', 900, null],
    'fixo netflix 55,90': ['Netflix', 55.9, null],
    'gasto fixo faxina': ['Faxina', null, null],
    'internet e telefone 150 todo mês': ['Internet e telefone', 150, null],
    'meu aluguel é 1200 e vence dia 10': ['Aluguel', 1200, 10],
    'minha internet custa 99': ['Internet', 99, null],
    'pago 1200 de aluguel': ['Aluguel', 1200, null],
    'plano de saúde 350 mensais': ['Plano de saúde', 350, null],
    'tenho uma conta de 120 de luz todo mês': ['Luz', 120, null],
    'todo dia 10 pago 99 de internet': ['Internet', 99, 10],
    'tô pagando 900 do carro todo mês': ['Carro', 900, null],
  }).forEach(([text, bill]) => assert.deepEqual(read(text), { conta: [bill] }, text));
});

test('lê várias contas na mesma mensagem', () => {
  Object.entries({
    'aluguel 1200, luz 150 e internet 99 todo mês': [['Aluguel', 1200, null], ['Luz', 150, null], ['Internet', 99, null]],
    'contas fixas:\naluguel 1200 dia 10\nluz 150 dia 15': [['Aluguel', 1200, 10], ['Luz', 150, 15]],
    'minhas contas são aluguel 1200, água e luz 150': [['Aluguel', 1200, null], ['Água e luz', 150, null]],
    'netflix 55,90 e spotify 21,90 todo mês': [['Netflix', 55.9, null], ['Spotify', 21.9, null]],
    'pago 1200 de aluguel e 99 de internet': [['Aluguel', 1200, null], ['Internet', 99, null]],
  }).forEach(([text, bills]) => assert.deepEqual(read(text), { conta: bills }, text));
});

test('gasto do dia a dia não vira conta com vencimento', () => {
  assert.deepEqual(read('gasto uns 800 de mercado por mês'), { habito: [['Mercado', 800, null]] });
  assert.deepEqual(read('uber 200 por mês'), { habito: [['Uber', 200, null]] });
  assert.deepEqual(read('faxineira 150 por semana'), { ritmo: [['Faxineira', 150, null]] });
  assert.deepEqual(read('todo dia gasto 20 com café'), { ritmo: [['Café', 20, null]] });
});

test('outros assuntos com valor e mês não são contas', () => {
  for (const text of [
    'aluguel 1200', 'aluguel 1200 dia 10', 'paguei 1200 de aluguel', 'gastei 50 por dia na viagem', 'financiamento 48x de 900',
    'recebo 3000 todo dia 5', 'recebo 800 de aluguel todo mês', 'salário 3000 todo dia 5', 'minha mesada é 100 por mês', 'vale refeição 600 por mês', 'agora tiro 3500, cai dia 5',
    'guardar 500 por mês', 'bora separar 500 todo mês', 'investir 300 todo mês', 'simular investimento 500 por mês', 'minha meta é 500 por mês',
    'quero gastar menos de 500 por mês', 'limite de 300 por mês com lazer', 'orçamento de 2000 por mês', 'despesas essenciais 2500', 'despesa anual IPVA 1800 em janeiro',
    'meu cartão vence dia 10', 'nubank vence dia 10', 'minha fatura vence dia 12', 'configurar relatório semanal domingo 20h', 'resumo mensal', 'contas do mês', 'gastos fixos', 'apagar fixo internet',
    'tenho que pagar 300 para o João', 'tenho internet', 'vou pagar a luz', 'quanto pago de aluguel por mês?', 'posso pagar 300 por mês?', 'não pago mais academia', 'a luz vem muito cara todo mês',
    'se eu pingar 200 por mês durante um ano?',
  ]) {
    assert.equal(read(text), null, text);
  }
});

test('sem o dia, o bot pergunta e a resposta cadastra a conta', async () => {
  const chat = chatWith();

  assert.match(await chat.say(ana, 'aluguel 1200 todo mês'), /^Que dia vence \*Aluguel\*, R\$ 1\.200\?/);
  assert.deepEqual(fixed(chat), []);
  assert.match(await chat.say(ana, 'não sei'), /Pode ser aproximado, como \*10\*/);
  assert.match(await chat.say(ana, 'acho que dia 28'), /Gasto fixo cadastrado![^]*Aluguel[^]*Dia: 28/);
  assert.deepEqual(fixed(chat), [['Aluguel', 1200, 28, 'Moradia']]);
  assert.equal(expenses(chat).length, 0, 'cadastrar não é gastar');
  assert.match(await chat.say(ana, 'quanto posso gastar?'), /28\/09 · Aluguel · R\$ 1\.200,00/);
});

test('sem o valor, pergunta o valor; desistir não grava nada', async () => {
  const chat = chatWith();

  assert.equal(await chat.say(ana, 'luz vence dia 15'), 'Quanto é *Luz* por mês?');
  assert.match(await chat.say(ana, 'uns 130'), /Luz\* — R\$ 130,00/);
  assert.match(await chat.say(ana, 'gasto fixo faxina'), /Quanto é \*Faxina\*/);
  assert.match(await chat.say(ana, '200'), /E \*Faxina\*, R\$ 200: que dia vence\?/);
  assert.equal(await chat.say(ana, 'não'), 'Tudo bem, não cadastrei nada.');
  assert.deepEqual(fixed(chat), [['Luz', 130, 15, 'Moradia']]);
});

test('uma lista pergunta só o que falta e grava tudo no fim', async () => {
  const chat = chatWith();

  assert.match(await chat.say(ana, 'aluguel 1200 dia 10, luz 150 e netflix 55,90 todo mês'), /^Que dia vence \*Luz\*, R\$ 150\?/);
  assert.match(await chat.say(ana, 'todo dia 15'), /^E \*Netflix\*, R\$ 55,90: que dia vence\?/);
  assert.deepEqual(fixed(chat), []);

  const answer = await chat.say(ana, 'último dia do mês');

  assert.match(answer, /\*3 contas cadastradas\*[^]*Total: R\$ 1\.405,90 por mês/);
  assert.deepEqual(fixed(chat), [['Aluguel', 1200, 10, 'Moradia'], ['Luz', 150, 15, 'Moradia'], ['Netflix', 55.9, 31, 'Lazer']]);
});

test('com tudo na frase, mostra a prévia e espera o SIM', async () => {
  const chat = chatWith();

  assert.match(await chat.say(ana, 'pago 99 de internet todo dia 10'), /Quer que eu cadastre \*Internet\*, R\$ 99 todo dia 10\? Responda \*SIM\*/);
  assert.deepEqual(fixed(chat), []);
  assert.match(await chat.say(ana, 'sim'), /Gasto fixo cadastrado/);
  assert.match(await chat.say(ana, 'financiamento do carro 900 todo dia 12 até 2028'), /R\$ 900 todo dia 12\?/);
  assert.match(await chat.say(ana, 'sim'), /Quando terminar de pagar, envie \*apagar fixo financiamento do carro\*/);
  assert.equal(expenses(chat).length, 0);
});

test('cadastrar de novo com o mesmo nome corrige a conta em vez de somar duas', async () => {
  const chat = chatWith({ fixos: { f1: { cat: 'Casa', desc: 'aluguel', dia: 10, value: 1200 } } });

  await chat.say(ana, 'gasto fixo Aluguel 1300 dia 8');
  assert.deepEqual(fixed(chat), [['Aluguel', 1300, 8, 'Casa']], 'a categoria escolhida pela pessoa continua');
  assert.match(await chat.say(ana, 'gasto fixo aluguel 1400 dia 8'), /Gasto fixo atualizado![^]*Antes era R\$ 1\.300,00, dia 8\./);
  await chat.say(ana, 'gasto fixo aluguel da loja 900 dia 8');
  assert.equal(fixed(chat).length, 2, 'outro nome é outra conta');
});

test('hábito do mês sugere um aviso, e só cria depois do SIM', async () => {
  const chat = chatWith();

  assert.match(await chat.say(ana, 'gasto uns 800 de mercado por mês'), /conto cada gasto quando ele acontece\.\nQuer um aviso se passar disso no mês com \*Alimentação\*\?/);
  assert.equal(expenses(chat).length, 0);
  assert.equal(chat.userValue(ana, 'alertas'), undefined);
  assert.match(await chat.say(ana, 'sim'), /^Alerta criado/);
  assert.match(await chat.say(ana, 'gasto 100 com cabelo por mês'), /Vá anotando assim: \*cabelo 50\*/);
  assert.match(await chat.say(ana, 'faxineira 150 por semana'), /R\$ 150 por semana dá uns R\$ 650 por mês/);
  assert.match(await chat.say(ana, 'almoço 25 por dia'), /dá até R\$ 750 por mês/);
  assert.equal(expenses(chat).length, 0);
});

test('"pago", "assinei" e "já pago" não entram no nome do gasto', async () => {
  const chat = chatWith();

  for (const text of ['pago 50 no almoço', 'assinei netflix 55,90', 'aluguel 1200 já pago']) {
    assert.match(await chat.say(ana, text), /✅ (?:Anot|Pronto, anot)/, text);
  }

  assert.deepEqual(expenses(chat).map(({ desc, value }) => [desc, value]), [['almoço', 50], ['netflix', 55.9], ['aluguel', 1200]]);
});
