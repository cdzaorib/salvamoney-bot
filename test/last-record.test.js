'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { asksUndo, readUndo, undoneText } = require('../src/bot/last-record');
const { ALL_FEATURES, USERS, baseSeed, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia } = USERS;
const NUBANK = { apelido: 'Nubank', atualizadoEm: '2026-09-01T12:00:00.000Z', diaFechamento: 21, diaVencimento: 28, padrao: true };

// Uma conversa em 20/10/2026, com R$ 3.000 na conta e salário de R$ 4.000 no dia 5. Cada mensagem chega um minuto depois.
function chatWith(data = {}, options = {}) {
  const chat = createHarness({
    features: { ...ALL_FEATURES, conversationalAi: false },
    now: new Date('2026-10-20T12:00:00Z'),
    seed: baseSeed({
      111111: {
        cartoes: { c1: NUBANK },
        perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 4000 },
        saldoInformado: { data: '2026-10-20', em: '2026-10-20T11:00:00.000Z', valor: 3000 },
        ...data,
      },
    }),
    ...options,
  });

  async function say(text) {
    chat.clock.now = new Date(chat.clock.now.getTime() + 60000);

    return String(await chat.say(ana, text));
  }

  async function talk(...texts) {
    let reply = '';

    for (const text of texts) {
      reply = await say(text);
    }

    return reply;
  }

  // No banco de verdade, um registro que só tem campos vazios não existe.
  const exists = (item) => (item && typeof item === 'object' ? Object.values(item).some(exists) : item !== null && item !== undefined);
  const list = (node) => Object.values(chat.userValue(ana, node) || {}).filter(exists);
  const spent = () => Object.values(chat.userValue(ana, 'gastos') || {}).flatMap((month) => Object.values(month || {}).filter(Boolean))
    .map(({ cat, desc, value }) => `${desc} ${value} ${cat}`);
  const free = async () => (await say('quanto posso gastar?')).match(/ainda tem \*R\$ ([\d.,]+)/)?.[1];

  return { ...chat, free, list, say, sayAs: chat.say, spent, talk };
}

test('"desfazer" e "apagar último" só valem quando a frase fala do último registro', () => {
  const today = '2026-10-20';

  for (const text of ['desfazer', 'Desfaz!', 'desfaz isso', 'volta atrás', 'reverter', 'quero desfazer']) {
    assert.equal(readUndo(text, today), 'desfazer', text);
    assert.equal(asksUndo(text), true, text);
  }

  for (const text of ['apagar último', 'apaga isso', 'cancela o último', 'apagar o que eu anotei']) {
    assert.equal(readUndo(text, today), 'apagar', text);
  }

  for (const text of ['apagar último gasto', 'apagar mercado', 'desfazer conciliação', 'desfazer revisão', 'desfazer importação', 'cancelar', 'desfazer tudo', 'mercado 50']) {
    assert.equal(readUndo(text, today), null, text);
  }
});

test('"desfazer" tira o que acabou de ser anotado, e não um gasto antigo', async () => {
  const cases = [
    ['conta a pagar boleto 300 dia 28', 'contasAvulsas', /^🗑️ Tirei a conta a pagar \*Boleto\*, R\$ 300\./],
    ['guardei 300 na reserva', 'economias', /^🗑️ Tirei o valor guardado, R\$ 300\.\n🗑️ Tirei a reserva de emergência, R\$ 300\./],
    ['minha fatura do nubank está em 900', 'faturasInformadas', /^🗑️ Tirei o valor da fatura do Nubank, R\$ 900\./],
    ['gasto fixo aluguel 900 dia 28', 'fixos', /^🗑️ Tirei o gasto fixo \*aluguel\*, R\$ 900\./],
    ['limite de 300 para lazer', 'alertas', /^🗑️ Tirei o limite de \*Lazer\*, R\$ 300\./],
    ['criar categoria Pets', 'categorias', /^🗑️ Tirei a categoria \*Pets\*\./],
    ['despesa anual ipva 1200 em março', 'despesasAnuais', /^🗑️ Tirei a despesa anual \*IPVA\*, R\$ 1\.200\./],
    ['adicionar cartão Inter fecha dia 3 vence dia 10', 'cartoes', /^🗑️ Tirei o cartão \*Inter\*\./],
  ];

  for (const [text, node, expected] of cases) {
    const chat = chatWith();

    await chat.say('mercado 50');

    const before = chat.list(node).length;
    const free = await chat.free();

    await chat.say(text);
    assert.equal(chat.list(node).length, before + 1, text);
    assert.match(await chat.say('desfazer'), expected);
    assert.equal(chat.list(node).length, before, text);
    assert.deepEqual(chat.spent(), ['mercado 50 Alimentação'], text);
    assert.equal(await chat.free(), free, `${text}: o saldo livre volta ao que era`);

    // Pedir de novo traz de volta.
    assert.match(await chat.say('desfazer'), /^↩️ Trouxe de volta /, text);
    assert.equal(chat.list(node).length, before + 1, text);
  }
});

