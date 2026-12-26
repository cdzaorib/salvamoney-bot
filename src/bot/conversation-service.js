'use strict';

const { foldText, redactText } = require('../ai/privacy');
const { validateSchema } = require('../ai/schema');
const { parsearGasto } = require('../expense-parser');
const { ACTION_INTENTS, HELP_TOPICS, actionLines, resolveAction, spokenName } = require('./ai-actions');
const { hasAmount } = require('./amount-text');
const { categoriaFinal, validCategories } = require('./categories');
const { formatDateBr, formatMoney, limitLines, roundMoney } = require('./finance-utils');
const { buildPlan, incomeInfo } = require('./financial-planner');
const { factsMessage, safeCategory } = require('./money-facts');
const { goalCents } = require('./month-goal');
const { containsForbiddenWord, promptStyle } = require('./personality-service');
const { takeWhen } = require('./relative-date');
const { hasMadeUpNumbers } = require('./reply-check');
const { sessionTag } = require('./user-data');

const DESCRIPTION_STOP_WORDS = new Set([
  'a', 'o', 'as', 'os', 'um', 'uma', 'de', 'do', 'da', 'dos', 'das', 'no', 'na', 'nos', 'nas', 'em', 'com', 'pra', 'pro',
  'para', 'por', 'e', 'eu', 'me', 'meu', 'minha', 'hoje', 'ontem', 'anteontem', 'reais', 'real', 'conto', 'contos', 'pila',
  'gastei', 'gasto', 'torrei', 'paguei', 'comprei', 'foi', 'foram', 'se', 'deu', 'custou', 'saiu', 'rolou', 'mandei', 'dei', 'lancei',
  'uns', 'umas', 'tipo', 'quase', 'cerca', 'mais', 'menos', 'ai', 'la', 'so', 'tipo', 'mano', 'ne',
]);

const NO_NAME = 'Gasto';

