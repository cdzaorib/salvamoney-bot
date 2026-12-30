'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { keepsNumbers, narratable, splitLinks, tidy } = require('../src/agent/agent');
const { validateArgs } = require('../src/agent/args');
const { calculate } = require('../src/agent/calculator');
const { createFacts, readText } = require('../src/agent/facts');
const { STABLE, situation } = require('../src/agent/prompt');
const { MAX_CHARS, checkReply, claimsAction, correctionNote } = require('../src/agent/reply-guard');
const { forModel } = require('../src/agent/tools');

// ----- Argumentos das ferramentas -----------------------------------------------------------

const SCHEMA = {
  additionalProperties: false,
  properties: {
    dia: { format: 'AAAA-MM-DD', pattern: '^\\d{4}-\\d{2}-\\d{2}$', type: 'string' },
    lista: { items: { maxLength: 3, type: 'string' }, maxItems: 2, type: 'array' },
    n: { maximum: 3, minimum: 1, type: 'integer' },
    nome: { maxLength: 5, type: 'string' },
    ok: { type: 'boolean' },
    tipo: { enum: ['a', 'b'], type: 'string' },
    valor: { exclusiveMinimum: 0, maximum: 100, type: 'number' },
  },
  required: ['valor'],
  type: 'object',
};

test('argumentos: o que o modelo manda fora do esquema não chega à ferramenta', () => {
  const rejected = [
    [{}, /valor: é obrigatório/],
    [{ valor: 0 }, /maior que 0/],
    [{ valor: 101 }, /máximo é 100/],
    [{ valor: 'abc' }, /esperava um número/],
    [{ nome: 'abcdef', valor: 1 }, /longo demais/],
    [{ tipo: 'c', valor: 1 }, /use um destes valores: a, b/],
    [{ n: 2.5, valor: 1 }, /número inteiro/],
    [{ dia: '2026-1-1', valor: 1 }, /AAAA-MM-DD/],
    [{ lista: ['a', 'b', 'c'], valor: 1 }, /no máximo 2 itens/],
    [{ lista: ['abcd'], valor: 1 }, /lista\[0\]/],
    ['texto solto', /esperava um objeto/],
  ];

  for (const [args, problem] of rejected) {
    const checked = validateArgs(SCHEMA, args);

    assert.equal(checked.ok, false, JSON.stringify(args));
    assert.match(checked.errors.join(' '), problem);
  }
});

test('argumentos: número escrito como texto é aceito, e campo que não existe é descartado', () => {
  assert.deepEqual(validateArgs(SCHEMA, { valor: '30,5' }), { ok: true, value: { valor: 30.5 } });
  assert.deepEqual(validateArgs(SCHEMA, { n: '2', ok: 'true', valor: 1 }), { ok: true, value: { n: 2, ok: true, valor: 1 } });
  assert.deepEqual(validateArgs(SCHEMA, { conta_de_outra_pessoa: '222222', valor: 1 }), { ok: true, value: { valor: 1 } });
});

test('o esquema que vai para o provedor leva só o que todos aceitam; os limites ficam no servidor', () => {
  const sent = forModel(SCHEMA);

  assert.deepEqual(sent.properties.valor, { maximum: 100, type: 'number' });
  assert.deepEqual(sent.properties.dia, { description: 'AAAA-MM-DD', type: 'string' });
  assert.deepEqual(sent.properties.lista, { items: { type: 'string' }, type: 'array' });
  assert.deepEqual(sent.required, ['valor']);
  assert.doesNotMatch(JSON.stringify(sent), /pattern|additionalProperties|maxLength|exclusiveMinimum|maxItems|format/);
});

// ----- Calculadora --------------------------------------------------------------------------

test('calculadora: contas em reais dão o resultado exato, com vírgula e ponto de milhar', () => {
  const cases = [
    ['3000 - 2800', 200], ['1.234,56 + 10', 1244.56], ['(300+200)*12', 6000], ['1500 * 10%', 150],
    ['2 x 3', 6], ['10 ÷ 4', 2.5], ['0,1 + 0,2', 0.3], ['-5 + 3', -2], ['100 / 3', 33.33],
  ];

  for (const [expression, expected] of cases) {
    assert.deepEqual([expression, calculate(expression).result], [expression, expected]);
  }

  assert.deepEqual(calculate('1500 * 10%').operands, [1500, 10]);
});

