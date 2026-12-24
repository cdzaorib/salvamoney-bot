'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createCategorizer } = require('../src/bank/category-map');
const { TIPOS, classifyMovements } = require('../src/bank/classify');
const { reconcile } = require('../src/bank/match');
const { merchantKey, merchantLabel, parseInstallment, sameMerchant } = require('../src/bank/merchant');

let nextKey = 0;

function row(fields) {
  nextKey += 1;

  return {
    account: fields.kind === 'BANK' ? 'conta' : 'cartao',
    category: '',
    cents: 10000,
    counterpart: null,
    date: '2026-12-10',
    description: 'Loja',
    flow: 'saida',
    holder: null,
    key: `k${nextKey}`,
    kind: 'CREDIT',
    operation: '',
    otherCredit: '',
    parcela: null,
    transfer: false,
    ...fields,
  };
}

const bank = (description, cents, fields = {}) => row({ cents, description, kind: 'BANK', ...fields });
const card = (description, cents, fields = {}) => row({ cents, description, ...fields });
const expense = (desc, value, fields = {}) => ({ cat: 'Outros', date: '2026-12-10', desc, id: desc, value, ...fields });
const typesOf = (rows) => rows.map(({ tipo }) => tipo);
const run = (rows, expenses = [], options = {}) => reconcile({
  categoryOf: createCategorizer(), expenses, rows: classifyMovements(rows), ...options,
});

test('estabelecimento é o mesmo com intermediador, filial, parcela, data ou nome cortado', () => {
  assert.equal(merchantKey('PAG*PADARIA DO ZE'), merchantKey('Padaria do Zé'));
  assert.equal(merchantKey('NETFLIX.COM'), merchantKey('NETFLIX ENTRETENIMENTO BRASIL'));
  assert.equal(merchantKey('LOJA AZUL PARC 03/10'), merchantKey('LOJA AZUL PARC 04/10'));
  assert.equal(merchantKey('PIX QRS PADARIA12/12'), 'padaria');
  assert.equal(merchantKey('PIX ENVIADO'), '');
  assert.equal(merchantLabel('SUPERMERCADO PÃO DE AÇÚCAR 1234 SAO PAULO BR'), 'Supermercado Pão de Açúcar');
  assert.ok(sameMerchant('mercado', 'SUPERMERC ABC'));
  assert.ok(sameMerchant('posto', 'Pix para Posto São José'));
  assert.equal(sameMerchant('Padaria do Zé', 'Padaria do João'), false);
  assert.equal(sameMerchant('mercado', 'MP *MERCADOLIVRE'), false);
  assert.equal(sameMerchant('uber', 'UBER *EATS'), false);
});

test('pedido do iFood e nome de estorno levam à mesma loja', () => {
  assert.equal(merchantLabel('COMPRA DEBITO IFD*RESTAURANTE SABOR'), 'Restaurante Sabor');
  assert.ok(sameMerchant('ifood', 'IFD*RESTAURANTE SABOR'));
  assert.ok(sameMerchant('Restaurante Sabor', 'IFD*RESTAURANTE SABOR'));
  assert.equal(sameMerchant('ifood', 'RESTAURANTE SABOR'), false);
  assert.equal(merchantLabel('ESTORNO DE COMPRA LOJA AZUL'), 'Loja Azul');
  assert.equal(merchantKey('ESTORNO'), '');
});

test('o nome salvo continua casando com a mesma linha do extrato', () => {
  ['MP *MERCADOLIVRE', 'UBER *TRIP HELP.UBER.COM', 'C&A MODAS', '7 ELEVEN', 'PIX ENVIADO - MARIA DA SILVA', 'DEB AUT CLARO',
    'IFD*RESTAURANTE DO ZE', 'AmazonPrimeBR', 'HBO MAX', '99* POP 12DEZ'].forEach((description) => {
    assert.equal(merchantKey(merchantLabel(description)), merchantKey(description), description);
  });
});

