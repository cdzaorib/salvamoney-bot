'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { annualCommand, fixedCommand, goalCommand } = require('../src/bot/command-builder');
const { parseDeleteAnswer } = require('../src/bot/delete-answer');
const { parseSpendingView } = require('../src/bot/spending-view');
const { ALL_FEATURES, USERS, baseSeed, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const { ana, carlos } = USERS;
const TODAY = '2026-09-25';

function month(number, items) {
  return Object.fromEntries(items.map(([day, desc, value, cat], index) => {
    const date = `2026-0${number}-${day}`;

    return [`g${number}_${index}`, { cat, createdAt: `${date}T12:00:00.000Z`, date, desc, value }];
  }));
}

const usual = (number) => month(number, [
  ['01', 'Aluguel', 1200, 'Moradia'],
  ['03', 'Mercado Extra', 420, 'Alimentação'],
  ['12', 'Netflix', 55.9, 'Lazer'],
  ['15', 'Bar do Zé', 180, 'Lazer'],
  ['18', 'Uber', 130, 'Transporte'],
]);

// Três meses fechados e setembro pela metade, com o bar acima do normal.
function chatWith(user = {}, options = {}) {
  return createHarness({
    features: ALL_FEATURES,
    seed: baseSeed({
      [ana.tag]: {
        gastos: {
          '2026_5': usual(6),
          '2026_6': usual(7),
          '2026_7': usual(8),
          '2026_8': month(9, [['02', 'Mercado Extra', 300, 'Alimentação'], ['05', 'Bar do Zé', 380, 'Lazer'], ['12', 'Netflix', 59.9, 'Lazer'], ['24', 'Uber', 32, 'Transporte']]),
        },
        perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 4000 },
        ...user,
      },
    }),
    ...options,
  });
}

const september = (chat) => Object.values(chat.userValue(ana, 'gastos/2026_8') || {}).filter(Boolean);

test('média, orçamento, maior gasto e preço saem dos gastos da pessoa', async () => {
  const chat = chatWith();
  const average = await chat.say(ana, 'quanto eu gasto por mês em média?');

  assert.match(average, /Nos últimos 3 meses você gastou \*uns R\$ 1\.990 por mês\*/);
  assert.match(average, /Moradia: R\$ 1\.200[^]*Você recebe R\$ 4\.000, então sobram \*uns R\$ 2\.010 por mês\*/);

  const budget = await chat.say(ana, 'me ajuda a montar um orçamento');

  assert.match(budget, /renda de R\$ 4\.000[^]*Guardar: R\$ 650\*, que é \*excelente\*/);
  assert.match(budget, /Alimentação: até R\$ 380 \(hoje são uns R\$ 420\)/);
  assert.match(budget, /\*me avise quando eu gastar mais de 380 com alimentação\*/);

  assert.match(await chat.say(ana, 'qual foi meu maior gasto?'), /\*Bar do Zé\*: R\$ 380 em 05\/09 \(Lazer\)/);
  assert.match(await chat.say(ana, 'quanto pago de aluguel?'), /\*Aluguel\*[^]*Última vez: R\$ 1\.200 em 01\/08/);
  assert.match(await chat.say(ana, 'quanto pago de academia?'), /Não achei nenhum pagamento de \*Academia\*/);
  assert.equal(parseSpendingView('quanto é minha fatura?'), null);
  assert.equal(parseSpendingView('gastei 50 no mercado'), null);
});

test('sem histórico ou sem renda, o orçamento pede o que falta e dá um ponto de partida', async () => {
  const empty = createHarness({ features: {}, seed: baseSeed() });

  assert.match(await empty.say(ana, 'montar orçamento'), /preciso saber quanto você ganha/);
  assert.match(await empty.say(ana, 'minha média de gastos'), /Ainda não tenho um mês completo/);
  assert.match(await empty.say(ana, 'maior gasto do mês'), /ainda não anotou gastos/);
  await empty.say(ana, 'recebo 3000 todo dia 5');
  assert.match(await empty.say(ana, 'montar orçamento'), /R\$ 1\.500 para o essencial[^]*R\$ 900 para o que você quer[^]*R\$ 600 para guardar/);
});

test('onde economizar usa os maiores gastos em que dá para mexer', async () => {
  const chat = chatWith();
  const spots = await chat.say(ana, 'meu dinheiro acaba antes do mês');

  assert.match(spots, /\*Alimentação\*: uns R\$ 420 por mês/);
  assert.doesNotMatch(spots, /Moradia/, 'aluguel não é um corte fácil');
  assert.match(spots, /\*Lazer\* está acima do seu normal/);
  assert.match(await chat.say(ana, 'estou gastando muito com bar?'), /R\$ 380\* em 1 compra[^]*a média foi R\$ 180[^]*R\$ 200 acima/);
});