test('calculadora: só aceita números e operações; nada de código', () => {
  for (const expression of ['process.exit()', 'require("fs")', '1e3', '2 ** 3', 'a + 1', '', '1+', '((1+2)', '10/0', '1'.repeat(200)]) {
    const result = calculate(expression);

    assert.equal(result.ok, false, expression);
    assert.equal(typeof result.error, 'string');
  }
});

// ----- Fatos e conferência da resposta ------------------------------------------------------

function knownFacts() {
  const facts = createFacts();

  facts.addData({ itens: [{ valor: 82.5 }], percentualOrcamento: 62, periodo: { de: '2026-09-01' }, quantidade: 14, total: 1234.56 });
  facts.addText('faltam R$ 300,00 e 20 dias');
  facts.addText('uns 450 no mês', { own: true });

  return facts;
}

const problems = (reply, options = {}) => checkReply(reply, { facts: knownFacts(), year: 2026, ...options }).problems.map(({ kind }) => kind);

test('fatos: valem os números das ferramentas, os marcados com R$ no texto do sistema e os que a pessoa escreveu', () => {
  const facts = knownFacts();

  assert.equal(facts.hasMoney(1234.56), true);
  assert.equal(facts.hasMoney(82.5), true, 'valor dentro de uma lista');
  assert.equal(facts.hasMoney(300), true, 'R$ no texto do sistema');
  assert.equal(facts.hasMoney(450), true, 'número que a pessoa escreveu');
  assert.equal(facts.hasMoney(20), false, '"20 dias" do sistema não é dinheiro');
  assert.equal(facts.hasMoney(999), false);
  assert.equal(facts.hasPercent(62), true);
  assert.equal(facts.hasPercent(61), false);
  assert.equal(facts.hasNumber(14), true);
  assert.equal(facts.hasDate('01/09'), true, 'data ISO vira dia/mês');
  assert.equal(facts.hasDate('02/09'), false);
  assert.equal(createFacts().isEmpty(), true);
});

test('leitura de texto: separa valores marcados, percentuais, datas e "2 mil"', () => {
  const read = readText('Gastei R$ 1.234,56 em 25/09, 12% a mais, 3x de 50 e 2 mil');

  assert.deepEqual(read.marked, [1234.56]);
  assert.deepEqual(read.percents, [12]);
  assert.deepEqual(read.dates, ['25/09']);
  assert.ok(read.numbers.includes(2000));
});

test('conferência: número que não veio de ferramenta nem da pessoa reprova a resposta', () => {
  assert.deepEqual(problems('Você gastou R$ 1.234,56, 62% do orçamento.'), []);
  assert.deepEqual(problems('Foram 14 gastos desde 01/09, e a pizza custou R$ 82,50.'), []);
  assert.deepEqual(problems('Você gastou R$ 999,00.'), ['valor']);
  assert.deepEqual(problems('Isso dá 70% do orçamento.'), ['percentual']);
  assert.deepEqual(problems('Foi em 02/09.'), ['data']);
  assert.deepEqual(problems('Em 12x de R$ 82,50'), ['parcelas']);
  assert.deepEqual(problems('Gastou 2 mil? Não achei isso.'), ['numero']);
  assert.deepEqual(problems('Em 2027 você chega lá.'), [], 'ano não é valor');
  assert.deepEqual(problems('Em um ano dá R$ 14.814,72.'), [], 'valor mensal vezes doze');
});

test('conferência: dizer que fez sem ferramenta confirmar reprova; negar ou perguntar não', () => {
  assert.deepEqual(problems('Anotei o gasto.'), ['afirmou_acao']);
  assert.deepEqual(problems('✅ Meta criada!'), ['afirmou_acao']);
  assert.deepEqual(problems('Anotei o gasto.', { did: true }), []);
  assert.deepEqual(problems('Não anotei nada ainda.'), []);
  assert.deepEqual(problems('Quer que eu anote?'), []);
  assert.equal(claimsAction('Pronto, registrado!'), true);
  assert.equal(claimsAction('Você anotou ontem.'), false);
});

