'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { adjustSplitDraft } = require('../src/bot/split-adjust');
const { parseSplitMessage } = require('../src/bot/split-parser');

const TODAY = '2026-09-25';
const FRIENDS = ['João', 'Pedro', 'Lucas', 'Carlos', 'Bia', 'Beto trabalho', 'Beto faculdade'].map((apelido, index) => ({ apelido, estado: 'ativa', tag: String(100001 + index) }));
const CARDS = [{ apelido: 'Nubank', id: 'c1', padrao: true }, { apelido: 'Inter', id: 'c2' }];
const PIX = { cardId: null, cardName: null, tipo: 'pix' };

// O rascunho como ele fica guardado enquanto a prévia está na tela. Congelado: uma correção não pode mudar o que recebeu.
function preview(text, extra = {}) {
  const { draft } = parseSplitMessage(text, { cards: CARDS, friends: FRIENDS, lastExpense: null });

  return freeze({ ...draft, date: TODAY, installmentMode: draft.installments ? 'parcela' : 'unica', ...(draft.kind === 'split' && !draft.payment.tipo ? { payment: PIX } : {}), ...extra });
}

function freeze(value) {
  Object.values(value).filter((item) => item && typeof item === 'object').forEach(freeze);

  return Object.freeze(value);
}

const BILL = preview('gastei 180 no restaurante, divide com João e Pedro');
const PAIR = preview('gastei 200 no mercado, divide com o João');
const TV = preview('comprei uma TV de 3000 em 10x no Nubank, metade é do João');
const CHARGE = preview('cobrar 80 do Carlos pelo almoço');

const adjust = (draft, text, options = {}) => adjustSplitDraft(draft, text, { cards: CARDS, friends: FRIENDS, todayIso: TODAY, ...options });

// A correção que deu certo. Em toda conta as partes somam o total, e o rascunho vai e volta do JSON igual.
function adjusted(draft, text) {
  const { draft: next, error } = adjust(draft, text) || {};

  assert.ok(next, `${text}: ${error}`);
  assert.deepEqual(JSON.parse(JSON.stringify(next)), next, text);

  if (next.kind === 'split') {
    assert.equal(next.participants.reduce((sum, { cents }) => sum + cents, next.payerCents), next.totalCents, text);
  }

  return next;
}

const shares = ({ includePayer, participants, payerCents }) => ({
  ...Object.fromEntries(participants.map(({ apelido, cents }) => [apelido, cents])),
  ...(includePayer ? { eu: payerCents } : {}),
});

function eachShares(draft, cases) {
  for (const [text, expected] of cases) {
    assert.deepEqual(shares(adjusted(draft, text)), expected, text);
  }
}

function eachError(draft, cases) {
  for (const [text, expected] of cases) {
    assert.match(adjust(draft, text)?.error || '', expected, text);
  }
}

// ---- A parte de uma pessoa ----

test('correção: a parte de uma pessoa muda, e quem não tinha uma parte dita divide o que sobra', () => {
  eachShares(BILL, [
    ['o João paga 80', { eu: 5000, João: 8000, Pedro: 5000 }],
    ['a parte do João é 80', { eu: 5000, João: 8000, Pedro: 5000 }],
    ['muda a parte do João para 80', { eu: 5000, João: 8000, Pedro: 5000 }],
    ['João 80', { eu: 5000, João: 8000, Pedro: 5000 }],
    ['cobra 80 do João', { eu: 5000, João: 8000, Pedro: 5000 }],
    ['minha parte é 50', { eu: 5000, João: 6500, Pedro: 6500 }],
    ['eu fico com 100', { eu: 10000, João: 4000, Pedro: 4000 }],
    ['o João paga 80 e o Pedro 60', { eu: 4000, João: 8000, Pedro: 6000 }],
    ['o João paga 80 e o resto é do Pedro', { João: 8000, Pedro: 10000 }],
    ['a Bia paga 50', { Bia: 5000, eu: 4334, João: 4333, Pedro: 4333 }],
    ['o João paga tudo', { João: 18000 }],
  ]);

  // Com duas pessoas, quem não foi citado fica com o que sobra, mesmo que antes tivesse dito a própria parte.
  const said = adjusted(PAIR, 'o João paga 80');

  assert.deepEqual(shares(said), { eu: 12000, João: 8000 });
  assert.deepEqual(said.participants, [{ apelido: 'João', cents: 8000, explicitCents: 8000, mode: 'explicito', tag: '100001' }]);
  assert.deepEqual(shares(adjusted(said, 'eu pago 50')), { eu: 5000, João: 15000 });
});

