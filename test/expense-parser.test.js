'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  couldBeAnAnswer,
  parseMoney,
  parsearGasto,
  parsearGastoIncompleto,
  parsearParcelaIncerta,
  parsearParcelamento,
  parsearVariosGastos,
  pedidosJuntos,
} = require('../src/expense-parser');

test('parseMoney supports common Brazilian money formats', () => {
  assert.equal(parseMoney('R$ 1.234,56'), 1234.56);
  assert.equal(parseMoney('45,90'), 45.9);
  assert.equal(parseMoney('35'), 35);
  assert.equal(parseMoney('valor desconhecido'), null);
});

test('o ponto separa o milhar quando vêm três algarismos depois dele', () => {
  for (const [text, value] of [['1.200', 1200], ['R$ 1.200', 1200], ['12.500', 12500], ['1.250.000', 1250000], ['1.200,50', 1200.5], ['12.50', 12.5], ['1.5', 1.5], ['0.500', 0.5]]) {
    assert.equal(parseMoney(text), value, text);
  }

  assert.deepEqual(parsearGasto('aluguel 1.200'), { desc: 'aluguel', valor: 1200 });
  assert.deepEqual(parsearParcelamento('parcelei 1.200 TV em 12x'), { desc: 'TV', parcelas: 12, valor: 1200 });
});

test('com dois números, o valor é o que tem "reais" ou o que não é do nome', () => {
  for (const [text, desc, valor] of [
    ['tênis 42 300 reais', 'tênis 42', 300],
    ['gastei 300 reais no tênis 42', 'tênis 42', 300],
    ['gasolina 200 reais posto 7', 'gasolina posto 7', 200],
    ['gasolina 200 posto 7', 'gasolina posto 7', 200],
    ['comprei pão 8 reais na padaria 24 horas', 'pão na padaria 24 horas', 8],
    ['2 pizzas 80 reais', '2 pizzas', 80],
    ['iphone 15 pro 5000', 'iphone 15 pro', 5000],
    ['carne 2 kg 80', 'carne 2 kg', 80],
    ['tv 50 polegadas 2500', 'tv 50 polegadas', 2500],
    ['cinema 2 ingressos 60', 'cinema 2 ingressos', 60],
    ['sanduíche 2 por 30', 'sanduíche 2', 30],
    ['99 pop 25', '99 pop', 25],
    ['99 25', '99', 25],
    ['99 no uber', 'uber', 99],
    ['51 12 reais', '51', 12],
    ['farmácia 35 remédio', 'farmácia remédio', 35],
    ['mercado 50 nubank', 'mercado no nubank', 50],
  ]) {
    assert.deepEqual(parsearGasto(text), { desc, valor }, text);
  }

  for (const text of ['2 livros de 40', '20 30', 'mercado 50 uber 20', 'paguei 60 e recebi 10 de troco no mercado']) {
    assert.equal(parsearGasto(text), null, text);
  }
});

test('"cada" depois do preço: o gasto é a quantidade vezes o preço', () => {
  for (const [text, desc, valor] of [
    ['comprei 3 camisetas de 50 cada', '3 camisetas', 150],
    ['2 ingressos por 150 cada', '2 ingressos', 300],
    ['duas pizzas a 40 cada uma', 'duas pizzas', 80],
    ['três cervejas 9 cada', 'três cervejas', 27],
    ['2 cafés 8,50 cada na padaria', '2 cafés na padaria', 17],
    ['3 pães de queijo a R$ 4,90 cada', '3 pães de queijo', 14.7],
    ['3 camisetas 50 a unidade', '3 camisetas', 150],
  ]) {
    assert.deepEqual(parsearGasto(text), { desc, valor }, text);
  }

  assert.deepEqual(parsearVariosGastos('comprei 3 camisetas de 50 cada e 2 calças de 100 cada'), [{ desc: '3 camisetas', valor: 150 }, { desc: '2 calças', valor: 200 }]);

  // Parcelas e pessoas têm leitura própria.
  for (const text of ['10 parcelas de 50 cada', '4 pessoas 50 cada', 'camiseta 50 cada']) {
    assert.equal(parsearGasto(text), null, text);
  }
});

