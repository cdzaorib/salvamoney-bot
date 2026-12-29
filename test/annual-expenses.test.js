'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { annualPlan, nextDue, parseAnnualExpense } = require('../src/bot/annual-expense');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { BANK, connectedEnv, fakePluggy, fromBank } = require('./helpers/fake-pluggy');

const { ana } = USERS;
const at = (iso) => new Date(`${iso}T15:00:00.000Z`);
const filled = (node) => Object.values(node || {}).filter(Boolean);

// Conversa com o relógio andando um minuto por mensagem, como na vida real.
function conversation(now = '2026-12-10', options = {}) {
  const { user = {}, ...rest } = options;
  const harness = createHarness({
    now: at(now),
    seed: baseSeed({ [ana.tag]: { perfilFinanceiro: { diaRecebimento: 5, idadeConfirmada: 'maior', rendaMensal: 4000 }, ...user } }),
    ...rest,
  });

  return {
    ...harness,
    goTo: (iso) => { harness.clock.now = at(iso); },
    say: async (text) => {
      harness.clock.now = new Date(harness.clock.now.getTime() + 60000);

      return await harness.say(ana, text);
    },
  };
}

test('entende a despesa anual escrita de vários jeitos', () => {
  const short = (text) => {
    const parsed = parseAnnualExpense(text);

    return parsed && (parsed.falta ? 'falta' : [parsed.nome, parsed.valor, parsed.dia, parsed.mes]);
  };

  assert.deepEqual(short('despesa anual IPVA 1800 em janeiro'), ['IPVA', 1800, 10, 1]);
  assert.deepEqual(short('despesa anual seguro do carro 2.400,00 em 15/03'), ['Seguro do carro', 2400, 15, 3]);
  assert.deepEqual(short('pago 900 de iptu todo ano dia 10/02'), ['IPTU', 900, 10, 2]);
  assert.deepEqual(short('matrícula da escola R$ 500 por ano, vence dia 5 de fevereiro'), ['Matrícula da escola', 500, 5, 2]);
  assert.equal(short('despesa anual ipva'), 'falta');
  ['gastei 30 no mercado', 'quanto pago de IPVA por ano?', 'ipva 1800', 'fechamento anual'].forEach((text) => assert.equal(short(text), null, text));
});

test('conta com o mês no futuro vira despesa anual ou meta, e nunca gasto de hoje', async () => {
  const chat = conversation('2026-09-25');
  const spent = () => filled(chat.userValue(ana, 'gastos')).flatMap(filled);

  assert.match(await chat.say('ipva 1200 em janeiro'), /\*IPVA\*: R\$ 1\.200 em janeiro, todo ano[^]*SIM/);
  await chat.say('sim');
  assert.deepEqual(filled(chat.userValue(ana, 'despesasAnuais')).map(({ mes, nome, valor }) => [nome, valor, mes]), [['IPVA', 1200, 1]]);

  assert.match(await chat.say('pago 900 de iptu todo ano'), /Em que mês vence \*IPTU\*\?/);
  assert.match(await chat.say('fevereiro'), /\*IPTU\* anotado: R\$ 900 por ano/);
  assert.match(await chat.say('passagem 800 em janeiro'), /Ainda não é gasto[^]*\*Passagem\*: R\$ 800 até 31\/01\/2027, uns R\$ 200 por mês/);
  assert.match(await chat.say('vou gastar 300 com dentista semana que vem'), /\*Dentista\*, R\$ 300, é para 02\/10: ainda não anotei/);
  assert.deepEqual(spent(), []);

  // O que já passou é gasto, com a data do mês citado.
  await chat.say('o ipva foi 1100 em janeiro');
  assert.deepEqual(spent().map(({ date, value }) => [date, value]), [['2026-01-31', 1100]]);
});

