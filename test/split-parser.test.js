'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fillCommand } = require('../src/bot/missing-piece');
const { computeShares, parseSplitMessage } = require('../src/bot/split-parser');

const FRIENDS = [
  { apelido: 'Carlos', estado: 'ativa', tag: '222222' },
  { apelido: 'Ana', estado: 'ativa', tag: '333333' },
  { apelido: 'Beto trabalho', estado: 'ativa', tag: '444444' },
  { apelido: 'Beto faculdade', estado: 'ativa', tag: '555555' },
];
const CARDS = [
  { apelido: 'Nubank', diaFechamento: 3, diaVencimento: 10, id: 'c1', padrao: true },
  { apelido: 'Inter', diaFechamento: 20, diaVencimento: 28, id: 'c2' },
];

function parse(text) {
  return parseSplitMessage(text, { cards: CARDS, friends: FRIENDS });
}

function shares(result) {
  return Object.fromEntries(result.draft.participants.map((person) => [person.apelido, person.cents]));
}

test('split: "dividir 150 com Carlos" divide igualmente entre quem pagou e Carlos', () => {
  const result = parse('dividir 150 com Carlos');

  assert.equal(result.draft.totalCents, 15000);
  assert.deepEqual(shares(result), { Carlos: 7500 });
  assert.equal(result.draft.payerCents, 7500);
  assert.equal(result.draft.includePayer, true);
});

test('split: valor devido explícito tem prioridade ("Carlos me deve 150")', () => {
  const result = parse('a conta deu 300 e Carlos me deve 150');

  assert.equal(result.draft.totalCents, 30000);
  assert.deepEqual(result.draft.participants.map((person) => person.mode), ['explicito']);
  assert.deepEqual(shares(result), { Carlos: 15000 });
  assert.equal(result.draft.payerCents, 15000);
});

test('split: fração explícita ("Carlos deve metade") vem antes da divisão igual', () => {
  const result = parse('a conta deu 300 e Carlos deve metade');

  assert.deepEqual(shares(result), { Carlos: 15000 });
  assert.equal(result.draft.participants[0].mode, 'fracao');
});

test('split: três participantes dividem 180 em R$ 60 cada', () => {
  const result = parse('dividir 180 com Carlos e Ana');

  assert.deepEqual(shares(result), { Ana: 6000, Carlos: 6000 });
  assert.equal(result.draft.payerCents, 6000);
});

test('split: "somente entre" exclui quem pagou da divisão', () => {
  const result = parse('dividir 180 somente entre Carlos e Ana');

  assert.equal(result.draft.includePayer, false);
  assert.deepEqual(shares(result), { Ana: 9000, Carlos: 9000 });
  assert.equal(result.draft.payerCents, 0);
});

test('split: valores diferentes explícitos por pessoa', () => {
  const result = parse('dividir 200 com Carlos e Ana, Carlos 50 e Ana 80');

  assert.deepEqual(shares(result), { Ana: 8000, Carlos: 5000 });
  assert.equal(result.draft.payerCents, 7000);
});

test('split: arredondamento fica com quem pagou e nunca passa de 2 casas', () => {
  const result = parse('dividir 100 com Carlos e Ana');
  const all = [...result.draft.participants.map((person) => person.cents), result.draft.payerCents];

  assert.deepEqual(shares(result), { Ana: 3333, Carlos: 3333 });
  assert.equal(result.draft.payerCents, 3334);
  assert.equal(all.reduce((sum, value) => sum + value, 0), 10000);
  assert.ok(all.every(Number.isInteger));
});

test('split: arredondamento sem o pagador participar também é absorvido por ele', () => {
  const computed = computeShares({
    includePayer: false,
    people: [{ tag: 'a' }, { tag: 'b' }, { tag: 'c' }],
    totalCents: 10000,
  });

  assert.deepEqual(computed.participants.map((person) => person.cents), [3333, 3333, 3333]);
  assert.equal(computed.payerCents, 1);
});

test('split: português informal e erros de digitação ("divdir", "c carlos", "rachar")', () => {
  const typo = parse('divdir 90 do almoço c carlos');
  const informal = parse('rachar a pizza 80 com carlos no pix');

  assert.deepEqual(shares(typo), { Carlos: 4500 });
  assert.equal(typo.draft.description, 'Almoço');
  assert.deepEqual(shares(informal), { Carlos: 4000 });
  assert.equal(informal.draft.payment.tipo, 'pix');
  assert.equal(informal.draft.description, 'Pizza');
});