test('a reserva de emergência usa o gasto real e o prazo para completar', async () => {
  const chat = chatWith();

  assert.match(await chat.say(ana, 'quanto guardar para emergências?'), /Você gasta uns R\$ 1\.990 por mês\. 6 meses são \*R\$ 11\.940\*[^]*você completa em/);
  assert.match(await createHarness({ features: {}, seed: baseSeed() }).say(ana, 'minha reserva de emergência'), /Com um mês de gastos anotados, eu calculo o seu valor/);
});

test('a Selic do dia vem do Banco Central; sem resposta, o bot diz que não conseguiu', async () => {
  const online = chatWith({}, { fetchImpl: async () => ({ ok: true, text: async () => '[{"data":"25/09/2026","valor":"14.25"}]' }) });

  assert.match(await online.say(ana, 'qual a taxa selic hoje?'), /14,25% ao ano\* \(Banco Central, 25\/09\/2026\)/);

  const offline = chatWith({}, { fetchImpl: async () => { throw new Error('sem rede'); } });

  assert.match(await offline.say(ana, 'qual a taxa selic hoje?'), /Não consegui consultar a taxa/);
});

test('faixas para outra renda só mudam o perfil depois do SIM', async () => {
  const chat = chatWith();

  assert.match(await chat.say(ana, 'quem ganha 3000 deve guardar quanto?'), /Com R\$ 3\.000 por mês[^]*Essa é a sua renda\?/);
  assert.equal(chat.userValue(ana, 'perfilFinanceiro/rendaMensal'), 4000);
  assert.match(await chat.say(ana, 'sim'), /Sua renda é de \*R\$ 3\.000,00\* por mês\./);
  assert.equal(chat.userValue(ana, 'perfilFinanceiro/rendaMensal'), 3000);
});

test('quanto eu devo junta dívida, parcelas e cobranças', async () => {
  const chat = chatWith();

  assert.match(await chat.say(ana, 'to devendo quanto?'), /Não achei dívida/);
  await chat.say(ana, 'comprei uma tv de 1200 em 6x');
  assert.match(await chat.say(ana, 'devo 2000 no cartão com juros de 12% ao mês'), /cartão — R\$ 2\.000,00 · 12% ao mês/);

  const debts = await chat.say(ana, 'to devendo quanto?');

  assert.match(debts, /Cartão · R\$ 2\.000,00 · 12% ao mês/);
  assert.match(debts, /Parcelas que faltam · R\$ 1\.000,00 \(até fevereiro de 2027\)/);
  assert.match(debts, /Total: \*R\$ 3\.000,00\*/);
});

test('"divida 150 com Carlos" divide a conta, e "dívida" continua sendo dívida', async () => {
  const chat = createHarness({ seed: friendsSeed() });

  assert.match(await chat.say(ana, 'divida 150 com Carlos'), /Total: R\$ 150,00\nPago por: Ana\n\nSua parte: R\$ 75,00\nCarlos: R\$ 75,00/);
  assert.match(await chat.say(ana, 'foi no pix'), /Pago por: Ana, no Pix\n/);
  await chat.say(ana, 'não');
  assert.match(await chat.say(ana, 'divida cartão 2000 juros 12%'), /Dívida registrada/);
  assert.match(await chat.say(ana, 'devo 50 pro João'), /\*paguei 50 para João\*/);
  assert.equal(chat.userValue(carlos, 'cobrancasRecebidas'), undefined);
});

test('desejo, conta anual e lembrete viram um comando pronto, feito só depois do SIM', async () => {
  const chat = chatWith();

  assert.match(await chat.say(ana, 'quero viajar em julho gastando 3000'), /\*Viagem\*: R\$ 3\.000 até 31\/07\/2027[^]*Responda \*SIM\*/);
  assert.equal(chat.userValue(ana, 'metas'), undefined);
  assert.match(await chat.say(ana, 'sim'), /Meta \*Viagem\* criada/);

  assert.match(await chat.say(ana, 'em janeiro tenho que pagar 900 de iptu'), /\*IPTU\*: R\$ 900 em janeiro/);
  assert.match(await chat.say(ana, 'não'), /./);
  assert.equal(chat.userValue(ana, 'despesasAnuais'), undefined);

  assert.match(await chat.say(ana, 'me lembra de pagar a luz de 120 todo dia 10'), /Ainda não mando lembrete[^]*\*luz\*, R\$ 120 todo dia 10/);
  assert.match(await chat.say(ana, 'sim'), /Gasto fixo cadastrado/);
  assert.match(await chat.say(ana, 'posso comprar roupa?'), /Quanto custa\?/);
});