test('acha o próximo vencimento e divide o valor pelos salários até lá', () => {
  const ipva = { cents: 180000, dia: 10, id: 'x', mes: 3 };
  const saved = [{ cents: 45000, date: '2026-12-20', destino: 'anual', para: 'x' }];
  const plan = (savings) => annualPlan(ipva, { savings, since: '2026-12-05', today: '2026-12-22' });

  assert.equal(nextDue(ipva, '2027-04-05'), '2027-03-10');
  assert.equal(nextDue(ipva, '2027-04-15'), '2028-03-10');
  assert.equal(nextDue({ ...ipva, pagamento: { data: '2027-01-20' } }, '2027-01-25'), '2028-03-10');
  assert.deepEqual([plan([]).monthlyCents, plan([]).missingCents], [45000, 45000]);
  assert.deepEqual([plan(saved).monthlyCents, plan(saved).missingCents, plan(saved).remainingCents], [45000, 0, 135000]);
});

test('separa a parte do mês e para de cobrar quando a pessoa guarda', async () => {
  const { say } = conversation();
  const reply = await say('despesa anual IPVA 1800 em março');

  assert.match(reply, /\*IPVA\* anotado: R\$ 1\.800 por ano\. Vence em 10\/03\/2027 \(considerei o dia 10\)/);
  assert.match(reply, /guarde \*R\$ 450 por mês\*/);
  await say('meu saldo é 3000');
  assert.match(await say('quanto posso gastar?'), /R\$ 2\.550 livres[\s\S]+Guardar para IPVA · R\$ 450,00/);
  assert.match(await say('guardei 450 para o IPVA'), /Você já tem R\$ 450 de R\$ 1\.800\. Faltam R\$ 1\.350 até 10\/03\/2027/);

  const after = await say('quanto posso gastar?');

  assert.match(after, /R\$ 2\.550 livres/);
  assert.doesNotMatch(after, /Guardar para IPVA/);
  assert.match(await say('minhas despesas anuais'), /Guardado: R\$ 450\. A parte deste mês já está guardada/);
  // Reserva com destino não conta como meta de economia do mês.
  assert.match(await say('quanto já guardei?'), /Neste mês você já guardou R\$ 0[\s\S]+Para despesas anuais: R\$ 450/);
});

test('o pagamento usa a reserva, marca o próximo ano e volta atrás se for apagado', async () => {
  const { say, userValue } = conversation('2027-01-08');

  await say('despesa anual IPVA 1800 em janeiro');
  await say('guardei 300 para o IPVA');
  assert.match(await say('paguei o ipva'), /Foi R\$ 1\.800\? Responda \*SIM\*/);

  const paid = await say('1900');

  assert.match(paid, /✅ (?:Anot|Pronto, anot)[\s\S]+Transporte[\s\S]+\*IPVA\* deste ano: pago ✅ Usei R\$ 300/);
  assert.match(paid, /O próximo é em 10\/01\/2028\. Para não apertar, guarde \*R\$ 147 por mês\*/);
  assert.match(await say('paguei o ipva'), /já está anotado/);
  assert.equal(filled(userValue(ana, 'economias')).reduce((total, { valor }) => total + valor, 0), 0);
  await say('apagar último');
  assert.match(await say('despesas anuais'), /\*IPVA\* · R\$ 1\.800 · 10\/01\/2027\nGuardado: R\$ 300/);
  assert.equal(filled(userValue(ana, 'economias')).length, 1);
});

test('no carnê, cada parcela sai da reserva e o valor livre não muda', async () => {
  const { goTo, say } = conversation();
  const free = async () => (await say('quanto posso gastar?')).match(/R\$ ([\d.]+) livres/)[1];

  await say('despesa anual IPVA 1800 em janeiro');
  await say('guardei 1800 para o IPVA');
  goTo('2027-01-09');

  const first = await say('paguei 600 de ipva');

  assert.match(first, /1ª de 3 parcelas paga ✅ Usei R\$ 600/);
  assert.match(first, /Os outros R\$ 1\.200 guardados ficam para as próximas parcelas/);
  assert.match(first, /Se R\$ 600 era o valor todo, envie: \*IPVA foi à vista\*/);
  goTo('2027-02-08');
  await say('meu saldo é 3000');

  const before = await free();

  assert.match(await say('paguei 600 de ipva'), /mais uma parcela paga ✅ Usei R\$ 600/);
  assert.equal(await free(), before);
});

