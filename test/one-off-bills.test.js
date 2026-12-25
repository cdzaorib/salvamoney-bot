'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { BANK, connectedEnv, fakePluggy, fromBank } = require('./helpers/fake-pluggy');

const { ana } = USERS;
const at = (iso) => new Date(`${iso}T13:00:00.000Z`);
const PROFILE = { perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 4000 }, saldoInformado: { data: '2026-12-20', em: '2026-12-20T12:00:00.000Z', valor: 2000 } };

// Uma conversa no dia 20/12, com R$ 2.000 na conta e o salário no dia 5. Cada mensagem leva um minuto.
function conversation(user = {}, { now = '2026-12-20', ...options } = {}) {
  const chat = createHarness({ now: at(now), seed: baseSeed({ [ana.tag]: { ...PROFILE, ...user } }), ...options });
  const values = (path) => Object.values(chat.userValue(ana, path) || {}).filter(Boolean);
  const say = async (text) => {
    chat.clock.now = new Date(chat.clock.now.getTime() + 60000);

    return await chat.say(ana, text);
  };

  return {
    ...chat,
    bills: () => values('contasAvulsas').map(({ desc, valor, vencimento }) => [desc, valor, vencimento]),
    expenses: () => values('gastos').flatMap((month) => Object.values(month || {})).filter(Boolean).map(({ date, desc, value }) => [desc, value, date]),
    fixed: () => values('fixos').map(({ desc, dia, value }) => [desc, value, dia]),
    free: async () => Number((await say('quanto posso gastar?')).match(/\*R\$ ([\d.]+) livres\*/)?.[1].replace('.', '')),
    goTo: (iso) => { chat.clock.now = at(iso); },
    say,
    talk: async (...texts) => {
      let reply = '';

      for (const text of texts) {
        reply = await say(text);
      }

      return reply;
    },
  };
}

test('a conta que ainda vai vencer fica separada até ser paga, sem virar gasto', async () => {
  const chat = conversation();

  assert.match(await chat.say('boleto 300 dia 28'), /^📅 \*Boleto\*, R\$ 300, é para 28\/12: ainda não anotei\.\n✅ \*Cabe\.\* Depois de pagar R\$ 300, sobram R\$ 1\.700 até o dia 5\.\nSeparo esse dinheiro até lá\? Responda \*SIM\* ou \*NÃO\*\.\nSe vem todo mês, responda \*TODO MÊS\*\.$/);
  assert.equal(await chat.say('sim'), '📌 Separei *R$ 300* para *Boleto*, até 28/12.\n💰 Você ainda tem *R$ 1.700 livres* até o dia 5.\nQuando pagar, envie *paguei boleto 300*.');
  assert.deepEqual([chat.bills(), chat.expenses()], [[['Boleto', 300, '2026-12-28']], []]);
  assert.match(await chat.say('contas a pagar'), /28\/12 · Boleto · R\$ 300,00/);
  assert.match(await chat.say('fechamento semanal'), /R\$ 1\.700 livres/);

  assert.match(await chat.say('paguei boleto 300'), /\*boleto\* registrado[^]*📌 \*Boleto\* saiu das contas a pagar\./);
  assert.equal(await chat.free(), 1700, 'pagar não desconta de novo');
  assert.doesNotMatch(await chat.say('contas a pagar'), /Boleto/);

  await chat.say('apagar último');
  assert.match(await chat.say('contas a pagar'), /28\/12 · Boleto · R\$ 300,00/, 'sem o pagamento, a conta volta a faltar');
  assert.equal(await chat.free(), 1700);
});

test('o NÃO não guarda nada, e as outras respostas mudam o que será feito', async () => {
  const chat = conversation();

  assert.equal(await chat.talk('boleto 300 dia 28', 'não'), 'Tudo bem, não separei nada.');
  assert.deepEqual([chat.bills(), chat.fixed(), chat.expenses()], [[], [], []]);

  assert.match(await chat.talk('boleto 300 dia 28', 'todo mês'), /Gasto fixo cadastrado/);
  assert.deepEqual([chat.bills(), chat.fixed()], [[], [['Boleto', 300, 28]]]);

  assert.match(await chat.say('luz 120 dia 28'), /Quer que eu cadastre para todo dia 28[^]*Se é só desta vez, responda \*SÓ DESTA VEZ\*\./);
  assert.match(await chat.say('só desta vez'), /Separei \*R\$ 120\* para \*Luz\*, até 28\/12/);
  assert.deepEqual([chat.bills(), chat.fixed().length], [[['Luz', 120, '2026-12-28']], 1]);

  assert.match(await chat.talk('internet 99 dia 27', 'já paguei'), /\*internet\* registrado/);
  assert.deepEqual([chat.fixed().length, chat.expenses()], [1, [['internet', 99, '2026-12-20']]]);

  assert.match(await chat.talk('dentista 200 dia 27', 'dia 29'), /Separei \*R\$ 200\* para \*Dentista\*, até 29\/12/, 'um dia no lugar do SIM corrige o dia');
  assert.match(await chat.talk('tenho uma multa de 90 dia 26', 'já paguei'), /\*multa\* registrado/);
});