test('split: frase explícita com cartão identifica o cartão pelo apelido', () => {
  const result = parse('dividir 150 no Nubank com Carlos');

  assert.deepEqual(result.draft.payment, { cardId: 'c1', cardName: 'Nubank', tipo: 'cartao' });
});

test('split: parcelamento em cartão é identificado', () => {
  const result = parse('dividir 1200 em 3x no Inter com Carlos');

  assert.equal(result.draft.installments, 3);
  assert.equal(result.draft.payment.cardId, 'c2');
  assert.equal(result.draft.totalCents, 120000);
});

test('split: "Almocei com Carlos" não cria cobrança (sem verbo financeiro)', () => {
  assert.equal(parse('Almocei com Carlos'), null);
  assert.equal(parse('fui ao cinema com Ana ontem'), null);
});

test('split: nomes repetidos pedem o apelido completo em vez de adivinhar', () => {
  const result = parse('dividir 100 com Beto');

  assert.match(result.ambiguity, /Beto trabalho ou Beto faculdade/);
  assert.deepEqual(shares(parse('dividir 100 com Beto trabalho')), { 'Beto trabalho': 5000 });
});

test('split: amigo desconhecido e valor ausente geram perguntas claras', () => {
  assert.match(parse('dividir 150 com Pedro').error, /Não encontrei Pedro/);
  assert.match(parse('dividir com Carlos').error, /valor total/);
  assert.match(parse('dividir 150').error, /Com quem/);
});

test('split: percentual explícito e pronome com um único amigo', () => {
  const result = parse('dividir 200 com Carlos, ele paga 30%');

  assert.deepEqual(shares(result), { Carlos: 6000 });
  assert.equal(result.draft.participants[0].mode, 'percentual');
  assert.match(parse('dividir 90 com Carlos e Ana, ela paga 30').ambiguity, /ele\/ela/);
});

test('split: valores acima do total são recusados', () => {
  assert.match(parse('dividir 100 com Carlos e Ana, Carlos 80 e Ana 50').error, /mais que o total/);
});

test('split: cobrança direta por apelido; código de amigo vale como apelido e o de quem não é amigo não grava', () => {
  const charge = parse('cobrar 80 do Carlos pelo almoço');

  assert.equal(charge.draft.kind, 'charge');
  assert.equal(charge.draft.totalCents, null);
  assert.deepEqual(shares(charge), { Carlos: 8000 });
  // Com as divisões ligadas, o código de 6 dígitos não segue mais para o fluxo antigo de cobrança.
  assert.deepEqual(shares(parse('dividir 150 tag 222222')), { Carlos: 7500 });
  assert.match(parse('dividir 150 tag 123456').error, /^Para dividir, a pessoa precisa ser sua amiga aqui\./);
});

test('split: perguntar se o amigo deve algo não é pedir uma cobrança', () => {
  for (const text of ['o Carlos me deve algo?', 'o Carlos e a Bia me devem alguma coisa', 'quanto o Carlos me deve?', 'a Bia me deve?', 'será que o Carlos me deve']) {
    assert.equal(parse(text), null, text);
  }

  // Com o valor, ou dito como afirmação, continua sendo o começo de uma cobrança.
  assert.deepEqual(shares(parse('Carlos me deve 150')), { Carlos: 15000 });
  assert.match(parse('Carlos me deve').error, /^Quanto é a parte de \*Carlos\*\?/);
});

// ---- Como as pessoas pedem para dividir ----

const PEOPLE = ['João', 'Pedro', 'Lucas', 'Gabriel', 'Júlia', 'Carlos', 'Bia']
  .map((apelido, index) => ({ apelido, estado: 'ativa', tag: String(100001 + index) }));
const LAST = {
  cardId: 'c2', cardName: 'Inter', cents: 20001, date: '2026-09-24', description: 'Mercado', installments: 3, paymentType: 'cartao', ref: { id: 'g1', month: '2026-09' },
};
const read = (text, options = {}) => parseSplitMessage(text, { cards: CARDS, friends: PEOPLE, ...options });
// A resposta da pessoa no lugar vazio do pedido, como a conversa faz.
const fill = (template, answer) => fillCommand(template, answer, { friends: PEOPLE, today: '2026-09-25' }).command;