test('sem reserva, a próxima parcela do carnê entra nas contas; à vista, não', async () => {
  const { goTo, say, userValue } = conversation('2027-01-09');

  await say('despesa anual IPVA 1800 em janeiro');
  await say('paguei 600 de ipva');
  goTo('2027-02-06');
  await say('meu saldo é 3000');
  assert.match(await say('quanto posso gastar?'), /09\/02 · IPVA \(2 de 3\) · R\$ 600,00/);
  assert.match(await say('ipva foi à vista'), /custou R\$ 600, à vista/);
  assert.doesNotMatch(await say('quanto posso gastar?'), /2 de 3/);
  assert.equal(filled(userValue(ana, 'despesasAnuais'))[0].valor, 600);
  assert.match(await say('minhas assinaturas'), /Ainda não encontrei/);
});

test('o pagamento que veio do banco é reconhecido e avisado', async () => {
  const { fetchImpl } = fakePluggy({ accounts: [BANK], pages: [[fromBank('i1', 'IPVA SP 2027', -1750, '2027-01-07')]] });
  const { say } = conversation('2027-01-08', {
    env: connectedEnv(ana),
    fetchImpl,
    user: { despesasAnuais: { a1: { dia: 10, mes: 1, nome: 'IPVA', valor: 1800 } } },
  });

  // Já saiu da conta: não pode ser separado de novo.
  assert.doesNotMatch(await say('quanto posso gastar?'), /10\/01 · IPVA/);
  await say('conciliar banco');
  await say('sim');
  assert.match(await say('fechamento semanal'), /\*IPVA\* deste ano: pago ✅/);
});

test('o imposto sai do banco com o nome da prefeitura ou da Sefaz', async () => {
  const user = { despesasAnuais: { a: { dia: 14, mes: 12, nome: 'IPTU', valor: 1200 }, b: { dia: 14, mes: 12, nome: 'IPVA', valor: 1800 } } };
  const paid = async (...rows) => {
    const { fetchImpl } = fakePluggy({ accounts: [BANK], pages: [rows.map(([name, value], index) => fromBank(`i${index}`, name, -value, '2026-12-14'))] });
    const { say } = conversation('2026-12-15', { env: connectedEnv(ana), fetchImpl, user });
    const before = await say('quanto posso gastar?');

    await say('conciliar banco');
    await say('sim');

    return { before, list: await say('despesas anuais') };
  };
  const whole = await paid(['PREFEITURA MUN SAO PAULO', 1200], ['SEFAZ SP', 600]);

  assert.doesNotMatch(whole.before, /IPTU|IPVA/);
  assert.match(whole.list, /\*IPTU\* deste ano: pago ✅[^]*\*IPVA\* deste ano: 1ª de 3 parcelas paga/);
  assert.match((await paid(['PREFEITURA MUN SAO PAULO', 85], ['DETRAN SP', 160])).before, /14\/12 · IPTU · R\$ 1\.200,00/, 'uma taxa não é o imposto');
});

test('vencida sem pagamento avisa, e apagar mantém o dinheiro nas economias', async () => {
  const { goTo, say, userValue } = conversation();

  await say('despesa anual seguro do carro 1200 em 10/01');
  await say('guardei 500 para o seguro do carro');
  goTo('2027-01-15');
  assert.match(await say('despesas anuais'), /Venceu em 10\/01\/2027 e não achei o pagamento/);
  assert.match(await say('usei 600 do seguro do carro'), /não dá para tirar R\$ 600/);
  assert.match(await say('usei 100 do seguro do carro'), /Ficaram R\$ 400/);
  assert.match(await say('apagar despesa anual seguro do carro'), /Os R\$ 400 que você guardou continuam nas suas economias/);
  assert.deepEqual(filled(userValue(ana, 'economias')).map(({ destino }) => destino), ['geral', 'geral']);
  assert.match(await say('despesas anuais'), /Você ainda não tem despesas anuais/);
});

test('mudar o valor atualiza a mesma despesa', async () => {
  const { say, userValue } = conversation();

  await say('despesa anual IPVA 1800 em janeiro');
  assert.match(await say('ipva 2000 todo ano em janeiro'), /\*IPVA\* atualizado: R\$ 2\.000/);
  assert.equal(filled(userValue(ana, 'despesasAnuais')).length, 1);
  assert.match(await say('despesa anual'), /Mande o nome, o valor e quando vence/);
});