test('quantas pessoas estavam na conta não é um gasto', () => {
  for (const text of ['éramos 4', 'somos 4', 'nós éramos em 5 pessoas', 'fomos só 3']) {
    assert.equal(parsearGasto(text), null, text);
  }
});

test('traço, igual e dois-pontos não entram no nome', () => {
  for (const text of ['mercado - 50', 'mercado - 50 reais', '- mercado 50', '50 - mercado', 'mercado = 50', 'mercado: 50', 'mercado – 50', '-50 mercado']) {
    assert.deepEqual(parsearGasto(text), { desc: 'mercado', valor: 50 }, text);
  }

  assert.deepEqual(parsearVariosGastos('mercado - 50, uber - 20'), [{ desc: 'mercado', valor: 50 }, { desc: 'uber', valor: 20 }]);
});

test('parsearGasto handles value before and after description', () => {
  assert.deepEqual(parsearGasto('gastei 50 almoço'), {
    valor: 50,
    desc: 'almoço',
  });
  assert.deepEqual(parsearGasto('mercado 120,50'), {
    valor: 120.5,
    desc: 'mercado',
  });
});

test('parsearGasto ignores invalid expenses', () => {
  assert.equal(parsearGasto('gastei mercado'), null);
  assert.equal(parsearGasto('0 uber'), null);
});

test('parsearParcelamento handles amount before and after description', () => {
  assert.deepEqual(parsearParcelamento('parcelei 1200 TV em 12x'), {
    valor: 1200,
    desc: 'TV',
    parcelas: 12,
  });
  assert.deepEqual(parsearParcelamento('comprei parcelado notebook 3.000,00 em 10x'), {
    valor: 3000,
    desc: 'notebook',
    parcelas: 10,
  });
  assert.deepEqual(parsearParcelamento('gastei 120 em 3x no cartão'), {
    valor: 120,
    desc: 'cartão',
    parcelas: 3,
  });
  assert.equal(parsearParcelamento('paguei notebook a vista'), null);
});

test('parsearParcelamento entende a frase do dia a dia, com o total ou o valor da parcela', () => {
  assert.deepEqual(parsearParcelamento('comprei um tênis de 300 em 3x'), { desc: 'tênis', parcelas: 3, valor: 300 });
  assert.deepEqual(parsearParcelamento('comprei um celular por R$ 1.200,00 parcelado em 12 vezes'), { desc: 'celular', parcelas: 12, valor: 1200 });
  assert.deepEqual(parsearParcelamento('comprei uma TV em 10x de 199,90'), { desc: 'TV', parcelas: 10, valor: 1999 });
  assert.deepEqual(parsearParcelamento('geladeira 2.500 10x'), { desc: 'geladeira', parcelas: 10, valor: 2500 });
  assert.deepEqual(parsearParcelamento('notebook 3000 12x sem juros'), { desc: 'notebook', parcelas: 12, valor: 3000 });
  assert.deepEqual(parsearParcelamento('tênis 42 em 3x de 100'), { desc: 'tênis 42', parcelas: 3, valor: 300 });
});

test('com o total e a parcela na frase, vale o total; com juros, a soma das parcelas', () => {
  assert.deepEqual(parsearParcelamento('fone 199,90 em 3x de 66,63'), { desc: 'fone', parcelas: 3, valor: 199.9 });
  assert.deepEqual(parsearParcelamento('tv 1000 em 10x de 120'), { desc: 'tv', parcelas: 10, valor: 1200 });
});

