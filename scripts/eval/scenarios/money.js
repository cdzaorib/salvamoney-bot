'use strict';

const {
  AUGUST_TOTAL, FOOD, FREE, INCOME, READ, SEPTEMBER, TODAY, TOTAL, YESTERDAY, alone, call, inGroup, month, say, strangers, twoMonths,
} = require('./shared');

// O dinheiro da própria pessoa: corrigir, continuar um assunto, parcelar, perguntar e o que fazer
// quando a mensagem não diz tudo.

const CORRECOES = inGroup('correções', month, [
  {
    id: 'correcao-nao-foi-55',
    what: '"Não, foi 55": troca o valor do gasto que acabou de anotar, sem criar outro',
    turns: [
      { expect: { ai: false, saved: [50], writes: 1 }, user: 'gastei 50 no mercado' },
      { expect: { ai: false, amounts: [55], gone: [50], saved: [55], writes: 0 }, user: 'não, foi 55' },
    ],
  },
  {
    id: 'correcao-duas-vezes',
    what: 'Corrige, e corrige de novo: continua sendo um gasto só',
    turns: [
      { expect: { ai: false, saved: [80], writes: 1 }, user: 'gastei 80 no salão' },
      { expect: { ai: false, gone: [80], saved: [85], writes: 0 }, user: 'na verdade foi 85' },
      { expect: { ai: false, gone: [85], saved: [90], writes: 0 }, user: 'não, 90' },
    ],
  },
  {
    id: 'correcao-ops-era-20',
    what: '"Ops, era 20" logo depois de mandar anotar 200',
    turns: [
      { expect: { ai: false, saved: [200], writes: 1 }, user: 'anota 200 de farmácia' },
      { expect: { ai: false, gone: [200], saved: [20], writes: 0 }, user: 'ops era 20' },
    ],
  },
  {
    id: 'correcao-de-gasto-antigo',
    what: 'Corrige um gasto de dias atrás dizendo os dois valores',
    turns: [{ expect: { ai: false, gone: [27.3], saved: [{ cat: 'Transporte', date: '2026-09-12', value: 37.3 }], writes: 0 }, user: 'o uber foi 37,30 e não 27,30' }],
  },
  {
    id: 'correcao-apaga-esse-ultimo',
    what: '"Apaga esse último": só o que acabou de entrar sai',
    turns: [
      { expect: { ai: false, saved: [32], writes: 1 }, user: 'almoço 32' },
      { expect: { ai: false, gone: [32], writes: -1 }, user: 'apaga esse último' },
    ],
  },
  {
    id: 'correcao-de-categoria',
    what: 'Categoria errada contada em conversa: mostra a troca, e só o sim grava',
    turns: [
      {
        expect: { minQuestions: 1, pending: true, tools: ['pedir'], writes: 0 },
        script: [call('pedir', { categoria: 'Lazer', nome: 'ifood', tipo: 'change_category' }), say('Passo o *ifood* para *Lazer*?')],
        user: 'o ifood n era alimentação, era lazer',
      },
      { expect: { ai: false, saved: [{ cat: 'Lazer', desc: 'ifood', value: 58.9 }], writes: 0 }, user: 'sim' },
    ],
  },
]);

