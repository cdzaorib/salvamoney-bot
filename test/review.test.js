'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { findDuplicates } = require('../src/bot/duplicate-finder');
const { baseSeed, createHarness, USERS } = require('./helpers/assistant-harness');
const { BANK, CARD, connectedEnv, fakePluggy, fromBank, onCard } = require('./helpers/fake-pluggy');

const { ana } = USERS;
const NOW = new Date('2026-12-22T15:00:00.000Z');

const expense = (id, desc, value, date, fields = {}) => ({
  [id]: { cat: 'Outros', createdAt: `${date}T12:00:00.000Z`, date, desc, origem: 'texto', value, ...fields },
});
const plan = (parcelaId, desc, value, total, dates, fields = {}) => Object.assign({}, ...dates.map((date, index) =>
  expense(`${parcelaId}_${index + 1}`, `${desc} (${index + 1}/${total}x)`, value, date, {
    origem: 'bot', parcelaId, parcelaNum: index + 1, parcelaTotal: total, ...fields,
  })));

function byMonth(expenses) {
  const months = {};

  Object.entries(expenses).forEach(([id, item]) => {
    const key = `${item.date.slice(0, 4)}_${Number(item.date.slice(5, 7)) - 1}`;

    months[key] = { ...months[key], [id]: item };
  });

  return months;
}

function setup(expenses, { userData = {}, ...options } = {}) {
  const harness = createHarness({
    now: NOW, seed: baseSeed({ [ana.tag]: { gastos: byMonth(expenses), ...userData } }), ...options,
  });

  return {
    ...harness,
    ids: () => Object.values(harness.userValue(ana, 'gastos') || {})
      .flatMap((month) => Object.entries(month || {})).filter(([, item]) => item).map(([id]) => id).sort(),
  };
}

const find = (expenses, options) => findDuplicates(Object.entries(expenses).map(([id, item]) => ({ id, ...item })), options)
  .map(({ itens, tipo }) => [tipo, itens.map(({ id }) => id)]);

test('tem parcela duplicada? acha o mesmo parcelamento cadastrado duas vezes e deixa um', async () => {
  const dates = ['2026-11-10', '2026-12-10', '2027-01-10'];
  const { ids, say } = setup({
    ...plan('tv1', 'TV Samsung', 400, 3, dates), ...plan('tv2', 'tv samsung', 400, 3, dates),
  });
  const question = await say(ana, 'verifica se tem parcela duplicada?');

  assert.match(question, /1 de 1\* · Esse parcelamento está duas vezes\?/);
  assert.match(question, /A\) TV Samsung · 3x de R\$ 400,00/);
  assert.match(await say(ana, '1'), /Juntei os dois parcelamentos.*\n\n.*Revisão concluída!\*\nR\$ 1\.200,00 deixaram de ser contados duas vezes/s);
  assert.deepEqual(ids(), ['tv1_1', 'tv1_2', 'tv1_3']);
  assert.match(await say(ana, 'desfazer revisão'), /Desfiz a última resposta/);
  assert.equal(ids().length, 6);
});

test('juntar parcelamentos aproveita a parcela que só um deles tem', async () => {
  const { ids, say, userValue } = setup({
    ...plan('a', 'Sofá', 200, 4, ['2026-11-10', '2026-12-10', '2027-01-10']),
    ...plan('b', 'Sofa', 200, 4, ['2026-11-10', '2026-12-10', '2027-01-10', '2027-02-10']),
  });

  await say(ana, 'revisar');
  await say(ana, 'sim');
  assert.deepEqual(ids(), ['a_1', 'a_2', 'a_3', 'b_4']);
  assert.equal(userValue(ana, 'gastos/2027_1/b_4').parcelaId, 'a');
});

test('compra lançada inteira e também parcelada conta só as parcelas', async () => {
  const { ids, say } = setup({
    ...expense('cheia', 'geladeira', 1200, '2026-12-09'),
    ...plan('g', 'Geladeira', 400, 3, ['2026-12-10', '2027-01-10', '2027-02-10']),
  });

  assert.match(await say(ana, 'parcelas duplicadas'), /A compra entrou inteira e também parcelada\?/);
  assert.match(await say(ana, '1'), /Tirei o valor cheio/);
  assert.deepEqual(ids(), ['g_1', 'g_2', 'g_3']);
});

