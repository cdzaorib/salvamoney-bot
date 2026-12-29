'use strict';

const { readText } = require('../agent/facts');
const { isoFrom, parseIso } = require('./card-cycle');
const { validCategories } = require('./categories');
const {
  VALUE_SLOT, balanceCommand, categoryCommand, deleteCommand, incomeCommand, invoiceCommand, limitCommand, monthlyGoalCommand, valueCommand,
} = require('./command-builder');
const { parseWishDeadline } = require('./date-text');
const { formatDateBr, formatShort, plainValue, roundMoney, toCents } = require('./finance-utils');
const { TOPICS } = require('./help');
const { billCommand } = require('./monthly-bills');
const { SIM, annualSuggestion, fixedSuggestion, goalSuggestion, savedSuggestion } = require('./suggestions');
const { cleanLabel, normalizeText } = require('./text-utils');
const { toPayCommand } = require('./upcoming-bill');

const MAX_VALUE = 100000000;
// Só serve para montar o comando que espera o valor: o número é trocado por VALUE_SLOT.
const SAMPLE = 7654.32;
const MAX_YEARS = 40;
const EVERY_MONTH = /\b(?:por|todo|cada|ao|a cada) mes\b|\bmensa(?:l|is|lmente)\b|\btodos os meses\b/;
const PLACEHOLDER = /pessoa_?\s?\d|\[|\]/i;
// A IA pode dar nome à meta com a palavra comum: "viajar para a praia" vira "Viagem".
const GOAL_WORDS = /^(?:apartamento|bebe|carro|casa|casamento|celular|computador|curso|entrada|enxoval|faculdade|ferias|festa|intercambio|moto|mudanca|notebook|presente|reforma|reserva|viagem)$/;

// Perguntas: o bot responde na hora, com o comando que já existe e os números dele.
const QUESTIONS = {
  annual_expenses: ['despesas anuais', 'contas que voltam todo ano, como IPVA e IPTU'],
  average_spending: ['minha média de gastos', 'quanto costuma gastar por mês'],
  biggest_expense: ['maior gasto do mês', 'qual foi o maior gasto'],
  bills: ['contas a pagar', 'o que vence ou falta pagar'],
  budget: ['montar orçamento', 'montar um orçamento ou dividir o salário'],
  can_spend: [({ valor }) => (valor ? `posso gastar ${plainValue(valor)}?` : 'quanto posso gastar?'), 'se cabe gastar ou comprar algo agora (valor)'],
  category_spending: [({ categoria, nome }) => (categoria || nome ? `quanto gastei com ${(categoria || nome).toLowerCase()} esse mês?` : 'resumo do mês'),
    'quanto gastou com algo neste mês (categoria ou nome)'],
  debts: ['quanto eu devo?', 'dívidas, empréstimos e financiamentos'],
  emergency_reserve: ['minha reserva de emergência', 'quanto ter guardado para emergências'],
  extra_income: [({ valor }) => (valor ? `ganhei ${plainValue(valor)}` : 'quanto posso gastar?'), 'entrou um dinheiro que não é o salário (valor)'],
  free_balance: ['quanto posso gastar?', 'quanto sobra ou dá para gastar até o salário'],
  goals: ['minhas metas', 'andamento das metas com nome, como viagem'],
  help: [({ assunto }) => (assunto ? `ajuda ${assunto}` : 'ajuda'), 'como usar o bot (assunto)'],
  installments: ['minhas parcelas', 'parcelas dos próximos meses'],
  investments: [({ valor }) => (valor ? `tenho ${plainValue(valor)} para investir` : 'como investir'),
    'onde investir ou deixar o dinheiro (valor, só se já tem a quantia)'],
  invoice: ['minha fatura', 'pergunta o valor ou o vencimento da fatura do cartão'],
  limits: ['meus alertas', 'limites e avisos de gasto já criados'],
  month_goal: ['minha meta', 'andamento da meta de guardar deste mês'],
  panel: ['painel', 'ver os números no navegador'],
  review_duplicates: ['revisar duplicadas', 'compra, parcela ou cobrança repetida'],
  savings_advice: ['quanto devo guardar?', 'quanto guardar por mês com a renda que tem'],
  savings_progress: ['quanto já guardei?', 'quanto já guardou'],
  simulate_investment: [({ meses, mensal, valor }) => ['simular investimento', valor && plainValue(valor), valor && mensal && 'por mês', valor && meses && `por ${meses} meses`]
    .filter(Boolean).join(' '), 'quanto rende um valor guardado (valor, meses)'],
  subscriptions: ['minhas assinaturas', 'assinaturas, mensalidades e aumentos de preço'],
  sync_bank: ['conciliar banco', 'buscar ou conferir as compras do banco'],
  weekly_closing: ['fechamento semanal', 'visão geral de como está a vida financeira'],
  where_to_save: ['onde posso economizar?', 'onde cortar ou como gastar menos'],
};

