'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');
const { chatWith } = require('./helpers/finance-chat');

const { ana, carlos } = USERS;
const RENT = { cat: 'Moradia', desc: 'aluguel', dia: 28, value: 900 };
const BOLETO = { cat: 'Outros', criadoEm: '2026-10-19T12:00:00.000Z', desc: 'Boleto', valor: 300, vencimento: '2026-10-28' };
const IPVA = { criadoEm: '2026-03-01T12:00:00.000Z', dia: 10, mes: 1, nome: 'IPVA', valor: 1800 };

test('"na verdade é 350" refaz a última pergunta, e o gasto anterior fica como estava', async () => {
  const chat = chatWith();

  await chat.say('mercado 50');
  assert.match(await chat.say('posso comprar um tênis de 300?'), /Depois de gastar R\$ 300/);
  assert.match(await chat.say('na verdade é 350'), /Depois de gastar R\$ 350/);
  assert.match(await chat.say('errei'), /Qual é o valor certo\?/);
  assert.match(await chat.say('400'), /Depois de gastar R\$ 400/);
  assert.deepEqual(chat.spent(), ['mercado 50 Alimentação']);
});

test('a mesma correção repetida nunca prende a conversa', async () => {
  const chat = chatWith();

  assert.match(await chat.talk('o aluguel é 950', 'na verdade é 900', 'na verdade é 880'), /Que dia vence \*Aluguel\*, R\$ 880\?/);
  assert.match(await chat.say('28'), /aluguel/i);
  assert.deepEqual(chat.list('fixos').map(({ desc, dia, value }) => [desc.toLowerCase(), dia, value]), [['aluguel', 28, 880]]);

  const other = chatWith();

  assert.match(await other.talk('errei, foi 60', 'errei, foi 70', 'errei, foi 70'), /Qual gasto você quer corrigir\?[^]*mudar uber para 70/);
  assert.deepEqual(other.spent(), []);
});

test('mudar uma conta pelo nome muda a conta, e não vira gasto novo', async () => {
  const cases = [
    ['mudar aluguel para 950', 'fixos/f1/value', 950, /gasto fixo \*aluguel\* agora é \*R\$ 950\* \(antes, R\$ 900\)/],
    ['o aluguel subiu para 950', 'fixos/f1/value', 950, /gasto fixo \*aluguel\* agora é \*R\$ 950\*/],
    ['agora o aluguel custa 950', 'fixos/f1/value', 950, /gasto fixo \*aluguel\* agora é \*R\$ 950\*/],
    ['errei, o aluguel é 950', 'fixos/f1/value', 950, /gasto fixo \*aluguel\* agora é \*R\$ 950\*/],
    ['alterar o valor do aluguel para 950', 'fixos/f1/value', 950, /gasto fixo \*aluguel\* agora é \*R\$ 950\*/],
    ['chegou o boleto 350', 'contasAvulsas/b1/valor', 350, /conta a pagar \*Boleto\* agora é \*R\$ 350\*[^]*Quando pagar, envie \*paguei boleto 350\*/],
    ['o boleto veio 350', 'contasAvulsas/b1/valor', 350, /conta a pagar \*Boleto\* agora é \*R\$ 350\*/],
    ['o ipva aumentou para 2000', 'despesasAnuais/a1/valor', 2000, /\*IPVA\* agora é \*R\$ 2\.000\*/],
  ];

  for (const [text, path, value, reply] of cases) {
    const chat = chatWith({ contasAvulsas: { b1: BOLETO }, despesasAnuais: { a1: IPVA }, fixos: { f1: RENT } });

    assert.match(await chat.say(text), reply, text);
    assert.equal(chat.userValue(ana, path), value, text);
    assert.deepEqual(chat.spent(), [], text);
  }
});

test('uma conta que o bot ainda não conhece recebe a pergunta do dia, sem virar gasto', async () => {
  for (const [text, reply] of [
    ['meu aluguel é 950', /^Que dia vence \*Aluguel\*, R\$ 950\?/],
    ['o aluguel é 950', /^Que dia vence \*Aluguel\*, R\$ 950\?/],
    ['aluguel subiu para 950', /Não achei \*aluguel\*[^]*Que dia vence \*Aluguel\*, R\$ 950\?/],
    ['mudar boleto para 350', /Não achei \*boleto\*[^]*conta a pagar boleto 350 dia 28/],
    ['corrigir padaria para 60', /Não achei \*padaria\*[^]*Se for um gasto novo, envie \*padaria 60\*/],
  ]) {
    const chat = chatWith();

    assert.match(await chat.say(text), reply, text);
    assert.deepEqual(chat.spent(), [], text);
  }
});