test('resposta "são diferentes" não volta a perguntar', async () => {
  const { ids, say } = setup({
    ...expense('a', 'Farmácia', 80, '2026-12-20'), ...expense('b', 'farmacia', 80, '2026-12-20', { createdAt: '2026-12-20T20:00:00.000Z' }),
  });

  assert.match(await say(ana, 'compra duplicada'), /Esse gasto está duas vezes\?/);
  assert.match(await say(ana, '2'), /não pergunto de novo/);
  assert.equal(ids().length, 2);
  assert.match(await say(ana, 'revisar'), /Seus números estão limpos/);
});

test('deixar para depois segue a fila e pode ser retomado', async () => {
  const { ids, say, sessions } = setup({
    ...expense('a', 'Farmácia', 80, '2026-12-20'), ...expense('b', 'farmacia', 80, '2026-12-20'),
    ...expense('c', 'Livraria', 60, '2026-12-19'), ...expense('d', 'livraria', 60, '2026-12-19'),
  });

  assert.match(await say(ana, 'revisar'), /1 de 2/);
  assert.match(await say(ana, '3'), /deixei para depois\.\n\n.*2 de 2/s);
  assert.match(await say(ana, '9'), /número de 1 a 3/);
  // Outra mensagem no meio da revisão continua funcionando.
  assert.match(await say(ana, 'uber 12,50'), /uber\* registrado/);
  assert.match(await say(ana, '1'), /1 caso ficou para depois/);
  assert.equal(ids().length, 4);
  assert.equal(sessions[ana.phone].pendingAction, undefined);
  assert.match(await say(ana, 'revisar'), /1 de 1/);
  assert.match(await say(ana, 'parar'), /Parei por aqui/);
});

test('não acusa o que costuma se repetir de verdade', () => {
  assert.deepEqual(find({
    ...expense('u1', 'uber', 23.45, '2026-12-20', { cat: 'Transporte' }),
    ...expense('u2', 'uber', 23.45, '2026-12-20', { cat: 'Transporte', createdAt: '2026-12-20T22:00:00.000Z' }),
    ...expense('m1', 'mercado', 50, '2026-12-10'), ...expense('m2', 'mercado', 50, '2026-12-17'),
    ...plan('p', 'Curso', 100, 2, ['2026-12-05', '2027-01-05']), ...plan('q', 'Bicicleta', 100, 2, ['2026-12-05', '2027-01-05']),
    ...expense('n1', 'Netflix', 44.9, '2026-11-12', { bancoId: 'x', origem: 'banco' }),
    ...expense('n2', 'Netflix', 44.9, '2026-12-12', { bancoId: 'y', origem: 'banco' }),
  }), []);
});

test('duas cobranças iguais no banco viram alerta de cobrança repetida', async () => {
  const { say } = setup({
    ...expense('a', 'Hotel Central', 350, '2026-12-20', { bancoId: 'x', origem: 'banco' }),
    ...expense('b', 'Hotel Central', 350, '2026-12-20', { bancoId: 'y', origem: 'banco' }),
  });

  assert.match(await say(ana, 'revisar'), /A loja cobrou duas vezes\?/);
  assert.match(await say(ana, '2'), /peça o estorno/);
});

test('pagamento de fatura digitado não soma de novo quando as compras já estão aqui', async () => {
  const { ids, say, userValue } = setup({ ...expense('a', 'Livraria', 60, '2026-12-10', { conta: 'cartao' }) });

  assert.match(await say(ana, 'paguei 1200 fatura nubank'), /Não somei nos gastos/);
  assert.deepEqual(ids(), ['a']);
  assert.equal(Object.values(userValue(ana, 'pagamentosFatura'))[0].valor, 1200);
  assert.match(await say(ana, 'contar fatura como gasto'), /fatura nubank\* registrado/);
  assert.equal(ids().length, 2);
  assert.match(await say(ana, 'paguei 900 fatura nubank'), /registrado/);
  assert.match(await say(ana, 'não contar fatura como gasto'), /só as compras contam/);
  assert.match(await say(ana, 'paguei 800 fatura nubank'), /Não somei/);
});

