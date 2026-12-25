'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { BANK, CARD, connectedEnv, fakePluggy, fromBank, onCard } = require('./helpers/fake-pluggy');

const { ana } = USERS;
const card = (apelido, diaFechamento, diaVencimento, padrao = false) => ({
  apelido, atualizadoEm: '2026-09-01T00:00:00.000Z', diaFechamento, diaVencimento, padrao,
});
const NUBANK = { c1: card('Nubank', 3, 10, true) };
const BOTH = { ...NUBANK, c2: card('Inter', 20, 28) };

function chatOn(date, user = {}, options = {}) {
  const seed = baseSeed();

  Object.assign(seed.grupos.SALVAMONEY.usuarios[ana.tag], user);

  const chat = createHarness({ now: new Date(`${date}T12:00:00.000Z`), seed, ...options });

  // Cada mensagem chega um minuto depois da anterior, como numa conversa de verdade.
  async function say(text) {
    chat.clock.now = new Date(chat.clock.now.getTime() + 60000);

    return await chat.say(ana, text);
  }

  return {
    free: async () => (await say('quanto posso gastar?')).match(/tem \*(R\$ [\d.,]+) livres/)?.[1],
    goTo: (day) => {
      chat.clock.now = new Date(`${day}T12:00:00.000Z`);
    },
    read: (path) => chat.userValue(ana, path),
    say,
    spent: () => Object.values(chat.userValue(ana, 'gastos') || {}).flatMap((month) => Object.values(month || {})).filter(Boolean).map(({ value }) => value),
  };
}

test('o valor da fatura vira conta a pagar, sem somar nos gastos nem contar duas vezes', async () => {
  const chat = chatOn('2026-10-01', { cartoes: NUBANK });

  await chat.say('recebo 4000 dia 25');
  await chat.say('tenho 3000 na conta');
  await chat.say('gastei 900 no mercado no cartão');
  chat.goTo('2026-10-04');
  assert.equal(await chat.free(), 'R$ 2.100', 'a compra anotada já está separada');

  const told = await chat.say('minha fatura fechou em 1200');

  assert.match(told, /Fatura do Nubank: \*R\$ 1\.200\*, vence em 10\/10\. Deixei como conta a pagar, sem somar nos seus gastos/);
  assert.match(told, /somam R\$ 900: faltam R\$ 300[^]*paguei a fatura do Nubank 1200/);
  assert.deepEqual(chat.spent(), [900]);
  assert.equal(await chat.free(), 'R$ 1.800', 'só os R$ 300 que faltavam');
  assert.match(await chat.say('minha fatura'), /Nubank · R\$ 1\.200,00 · vence 10\/10 \(valor que você contou\)/);

  assert.match(await chat.say('paguei a fatura'), /Se foi R\$ 1\.200,00, como estava em aberto, responda \*sim\*/);
  assert.match(await chat.say('sim'), /Anotei o pagamento[^]*Não somei nos gastos/);
  assert.deepEqual(chat.spent(), [900]);
  assert.equal(await chat.free(), 'R$ 1.800', 'pagar o que já estava separado não muda o que sobra');

  // Depois de paga, um valor novo é da próxima fatura.
  assert.match(await chat.say('minha fatura está em 300'), /R\$ 300\*, vence em 10\/11/);
  assert.equal(await chat.free(), 'R$ 1.800', 'ela só vence depois do próximo salário');
});

test('compra feita depois de contar o valor soma na fatura aberta', async () => {
  const chat = chatOn('2026-09-25', { cartoes: NUBANK });

  await chat.say('gastei 200 no mercado no cartão');
  assert.match(await chat.say('minha fatura está em 500'), /vence em 10\/10[^]*somam R\$ 200: faltam R\$ 300/);
  chat.goTo('2026-09-26');
  await chat.say('gastei 50 na farmácia no cartão');
  assert.match(await chat.say('minha fatura'), /R\$ 550,00 · vence 10\/10 \(ainda aberta, valor que você contou\)/);
  chat.goTo('2026-10-03');
  await chat.say('gastei 40 no lanche no cartão');
  assert.match(await chat.say('minha fatura'), /R\$ 550,00 · vence 10\/10/, 'no dia do fechamento já é a próxima');
});

