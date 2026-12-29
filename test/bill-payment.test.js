'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { merchantLabel } = require('../src/bank/merchant');
const { matchPayments, unpaidBills } = require('../src/bot/bill-payment');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { BANK, connectedEnv, fakePluggy, fromBank } = require('./helpers/fake-pluggy');

const { ana } = USERS;
const DUE = '2026-12-15';

const bill = (desc, reais, fields = {}) => ({ cat: 'Moradia', cents: Math.round(reais * 100), date: DUE, desc, id: desc, ...fields });
const onStatement = (description, value, fields = {}) => ({ cat: 'Outros', date: '2026-12-14', desc: merchantLabel(description), origem: 'banco', value, ...fields });
const isPaid = (item, expense) => unpaidBills([item], [expense]).length === 0;

test('o nome do extrato é ligado à conta que a pessoa cadastrou', () => {
  [
    ['Luz', 150, 'ENEL DISTRIBUICAO SP', 172.4], ['Conta de luz', 150, 'PAG*CEMIG', 131.2], ['Água', 80, 'SABESP', 92.1], ['Gás', 60, 'COMGAS', 66.1],
    ['Internet', 100, 'VIVO FIBRA', 109.9], ['Celular', 50, 'TIM SA', 54.99], ['Condomínio', 450, 'COND EDIF SOLAR DAS FLORES', 462.33],
    ['Aluguel', 900, 'PAGAMENTO BOLETO QUINTO ANDAR SERVICOS IMOB', 912.4], ['Escola', 1200, 'COLEGIO SAO JOSE', 1200], ['Academia', 119.9, 'SMARTFIT ESCOLA GINASTICA', 119.9],
    ['Plano de saúde', 400, 'UNIMED BH', 431.22], ['Seguro do carro', 210, 'PORTO SEGURO CIA', 210.33], ['Parcela do apartamento', 1400, 'PREST HABITACIONAL CAIXA', 1398.51],
  ].forEach(([name, value, description, paid]) => assert.ok(isPaid(bill(name, value), onStatement(description, paid)), `${name} ← ${description}`));
});

test('uma conta chamada só de "boleto" é paga pelo mesmo nome ou pelo valor exato', () => {
  const noted = (desc, value, date = '2026-12-14') => ({ cat: 'Outros', date, desc, origem: 'texto', value });

  assert.ok(isPaid(bill('Boleto', 300), noted('boleto', 300)));
  assert.ok(isPaid(bill('Boleto', 300), onStatement('PAGAMENTO BOLETO XPTO COBRANCAS', 300)));
  assert.ok(isPaid(bill('Conta', 90), noted('conta', 90)));
  assert.ok(!isPaid(bill('Boleto', 300), noted('boleto', 80)), 'outro boleto');
  assert.ok(!isPaid(bill('Boleto', 300), noted('mercado', 300)), 'uma compra do mesmo valor');
});

test('outra conta, outro valor ou uma compra qualquer não pagam a conta', () => {
  [
    ['Luz', 150, 'SABESP', 150], ['Internet', 100, 'ENEL DISTRIBUICAO SP', 100], ['Condomínio', 450, 'ENEL DISTRIBUICAO SP', 450.5],
    ['Aluguel', 900, 'QUINTO ANDAR SERVICOS IMOB', 450], ['Financiamento', 980, 'SAQUE CAIXA', 980], ['Plano de saúde', 400, 'DROGARIA SAO PAULO', 390],
  ].forEach(([name, value, description, paid]) => assert.ok(!isPaid(bill(name, value), onStatement(description, paid, { cat: 'Saúde' })), `${name} ← ${description}`));
});

