'use strict';

const { DEFAULT_GROUP } = require('../services/user-service');
const { MESES } = require('./date-utils');
const { TRAIL, getTopic } = require('./education-topics');
const { buildPlan } = require('./financial-planner');
const { firstName, formatCents, formatMoney, normalizedCommand, toCents } = require('./finance-utils');
const { cleanDescription, compareBreakdowns, displayName, emojiFor, findCategory, significantWords } = require('./spending-insights');
const { resolveCategory } = require('./spending-insights-service');
const { normalizeText } = require('./text-utils');
const { sessionTag, userPath } = require('./user-data');
const { localDateParts } = require('./weekly-report-scheduler');

// Personalização por pessoa: como ela quer ser chamada, quanto já sabe de finanças,
// qual é o foco do momento e o que o bot aprendeu sobre as categorias dela.
// Tudo calculado localmente, com os dados da própria conta.

const MAX_RULES = 50;
// Quantos gastos uma regra guarda para poder desfazer a própria mudança.
const MAX_UNDO = 200;
const MAX_TIPS = 4;
const FOCUS_BONUS = 40;
const CARD_DUE_DAYS = 5;

const LEVELS = {
  iniciante: {
    aula: 1,
    estilo: 'A pessoa é iniciante em finanças: use palavras simples, explique qualquer sigla e dê um exemplo curto.',
    rotulo: 'iniciante',
  },
  intermediario: {
    aula: TRAIL.indexOf('renda-fixa-x-variavel') + 1,
    estilo: 'A pessoa tem conhecimento intermediário: pode usar os termos comuns (CDI, Selic, liquidez) sem explicar cada um.',
    rotulo: 'intermediário',
  },
  avancado: {
    aula: TRAIL.indexOf('perfil-de-investidor') + 1,
    estilo: 'A pessoa tem conhecimento avançado: seja direto e técnico, sem explicar conceitos básicos.',
    rotulo: 'avançado',
  },
};

const LEVEL_WORDS = {
  avancada: 'avancado',
  avancado: 'avancado',
  basico: 'iniciante',
  experiente: 'avancado',
  iniciante: 'iniciante',
  intermediaria: 'intermediario',
  intermediario: 'intermediario',
  leiga: 'iniciante',
  leigo: 'iniciante',
  novata: 'iniciante',
  novato: 'iniciante',
};

// A ordem importa: "juntar dinheiro para viagem" é objetivo, não reserva.
const FOCUS = [
  {
    dicas: ['divida', 'orcamento', 'entradas'],
    emoji: '🧯',
    id: 'dividas',
    pattern: /\b(divida|dividas|endividad|nome sujo|limpar (o )?nome|negativad|rotativo|cheque especial|emprestimo)/,
    rotulo: 'sair das dívidas',
    tema: 'dividas',
  },
  {
    dicas: ['entradas', 'delivery', 'assinaturas', 'reserva'],
    emoji: '🎯',
    id: 'objetivo',
    pattern: /\b(viagem|viajar|carro|moto|casa|apartamento|imovel|casamento|faculdade|intercambio|celular|notebook|festa|reforma|comprar|juntar (dinheiro )?(para|pra))/,
    rotulo: 'juntar para um objetivo',
    tema: 'metas',
  },
  {
    dicas: ['reserva', 'entradas', 'orcamento'],
    emoji: '🛟',
    id: 'reserva',
    pattern: /\b(reserva|emergencia|guardar|poupar|juntar dinheiro|colchao)/,
    rotulo: 'montar a reserva de emergência',
    tema: 'reserva-de-emergencia',
  },
  {
    dicas: ['investir', 'reserva', 'aprender'],
    emoji: '📈',
    id: 'investir',
    pattern: /\b(invest|aposentadoria|renda passiva|viver de renda|independencia financeira|patrimonio|fazer o dinheiro render)/,
    rotulo: 'começar a investir',
    tema: 'como-comecar',
  },
  {
    dicas: ['orcamento', 'subiu', 'delivery', 'assinaturas', 'outros'],
    emoji: '🧮',
    id: 'controle',
    pattern: /\b(control|gastar menos|gasto menos|economizar|organizar|organizacao|orcamento|parar de gastar|saber para onde|cortar gastos)/,
    rotulo: 'controlar os gastos',
    tema: 'orcamento',
  },
];

const GREETING_PATTERN = /^(?:(?:oi+e?|ola+|opa|eai|e ai|hey|salve|fala)\s+)?(bom dia|boa tarde|boa noite|boa madrugada|tudo bem|tudo bom|tudo certo|como vai|beleza|e ai|eai|opa|oie+|oii+|salve|fala ai)(?:\s+(?:salva|salvamoney|salva money|bot|tudo bem|tudo bom|como vai))?$/;
// Agradecimentos e fechos de conversa. Palavras que servem de confirmação ("ok", "sim",
// "pode") ficam de fora: outros fluxos esperam por elas.
const THANKS_PATTERN = /^(?:muito\s+|mto\s+)?(?:obrigad[oa]|obg|brigad[oa]|brigadao|valeu|vlw|agradecid[oa]|thanks)(?:\s+(?:mesmo|demais|viu|salva|salvamoney|bot|pela ajuda|por tudo|pela dica|pelas dicas))?$/;
const CLOSING_PATTERN = /^(?:beleza|blz|show|show de bola|top|joia|maravilha|massa|tranquilo)$/;
const LAST_EXPENSE_WORDS = new Set(['isso', 'esse', 'este', 'essa', 'esse gasto', 'este gasto', 'essa compra', 'o ultimo', 'ultimo', 'ultimo gasto', 'o ultimo gasto', 'esse ultimo']);
const QUESTION_STARTS = /^(o que|oq|qual|quais|quanto|quantos|como|por que|porque|pq|quando|onde|quem|sera|meu|minha|meus|minhas|o meu|a minha|isso e|voce|vc)\b/;