test('compara a fatura com as compras anotadas', async () => {
  const chat = chatOn('2026-09-25', { cartoes: NUBANK });

  await chat.say('gastei 500 no mercado no cartão');
  assert.match(await chat.say('minha fatura está em 500,40'), /Bate com as compras/);
  assert.match(await chat.say('minha fatura está em 300'), /R\$ 200 a mais\. Pode ter alguma repetida: envie \*revisar\*/);
});

test('sem o vencimento, pergunta só o dia e guarda para as próximas', async () => {
  const chat = chatOn('2026-10-04', {}, { features: {} });

  assert.match(await chat.say('minha fatura veio 700'), /Que dia ela vence\? Responda só o dia/);
  assert.match(await chat.say('dia 45'), /entre 1 e 31/);
  assert.match(await chat.say('dia 12'), /R\$ 700\*, vence em 12\/10/);
  assert.equal(chat.read('perfilFinanceiro/vencimentoCartao'), 12);
  assert.match(await chat.say('minha fatura está em 750'), /R\$ 750\*, vence em 12\/10/);
  assert.deepEqual(chat.read('faturasInformadas/geral'), { data: '2026-10-04', em: '2026-10-04T12:04:00.000Z', valor: 750 });
  assert.deepEqual(chat.spent(), []);
});

test('"vou pagar a fatura dia 28" pergunta o valor, e só o número completa', async () => {
  const chat = chatOn('2026-10-04');

  assert.match(await chat.say('vou pagar a fatura do nubank dia 28'), /De quanto ela é\? Responda só o valor/);
  assert.ok(!chat.read('faturasInformadas'), 'sem o valor, nada é anotado');
  assert.match(await chat.say('1200'), /Fatura do Nubank: \*R\$ 1\.200\*, vence em 28\/10/);
  assert.deepEqual(Object.values(chat.read('cartoes')).filter(Boolean).map(({ apelido, diaVencimento }) => [apelido, diaVencimento]), [['Nubank', 28]]);
  await chat.say('vou pagar a fatura dia 28');
  assert.match(await chat.say('mercado 50'), /\*mercado\* registrado/, 'outro assunto não vira o valor da fatura');
  assert.deepEqual(chat.spent(), [50]);
});

test('com o nome e o dia, o cartão já fica cadastrado', async () => {
  const chat = chatOn('2026-10-04');

  assert.match(await chat.say('a fatura do itaú veio 500'), /Fatura do Itaú: \*R\$ 500\*\. Que dia ela vence\?/);
  assert.match(await chat.say('12'), /Fatura do Itaú: \*R\$ 500\*, vence em 12\/10/);

  const [[id, saved]] = Object.entries(chat.read('cartoes'));

  // A fatura já fechou hoje, um dia antes do que o vencimento fazia supor.
  assert.deepEqual([saved.apelido, saved.diaFechamento, saved.diaVencimento, saved.padrao], ['Itaú', 4, 12, true]);
  assert.equal(chat.read(`faturasInformadas/${id}`).valor, 500);
});

test('com mais de um cartão, pergunta qual e só aceita os que existem', async () => {
  const chat = chatOn('2026-10-04', { cartoes: BOTH });

  assert.match(await chat.say('minha fatura veio 700'), /de qual cartão\? Responda só o nome: \*Nubank\*, \*Inter\*/);
  assert.match(await chat.say('do inter'), /Fatura do Inter: \*R\$ 700\*, vence em 28\/10/);
  assert.match(await chat.say('a fatura do itaú veio 300'), /Ainda não tenho o cartão \*Itaú\*/);
  assert.match(await chat.say('o nubank veio 450'), /Fatura do Nubank: \*R\$ 450\*, vence em 10\/10/);
  assert.deepEqual(Object.entries(chat.read('faturasInformadas')).filter(([, saved]) => saved).map(([id]) => id).sort(), ['c1', 'c2']);

  const bills = await chat.say('minha fatura');

  assert.match(bills, /Nubank · R\$ 450,00/);
  assert.match(bills, /Inter · R\$ 700,00/);

  await chat.say('remover cartão Inter');
  assert.equal(chat.read('faturasInformadas/c2'), null);
  assert.doesNotMatch(await chat.say('minha fatura'), /Inter/);
});

