'use strict';

const { formatMoney, formatPercent, normalizedCommand } = require('./finance-utils');
const { sessionTag } = require('./user-data');

const DEFAULT_PERSONALITY = 'equilibrado';

// A personalidade é uma preferência da pessoa sobre o jeito da conversa. Ela segue para a IA como
// informação (`prompt` e `descricao`), e é a IA que escreve: não há aberturas, encerramentos nem
// frases prontas por personalidade. Cálculos, permissões, segurança e política de investimento são
// idênticos para todas, e os textos automáticos do servidor são iguais para todo mundo.
const PERSONALITIES = {
  equilibrado: {
    aliases: ['equilibrado', 'equilibrada', 'neutro', 'padrao', 'normal'],
    descricao: 'amigável e neutro',
    emoji: '🙂',
    nome: 'Equilibrado',
    prompt: 'Tom amigável, neutro e claro. Frases curtas.',
  },
  economico: {
    aliases: ['economico', 'economica', 'econ', 'poupador', 'mao de vaca'],
    descricao: 'firme quando um gasto prejudica orçamento ou meta',
    emoji: '🧮',
    nome: 'Econômico',
    prompt: 'Tom firme e objetivo sobre impacto no orçamento e nas metas definidas pelo usuário. Nunca julgue moralmente o gasto; explique o impacto em números já calculados.',
  },
  estrategista: {
    aliases: ['estrategista', 'estrategico', 'estrategica', 'analitico', 'analitica'],
    descricao: 'analítico, elegante e objetivo',
    emoji: '♟️',
    nome: 'Estrategista',
    prompt: 'Tom analítico, elegante e objetivo. Estruture em cenário, prioridade e próximo passo.',
  },
  motivador: {
    aliases: ['motivador', 'motivadora', 'animado', 'animada', 'coach'],
    descricao: 'celebra progresso e incentiva constância',
    emoji: '🚀',
    nome: 'Motivador',
    prompt: 'Tom encorajador: celebre progresso real e incentive constância, sem exageros nem promessas.',
  },
  professor: {
    aliases: ['professor', 'professora', 'didatico', 'didatica', 'explicativo'],
    descricao: 'explica conceitos de forma didática',
    emoji: '📚',
    nome: 'Professor',
    prompt: 'Tom didático: explique conceitos em linguagem simples, com um exemplo curto quando útil.',
  },
  sincerao: {
    aliases: ['sincerao', 'sincero', 'sincera', 'sincerona', 'direto', 'direta'],
    descricao: 'direto e bem-humorado, sem insultar ou humilhar',
    emoji: '😎',
    nome: 'Sincerão',
    prompt: 'Tom direto e bem-humorado, sem ironia ofensiva, sem insultos, sem humilhar e sem julgamento moral.',
  },
};

// Vocabulário proibido em qualquer personalidade (insultos ou julgamento moral).
const FORBIDDEN_WORDS = [
  'burro',
  'idiota',
  'irresponsavel',
  'vergonha',
  'otario',
  'fracassado',
  'inutil',
  'desnecessario',
  'superfluo',
];

function levenshtein(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const matrix = Array.from({ length: rows }, (_, i) => [i, ...Array(cols - 1).fill(0)]);

  for (let j = 1; j < cols; j++) {
    matrix[0][j] = j;
  }

  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }

  return matrix[a.length][b.length];
}

function resolvePersonality(value) {
  const text = normalizedCommand(value).replace(/^(o|a|modo|personalidade)\s+/, '').trim();

  if (!text) {
    return null;
  }

  for (const [id, personality] of Object.entries(PERSONALITIES)) {
    if (personality.aliases.includes(text)) {
      return id;
    }
  }

  let best = null;

  for (const [id, personality] of Object.entries(PERSONALITIES)) {
    for (const alias of personality.aliases) {
      const distance = levenshtein(text, alias);

      // Tolerância a erro de digitação proporcional ao tamanho da palavra.
      const tolerance = alias.length >= 8 ? 2 : alias.length >= 5 ? 1 : 0;

      if (distance <= tolerance && (!best || distance < best.distance)) {
        best = { distance, id };
      }
    }
  }

  return best?.id || null;
}

function parsePersonalityCommand(text) {
  const command = normalizedCommand(text);

  if (/^(?:(?:(?:quero )?(?:mudar|trocar|alterar|escolher|definir|ver|listar)(?: (?:de|a|minha))* |quais (?:sao )?(?:as )?)?personalidades?|modos)$/.test(command)) {
    return { action: 'list' };
  }

  if (/^(minha personalidade|qual (e )?minha personalidade|personalidade atual)$/.test(command)) {
    return { action: 'current' };
  }

  let match = command.match(/^(?:testar|teste|exemplo(?: de)?|como fala o|como fala a|mostrar)\s+(?:a\s+)?(?:personalidade\s+|modo\s+)?(.+)$/);

  if (match && (/personalidade|modo/.test(command) || resolvePersonality(match[1]))) {
    return { action: 'test', personality: resolvePersonality(match[1]), raw: match[1] };
  }

  match = command.match(/^(?:mudar|trocar|alterar|usar|escolher|definir|ativar)\s+(?:minha\s+)?(?:a\s+)?(?:personalidade|modo)\s+(?:para\s+|pra\s+)?(.+)$/) ||
    command.match(/^(?:quero|prefiro)\s+(?:o\s+|a\s+)?(?:modo|personalidade)\s+(.+)$/) ||
    command.match(/^(?:personalidade|modo)\s+(.+)$/) ||
    command.match(/^(?:fala|fale)\s+(?:comigo\s+)?(?:como|no modo)\s+(?:o\s+|a\s+)?(.+)$/);

  if (match) {
    return { action: 'set', personality: resolvePersonality(match[1]), raw: match[1] };
  }

  return null;
}