test('sem compras do cartão o bot pergunta uma vez e lembra a resposta', async () => {
  const first = setup({});

  assert.match(await first.say(ana, 'paguei 1200 fatura do cartão'), /Você já anota aqui as compras desse cartão\?/);
  assert.deepEqual(first.ids(), []);
  assert.match(await first.say(ana, '2'), /registrado.*próximas faturas como gasto/s);
  assert.equal(first.ids().length, 1);
  assert.match(await first.say(ana, 'paguei 500 fatura do cartão'), /registrado/);

  const second = setup({});

  await second.say(ana, 'paguei 1200 fatura nubank');
  assert.match(await second.say(ana, '1'), /Não somei nos gastos/);
  assert.match(await second.say(ana, 'paguei 700 fatura nubank'), /Não somei nos gastos/);
  assert.deepEqual(second.ids(), []);
});

test('conta de telefone com a palavra fatura continua sendo gasto', async () => {
  const { ids, say } = setup({ ...expense('a', 'Livraria', 60, '2026-12-10', { conta: 'cartao' }) });

  assert.match(await say(ana, 'paguei 99 fatura claro'), /registrado/);
  assert.equal(ids().length, 2);
});

test('fatura que já entrou como gasto aparece na revisão', async () => {
  const { ids, say, userValue } = setup({
    ...expense('compra', 'Livraria', 60, '2026-12-02', { conta: 'cartao' }), ...expense('fatura', 'fatura nubank', 60, '2026-12-10'),
  });

  assert.match(await say(ana, 'revisar'), /Isso é o pagamento da fatura\?/);
  await say(ana, '1');
  assert.deepEqual(ids(), ['compra']);
  assert.equal(userValue(ana, 'pagamentosFatura/fatura').valor, 60);
});

test('avisa na hora quando o gasto digitado já veio do banco', async () => {
  const { say } = setup({ ...expense('b', 'Padaria do Ze', 18.5, '2026-12-21', { bancoId: 'x', origem: 'banco' }) });

  assert.match(await say(ana, 'padaria 18,50'), /já veio do banco em 21\/12 como \*Padaria do Ze\*/);
  assert.match(await say(ana, 'revisar'), /veio do banco.*anotado por você|anotado por você.*veio do banco/s);
  assert.match(await say(ana, 'sim'), /R\$ 18,50 deixaram de ser contados/);
  assert.doesNotMatch(await say(ana, 'padaria 7'), /veio do banco/);
});

test('gasto digitado sem os centavos também é comparado com o que já veio do banco', async () => {
  const fromBankAt = (id, desc, value, cat) => expense(id, desc, value, '2026-12-22', { bancoId: id, cat, origem: 'banco' });
  const { ids, say } = setup({
    ...fromBankAt('m', 'Supermercado Bom Dia', 92.35, 'Alimentação'), ...fromBankAt('r', 'Restaurante Sabor', 32.47, 'Alimentação'),
  });

  assert.match(await say(ana, 'mercado 92'), /Uma compra de R\$ 92,35 já veio do banco em 22\/12 como \*Supermercado Bom Dia\*/);
  assert.doesNotMatch(await say(ana, 'remédio 32'), /veio do banco/);
  assert.match(await say(ana, 'revisar'), /1 de 1.*R\$ 92,35 · veio do banco|1 de 1.*R\$ 92,00 · anotado por você/s);
  assert.match(await say(ana, 'sim'), /tirei R\$ 92,00 repetidos/);
  assert.equal(ids().length, 3);
  assert.ok(ids().includes('m'));
});

test('ao juntar com a fatura em CSV, fica o nome anotado e o valor exato', async () => {
  const { ids, say, userValue } = setup({
    ...expense('nota', 'mercado', 92, '2026-12-20'),
    ...expense('csv', 'Supermercado Bom Dia', 92.35, '2026-12-20', { cat: 'Alimentação', faturaId: 'csv', origem: 'fatura_csv' }),
  });

  await say(ana, 'revisar');
  await say(ana, 'sim');
  assert.deepEqual(ids(), ['nota']);

  const { cat, desc, faturaId, value } = userValue(ana, 'gastos/2026_11/nota');

  assert.deepEqual({ cat, desc, faturaId, value }, { cat: 'Alimentação', desc: 'mercado', faturaId: 'csv', value: 92.35 });
});