function preview(text, command) {
  return command && { command, message: `${text} ${SIM}` };
}

// Comandos que não gravam nada sem perguntar antes.
function justRun(command) {
  return command && { command };
}

// As sugestões prontas já trazem a pergunta e o comando.
function ready(suggestion) {
  return suggestion && { command: suggestion.pending.comando, message: suggestion.message };
}

// Pedidos que gravam: a pessoa vê o que vai mudar e responde SIM. Se falta só o valor, o bot faz a
// pergunta e a resposta completa o comando. Se falta mais, mostra um exemplo.
const REQUESTS = {
  annual_expense: {
    ask: ({ nome, valor }) => `Em que mês você paga${nome && valor ? '' : ', e quanto'}? Exemplo: *despesa anual ${nome || 'IPVA'} ${plainValue(valor || 1800)} em janeiro*.`,
    hint: 'conta que volta todo ano (nome, valor, mes, dia)',
    prepare: ({ dia, mes, nome, valor }) => nome && mes && ready(annualSuggestion({ dia, mes, nome, valor })),
    question: 'Quanto você paga por ano?',
  },
  bill_to_pay: {
    ask: ({ valor }) => `Qual é a conta${valor ? '' : ', e quanto'}? Exemplo: *conta a pagar boleto ${plainValue(valor || 300)} dia 28*.`,
    hint: 'conta de uma vez só que ainda vai pagar (nome, valor, dia, mes)',
    // Sem o dia ou sem o valor, o próprio comando pergunta o que falta.
    prepare({ dia, mes, nome, valor }, { today }) {
      const { command, due } = (nome && toPayCommand({ dia, mes, nome, valor }, today)) || {};

      return due ? preview(`📅 Separo ${formatShort(toCents(valor))} para *${nome}*, até ${formatDateBr(due)}?`, command) : justRun(command);
    },
    withoutValue: ({ dia, mes, nome }, { today }) => nome && justRun(toPayCommand({ dia, mes, nome }, today)?.command),
  },
  change_category: {
    ask: () => 'Qual gasto, e para qual categoria? Exemplo: *mover uber para Trabalho*.',
    hint: 'trocar a categoria de um gasto (nome do gasto, categoria nova)',
    prepare: ({ categoria, nome }) => nome && categoria && preview(`🏷️ Mudo *${nome}* para *${categoria}*?`, categoryCommand({ categoria, nome })),
  },
  change_value: {
    ask: () => 'Qual gasto, e qual é o valor certo? Exemplo: *mudar uber para 30*.',
    hint: 'corrigir o valor de um gasto já anotado (nome do gasto, valor certo)',
    prepare: ({ nome, valor }) => nome && preview(`✏️ Mudo *${nome}* para ${formatShort(toCents(valor))}?`, valueCommand({ nome, valor })),
    question: 'Qual é o valor certo?',
  },
  create_goal: {
    ask: ({ valor }) => `Para que você quer juntar${valor ? '' : ', e quanto'}? Exemplo: *criar meta viagem ${plainValue(valor || 5000)} até dezembro*.`,
    hint: 'juntar dinheiro para algo (nome, valor, prazo)',
    prepare: ({ nome, prazo, valor }, { today }) => nome && ready(goalSuggestion({ nome, prazo, valor }, today, '🎯 Entendi que você quer juntar para')),
    // O próprio comando pergunta o valor e aceita o prazo junto: "5000 até dezembro".
    withoutValue: ({ nome }) => nome && { command: `criar meta ${nome}` },
  },
  delete_expense: {
    ask: () => 'Qual gasto? Envie, por exemplo, *apagar mercado*. Eu mostro os parecidos e você escolhe.',
    hint: 'apagar um gasto anotado por engano (nome do gasto)',
    // Nunca apaga direto: lista os parecidos e espera a escolha.
    prepare: ({ nome }) => justRun(deleteCommand(nome)),
  },
  fixed_expense: {
    ask: ({ valor }) => `Qual é a conta${valor ? '' : ', e quanto'}? Exemplo: *gasto fixo internet ${plainValue(valor || 99)} dia 10*.`,
    hint: 'conta que se repete todo mês (nome, valor, dia)',
    // Sem o dia ou sem o valor, o próprio comando pergunta o que falta.
    prepare: ({ dia, nome, valor }) => nome && (dia ? ready(fixedSuggestion({ dia, nome, valor })) : justRun(billCommand({ nome, valor }))),
    withoutValue: ({ dia, nome }) => nome && justRun(billCommand({ dia, nome })),
  },
  invoice_amount: {
    hint: 'contou o valor da fatura do cartão, que ainda vai pagar (valor, nome do cartão, dia do vencimento)',
    prepare: ({ dia, nome, valor }, { today }) => preview(
      `💳 A sua fatura${nome ? ` do *${nome}*` : ''} está em ${formatShort(toCents(valor))}${dia ? ` e vence dia ${dia}` : ''}?`, invoiceCommand({ dia, nome: nome || '', valor }, today)
    ),
    question: 'De quanto é a fatura?',
  },
  monthly_goal: {
    hint: 'definir quanto guardar todo mês (valor)',
    prepare: ({ valor }) => preview(`🐷 Sua meta passa a ser guardar ${formatShort(toCents(valor))} por mês?`, monthlyGoalCommand(valor)),
    withoutValue: () => ({ command: 'quanto devo guardar?' }),
  },
  saved_money: {
    hint: 'contou que já guardou dinheiro (valor, nome da meta)',
    prepare: ({ nome, valor }) => ready(savedSuggestion({ nome, valor })),
    question: 'Boa! 👏 Quanto você guardou?',
  },
  set_balance: {
    hint: 'contou quanto tem na conta agora (valor)',
    prepare: ({ valor }) => preview(`🏦 Você tem ${formatShort(toCents(valor))} na conta hoje?`, balanceCommand(valor)),
    question: 'Quanto você tem na conta agora?',
  },
  set_income: {
    hint: 'contou o salário ou o dia do pagamento (valor por mês, dia)',
    prepare: ({ dia, valor }) => preview(
      `💰 Você recebe ${formatShort(toCents(valor))} por mês${dia ? `, todo dia ${dia}` : ''}, certo?`, incomeCommand({ dia, valor })
    ),
    question: 'Quanto você recebe por mês?',
    withoutValue: ({ dia }) => dia && preview(`💰 Você recebe todo dia ${dia}, certo?`, incomeCommand({ dia })),
  },
  spending_limit: {
    hint: 'criar limite ou aviso de gasto (valor, categoria)',
    prepare({ categoria, valor }, { customCategories }) {
      const limit = limitCommand({ categoria, valor }, customCategories);

      return limit.error ? { message: limit.error } : preview(
        `🔔 Aviso quando você passar de ${formatShort(toCents(valor))} no mês${limit.categoria ? ` com *${limit.categoria}*` : ''}?`, limit.command
      );
    },
    question: 'Qual é o limite por mês?',
  },
};