test('"apagar último" segue a mesma regra, e o gasto continua sendo o último quando foi ele', async () => {
  const chat = chatWith();

  await chat.talk('mercado 50', 'conta a pagar boleto 300 dia 28');
  assert.match(await chat.say('apagar último'), /^🗑️ Tirei a conta a pagar \*Boleto\*, R\$ 300\./);
  assert.deepEqual(chat.spent(), ['mercado 50 Alimentação']);

  await chat.talk('conta a pagar boleto 300 dia 28', 'uber 20');
  assert.match(await chat.say('apagar último'), /^🗑️ Apaguei:\n\*uber\* — R\$ 20,00/);
  assert.deepEqual([chat.spent(), chat.list('contasAvulsas').length], [['mercado 50 Alimentação'], 1]);
});

test('uma lista de gastos na mesma mensagem se desfaz inteira', async () => {
  const chat = chatWith();

  assert.match(await chat.say('mercado 50, uber 20, farmácia 30'), /Para tirar todos: \*desfazer\*$/);
  assert.equal(await chat.free(), '2.900');
  assert.match(await chat.say('desfazer'), /^🗑️ Tirei o gasto \*mercado\*, R\$ 50\.\n🗑️ Tirei o gasto \*uber\*, R\$ 20\.\n🗑️ Tirei o gasto \*farmácia\*, R\$ 30\.\n💰 Você ainda tem \*R\$ 3\.000 livres\*/);
  assert.deepEqual(chat.spent(), []);
  await chat.say('desfazer');
  assert.equal(chat.spent().length, 3);

  // Um gasto novo passa a ser o último, e a lista fica como está.
  await chat.say('padaria 10');
  await chat.say('desfazer');
  assert.equal(chat.spent().length, 3);
});

test('gasto apagado por engano volta igual, com todas as parcelas', async () => {
  const chat = chatWith();

  await chat.talk('mercado 50', 'tênis 300 em 3x');

  const plan = chat.spent();

  await chat.talk('apagar parcelas tênis', '1', 'sim');
  assert.deepEqual(chat.spent(), ['mercado 50 Alimentação'], 'as três parcelas saíram');
  assert.match(await chat.say('desfazer'), /^↩️ Trouxe de volta /);
  assert.deepEqual(chat.spent().sort(), plan.sort());

  await chat.talk('apagar mercado', '1');
  assert.equal(chat.spent().length, 3);
  assert.match(await chat.say('desfazer'), /^↩️ Trouxe de volta o gasto \*mercado\*, R\$ 50\./);
  assert.deepEqual(chat.spent().sort(), plan.sort());
});

test('"errei, foi 700" corrige o que acabou de ser anotado', async () => {
  const cases = [
    ['conta a pagar boleto 300 dia 28', 'errei, foi 350', /^Pronto ✅ A conta a pagar \*Boleto\* agora é \*R\$ 350\* \(antes, R\$ 300\)\./, '2.600'],
    ['guardei 300', 'na verdade foi 200', /^Pronto ✅ O valor guardado agora é \*R\$ 200\*/, '2.750'],
    ['minha fatura do nubank está em 900', 'errei, é 950', /^Pronto ✅ O valor da fatura do Nubank agora é \*R\$ 950\*/, '2.000'],
    ['gasto fixo aluguel 900 dia 28', 'errei, é 950', /^Pronto ✅ O gasto fixo \*aluguel\* agora é \*R\$ 950\*/, '2.000'],
    ['quero guardar 300 por mês', 'errei, foi 400', /^Meta definida ✅ Guardar \*R\$ 400 por mês\*/, '2.550'],
    ['tenho 2000 na conta', 'na verdade é 2500', /^Saldo anotado ✅/, '2.500'],
  ];

  for (const [text, fix, expected, free] of cases) {
    const chat = chatWith();

    await chat.talk('mercado 50', text);
    assert.match(await chat.say(fix), expected, text);
    assert.deepEqual(chat.spent(), ['mercado 50 Alimentação'], `${text}: o mercado não muda`);
    assert.equal(await chat.free(), free, text);
  }

  // Quando o último foi um gasto, é ele que muda.
  const chat = chatWith();

  await chat.talk('conta a pagar boleto 300 dia 28', 'mercado 50', 'errei, foi 60');
  assert.deepEqual([chat.spent(), chat.list('contasAvulsas')[0].valor], [['mercado 60 Alimentação'], 300]);
});