function listMessage(currentId) {
  return [
    'Personalidades disponíveis:',
    ...Object.entries(PERSONALITIES).map(([id, item], index) =>
      `${index + 1}. ${item.emoji} ${item.nome} — ${item.descricao}${id === currentId ? ' (atual)' : ''}`),
    '',
    'Para trocar: _mudar personalidade para professor_',
    'Para saber mais sobre uma delas: _testar personalidade sincerão_',
  ].join('\n');
}

function personalityOf(id) {
  return PERSONALITIES[id] || PERSONALITIES[DEFAULT_PERSONALITY];
}

function promptStyle(id) {
  const personality = personalityOf(id);

  return [
    `Personalidade: ${personality.nome}. ${personality.prompt}`,
    'A personalidade altera apenas o tom. Não mude números, cálculos, regras de segurança nem a política de investimento.',
    'Nunca insulte, humilhe ou faça julgamento moral de gastos.',
  ].join('\n');
}

// Comentário do Econômico: só existe quando o usuário definiu orçamento, meta ou
// prioridade, e descreve o impacto objetivo já calculado.
function economicoComment(id, impact = {}) {
  if (id !== 'economico') {
    return '';
  }

  const hasBudget = Number(impact.orcamentoMensal) > 0;
  const hasGoal = Number(impact.valorMeta) > 0;
  const hasPriority = Array.isArray(impact.prioridades) && impact.prioridades.length > 0;

  if (!hasBudget && !hasGoal && !hasPriority) {
    return '';
  }

  if (hasBudget) {
    const used = Number(impact.totalMes) / Number(impact.orcamentoMensal) * 100;

    if (used >= 80) {
      const remaining = Number(impact.orcamentoMensal) - Number(impact.totalMes);

      return remaining >= 0
        ? `Impacto: com esse gasto você usou ${formatPercent(used)} do orçamento do mês. Restam ${formatMoney(remaining)}.`
        : `Impacto: com esse gasto o mês passou ${formatMoney(Math.abs(remaining))} do orçamento definido (${formatPercent(used)}).`;
    }
  }

  if (hasGoal && Number(impact.faltaParaMeta) > 0) {
    return `Impacto na meta: faltam ${formatMoney(impact.faltaParaMeta)} para guardar os ${formatMoney(impact.valorMeta)} que você planejou.`;
  }

  if (hasPriority && !hasBudget && !hasGoal) {
    return `Lembrete da sua prioridade: ${impact.prioridades[0]}. Esse gasto reduz o valor disponível para ela neste mês.`;
  }

  return '';
}

function containsForbiddenWord(text) {
  const normalized = normalizedCommand(text);

  return FORBIDDEN_WORDS.some((word) => new RegExp(`\\b${word}\\b`).test(normalized));
}

function createPersonalityService({
  now = () => new Date(),
  remember = async () => {},
  userData,
}) {
  async function getPersonality(sessionOrTag) {
    const tag = typeof sessionOrTag === 'string' ? sessionOrTag : sessionTag(sessionOrTag);
    const preference = tag ? await userData.readChild(tag, 'preferencias/personalidade') : null;
    const id = preference?.id;

    return PERSONALITIES[id] ? id : DEFAULT_PERSONALITY;
  }

  async function process(session, text) {
    const command = parsePersonalityCommand(text);

    if (!command) {
      return null;
    }

    const tag = sessionTag(session);
    const current = await getPersonality(tag);

    if (command.action === 'list') {
      return listMessage(current);
    }

    if (command.action === 'current') {
      const personality = personalityOf(current);

      return `Sua personalidade atual: ${personality.emoji} ${personality.nome} — ${personality.descricao}.`;
    }

    if (!command.personality) {
      return [
        `Não reconheci a personalidade "${command.raw}".`,
        '',
        listMessage(current),
      ].join('\n');
    }

    const personality = personalityOf(command.personality);

    if (command.action === 'test') {
      return [
        `${personality.emoji} ${personality.nome}: ${personality.descricao}.`,
        'Não tenho frase pronta para mostrar: quem escreve é a IA, seguindo o jeito que você escolher.',
        '',
        `Para usar: _mudar personalidade para ${personality.nome.toLowerCase()}_`,
      ].join('\n');
    }

    await remember({ tag }, ['preferencias/personalidade']);
    await userData.updateChild(tag, 'preferencias/personalidade', {
      id: command.personality,
      atualizadoEm: now().toISOString(),
    });

    return [
      `Personalidade trocada para ${personality.emoji} ${personality.nome} ✅`,
      'Vale para as respostas escritas pela IA. Avisos, relatórios e cálculos automáticos continuam iguais para todo mundo.',
    ].join('\n');
  }

  return {
    getPersonality,
    process,
  };
}

module.exports = {
  DEFAULT_PERSONALITY,
  FORBIDDEN_WORDS,
  PERSONALITIES,
  containsForbiddenWord,
  createPersonalityService,
  economicoComment,
  parsePersonalityCommand,
  promptStyle,
  resolvePersonality,
};
