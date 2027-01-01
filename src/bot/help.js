'use strict';

const { normalizedCommand } = require('./finance-utils');

// Cada assunto da ajuda: como a pessoa costuma chamar, o que ela pergunta e os comandos.
// `[funcao, ...]` só aparece com a função ligada; `['!funcao', ...]`, só com ela desligada.
const TOPICS = [
  {
    ask: '(?!.*categoria)(?:registr|anot|lanc|adicion|coloc|cadastr|marc|apag|exclu|remov|delet|corrig|corrij|mud|edit)\\w* (?:.{1,20} )?(?:gastos?|compras?|valor(?:es)?|lancamentos?)',
    lines: [
      'gastei 30 no mercado',
      'mercado 50, uber 20 e farmácia 35',
      'recebi 3000 e paguei 900 de aluguel',
      'gastei 120 em 3x no cartão',
      'comprei um tênis de 300 em 3x',
      'minhas parcelas',
      'hoje · lista · resumo do mês',
      'quanto gastei com delivery esse mês?',
      ['insights', 'raio-x · detalhar alimentação · comparar meses · onde mais compro'],
      'maior gasto do mês · minha média de gastos',
      'errei, foi 35 · mudar uber para 30',
      'desfazer · apagar último · apagar mercado',
      'não comprei o tênis · não paguei a luz',
    ],
    name: 'gastos',
    names: 'gastos?|compras?|parcelas?|parcelamentos?|lancamentos?',
    title: '📝 *Gastos*',
  },
  {
    ask: '(?:registr|anot|lanc|adicion|coloc|cadastr|mud|defin|inform)\\w* (?:.{1,20} )?(?:salario|renda|orcamento|saldo)',
    lines: [
      'recebo 3000 todo dia 5',
      'quanto posso gastar?',
      'posso gastar 300?',
      'meu saldo é 1000',
      'onde posso economizar?',
      'estou gastando muito com delivery?',
      'montar orçamento · definir orçamento 2000',
      'simular compra 1200 em 6x gastos 1800',
      'salário líquido 2026 3000',
    ],
    name: 'salário',
    names: 'salarios?|renda|orcamento|saldo|mes',
    title: '💰 *Salário e quanto dá para gastar*',
  },
  {
    ask: '(?:registr|anot|lanc|adicion|coloc|cadastr|cri|acompanh)\\w* (?:.{1,20} )?(?:contas? fixas?|(?:gastos? )?fixos?|despesas? (?:fixas?|anua(?:l|is))|assinaturas?|mensalidades?|boletos?|contas? de .{2,15})',
    lines: [
      'contas a pagar',
      'boleto 300 dia 28 (separo o dinheiro até você pagar)',
      'aluguel 1200 todo dia 10 · mudar aluguel para 1300',
      'minhas contas: luz 150, internet 99 e academia 90',
      'listar fixos · apagar fixo internet · apagar conta boleto',
      'minhas assinaturas',
      'despesa anual IPVA 1800 em janeiro',
      'despesas anuais',
      'quanto eu devo?',
    ],
    name: 'contas',
    // "Contas", no plural, são as contas a pagar. "Conta", no singular, é a conta da pessoa aqui.
    names: 'contas|contas? fixas?|contas? a pagar|fixos?|gastos fixos|boletos?|assinaturas?|mensalidades?|despesas anuais|dividas?',
    title: '🧾 *Contas e assinaturas*',
  },
  {
    ask: '(?:registr|adicion|coloc|cadastr|inform|cri|import|envi|mand|v)\\w* (?:.{1,20} )?(?:cart(?:ao|oes)|faturas?)',
    lines: [
      'meu cartão vence dia 12',
      'gastei 50 no mercado no cartão',
      'minha fatura · minha fatura está em 800',
      'mande aqui o arquivo CSV ou OFX da fatura ou do extrato, sem legenda: eu mostro a prévia antes de lançar',
      ['cards', 'adicionar cartão Nubank fecha dia 3 vence dia 10'],
      ['cards', 'meus cartões'],
      ['cards', 'minha fatura Nubank fechou hoje'],
    ],
    name: 'cartão',
    names: 'cart(?:ao|oes)|faturas?|credito',
    title: '💳 *Cartão*',
  },
  {
    ask: '(?:cri|faz|faco|defin|mud|adicion|cadastr|apag)\\w* (?:.{1,20} )?metas?(?: .*)?',
    lines: [
      'quanto devo guardar?',
      'guardar 500 por mês · minha meta',
      'guardei 300 · quanto já guardei?',
      'minha reserva de emergência',
      'criar meta viagem 5000 até dezembro',
      'minhas metas',
      ['sharedGoals', 'convidar Carlos para a meta viagem'],
      'simular economia gastos 2000',
      'definir faixas de economia 10 17 33',
    ],
    name: 'guardar',
    names: 'guardar(?: dinheiro)?|economizar|economias?|poupar|metas?(?: de casal)?|reserva',
    title: '🐷 *Guardar e metas*',
  },
  {
    lines: [
      'como investir',
      'tenho 1000 para investir',
      'simular investimento 500 por mês por 12 meses',
      'qual é o meu perfil de investidor? · sou conservador · sou moderado · sou arrojado',
      'o que é CDB? · taxa selic hoje',
      ['education', 'temas · próxima aula · dica do dia · por que investir?'],
      'acompanhar PETR4 · minha lista de ações',
      ['investmentResearch', 'pesquisar investimentos'],
      ['investmentResearch', 'ativar pesquisa externa'],
      ['advisor', 'orientação financeira'],
      ['advisor', 'despesas essenciais 2200'],
      ['advisor', 'dívida cartão 2000 juros 12% ao mês'],
    ],
    name: 'investir',
    names: 'investir',
    title: '📈 *Investir*',
  },
  {
    ask: '(?:conect|lig|sincroniz|vincul|import|pux|concili|integr)\\w* (?:.{1,20} )?(?:bancos?|contas?(?: do banco)?|extratos?|open finance|pluggy|nubank|itau|bradesco|santander|inter|caixa)',
    lines: [
      ['bankLink', 'conectar banco · meus bancos · desconectar banco'],
      ['bankLink', 'saldo bancário · extrato bancário'],
      'sem conectar: mande aqui o arquivo CSV ou OFX do extrato',
      'conciliar banco',
      'gastos do banco',
      'revisar duplicadas',
      'desfazer conciliação · desfazer revisão',
      'ativar conciliação (lança sozinho o que o banco mostrar)',
    ],
    name: 'banco',
    names: 'bancos?|conciliacao|conciliar|pluggy|open finance|duplicadas?|duplicatas?',
    title: '🏦 *Banco e compras repetidas*',
  },
  {
    ask: '(?:mud|troc|corrig|corrij|alter|cri|organiz|adicion|apag)\\w* (?:.{1,20} )?categorias?(?: .*)?',
    lines: [
      'mover uber para Trabalho',
      'organizar categorias',
      'minhas regras · esquecer regra 1',
      'adicionar categoria Pets com ração, veterinário, petshop',
      'minhas categorias',
    ],
    name: 'categorias',
    names: 'categorias?|regras?',
    title: '🗂️ *Categorias*',
  },
  {
    // "Como adiciono um amigo?" não entra aqui: quem responde é a conversa de amigos, que já pergunta quem é.
    ask: '(?:divid|rach|cobr)\\w* .*',
    // Na ordem em que se usa: primeiro a pessoa vira amiga, depois a conta é dividida, e por fim paga.
    lines: [
      ['friends', 'meu PIN de amizade (para passar a quem quer te adicionar)'],
      ['friends', 'adicionar amigo SM-7K4P9X (o PIN da pessoa) ou adicionar amigo 11 98888-7777 (o WhatsApp dela, com DDD)'],
      ['friends', 'meus amigos · convites recebidos · convites enviados · perfil do Carlos'],
      ['splits', 'dividir 150 com Carlos · dividir 200 por 4 com Carlos'],
      ['splits', 'a conta deu 300 e Carlos deve metade'],
      ['splits', 'cobrar 80 do Carlos pelo almoço · cobrar novamente Carlos'],
      ['!splits', 'cobrar 80 do código 123456 pelo almoço'],
      ['splits', 'dividir 1500 de aluguel com Carlos todo mês dia 10 · divisões mensais'],
      ['splits', 'pendências (tudo o que espera você, de qualquer assunto) · cobranças · balanço'],
      ['splits', 'quem me deve? · quanto eu devo pro Carlos? · contas que dividi · histórico de pagamentos'],
      ['splits', 'aceitar cobrança 1 · contestar cobrança 1 · paguei 30 pro Carlos · recebi 30 do Carlos'],
      ['splits', 'parcelar a dívida com o Carlos em 3 vezes · juntar as contas com o Carlos (vira um pagamento só)'],
      ['splits', 'me lembra 2 dias antes · parar de lembrar'],
      ['!splits', 'cobranças recebidas · aceitar cobrança 1 · recebi cobrança 1'],
      ['friends', 'renomear Carlos para Carlos trabalho · remover amigo Carlos · bloquear Carlos · pessoas bloqueadas'],
    ],
    name: 'amigos',
    names: 'amig[oa]s?|dividir|divis(?:ao|oes)|cobrancas?|cobrar',
    title: '🤝 *Amigos, dividir e cobrar*',
  },
  {
    ask: '(?:cri|coloc|ativ|desativ|receb|par|configur)\\w* (?:.{1,20} )?(?:alertas?|avisos?|fechamentos?|relatorios?|lembretes?|mensage(?:m|ns))(?: .*)?',
    lines: [
      'fechamento semanal',
      'ativar fechamento semanal · desativar fechamento semanal',
      'configurar fechamento semanal sexta 19h',
      'resumo da semana',
      'me avise quando eu gastar mais de 300 com mercado',
      'meus alertas',
      'ativar avisos · desativar avisos',
    ],
    name: 'avisos',
    names: 'avisos?|alertas?|limites?|fechamento(?: semanal)?|relatorios?|resumos?|lembretes?',
    title: '🔔 *Avisos e fechamento da semana*',
  },
  {
    ask: '(?:(?:cri|faz|faco|abr|entr|sai|troc|apag|exclu)\\w* (?:.{1,10} )?conta|(?:apag|exclu|export)\\w* (?:.{1,10} )?dados)',
    lines: [
      'criar conta · entrar · sair da conta',
      'meu perfil · meu código (para entrar no site)',
      'como você fala comigo? · fala mais formal · fala como amigo · sem emoji',
      'meu perfil financeiro',
      ['webPanel', 'painel (abre no navegador)'],
      ['personalization', 'minhas dicas · minhas preferências'],
      ['personalization', 'me chame de Cris · sou iniciante · meu foco é sair das dívidas'],
      ['personalities', 'personalidades · mudar personalidade para professor'],
      ['privacy', 'meus dados · exportar meus dados · apagar meus dados'],
      ['appApi', 'meus aparelhos · desconectar aparelho 1 · desconectar todos os aparelhos'],
      ['publicApi', 'chaves de acesso · revogar chave 1 · revogar todas as chaves'],
      ['conversationalAi', 'ativar IA · desativar IA'],
      ['conversationalAi', 'minha memória · apagar memória · desligar memória · limpar conversa'],
    ],
    name: 'conta',
    names: '(?:minha )?conta(?: do salvamoney)?|perfil|cadastro|tag|codigo|login|ia|inteligencia artificial|privacidade|meus dados|personalidades?|painel|criar conta|entrar|tom|jeito de falar|lembrancas?|aplicativo|app',
    title: '👤 *Sua conta*',
  },
];

