'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { QUESTIONS, REQUESTS } = require('../src/bot/ai-actions');
const { AI_FEATURES, consentedSeed, createAiHarness } = require('./helpers/ai-harness');
const { USERS, baseSeed } = require('./helpers/assistant-harness');

const { ana } = USERS;
const NOT_UNDERSTOOD = /Não entendi/;

function month(number, items) {
  return Object.fromEntries(items.map(([day, desc, value, cat], index) => {
    const date = `2026-0${number}-${day}`;

    return [`g${number}_${index}`, { cat, createdAt: `${date}T12:00:00.000Z`, date, desc, value }];
  }));
}

const usual = (number) => month(number, [
  ['01', 'Aluguel', 1200, 'Moradia'], ['03', 'Mercado Extra', 420, 'Alimentação'], ['12', 'Netflix', 55.9, 'Lazer'],
  ['15', 'Bar do Zé', 180, 'Lazer'], ['18', 'Uber', 130, 'Transporte'],
]);

function lifeSeed(user = {}) {
  return consentedSeed(baseSeed({
    [ana.tag]: {
      gastos: { '2026_5': usual(6), '2026_6': usual(7), '2026_7': usual(8), '2026_8': month(9, [['02', 'Mercado Extra', 300, 'Alimentação'], ['24', 'Uber', 32, 'Transporte']]) },
      perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 4000 },
      ...user,
    },
  }));
}

// Uma conversa em que a IA devolve, na ordem, o que está em `replies`. Texto vira resposta livre.
function chatWith(replies, options = {}) {
  const queue = [...replies];
  const chat = createAiHarness({
    deepseekChat: async () => {
      const reply = queue.shift();

      if (reply === undefined) {
        throw Object.assign(new Error('chamada de IA a mais'), { retryable: false });
      }

      return { text: typeof reply === 'string' ? reply : JSON.stringify({ confidence: 0.9, ...reply }), usage: {} };
    },
    seed: lifeSeed(options.user),
    ...options,
  });

  return { ...chat, left: () => queue.length };
}

const september = (chat) => Object.values(chat.userValue(ana, 'gastos/2026_8') || {}).filter(Boolean);

test('toda pergunta que a IA reconhece é respondida pelo bot, sem chamar a IA de novo', async () => {
  for (const intent of Object.keys(QUESTIONS)) {
    const chat = chatWith([{ intent }]);
    const answer = await chat.say(ana, 'xablau do meu dinheiro aí');

    assert.ok(answer, intent);
    assert.doesNotMatch(answer, NOT_UNDERSTOOD, intent);
    // "Onde posso economizar" ainda pede à IA para reescrever o texto, mas ninguém interpreta de novo.
    assert.equal(chat.prompts.filter(([{ content }]) => content.startsWith('Você interpreta mensagens')).length, 1, intent);
    assert.equal(september(chat).length, 2, intent);
  }
});