test('um Pix sem nome conhecido paga o aluguel só com o valor exato e perto do dia', () => {
  const rent = bill('Aluguel', 900);
  const pix = (value, fields) => onStatement('PIX ENVIADO JOAO DA SILVA', value, fields);

  assert.ok(isPaid(rent, pix(900)));
  assert.ok(!isPaid(rent, pix(950)), 'outro valor');
  assert.ok(!isPaid(rent, pix(900, { date: '2026-12-24' })), 'longe do vencimento');
  assert.ok(!isPaid(rent, pix(900, { origem: 'texto' })), 'quem anota à mão diz o nome da conta');
  assert.ok(!isPaid(bill('Terapia', 50), pix(50)), 'um Pix de R$ 50 é comum demais');
  assert.ok(isPaid({ ...rent, recebedor: 'Joao da Silva' }, pix(950)), 'quem sempre recebeu o aluguel recebeu com o reajuste');
});

test('pagar com três semanas de atraso ainda paga a conta', () => {
  const rent = bill('Aluguel', 900);
  const noted = (date) => ({ cat: 'Moradia', date, desc: 'aluguel', origem: 'texto', value: 900 });

  assert.ok(isPaid(rent, noted('2027-01-03')));
  assert.ok(!isPaid(rent, noted('2027-01-08')), 'já é o aluguel do mês seguinte');
});

test('cada pagamento serve para uma conta só, a mais parecida', () => {
  const bills = [bill('Internet', 100), bill('Celular', 50)];
  const [cheap, dear] = [onStatement('VIVO MOVEL', 54.99), onStatement('VIVO FIBRA', 99.9)];
  const payments = matchPayments(bills, [cheap, dear]);

  assert.deepEqual([payments.get(bills[0]), payments.get(bills[1])], [dear, cheap]);
  assert.deepEqual(unpaidBills(bills, [cheap]).map(({ desc }) => desc), ['Internet']);
});

// ─── CONVERSA ─────────────────────────────────────────────
const at = (iso) => new Date(`${iso}T13:00:00.000Z`);
const RENT = { cat: 'Moradia', desc: 'Aluguel', dia: 10, value: 900 };

function conversation(user, { now = '2026-12-08', ...options } = {}) {
  const chat = createHarness({
    now: at(now), seed: baseSeed({ [ana.tag]: { perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 4000 }, ...user } }), ...options,
  });

  return {
    ...chat,
    goTo: (iso) => { chat.clock.now = at(iso); },
    say: async (text) => {
      chat.clock.now = new Date(chat.clock.now.getTime() + 60000);

      return await chat.say(ana, text);
    },
  };
}

test('o saldo livre não sobe sozinho quando a conta vence sem ser anotada', async () => {
  const chat = conversation({ fixos: { a: RENT } });

  assert.match(await chat.say('meu saldo é 3000'), /R\$ 2\.100 livres[^]*10\/12 · Aluguel · R\$ 900,00\nJá tinha pago alguma\? Me conte assim: \*paguei aluguel 900\*\./);
  chat.goTo('2026-12-12');
  assert.match(await chat.say('quanto posso gastar?'),
    /R\$ 2\.100 livres[^]*Aluguel · R\$ 900,00 · ⚠️ venceu e não achei o pagamento\nJá pagou\? Envie \*paguei aluguel 900\* e eu acerto a conta\./);
  assert.doesNotMatch(await chat.say('paguei aluguel 900'), /já tinha saído/, 'o saldo é de outro dia: o pagamento veio depois');

  const after = await chat.say('quanto posso gastar?');

  assert.match(after, /R\$ 2\.100 livres/);
  assert.doesNotMatch(after, /Aluguel/);
});

test('a conta paga antes de olhar o saldo não é descontada de novo', async () => {
  const chat = conversation({ fixos: { a: RENT, b: { ...RENT, desc: 'Luz', dia: 15, value: 150 } } });

  await chat.say('meu saldo é 3000');
  assert.match(await chat.say('paguei aluguel 900'), /✅ (?:Anot|Pronto, anot)[^]*Esse pagamento já tinha saído dos \*R\$ 3\.000\* que você me contou hoje\? Responda \*SIM\* ou \*NÃO\*\.$/);
  assert.match(await chat.say('sim'), /não descontei de novo\.\n💰 Você ainda tem \*R\$ 2\.850 livres\*/);
  await chat.say('paguei a luz');
  assert.match(await chat.say('sim'), /✅ [^*\n]*\*luz\*[^]*Esse pagamento já tinha saído/, 'só pergunta do que ainda não foi respondido');
  assert.match(await chat.say('não'), /já descontei\.\n💰 Você ainda tem \*R\$ 2\.850 livres\*/);
  assert.doesNotMatch(await chat.say('gastei 50 no mercado'), /já tinha saído/, 'uma compra é de agora');
  assert.match(await chat.say('quanto posso gastar?'), /R\$ 2\.800 livres/);
});