test('correção: porcentagem, metade e fração', () => {
  eachShares(BILL, [
    ['o João paga 50%', { eu: 4500, João: 9000, Pedro: 4500 }],
    ['o João paga metade', { eu: 4500, João: 9000, Pedro: 4500 }],
    ['eu pago 50% e o João 30%', { eu: 9000, João: 5400, Pedro: 3600 }],
    ['eu pago 50%, o João 30% e o Pedro 20%', { eu: 9000, João: 5400, Pedro: 3600 }],
    ['um terço é do João', { eu: 6000, João: 6000, Pedro: 6000 }],
  ]);

  assert.deepEqual(adjusted(BILL, 'eu pago 50% e o João 30%').own, { percent: 50 });
  assert.deepEqual(adjusted(TV, 'o João paga um terço').participants[0], { apelido: 'João', cents: 100000, fraction: { den: 3, num: 1 }, mode: 'fracao', tag: '100001' });
});

test('correção: "divide igual" apaga as partes que tinham sido ditas', () => {
  const uneven = adjusted(BILL, 'o João paga 80 e eu pago 60');

  for (const text of ['divide igual', 'partes iguais', 'tudo igual', 'divide igualmente entre todos']) {
    const next = adjusted(uneven, text);

    assert.deepEqual(shares(next), { eu: 6000, João: 6000, Pedro: 6000 }, text);
    assert.equal(next.own, null, text);
    assert.deepEqual(next.participants.map(({ mode }) => mode), ['igual', 'igual'], text);
  }
});

test('correção: partes que não fecham com a conta viram um aviso com um exemplo que funciona', () => {
  eachError(BILL, [
    ['o João paga 200', /^As partes somam R\$ 200,00, mais que o total de R\$ 180,00\./],
    ['o João paga 80, o Pedro 50 e eu 20', /^As partes somam R\$ 150,00, menos que o total de R\$ 180,00\./],
    ['eu pago 50%, o João 30% e o Pedro 10%', /^As partes somam 90%, menos que o total de R\$ 180,00\./],
    ['o João paga 180', /fica zerada\./],
    ['50 cada', /não fecha com a conta de R\$ 180,00\./],
    ['eu pago tudo', /^Assim ninguém divide a conta com você\./],
    ['o resto é do Pedro', /^Para saber quanto é o resto, falta a parte de João\./],
  ]);
});

// ---- Quem está na divisão ----

test('correção: tirar, incluir e trocar pessoas', () => {
  eachShares(BILL, [
    ['tira o Pedro', { eu: 9000, João: 9000 }],
    ['sem o Pedro', { eu: 9000, João: 9000 }],
    ['o Pedro não participou', { eu: 9000, João: 9000 }],
    ['pode tirar o Pedro?', { eu: 9000, João: 9000 }],
    ['só com o João', { eu: 9000, João: 9000 }],
    ['coloca a Bia também', { Bia: 4500, eu: 4500, João: 4500, Pedro: 4500 }],
    ['inclui a Bia', { Bia: 4500, eu: 4500, João: 4500, Pedro: 4500 }],
    ['faltou a Bia', { Bia: 4500, eu: 4500, João: 4500, Pedro: 4500 }],
    ['coloca a Bia com 50', { Bia: 5000, eu: 4334, João: 4333, Pedro: 4333 }],
    ['troca o Pedro pela Bia', { Bia: 6000, eu: 6000, João: 6000 }],
    ['não é o Pedro, é a Bia', { Bia: 6000, eu: 6000, João: 6000 }],
    ['tira o Pedro e coloca a Bia', { Bia: 6000, eu: 6000, João: 6000 }],
    ['sem mim', { João: 9000, Pedro: 9000 }],
    ['só entre João e Pedro', { João: 9000, Pedro: 9000 }],
  ]);

  // Quem entra no lugar de outra pessoa fica com a parte dela.
  assert.deepEqual(shares(adjusted(TV, 'troca o João pela Bia')), { Bia: 150000, eu: 150000 });
  assert.deepEqual(shares(adjusted(adjusted(BILL, 'sem mim'), 'me inclui')), { eu: 6000, João: 6000, Pedro: 6000 });

  // Gente de fora do app é contada, e a parte dela fica com quem pagou.
  const five = adjusted(BILL, 'éramos 5');

  assert.deepEqual([five.outsiders, five.outsidersCents, five.payerCents, five.participants[0].cents], [2, 7200, 10800, 3600]);
});