test('sem o dia ou sem o valor, pergunta só o que falta', async () => {
  const rows = [
    ['28', '2026-12-28'], ['dia 28', '2026-12-28'], ['lá pelo dia 28', '2026-12-28'], ['28/12', '2026-12-28'], ['10', '2027-01-10'], ['dia 10', '2027-01-10'],
    ['sexta', '2026-12-25'], ['amanhã', '2026-12-21'], ['vence dia 28', '2026-12-28'], ['15 de janeiro', '2027-01-15'],
  ];

  for (const [answer, date] of rows) {
    const chat = conversation();

    assert.equal(await chat.say('tenho que pagar 300 de boleto'),
      '📅 Ainda não é gasto, então não anotei.\nPara que dia é *Boleto*, R$ 300? Responda só o dia, como *28*. Com ele eu já separo esse dinheiro.', answer);
    assert.match(await chat.say(answer), /para \*Boleto\*, até|Anotei \*Boleto\*/, answer);
    assert.deepEqual([chat.bills(), chat.expenses()], [[['Boleto', 300, date]], []], answer);
  }

  const chat = conversation();

  assert.match(await chat.say('tenho um boleto dia 28'), /De quanto é \*Boleto\*, para 28\/12\? Responda só o valor/);
  assert.match(await chat.say('300'), /Separei \*R\$ 300\* para \*Boleto\*, até 28\/12/);
  assert.match(await chat.talk('tenho que pagar 80 de multa', 'não sei'), /Pode ser aproximado/);
  assert.match(await chat.say('50 no mercado'), /\*mercado\* registrado/, 'outro assunto não vira a resposta');
  assert.deepEqual(chat.bills(), [['Boleto', 300, '2026-12-28']]);
});

test('o que vence hoje ou já venceu pode estar pago: pergunta antes', async () => {
  const chat = conversation();

  assert.match(await chat.say('boleto 300 vence hoje'), /é para hoje: já pagou\?\nResponda \*SIM\* para eu anotar o gasto de hoje, ou \*NÃO\* para eu separar/);
  assert.match(await chat.say('sim'), /\*boleto\* registrado/);
  assert.deepEqual([chat.bills(), chat.expenses()], [[], [['boleto', 300, '2026-12-20']]]);

  for (const answer of ['não', 'nn', 'ainda não', 'ainda não paguei']) {
    const unpaid = conversation();

    assert.match(await unpaid.say('o boleto de 300 venceu quinta'), /venceu em 17\/12: já pagou\?/);
    assert.match(await unpaid.say(answer), /Separei \*R\$ 300\* para \*Boleto\*, até você pagar/, answer);
    assert.deepEqual(unpaid.bills(), [['Boleto', 300, '2026-12-17']], answer);
    assert.equal(await unpaid.free(), 1700, 'vencida, ela continua separada');
    assert.match(await unpaid.say('contas a pagar'), /Boleto · R\$ 300,00 · ⚠️ venceu e não achei o pagamento[^]*Não vai mais pagar \*Boleto\*\? Envie \*apagar conta boleto\*/);
  }

  const later = conversation();

  assert.equal(await later.talk('boleto 300 vence hoje', 'depois eu vejo'), 'Tudo bem, não anotei nada.');
  assert.match(await later.talk('luz 120 vence hoje', 'não'), /Quer que eu cadastre para todo dia 20/, 'a conta de todo mês fica cadastrada');
  assert.deepEqual(later.bills(), []);
});

