'use strict';

const { TRAIL, getTopic } = require('./education-topics');
const { buildPlan } = require('./financial-planner');
const { formatShort, normalizedCommand, toCents } = require('./finance-utils');
const { compareBreakdowns, findCategory } = require('./spending-insights');
const { normalizeText } = require('./text-utils');
const { sessionTag } = require('./user-data');

// O jeito de cada pessoa: como quer ser chamada, quanto já sabe de finanças e o foco do momento.
// As dicas saem dos números dela, sem IA. Regras de categoria são do `category-learning-service`.
const NODE = 'preferencias/perfil';
const MAX_TIPS = 4;
const FOCUS_BONUS = 40;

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
    dicas: ['divida', 'orcamento'],
    emoji: '🧯',
    id: 'dividas',
    pattern: /\b(divida|dividas|endividad|nome sujo|limpar (o )?nome|negativad|rotativo|cheque especial|emprestimo)/,
    rotulo: 'sair das dívidas',
    tema: 'dividas',
  },
  {
    dicas: ['delivery', 'assinaturas', 'reserva'],
    emoji: '🎯',
    id: 'objetivo',
    pattern: /\b(viagem|viajar|carro|moto|casa|apartamento|imovel|casamento|faculdade|intercambio|celular|notebook|festa|reforma|comprar|juntar (dinheiro )?(para|pra))/,
    rotulo: 'juntar para um objetivo',
    tema: 'metas',
  },
  {
    dicas: ['reserva', 'orcamento'],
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

function parsePersonalCommand(text) {
  const original = String(text || '').trim();
  const command = normalizedCommand(original);

  if (/^(minhas preferencias|preferencias|minhas configuracoes|configuracoes|como voce me conhece)$/.test(command)) {
    return { action: 'preferences' };
  }

  if (/^(minhas dicas|dicas (?:para|pra) mim|me de dicas|me da dicas|(?:o que|como|onde) (?:eu )?posso melhorar|como (?:estao|andam|vao) (?:as )?minhas financas|(?:meu )?diagnostico)$/.test(command)) {
    return { action: 'tips' };
  }

  if (/^(?:esquecer|esqueca|esquece|apagar|remover) (?:o )?meu (?:nome|apelido)$/.test(command)) {
    return { action: 'name', value: null };
  }

  const named = original.match(/^(?:pode\s+)?me\s+cham(?:e|a|ar)\s+de\s+(.+)$/i) || original.match(/^quero\s+ser\s+chamad[oa]\s+de\s+(.+)$/i) ||
    original.match(/^me\s+chamo\s+(.+)$/i) || original.match(/^meu\s+nome\s+(?:é|e|eh)\s+(.+)$/i);

  if (named) {
    return { action: 'name', value: cleanName(named[1]) || false };
  }

  const level = command.match(/^(?:eu )?sou (?:bem |um |uma |meio )?(iniciante|leig[oa]|novat[oa]|intermediari[oa]|avancad[oa]|experiente)(?: (?:em|com|no|nisso|nesse) .*)?$/) ||
    command.match(/^(?:meu )?nivel (?:e |eh )?(iniciante|basico|intermediario|avancado)$/);

  if (level) {
    return { action: 'level', value: LEVEL_WORDS[level[1]] };
  }

  if (/^(?:explique|explica|fale|fala|responda|responde) (?:de (?:forma|um jeito) )?(?:mais )?(?:simples|facil)$/.test(command) ||
    /^nao (?:entendo|sei) (?:nada|quase nada) (?:de|sobre) (?:investimentos?|financas|dinheiro|economia)$/.test(command)) {
    return { action: 'level', value: 'iniciante' };
  }

  if (/^(?:qual (?:e )?(?:o )?)?meu foco$/.test(command)) {
    return { action: 'focus-view' };
  }

  if (/^(?:remover|apagar|tirar|esquecer) (?:o )?(?:meu )?foco$/.test(command)) {
    return { action: 'focus', value: null };
  }

  const focus = command.match(/^(?:meu )?foco (?:agora |principal |atual )?(?:e |eh |: ?)?(.+)$/) || command.match(/^quero focar em (.+)$/);

  return focus ? { action: 'focus', value: resolveFocus(focus[1])?.id || false } : null;
}

const percentOf = (part, total) => (total > 0 ? Math.round((part / total) * 100) : 0);

// Dicas com os números da própria pessoa, da mais urgente para a menos.
function buildTips({ canConnectBank = false, features = {}, focus = null, level = null, situation, snapshot, subscriptions = [] }) {
  const { breakdown, info, previousBreakdown } = snapshot;
  const { incomeCents, profile, surplusCents } = situation;
  const plan = buildPlan(profile);
  const totalCents = breakdown.totalCents;
  const budgetCents = toCents(profile.orcamentoMensal);
  const tips = [];
  const add = (id, score, text) => tips.push({ id, score: score + (focus?.dicas.includes(id) ? FOCUS_BONUS : 0), text });

  if (!totalCents) {
    add('sem_dados', 95, `📝 Ainda não tenho gastos seus em ${info.label}. Anote do seu jeito: *gastei 30 no mercado*.`);
  }

  if (plan.dividasCarasTotal > 0) {
    add('divida', 90, `🧯 Você tem ${formatShort(toCents(plan.dividasCarasTotal))} em dívida cara. Pagar essa dívida rende mais do que qualquer investimento: *quanto eu devo?*`);
  }

  if (budgetCents > 0 && totalCents > 0) {
    const used = percentOf(totalCents, budgetCents);
    const daysLeft = info.daysInMonth - info.dayOfMonth;

    if (totalCents >= budgetCents) {
      add('orcamento', 85, `🚨 O orçamento de ${formatShort(budgetCents)} já acabou (${used}% usado). Até o fim do mês, só o essencial.`);
    } else if (used > percentOf(info.dayOfMonth, info.daysInMonth) + 10 && daysLeft > 0) {
      add('orcamento', 65, `⏱️ Você já usou ${used}% do orçamento. Para fechar dentro dele, gaste até ${formatShort(Math.floor((budgetCents - totalCents) / daysLeft))} por dia.`);
    }
  } else if (totalCents > 0) {
    add('orcamento', 20, '🎯 Quer um limite para o mês? *montar orçamento*');
  }

  if (!incomeCents) {
    add('renda', 60, '💰 Me conte quanto você ganha e eu digo quanto dá para gastar e guardar: *recebo 3000 todo dia 5*.');
  } else if (surplusCents !== null && surplusCents < 0) {
    add('sobra', 80, `⚠️ Nos últimos meses você gastou uns ${formatShort(-surplusCents)} a mais do que ganha por mês. Comece por aqui: *onde posso economizar?*`);
  } else if (surplusCents > 0) {
    add('sobra', 45, `💵 Costumam sobrar uns ${formatShort(surplusCents)} por mês. Dê um destino antes que suma: *quanto devo guardar?*`);
  }

  if (plan.essenciais > 0 && plan.reservaMeta > 0 && plan.reservaAtual < plan.reservaMeta) {
    add('reserva', 60, `🛟 Sua reserva está em ${percentOf(plan.reservaAtual, plan.reservaMeta)}% da meta de ${formatShort(toCents(plan.reservaMeta))}. Para juntar mais: *quanto devo guardar?*`);
  } else if (!(plan.reservaMeta > 0)) {
    add('reserva', 30, '🛟 Ter uma reserva para imprevistos vem antes de investir. Veja a sua: *minha reserva de emergência*');
  } else if (!plan.dividasCarasTotal) {
    add('investir', 45, '📈 Reserva completa e sem dívida cara: agora é investir um pouco todo mês. *como investir*');
  }

  const [rising] = compareBreakdowns(breakdown, previousBreakdown).categories;

  if (rising && rising.anteriorCents > 0 && rising.deltaCents >= 5000 && rising.deltaCents >= rising.anteriorCents * 0.2) {
    add('subiu', 55, `📈 ${rising.nome} subiu ${formatShort(rising.deltaCents)} em relação a ${info.previousLabel}, no mesmo período.${features.insights ? ` O que mudou: *detalhar ${rising.nome.toLowerCase()}*` : ''}`);
  }

  const food = findCategory(breakdown, 'Alimentação');
  const delivery = food?.subs.find(({ nome }) => nome === 'Delivery');

  if (delivery && delivery.totalCents >= 10000 && delivery.totalCents >= food.totalCents * 0.3) {
    add('delivery', 50, `🛵 Delivery levou ${formatShort(delivery.totalCents)} em ${delivery.count} ${delivery.count === 1 ? 'pedido' : 'pedidos'}, ${percentOf(delivery.totalCents, food.totalCents)}% da sua alimentação. Cada pedido a menos deixa uns ${formatShort(Math.round(delivery.totalCents / delivery.count))} com você.`);
  }

  const others = findCategory(breakdown, 'Outros');

  if (others && others.totalCents >= 10000 && others.totalCents >= totalCents * 0.2) {
    add('outros', 40, `🏷️ ${formatShort(others.totalCents)} estão em *Outros*. Para eu acertar as categorias: *organizar categorias*`);
  }

  const monthlyCents = subscriptions.reduce((sum, { cents }) => sum + cents, 0);

  if (subscriptions.length >= 2 && monthlyCents >= 5000) {
    add('assinaturas', 40, `🔁 Você paga ${subscriptions.length} assinaturas, ${formatShort(monthlyCents)} por mês. Usa todas? *minhas assinaturas*`);
  }

  if (canConnectBank) {
    add('banco', 25, '🏦 Conecte seu banco e eu trago as compras, sem você digitar uma por uma: *conectar banco*');
  }

  if (features.education) {
    const topic = getTopic(focus?.tema || (level === 'avancado' ? 'diversificacao' : level === 'intermediario' ? 'renda-fixa' : 'orcamento'));

    add('aprender', 15, `📚 Leitura de 1 minuto para o seu momento: *o que é ${topic.rotulo}?*`);
  }

  return tips.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

function createPersonalizationService({ canConnectBank = async () => false, features = {}, financeData, insights, loadSituation, subscriptions }) {
  const readProfile = async (tag) => (await financeData.read(tag, NODE)) || {};

  // Só como a IA deve falar. Nome e foco não vão para ela.
  async function promptStyle(tag) {
    return LEVELS[(await readProfile(tag)).nivel]?.estilo || '';
  }

  async function tipsMessage(session, phone) {
    const tag = sessionTag(session);
    const [prefs, snapshot, situation, recurring, isOffer] = await Promise.all([
      readProfile(tag), insights.snapshot(tag), loadSituation(tag), subscriptions.list(tag), canConnectBank(session, phone),
    ]);
    const focus = focusById(prefs.foco);
    const tips = buildTips({
      canConnectBank: isOffer, features, focus, level: prefs.nivel, situation, snapshot,
      subscriptions: recurring.filter(({ grupo }) => grupo === 'assinatura'),
    }).slice(0, MAX_TIPS);

    return [
      `💡 *Dicas para você${prefs.apelido ? `, ${prefs.apelido}` : ''}*${focus ? ` (foco: ${focus.rotulo})` : ''}`,
      '',
      ...tips.map(({ text }, index) => `${index + 1}. ${text}`),
      '',
      focus ? 'Para mudar o foco: *meu foco é montar reserva*' : 'Diga o seu foco e eu começo pelo que importa: *meu foco é sair das dívidas*',
    ].join('\n');
  }

  async function preferencesMessage(tag, session) {
    const prefs = await readProfile(tag);
    const focus = focusById(prefs.foco);

    return [
      '⚙️ *Suas preferências*',
      `• Nome: ${prefs.apelido || session.name || 'não informado'} · mudar: *me chame de Cris*`,
      `• Nível: ${LEVELS[prefs.nivel]?.rotulo || 'não informado'} · mudar: *sou iniciante*, *sou intermediário* ou *sou avançado*`,
      `• Foco: ${focus?.rotulo || 'não definido'} · mudar: *meu foco é começar a investir*`,
      ...(features.personalities ? ['• Jeito de falar: *personalidades*'] : []),
      '• Categorias que você me ensinou: *minhas regras*',
    ].join('\n');
  }

  async function setLevel(tag, level) {
    const { aula, rotulo } = LEVELS[level];
    const done = features.education ? Number(await financeData.read(tag, 'preferencias/educacao/aula')) || 0 : 0;
    // Quem já sabe o básico não precisa começar a trilha do zero.
    const skips = features.education && done < aula - 1;

    await financeData.note(tag, { [`${NODE}/nivel`]: level, ...(skips ? { 'preferencias/educacao/aula': aula - 1 } : {}) });

    return [
      `Anotado ✅ Nível: *${rotulo}*.`,
      ...(skips ? [`Suas aulas passam a começar na ${aula}ª: *próxima aula*`] : features.education ? ['Para aprender no seu ritmo: *próxima aula*'] : []),
    ].join('\n');
  }

  async function setFocus(tag, value) {
    if (value === false) {
      return ['Não reconheci esse foco. Escolha um destes:', ...FOCUS.map(({ emoji, rotulo }) => `${emoji} *meu foco é ${rotulo}*`)].join('\n');
    }

    await financeData.note(tag, { [`${NODE}/foco`]: value });

    if (!value) {
      return 'Foco removido. As dicas voltam a seguir só os seus números.';
    }

    const { emoji, rotulo } = focusById(value);

    return `${emoji} Foco definido: *${rotulo}*. As dicas começam por ele: *minhas dicas*`;
  }

  async function setName(tag, value) {
    if (value === false) {
      return 'Não consegui usar esse nome. Envie só o nome, sem números: *me chame de Cris*';
    }

    await financeData.note(tag, { [`${NODE}/apelido`]: value });

    return value ? `Combinado, ${value}! 👋 Vou te chamar assim.` : 'Combinado, esqueci esse nome.';
  }

  async function process(session, phone, text) {
    const command = parsePersonalCommand(text);

    if (!command) {
      return null;
    }

    const tag = sessionTag(session);
    const actions = {
      focus: async () => await setFocus(tag, command.value),
      'focus-view': async () => {
        const focus = focusById((await readProfile(tag)).foco);

        return focus ? `${focus.emoji} Seu foco: *${focus.rotulo}*. Para tirar: *remover foco*` : 'Você ainda não definiu um foco. Exemplo: *meu foco é sair das dívidas*';
      },
      level: async () => await setLevel(tag, command.value),
      name: async () => await setName(tag, command.value),
      preferences: async () => await preferencesMessage(tag, session),
      tips: async () => await tipsMessage(session, phone),
    };

    return await actions[command.action]();
  }

  return { nameOf: async (tag) => (await readProfile(tag)).apelido || '', process, promptStyle };
}

module.exports = { buildTips, createPersonalizationService, parsePersonalCommand };