test('"12x 150" tem duas leituras, e "12x de 150" ou "em 12x 1800" só uma', () => {
  assert.deepEqual(parsearParcelaIncerta('seguro 12x 150').map(({ texto, valor }) => [texto, valor]), [['seguro em 12x de 150', 1800], ['seguro 150 em 12x', 150]]);

  for (const text of ['seguro 12x de 150', 'comprei tv em 10x 2000', 'fone 199,90 3x 66,63', 'mercado 50', '10x 250']) {
    assert.equal(parsearParcelaIncerta(text), null, text);
  }
});

test('a frase com pedidos diferentes é separada, com os gastos na frente', () => {
  for (const [text, requests] of [
    ['recebi 3000 e paguei 900 de aluguel', ['paguei 900 de aluguel', 'recebi 3000']],
    ['gastei 50 no mercado. guardei 100', ['gastei 50 no mercado', 'guardei 100']],
    ['gastei 50 no mercado depois guardei 100', ['gastei 50 no mercado', 'guardei 100']],
    ['guardei 100 na reserva e 50 na viagem', ['guardei 100 na reserva', 'guardei 50 na viagem']],
    ['paguei o aluguel e guardei 100', ['paguei o aluguel', 'guardei 100']],
    ['comprei tv 2000 em 10x e gastei 50 no mercado', ['gastei 50 no mercado', 'comprei tv 2000 em 10x']],
  ]) {
    assert.deepEqual(pedidosJuntos(text), requests, text);
  }

  for (const text of ['gastei 50 no mercado e 20 no uber', 'guardei 100', 'guardei 100 e 50', 'recebi 3000 e gastei tudo', 'paguei 60 e recebi 10 de troco']) {
    assert.equal(pedidosJuntos(text), null, text);
  }
});

test('parsearGasto tira o artigo e a preposição do nome da compra', () => {
  assert.deepEqual(parsearGasto('comprei um tênis de 300'), { desc: 'tênis', valor: 300 });
  assert.deepEqual(parsearGasto('comprei uma bolsa por 89,90'), { desc: 'bolsa', valor: 89.9 });
});

test('uma interjeição antes do gasto não entra no nome', () => {
  for (const text of ['eita, mercado 60', 'ops mercado 60', 'desculpa, mercado 60', 'opa! mercado 60']) {
    assert.deepEqual(parsearGasto(text), { desc: 'mercado', valor: 60 }, text);
  }
});

test('o que a pessoa não gastou, ou só quer mudar, não vira gasto', () => {
  for (const text of [
    'não gastei 50 no mercado', 'nunca paguei 300 de luz', 'não comprei o tênis de 300', 'mudar aluguel para 950', 'alterar a luz 200', 'o aluguel subiu para 950',
    'a netflix aumentou de 40 para 55', 'corrigir mercado 60',
  ]) {
    assert.equal(parsearGasto(text), null, text);
    assert.equal(parsearVariosGastos(`${text}, uber 20`)?.some(({ desc }) => desc !== 'uber') || false, false, text);
  }

  for (const [text, desc, valor] of [
    ['troca de óleo 150', 'troca de óleo', 150], ['ajuste da calça 40', 'ajuste da calça', 40], ['troca pneu 300', 'troca pneu', 300], ['correção de redação 30', 'correção de redação', 30],
  ]) {
    assert.deepEqual(parsearGasto(text), { desc, valor }, text);
  }
});

test('o pedido educado para anotar vira a anotação, e os outros pedidos continuam de fora', () => {
  for (const text of [
    'Gostaria de registrar uma despesa de 30 reais no mercado',
    'gostaria de registrar uma despesa de 30 reais no mercado, por gentileza',
    'quero registrar um gasto de 30 no mercado',
    'me ajuda a anotar um gasto de 30 no mercado',
    'poderia anotar 30 reais de mercado?',
    'pode anotar 30 de mercado pra mim?',
    'você pode lançar 30 de mercado, por favor?',
    'tive uma despesa de 30 com mercado',
    'fiz um gasto de 30 no mercado',
  ]) {
    assert.deepEqual(parsearGasto(text, '2026-10-20'), { desc: 'mercado', valor: 30 }, text);
  }

  assert.deepEqual(parsearGasto('preciso anotar que gastei 20 no uber'), { desc: 'uber', valor: 20 });
  assert.deepEqual(parsearGasto('por favor, anote 12 de café'), { desc: 'café', valor: 12 });

  for (const text of ['quero adicionar um cartão Nubank', 'gostaria de cadastrar minha renda 3000', 'quero colocar 300 na poupança', 'pode marcar dentista dia 5?',
    'quero registrar uma meta de 1000', 'queria anotar uma dívida de 500 com o João', 'quero saber quanto gastei', 'pode me dizer quanto gastei?',
    'quero adicionar amigo 11 98888-7777', 'gostaria de incluir uma categoria Pets']) {
    assert.equal(parsearGasto(text, '2026-10-20'), null, text);
  }
});

