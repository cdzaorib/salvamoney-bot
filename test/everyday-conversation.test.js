'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

const { ana } = USERS;
const NOW = new Date('2026-12-22T15:00:00.000Z');

function spent(date, desc, value, cat = 'Outros') {
  return { cat, createdAt: `${date}T15:00:00.000Z`, date, desc, user: ana.tag, value };
}

function harness(user = {}, options = {}) {
  return createHarness({ features: ALL_FEATURES, now: NOW, seed: baseSeed({ [ana.tag]: user }), ...options });
}

function expenses({ userValue }, month = '2026_11') {
  return Object.values(userValue(ana, `gastos/${month}`) || {}).filter(Boolean);
}

test('vários gastos em uma mensagem viram um registro para cada um', async () => {
  const chat = harness({ cartoes: { c1: { apelido: 'Nubank', ativo: true, diaFechamento: 3, diaVencimento: 10 } } });
  const reply = await chat.say(ana, 'mercado 50, uber 20 no nubank e farmácia 35,90');

  assert.match(reply, /Anotei 3 gastos/);
  assert.match(reply, /• uber · R\$ 20,00 · Transporte · 💳 Nubank/);
  assert.match(reply, /Total: R\$ 105,90/);
  assert.deepEqual(expenses(chat).map(({ cartaoId, desc, value }) => [desc, value, cartaoId].filter(Boolean)), [['mercado', 50], ['uber', 20, 'c1'], ['farmácia', 35.9]]);
  assert.match(await chat.say(ana, Array(16).fill('uber 10').join('\n')), /até 15 gastos/);
  assert.equal(expenses(chat).length, 3);
});

test('mensagem repetida pelo WhatsApp não duplica a lista de gastos', async () => {
  const chat = harness();

  await chat.say(ana, 'mercado 50 e uber 20', { messageId: 'WAMID-1' });
  await chat.say(ana, 'mercado 50 e uber 20', { messageId: 'WAMID-1' });
  assert.equal(expenses(chat).length, 2);
});

test('gasto pela metade vira uma pergunta curta', async () => {
  const chat = harness({ fixos: { f1: { cat: 'Moradia', desc: 'Luz', dia: 10, value: 120 } } });

  assert.match(await chat.say(ana, 'gastei 50'), /R\$ 50,00 com o quê\?/);
  assert.match(await chat.say(ana, 'no mercado'), /✅ [^*\n]*\*mercado\*/);
  assert.match(await chat.say(ana, 'ontem paguei a internet'), /Quanto foi \*internet\*\?/);
  assert.match(await chat.say(ana, '99,90'), /R\$ 99,90[^]*21\/12\/2026/);
  assert.match(await chat.say(ana, 'paguei a luz'), /Se foi R\$ 120,00, como no gasto fixo, responda \*sim\*/);
  assert.match(await chat.say(ana, 'sim'), /✅ [^*\n]*\*luz\*[^]*R\$ 120,00/);
  assert.match(await chat.say(ana, 'comprei pão'), /Quanto foi \*pão\*/);
  assert.match(await chat.say(ana, 'não'), /não anotei nada/);
  assert.match(await chat.say(ana, 'gastei 80'), /com o quê/);
  assert.match(await chat.say(ana, 'resumo do mês'), /Resumo de dezembro/, 'outro pedido no lugar da resposta não vira nome de gasto');
  assert.deepEqual(expenses(chat).map(({ desc, value }) => [desc, value]), [['mercado', 50], ['internet', 99.9], ['luz', 120]]);
});

test('gasto de ontem no dia 1º entra no mês passado', async () => {
  const chat = harness({}, { now: new Date('2026-12-01T15:00:00.000Z') });

  assert.match(await chat.say(ana, 'ontem gastei 40 no cinema'), /30\/11\/2026/);
  assert.equal(expenses(chat, '2026_10').length, 1);
  assert.equal(expenses(chat).length, 0);
  assert.match(await chat.say(ana, 'apagar último'), /cinema/);
  assert.equal(expenses(chat, '2026_10').length, 0);
});