const HELP_TOPICS = TOPICS.map(({ name }) => name);
const ACTION_INTENTS = [...Object.keys(QUESTIONS), ...Object.keys(REQUESTS)];

function isAvailable(intent, features) {
  return intent !== 'panel' || features.webPanel === true;
}

// Uma linha por intenção, tirada das mesmas tabelas que executam: o que a IA lê é o que o bot faz.
function actionLines(features = {}) {
  const lines = (entries) => entries.filter(([intent]) => isAvailable(intent, features)).map(([intent, hint]) => `${intent}: ${hint}`);

  return {
    questions: lines(Object.entries(QUESTIONS).map(([intent, [, hint]]) => [intent, hint])),
    requests: lines(Object.entries(REQUESTS).map(([intent, { hint }]) => [intent, hint])),
  };
}

// O nome precisa ter saído da boca da pessoa: cada palavra tem de estar no que ela escreveu.
function spokenName(name, said, isGoal) {
  const label = PLACEHOLDER.test(name || '') ? '' : cleanLabel(name);
  const words = normalizeText(label).split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  const spoken = normalizeText(said).split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  const wasSaid = (word) => (isGoal && GOAL_WORDS.test(word)) || spoken.some((other) => other === word || (Math.min(other.length, word.length) > 3 &&
    (other.startsWith(word) || word.startsWith(other))));

  return words.length && words.every(wasSaid) ? label : '';
}