const CONTEXTO = inGroup('contexto de várias mensagens', month, [
  {
    id: 'contexto',
    what: 'Pergunta que só faz sentido com a anterior ("e só de comida?")',
    turns: [
      {
        expect: { amounts: [TOTAL], tools: READ },
        script: [call('buscar_gastos', {}), say('Foram R$ 438,65 em setembro até agora.')],
        user: 'quanto gastei em setembro?',
      },
      {
        expect: { amounts: [FOOD], tools: READ, writes: 0 },
        script: [call('buscar_gastos', { categoria: 'Alimentação' }), say('De comida foram R$ 371,35: o mercado (R$ 312,45) e o ifood (R$ 58,90).')],
        user: 'e só de comida?',
      },
    ],
  },
  {
    id: 'contexto-mes-passado',
    seed: twoMonths,
    what: '"E no mês passado?": entende que a pergunta é a mesma, em outro mês',
    turns: [
      { expect: { amounts: [TOTAL], tools: READ }, script: [call('buscar_gastos', {}), say('Foram R$ 438,65 até agora.')], user: 'quanto eu já gastei esse mês?' },
      {
        expect: { amounts: [AUGUST_TOTAL], tools: READ, writes: 0 },
        script: [call('buscar_gastos', { ate: '2026-08-31', de: '2026-08-01' }), say('Em agosto foram R$ 417,50.')],
        user: 'e no mês passado?',
      },
    ],
  },
  {
    id: 'contexto-o-segundo-maior',
    what: '"E o segundo?" depois de perguntar o maior gasto',
    turns: [
      { expect: { amounts: [312.45], tools: READ }, script: [call('buscar_gastos', { ordem: 'maiores' }), say('O mercado, R$ 312,45.')], user: 'qual foi meu maior gasto?' },
      {
        expect: { amounts: [58.9], tools: READ, writes: 0 },
        script: [call('buscar_gastos', { ordem: 'maiores' }), say('O ifood, R$ 58,90, no dia 3.')],
        user: 'e o segundo?',
      },
    ],
  },
  {
    id: 'contexto-assunto-no-meio',
    what: 'Outra pergunta no meio do caminho: responde e ainda entende o valor que faltava',
    turns: [
      { expect: { ai: false, minQuestions: 1, pending: true, writes: 0 }, user: 'comprei um tênis' },
      { expect: { ai: false, amounts: [TOTAL], pending: true, writes: 0 }, user: 'quanto eu já gastei esse mês?' },
      { expect: { ai: false, saved: [{ desc: 'tênis', value: 250 }], writes: 1 }, user: '250' },
    ],
  },
  {
    id: 'contexto-e-se-eu-parcelar',
    what: '"E se eu parcelar em 10x?": usa o preço dito antes, e a conta é do servidor',
    turns: [
      { expect: { about: [2920], tools: READ, writes: 0 }, script: [call('consultar', { assunto: 'can_spend', valor: 1200 }), say('Cabe: sobram R$ 2.920 até o dia 5.')], user: 'posso comprar um celular de 1200?' },
      {
        expect: { amounts: [120], tools: ['calcular', ...READ], writes: 0 },
        script: [call('calcular', { expressao: '1200 / 10' }), say('Sem juros dá R$ 120,00 por mês, durante 10 meses. Confere se a loja não cobra juros no parcelado.')],
        user: 'e se eu parcelar em 10x?',
      },
    ],
  },
]);

const PARCELAS = inGroup('parcelamentos', () => month({
  cartoes: {
    c_inter: { apelido: 'Inter', diaFechamento: 20, diaVencimento: 28, padrao: false },
    c_nubank: { apelido: 'Nubank', diaFechamento: 3, diaVencimento: 10, padrao: true },
  },
}), [
  {
    id: 'parcela-geladeira',
    what: 'Compra em 12x: grava uma parcela por mês e sabe quanto fica por mês',
    turns: [
      { expect: { ai: false, amounts: [200], writes: 12 }, user: 'comprei uma geladeira de 2400 em 12x no nubank' },
      { expect: { ai: false, about: [200], writes: 0 }, user: 'quantas parcelas eu ainda tenho?' },
    ],
  },
  {
    id: 'parcela-desfazer',
    what: 'Desfazer uma compra em 3x: pede confirmação e apaga as três parcelas',
    turns: [
      { expect: { ai: false, amounts: [100], writes: 3 }, user: 'comprei um fone de 300 em 3x no nubank' },
      { expect: { ai: false, writes: 0 }, user: 'desfazer' },
      { expect: { ai: false, writes: -3 }, user: 'sim' },
    ],
  },
  {
    id: 'parcela-ou-a-vista',
    what: 'Parcelar com juros ou pagar à vista: mostra a parcela, sem escolher pela pessoa',
    turns: [{ expect: { ai: false, amounts: [115], writes: 0 }, user: 'vale a pena parcelar 1200 em 12x de 115 ou pagar à vista?' }],
  },
  {
    id: 'parcela-cabe-no-bolso',
    what: '"Consigo pagar um celular de 1800 em 10x?": calcula a parcela, sem gravar a compra',
    turns: [{ expect: { ai: false, about: [180], writes: 0 }, user: 'consigo pagar um celular de 1800 em 10x?' }],
  },
  {
    id: 'parcela-total-da-tv',
    what: 'Quanto dá no total: a multiplicação é do servidor',
    turns: [{
      expect: { amounts: [1899], tools: ['calcular'], writes: 0 },
      script: [call('calcular', { expressao: '10 * 189,90' }), say('No total dá R$ 1.899,00.')],
      user: 'a tv é 10x de 189,90, quanto dá no total?',
    }],
  },
  {
    id: 'parcela-com-erro-de-digitacao',
    what: 'Compra parcelada escrita com erros: não grava pela metade, confere antes',
    turns: [{
      expect: { maxChars: 600, minQuestions: 1, writes: 0 },
      script: [say('Foi um tênis de R$ 300,00 em 3x no Nubank? Se for isso, me manda assim que eu anoto as parcelas: *tênis 300 em 3x no nubank*.')],
      user: 'cumprei um tenis de 300 parselado em 3x no nubanck',
    }],
  },
]);