test('fatura em CSV pergunta sobre a possível repetida e reserva as parcelas seguintes', async () => {
  const { ids, say, userValue } = setup({ ...expense('posto', 'gasolina', 150, '2026-12-12', { cat: 'Transporte' }) });
  const preview = await say(ana, [
    'prévia fatura', 'data;descricao;valor', '12/12/2026;AUTO CENTER LUZ;150,00', '05/12/2026;MAGAZINE LUIZA 3/5;120,00',
  ].join('\n'));

  assert.match(preview, /1 compra\(s\) nova\(s\) · R\$ 120,00/);
  assert.match(preview, /Possíveis duplicatas para você confirmar: 1/);
  assert.match(await say(ana, 'sim'), /Importei 1 compra.*É a mesma compra\?.*Fatura: 12\/12/s);
  assert.match(await say(ana, '1'), /gasolina\* fica uma vez só/);
  assert.equal(ids().length, 4);
  assert.equal(userValue(ana, 'gastos/2026_11/posto').conta, 'cartao');
  assert.ok(Object.values(userValue(ana, 'gastos/2027_1'))[0].previsto);
  assert.match(await say(ana, 'desfazer importação'), /1 compra\(s\) saíram/);
  assert.deepEqual(ids(), ['posto']);
});

test('fatura em CSV acerta os centavos do que foi anotado de cabeça', async () => {
  const { ids, say, userValue } = setup({ ...expense('nota', 'mercado', 92, '2026-12-20') });

  await say(ana, 'prévia fatura\ndata;descricao;valor\n20/12/2026;Supermercado Bom Dia;92,35\n21/12/2026;Livraria Azul;60,00');
  assert.match(await say(ana, 'sim'), /Importei 1 compra.*Valor exato pela fatura: mercado R\$ 92 → R\$ 92,35\./s);
  assert.equal(ids().length, 2);
  assert.equal(userValue(ana, 'gastos/2026_11/nota').value, 92.35);
  await say(ana, 'desfazer importação');
  assert.equal(userValue(ana, 'gastos/2026_11/nota').value, 92);
});

test('fatura só com compras já anotadas mostra os centavos antes de acertar e pode ser desfeita', async () => {
  const { ids, say, userValue } = setup({ ...expense('nota', 'mercado', 92, '2026-12-20') });
  const value = () => userValue(ana, 'gastos/2026_11/nota').value;
  const csv = 'prévia fatura\ndata;descricao;valor\n20/12/2026;Supermercado Bom Dia;92,35';

  assert.match(await say(ana, csv), /0 compra\(s\) nova\(s\).*Valor exato pela fatura: mercado R\$ 92 → R\$ 92,35\..*Responda \*SIM\*/s);
  assert.equal(value(), 92);
  assert.match(await say(ana, 'sim'), /Acertei os valores pela fatura.*desfazer importação/);
  assert.equal(value(), 92.35);
  assert.deepEqual(ids(), ['nota']);
  assert.doesNotMatch(await say(ana, csv), /SIM/);
  assert.match(await say(ana, 'desfazer importação'), /voltou a ficar como antes/);
  assert.equal(value(), 92);
});

test('a mesma compra vinda da fatura e depois do banco fica uma vez só', async () => {
  const { fetchImpl } = fakePluggy({
    accounts: [CARD, BANK],
    pages: [[
      onCard('a', 'PADARIA DO ZE', 18.5, '2026-12-20'), fromBank('luz', 'ENEL DISTRIBUICAO', -120, '2026-12-08'),
    ]],
  });
  const { ids, say } = setup({}, { env: connectedEnv(ana), fetchImpl });

  await say(ana, 'prévia fatura\ndata;descricao;valor\n20/12/2026;Padaria do Ze;18,50');
  await say(ana, 'sim');
  assert.match(await say(ana, 'conciliar banco'), /1 compra já estava.*1 compra nova/s);
  await say(ana, 'sim');
  assert.equal(ids().length, 2);
});