test('parcela sem palavra só vale no cartão, porque na conta costuma ser data', () => {
  assert.deepEqual(parseInstallment('Magazine Luiza - Parcela 3/10'), { num: 3, total: 10 });
  assert.deepEqual(parseInstallment('LOJA 03/10', { allowBare: true }), { num: 3, total: 10 });
  assert.equal(parseInstallment('PIX TRANSF FULANO 10/12'), null);
  assert.equal(parseInstallment('LOJA 12/10', { allowBare: true }), null);
});

test('pagar a fatura, mover dinheiro próprio e investir não são gasto', () => {
  const rows = classifyMovements([
    bank('PAGTO FATURA CARTAO', 120000),
    bank('Pagamento de fatura', 5000),
    bank('x', 7000, { category: 'Credit card payment' }),
    bank('PIX ENVIADO', 8000, { counterpart: { name: 'ANA SOUZA LIMA' }, holder: { name: 'Ana Souza Lima' } }),
    bank('Transferência entre contas próprias', 9000),
    bank('Aplicação RDB', 10000),
    bank('PAGAMENTO FATURA CLARO MOVEL', 6000),
    bank('CREDITO SALARIO', 400000, { flow: 'entrada' }),
    card('PAGAMENTO RECEBIDO', 120000, { flow: 'entrada' }),
    card('PARCELAMENTO DE FATURA 1/12', 20000),
    card('Pagamento Digital Loja', 3000),
  ]);

  assert.deepEqual(typesOf(rows), [
    TIPOS.FATURA, TIPOS.FATURA, TIPOS.FATURA, TIPOS.PROPRIA, TIPOS.PROPRIA, TIPOS.INVESTIMENTO, TIPOS.GASTO,
    TIPOS.RENDA, TIPOS.FATURA, TIPOS.FATURA_PARCELADA, TIPOS.GASTO,
  ]);
});

test('boleto do emissor vira pagamento de fatura quando o cartão mostra o mesmo valor', () => {
  const boleto = bank('PAGAMENTO DE BOLETO - NU PAGAMENTOS SA', 123456, { date: '2026-12-09', operation: 'BOLETO' });
  const paid = classifyMovements([boleto, card('Pagamento recebido', 123456, { flow: 'entrada' })]);
  const byBill = classifyMovements([boleto], [{ dueDate: '2026-12-10', payments: [], totalCents: 123456 }]);
  const alone = classifyMovements([boleto])[0];
  const answered = classifyMovements([boleto], [], () => TIPOS.FATURA)[0];
  const confirmedExpense = classifyMovements([boleto], [], () => TIPOS.GASTO)[0];

  assert.equal(paid[0].tipo, TIPOS.FATURA);
  assert.equal(byBill[0].tipo, TIPOS.FATURA);
  assert.deepEqual([alone.tipo, alone.talvezFatura], [TIPOS.GASTO, true]);
  assert.equal(answered.tipo, TIPOS.FATURA);
  assert.deepEqual([confirmedExpense.tipo, confirmedExpense.talvezFatura], [TIPOS.GASTO, undefined]);
  assert.equal(run([boleto]).duvidas[0].tipo, 'fatura');
});

test('valor igual ao da fatura não esconde uma compra no débito nem dois candidatos', () => {
  const payment = card('Pagamento recebido', 5000, { flow: 'entrada' });

  assert.equal(classifyMovements([bank('COMPRA CARTAO DEBITO LOJA', 5000), payment])[0].tipo, TIPOS.GASTO);
  assert.deepEqual(
    typesOf(classifyMovements([bank('PIX JOAO', 5000), bank('PIX MARIA', 5000), payment])).slice(0, 2),
    [TIPOS.GASTO, TIPOS.GASTO]
  );
});

test('Pix entre dois bancos do mesmo titular é transferência, mas para outra pessoa é gasto', () => {
  const holder = { name: 'Ana Souza Lima' };
  const out = bank('PIX ENVIADO', 30000, { account: 'a', holder, transfer: true });
  const incoming = bank('PIX RECEBIDO', 30000, { account: 'b', flow: 'entrada', holder, transfer: true });
  const stranger = { ...out, counterpart: { name: 'Bruno Alves' } };

  assert.deepEqual(typesOf(classifyMovements([out, incoming])), [TIPOS.PROPRIA, TIPOS.PROPRIA]);
  assert.equal(classifyMovements([stranger, incoming])[0].tipo, TIPOS.GASTO);
});