const HELP = /^(?:ajuda|help|menu|comandos|start|\/start)$/;
const HELLO = /^(?:oi|ola)$/;
// "me ajude a economizar" é um pedido, não um assunto da ajuda.
const TOPIC = /^(?:(?:me )?ajud[ae]|help) (?:(?:com|sobre|de|em|n[oa]) (?:[oa]s? |meus? |minhas? )?)?(.+)$/;
const HOW = '^como (?:e que )?(?:(?:se )?(?:faco|fazer|faz) (?:para )?|posso |consigo |devo |da para )?(?:eu )?';
const ABOUT_BOT = [
  /^(?:o que|que|quais coisas) (?:e que )?(?:voce )?(?:faz|sabe(?: fazer)?|consegue(?: fazer)?|pode fazer)(?: por mim| para mim)?$/,
  /^como (?:e que )?(?:voce )?(?:funciona|pode (?:me )?ajudar|(?:me )?ajuda|trabalha)$/,
  /^como (?:isso |isto |o salvamoney |o bot )?(?:funciona|uso|usa|usar|se usa)(?: (?:isso|isto|voce|o salvamoney|o bot))?$/,
  /^o que (?:posso|da para|consigo) (?:fazer|pedir|perguntar|falar|mandar)(?: aqui| com voce| para voce)?$/,
  /^(?:quais (?:sao )?)?(?:os |seus |todos os )*comandos$|^(?:lista de|ver) comandos$/,
  /^(?:me )?ajuda(?: ai| aqui)?$|^(?:preciso de|quero|pode me) ajudar?$|^socorro$/,
  /^nao sei (?:usar|mexer|o que fazer|por onde comecar|como usar)(?: .{1,20})?$|^por onde (?:comeco|comecar)$/,
  /^quem e voce$|^para que (?:voce |isso )?serve$|^o que e (?:isso|isto|o salvamoney)$/,
];