test('orçamento, salário, saldo, meta e limite mudam pelo próprio comando', async () => {
  for (const [text, path, value] of [
    ['mudar orçamento para 2000', 'perfilFinanceiro/orcamentoMensal', 2000],
    ['alterar meu salário para 4500', 'perfilFinanceiro/rendaMensal', 4500],
    ['mudar saldo para 2500', 'saldoInformado/valor', 2500],
    ['mudar minha meta para 400', 'perfilFinanceiro/metaMensal', 400],
  ]) {
    const chat = chatWith();

    await chat.say(text);
    assert.equal(chat.userValue(ana, path), value, text);
    assert.deepEqual(chat.spent(), [], text);
  }
});

test('dois registros com o mesmo nome: o bot pergunta qual mudou', async () => {
  const chat = chatWith({ despesasAnuais: { a1: { ...IPVA, nome: 'Seguro' } }, fixos: { f1: { ...RENT, desc: 'seguro' } } });

  assert.match(await chat.say('mudar seguro para 950'), /Qual deles passa a ser \*R\$ 950\*\?[^]*\*1\*[^]*\*2\*/);
  assert.match(await chat.say('2'), /agora é \*R\$ 950\*/);
  assert.equal(chat.userValue(ana, 'fixos/f1/value'), 900);
  assert.equal(chat.userValue(ana, 'despesasAnuais/a1/valor'), 950);
});

test('"o mercado foi 60", logo depois de "mercado 50": o bot pergunta se é o valor certo ou outra compra', async () => {
  for (const [answer, spent] of [
    ['1', ['mercado 60 Alimentação']],
    ['é o valor certo', ['mercado 60 Alimentação']],
    ['2', ['mercado 50 Alimentação', 'mercado 60 Alimentação']],
    ['outra compra', ['mercado 50 Alimentação', 'mercado 60 Alimentação']],
    ['não', ['mercado 50 Alimentação']],
  ]) {
    const chat = chatWith();

    assert.match(await chat.talk('mercado 50', 'o mercado foi 60'), /Você acabou de anotar \*mercado\*, R\$ 50[^]*\*1\*[^]*\*2\*/, answer);
    await chat.say(answer);
    assert.deepEqual(chat.spent(), spent, answer);
  }

  const chat = chatWith();

  await chat.say('o mercado foi 60');
  assert.deepEqual(chat.spent(), ['mercado 60 Alimentação']);
});

test('o que a pessoa não pagou nem comprou sai dos gastos, ou continua como conta', async () => {
  const chat = chatWith({ contasAvulsas: { b1: BOLETO } });

  assert.match(await chat.say('não paguei o boleto'), /\*Boleto\* continua nas suas contas a pagar: R\$ 300/);
  assert.match(await chat.say('não paguei a academia'), /Não tenho nenhum pagamento de \*academia\* anotado neste mês/);
  assert.match(await chat.say('não comprei o tênis de 300'), /Não tenho nenhum gasto de \*tênis\* anotado/);
  assert.match(await chat.say('não paguei'), /De qual conta você está falando\?/);
  assert.match(await chat.say('não gastei nada hoje'), /Boa! 👏 Então não anoto nada/);
  assert.deepEqual(chat.spent(), []);

  await chat.say('luz 150');
  assert.match(await chat.say('não gastei nada'), /Se foi sobre o gasto \*luz\*, R\$ 150, envie \*desfazer\*/);
  assert.match(await chat.say('não paguei a luz'), /luz — R\$ 150,00/);
  await chat.say('1');
  assert.deepEqual(chat.spent(), []);
});

test('"errei", sem dizer o quê, espera só o valor certo', async () => {
  const chat = chatWith();

  assert.match(await chat.talk('mercado 50', 'errei'), /Anotei o gasto \*mercado\*, R\$ 50\. O que mudou\?/);
  await chat.say('45');
  assert.deepEqual(chat.spent(), ['mercado 45 Alimentação']);

  assert.match(await chat.say('não foi 45'), /responda \*apagar último\*/);
  await chat.say('apagar último');
  assert.deepEqual(chat.spent(), []);
  assert.match(await chatWith().say('errei'), /O que você quer corrigir\?/);
});

test('"errei" depois que o servidor reinicia não vira o nome do gasto', async () => {
  for (const text of ['errei', 'não era isso', 'valor errado', 'ignora isso']) {
    const before = chatWith();

    await before.say('gastei 50');

    // O que o bot lembrava da conversa se perde. Só fica o que está no banco e na sessão.
    const after = chatWith();

    Object.assign(after.sessions, before.sessions);
    assert.match(await after.say(text), /deixei essa pergunta para lá/, text);
    assert.deepEqual(after.spent(), [], text);
  }
});