test('compra no cartão já lançada é ligada, e o pagamento da fatura não soma de novo', () => {
  const result = run([
    card('SUPERMERCADO ABC', 15000, { date: '2026-12-11' }),
    card('LIVRARIA', 4590),
    bank('PAGTO FATURA CARTAO', 19590),
  ], [expense('mercado', 150)]);

  assert.deepEqual(result.ligacoes.map(({ expense: saved }) => saved.desc), ['mercado']);
  assert.deepEqual(result.novas.map(({ description }) => description), ['LIVRARIA']);
  assert.equal(result.faturas.length, 1);
});

test('sem nome em comum só liga sozinho quando valor e categoria não deixam dúvida', () => {
  const lunch = (value) => [expense('almoço', value, { cat: 'Alimentação' })];
  const restaurant = (cents) => [card('REST SABOR DA VILA', cents)];

  assert.equal(run(restaurant(3247), lunch(32.47)).ligacoes.length, 1);
  assert.equal(run([card('LOJA XPTO', 5000)], [expense('presente', 50)]).duvidas[0].tipo, 'duplicada');
  assert.equal(run([card('POSTO SHELL', 3247)], lunch(32.47)).duvidas.length, 1);
  assert.equal(run([card('LOJA A1', 3247), card('LOJA B2', 3247)], [expense('presente', 32.47)]).duvidas.length, 2);
});

test('valor anotado sem os centavos é a mesma compra; na dúvida, pergunta', () => {
  const outcome = (rows, ...expenses) => {
    const { duvidas, ligacoes, novas } = run([rows].flat(), expenses);

    return [ligacoes.map(({ row: linked }) => linked.cents), duvidas.map(({ row: doubt }) => doubt.cents), novas.map(({ cents }) => cents)];
  };
  const market = (fields) => card('SUPERMERCADO BOM DIA', 9235, fields);
  const lunch = expense('almoço', 32, { cat: 'Alimentação' });

  // O mesmo nome até o dia seguinte, ou a mesma categoria no mesmo dia.
  assert.deepEqual(outcome(market({ date: '2026-12-11' }), expense('mercado', 92)), [[9235], [], []]);
  assert.deepEqual(outcome(card('RESTAURANTE SABOR', 3247), lunch), [[3247], [], []]);
  assert.deepEqual(outcome(card('UBER *TRIP', 1590), expense('uber', 16)), [[1590], [], []]);
  // Em valor pequeno, cortar os centavos muda muito; arredondar para cima, não.
  assert.deepEqual(outcome(card('PADARIA DO ZE', 490), expense('padaria', 4, { cat: 'Alimentação' })), [[490], [], []]);
  assert.deepEqual(outcome(card('PADARIA DO ZE', 410), expense('padaria', 5, { cat: 'Alimentação' })), [[], [], [410]]);
  assert.deepEqual(outcome(card('PADARIA DO ZE', 490), expense('padaria', 3, { cat: 'Alimentação' })), [[], [], [490]]);
  // Dias depois, sem nem nome nem categoria em comum, ou arredondado para a dezena.
  assert.deepEqual(outcome(market({ date: '2026-12-13' }), expense('mercado', 92)), [[], [9235], []]);
  assert.deepEqual(outcome(card('LOJA XPTO', 7990), expense('presente', 80)), [[], [7990], []]);
  assert.deepEqual(outcome(market(), expense('mercado', 90)), [[], [9235], []]);
  assert.deepEqual(outcome(card('RESTAURANTE SABOR', 3247), { ...lunch, value: 30 }), [[], [3247], []]);
  // Outro tipo de gasto, valor distante e dois restaurantes parecidos no dia.
  assert.deepEqual(outcome(card('POSTO SHELL', 3247), lunch), [[], [], [3247]]);
  assert.deepEqual(outcome(market(), expense('mercado', 80)), [[], [], [9235]]);
  assert.deepEqual(outcome([card('REST AZUL', 3247), card('REST VERDE', 3190)], lunch), [[], [3247, 3190], []]);
  // O valor exato fica com quem tem o valor exato.
  assert.deepEqual(outcome([card('UBER *TRIP', 1540), card('UBER *TRIP', 1500)], expense('uber', 15)), [[1500], [], [1540]]);
});