test('"dentista 200 sexta" pode ser a que passou ou a que vem: o bot pergunta', async () => {
  // 20/12/2026 é um domingo: a última sexta foi 18/12 e a próxima é 25/12.
  const rows = [
    ['dentista 200 sexta', 'já foi', '2026-12-18', null], ['dentista 200 na sexta', 'sexta passada', '2026-12-18', null], ['pintor sexta 200', 'dia 18', '2026-12-18', null],
    ['dentista 200 sexta', 'vai ser', null, '2026-12-25'], ['pintor 200 nessa sexta', 'ainda não', null, '2026-12-25'], ['dentista 200 sexta-feira', '25/12', null, '2026-12-25'],
  ];

  for (const [text, answer, spentOn, due] of rows) {
    const chat = conversation();

    assert.match(await chat.say(text), /R\$ 200: já foi, em 18\/12, ou vai ser em 25\/12\?\nResponda \*JÁ FOI\*/, text);
    assert.deepEqual([chat.bills(), chat.expenses()], [[], []], text);
    await chat.say(answer);
    assert.deepEqual([chat.expenses().map(([, , date]) => date), chat.bills().map(([, , date]) => date)], [[spentOn].filter(Boolean), [due].filter(Boolean)], `${text} → ${answer}`);
  }

  const chat = conversation();

  await chat.say('pintor 200 sexta');
  assert.match(await chat.say('sim'), /ficou em aberto/, '"sim" não diz qual dos dois');
  assert.equal(await chat.say('não'), 'Tudo bem, não anotei nada.');
  await chat.say('mercado 50 sexta');
  await chat.say('paguei dentista 200 na sexta');
  assert.deepEqual(chat.expenses(), [['mercado', 50, '2026-12-18'], ['dentista', 200, '2026-12-18']], 'compra do dia a dia e o que já foi pago não têm dúvida');
  assert.match(await chat.say('dentista 200 sexta que vem'), /é para 25\/12: ainda não anotei/);
});

test('a conta que chegou pode ser paga na hora ou ficar para depois', async () => {
  const chat = conversation();

  assert.match(await chat.talk('chegou um boleto de 300', 'sim'), /\*boleto\* registrado/);
  assert.match(await chat.talk('chegou uma multa de 90', 'dia 28'), /Separei \*R\$ 90\* para \*Multa\*, até 28\/12/);
  assert.match(await chat.talk('a conta de luz veio 120', 'dia 28', 'só desta vez'), /Separei \*R\$ 120\* para \*Luz\*/);
  assert.deepEqual([chat.bills().length, chat.expenses().length], [2, 1]);
});

test('o que vence depois do próximo salário não mexe no que está livre agora', async () => {
  const chat = conversation();

  assert.match(await chat.say('dentista 200 dia 15/01'), /é para 15\/01: ainda não anotei\.\nVence depois do próximo salário, então não mexe no que está livre agora\.\nAnoto nas contas a pagar\? Responda \*SIM\*/);
  assert.match(await chat.say('sim'), /^📌 Anotei \*Dentista\*: R\$ 200, para 15\/01\./);
  assert.equal(await chat.free(), 2000);
  assert.match(await chat.say('contas a pagar'), /📅 \*Mais para frente\*\n• 15\/01 · Dentista · R\$ 200,00/);
  assert.match(await chat.say('simular compra 1200 em 3x gastos 1800'), /Janeiro\/2027: \+R\$ 400 · sobram R\$ 1\.600\nFevereiro\/2027: \+R\$ 400 · sobram R\$ 1\.800[^]*as contas a pagar que você anotou/);
  chat.goTo('2027-01-06');
  await chat.say('meu saldo é 4000');
  assert.equal(await chat.free(), 3800, 'depois do salário, ela já fica separada');
});

test('"para dia 28", dito no dia 29, é o do mês que vem', async () => {
  const rows = [
    ['boleto 300 para dia 28', '2027-01-28'], ['boleto 300 pro dia 10', '2027-01-10'], ['boleto 300 vence dia 28', '2027-01-28'], ['dia 28 vence o boleto de 300', '2027-01-28'],
    ['tenho que pagar 300 de boleto dia 28', '2027-01-28'], ['tenho um boleto de 300 dia 28', '2027-01-28'], ['agendar dentista 200 dia 10', '2027-01-10'],
  ];

  for (const [text, date] of rows) {
    const chat = conversation({}, { now: '2026-12-29' });
    const reply = await chat.say(text);

    if (!chat.bills().length) {
      assert.match(reply, /ainda não anotei/, text);
      await chat.say('sim');
    }

    assert.deepEqual([chat.bills().map(([, , due]) => due), chat.expenses()], [[date], []], text);
  }

  const paid = conversation({}, { now: '2026-12-29' });

  await paid.talk('paguei boleto 300 dia 28', 'paguei o boleto de 80 que vencia dia 28');
  assert.deepEqual(paid.expenses().map(([, , date]) => date), ['2026-12-28', '2026-12-29']);
});