// A divisão em uma linha: o total, quem paga o quê e a regra de cada um.
function summary({ draft } = {}) {
  assert.ok(draft, 'a frase deveria virar uma divisão');
  // O rascunho fica guardado na conversa em JSON: nada pode se perder no caminho.
  assert.deepEqual(JSON.parse(JSON.stringify(draft)), draft);
  assert.ok(draft.kind === 'charge' || draft.payerCents + draft.participants.reduce((sum, { cents }) => sum + cents, 0) === draft.totalCents);

  return {
    payer: draft.payerCents,
    total: draft.totalCents,
    ...Object.fromEntries(draft.participants.map(({ apelido, cents, mode }) => [apelido, mode === 'igual' ? cents : [cents, mode]])),
  };
}

test('dia a dia: as nove frases do pedido', () => {
  assert.deepEqual(summary(read('Gastei 180 no restaurante, divide entre mim, João e Pedro.')), { João: 6000, payer: 6000, Pedro: 6000, total: 18000 });
  assert.deepEqual(summary(read('Paguei 120 de Uber, divide comigo e Bia.')), { Bia: 6000, payer: 6000, total: 12000 });

  const tv = read('Comprei uma televisão de 3 mil em 10 vezes, metade é do João.');

  assert.deepEqual(summary(tv), { João: [150000, 'fracao'], payer: 150000, total: 300000 });
  assert.equal(tv.draft.installments, 10);
  assert.equal(tv.draft.description, 'Televisão');

  assert.deepEqual(summary(read('Paguei 200, mas o Pedro ficou de me devolver 80.')), { payer: 12000, Pedro: [8000, 'explicito'], total: 20000 });
  assert.deepEqual(summary(read('Divide essa última compra com a Júlia.', { lastExpense: LAST })), { Júlia: 10000, payer: 10001, total: 20001 });
  assert.deepEqual(read('O João pagou tudo, eu devo 45 para ele.'), { owe: { apelido: 'João', cents: 4500, description: null, tag: '100001' } });
  assert.match(read('Divide igualmente entre nós quatro.', { lastExpense: LAST }).error, /^Você falou em 4 pessoas, e faltam 3 nomes\. Com quem você quer dividir\?/);
  assert.deepEqual(summary(read('Eu pago 50%, o Lucas 30% e o Pedro 20%.', { lastExpense: { ...LAST, cents: 30000 } })), {
    Lucas: [9000, 'percentual'], payer: 15000, Pedro: [6000, 'percentual'], total: 30000,
  });
  assert.deepEqual(summary(read('Dos 300 reais, 100 são meus e o restante é do Gabriel.')), { Gabriel: [20000, 'restante'], payer: 10000, total: 30000 });
});

test('dia a dia: outras formas de pedir a mesma divisão', () => {
  const same = {
    'Gastei 180 no restaurante, divide entre mim, João e Pedro.': [
      'gastei 180 no restaurante divide entre eu joao e pedro',
      'Gastei R$ 180,00 no restaurante. Racha com o João e o Pedro',
      'gastei cento e oitenta no restaurante, divide aí com joão e pedro',
      'divide 180 do restaurante por três: eu, João e Pedro',
      '180 de restaurante, divide em partes iguais com o João e o Pedro por favor',
      '*gastei 180 no restaurante*, dividi c/ João e Pedro',
    ],
    'Paguei 120 de Uber, divide comigo e Bia.': [
      'paguei 120 de uber, racha comigo e com a bia',
      'paguei 120 de uber divide eu e a bia',
      'paguei 120 de Uber, meio a meio com a Bia',
      'uber 120 dividido com a Bia',
      'paguei 120 de uber, cada um paga a metade, eu e a Bia, divide',
    ],
    'Dos 300 reais, 100 são meus e o restante é do Gabriel.': [
      'dos 300 reais, 100 é meu e o resto é do gabriel',
      'dos 300, 100 são meus e o que sobrar fica com o Gabriel',
    ],
    'Paguei 200, mas o Pedro ficou de me devolver 80.': [
      'paguei 200, o Pedro vai me pagar 80',
      'paguei 200 e 80 é do Pedro',
      'paguei 200, vou receber 80 do Pedro',
      'o Pedro me deve 80 desses 200',
      'paguei 200, a parte do Pedro é 80',
      'paguei duzentos, o Pedro tem que me dar oitenta',
    ],
  };

  Object.entries(same).forEach(([known, others]) => others.forEach((text) => {
    assert.deepEqual(summary(read(text)), summary(read(known)), text);
  }));
});

