'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSavingsCommand } = require('../src/bot/savings-advice-service');
const { savingsLadder } = require('../src/bot/savings-ladder');
const { monthlyHabit } = require('../src/bot/spending-habit');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

const { ana } = USERS;
const NOW = new Date('2026-12-22T15:00:00.000Z');
const values = (income, rates) => savingsLadder(income * 100, rates).map(({ cents }) => cents / 100);

function month(iso, items) {
  return Object.fromEntries(items.map(([day, desc, cat, value], index) => [`g${index}`, {
    cat, createdAt: `${iso}-01T12:00:00.000Z`, date: `${iso}-${String(day).padStart(2, '0')}`, desc, user: ana.tag, value,
  }]));
}

// Um mês típico de R$ 6.500, com o aluguel como maior gasto e a alimentação como o maior flexível.
const TYPICAL = [
  [1, 'Aluguel', 'Moradia', 2500], [4, 'Mercado', 'Alimentação', 1200], [9, 'Restaurante', 'Alimentação', 900],
  [12, 'Uber', 'Transporte', 500], [18, 'Farmácia', 'Saúde', 400], [22, 'Show', 'Lazer', 1000],
];
const HISTORY = { '2026_10': month('2026-11', TYPICAL), '2026_8': month('2026-09', TYPICAL), '2026_9': month('2026-10', TYPICAL) };

function harness(user = {}, options = {}) {
  return createHarness({ now: NOW, seed: baseSeed({ [ana.tag]: user }), ...options });
}

test('as faixas variam com o salário, sem salto de um salário para o outro', () => {
  assert.deepEqual(values(10000), [1000, 2000, 3000]);
  assert.deepEqual(values(3000), [150, 300, 450]);
  assert.deepEqual(values(1621), [50, 90, 170]);
  assert.deepEqual(values(30000), [4500, 7500, 12000]);
  assert.deepEqual(values(3000, [10, 17, 33]), [300, 510, 990], 'faixas da pessoa valem como ela definiu');

  let previous = values(500);

  for (let income = 600; income <= 25000; income += 100) {
    const current = values(income);

    assert.ok(current[0] < current[1] && current[1] < current[2], `níveis fora de ordem em ${income}`);
    assert.ok(current.every((value, index) => value >= previous[index]), `sugestão diminuiu em ${income}`);
    previous = current;
  }
});

test('gasto médio usa só mês fechado com registros e soma a conta fixa que não foi anotada', () => {
  const expense = (date, value, cat = 'Outros') => ({ cat, date, desc: `Gasto ${date}`, value });
  const full = ['01', '05', '10', '15', '20'].map((day) => expense(`2026-11-${day}`, 100));
  const late = ['20', '22', '24', '26', '28'].map((day) => expense(`2026-10-${day}`, 900));
  const habit = monthlyHabit({
    expenses: [...full, ...late, expense('2026-12-02', 5000)],
    fixed: { a: { cat: 'Moradia', desc: 'Internet', dia: 10, value: 120 } },
    today: '2026-12-22',
  });

  assert.equal(habit.months, 1, 'outubro começou no dia 20 e dezembro ainda não fechou');
  assert.equal(habit.cents, 62000);
  assert.equal(habit.flexible.nome, 'Outros', 'moradia não é o lugar para cortar');
  assert.equal(monthlyHabit({ expenses: late, today: '2026-12-22' }), null);
});

test('contar o salário traz as três faixas e o que cabe no mês da pessoa', async () => {
  const { say, sessions, userValue } = harness({ gastos: HISTORY });
  const reply = await say(ana, 'recebo 10 mil todo dia 5');

  assert.match(reply, /^Anotado ✅ Você recebe \*R\$ 10\.000,00\* por mês, todo dia 5\./);
  assert.match(reply, /guardar R\$ 1\.000 é \*bom\*\n.*R\$ 2\.000 é \*muito bom\*\n.*R\$ 3\.000 é \*excelente\*/);
  assert.match(reply, /Nos últimos 3 meses você gastou uns R\$ 6\.500 por mês, então sobram uns R\$ 3\.500\. O \*excelente\* já cabe/);
  assert.match(await say(ana, 'muito bom'), /Meta definida ✅ Guardar \*R\$ 2\.000 por mês\*\. Em um ano, são R\$ 24\.000/);
  assert.equal(userValue(ana, 'perfilFinanceiro/metaMensal'), 2000);
  assert.equal(userValue(ana, 'metasEconomia/2026_11').valorMeta, 2000);
  assert.equal(sessions[ana.phone].pendingAction, undefined);
});

test('quem tem pouca folga começa pequeno, e quem gasta demais vê onde mexer', async () => {
  const tight = await harness({ gastos: HISTORY }).say(ana, 'meu salário é 6900');

  assert.match(tight, /sobram uns R\$ 400\. Comece guardando R\$ 200/);
  assert.match(tight, /Onde dá para mexer: Alimentação, com R\$ 2\.100 por mês/);

  const over = harness({ gastos: HISTORY });

  assert.match(await over.say(ana, 'recebo 6000'), /uns R\$ 500 a mais do que recebe[\s\S]*guardar 50 por mês/);
  assert.equal(over.sessions[ana.phone].pendingAction, undefined, 'sem folga não pergunta qual meta quer');
});