test('frase de hesitação com um número não vira um gasto com esse nome', () => {
  for (const text of ['acho que uns 300', 'talvez uns 50', 'cerca de 1200', 'mais ou menos 80', 'quase 40', 'sei lá, uns 20']) {
    assert.equal(parsearGasto(text, '2026-09-25'), null, text);
  }

  assert.deepEqual(parsearGasto('uber 35', '2026-09-25'), { desc: 'uber', valor: 35 });
  assert.deepEqual(parsearGasto('acho que gastei 300 no mercado', '2026-09-25')?.valor ?? 300, 300);
  assert.equal(parsearGasto('mais 30 de pão', '2026-09-25')?.valor, 30, 'só "mais" não é hesitação');
});

test('um valor sem nome pode ser a resposta a uma pergunta; com nome, verbo ou pedido, é gasto', () => {
  for (const text of ['1500', 'uns 60 mil', 'acho que uns 300', 'R$ 200', 'no máximo 2 mil', 'entre 2 e 3 mil', 'cerca de 1.200 reais']) {
    assert.equal(couldBeAnAnswer(text, '2026-09-25'), true, text);
  }

  for (const text of ['mercado 30', 'uber 35', 'gastei 30 no mercado', 'paguei 120 de luz', 'anota mercado 30', '1500 no pix', 'pizza', 'sim']) {
    assert.equal(couldBeAnAnswer(text, '2026-09-25'), false, text);
  }
});

test('um valor cercado de palavras que não dizem nada vira a pergunta "de quê?", e não um gasto com esse nome', () => {
  for (const [text, valor] of [
    ['uns 50', 50], ['acho que uns 300', 300], ['era 50', 50], ['comi só 30', 30], ['mais 50', 50], ['veio 20', 20], ['gastei isso, 50', 50], ['foi uns 5', 5], ['só 40 mesmo', 40],
  ]) {
    assert.equal(parsearGasto(text, '2026-09-25'), null, text);
    assert.deepEqual([parsearGastoIncompleto(text, '2026-09-25')?.valor, parsearGastoIncompleto(text, '2026-09-25')?.desc], [valor, undefined], text);
  }

  // O que falta pagar, ou o que alguém aceitou, não é dinheiro que saiu.
  for (const text of ['faltam 50', 'resta 50', 'tá faltando 35', 'aceito 50', 'contesto 50', 'concordo com 50', 'uns 50?']) {
    assert.deepEqual([parsearGasto(text, '2026-09-25'), parsearGastoIncompleto(text, '2026-09-25')], [null, null], text);
  }

  // Com qualquer palavra que dê nome, continua sendo um gasto. "99" é o aplicativo.
  for (const [text, desc, valor] of [['99 25', '99', 25], ['foi 30 de pão', 'pão', 30], ['mais 30 de pão', 'pão', 30], ['mais um uber 20', 'uber', 20], ['gastei mais de 30 no mercado', 'mercado', 30], ['pix 50', 'pix', 50], ['conta 80', 'conta', 80]]) {
    assert.deepEqual([parsearGasto(text, '2026-09-25')?.desc, parsearGasto(text, '2026-09-25')?.valor], [desc, valor], text);
  }
});