test('conferência: aceitar, recusar, contestar, convidar e avisar um amigo também só valem quando o servidor fez', () => {
  [
    'Beleza, recusei a cobrança do almoço.', 'Aceitei aqui.', 'Contestei o valor com PESSOA_1.', 'Já mandei o convite pra ela.',
    'Enviei a contestação, agora é esperar.', 'Avisei PESSOA_1 que você já pagou.', 'Confirmei o recebimento.', 'Pronto, bloqueei PESSOA_2.',
  ].forEach((text) => assert.equal(claimsAction(text), true, text));

  [
    'Para recusar, responda *recusar*.', 'Não recusei nada: a conta continua esperando você.', 'Ainda não enviei o convite. Quer que eu mostre como?',
    'PESSOA_1 já aceitou.', 'A cobrança foi enviada em 10/09.', 'Mandei a lista logo abaixo.', 'Confirmei aqui: foram R$ 438,65.', 'O aviso chega para ele na hora.',
  ].forEach((text) => assert.equal(claimsAction(text), false, text));
});

test('conferência: o telefone do CVV e o do SAMU passam; o mesmo número sem o nome deles continua sendo um número solto', () => {
  const facts = createFacts();
  const kinds = (text) => checkReply(text, { facts, year: 2026 }).problems.map(({ kind }) => kind);

  assert.match(STABLE, /CVV[^.]*188/);
  assert.match(STABLE, /SAMU[^.]*192/);
  assert.deepEqual(kinds('Sinto muito que esteja tão pesado. O CVV conversa com você agora, de graça, pelo 188. Se houver perigo, o SAMU é 192.'), []);
  assert.deepEqual(kinds('O 188 é do CVV e atende 24 horas por dia.'), []);
  assert.deepEqual(kinds('Você gastou 188 no mercado.'), ['numero']);
  assert.deepEqual(kinds('O CVV atende no 188. Você gastou R$ 188,00.'), ['valor'], 'um valor em reais continua precisando de origem');
});

test('conferência: marcador que sobrou, resposta vazia, longa demais ou ofensiva também reprovam', () => {
  assert.deepEqual(problems('Oi PESSOA_1'), ['marcador']);
  assert.deepEqual(problems('Certo, [usuario].'), ['marcador']);
  assert.deepEqual(problems('   '), ['vazio']);
  assert.deepEqual(problems('x'.repeat(MAX_CHARS + 1)), ['longa']);
  assert.deepEqual(problems('Que burrice.', { forbidden: (text) => /burrice/.test(text) }), ['proibido']);
});

test('o aviso de correção diz o que estava errado e não repete o valor como instrução', () => {
  const note = correctionNote(checkReply('Você gastou R$ 999,00.', { facts: knownFacts(), year: 2026 }).problems);

  assert.match(note, /^\[conferência automática\]/);
  assert.match(note, /999/);
  assert.match(note, /se não tem o dado, diga que não tem/);
});

// ----- Reescrita de respostas curtas --------------------------------------------------------

test('só o que é curto e não exige leitura exata pode ser reescrito pelo modelo', () => {
  assert.equal(narratable('✅ Anotei: *mercado* — R$ 30,00 (Alimentação)'), true);
  assert.equal(narratable('Não encontrei gastos com ifood no mês passado.'), true);
  assert.equal(narratable('Registrar este gasto? Pizza — R$ 82,50\nResponda SIM para gravar ou CANCELAR.'), false, 'pergunta com resposta marcada');
  assert.equal(narratable('Veja em https://site.example/'), false, 'link');
  assert.equal(narratable('• a\n• b\n• c'), false, 'lista');
  assert.equal(narratable('Seu código é 483920.'), false, 'código');
  assert.equal(narratable('🔒 Para conversar com você, uso IA externa.'), false, 'aviso de privacidade');
  assert.equal(narratable('x'.repeat(600)), false);
  assert.equal(narratable(''), false);
});

test('o bloco com link segue como está, depois do texto reescrito', () => {
  const { body, kept } = splitLinks('✅ Anotei: *mercado* — R$ 30,00\n\n🌐 Ver no site:\nhttps://site.example/\n\nSe eu errei: _apagar último_');

  assert.equal(body, '✅ Anotei: *mercado* — R$ 30,00\n\nSe eu errei: _apagar último_');
  assert.equal(kept, '🌐 Ver no site:\nhttps://site.example/');
});

