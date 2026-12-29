'use strict';

const {
  COMPARISONS,
  EDUCATIONAL_NOTE,
  GROUPS,
  TIPS,
  TOPICS,
  TRAIL,
  getTopic,
  normalizeTerm,
  topicLines,
} = require('./education-topics');
const { formatMoney, normalizedCommand } = require('./finance-utils');
const { incomeInfo, normalizeDebts, reserveMonths } = require('./financial-planner');
const { isExplicitResearchRequest } = require('./investment-research-service');
const { sessionTag } = require('./user-data');

const MAX_QUESTION_LENGTH = 160;
const DEBT_LABELS = { cartao: 'cartão', emprestimo: 'empréstimo', outra: 'outro tipo' };
const LEADING_WORDS = /^(?:(?:o|a|os|as|um|uma|uns|umas|esse|essa|esses|essas|este|esta|tal de|tal do|tal da|meu|minha|do|da|de|no|na|em|sobre|que e|que sao|ter|fazer|usar|um tal de)\s+)+/;
const TRAILING_WORDS = /\s+(?:mesmo|afinal|exatamente|na pratica|por favor|pfv|pf|pra mim|para mim|ai|hoje|agora|atualmente|no brasil)$/;
const VAGUE_QUERY = /^(isso|isto|aquilo|esse|essa|este|esta|ele|ela|que|o que|nada|tudo|algo|voce|vc)$/;

