'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseSyncCommand } = require('../src/bot/bank-sync-service');
const { createHarness, USERS } = require('./helpers/assistant-harness');
const { BANK, CARD, connectedEnv, connection, fakePluggy, fromBank, installment, onCard } = require('./helpers/fake-pluggy');

const { ana, bia, carlos } = USERS;
const TODAY = new Date('2026-12-22T15:00:00.000Z');

function setup(movements, { accounts = [CARD, BANK], env = connectedEnv(ana), now = TODAY, ...world } = {}) {
  const state = { accounts, pages: [movements], ...world };
  const fake = fakePluggy(state);
  const harness = createHarness({ env, fetchImpl: fake.fetchImpl, now });

  return {
    ...harness,
    calls: fake.calls,
    // Todos os lançamentos do usuário, de qualquer mês.
    expenses: (user = ana) => Object.values(harness.userValue(user, 'gastos') || {})
      .flatMap((month) => Object.entries(month || {})).filter(([, item]) => item)
      .map(([id, item]) => ({ id, ...item })).sort((a, b) => a.date.localeCompare(b.date)),
    world: state,
  };
}

const summary = (expenses) => expenses.map(({ date, desc, value }) => [date, desc, value]);

test('a conciliação aceita o jeito comum de pedir', () => {
  for (const text of ['conciliar banco', 'sincroniza com meu banco', 'puxa minhas compras do nubank', 'importa meus gastos do banco inter', 'atualizar cartão', 'puxa o extrato da caixa']) {
    assert.deepEqual(parseSyncCommand(text), { action: 'sync', days: null }, text);
  }

  assert.equal(parseSyncCommand('conciliar banco dos últimos 60 dias').days, 60);

  for (const text of ['atualizar minha renda', 'importar fatura', 'sincronizar cobranças', 'atualizar conta de luz', 'revisar gastos']) {
    assert.equal(parseSyncCommand(text), null, text);
  }
});

test('mostra a prévia e só lança depois do SIM', async () => {
  const { expenses, say } = setup([onCard('a', 'PADARIA DO ZE', 18.5, '2026-12-20')]);
  const preview = await say(ana, 'conciliar banco');

  assert.match(preview, /1 compra nova\*: R\$ 18,50/);
  assert.match(preview, /Responda \*SIM\*/);
  assert.deepEqual(expenses(), []);
  assert.match(await say(ana, 'não'), /não lancei nada/);
  assert.deepEqual(expenses(), []);
  await say(ana, 'conciliar banco');
  assert.match(await say(ana, 'sim'), /Lancei 1 compra \(R\$ 18,50\)/);
  assert.deepEqual(summary(expenses()), [['2026-12-20', 'Padaria do Ze', 18.5]]);
  assert.equal(expenses()[0].cat, 'Alimentação');
});

test('avisar depois que pagou a fatura não repete o que o banco já mostrou', async () => {
  const { expenses, say, userValue, world } = setup([
    onCard('a', 'PADARIA DO ZE', 18.5, '2026-12-20'),
    fromBank('f', 'PAGAMENTO DE FATURA NUBANK', -850, '2026-12-12', { category: 'Credit card payment' }),
  ]);

  await say(ana, 'recebo 4000 todo dia 5');
  await say(ana, 'conciliar banco');
  await say(ana, 'sim');

  const before = await say(ana, 'quanto posso gastar?');

  assert.match(await say(ana, 'paguei a fatura 850'), /O banco já mostrou esse pagamento em 12\/12: R\$ 850,00\. Não precisa anotar\./);
  assert.equal(userValue(ana, 'pagamentosFatura'), undefined);
  assert.equal(await say(ana, 'quanto posso gastar?'), before);
  // Outro valor ainda não apareceu no banco: fica anotado e sai do saldo.
  assert.match(await say(ana, 'paguei a fatura 300'), /Anotei o pagamento/);
  assert.equal(Object.values(userValue(ana, 'pagamentosFatura'))[0].valor, 300);

  // Com o banco fora do ar, o pagamento é anotado como sempre.
  world.fail = () => true;
  assert.match(await say(ana, 'paguei a fatura 120 dia 21'), /Anotei o pagamento/);
  assert.deepEqual(summary(expenses()), [['2026-12-20', 'Padaria do Ze', 18.5]]);
});