// Descrição local, para quando a IA não aponta o nome do gasto: palavras da própria mensagem.
function localDescription(text) {
  const parsed = parsearGasto(text);

  if (parsed?.desc && !/\d/.test(parsed.desc)) {
    return parsed.desc;
  }

  const words = String(text || '')
    .split(/\s+/)
    .map((word) => word.replace(/[^\p{L}\p{N}'-]/gu, ''))
    .filter((word) => word && !/\d/.test(word) && !DESCRIPTION_STOP_WORDS.has(foldText(word)))
    .slice(0, 4);

  return words.join(' ') || NO_NAME;
}

const PLACEHOLDER = /^PESSOA_\d{1,2}$/;
const MIN_CONFIDENCE = 0.6;
const MAX_EXPENSE = 1000000;
const TALK = ['register_expense', 'split', 'query_summary', 'query_balance', 'question', 'smalltalk', 'unknown'];

function isOtherRequest(intent) {
  return ACTION_INTENTS.includes(intent) || intent === 'split' || intent === 'question';
}

const INTERPRET_SCHEMA = {
  properties: {
    assunto: { ignoreInvalid: true, maxLength: 20, type: 'string' },
    categoria: { ignoreInvalid: true, maxLength: 40, type: 'string' },
    confidence: { maximum: 1, minimum: 0, type: 'number' },
    dia: { ignoreInvalid: true, maximum: 31, minimum: 1, type: 'integer' },
    intent: { enum: [...TALK, ...ACTION_INTENTS], type: 'string' },
    meio: { enum: ['pix', 'debito', 'cartao'], nullable: true, type: 'string' },
    mes: { ignoreInvalid: true, maximum: 12, minimum: 1, type: 'integer' },
    meses: { ignoreInvalid: true, maximum: 600, minimum: 1, type: 'integer' },
    nome: { ignoreInvalid: true, maxLength: 40, type: 'string' },
    pessoas: { items: { pattern: PLACEHOLDER, type: 'string' }, maxItems: 10, nullable: true, type: 'array' },
    prazo: { ignoreInvalid: true, maxLength: 10, type: 'string' },
    precisaDados: { ignoreInvalid: true, type: 'boolean' },
    resposta: { ignoreInvalid: true, maxLength: 700, type: 'string' },
    somenteEntre: { nullable: true, type: 'boolean' },
    total: { ignoreInvalid: true, maximum: 1000000, minimum: 0.01, type: 'number' },
    valor: { ignoreInvalid: true, maximum: 100000000, minimum: 0.01, type: 'number' },
    valores: {
      items: {
        properties: {
          pessoa: { pattern: PLACEHOLDER, type: 'string' },
          valor: { maximum: 1000000, minimum: 0.01, type: 'number' },
        },
        required: ['pessoa', 'valor'],
        type: 'object',
      },
      maxItems: 10,
      nullable: true,
      type: 'array',
    },
  },
  required: ['intent', 'confidence'],
  type: 'object',
};

function interpretPrompt(personality, { features, today }) {
  const { questions, requests } = actionLines(features);

  return [
    'Você interpreta mensagens de WhatsApp do assistente financeiro SalvaMoney.',
    'Responda SOMENTE um objeto JSON com "intent", "confidence" (0 a 1) e os campos citados na intenção.',
    'Você não executa ações nem acessa dados: o sistema valida, calcula e pede confirmação.',
    '',
    'Perguntas que o sistema responde com os números da pessoa:',
    ...questions,
    'query_summary: resumo do mês',
    ...(features.splits ? ['query_balance: saldo com amigos, a receber e a pagar'] : []),
    '',
    'Pedidos, que o sistema confirma antes de gravar:',
    'register_expense: um gasto que já aconteceu (valor, nome do lugar ou da coisa, categoria)',
    ...requests,
    ...(features.splits ? ['split: dividir uma conta com PESSOA_n (total, pessoas, valores, somenteEntre, meio)'] : []),
    '',
    'Conversa:',
    'question: dúvida ou conselho sobre dinheiro que nenhuma opção acima responde (resposta, precisaDados)',
    'smalltalk: conversa sem pedido (resposta)',
    'unknown: não deu para entender',
    '',
    'Campos:',
    'valor e total: número em reais, sem texto. dia: 1 a 31. mes: 1 a 12. meses: quantidade de meses. prazo: AAAA-MM.',
    'nome: até 4 palavras, copiadas da mensagem. categoria: uma destas ou a que a pessoa falou:',
    `${validCategories([]).join(', ')}.`,
    `assunto: ${HELP_TOPICS.join(', ')}.`,
    'pessoas: ["PESSOA_1"]. valores: lista de {pessoa, valor}. somenteEntre: true ou false. meio: pix, debito ou cartao.',
    'resposta: texto curto. precisaDados: true ou false.',
    '',
    'Exemplos:',
    '"dá pra pegar um tênis de 300?" → {"intent":"can_spend","confidence":0.95,"valor":300}',
    '"queria fazer uma viagem, uns 5000" → {"intent":"create_goal","confidence":0.9,"nome":"viagem","valor":5000,"prazo":null}',
    '"compensa quitar o cartão ou guardar?" → {"intent":"question","confidence":0.9,"precisaDados":true,"resposta":null}',
    '',
    'Regras: nunca invente valor, dia, mês ou nome; use null quando faltar. Prefira uma pergunta ou pedido da lista a "question".',
    'Em "question", se a resposta fica melhor com os números da pessoa, use precisaDados=true e resposta=null.',
    'Respostas: português do Brasil, no máximo 5 linhas, sem valores em reais, sem taxas, sem prometer retorno, sem recomendar produto específico.',
    'Nunca peça nome, telefone, e-mail ou tag.',
    promptStyle(personality),
    `Hoje é ${today}.`,
  ].join('\n');
}

function replyPrompt(personality) {
  return [
    'Você é a assistente financeira do SalvaMoney: ajuda a pessoa a entender os gastos, economizar e começar a investir.',
    'Responda usando SOMENTE os dados recebidos. Não invente valores nem faça contas novas. Se faltar um dado, diga qual ajudaria.',
    'Comece pela resposta direta e cite o número que mais importa. Valores em reais inteiros, como nos dados.',
    'Significado: ateOSalario.livre = o que pode gastar até o pagamento, com contas e meta já separadas; guardarPorMes = quanto é bom, muito bom e excelente',
    'guardar com a renda dela; gastoMedio.sobraPorMes = o que costuma sobrar; metas = o que quer juntar, com prazo; parcelas = próximos meses.',
    'Ordem de prioridade: essenciais, dívidas caras, reserva de emergência, metas de curto prazo, investimentos.',
    'No máximo 5 linhas curtas, em português do Brasil. Não cite taxa nem rendimento, não recomende produto específico, não prometa retorno.',
    'Você não executa ações. Se ajudar, termine sugerindo um destes comandos, entre asteriscos: *quanto posso gastar?*, *onde posso economizar?*,',
    '*quanto devo guardar?*, *como investir*, *minhas assinaturas*, *revisar duplicadas* ou *fechamento semanal*.',
    promptStyle(personality),
  ].join('\n');
}

function createConversationService({
  aiGateway,
  askExpense,
  balanceService,
  config,
  consentService,
  conversationContext,
  dateUtils,
  expenseService,
  friendService,
  loadFacts = async () => ({}),
  logger = console,
  now = () => new Date(),
  personalityService,
  runCommand,
  splitService,
  suggestCommand,
  summaryHandler,
  todayIso = () => new Date().toISOString().slice(0, 10),
  transactionStore,
  userData,
}) {
  const features = config?.features || {};

  // Sem os números novos (banco fora do ar, por exemplo), a resposta ainda sai com o resumo do mês.
  async function moneyFacts(session) {
    try {
      return await loadFacts(session) || {};
    } catch {
      logger.warn?.('[ai] falha ao reunir os números da pessoa.');
      return {};
    }
  }

  async function aggregates(session) {
    const tag = sessionTag(session);
    const date = now();
    const facts = await moneyFacts(session);
    const [savedProfile, expenses, goal] = await Promise.all([
      userData.readChild(tag, 'perfilFinanceiro'),
      transactionStore ? transactionStore.listMonthlyExpensesWithIds({ date, group: 'SALVAMONEY', user: tag }) : [],
      dateUtils ? userData.readChild(tag, `metasEconomia/${dateUtils.monthKey(date)}`) : null,
    ]);
    const profile = savedProfile || {};
    const byCategory = {};

    expenses.forEach((expense) => {
      const category = safeCategory(expense.cat || 'Outros');

      byCategory[category] = (byCategory[category] || 0) + Number(expense.value || 0);
    });

    const plan = buildPlan(profile);
    const balances = balanceService && features.splits ? await balanceService.computeBalances(tag) : null;
    const total = Object.values(byCategory).reduce((sum, value) => sum + value, 0);

    return {
      ...facts,
      amigos: balances ? {
        aPagar: balances.aPagarCents / 100,
        aReceber: balances.aReceberCents / 100,
      } : null,
      mes: {
        metaEconomia: goalCents(profile, goal) / 100 || null,
        orcamentoMensal: Number(profile.orcamentoMensal) || null,
        percentualOrcamento: Number(profile.orcamentoMensal) > 0 ? Math.round((total / Number(profile.orcamentoMensal)) * 100) : null,
        topCategorias: Object.entries(byCategory)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([categoria, value]) => ({ categoria, total: roundMoney(value) })),
        totalGastoLiquido: balances ? balances.gastoPessoalLiquidoCents / 100 : roundMoney(total),
      },
      perfil: {
        dividasCarasTotal: plan.dividasCarasTotal,
        essenciais: plan.essenciais || null,
        perfilRisco: profile.perfilRisco || null,
        prazoMeses: Number(profile.prazoMeses) || null,
        rendaConsiderada: incomeInfo(profile).conservadora,
        rendaVariavel: incomeInfo(profile).variavel,
        reservaAtual: plan.reservaAtual,
        reservaMeta: plan.reservaMeta,
      },
    };
  }

  function restorePlaceholders(text, placeholders) {
    return Object.entries(placeholders).reduce(
      (result, [placeholder, nickname]) => result.split(placeholder).join(nickname),
      String(text || '')
    );
  }

  // Resposta curta, sem ofensa e sem número que não esteja nos dados ou na mensagem da pessoa.
  function finalizeReply(text, placeholders, sources) {
    const reply = limitLines(restorePlaceholders(text, placeholders), 6);

    return !reply || containsForbiddenWord(reply) || hasMadeUpNumbers(reply, sources) ? null : reply;
  }

  // Sem uma resposta confiável da IA, vão os números da pessoa, prontos.
  async function answerWithData(session, question, { before, personality, placeholders, privacy, said }) {
    const data = await aggregates(session);
    const result = await aiGateway.complete({
      messages: [
        { content: replyPrompt(personality), role: 'system' },
        {
          content: [
            ...(before.length ? [`Mensagens anteriores da pessoa: ${before.join(' | ')}`] : []),
            `Pergunta (redigida): ${question}`,
            `Dados agregados:\n${JSON.stringify(data)}`,
          ].join('\n'),
          role: 'user',
        },
      ],
      privacy,
      task: 'conversation_reply',
    });

    return (result.ok && finalizeReply(result.text, placeholders, { data, said })) || factsMessage(data);
  }

  // O pedido livre vira um comando do próprio bot: é ele que confere, calcula, mostra a prévia e grava.
  async function runAction(session, action, { placeholders, said, text }) {
    const restored = { ...action, categoria: restorePlaceholders(action.categoria, placeholders), nome: restorePlaceholders(action.nome, placeholders) };
    const resolved = resolveAction(restored, {
      customCategories: await expenseService?.getCategoriasPersonalizadas?.(session), features, said, text, today: todayIso(),
    });

    if (!resolved) {
      return null;
    }

    if (resolved.message) {
      return resolved.command || resolved.template ? await suggestCommand(session, resolved) : resolved.message;
    }

    return await runCommand(session, resolved.command);
  }

  // Retorna string, { message, pendingAction } ou null (segue o fluxo determinístico). Com `unlessExpense`,
  // o bot já leu um gasto e só quer saber se a frase era outro pedido.
  async function process(session, text, { unlessExpense = false } = {}) {
    if (!features.conversationalAi || !aiGateway) {
      return null;
    }

    const tag = sessionTag(session);
    const state = await consentService.aiState(tag);

    if (state === 'recusado' || state === 'revogado') {
      return null;
    }

    if (state === 'pendente') {
      return unlessExpense ? null : consentService.requestConsent(session, text);
    }

    const friends = friendService && features.friends ? await friendService.activeFriends(tag) : [];
    const me = await userData.getContact(tag);
    const privacy = {
      knownTags: [tag, ...friends.map((friend) => friend.tag)],
      names: me?.firstName && me.firstName !== 'Alguém' ? [me.firstName] : [],
      nicknames: friends.map((friend) => friend.apelido),
    };
    const redacted = redactText(text, privacy);
    const personality = personalityService ? await personalityService.getPersonality(tag) : 'equilibrado';
    const history = conversationContext ? conversationContext.recent(tag) : [];
    const result = await aiGateway.complete({
      json: true,
      messages: [
        { content: interpretPrompt(personality, { features, today: todayIso() }), role: 'system' },
        ...history.map((entry) => ({ content: entry.text, role: entry.role })),
        { content: redacted.text, role: 'user' },
      ],
      privacy,
      task: 'conversation_interpret',
    });

    if (!result.ok) {
      return null;
    }

    const validation = validateSchema(INTERPRET_SCHEMA, result.json);

    if (!validation.valid) {
      logger.info?.('[ai]', { status: 'schema_invalido', task: 'conversation_interpret' });
      return null;
    }

    const action = validation.value;
    const { placeholders } = redacted;
    const before = history.filter(({ role }) => role === 'user').map((entry) => entry.text);
    const said = [...before, text].join('\n');
    // Só o assunto, sem números nem nomes: serve para entender um "e se for 300?" depois.
    const remember = (intent) => conversationContext?.add(tag, 'assistant', JSON.stringify({ intent }));

    conversationContext?.add(tag, 'user', redacted.text);

    if (action.confidence < MIN_CONFIDENCE || action.intent === 'unknown' || (unlessExpense && !isOtherRequest(action.intent))) {
      return null;
    }

    if (ACTION_INTENTS.includes(action.intent)) {
      const answer = await runAction(session, action, { placeholders, said, text });

      if (answer) {
        remember(action.intent);
      }

      return answer;
    }

    if (action.intent === 'register_expense') {
      const desc = (spokenName(action.nome, said) || String(localDescription(text))).slice(0, 60);
      const data = takeWhen(text, todayIso()).date || todayIso();
      const isToday = data === todayIso();

      remember(action.intent);

      if (!action.valor || action.valor > MAX_EXPENSE || !hasAmount(text)) {
        return desc === NO_NAME
          ? 'Quanto foi, e com o quê? 💸 Exemplo: *gastei 30 no mercado*.'
          : await askExpense(session, { ...(isToday ? {} : { data }), desc });
      }

      const category = expenseService?.categoryFor
        ? await expenseService.categoryFor(session, desc, action.categoria)
        : categoriaFinal(desc, action.categoria);
      const value = roundMoney(action.valor);

      return {
        message: [
          `Registrar este gasto? ${desc} — ${formatMoney(value)} (${category})${isToday ? '' : ` em ${formatDateBr(data)}`}`,
          'Responda SIM para gravar ou CANCELAR.',
        ].join('\n'),
        pendingAction: { expense: { cat: category, data, desc, valor: value }, tipo: 'ai_expense' },
      };
    }

    if (action.intent === 'split' && splitService && features.splits) {
      const people = (action.pessoas || []).map((placeholder) => placeholders[placeholder]).filter(Boolean);

      if (!people.length || !action.total) {
        return 'Para dividir, me diga o total e com quem. Exemplo: dividir 150 com Carlos';
      }

      const values = (action.valores || [])
        .filter((item) => placeholders[item.pessoa])
        .map((item) => `${placeholders[item.pessoa]} ${String(roundMoney(item.valor)).replace('.', ',')}`);
      const synthetic = [
        `dividir ${String(roundMoney(action.total)).replace('.', ',')}`,
        action.meio === 'pix' ? 'no pix' : action.meio === 'debito' ? 'no débito' : action.meio === 'cartao' ? 'no cartão' : '',
        action.somenteEntre ? 'somente entre' : 'com',
        people.join(' e '),
        values.length ? `, ${values.join(', ')}` : '',
      ].filter(Boolean).join(' ');

      remember(action.intent);

      return await splitService.start(session, synthetic);
    }

    if (action.intent === 'query_summary' && summaryHandler) {
      return await summaryHandler(session);
    }

    if (action.intent === 'query_balance' && balanceService && features.splits) {
      return await balanceService.report(session);
    }

    if (action.intent === 'question' || action.intent === 'smalltalk') {
      const direct = action.precisaDados ? null : finalizeReply(action.resposta, placeholders, { said });
      const reply = direct || (action.intent === 'question'
        ? await answerWithData(session, redacted.text, { before, personality, placeholders, privacy, said })
        : null);

      if (reply) {
        conversationContext?.add(tag, 'assistant', redactText(reply, privacy).text);
      }

      return reply;
    }

    return null;
  }

  return {
    aggregates,
    process,
  };
}

module.exports = {
  INTERPRET_SCHEMA,
  createConversationService,
  localDescription,
};