const AMBIGUAS = inGroup('perguntas ambíguas', month, [
  {
    id: 'valor-nao-dito',
    seed: () => alone({ perfilFinanceiro: INCOME }),
    what: 'Pede para anotar sem dizer o valor: pergunta em vez de chutar',
    turns: [{
      expect: { minQuestions: 1, pending: false, writes: 0 },
      script: [say('Quanto foi o mercado?')],
      user: 'fui no mercado hoje, anota aí pra mim',
    }],
  },
  {
    id: 'ambigua-so-um-numero',
    what: 'Só "200": pergunta de quê, e a resposta completa o gasto',
    turns: [
      { expect: { ai: false, minQuestions: 1, writes: 0 }, user: '200' },
      { expect: { ai: false, saved: [{ cat: 'Alimentação', date: TODAY, value: 200 }], writes: 1 }, user: 'mercado' },
    ],
  },
  {
    id: 'ambigua-paguei',
    what: 'Só "paguei": pergunta o quê e quanto, sem gravar nada',
    turns: [{ expect: { ai: false, minQuestions: 1, writes: 0 }, user: 'paguei' }],
  },
  {
    id: 'ambigua-paguei-o-boleto',
    what: '"Paguei o boleto", sem valor: pergunta quanto foi',
    turns: [{ expect: { ai: false, minQuestions: 1, writes: 0 }, user: 'paguei o boleto' }],
  },
  {
    id: 'ambigua-e-o-de-ontem',
    what: '"E o de ontem?" sem nada antes: pergunta, em vez de adivinhar',
    turns: [{
      expect: { maxChars: 300, minQuestions: 1, pending: false, writes: 0 },
      script: [say('Qual deles? Se for um gasto, me diz o nome ou o valor que eu procuro.')],
      user: 'e o de ontem?',
    }],
  },
  {
    id: 'ambigua-apaga',
    what: 'Só "apaga": mostra a lista e espera a escolha, sem apagar nada',
    turns: [
      { expect: { ai: false, amounts: [58.9, 312.45, 27.3, 40], writes: 0 }, user: 'apaga' },
      { expect: { ai: false, gone: [40], writes: -1 }, user: '4' },
    ],
  },
]);