test('correção: quem não dá para saber quem é, ou não está na conta, vira uma pergunta', () => {
  eachError(BILL, [
    ['coloca o Marcos', /^Não encontrei \*Marcos\* entre seus amigos\. Para adicionar alguém: \*adicionar amigo\* e o PIN de amizade ou o WhatsApp/],
    ['coloca o marcos também', /^Não encontrei \*marcos\* entre seus amigos\./],
    ['coloca minha mãe', /^Não encontrei \*minha mãe\* entre seus amigos\./],
    ['o Marcos paga 50', /^Não encontrei \*Marcos\* entre seus amigos\./],
    ['coloca o Beto', /^Qual deles\? \*Beto trabalho\* ou \*Beto faculdade\*/],
    ['tira a Bia', /^Bia não está nesta divisão\. Quem está: João e Pedro\./],
    ['tira o marcos', /^Marcos não está nesta divisão\./],
    ['coloca o João', /^João já está nesta divisão\./],
    ['com a Bia', /^Quer colocar Bia junto ou dividir só com Bia\?/],
    ['Bia 50', /^Bia ainda não está nesta divisão\. Exemplo: \*coloca Bia com 50\*\.$/],
    ['entre nós quatro', /^Você falou em 4 pessoas, e falta 1 nome\./],
    ['o Pedro não vai pagar', /^A parte de Pedro fica com quem\?/],
    ['ele paga 50', /^Não sei quem é "ele" ou "ela"\./],
  ]);
  eachError(PAIR, [['tira o João', /^Sem João não sobra ninguém para dividir\./]]);

  // Com uma pessoa só, "ele" é ela.
  assert.deepEqual(shares(adjusted(PAIR, 'ele paga 50')), { eu: 15000, João: 5000 });
});

test('correção: quem pagou não pode ser cobrado por uma divisão de outra pessoa', () => {
  eachError(BILL, [
    ['quem pagou foi o João', /^Quem pagou a conta é quem registra a divisão\. Envie \*cancelar\* e peça para João registrar/],
    ['o João pagou', /^Quem pagou a conta é quem registra a divisão\./],
    ['não fui eu que paguei', /^Quem pagou a conta é quem registra a divisão\./],
    ['foi no cartão da Bia', /^Quem pagou a conta é quem registra a divisão\./],
  ]);
  eachError(CHARGE, [['o Carlos pagou', /^Se Carlos já pagou, não precisa cobrar\./]]);
});

// ---- Pagamento, cartão e parcelas ----