test('gasto anotado dias depois, com o nome que a pessoa dá, vira pergunta e não compra nova', () => {
  const asked = (row, ...expenses) => run([row], expenses).duvidas.map(({ tipo }) => tipo);
  const dinner = card('RESTAURANTE SABOR', 6767, { date: '2026-12-07' });
  const food = { cat: 'Alimentação' };

  assert.deepEqual(asked(dinner, expense('janta', 67.67, food)), ['duplicada']);
  assert.deepEqual(asked(dinner, expense('janta', 68, food)), ['duplicada']);
  assert.deepEqual(asked(dinner, expense('janta', 70, food)), ['duplicada']);
  // Cerveja no bar cabe em Alimentação e em Lazer; gasolina, não.
  assert.deepEqual(asked(card('BAR DO LUIZ', 9592, { date: '2026-12-07' }), expense('cerveja', 96, food)), ['duplicada']);
  assert.deepEqual(asked(dinner, expense('gasolina', 68, { cat: 'Transporte' })), []);
});

test('parcelamento anotado pelo total redondo casa com as parcelas do banco', () => {
  const sofa = (value, total) => expense('sofá', value, { cat: 'Moradia', parcelaId: 'p', parcelaNum: 1, parcelaTotal: total });
  const linked = (cents, saved) => run([card('CASAS BAHIA', cents, { parcela: { num: 1, total: saved.parcelaTotal } })], [saved]).ligacoes.length;

  // "3011 em 2x" são duas de R$ 1.505,50; o banco cobra R$ 1.505,64.
  assert.equal(linked(150564, sofa(1505.5, 2)), 1);
  assert.equal(linked(150564, sofa(1300, 2)), 0);
});

test('conta dividida é reconhecida pelo valor cheio que saiu do banco', () => {
  const result = run([card('PIZZARIA NAPOLI', 12000)], [expense('pizza', 40, { origem: 'divisao', valorBruto: 120 })]);

  assert.equal(result.ligacoes.length, 1);
  assert.equal(result.novas.length, 0);
});

test('cobrança paga é comparada pela data do pagamento e a pendente fica de fora', () => {
  const charge = expense('Pagamento cobrança - aluguel', 90.5, {
    cobrancaStatus: 'paga', date: '2026-11-20', origem: 'cobranca', paidAt: '2026-12-10T12:00:00.000Z',
  });
  const pix = bank('PIX ENVIADO - ALUGUEL CARLOS', 9050, { transfer: true });

  assert.equal(run([pix], [charge]).ligacoes.length, 1);
  assert.equal(run([pix], [{ ...charge, cobrancaStatus: 'pendente', pendente: true }]).novas.length, 1);
});

test('parcela casa com a parcela certa, mesmo com centavos diferentes e datas distantes', () => {
  const plan = [1, 2, 3].map((num) => expense(`TV (${num}/3x)`, 100, {
    date: `2026-1${num - 1}-05`, id: `p${num}`, parcelaId: 'tv', parcelaNum: num, parcelaTotal: 3,
  }));
  const result = run([card('MAGAZINE LUIZA', 10002, { date: '2026-12-20', parcela: { num: 3, total: 3 } })], plan);

  assert.deepEqual(result.ligacoes.map(({ expense: saved }) => saved.id), ['p3']);
});

test('compra parcelada que o banco manda inteira não soma junto com as parcelas', () => {
  const result = run([
    card('LOJA AZUL', 30000, { date: '2026-12-01' }),
    card('LOJA AZUL', 10000, { date: '2026-12-01', parcela: { compra: '2026-12-01', num: 1, total: 3 } }),
  ]);

  assert.equal(result.inteiras.length, 1);
  assert.deepEqual(result.novas.map(({ cents }) => cents), [10000]);
});