test('fatura zerada, que já passou ou de outra pessoa não vira conta', async () => {
  const chat = chatOn('2026-10-04', { cartoes: NUBANK });

  await chat.say('minha fatura está em 300');
  assert.match(await chat.say('a fatura passada foi 900'), /já passou, então não mudei nada/);
  assert.match(await chat.say('minha fatura'), /R\$ 300,00/);
  assert.match(await chat.say('minha fatura está zerada'), /está zerada\. Não separei nada/);
  assert.doesNotMatch(await chat.say('minha fatura'), /R\$ 300,00/);
  assert.doesNotMatch(await chat.say('o cartão da minha mãe veio 300'), /conta a pagar/);
  assert.equal(chat.read('faturasInformadas/c1').valor, 0);
  assert.deepEqual(chat.spent(), []);
});

test('pagar o cartão pelo nome do banco é pagar a fatura; "no" banco pode ser compra', async () => {
  const chat = chatOn('2026-10-04', { preferencias: { faturaComoGasto: false } });

  assert.match(await chat.say('paguei o nubank 1200'), /Anotei o pagamento de \*Fatura do Nubank\*: R\$ 1\.200,00/);
  assert.match(await chat.say('ontem paguei 80 no nubank'), /foi o pagamento da fatura\? Responda \*SIM\*/);
  assert.match(await chat.say('sim'), /Anotei o pagamento de \*Fatura do Nubank\*: R\$ 80,00/);
  assert.deepEqual(chat.spent(), []);

  const paid = Object.values(chat.read('pagamentosFatura')).map(({ data, valor }) => [data, valor]).sort();

  assert.deepEqual(paid, [['2026-10-03', 80], ['2026-10-04', 1200]]);

  await chat.say('paguei 90 no nubank');
  await chat.say('gastei 90 no mercado no cartão');
  assert.deepEqual(chat.spent(), [90]);
  assert.match(await chat.say('paguei o mercado 200'), /registrado/);
});

test('sem o saldo, o salário só perde o que ainda não foi anotado', async () => {
  const chat = chatOn('2026-10-04', { cartoes: NUBANK });

  await chat.say('recebo 3000 dia 25');

  const before = await chat.free();

  assert.equal(before, 'R$ 3.000');
  await chat.say('minha fatura veio 300');
  assert.equal(await chat.free(), 'R$ 2.700');
  await chat.say('gastei 100 no mercado no cartão');
  assert.equal(await chat.free(), 'R$ 2.600', 'a compra nova entra na próxima fatura, mas já foi gasta');
  await chat.say('paguei a fatura 300');
  assert.equal(await chat.free(), 'R$ 2.600');
  chat.goTo('2026-10-15');
  assert.equal(await chat.free(), 'R$ 2.600');
});

test('com o cartão no banco conectado, vale o valor do banco', async () => {
  const world = {
    accounts: [{ ...CARD, creditData: { balanceCloseDate: '2026-12-28', balanceDueDate: '2027-01-04' } }, { ...BANK, balance: 2000 }],
    pages: [[fromBank('s', 'Salario Empresa X', 3000, '2026-12-05'), onCard('c1', 'Loja de roupas', 400, '2026-12-08')]],
  };
  const chat = chatOn('2026-12-22', {}, { env: connectedEnv(ana), fetchImpl: fakePluggy(world).fetchImpl });

  assert.equal(await chat.free(), 'R$ 1.600');
  assert.match(await chat.say('minha fatura está em 900'), /No banco conectado, a sua fatura[^]*está em \*R\$ 400\*[^]*se atualiza sozinho/);
  assert.equal(await chat.free(), 'R$ 1.600', 'não separa a mesma fatura duas vezes');
});