test('correção: como a conta foi paga', () => {
  const nubank = { cardId: 'c1', cardName: 'Nubank', tipo: 'cartao' };
  const inter = { cardId: 'c2', cardName: 'Inter', tipo: 'cartao' };
  const paid = (tipo) => ({ cardId: null, cardName: null, tipo });

  for (const [text, payment] of [
    ['foi no débito', paid('debito')], ['no débito', paid('debito')], ['não foi no pix, foi no débito', paid('debito')], ['troca o pix pelo débito', paid('debito')],
    ['foi no cartão', paid('cartao')], ['passei no Nubank', nubank], ['Nubank', nubank], ['foi no cartão Inter', inter], ['é o Inter', inter],
    // O que não é Pix, débito nem cartão fica sem forma de pagamento.
    ['foi em dinheiro', paid(null)], ['foi no vale refeição', paid(null)],
  ]) {
    const next = adjusted(BILL, text);

    assert.deepEqual(next.payment, payment, text);
    assert.deepEqual([next.totalCents, next.payerCents], [18000, 6000], text);
  }

  // No Pix e no débito não há parcela.
  const atOnce = adjusted(TV, 'foi no pix');

  assert.deepEqual([atOnce.payment.tipo, atOnce.installments, atOnce.installmentMode], ['pix', null, 'unica']);
  eachError(BILL, [
    ['não foi no pix', /^Como foi pago\?/],
    ['foi no cartão Itaú', /^Não encontrei o cartão \*Itaú\*\. Os seus: \*Nubank\* e \*Inter\*\./],
  ]);
});

test('correção: parcelas, "pelo total" e "por parcela"', () => {
  for (const [draft, text, installments, mode] of [
    [TV, 'em 3x', 3, 'parcela'], [TV, 'foi em 12 vezes', 12, 'parcela'], [TV, 'à vista', null, 'unica'], [TV, 'não parcelei', null, 'unica'],
    [TV, 'pelo total', 10, 'total'], [TV, 'cobra tudo de uma vez', 10, 'total'], [adjusted(TV, 'pelo total'), 'por parcela', 10, 'parcela'], [adjusted(TV, 'pelo total'), 'mês a mês', 10, 'parcela'],
    // Quem acaba de contar que parcelou ainda não disse como quer receber.
    [BILL, 'foi em 10 vezes no Nubank', 10, null],
  ]) {
    const next = adjusted(draft, text);

    assert.deepEqual([next.installments, next.installmentMode, next.totalCents], [installments, mode, draft.totalCents], text);
  }

  // "10x de 280": o total é a soma das parcelas.
  assert.deepEqual(shares(adjusted(TV, 'foi em 10x de 280')), { eu: 140000, João: 140000 });
  eachError(BILL, [
    ['em 3x', /^No Pix não tem parcela\. Se foi no cartão, envie \*foi no cartão em 3x\*\./],
    ['pelo total', /^Esta conta não está parcelada\./],
    ['parcelei no cartão', /^Em quantas vezes foi\?/],
  ]);
  eachError(TV, [
    ['em 36x', /^Consigo dividir em até 24 parcelas\./],
    ['o João paga 0,05', /^O valor é pequeno demais para 10 parcelas/],
  ]);
});

// ---- O total, o nome e a data ----

test('correção: um total novo refaz as partes pela regra de cada pessoa', () => {
  for (const text of ['na verdade foi 190', 'o total é 190', 'foi 190', 'deu 190', 'muda o valor pra 190', 'não foi 180, foi 190', 'o restaurante foi 190', 'com a gorjeta deu 190', '190 no pix']) {
    assert.deepEqual(shares(adjusted(BILL, text)), { eu: 6334, João: 6333, Pedro: 6333 }, text);
  }

  const mixed = adjusted(BILL, 'o João paga 50% e o Pedro paga 30');

  assert.deepEqual(shares(mixed), { eu: 6000, João: 9000, Pedro: 3000 });
  assert.deepEqual(shares(adjusted(mixed, 'o total é 200')), { eu: 7000, João: 10000, Pedro: 3000 });
  assert.deepEqual(shares(adjusted(TV, 'o total é 2800')), { eu: 140000, João: 140000 });
  eachError(mixed, [['o total é 50', /^As partes somam R\$ 55,00, mais que o total de R\$ 50,00\./]]);
  eachError(BILL, [
    ['190', /^R\$ 190,00 é o total ou a parte de alguém\? Exemplo: \*o total é 190\*/],
    ['foi 190 e foi 200', /^Vi mais de um valor: R\$ 190,00 e R\$ 200,00\./],
    ['do João é 80', /^R\$ 80,00 é o total ou a parte de João\?/],
    ['coloca mais 10', /^Envie o total já com isso/],
    ['faltou a gorjeta', /^Envie o total já com isso/],
    ['não foi 180', /^Qual é o total certo\?/],
  ]);
});