function deadlineOf(prazo, text, today) {
  const written = parseWishDeadline(text, today);
  const [, year, month] = String(prazo || '').match(/^(\d{4})-(0[1-9]|1[0-2])(?:-\d{2})?$/) || [];
  const iso = year ? isoFrom(Number(year), month - 1, 31) : null;

  if (written) {
    return written.invalid ? null : written.iso;
  }

  return iso && iso > today && Number(year) <= parseIso(today).year + MAX_YEARS ? iso : null;
}

// O valor que a IA mandou só vale se a pessoa escreveu esse mesmo número ("5 mil" e "cinco mil" contam
// como 5000). `checkedValue` é para quem já conferiu a origem por outro caminho, como o resultado da
// calculadora do servidor.
function writtenValue(value, said) {
  return readText(said).numbers.some((written) => Math.abs(written - value) < 0.005);
}

// Só passa daqui o que o bot reconhece: valor escrito pela pessoa, categoria que existe (ou que ela falou),
// nome com as palavras dela e prazo no futuro.
function checkedFields(action, { checkedValue = false, customCategories, said, text, today }) {
  const isGoal = ['create_goal', 'saved_money'].includes(action.intent);
  const known = validCategories(customCategories).find((name) => normalizeText(name) === normalizeText(action.categoria || ''));
  const amount = Number(action.valor);
  const valor = amount > 0 && amount <= MAX_VALUE && (checkedValue || writtenValue(amount, said)) ? roundMoney(amount) : null;

  return {
    assunto: HELP_TOPICS.includes(action.assunto) ? action.assunto : null,
    categoria: known || spokenName(action.categoria, said) || null,
    dia: action.dia || null,
    mensal: EVERY_MONTH.test(normalizeText(text)),
    mes: action.mes || null,
    meses: action.meses || null,
    nome: spokenName(action.nome, said, isGoal),
    prazo: deadlineOf(action.prazo, text, today),
    valor,
  };
}

function prepareRequest({ ask, prepare, question, withoutValue }, fields, context) {
  const needsValue = Boolean(question || withoutValue);
  const complete = fields.valor || !needsValue ? prepare(fields, context) : withoutValue?.(fields, context);

  if (complete) {
    return complete;
  }

  const template = question && !fields.valor ? prepare({ ...fields, valor: SAMPLE }, context) : null;

  if (template) {
    return template.command
      ? { message: question, template: template.command.replace(plainValue(SAMPLE), VALUE_SLOT) }
      : template;
  }

  return ask ? { message: ask(fields) } : null;
}

// Transforma o que a IA entendeu em um comando do bot:
// { command } responde agora, { command, message } espera o SIM, { template, message } espera o valor
// e { message } mostra o que faltou.
function resolveAction(action, { checkedValue = false, customCategories = {}, features = {}, said, text, today }) {
  if (!ACTION_INTENTS.includes(action.intent) || !isAvailable(action.intent, features)) {
    return null;
  }

  const fields = checkedFields(action, { checkedValue, customCategories, said, text, today });
  const request = REQUESTS[action.intent];

  if (request) {
    return prepareRequest(request, fields, { customCategories, today });
  }

  const [answer] = QUESTIONS[action.intent];

  return { command: typeof answer === 'function' ? answer(fields) : answer };
}

module.exports = { ACTION_INTENTS, HELP_TOPICS, QUESTIONS, REQUESTS, actionLines, resolveAction, spokenName };