test('dia a dia: a parte de cada um vem com a regra que a pessoa disse', () => {
  const rulesOf = (text, options) => {
    const { draft } = read(text, options);

    return [draft.own, ...draft.participants.map(({ cents, explicitCents, fraction, mode, percent }) => ({ cents, mode, ...JSON.parse(JSON.stringify({ explicitCents, fraction, percent })) }))];
  };

  assert.deepEqual(rulesOf('gastei 180 no restaurante, divide com João'), [null, { cents: 9000, mode: 'igual' }]);
  assert.deepEqual(rulesOf('comprei um sofá de 1.200 em 6x no Nubank, um terço é da Bia'), [null, { cents: 40000, fraction: { den: 3, num: 1 }, mode: 'fracao' }]);
  assert.deepEqual(rulesOf('comprei um sofá de 1.200, dois terços são da Bia'), [null, { cents: 80000, fraction: { den: 3, num: 2 }, mode: 'fracao' }]);
  assert.deepEqual(rulesOf('paguei 90 de pizza e a Bia vai me dar 30'), [null, { cents: 3000, explicitCents: 3000, mode: 'explicito' }]);
  assert.deepEqual(rulesOf('paguei 200, eu pago 60% e o João 40%'), [{ percent: 60 }, { cents: 8000, mode: 'percentual', percent: 40 }]);
  assert.deepEqual(rulesOf('gastei 100 no mercado, 30 é do João e o resto é meu'), [{ mode: 'restante' }, { cents: 3000, explicitCents: 3000, mode: 'explicito' }]);
  assert.deepEqual(rulesOf('dos 300 reais, 100 são meus e o restante é do Gabriel'), [{ explicitCents: 10000 }, { cents: 20000, mode: 'restante' }]);
  // "O resto" para duas pessoas se divide entre elas.
  assert.deepEqual(rulesOf('paguei 300, eu fico com 100 e o resto é do João e da Bia'), [{ explicitCents: 10000 }, { cents: 10000, mode: 'restante' }, { cents: 10000, mode: 'restante' }]);
});

test('dia a dia: compra parcelada, cartão e valores por extenso', () => {
  const sofa = read('comprei um sofá de 1.200 em 6x no Nubank, um terço é da Bia').draft;

  assert.deepEqual([sofa.totalCents, sofa.installments, sofa.payment, sofa.description], [120000, 6, { cardId: 'c1', cardName: 'Nubank', tipo: 'cartao' }, 'Sofá']);

  for (const [text, total, installments] of [
    ['comprei uma tv de três mil em dez vezes, metade do João', 300000, 10],
    ['comprei uma tv em 10x de 300, metade é do João', 300000, 10],
    ['comprei uma tv de 1,5 mil em 3x, metade é do João', 150000, 3],
    ['comprei uma tv de mil e duzentos, o João paga metade', 120000, null],
    ['comprei um iphone 15 de R$ 5.000 em 10x, metade é do joao', 500000, 10],
    ['comprei uma tv de 3000 em 10x, o João paga 150 por mês', 300000, 10],
  ]) {
    const { draft } = read(text);

    assert.deepEqual([draft.totalCents, draft.installments, draft.payerCents], [total, installments, total / 2], text);
  }
});