test('numa lista de contas pagas dá para dizer qual já tinha saído do saldo', async () => {
  const chat = conversation({ cartoes: { c: { apelido: 'Nubank', diaFechamento: 3, diaVencimento: 10 } }, preferencias: { faturaComoGasto: false } });

  await chat.say('meu saldo é 3000');
  assert.match(await chat.say('luz 150 e aluguel 900'), /Esses pagamentos \(\*luz\* e \*aluguel\*\) já tinham saído/);
  assert.match(await chat.say('só o aluguel'), /não descontei de novo\.\n💰 Você ainda tem \*R\$ 2\.850 livres\*/);
  assert.match(await chat.say('paguei a fatura nubank 500'), /Anotei o pagamento[^]*Esse pagamento já tinha saído/);
  assert.match(await chat.say('sim'), /R\$ 2\.850 livres/);
  assert.match(await chat.say('meu saldo é 2000'), /R\$ 2\.000 livres/, 'um saldo novo começa do zero');
});

const pix = (id, value, date) => fromBank(id, 'PIX ENVIADO JOAO DA SILVA', -value, date);

test('com o banco, o aluguel pago por Pix é reconhecido, e o reajuste também', async () => {
  const world = { accounts: [{ ...BANK, balance: 3000 }], pages: [[pix('a', 900, '2026-09-10'), pix('b', 900, '2026-10-10'), pix('c', 900, '2026-11-10')]] };
  const chat = conversation({ fixos: { a: RENT, b: { ...RENT, desc: 'Luz', dia: 12, value: 150 } } }, {
    env: connectedEnv(ana), fetchImpl: fakePluggy(world).fetchImpl, now: '2026-12-09',
  });

  await chat.say('conciliar banco 100 dias');
  await chat.say('sim');
  assert.match(await chat.say('quanto posso gastar?'), /R\$ 1\.950 livres/);

  world.accounts = [{ ...BANK, balance: 3000 - 950 - 172.4 }];
  world.pages[0].push(pix('d', 950, '2026-12-10'), fromBank('e', 'ENEL DISTRIBUICAO SP', -172.4, '2026-12-12'));
  chat.goTo('2026-12-13');
  assert.match(await chat.say('quanto posso gastar?'), /R\$ 1\.877 livres[^]*Não há contas nem parcelas/);

  await chat.say('conciliar banco');
  await chat.say('sim');
  assert.match(await chat.say('assinaturas'), /Joao da Silva · R\$ 950,00[^]*atualize a conta fixa \*Aluguel\* para R\$ 950,00/);
  await chat.say('sim');
  assert.equal(chat.userValue(ana, 'fixos/a/value'), 950);
});

test('com o banco, a conta sem pagamento continua separada por alguns dias', async () => {
  const world = { accounts: [{ ...BANK, balance: 3000 }], pages: [[fromBank('s', 'Salario Empresa X', 4000, '2026-12-05')]] };
  const chat = conversation({ fixos: { a: RENT } }, { env: connectedEnv(ana), fetchImpl: fakePluggy(world).fetchImpl });
  const free = async (day) => {
    chat.goTo(day);

    return await chat.say('quanto posso gastar?');
  };

  assert.match(await free('2026-12-09'), /R\$ 2\.100 livres/);
  assert.match(await free('2026-12-14'), /R\$ 2\.100 livres[^]*venceu e não achei o pagamento/);
  assert.match(await free('2026-12-18'), /R\$ 3\.000 livres/, 'sem nunca ter visto esse pagamento, não dá para dizer que está atrasado');
});