test('todo pedido da IA mostra a prévia e só grava depois do SIM', async () => {
  const rows = {
    annual_expense: [{ mes: 1, nome: 'IPVA', valor: 1800 }, 'janeiro sempre leva 1800 de ipva', (chat) => Object.keys(chat.userValue(ana, 'despesasAnuais') || {}).length, 1],
    bill_to_pay: [{ dia: 12, mes: 10, nome: 'pedreiro', valor: 700 }, 'o pedreiro leva 700 no dia 12 do mês dez', (chat) => Object.values(chat.userValue(ana, 'contasAvulsas') || {})[0]?.vencimento, '2026-10-12'],
    change_category: [{ categoria: 'Lazer', nome: 'uber' }, 'aquele uber conta como lazer', (chat) => september(chat).find(({ desc }) => desc === 'Uber').cat, 'Lazer'],
    change_value: [{ nome: 'uber', valor: 30 }, 'aquele uber deu 30 no fim das contas', (chat) => september(chat).find(({ desc }) => desc === 'Uber').value, 30],
    create_goal: [{ nome: 'viagem', prazo: '2027-07', valor: 5000 }, 'ver o mar ano que vem custa uns 5000', (chat) => Object.values(chat.firebase.getValue('metasCompartilhadas') || {})[0]?.nome, 'Viagem'],
    fixed_expense: [{ dia: 10, nome: 'internet', valor: 99 }, 'a internet leva 99 a cada dia 10', (chat) => Object.values(chat.userValue(ana, 'fixos') || {})[0]?.value, 99],
    invoice_amount: [{ dia: 12, nome: 'nubank', valor: 1200 }, 'o roxinho desse mês pesou, 1200 dia 12', (chat) => Object.values(chat.userValue(ana, 'faturasInformadas') || {}).find(Boolean)?.valor, 1200],
    monthly_goal: [{ valor: 500 }, 'bora separar 500 sempre que cair o pagamento', (chat) => chat.userValue(ana, 'metasEconomia/2026_8')?.valorMeta, 500],
    saved_money: [{ valor: 300 }, 'pinguei 300 naquele potinho', (chat) => Object.values(chat.userValue(ana, 'economias') || {})[0]?.valor, 300],
    set_balance: [{ valor: 900 }, 'restaram 900 por lá', (chat) => chat.userValue(ana, 'saldoInformado')?.valor, 900],
    set_income: [{ dia: 7, valor: 5200 }, 'troquei de firma, agora são 5200 no dia 7', (chat) => chat.userValue(ana, 'perfilFinanceiro/rendaMensal'), 5200],
    spending_limit: [{ categoria: 'Lazer', valor: 400 }, 'se der 400 de lazer, puxa minha orelha', (chat) => Object.values(chat.userValue(ana, 'alertas') || {})[0]?.limite, 400],
  };

  // Apagar tem teste próprio: ele lista e espera a escolha.
  assert.deepEqual([...Object.keys(rows), 'delete_expense'].sort(), Object.keys(REQUESTS).sort());

  for (const [intent, [fields, text, read, expected]] of Object.entries(rows)) {
    const chat = chatWith([{ intent, ...fields }]);
    const before = read(chat);

    assert.match(await chat.say(ana, text), /Responda \*SIM\* ou \*NÃO\*/, intent);
    assert.deepEqual(read(chat), before, intent);
    assert.doesNotMatch(await chat.say(ana, 'sim'), NOT_UNDERSTOOD, intent);
    assert.deepEqual(read(chat), expected, intent);
    assert.equal(chat.prompts.length, 1, intent);

    const refused = chatWith([{ intent, ...fields }]);

    await refused.say(ana, text);
    assert.match(await refused.say(ana, 'não'), /não mudei nada/, intent);
    assert.deepEqual(read(refused), before, intent);
  }
});

test('quando falta só o valor, a resposta da pessoa completa o pedido', async () => {
  const saving = chatWith([{ intent: 'saved_money', valor: 777 }]);

  // O 777 é invenção da IA: a pessoa não citou valor nenhum.
  assert.match(await saving.say(ana, 'botei um dinheirinho no potinho'), /Quanto você guardou\?/);
  assert.equal(saving.userValue(ana, 'economias'), undefined);
  assert.match(await saving.say(ana, 'uns 300'), /Você guardou \*R\$ 300\*/);
  assert.equal(Object.values(saving.userValue(ana, 'economias'))[0].valor, 300);

  const movie = chatWith([{ intent: 'register_expense', nome: 'cinema' }]);

  assert.match(await movie.say(ana, 'ontem rolou cinema com a galera'), /Quanto foi \*Cinema\*\?/i);
  assert.match(await movie.say(ana, '42'), /R\$ 42,00[^]*24\/09\/2026/);
  assert.equal(september(movie).length, 3);

  const bill = chatWith([{ intent: 'fixed_expense', nome: 'internet', valor: 99 }]);

  assert.match(await bill.say(ana, 'a internet leva 99 embora'), /Que dia vence \*Internet\*, R\$ 99\?/);
  assert.equal(bill.userValue(ana, 'fixos'), undefined);
  assert.match(await bill.say(ana, 'lá pelo dia 10'), /Gasto fixo cadastrado/);
  assert.equal(Object.values(bill.userValue(ana, 'fixos'))[0].dia, 10);

  const toPay = chatWith([{ intent: 'bill_to_pay', nome: 'pedreiro', valor: 700 }]);

  assert.match(await toPay.say(ana, 'o pedreiro ainda vai me levar 700'), /Para que dia é \*Pedreiro\*, R\$ 700\?/);
  assert.equal(toPay.userValue(ana, 'contasAvulsas'), undefined);
  assert.match(await toPay.say(ana, 'dia 12'), /para \*Pedreiro\*, até 12\/10|\*Pedreiro\*: R\$ 700, para 12\/10/);

  const gaveUp = chatWith([{ intent: 'saved_money' }]);

  await gaveUp.say(ana, 'botei um dinheirinho no potinho');
  assert.match(await gaveUp.say(ana, 'não'), /não mudei nada/);
  assert.equal(gaveUp.userValue(ana, 'economias'), undefined);
});