test('fatura paga, transferência própria e investimento não viram gasto', async () => {
  const { expenses, say } = setup([
    onCard('compra', 'RESTAURANTE SABOR', 80, '2026-12-03'),
    onCard('pagamento', 'Pagamento recebido', -950, '2026-12-10', { type: 'CREDIT' }),
    fromBank('fatura', 'BOLETO NU PAGAMENTOS SA', -950, '2026-12-10', { operationType: 'BOLETO' }),
    fromBank('propria', 'PIX ENVIADO', -300, '2026-12-11', { category: 'Same person transfer' }),
    fromBank('cdb', 'APLICACAO CDB', -200, '2026-12-12'),
  ]);
  const preview = await say(ana, 'conciliar banco');

  assert.match(preview, /Fora da conta\* \(3 movimentações/);
  assert.match(preview, /R\$ 950,00 · fatura do cartão/);
  await say(ana, 'sim');
  assert.deepEqual(summary(expenses()), [['2026-12-03', 'Restaurante Sabor', 80]]);
});

test('liga o que já estava anotado em vez de lançar de novo', async () => {
  const { expenses, say } = setup([onCard('a', 'UBER *TRIP', 23.45, '2026-12-22')]);

  await say(ana, 'uber 23,45');

  const reply = await say(ana, 'conciliar banco');

  assert.match(reply, /1 compra já estava no SalvaMoney/);
  assert.match(reply, /nada novo para lançar/);
  assert.equal(expenses().length, 1);
  assert.equal(expenses()[0].desc, 'uber');
  assert.equal(expenses()[0].conta, 'cartao');
  assert.ok(expenses()[0].bancoId);
});

test('valor anotado sem os centavos é ligado e fica com o valor do banco', async () => {
  const { expenses, say } = setup([
    onCard('a', 'SUPERMERCADO BOM DIA', 92.35, '2026-12-22'),
    onCard('b', 'RESTAURANTE SABOR', 32.47, '2026-12-22'),
    onCard('c', 'LOJA XPTO', 79.9, '2026-12-22'),
  ]);

  await say(ana, 'gastei 92 no mercado');
  await say(ana, 'almoço 32');
  await say(ana, 'presente 80');

  const preview = await say(ana, 'conciliar banco');

  assert.match(preview, /2 compras já estavam no SalvaMoney/);
  assert.match(preview, /Valor exato pelo banco: mercado R\$ 92 → R\$ 92,35, almoço R\$ 32 → R\$ 32,47\./);
  // Sem nome nem categoria em comum, pergunta antes de juntar.
  assert.match(preview, /É a mesma compra\?.*Banco: 22\/12 · Loja Xpto · R\$ 79,90.*Você anotou: 22\/12 · presente · R\$ 80,00/s);
  assert.match(await say(ana, 'sim'), /\*presente\* fica uma vez só, com o valor exato: R\$ 79,90/);
  assert.deepEqual(expenses().map(({ desc, value }) => [desc, value]).sort(), [['almoço', 32.47], ['mercado', 92.35], ['presente', 79.9]]);
  assert.match(await say(ana, 'conciliar banco'), /nada novo para lançar/);
  assert.equal(expenses().length, 3);
});

test('desfazer uma conciliação que só ligou compras devolve o valor anotado', async () => {
  const { expenses, say } = setup([onCard('a', 'SUPERMERCADO BOM DIA', 92.35, '2026-12-22')]);

  await say(ana, 'gastei 92 no mercado');
  await say(ana, 'conciliar banco');
  assert.deepEqual(expenses().map(({ bancoId, value }) => [Boolean(bancoId), value]), [[true, 92.35]]);
  assert.match(await say(ana, 'desfazer conciliação'), /O que você anotou voltou a ficar como antes/);
  assert.deepEqual(expenses().map(({ bancoId, value }) => [Boolean(bancoId), value]), [[false, 92]]);
});

test('conferir de novo não duplica nem traz de volta o que o usuário apagou', async () => {
  const { expenses, say } = setup([
    onCard('a', 'PADARIA DO ZE', 18.5, '2026-12-20'), onCard('b', 'LIVRARIA CENTRAL', 70, '2026-12-21'),
  ]);

  await say(ana, 'conciliar banco');
  await say(ana, 'sim');
  await say(ana, 'apagar livraria');
  await say(ana, '1');
  assert.equal(expenses().length, 1);
  assert.match(await say(ana, 'conciliar banco'), /nada novo para lançar/);
  assert.equal(expenses().length, 1);
});

test('parcela real substitui a prevista e mantém a categoria escolhida', async () => {
  const { clock, expenses, firebase, say, world } = setup([
    onCard('p3', 'MAGAZINE LUIZA PARC 03/05', 120, '2026-12-05', installment(3, 5, '2026-10-05')),
  ]);

  await say(ana, 'conciliar banco');
  await say(ana, 'sim');
  assert.deepEqual(summary(expenses()), [
    ['2026-12-05', 'Magalu (3/5x)', 120], ['2027-01-05', 'Magalu (4/5x)', 120], ['2027-02-05', 'Magalu (5/5x)', 120],
  ]);

  const forecast = expenses()[1];

  firebase.data.grupos.SALVAMONEY.usuarios[ana.tag].gastos['2027_0'][forecast.id].cat = 'Moradia';
  clock.now = new Date('2027-01-08T15:00:00.000Z');
  world.pages[0].push(onCard('p4', 'MAGAZINE LUIZA PARC 04/05', 119.98, '2027-01-06', installment(4, 5, '2026-10-05')));
  assert.match(await say(ana, 'conciliar banco'), /2 compras já estavam/);
  assert.deepEqual(summary(expenses()), [
    ['2026-12-05', 'Magalu (3/5x)', 120], ['2027-01-06', 'Magalu (4/5x)', 119.98], ['2027-02-05', 'Magalu (5/5x)', 120],
  ]);

  const [, real] = expenses();

  assert.equal(real.cat, 'Moradia');
  assert.equal(real.previsto, undefined);
  assert.equal(real.parcelaId, forecast.parcelaId);
});

test('parcela prevista que o banco não cobrou pode sair junto com as próximas', async () => {
  const { clock, expenses, say } = setup([
    onCard('p3', 'MAGAZINE LUIZA PARC 03/06', 120, '2026-12-05', installment(3, 6, '2026-10-05')),
  ]);

  await say(ana, 'conciliar banco');
  await say(ana, 'sim');
  clock.now = new Date('2027-01-10T15:00:00.000Z');
  assert.match(await say(ana, 'conciliar banco'), /nada novo para lançar/);
  clock.now = new Date('2027-01-20T15:00:00.000Z');
  assert.match(await say(ana, 'conciliar banco'), /Essa parcela foi cancelada ou antecipada\?\n🏦 05\/01 · Magalu \(4\/6x\)/);
  assert.match(await say(ana, 'sim'), /Tirei 3 parcelas previstas de \*Magalu\*/);
  assert.deepEqual(summary(expenses()), [['2026-12-05', 'Magalu (3/6x)', 120]]);
});

test('renovar a autorização troca os identificadores e não relança nada', async () => {
  const { expenses, say, world } = setup([
    onCard('a', 'PADARIA DO ZE', 18.5, '2026-12-20'), fromBank('b', 'PIX ENVIADO', -90, '2026-12-19', {
      paymentData: { paymentMethod: 'PIX', receiver: { name: 'Maria Doceira' } },
    }),
  ]);

  await say(ana, 'conciliar banco');
  await say(ana, 'sim');

  const before = summary(expenses());

  world.accounts = [{ ...CARD, id: 'card2' }, { ...BANK, id: 'bank2' }];
  world.pages = [world.pages[0].map((row) => ({ ...row, accountId: `${row.accountId}2`, id: `${row.id}-novo` }))];
  assert.match(await say(ana, 'conciliar banco'), /nada novo para lançar/);
  assert.deepEqual(summary(expenses()), before);
  // O histórico anterior usava os ids antigos: desfazer agora perderia as compras de vez.
  assert.match(await say(ana, 'desfazer conciliação'), /Não há conciliação recente/);
  assert.deepEqual(summary(expenses()), before);
});

test('pré-autorização cancelada vira pergunta depois de alguns dias', async () => {
  const { clock, expenses, say, world } = setup([
    onCard('hotel', 'HOTEL CENTRAL', 500, '2026-12-20', { status: 'PENDING' }), onCard('b', 'LIVRARIA', 70, '2026-12-20'),
  ]);

  await say(ana, 'conciliar banco');
  await say(ana, 'sim');
  world.pages[0].shift();
  clock.now = new Date('2026-12-23T15:00:00.000Z');
  assert.match(await say(ana, 'conciliar banco'), /nada novo/);
  clock.now = new Date('2026-12-28T15:00:00.000Z');
  assert.match(await say(ana, 'conciliar banco'), /Essa compra foi cancelada\?/);
  assert.match(await say(ana, '1'), /Tirei \*Hotel Central\*/);
  assert.deepEqual(summary(expenses()), [['2026-12-20', 'Livraria', 70]]);
  assert.match(await say(ana, 'conciliar banco'), /nada novo/);
});

test('compra anotada inteira e parcelada no banco pode ser trocada pelas parcelas', async () => {
  const { expenses, say } = setup([
    onCard('p1', 'CASAS BAHIA 01/03', 400, '2026-12-22', installment(1, 3, '2026-12-22')),
  ]);

  await say(ana, 'geladeira 1200');
  assert.match(await say(ana, 'conciliar banco'), /Essa compra foi parcelada\?/);
  assert.match(await say(ana, '1'), /Troquei \*geladeira\* de R\$ 1\.200,00 por 3x de R\$ 400,00/);
  assert.deepEqual(summary(expenses()), [
    ['2026-12-22', 'geladeira (1/3x)', 400], ['2027-01-22', 'geladeira (2/3x)', 400], ['2027-02-22', 'geladeira (3/3x)', 400],
  ]);
});

test('boleto para o emissor do cartão vira pergunta e a resposta fica guardada', async () => {
  const { expenses, say, userValue, world } = setup([
    fromBank('b1', 'PAGAMENTO BOLETO BANCO BRADESCARD', -600, '2026-12-10', { operationType: 'BOLETO' }),
  ], { accounts: [BANK] });

  assert.match(await say(ana, 'conciliar banco'), /Esse boleto é a fatura do cartão\?/);
  assert.match(await say(ana, '1'), /são fatura do cartão e não somam/);
  assert.equal(Object.values(userValue(ana, 'regrasEstabelecimento'))[0].natureza, 'fatura');
  world.pages[0].push(fromBank('b2', 'PAGAMENTO BOLETO BANCO BRADESCARD', -650, '2026-12-20', { operationType: 'BOLETO' }));
  assert.match(await say(ana, 'conciliar banco'), /R\$ 650,00 · fatura do cartão/);
  assert.deepEqual(expenses(), []);
});

test('estorno de compra já lançada pergunta antes de tirar dos gastos', async () => {
  const { expenses, say, world } = setup([onCard('a', 'LOJA TENIS', 300, '2026-12-10')]);

  await say(ana, 'conciliar banco');
  await say(ana, 'sim');
  world.pages[0].push(onCard('volta', 'ESTORNO LOJA TENIS', -300, '2026-12-21', { type: 'CREDIT' }));
  assert.match(await say(ana, 'conciliar banco'), /O banco devolveu esta compra\?/);
  await say(ana, '1');
  assert.deepEqual(expenses(), []);
});

test('compra anotada e devolvida sai dos gastos e não volta na conferência seguinte', async () => {
  for (const [answer, left] of [['1', []], ['2', [['2026-12-22', 'mercado', 92.35]]]]) {
    const { expenses, say } = setup([
      onCard('a', 'SUPERMERCADO BOM DIA', 92.35, '2026-12-21'),
      onCard('volta', 'ESTORNO SUPERMERCADO BOM DIA', -92.35, '2026-12-22', { type: 'CREDIT' }),
    ]);

    await say(ana, 'mercado 92');
    assert.match(await say(ana, 'conciliar banco'), /O banco devolveu esta compra\?\n↩️ Devolução: 22\/12 · Supermercado Bom Dia/);
    await say(ana, answer);
    assert.deepEqual(summary(expenses()), left);
    assert.match(await say(ana, 'conciliar banco'), /nada novo para lançar/);
    assert.deepEqual(summary(expenses()), left);
  }
});

test('estorno que o banco mostra antes da compra espera por ela, sem repetir o aviso', async () => {
  const { expenses, say, world } = setup([
    onCard('a', 'PADARIA', 20, '2026-12-19'), onCard('volta', 'ESTORNO LOJA TENIS', -300, '2026-12-21', { type: 'CREDIT' }),
  ]);

  assert.match(await say(ana, 'conciliar banco'), /1 estorno de R\$ 300,00 sem a compra correspondente/);
  await say(ana, 'sim');
  assert.doesNotMatch(await say(ana, 'conciliar banco'), /estorno/);

  world.pages[0].push(onCard('b', 'LOJA TENIS', 300, '2026-12-20'));
  assert.match(await say(ana, 'conciliar banco'), /nada novo para lançar/);
  assert.deepEqual(summary(expenses()), [['2026-12-19', 'Padaria', 20]]);
  assert.match(await say(ana, 'conciliar banco'), /nada novo para lançar/);
});

test('desfazer devolve a espera do estorno', async () => {
  const { expenses, say, world } = setup([onCard('volta', 'ESTORNO LOJA TENIS', -300, '2026-12-21', { type: 'CREDIT' })]);

  await say(ana, 'conciliar banco');
  world.pages[0].push(onCard('a', 'PADARIA', 20, '2026-12-19'), onCard('b', 'LOJA TENIS', 300, '2026-12-20'));
  await say(ana, 'conciliar banco');
  await say(ana, 'sim');
  await say(ana, 'desfazer conciliação');
  assert.deepEqual(expenses(), []);
  await say(ana, 'conciliar banco');
  await say(ana, 'sim');
  assert.deepEqual(summary(expenses()), [['2026-12-19', 'Padaria', 20]]);
});

test('compra devolvida que ninguém anotou nem entra nos gastos', async () => {
  const { expenses, say } = setup([
    onCard('a', 'LOJA TENIS', 300, '2026-12-10'), onCard('volta', 'ESTORNO LOJA TENIS', -300, '2026-12-21', { type: 'CREDIT' }),
  ]);

  assert.match(await say(ana, 'conciliar banco'), /nada novo para lançar/);
  assert.deepEqual(expenses(), []);
});

test('desfazer não devolve o que a pessoa apagou ou juntou depois', async () => {
  const { expenses, say, world } = setup([onCard('a', 'SUPERMERCADO BOM DIA', 92.35, '2026-12-22')]);

  await say(ana, 'mercado 92');
  await say(ana, 'conciliar banco');
  await say(ana, 'apagar mercado');
  await say(ana, '1');
  assert.deepEqual(expenses(), []);
  await say(ana, 'desfazer conciliação');
  // Antes sobrava um gasto só com o valor, sem nome nem data.
  assert.deepEqual(expenses(), []);
  assert.match(await say(ana, 'conciliar banco'), /nada novo para lançar/);

  world.pages[0].push(onCard('b', 'RESTAURANTE SABOR', 67.67, '2026-12-20'));
  await say(ana, 'conciliar banco');
  await say(ana, 'sim');
  await say(ana, 'janta 67,67');
  await say(ana, 'revisar');
  assert.match(await say(ana, 'sim'), /tirei R\$ 67,67 repetidos/);
  // A compra do banco virou a anotação "janta", que é da pessoa e fica.
  assert.match(await say(ana, 'desfazer conciliação'), /O que você anotou voltou a ficar como antes/);
  assert.match(await say(ana, 'conciliar banco'), /nada novo para lançar/);
  assert.deepEqual(expenses().map(({ desc, value }) => [desc, value]), [['janta', 67.67]]);
});

test('parcelas seguintes de um total arredondado acompanham o valor cobrado', async () => {
  const { expenses, say } = setup([
    onCard('p1', 'CASAS BAHIA 01/03', 400.33, '2026-12-22', installment(1, 3, '2026-12-22')),
  ]);
  const values = () => expenses().map(({ value }) => value);

  await say(ana, 'comprei geladeira 1200 em 3x no cartão');
  assert.deepEqual(values(), [400, 400, 400]);
  await say(ana, 'conciliar banco');
  assert.deepEqual(values(), [400.33, 400.33, 400.33]);
  await say(ana, 'desfazer conciliação');
  assert.deepEqual(values(), [400, 400, 400]);
});

test('modo automático lança sem perguntar e desfazer também o desliga', async () => {
  const { expenses, say, userValue } = setup([onCard('a', 'PADARIA DO ZE', 18.5, '2026-12-20')]);

  await say(ana, 'gastei 50 com presente');
  assert.match(await say(ana, 'ativar conciliação automática'), /automática ligada/);
  assert.match(await say(ana, 'conciliar banco'), /Lancei as compras novas/);
  assert.equal(expenses().length, 2);
  assert.match(await say(ana, 'desfazer conciliação'), /1 compra saiu.*\n.*Desliguei também/);
  assert.equal(expenses().length, 1);
  assert.equal(userValue(ana, 'banco/estado').automatica, false);
  assert.match(await say(ana, 'desfazer conciliação'), /Não há conciliação recente/);
});

test('conferência sem novidade não perde a chance de desfazer a anterior', async () => {
  const { expenses, say } = setup([onCard('a', 'PADARIA DO ZE', 18.5, '2026-12-20')]);

  await say(ana, 'conciliar banco');
  await say(ana, 'sim');
  await say(ana, 'conciliar banco');
  assert.match(await say(ana, 'desfazer conciliação'), /1 compra saiu/);
  assert.deepEqual(expenses(), []);
});

test('cada titular vê somente a própria conexão', async () => {
  const { calls, say, sessions } = setup([onCard('a', 'PADARIA', 18.5, '2026-12-20')]);

  assert.match(await say(carlos, 'conciliar banco'), /não tem banco conectado neste WhatsApp/);
  assert.match(await say(bia, 'gastos do banco'), /não tem banco conectado neste WhatsApp/);
  // Entrar com outra tag no mesmo número não dá acesso ao banco do titular.
  sessions[ana.phone] = { group: 'SALVAMONEY', tag: carlos.tag, user: carlos.tag };
  assert.match(await say(ana, 'conciliar banco'), /não tem banco conectado neste WhatsApp/);
  assert.equal(calls.length, 0);
});

test('a mesma conexão não pode ser configurada para dois titulares', () => {
  const env = { PLUGGY_PERSONAL_CONNECTIONS: JSON.stringify({
    [ana.phone]: { ...connection, tag: ana.tag }, [carlos.phone]: { ...connection, tag: carlos.tag },
  }) };

  assert.throws(() => createHarness({ env }), /Revise os titulares/);
});

test('banco com problema avisa e não mostra dado parcial como completo', async () => {
  const broken = setup([], { item: { status: 'LOGIN_ERROR' } });

  assert.match(await broken.say(ana, 'conciliar banco'), /precisa ser renovada no Meu Pluggy/);

  const messages = [];
  const offline = createHarness({
    env: connectedEnv(ana), fetchImpl: async () => { throw new Error('segredo-exemplo'); },
    logger: { error: (...args) => messages.push(args.join(' ')), info() {}, warn() {} }, now: TODAY,
  });

  assert.match(await offline.say(ana, 'conciliar banco'), /não respondeu a tempo/);
  assert.deepEqual(messages, ['[banco] falha na conciliação.']);
});

test('uma conexão com problema não esconde as que funcionam', async () => {
  const { say } = setup([onCard('a', 'PADARIA DO ZE', 18.5, '2026-12-20')], {
    env: connectedEnv(ana, { itemIds: ['item', 'outro'] }),
    fail: (pathname) => pathname === '/items/outro',
  });
  const preview = await say(ana, 'conciliar banco');

  assert.match(preview, /Um dos bancos não respondeu agora/);
  assert.match(preview, /1 compra nova/);
});

test('gastos do banco soma o mês sem contar a fatura duas vezes', async () => {
  const { say } = setup([
    onCard('a', 'RESTAURANTE SABOR', 80, '2026-12-03'), onCard('antiga', 'RESTAURANTE SABOR', 999, '2026-11-20'),
    fromBank('luz', 'ENEL DISTRIBUICAO', -120, '2026-12-08'),
    fromBank('fatura', 'PAGAMENTO FATURA CARTAO', -950, '2026-12-10'),
  ]);
  const reply = await say(ana, 'gastos do banco');

  assert.match(reply, /Nubank: R\$ 80,00 em 1 gasto/);
  assert.match(reply, /Conta: R\$ 120,00 em 1 gasto/);
  assert.match(reply, /Total gasto: R\$ 200,00/);
  assert.match(reply, /Fora da conta: fatura do cartão R\$ 950,00/);
  assert.doesNotMatch(reply, /segredo-exemplo|chave-temporaria|9876/);
});

test('duas respostas SIM seguidas não lançam duas vezes', async () => {
  const { expenses, say } = setup([onCard('a', 'PADARIA DO ZE', 18.5, '2026-12-20')]);

  await say(ana, 'conciliar banco');

  const [first, second] = await Promise.all([say(ana, 'sim'), say(ana, 'sim')]);

  assert.match(first, /Lancei 1 compra/);
  assert.doesNotMatch(second, /Lancei/);
  assert.equal(expenses().length, 1);
  await say(ana, 'desfazer conciliação');
  assert.equal(expenses().length, 0);
});

test('a resposta à prévia vale dita de outros jeitos, e só lança quando é isso que a pessoa disse', async () => {
  const rows = [onCard('a', 'PADARIA DO ZE', 18.5, '2026-12-20'), onCard('b', 'IFOOD', 42, '2026-12-21')];

  for (const text of ['pode lançar tudo', 'lança as compras', 'sim, pode lançar todas', 'quero que lance tudo aí', 'coloca no painel', 'pode anotar todas', 'confirmo todas']) {
    const { expenses, say } = setup(rows);

    await say(ana, 'conciliar banco');
    assert.match(await say(ana, text), /^✅ Pronto! Lancei 2 compras/, text);
    assert.equal(expenses().length, 2, text);
  }

  for (const text of ['não lança', 'não quero lançar', 'deixa como está', 'não precisa lançar nada disso']) {
    const { expenses, say } = setup(rows);

    await say(ana, 'conciliar banco');
    assert.doesNotMatch(await say(ana, text), /Lancei/, text);
    assert.equal(expenses().length, 0, text);
  }

  const { expenses, say } = setup(rows);

  await say(ana, 'conciliar banco');
  await say(ana, 'lança 50 no mercado');
  assert.deepEqual(expenses().map(({ desc, value }) => [desc, value]), [['mercado', 50]], 'um gasto novo não é um sim');
  assert.match(await say(ana, 'anota tudo'), /Ainda não fiz nada\.\* Só para eu não errar, é sobre isto\?/, 'depois de outro assunto, pergunta antes');
  assert.equal(expenses().length, 1);
  assert.match(await say(ana, 'sim'), /^✅ Pronto! Lancei 2 compras/);
});