test('compra parcelada: o valor não muda sozinho, e a segunda frase não cria outra compra', async () => {
  for (const [text, reply] of [
    ['na verdade é 350', /foi parcelado[^]*apagar parcelas tênis[^]*tênis 350 em 3x/],
    ['errei', /Anotei \*tênis\* em 3x[^]*envie \*desfazer\* e conte de novo/],
    ['o tênis foi 350', /\*tênis\*, 3x de R\$ 100[^]*\*1\*[^]*\*2\*/],
    ['não comprei o tênis', /tênis[^]*parcelas/i],
  ]) {
    const chat = chatWith();

    assert.match(await chat.talk('tênis 300 em 3x', text), reply, text);
    assert.deepEqual(chat.spent(), ['tênis (1/3x) 100 Roupas', 'tênis (2/3x) 100 Roupas', 'tênis (3/3x) 100 Roupas'], text);
  }
});

test('a mesma mensagem entregue duas vezes não faz a correção virar uma frase nova', async () => {
  const chat = chatWith();

  await chat.sayAs(ana, 'mercado 50', { messageId: 'repetida' });
  await chat.sayAs(ana, 'mercado 50', { messageId: 'repetida' });
  await chat.say('errei, foi 60');
  assert.deepEqual(chat.spent(), ['mercado 60 Alimentação']);
});

test('"na verdade" antes de uma frase inteira vale como a frase contada de novo', async () => {
  const chat = chatWith();

  await chat.talk('mercado 50', 'tenho 2000 na conta', 'na verdade tenho 2500');
  assert.equal(chat.userValue(ana, 'saldoInformado/valor'), 2500);

  await chat.talk('recebo 3000 todo dia 5', 'errei, recebo 3500 todo dia 6');
  assert.deepEqual([chat.userValue(ana, 'perfilFinanceiro/rendaMensal'), chat.userValue(ana, 'perfilFinanceiro/diaRecebimento')], [3500, 6]);

  await chat.talk('guardei 300', 'na verdade guardei 350');
  assert.deepEqual(chat.list('economias').map(({ valor }) => valor), [350]);

  // O que soma não entra no lugar do último sem a pessoa pedir.
  assert.match(await chat.talk('uber 20', 'na verdade é farmácia 50'), /último registro é o gasto \*uber\*, R\$ 20[^]*\*desfazer\* e depois \*farmácia 50\*/);
  assert.deepEqual(chat.spent(), ['mercado 50 Alimentação', 'uber 20 Transporte']);
});

test('o dia, o cartão e o nome ainda não mudam sozinhos, e o bot diz como refazer', async () => {
  for (const text of ['foi ontem', 'foi no nubank', 'não era mercado, era farmácia', 'na verdade foi 60 ontem', 'errei o nome']) {
    const chat = chatWith();

    assert.match(await chat.talk('mercado 50', text), /ainda não sei mudar sozinho\. Envie \*desfazer\* para tirar o gasto \*mercado\*, R\$ 50/, text);
    assert.deepEqual(chat.spent(), ['mercado 50 Alimentação'], text);
    assert.match(await chatWith().say(text), /Não entendi|Qual gasto você quer corrigir|Não achei/, text);
  }
});

test('a categoria também muda duas vezes seguidas, com a pergunta da regra em aberto', async () => {
  for (const text of ['errei, é transporte', 'na verdade é transporte', 'não, é transporte', 'isso é transporte']) {
    const chat = chatWith();

    await chat.talk('mercado 50', 'isso é lazer', text);
    assert.deepEqual(chat.spent(), ['mercado 50 Transporte'], text);
    assert.match(await chat.say('sim'), /As próximas compras em \*Mercado\* vão para \*Transporte\*/, text);
  }
});

test('"tenho 2500", sem dizer onde, só vira saldo depois do SIM', async () => {
  const chat = chatWith();

  assert.match(await chat.say('tenho 2500'), /\*R\$ 2\.500\* são o que você tem na conta hoje\?/);
  assert.equal(chat.userValue(ana, 'saldoInformado/valor'), 3000);
  await chat.say('sim');
  assert.equal(chat.userValue(ana, 'saldoInformado/valor'), 2500);
});

test('"recebi 600" confirma uma cobrança em que o valor cabe; sem ela, é dinheiro que entrou', async () => {
  const income = /Para esses R\$ 600 contarem no que você pode gastar/;

  assert.match(await chatWith().say('recebi 600'), income);
  assert.match(await chatWith().say('recebi 600 reais'), income);
  assert.match(await chatWith().say('recebi 50'), /Para esses R\$ 50 contarem/);
  assert.match(await chatWith().say('recebi 1'), /cobrança/);

  const chat = chatWith({}, { seed: friendsSeed() });

  await chat.talk('cobrar Carlos 1000', 'sim');
  await chat.sayAs(carlos, 'aceitar cobrança 1');
  assert.match(await chat.say('recebi 600'), /R\$ 600,00[^]*Carlos/);
  await chat.say('não');
  assert.match(await chat.say('recebi 1500'), /Para esses R\$ 1\.500 contarem/);
});
