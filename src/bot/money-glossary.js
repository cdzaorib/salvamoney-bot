'use strict';

// Explicações curtas, iguais para todo mundo e sem taxa do dia: quem quer números usa *simular investimento*.
const FGC = 'Se o banco quebrar, o FGC devolve até R$ 250 mil por pessoa em cada banco.';
const NO_FGC = 'O FGC não cobre.';
const TAX = 'O imposto de renda sai só do que rendeu: 22,5% em até 6 meses, e vai caindo até 15% depois de 2 anos.';
const NEXT = 'Para ver o que combina com você: *como investir*.';
const ONLY_AFTER = 'Só faz sentido com a reserva pronta, sem dívida cara e com dinheiro que você não vai usar por uns 5 anos.';

const TERMS = [
  {
    lines: [
      'É um empréstimo que você faz ao banco. Ele devolve o dinheiro com juros.',
      FGC,
      'Olhe duas coisas antes de escolher: quanto paga (100% do CDI ou mais) e quando dá para sacar.',
      TAX,
    ],
    names: 'cdbs?',
    title: 'CDB',
  },
  {
    lines: [
      'Você empresta dinheiro ao governo federal. É a aplicação de menor risco do país.',
      'Rende perto da taxa Selic e dá para sacar quando precisar. Por isso serve para a reserva de emergência.',
      TAX,
    ],
    names: 'tesouro selic|titulo selic',
    title: 'Tesouro Selic',
  },
  {
    lines: [
      'Paga a inflação e mais uma taxa fixa. Serve para planos longos, porque protege o seu poder de compra.',
      'Essa taxa só é garantida se você ficar até o vencimento. Se vender antes, pode receber menos do que colocou.',
      TAX,
    ],
    names: 'tesouro ipca\\+?|ipca\\+',
    title: 'Tesouro IPCA+',
  },
  {
    lines: [
      'A taxa é combinada no dia da compra e não muda até o vencimento.',
      'Se os juros do país subirem depois, você continua com a taxa antiga. Se caírem, sai ganhando.',
      'Se vender um título prefixado antes do vencimento, pode receber menos do que colocou.',
    ],
    names: '(?:tesouro |titulos? |cdb )?prefixados?',
    title: 'Prefixado',
  },
  {
    lines: [
      'É o programa do governo que vende títulos públicos pela internet. Você empresta dinheiro ao governo e recebe com juros.',
      '• *Selic*: para a reserva e para planos de até 1 ano.',
      '• *Prefixado*: a taxa é combinada na compra.',
      '• *IPCA+*: paga a inflação mais uma taxa, para planos longos.',
      'Os dois últimos podem dar prejuízo se você vender antes do vencimento.',
    ],
    names: 'tesouro(?: direto| nacional)?|titulos? publicos?',
    title: 'Tesouro Direto',
  },
  {
    lines: [
      'São empréstimos ao banco para o setor de imóveis (LCI) ou do agro (LCA).',
      'A vantagem é que hoje não pagam imposto de renda.',
      'O cuidado é o prazo: costumam ter um tempo mínimo para sacar.',
      FGC,
    ],
    names: 'lci|lca|lcis|lcas|lci e lca|lci ou lca|letras? de credito.{0,30}',
    title: 'LCI e LCA',
  },
  {
    lines: [
      'É a taxa que os bancos usam quando emprestam dinheiro entre si. Ela anda quase junto com a Selic.',
      '“100% do CDI” quer dizer que o dinheiro rende o mesmo que essa taxa, antes do imposto. Quem paga 80% rende menos; quem paga 110%, mais.',
    ],
    names: '(?:\\d{2,3}% d[eo] )?cdi',
    title: 'CDI',
  },
  {
    lines: [
      'É a taxa básica de juros do Brasil. O Banco Central decide o valor a cada mês e meio, mais ou menos.',
      'Quando ela sobe, Tesouro Selic e CDB rendem mais, e as dívidas ficam mais caras.',
      'Para fazer uma conta com a taxa de hoje: *simular investimento 500 por mês por 12 meses*.',
    ],
    names: '(?:taxa )?selic|taxa basica(?: de juros)?',
    title: 'Selic',
  },
  {
    lines: [
      'É um fundo que devolve o seu dinheiro se o banco quebrar: até R$ 250 mil por pessoa em cada banco, com um teto de R$ 1 milhão a cada 4 anos.',
      '• Cobre conta, poupança, CDB, LCI e LCA.',
      '• Não cobre ações, fundos nem cripto.',
      'O Tesouro Direto não precisa dele: quem garante é o governo.',
    ],
    names: 'fgc|fundo garantidor(?: de creditos?)?',
    title: 'FGC',
  },
  {
    lines: [
      'É simples e não paga imposto, mas costuma render menos que o Tesouro Selic e que um CDB de 100% do CDI.',
      'O rendimento só entra uma vez por mês, no dia em que você depositou. Quem saca antes perde o rendimento daquele mês.',
      FGC,
    ],
    names: 'poupanca',
    title: 'Poupança',
  },
  {
    lines: [
      'É o dinheiro para imprevistos: remédio, conserto, ficar sem trabalho.',
      'O comum é juntar de 3 a 6 meses dos seus gastos. Se a sua renda varia, fique mais perto de 6.',
      'Deixe onde o risco é baixo e dá para sacar no mesmo dia.',
      'Para eu calcular o seu valor: *como investir*.',
    ],
    names: 'reserva(?: de emergencia| financeira)?|fundo de emergencia',
    title: 'Reserva de emergência',
  },
  {
    lines: [
      'São aplicações em que você empresta dinheiro e sabe desde o começo como ele vai render: Tesouro Direto, CDB, LCI e LCA.',
      'O risco costuma ser bem menor que o das ações.',
    ],
    names: 'renda fixa',
    title: 'Renda fixa',
  },
  {
    lines: [
      'Uma ação é um pedacinho de uma empresa. Se a empresa vai bem, ele pode valer mais e pagar uma parte do lucro. Se vai mal, vale menos.',
      'O preço muda todo dia e dá para perder dinheiro.',
      ONLY_AFTER,
      'Eu não digo qual ação comprar.',
    ],
    names: 'ac(?:ao|oes)|bolsa(?: de valores)?|renda variavel|dividendos?',
    title: 'Ações',
  },
  {
    lines: [
      'É um fundo vendido na bolsa que compra muitas ações de uma vez, seguindo uma lista pronta.',
      'Assim, um valor pequeno já fica dividido entre várias empresas. O preço sobe e desce como o das ações.',
      ONLY_AFTER,
    ],
    names: 'etfs?',
    title: 'ETF',
  },
  {
    lines: [
      'Muita gente junta dinheiro para ter imóveis ou títulos de imóveis, e o fundo divide os aluguéis entre todos.',
      `A cota é comprada na bolsa e o preço sobe e desce. ${NO_FGC}`,
      ONLY_AFTER,
    ],
    names: 'fiis?|fundos? imobiliarios?',
    title: 'Fundo imobiliário (FII)',
  },
  {
    lines: [
      'Muita gente junta dinheiro e um gestor escolhe onde aplicar.',
      `Olhe a taxa de administração: ela sai do seu dinheiro todo ano, com lucro ou sem. ${NO_FGC}`,
    ],
    names: 'fundos?(?: de investimentos?)?',
    title: 'Fundo de investimento',
  },
  {
    lines: [
      'É uma aplicação de longo prazo, pensada para a aposentadoria.',
      '• *PGBL*: para quem faz a declaração completa do imposto de renda, porque uma parte do que você coloca pode ser descontada.',
      '• *VGBL*: para quem faz a simplificada ou não declara.',
      `Compare as taxas: um plano caro rende pouco. ${NO_FGC}`,
    ],
    names: 'previdencia(?: privada)?|pgbl|vgbl|pgbl e vgbl|pgbl ou vgbl',
    title: 'Previdência privada',
  },
  {
    lines: [
      'São moedas digitais, como o Bitcoin. O preço sobe e desce muito, e dá para perder quase tudo.',
      'Não têm FGC nem garantia do governo.',
      'Nunca use a reserva nem o dinheiro das contas. Desconfie de quem promete ganho certo: é um golpe comum.',
    ],
    names: 'cripto(?:s|moedas?|ativos?)?|bitcoins?|btc|ethereum',
    title: 'Criptomoedas',
  },
  {
    lines: [
      'É comprar e vender no mesmo dia para tentar ganhar com a variação do preço.',
      'O risco é muito alto, e a maioria das pessoas que tenta perde dinheiro. Eu não ajudo com esse tipo de operação.',
    ],
    names: 'day ?trade|trade|trader',
    title: 'Day trade',
  },
  {
    lines: [
      'É o juro que também rende juro. Com 1% ao mês, por exemplo, R$ 100 viram R$ 101, e no mês seguinte o 1% é sobre R$ 101.',
      'Quando você investe, isso trabalha a seu favor. Na dívida do cartão, trabalha contra.',
    ],
    names: 'juros? compostos?|juros? sobre juros?',
    title: 'Juros compostos',
  },
  {
    lines: [
      'É o aumento dos preços. O IPCA é o número oficial que mede isso no Brasil.',
      'Se o seu dinheiro rende menos que a inflação, ele compra menos com o passar do tempo.',
    ],
    names: 'inflacao|ipca',
    title: 'Inflação',
  },
  {
    lines: [
      'É a facilidade de transformar a aplicação em dinheiro na conta.',
      '“Liquidez diária” quer dizer que você pode sacar em qualquer dia. É o que a reserva de emergência precisa.',
    ],
    names: 'liquidez(?: diaria)?',
    title: 'Liquidez',
  },
  {
    lines: [
      'É o que acontece quando você paga menos que o total da fatura: o resto vira uma dívida com um dos juros mais altos do mercado.',
      'Se não der para pagar tudo, compare antes o parcelamento da fatura e um empréstimo com juros menores.',
    ],
    names: '(?:credito )?rotativo(?: do cartao)?|juros do cartao|pagamento minimo|minimo da fatura',
    title: 'Rotativo do cartão',
  },
  {
    lines: ['É o limite que o banco libera quando a conta fica negativa. Os juros são altos: use só em emergência e por poucos dias.'],
    names: 'cheque especial|lis',
    title: 'Cheque especial',
  },
  {
    lines: [
      'É o custo total de um empréstimo: juros, taxas e seguros juntos.',
      'Compare empréstimos sempre pelo CET. Juros baixos com muitas taxas podem sair mais caro.',
    ],
    names: 'cet|custo efetivo total',
    title: 'CET',
  },
  {
    lines: [
      'É um jeito simples de dividir o que você ganha:',
      '• 50% para o essencial: casa, comida, transporte e saúde.',
      '• 30% para o que você quer: lazer, roupas, delivery.',
      '• 20% para guardar e pagar dívidas.',
      'É só um ponto de partida. Se 20% for muito agora, comece com menos e aumente aos poucos.',
    ],
    names: '(?:(?:regra|metodo) (?:d[eo]s? )?)?50[ /-]*30[ /-]*20',
    next: 'Para fazer com os seus números: *montar orçamento*.',
    title: 'Regra 50-30-20',
  },
];