test('"apagar último" apaga o que acabou de ser anotado, mesmo em outro mês, e deixa o que veio do banco', async () => {
  const imported = { ...spent('2026-12-22', 'padaria', 12), bancoId: 'b1', createdAt: '2026-12-22T15:00:30.000Z', origem: 'banco' };
  const chat = harness({ gastos: { '2026_11': { a: spent('2026-12-20', 'dentista', 300), b: imported } } });

  await chat.say(ana, 'gastei 200 no mercado em agosto');
  assert.equal(expenses(chat, '2026_7').length, 1);
  assert.match(await chat.say(ana, 'apagar último'), /mercado/);
  assert.equal(expenses(chat, '2026_7').length, 0);
  assert.deepEqual(expenses(chat).map(({ desc }) => desc), ['dentista', 'padaria']);
});

test('conta que chegou só vira gasto depois de a pessoa dizer que pagou', async () => {
  const chat = harness();

  assert.match(await chat.say(ana, 'a conta de luz veio 120'), /já pagou\? Responda \*SIM\*/);
  assert.equal(expenses(chat).length, 0);
  assert.match(await chat.say(ana, 'luz 120 vence dia 10'), /\*Luz\*, R\$ 120 todo dia 10\?/);
  await chat.say(ana, 'sim');
  assert.deepEqual(Object.values(chat.userValue(ana, 'fixos')).map(({ desc, dia, value }) => [desc, value, dia]), [['Luz', 120, 10]]);
  assert.match(await chat.say(ana, 'chegou o boleto da faculdade 900'), /\*Boleto da faculdade\*, R\$ 900: já pagou\?/);
  await chat.say(ana, 'sim');
  assert.deepEqual(expenses(chat).map(({ desc, value }) => [desc, value]), [['boleto da faculdade', 900]]);
});

test('dinheiro que ainda vai chegar não muda a renda nem o saldo', async () => {
  const chat = harness({ perfilFinanceiro: { rendaMensal: 4000 } });

  assert.match(await chat.say(ana, 'recebo 500 semana que vem'), /Esses R\$ 500 ainda vão chegar, então não mudei nada/);
  assert.match(await chat.say(ana, 'recebo 800 dia 20 e 2200 dia 5'), /Some tudo o que entra por mês/);
  assert.equal(chat.userValue(ana, 'perfilFinanceiro/rendaMensal'), 4000);
  await chat.say(ana, 'meu cartão fecha dia 10 e vence dia 17');
  await chat.say(ana, 'tenho 500 no nubank e 300 na carteira');
  assert.equal(chat.userValue(ana, 'saldoInformado/valor'), 800);
});

test('parcelamento usa o cartão citado e "apagar último" desfaz todas as parcelas depois do SIM', async () => {
  const chat = harness({ cartoes: { c1: { apelido: 'Nubank', ativo: true, diaFechamento: 3, diaVencimento: 10 } } });

  assert.match(await chat.say(ana, 'comprei um fone de 300 em 3x no nubank'), /fone\* parcelado no cartão Nubank/);
  assert.deepEqual(expenses(chat).map(({ cartaoId, value }) => [cartaoId, value]), [['c1', 100]]);
  assert.match(await chat.say(ana, 'apagar último'), /\*fone\* foi parcelado em 3x[^]*Apago todas as parcelas\?/);
  assert.equal(expenses(chat).length, 1, 'nada muda antes da confirmação');
  assert.match(await chat.say(ana, 'sim'), /Apaguei as 3 parcelas de \*fone\*/);
  assert.equal(['2026_11', '2027_0', '2027_1'].flatMap((month) => expenses(chat, month)).length, 0);
  assert.match(await chat.say(ana, 'parcelei em 3x'), /valor total e em quantas vezes/);
});

test('"apagar o uber de ontem" não mexe no uber de hoje', async () => {
  const chat = harness({ gastos: { '2026_11': { a: spent('2026-12-21', 'uber', 30), b: spent('2026-12-22', 'uber', 18) } } });
  const reply = await chat.say(ana, 'apagar o uber de ontem');

  assert.match(reply, /1\. uber — R\$ 30,00/);
  assert.doesNotMatch(reply, /18,00/);
  await chat.say(ana, '1');
  assert.deepEqual(expenses(chat).map(({ value }) => value), [18]);
});

test('"cancelar" fora de uma pergunta não apaga nada', async () => {
  const chat = harness({ gastos: { '2026_11': { a: spent('2026-12-22', 'mercado', 80) } } });

  assert.match(await chat.say(ana, 'cancelar'), /Não há nenhuma pergunta em aberto/);
  await chat.say(ana, 'tem algo errado nos meus gastos?');
  await chat.say(ana, 'fui cobrado duas vezes no mercado');
  assert.equal(expenses(chat).length, 1);
});