// Perguntas de explicação: o grupo capturado é o assunto.
const EXPLAIN_PATTERNS = [
  /^(?:me\s+)?(?:explica|explique|explicar|ensina|ensine|esclarece)(?:\s+(?:me|ai|pra mim|para mim|melhor))?\s+(?:o que (?:e|sao|significa)\s+|como funcionam?\s+|sobre\s+)?(.+)$/,
  /^(?:o que|oq|o q|q|que)\s+(?:e|sao|seria|seriam|significa|quer dizer|vem a ser)\s+(.+)$/,
  /^como\s+(?:e que\s+)?(?:funcionam?|funcionaria)\s+(.+)$/,
  /^(?:pra|para)\s+que\s+servem?\s+(.+)$/,
  /^(?:quero|queria|gostaria de|preciso)\s+(?:entender|saber|aprender|conhecer)\s+(?:mais\s+)?(?:sobre\s+|o que (?:e|sao)\s+|como funcionam?\s+)?(.+)$/,
  /^(?:fale|fala|me fale|me fala|conta|me conta|me diz|me diga)\s+(?:mais\s+)?(?:sobre|de)\s+(.+)$/,
  /^(?:significado|definicao|conceito)\s+de\s+(.+)$/,
  /^(?:tenho\s+)?(?:uma\s+)?duvidas?\s+(?:sobre|com|de|em)\s+(.+)$/,
  /^(?:vale a pena|compensa|e bom|e seguro|e arriscado|e confiavel)\s+(?:(?:investir|aplicar|deixar (?:o )?dinheiro)\s+(?:em|no|na|nos|nas)\s+)?(.+)$/,
  /^(?:devo|deveria|posso|da pra|da para)\s+(?:investir|aplicar)\s+(?:em|no|na|nos|nas)\s+(.+)$/,
  /^como\s+(?:investir|aplicar|investe|invisto|aplico|comprar|compro)\s+(?:em|no|na|nos|nas)\s+(.+)$/,
  /^(?:quanto rende[m]?|qual (?:e )?o rendimento d[aeo]s?|qual (?:e )?a rentabilidade d[aeo]s?)\s+(.+)$/,
  /^(.+?)\s+(?:o que e|oq e|como funciona|vale a pena|e seguro|e bom|compensa)$/,
];
const DIFFERENCE_PATTERN = /^(?:qual\s+)?(?:e\s+)?(?:a\s+)?diferenca\s+(?:entre|de|do|da)\s+(.+?)\s+(?:e|ou|para|pra|pro)\s+(?:o\s+|a\s+)?(.+)$/;
const CHOICE_PATTERN = /^(.+?)\s+(?:ou|vs|versus|x)\s+(.+)$/;
const MENU_PATTERN = /^(aprender|aulas|temas|educacao financeira|quero aprender|(?:quero|queria) aprender (?:sobre |mais sobre )?(?:dinheiro|financas|investimentos?|educacao financeira)|me ensina (?:sobre )?(?:dinheiro|financas|investimentos?)|o que (?:voce|vc) (?:explica|ensina|sabe explicar)|lista de temas|ver temas|trilha|minha trilha|trilha de aulas)$/;
const NEXT_PATTERN = /^(proxima aula|proxima licao|proxima|continuar (?:a )?(?:aula|aulas|trilha)|comecar (?:a )?(?:trilha|aulas|aula)|iniciar (?:a )?(?:trilha|aulas)|quero a proxima aula)$/;
const RESET_PATTERN = /^(reiniciar|recomecar|zerar) (?:a |as )?(?:trilha|aulas)$/;
const TIP_PATTERN = /^(dica do dia|dica de hoje|dica financeira|me da uma dica|uma dica|dica|dica de dinheiro)$/;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanQuery(value) {
  let text = normalizeTerm(value)
    .replace(/["'“”‘’()]/g, ' ')
    .replace(/[?!,;:]+/g, ' ')
    .replace(/\.(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let previous;

  do {
    previous = text;
    text = text.replace(LEADING_WORDS, '').replace(TRAILING_WORDS, '').trim();
  } while (text !== previous);

  return text;
}

const TERM_INDEX = TOPICS.flatMap((topic) => topic.terms.map((term) => ({
  bare: topic.bare.includes(term),
  regex: new RegExp(`(?:^|[^a-z0-9])${escapeRegex(term)}(?:s|es)?(?:[^a-z0-9]|$)`),
  start: new RegExp(`^${escapeRegex(term)}(?:s|es)?(?:[^a-z0-9]|$)`),
  end: new RegExp(`(?:^|[^a-z0-9])${escapeRegex(term)}(?:s|es)?$`),
  term,
  topic,
}))).sort((a, b) => b.term.length - a.term.length);

// Procura o tema citado em um texto. anchor limita ao começo ou ao fim do trecho.
function findTopicIn(text, { anchor = null, bareOnly = false, exact = false } = {}) {
  const query = cleanQuery(text);

  if (!query) {
    return null;
  }

  for (const entry of TERM_INDEX) {
    if (bareOnly && !entry.bare) {
      continue;
    }

    if (exact) {
      if (entry.term === query) {
        return entry.topic;
      }

      continue;
    }

    const regex = anchor === 'start' ? entry.start : anchor === 'end' ? entry.end : entry.regex;

    if (regex.test(query)) {
      return entry.topic;
    }
  }

  return null;
}

function comparisonEntry(a, b) {
  return COMPARISONS.find(({ par }) => par.includes(a.id) && par.includes(b.id) && a.id !== b.id) || null;
}

function pairTopic(a, b) {
  return TOPICS.find((topic) => (topic.pares || []).some((pair) => pair.includes(a.id) && pair.includes(b.id))) || null;
}

function resolveChoice(left, right, { strict }) {
  const a = (strict ? null : findTopicIn(left, { anchor: 'end' })) || findTopicIn(left, { exact: true });
  const b = (strict ? null : findTopicIn(right, { anchor: 'start' })) || findTopicIn(right, { exact: true });

  if (!a || !b) {
    return null;
  }

  if (a.id === b.id) {
    return { topic: a, type: 'topic' };
  }

  const dedicated = pairTopic(a, b);

  if (dedicated) {
    return { topic: dedicated, type: 'topic' };
  }

  return { a, b, entry: comparisonEntry(a, b), type: 'comparison' };
}

// Identifica o que a mensagem pergunta. Retorna { type, ... } ou null.
// Com `strict`, só quando o tema é a pergunta inteira: "vale a pena largar o aluguel e financiar?"
// fala de financiamento, mas pede uma opinião sobre o caso da pessoa.
function matchQuestion(text, { strict = false } = {}) {
  const command = normalizedCommand(text).replace(/[,;:]+/g, ' ').replace(/\s+/g, ' ').trim();

  if (!command || command.length > MAX_QUESTION_LENGTH) {
    return null;
  }

  for (const topic of TOPICS) {
    if ((topic.gatilhos || []).some((pattern) => pattern.test(command))) {
      return { topic, type: 'topic' };
    }
  }

  let match = command.match(DIFFERENCE_PATTERN);

  if (match) {
    const choice = resolveChoice(match[1], match[2], { strict });

    if (choice) {
      return choice;
    }
  }

  match = command.match(CHOICE_PATTERN);

  if (match) {
    const choice = resolveChoice(match[1], match[2], { strict });

    if (choice) {
      return choice;
    }
  }

  // Mensagem que é só o nome do tema ("CDB?", "a reserva de emergência").
  const bare = command.replace(/^(?:o|a|os|as|um|uma)\s+/, '');
  const exact = TERM_INDEX.find((entry) => entry.bare && entry.term === bare)?.topic || null;

  // Sozinho, o nome do tema também pode ser a resposta de outra pergunta.
  if (exact && !strict) {
    return { topic: exact, type: 'topic' };
  }

  for (const pattern of EXPLAIN_PATTERNS) {
    const explained = command.match(pattern);

    if (!explained) {
      continue;
    }

    const topic = findTopicIn(explained[1], { exact: strict });

    if (topic) {
      return { topic, type: 'topic' };
    }

    return { query: cleanQuery(explained[1]), type: 'unknown' };
  }

  return null;
}

function relatedLine(topic) {
  const labels = (topic.relacionados || [])
    .map((id) => getTopic(id))
    .filter(Boolean)
    .slice(0, 3)
    .map((related) => `*${related.rotulo}*`);

  return labels.length ? `Veja também: ${labels.join(' · ')}` : '';
}

function topicMessage(topic, { hints = [], note = '' } = {}) {
  const lines = [
    `${topic.emoji} *${topic.titulo}*`,
    topic.resumo,
    '',
    ...topicLines(topic),
  ];

  if (topic.cuidado) {
    lines.push('', `⚠️ ${topic.cuidado}`);
  }

  if (note) {
    lines.push('', note);
  }

  const footer = [...hints, relatedLine(topic)].filter(Boolean);

  if (footer.length) {
    lines.push('', ...footer);
  }

  return lines.join('\n');
}

function comparisonMessage({ a, b, entry }) {
  const lines = [`⚖️ *${a.rotulo[0].toUpperCase()}${a.rotulo.slice(1)} ou ${b.rotulo}?*`];

  if (entry) {
    lines.push(...entry.linhas);
  } else {
    lines.push(
      `• *${a.titulo}:* ${a.resumo}`,
      `• *${b.titulo}:* ${b.resumo}`,
      'Para escolher, compare quatro coisas: *prazo* (quando vai precisar), *liquidez* (dá para resgatar antes?), *risco* (pode oscilar ou não pagar?) e *custos* (taxas e imposto).'
    );
  }

  lines.push('', `Para o detalhe de cada um: *o que é ${a.rotulo}* · *o que é ${b.rotulo}*`, EDUCATIONAL_NOTE);

  return lines.join('\n');
}

function createEducationService({
  dateUtils,
  features = {},
  financeData,
  now = () => new Date(),
}) {
  async function readPreferences(tag) {
    return (await financeData.read(tag, 'preferencias/educacao')) || {};
  }

  // Dicas de comando ligadas ao tema, só com recursos que estão ativos.
  function hintsFor(topic, { personal = false } = {}) {
    const hints = [];
    const id = topic.id;

    if (['orcamento', 'metas', 'cheque-especial', 'a-vista-ou-parcelado'].includes(id) && features.insights) {
      hints.push('Para ver para onde seu dinheiro vai: *raio-x* · *minhas assinaturas*');
    }

    if (['quanto-guardar', 'por-que-investir', 'como-comecar', 'onde-investir', 'orcamento', 'decimo-terceiro'].includes(id)) {
      hints.push('Com os seus números: *quanto devo guardar?* · *como investir*');
    }

    if (['juros-compostos', 'metas', 'independencia-financeira', 'quanto-guardar'].includes(id)) {
      hints.push('Faça a sua conta: *simular investimento 300 por mês por 24 meses*');
    }

    if (['onde-investir', 'como-comecar'].includes(id) && features.investmentResearch) {
      hints.push('Para comparar opções com fontes oficiais: *pesquisar investimentos*');
    }

    if (['dividas', 'divida-ou-investir'].includes(id) && features.advisor) {
      hints.push(personal
        ? 'Para ver o plano completo: *orientação financeira*'
        : 'Registre aqui: *dívida cartão 2000 juros 12% ao mês* e peça *orientação financeira*');
    }

    if (id === 'perfil-de-investidor') {
      hints.push('Para registrar o seu: *sou conservador* (ou moderado / arrojado). Para descobrir: *qual é o meu perfil de investidor?*');
    }

    if (id === 'cartao-de-credito' && features.cards && !personal) {
      hints.push('Cadastre o seu: *adicionar cartão Nubank fecha dia 3 vence dia 10*');
    }

    if (id === 'open-finance' && features.bankLink) {
      hints.push('Para ligar: *conectar banco* · Para desligar: *desconectar banco*');
    }

    return hints;
  }

  // Uma linha com os números do próprio usuário, quando existem.
  async function personalNote(tag, topic) {
    const id = topic.id;
    const usesProfile = ['reserva-de-emergencia', 'orcamento', 'quanto-guardar', 'por-que-investir', 'como-comecar',
      'juros-compostos', 'dividas', 'divida-ou-investir', 'independencia-financeira', 'cartao-de-credito'].includes(id);

    if (!usesProfile) {
      return '';
    }

    const profile = (await financeData.read(tag, 'perfilFinanceiro')) || {};
    const income = incomeInfo(profile).conservadora;
    const essentials = Number(profile.despesasEssenciais) > 0 ? Number(profile.despesasEssenciais) : null;

    if (id === 'reserva-de-emergencia') {
      if (!essentials) {
        return features.advisor ? '👤 Para eu calcular a sua meta, envie: *despesas essenciais 2200*' : '';
      }

      const months = reserveMonths(profile);
      const target = essentials * months;
      const hasCurrent = profile.reservaAtual !== undefined && profile.reservaAtual !== null;
      const current = Number(profile.reservaAtual) || 0;

      if (!hasCurrent) {
        return `👤 No seu caso: ${months} meses de despesas essenciais (${formatMoney(essentials)} por mês) dão uma meta de ${formatMoney(target)}.`;
      }

      return current >= target
        ? `👤 No seu caso: a meta é ${formatMoney(target)} e você informou ${formatMoney(current)} guardados — reserva completa ✅`
        : `👤 No seu caso: meta de ${formatMoney(target)} (${months} meses de ${formatMoney(essentials)}). Você informou ${formatMoney(current)} guardados — faltam ${formatMoney(target - current)}.`;
    }

    if (id === 'orcamento') {
      return income
        ? `👤 Com a sua renda de ${formatMoney(income)}: até ${formatMoney(income * 0.5)} para necessidades, ${formatMoney(income * 0.3)} para desejos e ${formatMoney(income * 0.2)} para o futuro.`
        : '';
    }

    if (['quanto-guardar', 'por-que-investir', 'como-comecar', 'juros-compostos'].includes(id)) {
      return income
        ? `👤 Com a sua renda, 10% seriam ${formatMoney(income * 0.1)} por mês — ${formatMoney(income * 1.2)} em um ano, só com o que você guardar.`
        : '';
    }

    if (id === 'independencia-financeira') {
      const cost = Number(profile.orcamentoMensal) > 0 ? Number(profile.orcamentoMensal) : essentials;

      return cost
        ? `👤 Com um custo mensal de ${formatMoney(cost)}, o seu patrimônio de referência seria ${formatMoney(cost * 12 * 25)}.`
        : '';
    }

    if (['dividas', 'divida-ou-investir'].includes(id)) {
      const debt = normalizeDebts(profile)[0];

      return debt
        ? `👤 Você registrou uma dívida de ${DEBT_LABELS[debt.tipo] || debt.tipo} de ${formatMoney(debt.saldo)}${debt.jurosMensal ? ` a ${String(debt.jurosMensal).replace('.', ',')}% ao mês` : ''}${debt.cara ? ': é ela que vem primeiro.' : '.'}`
        : '';
    }

    if (id === 'cartao-de-credito') {
      const cards = Object.values((await financeData.read(tag, 'cartoes')) || {})
        .filter((card) => card && card.apelido && card.diaFechamento);
      const card = cards.find((item) => item.padrao) || cards[0];

      return card
        ? `👤 Seu cartão ${card.apelido} fecha dia ${card.diaFechamento}${card.diaVencimento ? ` e vence dia ${card.diaVencimento}` : ''}: compras feitas logo depois do fechamento dão mais prazo para pagar.`
        : '';
    }

    return '';
  }

  async function explain(tag, topic) {
    const note = await personalNote(tag, topic);

    return topicMessage(topic, { hints: hintsFor(topic, { personal: Boolean(note) }), note });
  }

  function trailProgress(preferences) {
    const done = Math.min(Math.max(Number(preferences?.aula) || 0, 0), TRAIL.length);

    return { done, total: TRAIL.length };
  }

  async function menu(tag) {
    const { done, total } = trailProgress(await readPreferences(tag));
    const lines = [
      '📚 *Educação financeira*',
      'Pergunte do seu jeito: *o que é CDB?* · *por que investir?* · *poupança ou Tesouro Selic?*',
      '',
    ];

    GROUPS.forEach((group) => {
      const labels = TOPICS.filter((topic) => topic.grupo === group.id).map((topic) => topic.rotulo);

      lines.push(`*${group.titulo}:* ${labels.join(' · ')}`);
    });

    lines.push(
      '',
      done >= total
        ? `🎓 Trilha concluída (${total} aulas). Para rever: *reiniciar trilha*`
        : `🎓 Trilha: ${done ? `você está na aula ${done} de ${total}` : `${total} aulas curtas, na ordem certa`} — envie *próxima aula*`,
      '💡 *dica do dia*'
    );

    return lines.join('\n');
  }

  async function lesson(tag, number) {
    const total = TRAIL.length;

    if (!Number.isInteger(number) || number < 1 || number > total) {
      return `A trilha tem ${total} aulas. Envie *aula 1* até *aula ${total}*, ou *próxima aula*.`;
    }

    const topic = getTopic(TRAIL[number - 1]);

    await financeData.note(tag, { 'preferencias/educacao/aula': number });

    const closing = number >= total
      ? '🎉 Você concluiu a trilha! Dúvidas novas, é só perguntar: *o que é ...?*'
      : `Para continuar: *próxima aula* (${number + 1} de ${total}: ${getTopic(TRAIL[number]).rotulo})`;

    return [`🎓 *Aula ${number} de ${total}*`, await explain(tag, topic), '', closing].join('\n');
  }

  function tipOfDay() {
    const iso = dateUtils?.todayIso ? dateUtils.todayIso(now()) : now().toISOString().slice(0, 10);
    const day = Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86400000);

    return TIPS[((day % TIPS.length) + TIPS.length) % TIPS.length];
  }

  async function process(session, text) {
    const command = normalizedCommand(text);
    const tag = sessionTag(session);

    if (!command) {
      return null;
    }

    if (MENU_PATTERN.test(command)) {
      return await menu(tag);
    }

    if (NEXT_PATTERN.test(command)) {
      const { done, total } = trailProgress(await readPreferences(tag));

      return done >= total
        ? `🎓 Você já concluiu as ${total} aulas. Para rever: *reiniciar trilha* ou *aula 5*.`
        : await lesson(tag, done + 1);
    }

    const lessonMatch = command.match(/^(?:aula|licao)\s+(\d{1,2})$/);

    if (lessonMatch) {
      return await lesson(tag, Number(lessonMatch[1]));
    }

    if (RESET_PATTERN.test(command)) {
      await financeData.note(tag, { 'preferencias/educacao/aula': 0 });

      return 'Trilha reiniciada ✅ Envie *próxima aula* para começar pela aula 1.';
    }

    if (TIP_PATTERN.test(command)) {
      return `💡 *Dica do dia*\n${tipOfDay()}`;
    }

    // Pedido explícito de pesquisa/comparação com fontes segue para a pesquisa externa.
    if (features.investmentResearch && isExplicitResearchRequest(text)) {
      return null;
    }

    return await answer(tag, matchQuestion(text, { strict: true }));
  }

  async function answer(tag, question) {
    if (!question || question.type === 'unknown') {
      return null;
    }

    return question.type === 'comparison' ? comparisonMessage(question) : await explain(tag, question.topic);
  }

  // Última tentativa, quando nenhuma outra parte do bot respondeu.
  async function fallback(session, text) {
    const question = matchQuestion(text);

    if (question?.type !== 'unknown') {
      return await answer(sessionTag(session), question);
    }

    if (question.query.length < 3 || VAGUE_QUERY.test(question.query)) {
      return null;
    }

    return [
      `Ainda não tenho uma explicação pronta sobre "${question.query.slice(0, 60)}".`,
      'Alguns temas que eu explico: *juros compostos* · *reserva de emergência* · *Tesouro Direto* · *CDB* · *cartão de crédito* · *como sair das dívidas*',
      'Para ver todos: *temas*',
    ].join('\n');
  }

  return { fallback, process };
}

module.exports = { createEducationService, matchQuestion };