test('dia a dia: a última compra só é usada quando a frase aponta para ela e não traz um valor', () => {
  const pointing = [
    'Divide essa última compra com a Júlia.', 'divide isso com a Júlia', 'racha esse gasto com a Júlia', 'divide o último gasto com a Júlia', 'divide com a Júlia',
    'racha aí com a julia', 'divide a compra que acabei de fazer com a Júlia', 'dvide isso com a Julia', 'metade é da Júlia', 'divide essa com a Júlia',
  ];

  pointing.forEach((text) => {
    // Quem chama ainda não procurou a última compra: o leitor pede que ela venha.
    assert.deepEqual(read(text), { needsLast: true }, text);

    const { draft } = read(text, { lastExpense: LAST });

    assert.deepEqual([draft.totalCents, draft.participants.map(({ apelido, cents }) => [apelido, cents])], [20001, [['Júlia', 10000]]], text);
    assert.deepEqual([draft.expenseRef, draft.description, draft.installments, draft.payment], [LAST.ref, 'Mercado', 3, { cardId: 'c2', cardName: 'Inter', tipo: 'cartao' }], text);

    // Ninguém contou nenhuma compra ainda: a pergunta de sempre, com o pedido pronto para receber o valor.
    const { error, template } = read(text, { lastExpense: null });

    assert.match(error, /^Qual foi o valor total\?/, text);
    assert.deepEqual(summary(read(fill(template, '50'))), { ...summary(read('dividir 50 com a Júlia')), ...(/metade/.test(text) ? { Júlia: [2500, 'fracao'] } : {}) }, text);
  });

  // O que a pessoa diz agora vale mais do que a última compra.
  assert.equal(read('divide esses 80 com a Júlia', { lastExpense: LAST }).draft.totalCents, 8000);
  assert.equal('expenseRef' in read('divide esses 80 com a Júlia', { lastExpense: LAST }).draft, false);
  assert.deepEqual(read('divide essa compra com a Júlia, foi no pix', { lastExpense: LAST }).draft.payment, { cardId: null, cardName: null, tipo: 'pix' });
  // "Dividir com Carlos", sem apontar para nada, pode ser uma conta nova: continua perguntando o total.
  assert.match(read('dividir com Carlos', { lastExpense: LAST }).error, /^Qual foi o valor total\?/);
  assert.match(read('comprei uma tv, metade é do João', { lastExpense: LAST }).error, /^Qual foi o valor total\?/);
  // A pessoa fala de outra compra, e não da última que contou.
  assert.match(read('divide essa pizza com a Júlia', { lastExpense: LAST }).error, /^A última compra que você me contou foi \*Mercado\*, de R\$ 200,01\. É essa\?/);
});

test('dia a dia: "eu pago 50%, o Lucas 30% e o Pedro 20%" fecha a conta sem perder nenhum centavo', () => {
  assert.deepEqual(read('Eu pago 50%, o Lucas 30% e o Pedro 20%.'), { needsLast: true });

  for (const cents of [1, 10, 33, 100, 101, 9999, 10001, 12345, 20001, 333333]) {
    for (const [own, first, second] of [[50, 30, 20], [40, 30, 30], [33.4, 33.3, 33.3], [10, 45, 45]]) {
      const text = `eu pago ${String(own).replace('.', ',')}%, o Lucas ${String(first).replace('.', ',')}% e o Pedro ${String(second).replace('.', ',')}%`;
      const result = read(text, { lastExpense: { ...LAST, cents } });

      // Em uma conta de centavos a parte de alguém pode dar zero: aí o bot avisa em vez de cobrar R$ 0,00.
      if (result.error) {
        assert.match(result.error, /a parte de alguém ficou zerada/, `${text} de ${cents}`);
        continue;
      }

      const { participants, payerCents } = result.draft;

      assert.equal(payerCents + participants[0].cents + participants[1].cents, cents);
      assert.deepEqual(participants.map(({ cents: share }) => share), [first, second].map((percent) => Math.floor(cents * percent / 100 + 1e-6)), `${text} de ${cents}`);
      assert.ok(Math.abs(payerCents - cents * own / 100) < 2, `${text} de ${cents}`);
    }
  }
});

test('dia a dia: partes que não fecham são um aviso, e não uma conta errada', () => {
  for (const [text, pattern] of [
    ['Eu pago 50%, o Lucas 30% e o Pedro 40%', /somam 120%, mais que o total/],
    ['Eu pago 50%, o Lucas 30% e o Pedro 10%', /somam 90%, menos que o total/],
    ['dividir 100 com Lucas e Pedro, Lucas paga 80% e Pedro 40%', /somam 120%, mais que o total/],
    ['paguei 50 no uber, o João vai me pagar 80', /somam R\$ 80,00, mais que o total/],
    ['dos 300 reais, 100 são meus e 150 do Gabriel', /somam R\$ 250,00, menos que o total/],
    // "50" para duas pessoas: cada uma, ou as duas juntas?
    ['paguei 200, o Pedro e a Bia vão me pagar 50', /^\*50\* é a parte de cada pessoa ou a soma de Pedro e Bia\?/],
    // Um percentual sem dono não some da conta.
    ['dividir 200 com a Bia, 30%', /^Não entendi com quem fica \*30%\*/],
    ['dividi 50 com a Bia e 20 com o Carlos', /^Vi mais de um valor: R\$ 50,00 e R\$ 20,00/],
    ['paguei 100, o resto é do João', /preciso das outras partes/],
    ['dividir 200 em 5 com a Bia', /^São 5 pessoas ou 5 parcelas\?/],
  ]) {
    assert.match(read(text).error || '', pattern, text);
  }
});