test('contar o salário nunca vira gasto e já traz a sugestão de quanto guardar', async () => {
  const chat = harness();
  const reply = await chat.say(ana, 'agora tô ganhando 10 mil');

  assert.match(reply, /^Anotado ✅ Sua renda é de \*R\$ 10\.000,00\* por mês\./);
  assert.match(reply, /guardar R\$ 1\.000 é \*bom\*[^]*R\$ 2\.000 é \*muito bom\*[^]*R\$ 3\.000 é \*excelente\*/);
  assert.equal(expenses(chat).length, 0);
  assert.equal(chat.userValue(ana, 'perfilFinanceiro').rendaMensal, 10000);
});

test('quando o bot pergunta quanto a pessoa ganha, a resposta pode ser só o valor', async () => {
  const rows = [
    ['mudar meu salário', '3500', [3500, 5]], ['tive um aumento', 'agora são 3500 todo dia 10', [3500, 10]], ['ganho 200 por dia', 'uns 4000', [4000, 5]],
    ['recebo 800 de aluguel', '3800', [3800, 5]], ['mudar meu salário', 'não', [3000, 5]],
  ];

  for (const [text, answer, expected] of rows) {
    const chat = harness({ perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 3000 } });

    assert.match(await chat.say(ana, text), /Responda só o valor/, text);
    assert.doesNotMatch(await chat.say(ana, answer), /Não entendi/, text);

    const { diaRecebimento, rendaMensal } = chat.userValue(ana, 'perfilFinanceiro');

    assert.deepEqual([rendaMensal, diaRecebimento], expected, text);
    assert.equal(expenses(chat).length, 0, text);
  }

  const chat = harness({ perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 3000 } });

  await chat.say(ana, 'mudar meu salário');
  await chat.say(ana, 'gastei 50 no mercado');
  assert.equal(expenses(chat).length, 1, 'mudar de assunto não vira a resposta');
  assert.match(await chat.say(ana, 'mudar o dia do pagamento para 10'), /^Anotado ✅ Seu dinheiro cai todo dia 10\./);
  assert.equal(chat.userValue(ana, 'perfilFinanceiro/diaRecebimento'), 10);
});

test('pedir para apagar a conta leva à confirmação com a frase exata, e um "sim" solto não apaga', async () => {
  const chat = harness({ gastos: { '2026_11': { a: spent('2026-12-20', 'Uber', 20) } } });

  for (const text of ['apagar minha conta', 'excluir meu cadastro']) {
    assert.match(await chat.say(ana, text), /apaga de forma definitiva[^]*envie exatamente:\nAPAGAR MEUS DADOS 111111/, text);
    await chat.say(ana, 'sim');
    assert.equal(expenses(chat).length, 1, text);
  }
});

test('perguntar o que falta pagar mostra as contas, do jeito que for perguntado', async () => {
  const chat = harness({ fixos: { a: { cat: 'Moradia', desc: 'Luz', dia: 28, value: 120 } } });

  for (const text of ['contas a pagar esse mês', 'tenho que pagar o quê até dia 5?', 'tenho que pagar alguma coisa esse mês?', 'falta pagar o que?', 'o que vence essa semana?']) {
    assert.match(await chat.say(ana, text), /28\/12 · Luz · R\$ 120,00/, text);
  }
});

test('quando o salário cai, o bot lembra da meta antes de a pessoa gastar', async () => {
  const chat = harness({ perfilFinanceiro: { diaRecebimento: 20, metaMensal: 300, rendaMensal: 3000 } });

  assert.match(await chat.say(ana, 'caiu meu salário'), /Separe \*R\$ 300\* para a meta deste mês/);
  await chat.say(ana, 'guardei 300');
  assert.match(await chat.say(ana, 'caiu meu salário'), /A meta deste mês já está guardada/);
  assert.equal(expenses(chat).length, 0);
});

test('"recebi 3000" é dinheiro que entrou, e "recebi 1" continua confirmando a cobrança', async () => {
  const chat = harness();

  assert.match(await chat.say(ana, 'recebi 3000'), /R\$ 3\.000/);
  assert.match(await chat.say(ana, 'recebi 1'), /cobrança/i);
  assert.equal(expenses(chat).length, 0);
});