const PAIRS = [
  {
    lines: [
      'Os dois têm risco baixo e rendem parecido.',
      '• *Tesouro Selic*: quem garante é o governo, e dá para sacar quando precisar. Bom para a reserva.',
      '• *CDB*: quem garante é o FGC, até R$ 250 mil por banco. Pode render um pouco mais se pagar acima de 100% do CDI.',
      'Compare o prazo: muito CDB que paga mais prende o dinheiro até o vencimento.',
    ],
    terms: ['CDB', 'Tesouro Selic', 'Tesouro Direto'],
    title: 'CDB ou Tesouro?',
  },
  {
    lines: [
      'Desconte o imposto antes de comparar: o CDB paga imposto de renda, a LCI e a LCA hoje não.',
      '• Uma LCI de 90% do CDI rende mais que um CDB de 100% em prazos curtos, por causa do imposto.',
      '• O CDB costuma ser mais fácil de sacar. LCI e LCA têm um tempo mínimo.',
      FGC,
    ],
    terms: ['CDB', 'LCI e LCA'],
    title: 'CDB ou LCI?',
  },
];

const LEAVE_DEBT = '(?:sair d[aeo]s? (?:dividas?|rotativo|cheque especial)|(?:pagar|quitar|negociar|renegociar|resolver)(?: as?| minhas?)? dividas?|limpar (?:o )?(?:meu )?nome)';
const INVOICE = '(?:(?:as?|os?|minhas?|meu|d[aeo]) )*(?:faturas?|cartao)(?: (?:de credito|toda|tudo|inteir[ao]|total|completa|(?:d?esse|d?este|do) mes|do cartao))*(?: de (?:r\\$ ?)?\\d[\\d.,]*(?: reais)?)?(?: (?:toda|tudo|inteir[ao]))?';
const IN_PARTS = 'em \\d{1,2} ?(?:x|vezes|parcelas)';
const SHOULD = '(?:(?:eu )?(?:devo|posso|da para|quero|queria|vou|preciso|consigo|como|e (?:bom|ruim|melhor)|vale a pena|compensa)(?: posso| faco para)? )?';
const CHOICES = [
  {
    lines: [
      'Pagar só o mínimo costuma ser a saída mais cara: o resto vira uma dívida com um dos juros mais altos do mercado.',
      '1. Pague o máximo que der, mesmo que não seja tudo.',
      '2. Peça ao banco o *custo total* de parcelar a fatura e compare com um empréstimo pessoal ou consignado.',
      '3. Se tem dinheiro guardado, usar uma parte quase sempre sai mais barato do que pagar esses juros.',
      '4. Pare de usar esse cartão até terminar de pagar.',
    ],
    next: 'Com o valor que o banco cobrar no total, eu digo se as parcelas cabem: *simular compra 1100 em 3x*.\nPara ver por onde começar: *como sair das dívidas*.',
    pattern: new RegExp(`^(?:${SHOULD}(?:parcelar|financiar) ${INVOICE}(?: ${IN_PARTS})?|${SHOULD}pagar ${INVOICE} ${IN_PARTS}|${SHOULD}pagar (?:so |apenas )*(?:o )?(?:valor )?minimo(?: ${INVOICE})?` +
      `|(?:eu )?nao (?:consigo|consegui|vou conseguir|vou poder|posso|tenho como|tenho dinheiro|da|vai dar)(?: para)? pagar ${INVOICE})(?: (?:e (?:bom|ruim)|compensa|vale a pena|tem juros|e agora|o que (?:eu )?faco|o que fazer))*$`),
    title: 'Quando a fatura não cabe no mês',
  },
  {
    lines: [
      '• *Tem desconto à vista* e o dinheiro não vai fazer falta: pague à vista.',
      '• *Sem juros e sem desconto*: parcelar não sai mais caro, mas prende uma parte dos próximos salários.',
      '• *Com juros*: evite. Você paga mais pelo mesmo produto.',
      'Para ver se as parcelas cabem: *simular compra 1200 em 6x*.',
    ],
    next: '',
    pattern: /^(?:(?:o que )?(?:e |vale )?(?:melhor|mais a pena|a pena) ?)?(?:comprar |pagar )?(?:(?:a vista|avista) ou (?:parcelad[oa]|parcelar|a prazo|em parcelas|no cartao)|(?:parcelar|parcelad[oa]|a prazo) ou (?:pagar |comprar )?(?:a vista|avista))$/,
    title: 'Parcelar ou pagar à vista?',
  },
  {
    lines: [
      'Dívida cara vem primeiro. Cartão atrasado e cheque especial cobram muito mais do que qualquer aplicação segura rende.',
      'Guarde só um valor pequeno para imprevistos, para não precisar do cartão de novo.',
      'Dívida com juros baixos, como a da casa, pode andar junto com os investimentos.',
    ],
    next: 'Para eu ver o seu caso: *como investir*.',
    pattern: /^(?:(?:o que )?(?:e |vale )?(?:melhor|mais a pena|a pena) ?)?(?:(?:pagar|quitar)(?: as?| minhas?)? dividas? ou (?:investir|guardar(?: dinheiro)?|juntar)|(?:investir|guardar(?: dinheiro)?|juntar) ou (?:pagar|quitar)(?: as?| minhas?)? dividas?)$/,
    title: 'Quitar a dívida ou investir?',
  },
  {
    lines: [
      '1. Liste tudo o que você deve, com os juros de cada uma.',
      '2. Pare de usar o cartão que está atrasado.',
      '3. Pague primeiro a de juros mais altos e o mínimo das outras.',
      '4. Negocie: peça desconto ou troque por um empréstimo de juros menores.',
      '5. Não pague ninguém que promete “limpar o nome” antes de resolver.',
    ],
    next: 'Para eu montar a ordem com você: *como investir*. Para achar uma folga no mês: *onde posso economizar?*',
    pattern: new RegExp(`^(?:(?:como (?:posso |faco para |consigo )?|(?:quero|queria|preciso|vou|gostaria de) |(?:me )?(?:ajuda|ajude) (?:a )?)${LEAVE_DEBT}|(?:me )?(?:ajuda|ajude) com (?:as |minhas? )?dividas?|(?:estou|fiquei) (?:muito )?(?:endividad[oa]|atolad[oa] em dividas?|com (?:o )?nome sujo))(?: (?:e )?(?:agora|o que (?:faco|fazer)|como (?:faco|fazer)|me ajuda))?$`),
    title: 'Como sair das dívidas',
  },
];