test('o gasto dito de um jeito solto usa as palavras da pessoa e espera o SIM', async () => {
  const chat = chatWith([{ categoria: 'Lazer', intent: 'register_expense', nome: 'boliche', valor: 55 }]);

  assert.match(await chat.say(ana, 'ontem lá se foram uns 55 conto no boliche com a galera'), /Registrar este gasto\? Boliche — R\$ 55,00 \(Lazer\) em 24\/09\/2026/);
  assert.equal(september(chat).length, 2);
  await chat.say(ana, 'sim');
  assert.equal(september(chat).find(({ desc }) => /boliche/i.test(desc)).date, '2026-09-24');
});

test('a pergunta aberta ao gravar um gasto da IA não some com o SIM', async () => {
  const chat = chatWith([{ categoria: 'Moradia', intent: 'register_expense', nome: 'aluguel', valor: 1200 }]);

  // O mercado de todo mês (R$ 300) já fica separado.
  assert.match(await chat.say(ana, 'meu saldo é 3000'), /R\$ 2\.700 livres/);
  chat.clock.now = new Date(chat.clock.now.getTime() + 60000);
  assert.match(await chat.say(ana, 'lá se foram os 1200 do aluguel para a conta do dono'), /Registrar este gasto\? Aluguel/);
  assert.match(await chat.say(ana, 'sim'), /✅ (?:Anot|Pronto, anot)[^]*Esse pagamento já tinha saído dos \*R\$ 3\.000\*/);
  assert.match(await chat.say(ana, 'sim'), /não descontei de novo[^]*R\$ 2\.700 livres/);
  assert.equal(chat.left(), 0);
});

test('apagar pela IA só lista os parecidos e espera a escolha', async () => {
  const chat = chatWith([{ intent: 'delete_expense', nome: 'uber' }]);

  assert.match(await chat.say(ana, 'aquele uber não fui eu'), /1\. Uber — R\$ 32,00/);
  assert.equal(september(chat).length, 2);
  await chat.say(ana, 'cancelar');
  assert.equal(september(chat).length, 2);
});

test('uma frase longa que só parece gasto é decidida pela IA antes de gravar', async () => {
  const saving = chatWith([{ intent: 'saved_money', valor: 200 }]);

  assert.match(await saving.say(ana, 'preparei o bolso e separei uns trocados, 200'), /Anoto que você guardou R\$ 200\?/);
  assert.equal(september(saving).length, 2);

  // Era mesmo um gasto: grava direto, como sempre foi. O mesmo vale se a IA falhar.
  for (const replies of [[{ intent: 'register_expense', valor: 45 }], [{ intent: 'smalltalk', resposta: 'Que delícia!' }], []]) {
    const lunch = chatWith(replies);

    assert.match(await lunch.say(ana, 'almoço com a equipe do trabalho 45'), /✅ (?:Anot|Pronto, anot)[^]*R\$ 45,00/);
    assert.equal(september(lunch).length, 3);
  }

  // Um gasto claro nem passa pela IA.
  const clear = chatWith([]);

  assert.match(await clear.say(ana, 'gastei 45 no almoço com a equipe do trabalho'), /✅ (?:Anot|Pronto, anot)/);
  assert.equal(clear.prompts.length, 0);
});

test('a IA responde com os números da pessoa e um valor inventado não chega até ela', async () => {
  const good = chatWith([{ intent: 'question', precisaDados: true }, 'Melhor esperar: seu gasto médio é de *R$ 1.990* por mês.\n*quanto posso gastar?*']);

  assert.equal(await good.say(ana, 'compensa largar o aluguel e financiar um apê?'), 'Melhor esperar: seu gasto médio é de *R$ 1.990* por mês.\n*quanto posso gastar?*');

  const data = JSON.parse(good.prompts[1].at(-1).content.split('Dados agregados:\n')[1]);

  assert.equal(data.gastoMedio.porMes, 1986);
  assert.deepEqual(data.gastoMedio.maiores[0], { categoria: 'Moradia', porMes: 1200 });
  assert.deepEqual({ bom: data.guardarPorMes.bom, excelente: data.guardarPorMes.excelente }, { bom: 250, excelente: 650 });
  assert.equal(data.ateOSalario.pagamento, '2026-10-05');

  for (const reply of ['Fica tranquilo, você tem R$ 9.999 livres.', 'O Tesouro Selic rende 14,25% ao ano, vá fundo.', '']) {
    const chat = chatWith([{ intent: 'question', precisaDados: true }, reply]);
    const answer = await chat.say(ana, 'compensa largar o aluguel e financiar um apê?');

    assert.match(answer, /Seus números de hoje:[^]*Livre até o próximo salário[^]*R\$ 250 é bom/, reply);
    assert.doesNotMatch(answer, /9\.999|14,25/);
  }

  // A resposta direta segue a mesma regra. Aqui a segunda chamada falha, então vão os números.
  const direct = chatWith([{ intent: 'question', precisaDados: false, resposta: 'Guarde R$ 800 por mês.' }]);

  assert.match(await direct.say(ana, 'compensa largar o aluguel e financiar um apê?'), /Seus números de hoje/);
});