function focusById(id) {
  return FOCUS.find((focus) => focus.id === id) || null;
}

function resolveFocus(text) {
  const normalized = normalizeText(text);

  return FOCUS.find((focus) => focus.pattern.test(normalized)) || null;
}

function cleanName(raw) {
  const text = String(raw || '')
    .replace(/[.!?,;:]+$/g, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!/^[\p{L}][\p{L}' -]{1,19}$/u.test(text) || text.split(' ').length > 3) {
    return null;
  }

  return text
    .split(' ')
    .map((word) => (word === word.toLowerCase() ? `${word[0].toUpperCase()}${word.slice(1)}` : word))
    .join(' ');
}

function cleanTerm(raw) {
  const text = String(raw || '')
    .replace(/["'“”*_`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  const id = normalizeText(text).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

  if (text.length < 2 || text.length > 40 || !/[a-z]/.test(id) || id.length < 2) {
    return null;
  }

  return { id, text };
}

function termMatches(description, term) {
  const text = normalizeText(description);
  const word = normalizeText(term).trim();

  if (!word) {
    return false;
  }

  return word.length <= 3
    ? new RegExp(`(^|\\W)${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\W|$)`).test(text)
    : text.includes(word);
}

function parsePersonalCommand(text) {
  const original = String(text || '').trim();
  const command = normalizedCommand(original);
  const loose = command.replace(/[,!.?;]+/g, ' ').replace(/\s+/g, ' ').trim();
  let match = null;

  if (THANKS_PATTERN.test(loose)) {
    return { action: 'thanks' };
  }

  if (CLOSING_PATTERN.test(loose)) {
    return { action: 'closing' };
  }

  match = loose.match(GREETING_PATTERN);

  if (match) {
    return { action: 'greeting', said: /^(bom dia|boa tarde|boa noite)$/.test(match[1]) ? match[1] : null };
  }

  if (/^(minhas preferencias|preferencias|minhas configuracoes|configuracoes|personalizar|como voce me conhece)$/.test(command)) {
    return { action: 'preferences' };
  }

  if (/^(minhas dicas|dicas para mim|dicas pra mim|me de dicas|me da dicas|me da uma dica|o que (eu )?posso melhorar|como (eu )?posso melhorar|onde (eu )?posso melhorar|como estou|como eu estou|como estou indo|como (estao|andam|vao) (as )?minhas financas|meu diagnostico|diagnostico)$/.test(command)) {
    return { action: 'tips' };
  }

  if (/^(?:esquecer|esqueca|esquece|apagar|remover)\s+(?:o\s+)?meu\s+(?:nome|apelido)$/.test(command) ||
    /^me\s+cham[ea]\s+pelo\s+(?:meu\s+)?nome(?:\s+da\s+conta)?$/.test(command)) {
    return { action: 'name', value: null };
  }

  match = original.match(/^(?:pode\s+)?me\s+cham(?:e|a|ar)\s+de\s+(.+)$/i) ||
    original.match(/^quero\s+ser\s+chamad[oa]\s+de\s+(.+)$/i) ||
    original.match(/^me\s+chamo\s+(.+)$/i) ||
    original.match(/^meu\s+nome\s+(?:é|e|eh)\s+(.+)$/i);

  if (match) {
    return { action: 'name', value: cleanName(match[1]) || false };
  }

  match = command.match(/^(?:eu\s+)?sou\s+(?:bem\s+|um\s+|uma\s+|meio\s+)?(iniciante|leigo|leiga|novato|novata|intermediario|intermediaria|avancado|avancada|experiente)(?:\s+(?:em|com|no|nisso|nesse).*)?$/) ||
    command.match(/^(?:meu\s+)?nivel\s*(?:e|eh|:)?\s*(iniciante|basico|intermediario|avancado)$/);

  if (match) {
    return { action: 'level', value: LEVEL_WORDS[match[1]] };
  }

  if (/^(explique|explica|fale|fala|responda|responde)\s+(?:de\s+(?:forma|um jeito)\s+)?(?:mais\s+)?(?:simples|facil)(?:\s+por favor)?$/.test(command) ||
    /^nao\s+(?:entendo|sei)\s+(?:nada|quase nada)\s+(?:de|sobre)\s+(?:investimentos?|financas|dinheiro|economia)$/.test(command)) {
    return { action: 'level', value: 'iniciante' };
  }

  if (/^(?:pode|podem)\s+(?:ser|usar|falar)\s+(?:mais\s+)?(?:tecnico|termos tecnicos|de forma tecnica)$/.test(command)) {
    return { action: 'level', value: 'avancado' };
  }

  if (/^(?:qual\s+(?:e\s+)?(?:o\s+)?)?meu\s+foco$/.test(command)) {
    return { action: 'focus-view' };
  }

  if (/^(?:remover|apagar|tirar|esquecer|limpar)\s+(?:o\s+)?(?:meu\s+)?foco$/.test(command) || /^sem\s+foco$/.test(command)) {
    return { action: 'focus', value: null };
  }

  match = command.match(/^(?:meu\s+)?foco\s*(?:agora\s+|principal\s+|atual\s+|hoje\s+)?(?:e|eh|:|sera|vai ser)?\s+(.+)$/) ||
    command.match(/^quero\s+focar\s+em\s+(.+)$/) ||
    command.match(/^(?:meu\s+)?objetivo\s+principal\s+(?:e|eh|:)?\s*(.+)$/);

  if (match) {
    return { action: 'focus', raw: match[1], value: resolveFocus(match[1])?.id || false };
  }

  if (/^(minhas regras|regras de categoria|regras das categorias|regras de categorias|o que voce aprendeu)$/.test(command)) {
    return { action: 'rules' };
  }

  match = command.match(/^(?:esquecer|esqueca|esquece|apagar|remover|excluir)\s+(?:a\s+)?regra\s+(?:de\s+|do\s+|da\s+)?(.+)$/);

  if (match) {
    return { action: 'rule-remove', term: match[1] };
  }

  match = command.match(/^(?:mudar|muda|mude|trocar|troca|troque|alterar|altera|altere|corrigir|corrige|corrija)\s+(?:a\s+)?categoria\s+d[oae]\s+ultim[oa]\s+(?:gasto|lancamento|compra|despesa)\s+(?:para|pra|por)\s+(.+)$/) ||
    command.match(/^(?:a\s+)?categoria\s+d[oae]\s+ultim[oa]\s+(?:gasto|lancamento|compra|despesa)\s+(?:e|eh|para|pra)\s+(.+)$/);

  if (match) {
    return { action: 'last', category: match[1], explicit: true };
  }

  match = command.match(/^(?:mudar|muda|mude|trocar|troca|troque|alterar|altera|altere|corrigir|corrige|corrija)\s+(?:a\s+)?categoria\s+(?:de|do|da|dos|das)\s+(.+?)\s+(?:para|pra|por)\s+(.+)$/) ||
    command.match(/^sempre\s+que\s+(?:aparecer|tiver|vier|for|eu\s+(?:gastar|comprar)\s+(?:com|em|no|na))\s+(.+?),?\s+(?:use|usa|usar|coloque|coloca|colocar|ponha|poe|marque|marca|classifique|classifica|e|eh)\s+(?:(?:a|na|como|em)\s+)?(?:categoria\s+)?(.+)$/) ||
    command.match(/^(?:categorizar|categorize|categoriza|classificar|classifique|classifica|considerar|considere|considera)\s+(.+?)\s+como\s+(.+)$/);

  if (match) {
    return { action: 'rule', category: match[2], explicit: true, term: match[1] };
  }

  return null;
}

// Forma curta: "ifood é lazer", "isso é transporte". Só vale se a categoria existir.
function parseShortRule(text) {
  const original = String(text || '').trim();

  if (!original || /\?\s*$/.test(original) || /\d/.test(original)) {
    return null;
  }

  const command = normalizedCommand(original);
  const match = command.match(/^(.+?)\s+(?:e|eh|sempre e|vai em|vai para|vai pra|entra em|entra como|conta como|fica em)\s+(?:(?:a|na|da|de|em)\s+)?(?:categoria\s+)?(.+)$/);

  if (!match) {
    return null;
  }

  const term = match[1].trim();

  if (LAST_EXPENSE_WORDS.has(term)) {
    return { action: 'last', category: match[2], explicit: false };
  }

  if (QUESTION_STARTS.test(term) || term.split(' ').length > 4) {
    return null;
  }

  return { action: 'rule', category: match[2], explicit: false, term };
}

function daysUntil(todayIso, iso) {
  const target = String(iso || '').slice(0, 10);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(target)) {
    return null;
  }

  return Math.round((Date.parse(`${target}T12:00:00.000Z`) - Date.parse(`${todayIso}T12:00:00.000Z`)) / 86400000);
}

function percentOf(part, total) {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

// Valor aproximado, sem centavos: "R$ 200".
function approxMoney(cents) {
  const reais = cents / 100;
  const rounded = reais >= 100 ? Math.round(reais / 10) * 10 : Math.round(reais);

  return formatMoney(rounded).replace(/,00$/, '');
}

// Dicas com os números da própria pessoa, da mais urgente para a menos.
function buildTips({
  bank = null,
  bankAvailable = false,
  features = {},
  focus = null,
  incomesCents = 0,
  level = null,
  monthLabel,
  profile = {},
  recurring = null,
  snapshot,
  todayIso,
}) {
  const tips = [];
  const boosted = new Set(focus?.dicas || []);
  const add = (id, score, text) => tips.push({ id, score: score + (boosted.has(id) ? FOCUS_BONUS : 0), text });
  const { breakdown, info, previousBreakdown } = snapshot;
  const totalCents = breakdown.totalCents;
  const plan = buildPlan(profile || {});
  const budgetCents = toCents(profile?.orcamentoMensal);

  if (!totalCents) {
    add('semDados', 95, `📝 Ainda não tenho gastos seus em ${monthLabel}. Registre do seu jeito (_gastei 30 no mercado_)${bankAvailable && !bank?.itens ? ' ou deixe comigo: _conectar banco_' : ''}.`);
  }

  if (plan.dividasCarasTotal > 0) {
    add('divida', 90, `🧯 Você tem ${formatMoney(plan.dividasCarasTotal)} em dívida cara. Cada real a mais nela rende mais do que qualquer investimento${features.advisor ? ': veja a ordem em _orientação financeira_' : ''}.`);
  }

  if (budgetCents > 0 && totalCents > 0) {
    const usedPct = percentOf(totalCents, budgetCents);
    const elapsedPct = percentOf(info.dayOfMonth, info.daysInMonth);
    const daysLeft = Math.max(info.daysInMonth - info.dayOfMonth, 0);

    if (totalCents >= budgetCents) {
      add('orcamento', 85, `🚨 O orçamento de ${formatCents(budgetCents)} já foi (${usedPct}% usado). Até o fim do mês, só o essencial.`);
    } else if (info.current && usedPct > elapsedPct + 10 && daysLeft > 0) {
      add('orcamento', 65, `⏱️ Você usou ${usedPct}% do orçamento com ${elapsedPct}% do mês. Para fechar dentro, o ritmo é de ${formatCents(Math.round((budgetCents - totalCents) / daysLeft))} por dia.`);
    }
  } else if (totalCents > 0) {
    add('orcamento', 20, '🎯 Defina um teto para o mês e eu aviso quando estiver chegando perto: _definir orçamento 2000_');
  }

  if (incomesCents > 0 && totalCents > 0) {
    const usedPct = percentOf(totalCents, incomesCents);

    if (totalCents >= incomesCents) {
      add('entradas', 80, `⚠️ Em ${monthLabel} você já gastou ${formatCents(totalCents)}, mais do que entrou (${formatCents(incomesCents)}).`);
    } else if (usedPct >= 80) {
      add('entradas', 50, `💵 ${usedPct}% do que entrou em ${monthLabel} já foi gasto. Sobram ${formatCents(incomesCents - totalCents)}.`);
    } else if (info.dayOfMonth >= 20) {
      add('entradas', 35, `💵 Estão sobrando ${formatCents(incomesCents - totalCents)} em ${monthLabel}. Dê um destino antes que suma${features.salaryPlan ? ': _plano do salário_' : '.'}`);
    }
  }

  const dueCard = Object.values(bank?.contas || {})
    .filter((account) => account?.tipo === 'CREDIT' && Number(account.saldo) > 0)
    .map((account) => ({ ...account, dias: daysUntil(todayIso, account.vencimento) }))
    .filter((account) => account.dias !== null && account.dias >= 0 && account.dias <= CARD_DUE_DAYS)
    .sort((a, b) => a.dias - b.dias)[0];

  if (dueCard) {
    add('fatura', 75, `💳 A fatura do ${dueCard.nome} (${formatMoney(dueCard.saldo)}) vence ${dueCard.dias === 0 ? 'hoje' : `em ${dueCard.dias} dia(s)`}. Pagar o total evita o rotativo.`);
  }

  const brokenBank = Object.values(bank?.itens || {})
    .find((item) => ['LOGIN_ERROR', 'WAITING_USER_INPUT', 'WAITING_USER_ACTION', 'NAO_RECONHECIDA'].includes(item?.status));

  if (brokenBank) {
    add('banco', 70, `🏦 A conexão com ${brokenBank.conector?.nome || 'seu banco'} parou de atualizar. Para voltar: ${brokenBank.status === 'NAO_RECONHECIDA' ? '_meus bancos_' : '_reconectar banco_'}`);
  } else if (bankAvailable && !Object.keys(bank?.itens || {}).length && totalCents > 0) {
    add('banco', 25, '🏦 Conecte seu banco e eu registro os gastos sozinho, sem você digitar: _conectar banco_');
  }

  if (plan.essenciais > 0 && plan.reservaMeta > 0 && plan.reservaAtual < plan.reservaMeta) {
    const months = plan.reservaMesesParaCompletar;

    add('reserva', plan.reservaAtual < plan.reservaMinima ? 70 : 60, [
      `🛟 Sua reserva está em ${formatMoney(plan.reservaAtual)} de ${formatMoney(plan.reservaMeta)} (${percentOf(plan.reservaAtual, plan.reservaMeta)}%).`,
      months ? ` No ritmo do seu plano, completa em cerca de ${months} ${months === 1 ? 'mês' : 'meses'}.` : '',
    ].join(''));
  } else if (!(plan.essenciais > 0) && features.advisor) {
    add('reserva', 30, '🛟 Ainda não sei quanto custa o seu mês básico. Com isso eu calculo a sua reserva ideal: _despesas essenciais 2200_');
  }

  const comparison = compareBreakdowns(breakdown, previousBreakdown);
  const rising = comparison.categories[0];

  if (rising && rising.anteriorCents > 0 && rising.deltaCents >= 5000 && rising.deltaCents * 100 >= rising.anteriorCents * 20) {
    add('subiu', 55, `📈 ${rising.nome} subiu ${formatCents(rising.deltaCents)} em relação a ${info.previousLabel}${info.current ? ' no mesmo período' : ''}.${features.insights ? ` Veja o que mudou: _detalhar ${rising.nome.toLowerCase()}_` : ''}`);
  }

  const food = findCategory(breakdown, 'Alimentação');
  const delivery = food?.subs.find((sub) => normalizeText(sub.nome) === 'delivery');

  if (delivery && delivery.totalCents >= 10000 && delivery.totalCents * 100 >= food.totalCents * 30) {
    const average = Math.round(delivery.totalCents / delivery.count);

    add('delivery', 50, `🛵 Delivery levou ${formatCents(delivery.totalCents)} em ${delivery.count} pedido(s) (${percentOf(delivery.totalCents, food.totalCents)}% da alimentação). Um pedido a menos por semana economiza cerca de ${approxMoney(average * 4)} por mês.`);
  }

  const others = findCategory(breakdown, 'Outros');

  if (others && others.totalCents >= 10000 && others.totalCents * 100 >= totalCents * 20) {
    add('outros', 45, `🏷️ ${formatCents(others.totalCents)} (${percentOf(others.totalCents, totalCents)}%) estão em "Outros". Me ensine onde encaixar: _mudar categoria do último gasto para Lazer_ ou _uber é transporte_`);
  }

  const subscriptions = (recurring?.recurring || []).filter((item) => item.conhecida);
  const subscriptionCents = subscriptions.reduce((sum, item) => sum + item.mensalCents, 0);

  if (subscriptions.length >= 2 && subscriptionCents >= 5000) {
    add('assinaturas', 40, `🔁 Suas assinaturas somam ${formatCents(subscriptionCents)} por mês (${subscriptions.length} serviços). Vale conferir se usa todas${features.insights ? ': _minhas assinaturas_' : '.'}`);
  }

  if (plan.reservaMeta > 0 && plan.reservaAtual >= plan.reservaMeta && !plan.dividasCarasTotal) {
    add('investir', 45, `📈 Reserva completa e sem dívida cara: o próximo passo é investir a sobra todo mês${features.salaryPlan ? '. Veja quanto e onde: _plano do salário_' : '.'}`);
  }

  if (features.education) {
    const topic = getTopic(focus?.tema || (level === 'avancado' ? 'diversificacao' : level === 'intermediario' ? 'renda-fixa' : 'orcamento'));

    if (topic) {
      add('aprender', 15, `📚 Leitura de 1 minuto para o seu momento: *${topic.titulo}*. Envie: _${topic.termos[0]}_`);
    }
  }

  return tips.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

function createPersonalizationService({
  bankService = null,
  dateUtils,
  db,
  expenseService,
  features = {},
  firebaseOps,
  insightsService,
  now = () => new Date(),
  timeZone = 'America/Sao_Paulo',
  transactionStore,
  userData,
}) {
  const { ref, update } = firebaseOps;

  async function readProfile(tag) {
    return (await userData.readChild(tag, 'preferencias/perfil')) || {};
  }

  async function saveProfile(tag, fields) {
    await userData.updateChild(tag, 'preferencias/perfil', { ...fields, atualizadoEm: now().toISOString() });
  }

  async function nameFor(session, profile = null) {
    const tag = sessionTag(session);
    const prefs = profile || await readProfile(tag);

    if (prefs.apelido) {
      return prefs.apelido;
    }

    const fromSession = firstName(session?.name);

    if (fromSession) {
      return fromSession;
    }

    const contact = await userData.getContact(tag);

    return contact?.firstName && contact.firstName !== 'Alguém' ? contact.firstName : '';
  }

  // Nome escolhido pela pessoa, para ser ocultado antes de qualquer chamada de IA.
  async function preferredName(tag) {
    return (await readProfile(tag)).apelido || null;
  }

  // Estilo e foco para a IA: nada que identifique a pessoa.
  async function promptHint(tag) {
    const prefs = await readProfile(tag);
    const focus = focusById(prefs.foco?.tipo);

    return [
      LEVELS[prefs.nivel]?.estilo || '',
      focus ? `Foco atual declarado pela pessoa: ${focus.rotulo}. Quando fizer sentido, conecte a resposta a esse foco.` : '',
    ].filter(Boolean).join('\n');
  }

  function customCategories(tag) {
    return expenseService?.getCategoriasPersonalizadas
      ? expenseService.getCategoriasPersonalizadas({ group: DEFAULT_GROUP, user: tag })
      : [];
  }

  async function gather(tag) {
    const month = dateUtils.monthKey(now());
    const [snapshot, recurring, profile, incomes, bank] = await Promise.all([
      insightsService.snapshot(tag),
      insightsService.recurring(tag).catch(() => null),
      userData.readChild(tag, 'perfilFinanceiro'),
      userData.readChild(tag, `entradas/${month}`),
      features.bankSync ? userData.readChild(tag, 'bancos') : null,
    ]);

    return {
      bank,
      bankAvailable: Boolean(bankService?.available?.()),
      incomesCents: Object.values(incomes || {}).reduce((sum, entry) => sum + toCents(entry?.valor), 0),
      monthLabel: snapshot.info.label,
      profile: profile || {},
      recurring,
      snapshot,
      todayIso: dateUtils.todayIso(now()),
    };
  }

  function salutation(said) {
    const { hour } = localDateParts(now(), timeZone);
    const byClock = hour >= 5 && hour < 12 ? 'bom dia' : hour >= 12 && hour < 18 ? 'boa tarde' : 'boa noite';
    const chosen = said || byClock;

    return {
      emoji: chosen === 'bom dia' ? '☀️' : chosen === 'boa tarde' ? '👋' : '🌙',
      text: `${chosen[0].toUpperCase()}${chosen.slice(1)}`,
    };
  }

  function monthLine(data) {
    const { breakdown, info } = data.snapshot;
    const month = MESES[info.date.getUTCMonth()];
    const budgetCents = toCents(data.profile?.orcamentoMensal);
    const share = data.incomesCents > 0
      ? ` (${percentOf(breakdown.totalCents, data.incomesCents)}% do que entrou)`
      : budgetCents > 0 ? ` (${percentOf(breakdown.totalCents, budgetCents)}% do orçamento)` : '';

    return `📅 ${month} até agora: *${formatCents(breakdown.totalCents)}* em ${breakdown.count} ${breakdown.count === 1 ? 'gasto' : 'gastos'}${share}.`;
  }

  // "Onde mais foi: Moradia R$ 1.200 · Alimentação R$ 460 (Mercado R$ 310, Delivery R$ 150)."
  function topCategoryLine(data) {
    const top = data.snapshot.breakdown.categories.slice(0, 2);

    if (!top.length) {
      return '';
    }

    const parts = top.map((category) => {
      const subs = category.subs.filter((sub) => sub.totalCents > 0).slice(0, 2);
      const detail = subs.length >= 2
        ? ` (${subs.map((sub) => `${sub.nome} ${formatCents(sub.totalCents)}`).join(', ')})`
        : '';

      return `${category.nome} ${formatCents(category.totalCents)}${detail}`;
    });

    return `${emojiFor(top[0].nome)} Onde mais foi: ${parts.join(' · ')}.`;
  }

  function shortcuts() {
    return [
      features.insights ? '_raio-x_' : '_resumo_',
      '_minhas dicas_',
      features.salaryPlan ? '_plano do salário_' : null,
      '_ajuda_',
    ].filter(Boolean).join(' · ');
  }

  async function greetingMessage(session, said) {
    const tag = sessionTag(session);
    const [prefs, data] = await Promise.all([readProfile(tag), gather(tag)]);
    const name = await nameFor(session, prefs);
    const focus = focusById(prefs.foco?.tipo);
    const hello = salutation(said);
    const lines = [`${hello.text}${name ? `, ${name}` : ''}! ${hello.emoji}`];
    const tips = buildTips({ ...data, features, focus, level: prefs.nivel || null });

    if (data.snapshot.breakdown.totalCents > 0) {
      lines.push(monthLine(data), topCategoryLine(data));
    }

    if (focus) {
      lines.push(`${focus.emoji} Seu foco: ${focus.rotulo}.`);
    }

    const main = tips.find((tip) => tip.id !== 'aprender') || tips[0];

    if (main) {
      lines.push(main.text);
    }

    lines.push('', `Posso te mostrar: ${shortcuts()}`);

    return lines.filter((line, index) => line !== '' || index > 0).join('\n');
  }

  async function tipsMessage(session) {
    const tag = sessionTag(session);
    const [prefs, data] = await Promise.all([readProfile(tag), gather(tag)]);
    const name = await nameFor(session, prefs);
    const focus = focusById(prefs.foco?.tipo);
    const tips = buildTips({ ...data, features, focus, level: prefs.nivel || null }).slice(0, MAX_TIPS);
    const lines = [`💡 *Dicas para você${name ? `, ${name}` : ''}*${focus ? ` (foco: ${focus.rotulo})` : ''}`, ''];

    tips.forEach((tip, index) => lines.push(`${index + 1}. ${tip.text}`));
    lines.push(
      '',
      `Feitas com os seus dados de ${data.monthLabel}.`,
      focus ? 'Para mudar o foco: _meu foco é montar reserva_' : 'Diga o seu foco e eu priorizo o que importa: _meu foco é sair das dívidas_'
    );

    return lines.join('\n');
  }

  async function preferencesMessage(session) {
    const tag = sessionTag(session);
    const [prefs, all, rules, name] = await Promise.all([
      readProfile(tag),
      userData.readChild(tag, 'preferencias'),
      userData.readChild(tag, 'regrasCategoria'),
      nameFor(session),
    ]);
    const focus = focusById(prefs.foco?.tipo);
    const lines = [
      '⚙️ *Suas preferências*',
      `Nome: ${name || 'não informado'} (_me chame de …_)`,
      `Nível: ${LEVELS[prefs.nivel]?.rotulo || 'não informado'} (_sou iniciante_ · _sou intermediário_ · _sou avançado_)`,
      `Foco: ${focus ? focus.rotulo : 'não definido'} (_meu foco é …_)`,
    ];

    if (features.personalities) {
      lines.push(`Personalidade: ${all?.personalidade?.id || 'padrão'} (_personalidades_)`);
    }

    lines.push(`Categorias que você me ensinou: ${Object.keys(rules || {}).length} (_minhas regras_)`);

    if (features.proactive || features.splits) {
      lines.push(`Lembretes: ${all?.lembretes?.silenciados === true ? 'silenciados' : 'ligados'}`);
    }

    if (all?.relatorioSemanal) {
      lines.push(`Relatório semanal: ${all.relatorioSemanal.ativo === true ? 'ligado' : 'desligado'}`);
    }

    if (features.bankSync) {
      const items = Object.keys((await userData.readChild(tag, 'bancos/itens')) || {}).length;

      lines.push(`Bancos conectados: ${items} (${items ? '_meus bancos_' : '_conectar banco_'})`);
    }

    lines.push('', 'Seus dados e a privacidade: _meus dados_');

    return lines.join('\n');
  }

  async function setName(session, value) {
    const tag = sessionTag(session);

    if (value === false) {
      return 'Não consegui usar esse nome. Envie só o nome, sem números. Exemplo: _me chame de Cris_';
    }

    await saveProfile(tag, { apelido: value });

    if (value === null) {
      const name = await nameFor(session, {});

      return `Combinado. Volto a usar o nome da conta${name ? ` (${name})` : ''}.`;
    }

    return `Combinado, ${value}! 👋 Vou te chamar assim daqui pra frente.`;
  }

  async function setLevel(session, level) {
    const tag = sessionTag(session);
    const info = LEVELS[level];

    await saveProfile(tag, { nivel: level });

    const lines = [`Anotado ✅ Nível: *${info.rotulo}*.`];

    if (features.education) {
      const education = (await userData.readChild(tag, 'preferencias/educacao')) || {};
      const done = Number(education.aula) || 0;

      // Quem já sabe o básico não precisa começar a trilha do zero.
      if (info.aula > 1 && done < info.aula - 1) {
        await userData.updateChild(tag, 'preferencias/educacao', { atualizadoEm: now().toISOString(), aula: info.aula - 1 });
        lines.push(`A trilha de aulas passa a começar na aula ${info.aula} (${getTopic(TRAIL[info.aula - 1]).rotulo}): _próxima aula_`);
      } else if (done < TRAIL.length) {
        lines.push(`Para aprender no seu ritmo: _próxima aula_ (aula ${done + 1} de ${TRAIL.length})`);
      }
    }

    if (features.conversationalAi) {
      lines.push(level === 'iniciante'
        ? 'Nas respostas da IA, vou explicar sem jargão.'
        : level === 'avancado' ? 'Nas respostas da IA, vou direto ao ponto.' : 'Nas respostas da IA, uso os termos mais comuns sem explicar cada um.');
    }

    return lines.join('\n');
  }

  async function setFocus(session, command) {
    const tag = sessionTag(session);

    if (command.value === null) {
      await saveProfile(tag, { foco: null });

      return 'Foco removido. As dicas voltam a seguir só os seus números.';
    }

    if (command.value === false) {
      return [
        'Não reconheci esse foco. Escolha um destes:',
        ...FOCUS.map((focus) => `${focus.emoji} _meu foco é ${focus.rotulo}_`),
      ].join('\n');
    }

    const focus = focusById(command.value);

    await saveProfile(tag, { foco: { desde: now().toISOString(), texto: String(command.raw || '').slice(0, 60), tipo: focus.id } });

    return [
      `${focus.emoji} Foco definido: *${focus.rotulo}*.`,
      'Vou priorizar isso nas dicas e na saudação. Para ver agora: _minhas dicas_',
    ].join('\n');
  }

  async function rulesMessage(tag) {
    const rules = Object.values((await userData.readChild(tag, 'regrasCategoria')) || {})
      .filter((rule) => rule?.termo && rule?.categoria)
      .sort((a, b) => String(a.termo).localeCompare(String(b.termo)));

    if (!rules.length) {
      return [
        'Você ainda não me ensinou nenhuma categoria.',
        'Exemplos: _uber é transporte_ · _sempre que aparecer petz use Pets_ · _mudar categoria do último gasto para Lazer_',
      ].join('\n');
    }

    return [
      '🏷️ *O que você me ensinou*',
      ...rules.map((rule) => `• ${rule.termo} → ${rule.categoria}`),
      '',
      `Para desfazer: _esquecer regra ${rules[0].termo}_`,
    ].join('\n');
  }

  function unknownCategoryMessage(raw) {
    return [
      `Não conheço a categoria "${String(raw).slice(0, 30)}".`,
      'Categorias: Alimentação, Moradia, Transporte, Saúde, Lazer, Educação, Roupas, Academia, Outros e as suas (_categorias_).',
      'Para criar uma nova: _adicionar categoria Pets_',
    ].join('\n');
  }

  async function monthExpenses(tag) {
    return await transactionStore.listMonthlyExpensesWithIds({ date: now(), group: DEFAULT_GROUP, user: tag });
  }

  // Troca a categoria nos registros do mês (e na cópia por telefone, quando existe).
  async function recategorize(tag, phone, expenses, category) {
    const month = dateUtils.monthKey(now());
    const cleanPhone = String(phone || '').replace(/\D/g, '');
    const copies = cleanPhone ? (await userData.read(`transactionsByUser/${cleanPhone}/${month}`)) || {} : {};
    const multipath = {};

    expenses.forEach((expense) => {
      multipath[`${userPath(tag)}/gastos/${month}/${expense.id}/cat`] = category;

      if (copies[expense.id]) {
        multipath[`transactionsByUser/${cleanPhone}/${month}/${expense.id}/cat`] = category;
      }
    });

    if (Object.keys(multipath).length) {
      await update(ref(db), multipath);
    }
  }

  async function saveRule(session, phone, command) {
    const tag = sessionTag(session);
    const category = resolveCategory(command.category, await customCategories(tag));

    if (!category) {
      return command.explicit ? unknownCategoryMessage(command.category) : null;
    }

    const term = cleanTerm(command.term);

    if (!term) {
      return command.explicit ? 'Não entendi qual palavra devo observar. Exemplo: _sempre que aparecer uber use Transporte_' : null;
    }

    const rules = (await userData.readChild(tag, 'regrasCategoria')) || {};

    if (!rules[term.id] && Object.keys(rules).length >= MAX_RULES) {
      return `Você já tem ${MAX_RULES} regras. Apague alguma antes: _minhas regras_`;
    }

    const changed = (await monthExpenses(tag)).filter((expense) => termMatches(expense.desc, term.text) && expense.cat !== category);
    const month = dateUtils.monthKey(now());
    // Categoria anterior de cada gasto alterado: "esquecer regra" devolve tudo como estava.
    const previous = Object.fromEntries(changed.slice(0, MAX_UNDO).map((expense) => [expense.id, expense.cat || 'Outros']));

    // Regra ensinada de novo no mesmo mês: vale a categoria original, não a da regra anterior.
    if (rules[term.id]?.desfazer?.mes === month) {
      Object.assign(previous, rules[term.id].desfazer.gastos || {});
    }

    await update(ref(db), {
      [`${userPath(tag)}/regrasCategoria/${term.id}`]: {
        categoria: category,
        criadoEm: now().toISOString(),
        termo: term.text,
        ...(Object.keys(previous).length ? { desfazer: { gastos: previous, mes: month } } : {}),
      },
    });
    await recategorize(tag, phone, changed, category);

    return [
      `Aprendi ✅ Sempre que aparecer *${term.text}*, vou usar *${category}*.`,
      changed.length ? `Também atualizei ${changed.length} gasto(s) deste mês.` : '',
      `Para desfazer: _esquecer regra ${term.text}_`,
    ].filter(Boolean).join('\n');
  }

  async function removeRule(tag, phone, rawTerm) {
    const term = cleanTerm(rawTerm);
    const rules = (await userData.readChild(tag, 'regrasCategoria')) || {};
    const id = term && rules[term.id]
      ? term.id
      : Object.keys(rules).find((key) => normalizeText(rules[key]?.termo) === normalizeText(rawTerm).trim());

    if (!id) {
      return `Não encontrei regra para "${String(rawTerm).slice(0, 30)}". Veja as suas: _minhas regras_`;
    }

    const rule = rules[id];
    const undo = rule.desfazer?.gastos && /^\d{4}_\d{1,2}$/.test(String(rule.desfazer.mes)) ? rule.desfazer : null;
    const multipath = { [`${userPath(tag)}/regrasCategoria/${id}`]: null };
    let restored = 0;

    // Devolve a categoria anterior aos gastos que a regra mudou e que ninguém mexeu depois.
    if (undo) {
      const cleanPhone = String(phone || '').replace(/\D/g, '');
      const [stored, copies] = await Promise.all([
        userData.readChild(tag, `gastos/${undo.mes}`),
        cleanPhone ? userData.read(`transactionsByUser/${cleanPhone}/${undo.mes}`) : null,
      ]);

      Object.entries(undo.gastos).forEach(([expenseId, category]) => {
        if (typeof category !== 'string' || !category || stored?.[expenseId]?.cat !== rule.categoria) {
          return;
        }

        multipath[`${userPath(tag)}/gastos/${undo.mes}/${expenseId}/cat`] = category;
        restored += 1;

        if (copies?.[expenseId]) {
          multipath[`transactionsByUser/${cleanPhone}/${undo.mes}/${expenseId}/cat`] = category;
        }
      });
    }

    await update(ref(db), multipath);

    return [
      `Regra esquecida ✅ "${rule.termo}" volta a ser classificado automaticamente.`,
      restored ? `Devolvi ${restored} gasto(s) à categoria de antes.` : '',
    ].filter(Boolean).join('\n');
  }

  async function recategorizeLast(session, phone, command) {
    const tag = sessionTag(session);
    const category = resolveCategory(command.category, await customCategories(tag));

    if (!category) {
      return command.explicit ? unknownCategoryMessage(command.category) : null;
    }

    const expenses = (await monthExpenses(tag))
      .sort((a, b) => String(b.createdAt || b.date || '').localeCompare(String(a.createdAt || a.date || '')));
    // "Último" é o último que a pessoa registrou; lançamento do banco só se não houver outro.
    const last = expenses.find((expense) => expense.origem !== 'banco') || expenses[0];

    if (!last) {
      return 'Não encontrei gasto registrado neste mês para mudar a categoria.';
    }

    if (last.cat === category) {
      return `O último gasto (${displayName(last.desc)}) já está em ${category}.`;
    }

    await recategorize(tag, phone, [last], category);

    const words = significantWords(cleanDescription(last.desc)).slice(0, 2).join(' ');

    return [
      `Categoria alterada ✅ ${displayName(last.desc)} (${formatMoney(last.value)}): ${last.cat || 'Outros'} → ${category}`,
      words ? `Para eu lembrar nas próximas: _sempre que aparecer ${words} use ${category}_` : '',
    ].filter(Boolean).join('\n');
  }

  async function process(session, text, { phone = null } = {}) {
    const command = parsePersonalCommand(text);

    if (!command) {
      return null;
    }

    const tag = sessionTag(session);

    switch (command.action) {
      case 'thanks': {
        const name = await nameFor(session);

        return `De nada${name ? `, ${name}` : ''}! 💚 Precisando, é só chamar.`;
      }
      case 'closing':
        return 'Fechado! 👍';
      case 'greeting':
        return await greetingMessage(session, command.said);
      case 'preferences':
        return await preferencesMessage(session);
      case 'tips':
        return await tipsMessage(session);
      case 'name':
        return await setName(session, command.value);
      case 'level':
        return await setLevel(session, command.value);
      case 'focus':
        return await setFocus(session, command);
      case 'focus-view': {
        const focus = focusById((await readProfile(tag)).foco?.tipo);

        return focus
          ? `${focus.emoji} Seu foco: *${focus.rotulo}*. Para mudar: _meu foco é …_ · Para tirar: _remover foco_`
          : 'Você ainda não definiu um foco. Exemplo: _meu foco é sair das dívidas_';
      }
      case 'rules':
        return await rulesMessage(tag);
      case 'rule-remove':
        return await removeRule(tag, phone, command.term);
      case 'last':
        return await recategorizeLast(session, phone, command);
      case 'rule':
        return await saveRule(session, phone, command);
      default:
        return null;
    }
  }

  // Depois de todos os outros comandos: "ifood é lazer" só vale se a categoria existir.
  async function processShortRule(session, text, { phone = null } = {}) {
    const command = parseShortRule(text);

    if (!command) {
      return null;
    }

    return command.action === 'last'
      ? await recategorizeLast(session, phone, command)
      : await saveRule(session, phone, command);
  }

  return {
    nameFor,
    preferredName,
    process,
    processShortRule,
    promptHint,
  };
}

module.exports = {
  FOCUS,
  LEVELS,
  buildTips,
  cleanName,
  createPersonalizationService,
  parsePersonalCommand,
  parseShortRule,
  resolveFocus,
  termMatches,
};