test('dívida cara aparece antes da meta, e a renda variável usa o mínimo', async () => {
  const { say } = harness({ perfilFinanceiro: { dividas: { d: { jurosMensal: 12, saldo: 2000, tipo: 'cartao' } }, rendaMedia: 5000, rendaMinima: 3000, tipoRenda: 'variavel' } });

  assert.match(await say(ana, 'quanto devo guardar?'), /Com R\$ 3\.000 por mês[\s\S]*dívida com juros altos \(cartão, R\$ 2\.000\)/);
  assert.match(await say(ana, 'renda variável média 6000 mínimo 4000'), /^Anotado ✅ Para ver o seu plano: \*orientação financeira\*[\s\S]*Com R\$ 4\.000 por mês/);
});

test('o valor pode ser outro, e a meta vale também nos meses seguintes', async () => {
  const { clock, say, userValue } = harness({ perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 3000 } });

  await say(ana, 'quanto devo guardar?');
  assert.match(await say(ana, '250'), /R\$ 250 por mês/);
  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 2\.750 livres[\s\S]*Separei R\$ 250 para a sua meta/);

  clock.now = new Date('2027-01-15T15:00:00.000Z');
  assert.match(await say(ana, 'minha meta'), /R\$ 250,00/);
  assert.match(await say(ana, 'quanto posso gastar?'), /Separei R\$ 250 para a sua meta/);
  assert.match(await say(ana, 'cancelar meta'), /Meta cancelada/);
  assert.ok(!userValue(ana, 'perfilFinanceiro/metaMensal'));
  assert.doesNotMatch(await say(ana, 'quanto posso gastar?'), /para a sua meta/);
});

test('o que foi guardado sai da meta e do dinheiro livre, sem virar gasto', async () => {
  const { say, userValue } = harness({ perfilFinanceiro: { diaRecebimento: 5, metaMensal: 500, rendaMensal: 3000, reservaAtual: 1000 } });

  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 2\.500 livres/);
  assert.match(await say(ana, 'guardei 300'), /Você guardou \*R\$ 300\*\.\nNeste mês: R\$ 300 de R\$ 500\. Faltam R\$ 200/);
  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 2\.500 livres[\s\S]*Separei R\$ 200 para a sua meta/, 'guardar o combinado não muda o que está livre');
  assert.match(await say(ana, 'guardei 400 na reserva'), /Meta de R\$ 500 batida[\s\S]*Sua reserva agora tem R\$ 1\.400/);
  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 2\.300 livres/, 'guardou 200 além da meta');
  assert.match(await say(ana, 'tirei 100 da reserva'), /Sua reserva agora tem R\$ 1\.300/);
  assert.match(await say(ana, 'quanto já guardei?'), /R\$ 600[\s\S]*Reserva de emergência: R\$ 1\.300/);
  assert.equal(userValue(ana, 'gastos'), undefined);
});

test('desfazer tira o último valor guardado e devolve a reserva', async () => {
  const { say, userValue } = harness({ perfilFinanceiro: { reservaAtual: 1000 } });

  await say(ana, 'guardei 300 na reserva');
  assert.equal(userValue(ana, 'perfilFinanceiro/reservaAtual'), 1300);
  assert.match(await say(ana, 'desfazer guardado'), /Tirei o registro de R\$ 300/);
  assert.equal(userValue(ana, 'perfilFinanceiro/reservaAtual'), 1000);
  assert.match(await say(ana, 'desfazer guardado'), /Não há nada guardado/);
});

test('guardar não se confunde com gastar', () => {
  const action = (text) => parseSavingsCommand(text)?.action || null;

  assert.equal(action('guardei 300 na poupança'), 'saved');
  assert.equal(action('investi 500 no tesouro selic'), 'saved');
  assert.equal(action('coloquei 300 na caixinha'), 'saved');
  assert.equal(action('botei 300 na poupança'), 'saved');
  assert.equal(action('economizei 100 esse mês'), 'saved');
  assert.equal(action('quero guardar 500 por mês'), 'goal');
  ['coloca 300 na poupança', 'adicionar 100 na reserva', 'separei 300 reais'].forEach((text) => assert.equal(action(text), 'saved', text));
  ['economizei 50 no mercado', 'mandei 200 pra Bia', 'passei 80 no mercado', 'investi 500 em um curso', 'coloquei 50 de gasolina', 'transferi 200 para Bia', 'depositei 200',
    'quero economizar 500 esse mês', 'gastei 300', 'me ajude a economizar esse mês'].forEach((text) => assert.equal(action(text), null, text));
});

test('a meta do mês pode ser dita começando por "meta", e não vira gasto', async () => {
  for (const phrase of ['meta do mês 200', 'meta mensal de 200', 'definir meta do mês 200', 'minha meta do mês é 200', 'minha meta é guardar 200', 'coloca meta do mês 200']) {
    const { say, userValue } = harness();

    assert.match(await say(ana, phrase), /^Meta definida ✅ Guardar \*R\$ 200 por mês\*/, phrase);
    assert.equal(userValue(ana, 'perfilFinanceiro/metaMensal'), 200, phrase);
    assert.equal(userValue(ana, 'gastos'), undefined, phrase);
  }
});