test('corrigir o salário troca a renda e refaz a sugestão de quanto guardar', async () => {
  const chat = chatWith();

  await chat.say('recebo 3000 todo dia 5');

  const reply = await chat.say('errei, é 3500');

  assert.match(reply, /R\$ 3\.500/);
  assert.match(reply, /é \*bom\*/);
  assert.deepEqual([chat.userValue(ana, 'perfilFinanceiro/rendaMensal'), chat.userValue(ana, 'perfilFinanceiro/diaRecebimento')], [3500, 5]);
});

test('mais de um valor na mesma mensagem: o bot pergunta em vez de escolher', async () => {
  const chat = chatWith();

  await chat.talk('mercado 50, uber 20', 'errei, foi 45');
  assert.match(await chat.say('errei, foi 45'), /Anotei mais de um valor nessa mensagem\. Qual deles mudou\?/);
  assert.deepEqual(chat.spent(), ['mercado 50 Alimentação', 'uber 20 Transporte']);
});

test('pagamento da fatura: "apagar pagamento", "não paguei a fatura" e "apagar fatura" tiram só o pagamento', async () => {
  for (const [text, answer] of [['apagar pagamento da fatura'], ['não paguei a fatura do nubank ainda'], ['apagar fatura', 'sim']]) {
    const chat = chatWith({ preferencias: { faturaComoGasto: false } });

    await chat.talk('mercado 50', 'paguei a fatura do nubank 800', 'não');
    assert.equal(chat.list('pagamentosFatura').length, 1);
    assert.equal(await chat.free(), '2.150');

    const reply = answer ? await chat.talk(text, answer) : await chat.say(text);

    assert.match(reply, /^🗑️ Tirei o pagamento de \*Fatura do Nubank\*, R\$ 800,00\.\n💰 Você ainda tem \*R\$ 2\.950 livres\*/i, text);
    assert.deepEqual([chat.list('pagamentosFatura').length, chat.spent()], [0, ['mercado 50 Alimentação']], text);
    await chat.say('desfazer');
    assert.equal(chat.list('pagamentosFatura').length, 1, 'e volta se foi engano');
  }
});

test('mudança de categoria e regra aprendida voltam atrás, uma de cada vez', async () => {
  const chat = chatWith();

  await chat.talk('mercado 50', 'isso é lazer');
  assert.match(await chat.say('desfazer'), /^↩️ \*mercado\* voltou para \*Alimentação\*\./);
  assert.deepEqual(chat.spent(), ['mercado 50 Alimentação']);

  await chat.talk('mudar mercado para lazer', 'sim');
  assert.equal(chat.list('regrasEstabelecimento').length, 1);
  assert.match(await chat.say('desfazer'), /^🗑️ Tirei a regra de \*Mercado\*\./);
  assert.deepEqual([chat.list('regrasEstabelecimento').length, chat.spent()], [0, ['mercado 50 Lazer']]);
  await chat.say('desfazer');
  assert.equal(chat.list('regrasEstabelecimento').length, 1);
});

test('com uma pergunta em aberto, "volta atrás" fecha a pergunta e não apaga nada', async () => {
  const chat = chatWith();

  await chat.talk('mercado 50', 'gastei 30');
  assert.equal(await chat.say('volta atrás'), 'Tudo bem, deixei essa pergunta para lá.');
  assert.deepEqual(chat.spent(), ['mercado 50 Alimentação']);
  assert.equal(chat.sessions[ana.phone].pendingAction, undefined);

  // Se a mesma mensagem anotou alguma coisa e perguntou, é o que foi anotado que sai.
  await chat.talk('guardei 100', 'desfazer');
  assert.deepEqual([chat.list('economias').length, chat.spent()], [0, ['mercado 50 Alimentação']]);
});