test('nos relatórios, a IA só muda o jeito de escrever: número trocado volta ao texto do bot', async () => {
  const rows = [
    ['resumo do mês', 'Em setembro foram R$ 332,00, quase tudo no mercado.', 'Em setembro foram R$ 990,00.'],
    ['onde posso economizar?', 'Alimentação levou R$ 300,00 do seu mês.', 'Corte 35% do lazer e guarde R$ 640,00.'],
    ['plano da semana', 'No mês foram R$ 332,00 até agora.', 'Gaste só R$ 77,00 por dia.'],
  ];

  for (const [question, right, wrong] of rows) {
    assert.match(await chatWith([right]).say(ana, question), new RegExp(right.replace(/[$.*]/g, '\\$&')), question);

    const answer = await chatWith([wrong]).say(ana, question);

    assert.doesNotMatch(answer, /990|640|77,00/, question);
    assert.match(answer, /R\$ /, question);
  }
});

test('a IA recebe só números, categorias prontas e prazos', async () => {
  const chat = chatWith([{ intent: 'question', precisaDados: true }, 'Vá com calma.'], {
    user: {
      assinaturas: {},
      categorias: { c1: { nome: 'Terapia Secreta' } },
      despesasAnuais: { a1: { criadoEm: '2026-08-01T12:00:00.000Z', mes: 1, nome: 'Seguro Sigiloso', valor: 1200 } },
      fixos: { f1: { desc: 'Clube Escondido', dia: 10, value: 80 } },
      metas: { m1: { alvo: 5000, criadoEm: '2026-08-01T12:00:00.000Z', nome: 'Fuga Planejada' } },
      gastos: { '2026_8': { g1: { cat: 'Terapia Secreta', createdAt: '2026-09-10T12:00:00.000Z', date: '2026-09-10', desc: 'Loja Discreta', value: 90 } } },
    },
  });

  await chat.say(ana, 'compensa largar o aluguel e financiar um apê?');

  const sent = JSON.stringify(chat.prompts);

  assert.doesNotMatch(sent, /Secreta|Sigiloso|Escondido|Planejada|Discreta|Ana Souza|5511911111111|111111/);
  assert.match(sent, /Outras/);
});

test('a mensagem anterior dá sentido ao "e se for 500?"', async () => {
  const chat = chatWith([{ intent: 'can_spend', valor: 300 }, { intent: 'can_spend', valor: 500 }]);

  assert.match(await chat.say(ana, 'rola um tênis de 300?'), /Depois de gastar R\$ 300/);
  assert.match(await chat.say(ana, 'e um de 500, rola?'), /Depois de gastar R\$ 500/);
  const [first, note, second] = chat.prompts[1].slice(1);

  assert.deepEqual([first, second], [{ content: 'rola um tênis de 300?', role: 'user' }, { content: 'e um de 500, rola?', role: 'user' }]);
  assert.deepEqual([note.role, JSON.parse(note.content)], ['assistant', { intent: 'can_spend' }]);
});

test('o pedido feito antes do consentimento continua depois do "aceito"', async () => {
  // Sem resposta pronta, a IA falha: a pessoa fica sabendo que a pergunta não foi adiante.
  for (const [replies, expected] of [[[{ intent: 'can_spend', valor: 300 }], /IA ativada[^]*Depois de gastar R\$ 300/], [[], /IA ativada[^]*Não consegui responder[^]*mandar de novo\?$/]]) {
    const seed = lifeSeed();

    delete seed.grupos.SALVAMONEY.usuarios[ana.tag].privacidade;

    const chat = chatWith(replies, { seed });

    assert.match(await chat.say(ana, 'rola um tênis de 300?'), /aceito/i);
    assert.equal(chat.prompts.length, 0);
    assert.match(await chat.say(ana, 'aceito'), expected);
  }
});

test('painel desligado não aparece para a IA nem é aberto por ela', async () => {
  const chat = chatWith([{ intent: 'panel' }], { features: { ...AI_FEATURES, webPanel: false } });

  assert.match(await chat.say(ana, 'xablau do meu dinheiro aí'), NOT_UNDERSTOOD);
  assert.doesNotMatch(chat.prompts[0][0].content, /panel/);
});

test('campo estranho da IA é ignorado e o pedido segue', async () => {
  const chat = chatWith([{ dia: 'dia dez', intent: 'can_spend', mes: 99, nome: 42, prazo: ['2027'], valor: 300 }]);

  assert.match(await chat.say(ana, 'rola um tênis de 300?'), /Depois de gastar R\$ 300/);
});