test('anotar um dinheiro que entrou não vira gasto nem troca o salário', async () => {
  const chat = harness({ perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 3000 } });

  for (const text of ['anotar que recebi 500', 'cadastrar renda extra 500', 'adicionar bônus de 500', 'pix recebido 500']) {
    assert.match(await chat.say(ana, text), /Para esses R\$ 500 contarem no que você pode gastar/, text);
  }

  assert.equal(chat.userValue(ana, 'perfilFinanceiro/rendaMensal'), 3000);
  assert.deepEqual(expenses(chat), []);
});

test('uma palavra só recebe um exemplo do que falta', async () => {
  const chat = harness();

  for (const text of ['gastei', 'Paguei', 'comprei', 'anotar um gasto']) {
    assert.match(await chat.say(ana, text), /^Quanto foi, e com o quê\? Exemplo: \*50 no mercado\*/, text);
  }

  assert.match(await chat.say(ana, 'isso é lazer'), /Não achei um gasto anotado agora há pouco/);
  assert.match(await chat.say(ana, 'recebi'), /Quanto entrou\? Responda o valor e de onde veio, como \*500 de freela\*[^]*recebo 3000 todo dia 5/);
  assert.match(await chat.say(ana, 'guardei'), /Quanto você guardou\?/);
  assert.match(await chat.say(ana, '300'), /Você guardou \*R\$ 300\*/);
  assert.equal(expenses(chat).length, 0);
});

test('meta que não existe vira um convite, e "minha meta" é a do mês', async () => {
  const chat = harness();

  for (const text of ['meta viagem', 'minha meta de viagem', 'como tá minha meta de viagem?']) {
    assert.match(await chat.say(ana, text), /ainda não tem a meta \*Viagem\*\. Para criar: \*criar meta viagem 5000/, text);
  }

  await chat.say(ana, 'guardar 500 por mês');

  for (const text of ['minha meta', 'meta', 'meta do mês', 'qual é a minha meta?', 'minha meta está boa?', 'bati a meta?']) {
    assert.match(await chat.say(ana, text), /R\$ 500,00/, text);
  }
});

test('uma palavra que só diz o assunto recebe a resposta ou a ajuda do assunto', async () => {
  const answers = {
    banco: /Banco e compras repetidas/, 'cartão': /💳 \*Cartão\*/, contas: /luz 120 todo dia 10/, 'dívidas': /Não achei dívida/, duplicadas: /Não encontrei compra repetida/,
    economias: /O que você já guardou/, gastos: /📝 \*Gastos\*/, guardar: /é \*bom\*/, investir: /investi|perguntas rápidas/i, 'meu cartão': /💳 \*Cartão\*/,
    'meu orçamento': /para a sua renda de R\$ 3\.000/, reserva: /Reserva de emergência/,
  };

  for (const [text, answer] of Object.entries(answers)) {
    const chat = harness({ perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 3000 } });

    assert.match(await chat.say(ana, text), answer, text);
    assert.equal(expenses(chat).length, 0, text);
  }
});

test('perguntar o saldo mostra de onde veio o número', async () => {
  const chat = harness({ perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 3000 } });

  await chat.say(ana, 'meu saldo é 1000');
  chat.clock.now = new Date(NOW.getTime() + 60000);
  await chat.say(ana, 'mercado 50');

  for (const text of ['saldo', 'meu saldo', 'qual é o meu saldo?', 'quanto tenho na conta?', 'saldo do banco']) {
    assert.match(await chat.say(ana, text), /\*R\$ 950 livres\*[^]*Usei os R\$ 1\.000 que você informou em 22\/12 e descontei o que anotou depois\./, text);
  }
});

test('o resumo compara com o mesmo período do mês passado, e só quando ele foi anotado', async () => {
  const today = { a: spent('2026-12-10', 'mercado', 300, 'Alimentação') };
  const november = Object.fromEntries([['03', 60], ['09', 50], ['15', 50], ['20', 40], ['28', 900]].map(([day, value]) => [`n${day}`, spent(`2026-11-${day}`, 'mercado', value, 'Alimentação')]));
  const full = harness({ gastos: { '2026_10': november, '2026_11': today } });

  // Até o dia 22 de novembro foram R$ 200. Os R$ 900 do dia 28 não entram na conta.
  assert.match(await full.say(ana, 'resumo do mês'), /Comparado ao mesmo período do mês passado, seus gastos subiram 50%\./);

  // Uma compra que o banco trouxe não é um mês de gastos.
  const single = harness({ gastos: { '2026_10': { n15: november.n15 }, '2026_11': today } });

  assert.match(await single.say(ana, 'resumo do mês'), /Ainda não tenho histórico suficiente para comparar/);
});