test('o que veio do banco ou da fatura sai pelo próprio comando, e o de dias atrás não é mais o último', async () => {
  const chat = chatWith();

  await chat.say('conta a pagar boleto 300 dia 28');
  chat.clock.now = new Date('2026-10-24T12:00:00Z');
  await chat.say('desfazer');
  assert.equal(chat.list('contasAvulsas').length, 1, 'quatro dias depois, nada some sem a pessoa dizer o nome');
});

test('meta nova e saída da meta: a primeira volta atrás, a segunda avisa que não dá', async () => {
  const chat = chatWith();

  await chat.talk('mercado 50', 'criar meta viagem 3000 até dezembro de 2027');
  assert.equal(chat.list('metas').length, 1);
  assert.match(await chat.say('errei, é 4000'), /R\$ 4\.000/, 'o valor certo muda a meta');
  assert.match(await chat.say('desfazer'), /^Apagar a meta \*Viagem\*\?/, 'e uma meta só sai com o SIM');
  await chat.say('sim');
  assert.deepEqual([chat.list('metas').length, chat.spent()], [0, ['mercado 50 Alimentação']]);
  assert.match(await chat.say('desfazer'), /não dá para desfazer por aqui/);
  assert.deepEqual(chat.spent(), ['mercado 50 Alimentação'], 'e nenhum gasto antigo é apagado no lugar');
});

test('cada pessoa desfaz só o que é dela', async () => {
  const chat = chatWith();

  await chat.say('conta a pagar boleto 300 dia 28');
  await chat.sayAs(bia, 'desfazer');
  await chat.sayAs(bia, 'apagar último');
  assert.equal(chat.list('contasAvulsas').length, 1);
});

test('o texto resume muitas mudanças', () => {
  const changes = ['a', 'b', 'c', 'd', 'e'].map((id, index) => ({ c: `contasAvulsas/${id}`, de: { desc: `Conta ${id}`, valor: 10 * (index + 1) }, para: null }));

  assert.equal(undoneText(changes), [
    '🗑️ Tirei a conta a pagar *Conta a*, R$ 10.', '🗑️ Tirei a conta a pagar *Conta b*, R$ 20.', '🗑️ Tirei a conta a pagar *Conta c*, R$ 30.', '…e mais 2.',
  ].join('\n'));
  assert.equal(undoneText([{ c: 'preferencias/x', de: 1, para: 2 }]), '↩️ Pronto, voltei ao que era antes.');
});

test('o que outra pessoa já recebeu não volta com "desfazer", e nenhum gasto some no lugar', async () => {
  const told = /^Isso já foi avisado para outra pessoa, então não muda por aqui\. Para cancelar uma cobrança, veja o número em \*cobranças\*/;

  for (const start of [['cobrar 222222 80 jantar'], ['dividir 100 com Carlos', '1', 'sim']]) {
    for (const text of ['desfazer', 'apagar último', 'errei, foi 90']) {
      const chat = chatWith({}, { seed: friendsSeed() });

      await chat.talk('mercado 50', ...start);

      const before = chat.spent();

      assert.equal(chat.sent.length, 1, 'a outra pessoa recebeu o aviso');
      assert.match(await chat.say(text), told, `${start[0]} e depois ${text}`);
      assert.deepEqual(chat.spent(), before);
      assert.equal(chat.sent.length, 1);
    }
  }
});

test('apelido de amigo e aviso semanal também voltam ao que eram', async () => {
  const chat = chatWith({}, { seed: friendsSeed() });

  await chat.talk('mercado 50', 'renomear Carlos para Carlão');
  assert.equal(chat.userValue(ana, 'amigos/222222/apelido'), 'Carlão');
  await chat.say('desfazer');
  assert.equal(chat.userValue(ana, 'amigos/222222/apelido'), 'Carlos');

  await chat.talk('ativar fechamento semanal', 'desfazer');
  assert.equal(chat.userValue(ana, 'preferencias/relatorioSemanal'), null);
  assert.deepEqual(chat.spent(), ['mercado 50 Alimentação']);
});