test('o comando montado precisa ser lido de volta igual', () => {
  assert.equal(goalCommand({ nome: 'Viagem', prazo: '2027-07-31', valor: 3000 }, TODAY), 'criar meta Viagem 3000 até 31/07/2027');
  assert.equal(goalCommand({ nome: 'iPhone 15', valor: 5000 }, TODAY), null, 'o 15 seria lido como valor');
  assert.equal(annualCommand({ mes: 1, nome: 'IPVA', valor: 1800.5 }), 'despesa anual IPVA 1800,50 em janeiro');
  assert.equal(fixedCommand({ dia: 10, nome: 'internet', valor: 99.9 }), 'gasto fixo internet 99,90 dia 10');
  assert.equal(fixedCommand({ dia: 40, nome: 'internet', valor: 99.9 }), null);
});

test('corrigir o valor muda o gasto em vez de criar outro', async () => {
  const chat = chatWith();
  const before = september(chat).length;

  await chat.say(ana, 'gastei 50 no mercado');
  assert.match(await chat.say(ana, 'errei, foi 45'), /R\$ 45,00\* \(antes, R\$ 50,00\)/);
  assert.match(await chat.say(ana, 'muda pra 48'), /R\$ 48,00\* \(antes, R\$ 45,00\)/);
  assert.equal(september(chat).length, before + 1);
  assert.match(await chatWith().say(ana, 'errei, foi 45'), /Qual gasto você quer corrigir\?/);
});

test('a resposta de "qual eu apago?" aceita número, ordem, valor e sim', () => {
  const two = [{ value: 32 }, { value: 18 }];

  assert.deepEqual(parseDeleteAnswer('2', two), { option: 2 });
  assert.deepEqual(parseDeleteAnswer('o segundo', two), { option: 2 });
  assert.deepEqual(parseDeleteAnswer('o de 18', two), { option: 2 });
  assert.deepEqual(parseDeleteAnswer('sim', [two[0]]), { option: 1, yes: true });
  assert.deepEqual(parseDeleteAnswer('sim', two), { option: null, yes: true });
  assert.deepEqual(parseDeleteAnswer('todos', two), { option: null });
  assert.deepEqual(parseDeleteAnswer('deixa pra lá', two), { cancel: true });
  assert.equal(parseDeleteAnswer('quanto posso gastar?', two), null, 'mudou de assunto');
});

test('mudar de assunto cancela a exclusão pendente', async () => {
  const chat = chatWith();
  const before = september(chat).length;

  assert.match(await chat.say(ana, 'apagar uber'), /1\. Uber/);
  assert.match(await chat.say(ana, 'quanto posso gastar?'), /livres/);
  await chat.say(ana, '1');
  assert.equal(september(chat).length, before, 'o "1" solto não apaga nada');
  await chat.say(ana, 'apagar uber');
  assert.match(await chat.say(ana, 'sim'), /Apaguei:\n\*Uber\*/);
});

test('avisos: categoria da pessoa, progresso, sem repetir e sem adivinhar', async () => {
  const chat = chatWith({ categorias: { pets: { nome: 'Pets', palavras: ['ração'] } } });

  assert.match(await chat.say(ana, 'me avise quando eu gastar mais de 200 com pets'), /quando Pets passar de R\$ 200,00/);
  assert.match(await chat.say(ana, 'me avisa se eu gastar mais de 100 em games'), /Não conheço a categoria \*games\*/);
  assert.match(await chat.say(ana, 'quero um limite de 250 pra mercado'), /Alerta criado[^]*já passou: são R\$ 300,00/);
  assert.match(await chat.say(ana, 'quero um limite de 600 pra mercado'), /Alerta atualizado/);

  const list = await chat.say(ana, 'quanto já gastei do limite?');

  assert.match(list, /Alimentação acima de R\$ 600,00 · R\$ 300,00 até agora/);
  assert.equal(list.split('\n').length, 3, 'dois avisos, sem repetição');
});