test('o pedido direto guarda na hora, e repetir a mensagem não cria outra conta', async () => {
  const chat = conversation();

  for (const text of ['conta a pagar boleto 300 dia 28', 'anotar boleto 300 dia 28', 'conta a pagar: boleto 300 dia 28/12']) {
    assert.match(await chat.say(text), /R\$ 1\.700 livres/, text);
  }

  assert.deepEqual(chat.bills(), [['Boleto', 300, '2026-12-28']]);
  assert.match(await chat.say('boleto 300 dia 28'), /já está nas contas a pagar, para 28\/12/);
  assert.match(await chat.say('contas a pagar: pintor 400 dia 27, multa 90 dia 26'), /^📌 \*2 contas anotadas\*\n• \*Pintor\*: R\$ 400, para 27\/12\n• \*Multa\*: R\$ 90, para 26\/12\n💰 Você ainda tem \*R\$ 1\.210 livres\*/);
  assert.match(await chat.say('conta a pagar'), /Me conte o nome, o valor e o dia, assim: \*boleto 300 dia 28\*/);
  assert.match(await chat.say('tenho um boleto para pagar'), /Me conte o nome, o valor e o dia/);
  assert.equal(chat.expenses().length, 0);
});

test('outro valor ou outro dia muda a conta, a não ser que seja outra', async () => {
  const chat = conversation();

  await chat.talk('dentista 200 dia 28', 'sim');
  assert.match(await chat.say('dentista 250 dia 28'), /\*Dentista\* está nas contas a pagar: R\$ 200 em 28\/12\.\nMudo para R\$ 250 em 28\/12\? Responda \*SIM\* ou \*NÃO\*\.\nSe é outra conta, responda \*OUTRA\*\./);
  await chat.say('sim');
  assert.deepEqual(chat.bills(), [['Dentista', 250, '2026-12-28']]);
  await chat.talk('dentista 250 dia 30', 'outra');
  assert.deepEqual(chat.bills(), [['Dentista', 250, '2026-12-28'], ['Dentista', 250, '2026-12-30']]);
  await chat.talk('conta a pagar boleto 300 dia 28', 'conta a pagar boleto 90 dia 26');
  assert.equal(chat.bills().length, 4, 'dois boletos com valor e dia diferentes são duas contas');
});

test('tirar a conta não anota gasto nem apaga outra coisa', async () => {
  const chat = conversation({ fixos: { a: { cat: 'Moradia', desc: 'Luz', dia: 10, value: 150 } } });

  await chat.talk('conta a pagar boleto 300 dia 28', 'conta a pagar dentista 200 dia 27');
  assert.match(await chat.say('não vou mais pagar o dentista'), /^🗑️ Tirei \*Dentista\*, R\$ 200, das contas a pagar\.\n💰 Você ainda tem \*R\$ 1\.700 livres\* até o dia 5\.\nSe foi engano, envie \*desfazer\*\.$/);
  assert.match(await chat.say('desfazer'), /^↩️ Trouxe de volta a conta a pagar \*Dentista\*, R\$ 200\.\n💰 Você ainda tem \*R\$ 1\.500 livres\*/);
  assert.match(await chat.say('apagar conta'), /Qual conta você quer tirar\? Responda o número:\n\*1\* - Dentista, R\$ 200, 27\/12\n\*2\* - Boleto, R\$ 300, 28\/12/);
  assert.match(await chat.say('2'), /Tirei \*Boleto\*, R\$ 300/);
  assert.match(await chat.say('apagar conta a pagar carro'), /Não achei \*carro\* nas suas contas/);
  assert.deepEqual([chat.bills(), chat.fixed()], [[['Dentista', 200, '2026-12-27']], [['Luz', 150, 10]]]);

  // O gasto com o mesmo nome é o que "apagar dentista" apaga.
  await chat.say('gastei 90 no dentista');
  assert.match(await chat.say('apagar dentista'), /90/);
  assert.equal(chat.bills().length, 1);
  assert.match(await chat.say('não vou mais pagar luz'), /Tiro \*Luz\*, R\$ 150, das suas contas de todo mês\? Responda \*SIM\*/);
  assert.equal(chat.fixed().length, 1);
});