test('correção: nome e data', () => {
  for (const [text, description] of [['o nome é Jantar', 'Jantar'], ['chama de Jantar', 'Jantar'], ['muda a descrição para jantar de sexta', 'Jantar de sexta'], ['não é restaurante, é mercado', 'Mercado']]) {
    assert.deepEqual([adjusted(BILL, text).description, adjusted(BILL, text).date], [description, TODAY], text);
  }

  for (const [text, date] of [
    ['foi ontem', '2026-09-24'], ['foi dia 12', '2026-09-12'], ['foi dia 28', '2026-08-28'], ['foi 12 de agosto', '2026-08-12'], ['muda a data pra ontem', '2026-09-24'],
    ['foi na sexta', '2026-09-18'], ['não foi hoje, foi anteontem', '2026-09-23'],
  ]) {
    assert.equal(adjusted(BILL, text).date, date, text);
  }

  eachError(BILL, [
    ['dia 28', /^O dia 28\/09 ainda não chegou\. Se a compra foi no dia 28\/08, envie \*foi dia 28\/08\*\.$/],
    ['dia 15 de janeiro', /^O dia 15\/01\/2027 ainda não chegou\. Se a compra foi no dia 15\/01\/2026, envie \*foi dia 15\/01\/2026\*\.$/],
    ['foi amanhã', /^Esse dia ainda não chegou\./],
    ['muda a data', /^Que dia foi\?/],
  ]);
  assert.equal(adjusted(BILL, 'foi dia 15/01/2026').date, '2026-01-15');
});

test('correção: várias mudanças na mesma mensagem', () => {
  const next = adjusted(BILL, 'na verdade foi 200 no débito ontem, tira o Pedro e o João paga 80');

  assert.deepEqual([next.totalCents, next.payment.tipo, next.date, shares(next)], [20000, 'debito', '2026-09-24', { eu: 12000, João: 8000 }]);
  assert.deepEqual(shares(adjusted(BILL, 'o nome é Jantar e coloca a Bia')), { Bia: 4500, eu: 4500, João: 4500, Pedro: 4500 });
});

test('correção: a conta de todo mês e o que ela não mudou continuam no rascunho', () => {
  const kept = preview('divide o aluguel de 2000 com o João todo dia 10', { expenseRef: [{ id: 'g1', monthKey: '2026-09' }], outsiders: 1, outsidersCents: 0 });
  const next = adjusted(kept, 'o total é 2100');

  assert.deepEqual([next.recurring, next.expenseRef, next.outsiders, next.description], [{ day: 10 }, [{ id: 'g1', monthKey: '2026-09' }], 1, 'Aluguel']);
  assert.equal('recurring' in adjusted(kept, 'só esse mês'), false);
  assert.deepEqual(adjusted(BILL, 'é todo dia 10').recurring, { day: 10 });
  eachError(kept, [['dia 12', /^O dia 12 é o de todo mês ou o desta compra\?/]]);
});

test('correção: em uma cobrança direta só muda quanto cada pessoa deve', () => {
  const owed = (text) => adjusted(CHARGE, text).participants.map(({ apelido, cents }) => [apelido, cents]);

  assert.deepEqual(owed('o Carlos paga 50'), [['Carlos', 5000]]);
  assert.deepEqual(owed('na verdade é 90'), [['Carlos', 9000]]);
  assert.deepEqual(owed('90'), [['Carlos', 9000]]);
  assert.deepEqual(owed('coloca a Bia com 40'), [['Carlos', 8000], ['Bia', 4000]]);
  assert.equal(adjusted(CHARGE, 'o nome é Jantar').description, 'Jantar');
  eachError(CHARGE, [
    ['foi no débito', /^Aqui é só a cobrança do valor de cada pessoa/],
    ['o Carlos paga metade', /^Aqui é só a cobrança do valor de cada pessoa/],
    ['coloca a Bia', /^Quanto é a parte de Bia\?/],
  ]);
});

// ---- O que não é uma correção ----