test('cancelar uma assinatura mostra a economia e não promete cancelar', async () => {
  const chat = chatWith();

  assert.match(await chat.say(ana, 'quero cancelar a netflix'), /sobram R\$ 59,90 por mês, ou R\$ 718,80 por ano[^]*não consigo cancelar por você/);
  assert.equal(september(chat).length, 4);
});

test('a pergunta sobre a fatura continua aberta depois do valor', async () => {
  const chat = chatWith();

  assert.match(await chat.say(ana, 'paguei a fatura'), /Quanto foi/);
  assert.match(await chat.say(ana, '850'), /Você já anota aqui as compras desse cartão\?/);
  assert.match(await chat.say(ana, '1'), /R\$ 850,00/);
  assert.equal(september(chat).length, 4, 'fatura de compras já anotadas não soma de novo');
});

test('dinheiro que outra pessoa mandou não vira gasto nem salário', async () => {
  const chat = chatWith();

  for (const text of ['minha mãe me deu 100', 'o joão me pagou 50', 'meu chefe me mandou um pix de 300']) {
    assert.match(await chat.say(ana, text), /^💵 Boa!/, text);
  }

  assert.equal(september(chat).length, 4);
  assert.equal(chat.userValue(ana, 'perfilFinanceiro/rendaMensal'), 4000);
});

test('frase curta com valor só vira gasto quando é gasto', async () => {
  const income = ['13º 3000', 'caiu o 13º, 3000', 'recebi 13º de 3000', 'meu décimo terceiro foi 3000', '3000 de 13º', 'bônus 1000', 'minha comissão foi 500', '800 de freela', 'reembolso do uber 30'];
  const saved = ['300 na poupança', 'cofrinho 200', 'reserva de emergência 5000', '500 no tesouro selic', 'investimento 500', '100 pra caixinha do nubank'];
  const limits = ['teto pro uber 100', 'no máximo 300 com ifood', 'máximo 400 de lazer', 'lazer no máximo 300'];

  for (const text of income) {
    assert.match(await chatWith().say(ana, text), /^💵 Boa![^]*Se quiser guardar/, text);
  }

  for (const text of saved) {
    const chat = chatWith();

    assert.match(await chat.say(ana, text), /Anoto que você guardou R\$ [\d.]+ em \*[^*]+\*\? Responda \*SIM\*/, text);
    assert.equal(chat.userValue(ana, 'economias'), undefined, text);
    assert.match(await chat.say(ana, 'sim'), /Você guardou/, text);
    assert.equal(september(chat).length, 4, text);
  }

  for (const text of limits) {
    const chat = chatWith();

    assert.match(await chat.say(ana, text), /^Alerta criado/, text);
    assert.equal(september(chat).length, 4, text);
  }

  const budget = chatWith();

  assert.match(await budget.say(ana, 'meu orçamento é 2000'), /Seu orçamento é de \*R\$ 2\.000,00\* por mês\./);
  assert.equal(september(budget).length, 4);

  for (const text of ['reserva do hotel 300', 'bolsa 200', 'pintura do teto 350', 'presente 100', 'gorjeta 10']) {
    const chat = chatWith();

    assert.match(await chat.say(ana, text), /✅ (?:Anot|Pronto, anot)/, text);
    assert.equal(september(chat).length, 5, text);
  }
});

test('o limite por dia do plano da semana é o mesmo de "quanto posso gastar?"', async () => {
  const chat = chatWith();
  const [, perDay] = (await chat.say(ana, 'quanto posso gastar?')).match(/uns R\$ (\d+) por dia/);
  const [, planned] = (await chat.say(ana, 'plano da semana')).match(/a R\$ (\d+),\d{2} por dia até domingo/);

  assert.ok(Math.abs(Number(perDay) - Number(planned)) <= 1, `${perDay} e ${planned}`);
});

test('dia da fatura sem dizer o cartão vale quando só existe um', async () => {
  const chat = chatWith();

  assert.match(await chat.say(ana, 'minha fatura fecha dia 5'), /falta o vencimento[^]*fecha dia 5 e vence dia 12/);
  await chat.say(ana, 'adicionar cartão Nubank fecha dia 3 vence dia 10');
  assert.match(await chat.say(ana, 'minha fatura fecha dia 5'), /Nubank: fechamento estimado agora é dia 5/);
  assert.match(await chat.say(ana, 'minha fatura vence dia 12'), /Nubank: vencimento agora é dia 12/);
  await chat.say(ana, 'adicionar cartão Inter fecha dia 20 vence dia 28');
  assert.match(await chat.say(ana, 'minha fatura fecha dia 7'), /De qual cartão\?/);
});