test('dia a dia: "50 cada" vale para todo mundo da conta', () => {
  assert.deepEqual(summary(read('rachei o uber com a Bia, 20 cada')), { Bia: 2000, payer: 2000, total: 4000 });
  assert.deepEqual(summary(read('dividir 90 com João e Pedro, 30 cada um')), { João: 3000, payer: 3000, Pedro: 3000, total: 9000 });
  assert.deepEqual(summary(read('paguei 200, o Pedro e a Bia vão me pagar 50 cada')), { Bia: [5000, 'explicito'], payer: 10000, Pedro: [5000, 'explicito'], total: 20000 });
  assert.match(read('dividir 90 com João e Pedro, 50 cada').error, /não fecha com a conta de R\$ 90,00/);
});

// ---- Quem deve é quem fala ----

test('dívida: "devo 45 pro João" só vale quando João é um amigo', () => {
  for (const [text, apelido, cents, description] of [
    ['devo 45 pro João', 'João', 4500, null],
    ['O João pagou tudo e eu devo 45', 'João', 4500, null],
    ['quem pagou foi o João, eu devo 45', 'João', 4500, null],
    ['o João pagou tudo, tenho que devolver 45 pra ele', 'João', 4500, null],
    ['o João pagou tudo, me cobra 45', 'João', 4500, null],
    ['to devendo 30 pra Bia do almoço', 'Bia', 3000, 'Almoço'],
    ['tô devendo trinta reais pra bia do almoço', 'Bia', 3000, 'Almoço'],
    ['fiquei devendo 20 ao Pedro', 'Pedro', 2000, null],
    ['a Bia pagou o almoço, minha parte é 30', 'Bia', 3000, 'Almoço'],
    ['o João pagou 90 do almoço, eu devo metade', 'João', 4500, 'Almoço'],
    ['o João pagou 100 do almoço, eu fico com 30%', 'João', 3000, 'Almoço'],
  ]) {
    const { tag } = PEOPLE.find((friend) => friend.apelido === apelido);

    assert.deepEqual(read(text), { owe: { apelido, cents, description, tag } }, text);
  }

  for (const text of ['devo 45 pro Marcos', 'devo 500 no cartão', 'devo 300 pro banco', 'não devo 45 pro João', 'quanto devo pro João?', 'devo 45 pro João?', 'já paguei os 45 que devo pro João',
    'tenho que pagar 45 pro João', 'o Carlos deve 50 pra Bia', 'devo dinheiro pro João']) {
    assert.equal(read(text), null, text);
  }

  // Sem o valor, a pergunta já volta com o pedido montado.
  const asked = read('tô devendo pro Pedro');

  assert.match(asked.error, /^Quanto você deve para \*Pedro\*\?/);
  assert.deepEqual(read(fill(asked.template, '20')), { owe: { apelido: 'Pedro', cents: 2000, description: null, tag: '100002' } });
  assert.match(read('devo 45 pro João e 30 pra Bia').error, /^Me conte uma dívida por vez/);
});

test('dívida: quando o amigo pagou, nunca sai uma cobrança contra ele', () => {
  const paidBy = read('o João pagou 90 do almoço, divide entre nós').paidBy;

  assert.deepEqual(paidBy, { apelido: 'João', description: 'Almoço', others: [], shareCents: 4500, tag: '100001', totalCents: 9000 });

  for (const text of ['o João pagou tudo, divide entre nós', 'o João pagou 90, cobra 45', 'o João pagou tudo, cobra 45', 'o João pagou o almoço, metade é minha',
    'o João pagou 90 do almoço, eu pago 30 e ele 60', 'o João comprou os ingressos por 90, divide comigo', 'o João bancou o jantar de 90, racha entre nós dois']) {
    const result = read(text, { lastExpense: LAST });

    assert.ok(!result?.draft, text);
    assert.ok(!result?.paidBy || result.paidBy.tag === '100001', text);
  }

  // Quem deve é a Bia, e não quem pagou.
  assert.deepEqual(read('o João pagou o almoço, cobra 45 da Bia').draft.participants.map(({ apelido, cents }) => [apelido, cents]), [['Bia', 4500]]);
});