const topicNamed = (name) => TOPICS.find(({ names }) => new RegExp(`^(?:${names})$`).test(name));

// "como faço para registrar um gasto" vira "ajuda gastos"; "o que você faz" vira "ajuda".
function topicOf(question) {
  if (ABOUT_BOT.some((pattern) => pattern.test(question))) {
    return 'ajuda';
  }

  const topic = TOPICS.find(({ ask }) => ask && new RegExp(`${HOW}(?:${ask})$`).test(question));

  return topic ? `ajuda ${topic.name}` : null;
}

function enabled(line, active) {
  if (!Array.isArray(line)) {
    return [line];
  }

  const [flag, text] = line;

  return (flag.startsWith('!') ? !active[flag.slice(1)] : active[flag]) ? [text] : [];
}

function topicText({ lines, title }, active) {
  return [
    title,
    '',
    ...lines.flatMap((line) => enabled(line, active)).map((line) => `• ${line}`),
    '',
    'Pode escrever do seu jeito. Outros assuntos: *ajuda*',
  ].join('\n');
}

const EXAMPLES = [
  'recebo 3000 todo dia 5', 'gastei 30 no mercado', 'quanto posso gastar?', 'quanto devo guardar?', 'como investir', 'fechamento semanal',
];

function mainText({ greeting, hasAccount, name, seeMore }) {
  return [
    // Quem já tem conta não precisa de apresentação: recebe direto o que dá para pedir.
    greeting && hasAccount ? `Oi${name ? `, ${name}` : ''}! 👋 O que você quer ver?` : hasAccount ? 'Claro! 💰 Eu anoto seus gastos, mostro quanto ainda dá para gastar e ajudo você a guardar e investir.' : 'Olá, eu sou o SalvaMoney 💰',
    ...(hasAccount ? [] : ['Anoto seus gastos, mostro quanto ainda dá para gastar e ajudo você a guardar e investir.']),
    '',
    ...(hasAccount ? [] : [
      'Para começar, envie *criar conta*. Leva uns segundos e não tem senha: ela fica ligada a este WhatsApp.',
      'Já tem conta neste número? Envie *entrar*.',
      '',
      'Depois é só escrever do seu jeito:',
    ]),
    ...(hasAccount ? ['Escreva do seu jeito. Exemplos:'] : []),
    ...EXAMPLES.map((line) => `• ${line}`),
    '',
    `Para ver mais, envie *ajuda* e o assunto: ${TOPICS.map(({ name }) => name).join(', ')}.`,
    'Exemplo: *ajuda gastos*',
    ...(seeMore ? ['', seeMore] : []),
  ].join('\n');
}

// Ajuda curta, com um assunto por vez. `features` diz o que está ligado neste servidor.
function createHelp({ features = {}, seeMore = () => '' }) {
  const active = {
    ...features,
    privacy: Object.values(features).some(Boolean),
  };

  return function helpReply(text, { hasAccount = false, name = '' } = {}) {
    const command = normalizedCommand(text);
    const greeting = HELLO.test(command);

    if (greeting || HELP.test(command)) {
      return mainText({ greeting, hasAccount, name, seeMore: seeMore({ hasAccount }) });
    }

    const topic = topicNamed(command.match(TOPIC)?.[1]);

    return topic ? topicText(topic, active) : null;
  };
}

module.exports = { TOPICS, createHelp, topicOf };
