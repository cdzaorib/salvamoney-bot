'use strict';

const { plainWords } = require('./everyday-phrases');

// Desabafos e pedidos abertos sobre dinheiro: "tô sem grana", "tô preocupado com as contas",
// "quero me organizar", "tenho medo de investir". A resposta acolhe e já mostra os números da
// pessoa, rodando um pedido que existe. Nada é calculado nem gravado aqui.
const AM = '(?:estou|ando|fiquei|vivo|continuo|sigo)';
const VERY = '(?:(?:muito|bem|super|meio|bastante|tao|totalmente|completamente) )?';
const WHEN = '(?: (?:hoje|agora|de novo|ultimamente|(?:n?ess|n?est)e mes|(?:n?ess|n?est)a semana))?';
const MINE = '(?:(?:o|a|os|as|meu|minha|meus|minhas) )?';
const MONEY_MATTERS = '(?:dinheiro|grana|financas|vida financeira|contas|dividas|gastos|boletos|cartao|fatura|orcamento|bolso)';

const TOPICS = [
  {
    // Sem dinheiro agora: mostra quanto ainda dá para usar até o próximo salário.
    command: 'quanto posso gastar?',
    lead: {
      formal: 'Entendo, é uma fase difícil. Vamos ver quanto ainda está disponível:',
      leve: 'Putz, sei como é. 😕 Bora ver junto quanto ainda dá pra usar:',
      neutro: 'Poxa, sei como é. 😕 Vamos olhar juntos quanto ainda dá para usar:',
    },
    patterns: [
      `${AM} ${VERY}(?:sem (?:dinheiro|grana|um real|um tostao|um centavo)|lis[oa]|dur[oa]|quebrad[oa]|zerad[oa]|falid[oa]|apertad[oa]|no aperto|no sufoco|na pior)(?: (?:de dinheiro|de grana|financeiramente))?${WHEN}`,
      `${AM} ${VERY}(?:mal|pessim[oa]|ruim) (?:de (?:dinheiro|grana|financas)|financeiramente|(?:d|n)as financas)${WHEN}`,
      `(?:nao tenho|fiquei sem)(?: mais)? (?:dinheiro|grana|um real|um tostao|um centavo)(?: nenhum| nenhuma| algum)?${WHEN}`,
      `(?:acabou|acabou se|foi embora)(?: todo| toda)? (?:o |a )?(?:meu|minha) (?:dinheiro|salario|grana)${WHEN}`,
      `(?:o |a )?(?:meu|minha) (?:dinheiro|salario|grana) (?:acabou|foi embora|evaporou|sumiu)${WHEN}`,
      `(?:a )?(?:grana|situacao) esta (?:curta|apertada|dificil|feia|complicada)${WHEN}`,
    ],
  },
  {
    // Preocupação: o retrato da semana mostra o que está livre e o que precisa de atenção.
    command: 'fechamento semanal',
    lead: {
      formal: 'Entendo a preocupação. O primeiro passo é ver a situação como ela está:',
      leve: 'Calma, a gente resolve isso junto. 🙂 Primeiro, olha como você tá:',
      neutro: 'Calma, a gente resolve isso junto. 🙂 Primeiro, um retrato de como você está:',
    },
    patterns: [
      `${AM} ${VERY}(?:preocupad[oa]|ansios[oa]|estressad[oa]|desesperad[oa]|angustiad[oa]|aflit[oa]|perdid[oa]|com medo|sem dormir)(?: (?:com|por causa d[aeo]s?|sobre|n[ao]s?|d[aeo]s?)) ${MINE}${MONEY_MATTERS}${WHEN}`,
      `${MINE}(?:contas|financas|dividas|vida financeira) (?:estao|esta|viraram|virou) (?:uma bagunca|um caos|fora de controle|descontroladas?|uma zona)`,
      `${MINE}(?:contas|dividas|boletos) (?:estao|esta) me (?:matando|sufocando|afogando|enlouquecendo)`,
    ],
  },
  {
    // Quer se organizar: o plano financeiro pergunta o que falta e monta o passo a passo.
    command: 'orientação financeira',
    lead: {
      formal: 'Com prazer. Vamos montar um plano juntos:',
      leve: 'Claro, tô aqui pra isso. 😊 Bora montar um plano:',
      neutro: 'Claro, é para isso que eu estou aqui. 😊 Vamos montar um plano juntos:',
    },
    needs: 'advisor',
    patterns: [
      `(?:(?:me )?(?:ajuda|ajude|ajudar)(?: a)? |(?:quero|queria|preciso|gostaria de|tenho que|como(?: posso| faco para| fazer para)?) )(?:me )?(?:organizar|arrumar|planejar|colocar em ordem|botar em ordem|por em ordem|cuidar(?: melhor)? d[aeo]s?)(?: melhor)?(?: ${MINE}${MONEY_MATTERS})?(?: financeiramente)?`,
    ],
    // Sem o plano financeiro ligado, os três passos cabem em uma mensagem.
    reply: {
      formal: [
        'Com prazer. Podemos organizar em três passos:',
        '1. Informe quanto você recebe: _recebo 3000 todo dia 5_',
        '2. Conte os gastos conforme acontecerem: _gastei 30 no mercado_',
        '3. Defina quanto guardar por mês: *quanto devo guardar?*',
        'Com isso eu mostro quanto ainda pode ser gasto e onde é possível cortar.',
      ],
      leve: [
        'Claro, tô aqui pra isso. 😊 A gente organiza em três passos:',
        '1. Me conta quanto você ganha: _recebo 3000 todo dia 5_',
        '2. Vai me contando os gastos, do seu jeito: _gastei 30 no mercado_',
        '3. Escolhe quanto guardar por mês: *quanto devo guardar?*',
        'Com isso eu já mostro quanto dá pra gastar e onde dá pra cortar.',
      ],
      neutro: [
        'Claro, é para isso que eu estou aqui. 😊 A gente organiza em três passos:',
        '1. Me conte quanto você ganha: _recebo 3000 todo dia 5_',
        '2. Vá me contando os gastos, do seu jeito: _gastei 30 no mercado_',
        '3. Escolha quanto guardar por mês: *quanto devo guardar?*',
        'Com isso eu já mostro quanto dá para gastar e onde dá para cortar.',
      ],
    },
  },
  {
    // Perdeu a renda: a conta pelo salário deixou de valer, então a resposta pede o que a pessoa tem hoje.
    patterns: [
      '(?:fui|acabei de ser|acabaram de me) (?:demitid[oa]|mandad[oa] embora|dispensad[oa]|desligad[oa]|demitir|mandar embora)(?: .{1,25})?',
      'perdi (?:o |meu )?(?:emprego|trabalho|servico)(?: .{1,25})?',
      `${AM} ${VERY}(?:desempregad[oa]|sem (?:emprego|trabalho|servico|renda|salario))(?: .{1,25})?`,
      '(?:me )?(?:demitiram|mandaram embora)(?: .{1,25})?',
    ],
    reply: {
      formal: [
        'Sinto muito, é um momento difícil. Vamos por partes:',
        '1. Informe quanto você tem hoje: _meu saldo é 2000_',
        '2. Veja o que vence nos próximos dias: *contas a pagar*',
        '3. Veja onde é possível cortar agora: *onde posso economizar?*',
        'Quando a renda mudar, avise (_recebo 1500 todo dia 5_) e eu refaço as contas.',
      ],
      leve: [
        'Poxa, sinto muito. 😔 Bora por partes, que dá pra atravessar isso:',
        '1. Me fala quanto você tem hoje: _meu saldo é 2000_',
        '2. Vê o que vence nos próximos dias: *contas a pagar*',
        '3. Vê onde dá pra cortar agora: *onde posso economizar?*',
        'Quando a renda mudar, me avisa (_recebo 1500 todo dia 5_) que eu refaço as contas.',
      ],
      neutro: [
        'Poxa, sinto muito. 😔 Vamos por partes, que dá para atravessar isso:',
        '1. Me diga quanto você tem hoje: _meu saldo é 2000_',
        '2. Veja o que vence nos próximos dias: *contas a pagar*',
        '3. Veja onde dá para cortar agora: *onde posso economizar?*',
        'Quando a renda mudar, me avise (_recebo 1500 todo dia 5_) e eu refaço as contas.',
      ],
    },
  },
  {
    // Medo de investir: explica por onde se começa com segurança e aponta o perfil de investidor.
    patterns: [
      '(?:tenho|estou com|sinto|me da|da)(?: (?:muito|um pouco de|certo|um))? (?:medo|receio|inseguranca) (?:de|em|para) (?:comecar a )?(?:investir|aplicar|perder(?: meu)? dinheiro)(?: .{1,30})?',
      'investir (?:e|parece)(?: muito| meio)? (?:arriscado|perigoso)',
      '(?:sera que )?e (?:seguro|arriscado|perigoso) investir',
      '(?:e se|tenho medo de)(?: eu)? perder (?:tudo|dinheiro|meu dinheiro)(?: investindo| na bolsa| em acoes)?',
    ],
    reply: {
      formal: [
        'É natural ter esse receio, e ele ajuda a evitar decisões precipitadas.',
        'Investir não precisa ser arriscado: é possível começar pelo mais seguro, que é a reserva de emergência em renda fixa com resgate a qualquer momento.',
        '',
        'Para ver o que combina com você: *qual é o meu perfil de investidor?*',
        'Para o passo a passo: *como investir*',
        '',
        '_Isto é informação geral, não uma recomendação individual._',
      ],
      leve: [
        'Normal ter esse receio, e ele até ajuda a não entrar em fria. 🙂',
        'Investir não precisa ser arriscado: dá pra começar pelo mais seguro, que é a reserva de emergência em renda fixa, com resgate a qualquer hora.',
        '',
        'Pra ver o que combina com você: *qual é o meu perfil de investidor?*',
        'Pro passo a passo: *como investir*',
        '',
        '_Isto é informação geral, não uma recomendação individual._',
      ],
      neutro: [
        'É normal ter esse receio, e ele até ajuda a não entrar em fria. 🙂',
        'Investir não precisa ser arriscado: dá para começar pelo mais seguro, que é a reserva de emergência em renda fixa, com resgate a qualquer hora.',
        '',
        'Para ver o que combina com você: *qual é o meu perfil de investidor?*',
        'Para o passo a passo: *como investir*',
        '',
        '_Isto é informação geral, não uma recomendação individual._',
      ],
    },
  },
].map((topic) => ({ ...topic, pattern: new RegExp(`^(?:${topic.patterns.join('|')})$`) }));

const MAX_LENGTH = 120;
const byTone = (tone, phrases) => phrases[tone] || phrases.neutro;

// Volta { command, lead } quando há um pedido que ajuda, { reply } quando a resposta já é a conversa,
// ou null quando a frase é outra coisa. `tone` é o jeito de a pessoa escrever; `features`, o que está ligado.
function moneyTalk(text, { features = {}, tone = 'neutro' } = {}) {
  const typed = String(text || '').trim();

  if (!typed || typed.length > MAX_LENGTH || /\d/.test(typed)) {
    return null;
  }

  const plain = plainWords(typed);
  const topic = TOPICS.find(({ pattern }) => pattern.test(plain));

  if (!topic) {
    return null;
  }

  return topic.command && (!topic.needs || features[topic.needs] === true)
    ? { command: topic.command, lead: byTone(tone, topic.lead) }
    : { reply: byTone(tone, topic.reply).join('\n') };
}

module.exports = { moneyTalk };