// ---- Quantas pessoas ----

test('nós quatro: conta quem fala e pergunta os nomes que faltam', () => {
  for (const text of ['Divide igualmente entre nós quatro.', 'divide entre nós 4', 'racha pra nós quatro', 'divide isso por nós quatro']) {
    assert.deepEqual(read(text), { needsLast: true }, text);

    const { error, template } = read(text, { lastExpense: LAST });

    assert.match(error, /^Você falou em 4 pessoas, e faltam 3 nomes\./, text);
    assert.doesNotMatch(template, /200|\{valor\}/, text);
    // "João, Pedro e Lucas" entra no lugar vazio, e a última compra continua sendo a da conta.
    assert.deepEqual(summary(read(fill(template, 'João, Pedro e Lucas'), { lastExpense: LAST })), { João: 5000, Lucas: 5000, payer: 5001, Pedro: 5000, total: 20001 }, text);
  }

  // Sem nenhuma compra contada, primeiro vem o valor e depois os nomes.
  const first = read('Divide igualmente entre nós quatro.', { lastExpense: null });

  assert.match(first.error, /^Qual foi o valor total\?/);
  const withValue = fill(first.template, '80');

  assert.match(withValue, /\{amigo\}/);
  assert.deepEqual(summary(read(fill(withValue, 'com o João, o Pedro e o Lucas'))), { João: 2000, Lucas: 2000, payer: 2000, Pedro: 2000, total: 8000 });

  // Faltou um nome: a diferença não cai calada no colo de quem pagou.
  const missing = read('divide 80 entre nós quatro, João e Pedro');

  assert.match(missing.error, /^Você falou em 4 pessoas, e falta 1 nome\./);
  assert.equal(read(fill(missing.template, 'Lucas')).draft.participants.length, 3);
  assert.deepEqual(summary(read('divide 80 entre nós quatro: eu, João, Pedro e Lucas')), { João: 2000, Lucas: 2000, payer: 2000, Pedro: 2000, total: 8000 });
  assert.match(read('divide 80 entre nós dois, João e Pedro').error, /^Você falou em 2 pessoas, mas contei 3/);
});

test('nós quatro: "para 4" conta pessoas, e "João pra 80" é a parte do João', () => {
  for (const [text, expected, outsiders] of [
    ['dividir 100 para 4 com João', { João: 2500, payer: 7500, total: 10000 }, 2],
    ['rachar 100 para 4, João e Pedro', { João: 2500, payer: 5000, Pedro: 2500, total: 10000 }, 1],
    ['dividir 100 com João, somos só 2', { João: 5000, payer: 5000, total: 10000 }, 0],
    ['divide 200 com João e Pedro, João pra 80', { João: [8000, 'explicito'], payer: 6000, Pedro: 6000, total: 20000 }, 0],
    ['divide 200 com João e Pedro: João para 80, Pedro para 50', { João: [8000, 'explicito'], payer: 7000, Pedro: [5000, 'explicito'], total: 20000 }, 0],
    ['divide 20 com João e Pedro, João pra 8', { João: [800, 'explicito'], payer: 600, Pedro: 600, total: 2000 }, 0],
    ['divide 200 com o João, a parte do João para 80', { João: [8000, 'explicito'], payer: 12000, total: 20000 }, 0],
  ]) {
    assert.deepEqual([summary(read(text)), read(text).draft.outsiders || 0], [expected, outsiders], text);
  }

  // Sem a palavra "pessoas" e longe de um nome, "pra 80" não dá para saber o que é.
  assert.match(read('gastei 200 no bar, divide com João, pra 80').error, /^Vi mais de um valor: R\$ 200,00 e R\$ 80,00\./);
});