const DEAL = '(?:comprar?|compro|vender?|vendo|investir em|invisto em|aplicar em|aplico em|entrar em|colocar dinheiro em|colocar em)';
const ARTICLE = '(?:(?:um|uma|uns|umas|o|a|os|as|no|na|em|de|do|da|dos|das|ter|fazer|sobre|usar|entrar no|cair no) )*';
const QUESTION = [
  new RegExp(`^(?:(?:me )?(?:explica|explique|fala|fale|ensina|ensine)(?: (?:melhor|mais))? )?(?:o )?(?:que (?:e|sao|seria|significa|quer dizer)|como funciona(?:m)?|significado(?: de)?|(?:qual|quais) (?:e |sao )?(?:o |a |os )?(?:risco|rendimento|vantage(?:m|ns))|quanto rende(?:m)?|(?:e|sao) (?:bom|boa|segur[oa]|confiavel|arriscad[oa])|vale a pena(?: investir)?) (?:${DEAL} )?${ARTICLE}(.+)$`),
  new RegExp(`^(?:me )?(?:explica|explique|fala|fale|ensina|ensine)(?: (?:melhor|mais))? ${ARTICLE}(.+)$`),
  new RegExp(`^sobre ${ARTICLE}(.+)$`),
  // "Qual o melhor CDB?" e "devo comprar bitcoin?": o bot explica o que olhar, mas não escolhe por ninguém.
  /^(?:qual|quais)(?: e| sao)?(?: o| os| a| as)? melhor(?:es)? (.+?)(?: para (?:investir|comprar|mim))?(?: hoje| agora| do momento)?$/,
  new RegExp(`^(?:(?:devo|posso|compensa|e bom|e hora de|e uma boa|quero|queria|vou|como|onde|quando|vale a pena) )?${DEAL} ${ARTICLE}(?!day ?trade)(\\D+?)(?: d[aeo] \\D{2,30})?(?: agora| hoje)?$`),
  /^(?:o |a |os |as )?(.+?) (?:(?:e|sao) (?:bom|boa|bons|boas|segur[oa]s?|confiavel|arriscad[oa]s?|o que)|vale a pena|rendem? (?:quanto|bem|pouco|mais)|tem (?:risco|imposto|garantia)|paga imposto|como funciona)$/,
];
const COMPARISON = [
  /^(?:(?:qual|quais|me explica|explica)(?: e| sao)?(?: a| as)? )?diferencas? (?:entre|d[eoa]) (?:o |a )?(.+?) (?:e|para|pro) (?:o |a )?(.+)$/,
  /^(?:(?:o que|qual)(?: e)?(?: o| a)? (?:melhor|rende mais)|(?:e |vale )?(?:melhor|mais a pena)|invisto em|e melhor investir em)? ?(?:o |a )?(.+?) (?:ou|x|vs|versus) (?:o |a )?(.+)$/,
];
// Uma palavra só, sem pergunta: apenas o que não costuma ser nome de gasto.
const ALONE = /^(?:cdb|lc[ia]|cdi|selic|fgc|etf|fiis?|ipca|tesouro (?:selic|direto|ipca\+?)|renda (?:fixa|variavel)|reserva de emergencia|juros compostos|(?:(?:regra|metodo) (?:d[eo]s? )?)?50[ /-]*30[ /-]*20)$/;
// "É seguro investir no Nubank?": o que protege o dinheiro no banco é o FGC.
const BANK_SAFETY = /^(?:e|sera|esta) (?:seguro|confiavel|arriscado) (?:investir|aplicar|guardar|deixar|colocar)(?: (?:o |meu |o meu )?(?:dinheiro|salario))? (?:no|na|em|nesse|nessa) (?!.*\b(?:acoes|bolsa|cripto\w*|bitcoin|tesouro)\b).{2,30}$/;