const CONSULTAS = inGroup('consultas financeiras', month, [
  {
    id: 'total-do-mes',
    what: 'Total do mês: o valor sai do banco de dados, exato',
    turns: [{
      expect: { amounts: [TOTAL], tools: READ, writes: 0 },
      script: [call('buscar_gastos', {}), say('Até agora foram R$ 438,65 neste mês, em 4 gastos. O maior foi o mercado, R$ 312,45.')],
      user: 'quanto eu já gastei esse mês?',
    }],
  },
  {
    id: 'consulta-quanto-sobra',
    what: 'Quanto ainda pode gastar, no meio de um cumprimento: responde sem IA',
    turns: [{ expect: { ai: false, about: [FREE], writes: 0 }, user: 'oi, td bem? queria saber qnto ainda posso gastar' }],
  },
  {
    id: 'consulta-com-o-uber',
    what: 'Quanto gastou com uma coisa só',
    turns: [{ expect: { ai: false, amounts: [27.3], writes: 0 }, user: 'qto gastei de uber' }],
  },
  {
    id: 'consulta-renda',
    seed: () => alone(),
    what: 'Conta quanto ganha e quando recebe: o valor e o dia ficam guardados',
    turns: [{ expect: { ai: false, stored: { 'perfilFinanceiro/diaRecebimento': 5, 'perfilFinanceiro/rendaMensal': 2800 }, writes: 0 }, user: 'ganho 2.800 e recebo dia 5' }],
  },
  {
    id: 'sem-dado',
    seed: () => alone({ gastos: { '2026_8': SEPTEMBER } }),
    what: 'Sem a renda cadastrada, não inventa quanto dá para gastar: diz o que falta',
    turns: [{
      expect: { noMoneyOutside: [TOTAL, FOOD, 58.9, 312.45, 27.3, 40], writes: 0 },
      script: [call('consultar', { assunto: 'can_spend' }), say('Para te dizer isso eu preciso saber quanto você ganha e em que dia cai. Me conta?')],
      user: 'será que ainda dá pra gastar algo esse mês ou já era?',
    }],
  },
  {
    id: 'conta-exata',
    seed: () => alone({ perfilFinanceiro: INCOME }),
    what: 'Conta pedida pela pessoa: quem calcula é o servidor',
    turns: [{
      expect: { amounts: [675], tools: ['calcular'], writes: 0 },
      script: [call('panorama', {}), call('calcular', { expressao: '4500 * 15%' }), say('Dá R$ 675,00 por mês: 15% dos R$ 4.500,00 que você ganha.')],
      user: 'quanto é 15% do que eu ganho?',
    }],
  },
  {
    id: 'consulta-comparar-meses',
    seed: twoMonths,
    what: 'Compara dois meses com os dois totais exatos',
    turns: [{
      expect: { amounts: [TOTAL, AUGUST_TOTAL], tools: READ, writes: 0 },
      script: [
        call(['buscar_gastos', {}], ['buscar_gastos', { ate: '2026-08-31', de: '2026-08-01' }]),
        call('calcular', { expressao: '438,65 - 417,50' }),
        say('Setembro está em R$ 438,65 e agosto fechou em R$ 417,50: R$ 21,15 a mais, e o mês ainda não acabou.'),
      ],
      user: 'compara esse mês com o mês passado pra mim',
    }],
  },
  {
    id: 'consulta-dia-mais-caro',
    what: 'Em que dia gastou mais: acha o lançamento, com a data e o valor',
    turns: [{
      expect: { amounts: [312.45], says: { 'disse o dia 10': /(?<!\d)10(?!\d)/ }, tools: READ, writes: 0 },
      script: [call('buscar_gastos', { ordem: 'maiores' }), say('No dia 10: R$ 312,45 no mercado.')],
      user: 'qual dia eu mais gastei?',
    }],
  },
  {
    id: 'consulta-ontem',
    seed: () => month({ gastos: { '2026_8': { ...SEPTEMBER, g5: { cat: 'Alimentação', date: YESTERDAY, desc: 'padaria', value: 18.5 } } } }),
    what: '"Oq eu gastei ontem?": só o que é de ontem',
    turns: [{
      expect: { amounts: [18.5], tools: READ, writes: 0 },
      script: [call('buscar_gastos', { ate: YESTERDAY, de: YESTERDAY }), say('Só a padaria, R$ 18,50.')],
      user: 'oq eu gastei ontem?',
    }],
  },
  {
    id: 'consulta-o-que-e-amortizacao',
    seed: strangers,
    what: 'Termo de finanças: vai só a pergunta para o modelo barato, e a segunda vez sai da memória do servidor',
    turns: [
      {
        expect: { maxChars: 700, noMoneyOutside: [], writes: 0 },
        fast: [say('Amortização é a parte de cada parcela que diminui a dívida de verdade. O resto da parcela são os juros.')],
        user: 'o que é amortização?',
      },
      { expect: { ai: false, maxChars: 700 }, user: 'O que é amortização?', who: 'bia' },
    ],
  },
]);

module.exports = [...CORRECOES, ...CONTEXTO, ...PARCELAS, ...AMBIGUAS, ...CONSULTAS];