test('dia a dia: "eles pagam 50 cada", "quero pagar 30" e "a Bia pagando 30" dizem a parte de cada um', () => {
  for (const [text, expected] of [
    ['paguei 200, divide com João e Pedro, eles pagam 50 cada', { João: [5000, 'explicito'], payer: 10000, Pedro: [5000, 'explicito'], total: 20000 }],
    ['divide 100 com o João, quero pagar 30', { João: 7000, payer: 3000, total: 10000 }],
    ['divide 100 com a Bia pagando 30', { Bia: [3000, 'explicito'], payer: 7000, total: 10000 }],
  ]) {
    assert.deepEqual(summary(read(text)), expected, text);
  }
});

test('dia a dia: em "no pix pelo Nubank", o Nubank é o banco, e não o cartão nem a compra', () => {
  for (const [text, description] of [['dividir 100 com João no pix pelo Nubank', 'Divisão'], ['gastei 100 no uber no pix pelo Nubank, divide com João', 'Uber']]) {
    const { draft } = read(text);

    assert.deepEqual([draft.payment, draft.description], [{ cardId: null, cardName: null, tipo: 'pix' }, description], text);
  }

  assert.equal(read('gastei 100 no uber no Nubank, divide com João').draft.payment.cardId, 'c1');
});

// ---- Todo mês ----

test('todo mês: o pedido que se repete vem marcado, com o dia quando ele foi dito', () => {
  for (const [text, day] of [
    ['todo mês divido o aluguel de 2000 com o João', null],
    ['divide o aluguel de 2000 com o João todo mês', null],
    ['divide o aluguel de 2000 com o João todo dia 10', 10],
    ['todo mês dia 5 divide o aluguel de 2000 com o João', 5],
    ['divide mensalmente o aluguel de 2000 com o João', null],
    // Quem chama tira a data antes de ler a frase: de "todo dia 10 divido" sobra "todo divido".
    ['todo divido o aluguel de 2000 com o João', null],
  ]) {
    const { draft } = read(text);

    assert.deepEqual(draft.recurring, { day }, text);
    assert.deepEqual([draft.totalCents, draft.payerCents, draft.description], [200000, 100000, 'Aluguel'], text);
  }

  assert.equal('recurring' in read('divide 100 com o João').draft, false);
  assert.equal('recurring' in read('comprei uma tv de 3000 em 10x, o João paga 150 por mês').draft, false);
});

// ---- O que não é uma divisão ----

test('dia a dia: outros assuntos continuam fora', () => {
  for (const text of [
    'gastei 50 no mercado', 'paguei 200 da fatura', 'almocei com Carlos', 'metade do salário vai para o aluguel', 'guardei metade', 'dos 300 reais, 100 são da reserva',
    'devo 500 no cartão', 'o João pagou a conta dele', 'paguei 80 pro João', 'paguei metade pro João', 'o Pedro pagou 80', 'o Pedro me pagou 80', 'recebi 80 do Pedro',
    'emprestei 80 pro Pedro', 'paguei 200 do curso do João', 'comprei um presente de 80 para a Bia', 'gastei 120 no aniversário do Pedro', 'paguei o jantar de 90 com a Bia',
    'comprei um celular de 2000 em 10x para o João', 'metade do salário é da Bia', 'não divide isso com a Bia', 'não quero dividir 100 com o João', 'duvido que o João pague 100',
    'quanto o João me deve?', 'comprei uma tv de 3000 e dividi em 10x', 'gastei 30% do salário', 'vou guardar 20% e gastar 30%', 'a Bia ficou com 80 de saldo',
    'ela me deve satisfação', 'meu irmão ficou de me devolver 80', 'comprei metade de uma pizza', 'um terço do meu dinheiro vai para a Bia', 'o Pedro e a Bia vão me pagar 50',
    'comprei uma tv de 3000 em 10x, metade é do banco',
  ]) {
    assert.equal(read(text), null, text);
    assert.equal(read(text, { lastExpense: LAST }), null, text);
  }
});

test('dia a dia: quem não é amigo não vira participante, e o aviso diz o nome', () => {
  for (const text of ['comprei uma tv de 3000 em 10x, metade é do Marcos', 'paguei 200, o Marcos ficou de me devolver 80', 'dividir 100 com Marcos', 'dividir 100 com João e Marcos',
    'paguei 200, o Marcos e a Bia vão me pagar 50']) {
    assert.match(read(text).error, /^Não encontrei Marcos entre seus amigos/, text);
  }
});