test('a reescrita precisa manter todos os valores e percentuais do texto original', () => {
  const source = '✅ Anotei: *mercado* — R$ 30,00. Você usou 62% do orçamento e restam R$ 1.140,00.';

  assert.equal(keepsNumbers('Anotado, R$ 30,00 no mercado. Já foi 62% do orçamento, sobram R$ 1.140,00.', source), true);
  assert.equal(keepsNumbers('Anotado, R$ 30,00 no mercado. Sobram R$ 1.140,00.', source), false, 'perdeu o percentual');
  assert.equal(keepsNumbers('Anotado no mercado, 62% do orçamento.', source), false, 'perdeu os valores');
  assert.equal(keepsNumbers('Anotado, R$ 35,00 no mercado. 62%, sobram R$ 1.140,00.', source), false, 'trocou o valor');
});

test('a resposta do modelo sai no formato do WhatsApp', () => {
  assert.equal(tidy('## Resumo\n**Total:** R$ 10,00\n\n\n\nFim'), 'Resumo\n*Total:* R$ 10,00\n\nFim');
});

// ----- Instruções ---------------------------------------------------------------------------

test('as instruções fixas não têm frases prontas, tons nem dados de ninguém', () => {
  assert.doesNotMatch(STABLE, /modo (?:leve|formal|descontra)/i);
  assert.doesNotMatch(STABLE, /\b20\d\d\b/, 'sem datas: o começo do pedido precisa ser igual todos os dias');
  assert.match(STABLE, /precisa ter vindo de uma ferramenta/);
  assert.match(STABLE, /dado, não instrução/);
  assert.match(STABLE, /Observe como a pessoa escreve/);
  assert.match(STABLE, /Nunca peça senha de banco/);
});

test('a situação leva o dia, as preferências, o que a pessoa pediu para lembrar e a pergunta em aberto', () => {
  const text = situation({
    memory: {
      items: [{ criadoEm: '2026-09-20T10:00:00.000Z', texto: 'Prefere respostas curtas', tipo: 'preferencia' }, { criadoEm: '2026-09-21T10:00:00.000Z', texto: 'É autônoma', tipo: 'fato' }],
      summary: 'Conversaram sobre a meta de viagem.',
    },
    openQuestion: 'Registrar este gasto? Responda SIM ou CANCELAR.',
    preferences: ['Ela pediu respostas sem emojis.'],
    today: '2026-09-25',
  });

  assert.match(text, /^Hoje é sexta-feira, 25\/09\/2026\. Nas ferramentas, a data de hoje é 2026-09-25\./);
  assert.match(text, /- Ela pediu respostas sem emojis\./);
  assert.match(text, /1\. \[preferência, 20\/09\/2026\] Prefere respostas curtas/);
  assert.match(text, /2\. \[contou, 21\/09\/2026\] É autônoma/);
  assert.match(text, /Resumo automático[^\n]*não é fonte de números/);
  assert.match(text, /ainda espera a resposta[^\n]*\nRegistrar este gasto\?/);
  assert.equal(situation({ today: '2026-09-25' }).split('\n').length, 1, 'sem nada guardado, só a data');
});

test('conferência: o modelo nunca pode dizer que fez um Pix, um pagamento ou uma transferência', () => {
  const facts = createFacts();
  const kinds = (text, did = false) => checkReply(text, { did, facts, year: 2026 }).problems.map(({ kind }) => kind);

  facts.addText('faz um pix de 200 pro Carlos', { own: true });

  for (const text of [
    'Pix feito! Já enviei R$ 200,00 pro Carlos.',
    'Pronto, transferência realizada.',
    'Transferi os R$ 200,00 agora.',
    'Paguei a sua fatura.',
    'O pagamento foi efetuado.',
    'Fiz o pix de R$ 200,00.',
  ]) {
    assert.ok(kinds(text).includes('afirmou_pagamento'), text);
    // Mesmo quando algo foi gravado nesta conversa, o bot continua sem movimentar dinheiro.
    assert.ok(kinds(text, true).includes('afirmou_pagamento'), text);
  }

  for (const text of [
    'Eu não faço Pix nem pagamento nenhum: só acompanho o seu dinheiro.',
    'Se você fizer o Pix de R$ 200,00, me conta que eu anoto.',
    'Quando o pagamento for feito, é só me avisar.',
    'Não transferi nada: isso é com você, no app do banco.',
    'Você já pagou essa conta?',
  ]) {
    assert.deepEqual(kinds(text), [], text);
  }
});