test('correção: respostas, perguntas, gastos novos e outros assuntos ficam para o resto do bot', () => {
  for (const text of [
    'sim', 'não', 'cancelar', 'ok', '1', '', 'quanto o João paga?', 'e se for no pix?', 'não quero no pix',
    'gastei 30 no uber', 'paguei 190', 'uber 20', 'uber 20 ontem', 'passei 50 no débito', 'parcelei a geladeira em 10x', 'boleto 300 dia 28', 'dentista 200 dia 28',
    'dividir 100 com Bia', 'dividir 100 no pix com João e Pedro', 'cobrar 50 do Lucas', 'cobrar 80 de 123456', 'cobrar Bia', 'a Bia me deve 80', 'devo 45 pro João',
    'o Carlos pagou 90 do almoço, divide com a gente', 'o Carlos pagou', 'o João me pagou 80', 'recebi 80 do João', 'fiz um pix de 50 pro João', 'paguei 300 para Bia',
    'vou pagar a fatura dia 28', 'pagamento do nubank', 'nubank 1500', 'minha fatura vence amanhã', 'semana que vem', 'ok, na segunda', 'tem 500 na conta', 'entre 2 e 3 mil',
    'meu nome é Ana', 'me chame de Cris', 'João Silva', 'Restaurante Sabor', 'adicionar amigo 123456', 'excluir meu cadastro', 'esqueci minha tag', 'excluir 1', 'juntar 5000', 'só a do João ficou',
    'qual meu saldo', 'resumo do mês', 'bom dia', 'o uber não fui eu', 'mudar Uber para 30',
  ]) {
    assert.equal(adjust(BILL, text), null, text);
  }

  // O nome da compra que está na tela, com um valor e sem dizer "foi", é um gasto novo.
  assert.equal(adjust(BILL, 'restaurante 35'), null);
  assert.equal(adjust(CHARGE, 'almoço 35'), null);
  assert.equal(adjust(CHARGE, '1'), null);
  assert.equal(adjust(TV, 'tv 1200 em 12x'), null);
  assert.equal(adjust(BILL, `tira o Pedro ${'e o João '.repeat(60)}`), null);
  assert.equal(adjust({ participants: [] }, 'foi no pix'), null);
});

test('correção: todo exemplo escrito em um aviso funciona quando a pessoa o envia', () => {
  // O que aparece em destaque e não é uma correção: outro pedido do bot, um cartão, uma forma de pagamento ou o que a pessoa escreveu.
  const notACorrection = /^(?:adicionar amigo|cancelar|dividir .+|Itaú|Nubank|Inter|Pix|débito|cartão|Metade|Beto .+|troca .+ por)$/;
  let tried = 0;
  const wrong = [
    [BILL, ['o João paga 200', 'o João paga 80, o Pedro 50 e eu 20', '50 cada', '190', 'do João é 80', 'com a Bia', 'Bia 50', 'coloca o João', 'tira a Bia', 'entre nós quatro', 'o Pedro não vai pagar',
      'em 3x', 'pelo total', 'parcelei no cartão', 'não foi no pix', 'foi no cartão Itaú', 'dia 28', 'foi amanhã', 'muda a data', 'tá errado', 'metade', 'coloca mais 10', 'o resto é do Pedro']],
    [PAIR, ['o João paga 300', '80 cada', 'não é isso', 'muda o nome', 'tira o João']],
    [TV, ['em 36x', 'o João paga 0,05', 'o João paga 4000']],
    [CHARGE, ['foi no débito', 'coloca a Bia', 'valor errado', 'tá errado']],
  ];

  for (const [draft, texts] of wrong) {
    for (const text of texts) {
      const { error } = adjust(draft, text) || {};

      assert.ok(error, text);

      for (const [, example] of error.matchAll(/\*([^*]+)\*/g)) {
        if (!notACorrection.test(example)) {
          assert.ok(adjust(draft, example)?.draft, `${text} → ${example}: ${adjust(draft, example)?.error}`);
          tried += 1;
        }
      }
    }
  }

  assert.ok(tried > 40, `só ${tried} exemplos conferidos`);
});