test('compra anotada pelo total e cobrada em parcelas vai para revisão', () => {
  const [doubt] = run(
    [card('MAGAZINE LUIZA', 12000, { parcela: { compra: '2026-12-08', num: 1, total: 10 } })],
    [expense('tv', 1200, { date: '2026-12-08' })]
  ).duvidas;

  assert.equal(doubt.tipo, 'compra_inteira');
  assert.equal(doubt.candidatos[0].desc, 'tv');

  // 10x de 119,90 é a TV de 1200 dita de cabeça. 10x de 99 não é.
  const rounded = (cents) => run(
    [card('MAGAZINE LUIZA', cents, { parcela: { compra: '2026-12-08', num: 1, total: 10 } })],
    [expense('tv', 1200, { date: '2026-12-08' })]
  );

  assert.equal(rounded(11990).duvidas[0].tipo, 'compra_inteira');
  assert.equal(rounded(9900).novas.length, 1);
});

test('estorno anula a compra do período ou pergunta sobre a que já estava lançada', () => {
  const refund = card('ESTORNO LOJA AZUL', 8000, { date: '2026-12-15', flow: 'entrada' });
  const together = run([card('LOJA AZUL', 8000), refund]);
  const saved = run([refund], [expense('Loja Azul', 80)]);

  assert.deepEqual([together.novas.length, together.duvidas.length], [0, 0]);
  assert.equal(saved.duvidas[0].tipo, 'estorno');
});

test('estorno encontra a compra anotada de cabeça e deixa as outras em paz', () => {
  const purchase = card('SUPERMERCADO BOM DIA', 9235);
  const refund = card('ESTORNO SUPERMERCADO BOM DIA', 9235, { date: '2026-12-15', flow: 'entrada' });
  const noted = expense('mercado', 92);
  const both = run([purchase, refund], [noted]);

  assert.deepEqual(both.duvidas.map(({ candidatos, compra, tipo }) => [tipo, candidatos, compra.ligada]), [['estorno', [noted], true]]);
  assert.deepEqual(both.novas, []);

  // Duas compras iguais e uma devolvida: a anotação fica com a que valeu.
  const twice = run([purchase, card('SUPERMERCADO BOM DIA', 9235), refund], [noted]);

  assert.deepEqual([twice.ligacoes.length, twice.duvidas.length, twice.novas.length, twice.anuladas.length], [1, 0, 0, 1]);

  // A compra já tinha sido conferida em outro dia.
  const [known, back] = classifyMovements([purchase, refund]);
  const later = reconcile({ expenses: [{ ...noted, bancoId: known.key }], known: [{ expense: noted, row: known }], linkState: () => 'ocupado', rows: [back] });

  assert.deepEqual(later.duvidas.map(({ candidatos, compra }) => [candidatos, compra]), [[[noted], null]]);
});

test('lançamento já ligado a outra movimentação não esconde uma compra nova igual', () => {
  const linked = expense('Uber', 20, { bancoId: 'outra' });
  const rows = [card('UBER *TRIP', 2000)];

  assert.equal(run(rows, [linked], { linkState: () => 'ocupado' }).novas.length, 1);
  assert.equal(run(rows, [linked], { linkState: () => 'orfao' }).ligacoes.length, 1);
});

test('categoria segue a regra do usuário, a categoria dele, a marca, o banco e o extrato', () => {
  const customCategories = [{ nome: 'Mercado', palavras: ['mercado'] }];
  const plain = createCategorizer();
  const custom = createCategorizer({ customCategories, ruleFor: (text) => (/ZE/.test(text) ? 'Moradia' : null) });

  assert.equal(custom({ description: 'PIX ENVIADO - ZE DA SILVA' }), 'Moradia');
  assert.equal(custom({ description: 'SUPERMERCADO ABC' }), 'Mercado');
  assert.notEqual(custom({ description: 'MP *MERCADOLIVRE' }), 'Mercado');
  assert.equal(plain({ description: 'UBER *TRIP' }), 'Transporte');
  assert.equal(plain({ category: 'Pharmacy', description: 'XPTO' }), 'Saúde');
  assert.equal(plain({ description: 'DROGASIL 123' }), 'Saúde');
  assert.equal(plain({ description: 'PIX ENVIADO - PAULA SOUZA' }), 'Outros');
  assert.equal(plain({ description: 'MERCADOPAGO*ANA' }), 'Outros');
});