const termNamed = (name) => TERMS.find(({ names }) => new RegExp(`^(?:${names})$`).test(String(name || '').trim()));
const text = ({ lines, next = NEXT, title }) => [`📚 *${title}*`, ...lines, ...(next ? ['', next] : [])].join('\n');

function compare(first, second) {
  if (first === second) {
    return text(first);
  }

  const pair = PAIRS.find(({ terms }) => terms.includes(first.title) && terms.includes(second.title));

  return text(pair || {
    lines: [first, second].map(({ lines, title }) => `*${title}*: ${lines.slice(0, 2).join(' ').replace(/^É /, 'é ')}`),
    title: `${first.title} e ${second.title}`,
  });
}

// `question` já vem sem gíria e sem acento. Devolve null quando a pergunta não é sobre um desses termos.
// Com `alone: false`, "reserva de emergência" sozinha não vale: pode ser a resposta de outra pergunta.
function glossaryReply(question, { alone = true } = {}) {
  const choice = CHOICES.find(({ pattern }) => pattern.test(question));

  if (choice) {
    return text(choice);
  }

  const terms = COMPARISON.map((pattern) => question.match(pattern)).filter(Boolean)
    .map((match) => [termNamed(match[1]), termNamed(match[2])]).find(([first, second]) => first && second);

  if (terms) {
    return compare(...terms);
  }

  const term = (alone && ALONE.test(question)) || BANK_SAFETY.test(question)
    ? termNamed(BANK_SAFETY.test(question) ? 'fgc' : question)
    : QUESTION.map((pattern) => termNamed(question.match(pattern)?.[1])).find(Boolean);

  return term ? text({ ...term, next: term.next || (term.lines.some((line) => /\*(?:como investir|simular)/.test(line)) ? '' : NEXT) }) : null;
}

module.exports = { TERMS, glossaryReply };
