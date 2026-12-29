'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { saidAmounts } = require('../src/bot/amount-text');
const { USERS } = require('./helpers/assistant-harness');
const { chatWith } = require('./helpers/finance-chat');

const { ana } = USERS;

test('o cifrão vira "reais" na conversa, sem mexer no resto da frase', () => {
  for (const [typed, read] of [
    ['mercado R$ 50', 'mercado 50 reais'],
    ['mercado r$50', 'mercado 50 reais'],
    ['mercado RS 50', 'mercado 50 reais'],
    ['mercado $ 50,90', 'mercado 50,90 reais'],
    ['mercado BR$ 50', 'mercado 50 reais'],
    ['mercado 50 R$', 'mercado 50 reais'],
    ['mercado R$ 50 reais', 'mercado 50 reais'],
    ['mercado - R$ 50', 'mercado - 50 reais'],
    ['tênis 42 R$ 300', 'tênis 42 300 reais'],
    ['salário R$ 3 mil', 'salário 3000 reais'],
    ['netflix R$ 55,90/mês', 'netflix 55,90 reais por mês'],
    ['netflix 55,90/mês', 'netflix 55,90 por mês'],
    ['steam US$ 20', 'steam US$ 20'],
    ['mercado 50', 'mercado 50'],
    ['uber dia 20/10', 'uber dia 20/10'],
    ['data;valor\n01/10/2026;R$ 50,00', 'data;valor\n01/10/2026;R$ 50,00'],
  ]) {
    assert.equal(saidAmounts(typed), read, typed);
  }
});

test('escrever "R$" não muda o que o bot entende', async () => {
  const today = { data: '2026-10-19', em: '2026-10-19T11:00:00.000Z', valor: 3000 };

  for (const [plain, money] of [
    ['mercado 50', 'mercado R$ 50'],
    ['50 no uber', 'R$ 50 no uber'],
    ['gastei 50 no mercado e 20 no uber', 'gastei R$ 50 no mercado e R$ 20 no uber'],
    ['comprei um tênis de 300 em 3x', 'comprei um tênis de R$ 300 em 3x'],
    ['tv em 10x de 199,90', 'tv em 10x de R$ 199,90'],
    ['recebi 500', 'recebi R$ 500'],
    ['meu salário é 5000', 'meu salário é R$ 5.000'],
    ['guardei 200', 'guardei R$ 200'],
    ['tenho 2500 na conta', 'tenho R$ 2.500 na conta'],
    ['posso gastar 100?', 'posso gastar R$ 100?'],
    ['gasto fixo aluguel 900 dia 28', 'gasto fixo aluguel R$ 900 dia 28'],
    ['boleto 300 para dia 28', 'boleto R$ 300 para dia 28'],
    ['criar meta viagem 3000 até dezembro de 2027', 'criar meta viagem R$ 3.000 até dezembro de 2027'],
    ['despesa anual IPVA 1800 em janeiro', 'despesa anual IPVA R$ 1.800 em janeiro'],
    ['minha fatura do nubank veio 800', 'minha fatura do nubank veio R$ 800'],
    ['limite de 500 no mercado', 'limite de R$ 500 no mercado'],
    ['tenho 1000 para investir', 'tenho R$ 1.000 para investir'],
    ['não gastei 50 no mercado', 'não gastei R$ 50 no mercado'],
    ['simular economia 4000 gastos 3500', 'simular economia R$ 4.000 gastos R$ 3.500'],
    ['simular economia gastos 2000', 'simular economia gastos R$ 2.000'],
    ['salário líquido 2026 3000 dependentes 1', 'salário líquido 2026 R$ 3.000 dependentes 1'],
    ['quanto posso gastar saldo 1000 extras 150 guardando 200', 'quanto posso gastar saldo R$ 1.000 extras R$ 150 guardando R$ 200'],
    ['simular compra 1500 em 10x', 'simular compra R$ 1.500 em 10x'],
    ['simular guardar 500 por mês por 2 anos', 'simular guardar R$ 500 por mês por 2 anos'],
  ]) {
    const [one, other] = [chatWith({ saldoInformado: today }), chatWith({ saldoInformado: today })];

    // A inicial de um nome pode mudar, porque o pedido chega por outro caminho.
    assert.equal((await other.say(money)).toLowerCase(), (await one.say(plain)).toLowerCase(), money);
    assert.deepEqual(other.spent(), one.spent(), money);
  }
});

test('o ponto de milhar vale em todo pedido', async () => {
  const chat = chatWith();

  await chat.talk('aluguel 1.200', 'gasto fixo condomínio 1.450 dia 10', 'parcelei 1.200 TV em 12x');
  assert.deepEqual(chat.spent().slice(0, 2), ['aluguel 1200 Moradia', 'TV (1/12x) 100 Outros']);
  assert.deepEqual(chat.list('fixos').map(({ desc, value }) => [desc.toLowerCase(), value]), [['condomínio', 1450]]);
  assert.match(await chat.say('apagar aluguel 1.200'), /1\. aluguel — R\$ 1\.200,00/);
  await chat.say('1');
  assert.equal(chat.spent().some((item) => item.startsWith('aluguel')), false);
});

test('um valor sozinho é perguntado, e a resposta diz se foi gasto, renda ou economia', async () => {
  for (const text of ['R$ 800', '800', '800 reais', '1.200!']) {
    const chat = chatWith();

    assert.match(await chat.say(text), /^R\$ [\d.]+,00 de quê\?[^]*\*mercado\*[^]*\*recebi\*, \*guardei\* ou \*tenho na conta\*/, text);
    assert.deepEqual(chat.spent(), [], text);
  }

  const spent = chatWith();

  await spent.talk('R$ 80', 'mercado');
  assert.deepEqual(spent.spent(), ['mercado 80 Alimentação']);

  const received = chatWith({ saldoInformado: null });

  assert.match(await received.talk('500', 'recebi'), /^💵 Boa!/);

  const saved = chatWith();

  assert.match(await saved.talk('200', 'foi pra poupança'), /Você guardou \*R\$ 200\*/);
  assert.match(await saved.talk('300', 'para a reserva'), /Você guardou \*R\$ 300\*/);
  assert.deepEqual(saved.list('economias').map(({ valor }) => valor), [200, 300]);

  const balance = chatWith();

  await balance.talk('1500', 'tenho na conta');
  assert.equal(balance.userValue(ana, 'saldoInformado/valor'), 1500);
  assert.deepEqual([received.spent(), saved.spent(), balance.spent()], [[], [], []]);
});

test('um número sozinho responde a pergunta que está aberta', async () => {
  const chat = chatWith();

  assert.match(await chat.talk('gastei no mercado', '80'), /\*mercado\* registrado![^]*R\$ 80,00/);
  assert.match(await chat.say('5'), /^(?!.*de quê)/);
  assert.deepEqual(chat.spent(), ['mercado 80 Alimentação']);
});