test('"paguei o dentista" sugere o valor guardado, e outro valor também paga a conta', async () => {
  const chat = conversation();

  await chat.say('conta a pagar dentista 200 dia 28');
  assert.match(await chat.say('paguei o dentista'), /Quanto foi \*dentista\*\? 💸\nSe foi R\$ 200,00, como nas contas a pagar, responda \*sim\*\./);
  assert.match(await chat.say('230'), /R\$ 230,00[^]*\*Dentista\* saiu das contas a pagar/);
  assert.equal(await chat.free(), 1770);

  await chat.say('conta a pagar boleto 300 dia 28');
  assert.doesNotMatch(await chat.say('uber 30'), /saiu das contas/);
  assert.match(await chat.say('dentista 200'), /\*dentista\* registrado/);
  assert.match(await chat.say('contas a pagar'), /Boleto · R\$ 300,00/, 'outro gasto não paga o boleto');
});

test('separar para uma conta é diferente de guardar para um sonho', async () => {
  const chat = conversation({ metas: { v: { nome: 'Viagem' } } });

  assert.match(await chat.say('separar 300 para o boleto dia 28'), /Separei \*R\$ 300\* para \*Boleto\*, até 28\/12/);
  assert.match(await chat.talk('separa 200 para o dentista', '27'), /Separei \*R\$ 200\* para \*Dentista\*/);
  assert.equal(chat.bills().length, 2);
  assert.match(await chat.say('separar 100 para a viagem'), /guardou/);
  await chat.say('não');
  assert.match(await chat.say('guardei 100'), /Você guardou \*R\$ 100\*/);
  assert.match(await chat.say('separei 100 reais'), /Você guardou \*R\$ 100\*/);
  assert.match(await chat.say('reservei 100'), /Você guardou \*R\$ 100\*/);
  assert.equal(chat.bills().length, 2);
  assert.equal(chat.expenses().length, 0);
});

test('gasto do dia a dia só diz se cabe: ninguém agenda o mercado', async () => {
  const chat = conversation();

  for (const text of ['uber 20 dia 28', 'anotar uber 20 dia 28', 'pizza 60 sexta que vem']) {
    assert.match(await chat.say(text), /ainda não anotei\. Quando pagar, envie[^]*✅ \*Cabe\.\*/, text);
  }

  assert.match(await chat.say('vou gastar 300'), /✅ \*Cabe\.\*/);
  assert.deepEqual([chat.bills(), chat.expenses()], [[], []]);
});

test('com o banco, o boleto pago no extrato sai da lista', async () => {
  const world = { accounts: [{ ...BANK, balance: 2000 }], pages: [[fromBank('s', 'Salario Empresa X', 4000, '2026-12-05')]] };
  const chat = conversation({ saldoInformado: null }, { env: connectedEnv(ana), fetchImpl: fakePluggy(world).fetchImpl });

  await chat.talk('conta a pagar boleto 312,40 dia 28', 'conta a pagar dentista 200 dia 27');
  assert.equal(await chat.free(), 1487);

  world.accounts = [{ ...BANK, balance: 2000 - 312.4 }];
  world.pages[0].push(fromBank('b', 'PAGAMENTO BOLETO XPTO COBRANCAS LTDA', -312.4, '2026-12-22'));
  chat.goTo('2026-12-23');
  assert.equal(await chat.free(), 1487, 'o banco já mostrou a saída: não desconta duas vezes');
  assert.doesNotMatch(await chat.say('contas a pagar'), /Boleto/);
  assert.match(await chat.say('contas a pagar'), /Dentista/);
});

test('um mês depois de vencer, a conta esquecida deixa de prender o dinheiro', async () => {
  const chat = conversation();

  await chat.say('conta a pagar boleto 300 dia 28');
  chat.goTo('2027-01-20');
  await chat.say('meu saldo é 3000');
  assert.equal(await chat.free(), 2700);
  chat.goTo('2027-01-29');
  await chat.say('meu saldo é 3000');
  assert.equal(await chat.free(), 3000);
});

test('quem ainda não contou o salário também guarda a conta', async () => {
  const chat = conversation({ perfilFinanceiro: null, saldoInformado: null });

  assert.match(await chat.say('boleto 300 dia 28'), /ainda não anotei\.\nSeparo esse dinheiro até lá\?/);
  assert.match(await chat.say('sim'), /Anotei \*Boleto\*: R\$ 300, para 28\/12\.\nQuando você me contar seu saldo ou salário, eu já desconto esse valor\./);
  assert.match(await chat.say('contas a pagar'), /28\/12 · Boleto · R\$ 300,00/);
  assert.match(await chat.say('meu saldo é 1000'), /R\$ 700 livres/);
});
