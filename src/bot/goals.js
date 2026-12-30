'use strict';

const { monthsBetween } = require('./card-cycle');
const { MONTH, parseDeadline, parseWishDeadline } = require('./date-text');
const { isNotPrice } = require('./expense-pairs');
const { MONEY_TEXT, normalizedCommand, parsePositiveMoney } = require('./finance-utils');
const { cleanLabel, normalizeText } = require('./text-utils');

const MAX_VALUE = 100000000;
const WHO = '(?:(?:eu|n[oó]s|a gente)(?: e (?:(?:a |o )?(?:minha?|meu) |a |o )?\\p{L}+)? )?(?:quero|queremos|quer|vamos|vou|pretendo|pretendemos|preciso|precisamos|bora) ';
const CREATE = new RegExp(`^(?:${WHO})?(?:(?:cri(?:ar?|e)|adicion(?:ar?|e)|cadastr(?:ar?|e)|fa(?:zer|z|[cç]a)|abr(?:ir|e|a)|come[cç]ar|defin(?:ir|e|a)|coloc(?:ar?|que)|bot(?:ar?|e)|regist(?:rar?|re)|mont(?:ar?|e))(?: uma?| a)?(?: nova)?|nova) meta\\b`, 'iu');
const GATHER = new RegExp(`^(?:${WHO})?(?:juntar|guardar|economizar|poupar)(?: (?:dinheiro|grana))?(?!\\p{L})`, 'iu');
const CHANGE = /^(?:mudar?|alterar?|aumentar?|diminuir|atualizar?|trocar?)(?: o (?:valor|prazo))?(?: (?:d?[ao]|minha|nossa))? meta\b/i;
const BARE = /^(?:(?:minha|nossa|uma) )?meta\b/i;
// "guardar 500 por mês" e "criar meta de economizar 500" são a meta do mês, que já existia.
const MONTHLY = /\b(?:(?:por|ao|todo|cada|(?:n?es[st]e|do)) m[eê]s|todos os meses|mensal(?:mente)?|mensais)\b/i;
const MONTHLY_NAME = /^(?:e )?(?:economi\w+|guardar|juntar|poupar|mes|gast\w+|despesas?|limite|orcamento)\b/;
// "Para o futuro" e "para o mês que vem" não dizem o que a pessoa quer.
const NOT_A_GOAL = /^(?:(?:o |a |os |as )?(?:futuro|amanha|depois|emergencias?|imprevistos?|reserva|velhice|proximo|proxima|fim|final|mes|ano|mim|nos|isso|render|investir|sobrar|gastar|pagar|quitar|dividas?)\b)/;
const ANSWER_NOISE = /(?:^|\s)(?:uns|umas|mais ou menos|cerca de|acho que|reais|quero|queremos|juntar|guardar|a gente|e|de|por volta|no maximo)(?=\s|$)/g;
const BARE_MONTH = new RegExp(`\\s${MONTH}$`, 'i');
// O jeito de falar vira nome: "juntar para casar" é a meta Casamento.
const AS_NAME = [
  [/^viajar(?!\p{L})/iu, 'Viagem'], [/^casar(?!\p{L})/iu, 'Casamento'], [/^reformar (?=[oa]s? )/i, 'Reforma d'], [/^reformar(?!\p{L})/iu, 'Reforma'],
  [/^(?:comprar|trocar de|ter|pagar|fazer|dar entrada (?:em|n[oa])) (?:(?:uma?|o|a|meu|minha|nosso|nossa) )?/i, ''],
];
const RELATION = /^(?:(?:minha?|meu) )?(?:espos[oa]|marido|mulher|namorad[oa]|noiv[oa]|parceir[oa]|companheir[oa]|amor)\b/;

const LIST = /^(?:(?:ver|mostrar|listar|quais (?:sao )?|como (?:estao|vao|andam)) )?(?:(?:as )?(?:minhas|nossas) |as )?metas(?: (?:de casal|do casal|em dupla|compartilhadas|juntos))?$/;
const PATTERNS = [
  ['accept', /^aceitar (?:o )?(?:convite (?:para |da |pra )?)?(?:a )?meta(?: (?:d[aeo] )?(?<goal>.+))?$/],
  ['decline', /^recusar (?:o )?(?:convite (?:para |da |pra )?)?(?:a )?meta(?: (?:d[aeo] )?(?<goal>.+))?$/],
  ['invite', /^(?:chamar?|convidar?|adicionar|incluir) (?:[ao] )?(?<person>.+?) (?:para|pra|na|a|em) (?:a )?(?:(?:minha|nossa) )?meta(?: (?:d[aeo] )?(?<goal>.+))?$/],
  ['invite', /^(?:compartilhar?|dividir) (?:a )?(?:minha )?meta (?:d[aeo] )?(?<goal>.+?) com (?:[ao] )?(?<person>.+)$/],
  ['share', /^mostrar (?<level>so o total|o total|cada valor|todos os valores|os valores|tudo) (?:na|da) meta (?:d[aeo] )?(?<goal>.+)$/],
  ['leave', /^(?:sair da|apagar(?: a)?|excluir(?: a)?|remover(?: a)?|encerrar(?: a)?|cancelar(?: a)?) (?:minha |nossa )?meta (?:d[aeo] )?(?<goal>.+)$/],
  ['view', /^(?:(?:ver|mostrar|como (?:(?:es)?ta|vai|anda)|quanto falta (?:para|pra)|progresso da) )?(?:a )?(?:(?:minha|nossa) )?meta (?:d[aeo] |para (?:[ao] )?)?(?<goal>.+)$/],
];

function goalName(text) {
  const [pattern, name] = AS_NAME.find(([start]) => start.test(text)) || [];

  return cleanLabel(pattern ? text.replace(pattern, name) : text);
}

// Resposta a "quanto você quer juntar?": "5000 até dezembro", "uns 5000". Outro assunto devolve null.
function parseAmountAnswer(value, today) {
  const text = String(value || '').normalize('NFC').trim().replace(/[?!.]+$/g, '');
  const [bare, month] = text.match(BARE_MONTH) || [];
  const deadline = parseWishDeadline(text, today) || (month ? { ...parseDeadline(`até ${month}`, today), text: bare } : null);
  const withoutDate = deadline ? text.replace(deadline.text, ' ') : text;
  const money = withoutDate.match(new RegExp(MONEY_TEXT, 'i'))?.[0];
  const valor = money ? parsePositiveMoney(money) : null;
  const rest = normalizeText(withoutDate.replace(money || '', ' ')).replace(/[,.]/g, ' ').replace(ANSWER_NOISE, ' ').replace(ANSWER_NOISE, ' ').trim();

  return valor && valor <= MAX_VALUE && !rest ? { prazo: deadline?.iso || null, prazoInvalido: Boolean(deadline?.invalid), valor } : null;
}

// Pessoa citada depois de "com": a tag vale em qualquer lugar; um nome, só no fim da frase.
function takePerson(text) {
  const tagged = text.match(/\bcom (?:[oa] )?(?:tag )?(\d{6})\b/i);

  if (tagged) {
    return { person: tagged[1], rest: text.replace(tagged[0], ' ') };
  }

  const named = text.match(/^(.*?)\bcom (?:[oa] )?(.+)$/i);

  return named ? { person: named[2].trim(), rest: named[1] } : { person: '', rest: text };
}

// Em "juntar 5000 para um iPhone 15", o 15 é do modelo.
function amountIn(text) {
  return [...text.matchAll(new RegExp(MONEY_TEXT, 'gi'))]
    .find(({ 0: amount, index }) => !isNotPrice(amount, text.slice(0, index), text.slice(index + amount.length)))?.[0];
}

// "criar meta viagem 5000 até dezembro com Bia", "quero juntar 5000 para a viagem",
// "mudar meta viagem para 6000". Devolve null quando a frase é sobre outra coisa.
function parseGoalText(value, today) {
  const text = String(value || '').normalize('NFC').trim().replace(/[?!.]+$/g, '').replace(/\s+/g, ' ');
  const [kind, start] = [['criar', CREATE], ['mudar', CHANGE], ['meta', BARE], ['juntar', GATHER]]
    .map(([name, pattern]) => [name, text.match(pattern)?.[0]]).find(([, match]) => match) || [];

  if (!start || text.length > 140 || MONTHLY.test(text)) {
    return null;
  }

  const body = text.slice(start.length);
  const deadline = parseDeadline(body, today);
  const withoutDate = deadline ? body.replace(deadline.text, ' ') : body;
  const { person, rest } = takePerson(withoutDate);
  // "viagem com Bia 5000": o valor pode ter ficado junto do nome.
  const money = amountIn(`${rest} ${/^\d{6}$/.test(person) ? '' : person}`);
  const amount = money ? parsePositiveMoney(money) : null;
  const cut = (part) => (money ? part.replace(money, ' ') : part).replace(/\b(?:no valor|reais)\b/gi, ' ');
  const nome = goalName(cleanLabel(cut(rest)));

  // "mudar minha meta para 600", sem nome, é a meta do mês.
  if (MONTHLY_NAME.test(normalizeText(nome)) || (kind === 'mudar' && !nome) || (kind === 'juntar' && !/^\s*(?:pa?ra|pro)\s/i.test(cut(rest)))) {
    return null;
  }

  return {
    kind,
    nome: /\p{L}{2}/u.test(nome) ? nome : '',
    person: cut(person).trim(),
    prazo: deadline?.iso || null,
    prazoInvalido: Boolean(deadline?.invalid),
    valor: amount && amount <= MAX_VALUE ? amount : null,
  };
}

function parseGoalCommand(text, today) {
  const command = normalizedCommand(text);

  if (LIST.test(command)) {
    return { action: 'list' };
  }

  const [action, match] = PATTERNS.slice(0, -1).map(([name, pattern]) => [name, command.match(pattern)]).find(([, found]) => found) || [];

  if (match) {
    return { action, ...match.groups };
  }

  const goal = parseGoalText(text, today);

  const isWish = goal?.kind === 'juntar' && goal.nome && !NOT_A_GOAL.test(normalizeText(goal.nome));

  if (goal && (goal.kind === 'criar' || goal.kind === 'mudar' || goal.valor || goal.prazo || goal.prazoInvalido || isWish)) {
    return { action: 'save', ...goal };
  }

  const view = command.match(PATTERNS[PATTERNS.length - 1][1]);

  return view ? { action: 'view', goal: view.groups.goal } : null;
}

function wordsOf(text) {
  return normalizeText(text).split(/[^a-z0-9]+/).filter((word) => word.length >= 3 && !/^(?:para|com|das|dos|uma)$/.test(word));
}

// "viagem" acha "Viagem para a Bahia"; o nome igual vem antes do parecido.
function findGoals(goals, text) {
  const name = goalName(text);
  const same = goals.filter(({ nome }) => normalizeText(nome) === normalizeText(name).trim());
  const wanted = wordsOf(name);
  const inside = (small, big) => small.length > 0 && small.every((word) => big.includes(word));

  return same.length ? same : goals.filter(({ nome }) => inside(wanted, wordsOf(nome)) || inside(wordsOf(nome), wanted));
}

// Soma o que cada pessoa marcou para a meta. Quem mostra só o total não tem os valores listados.
function goalProgress(goal, { savingsOf, today, viewer }) {
  const people = Object.entries(goal.participantes || {}).filter(([, person]) => person?.estado === 'ativa').map(([tag, person]) => {
    const own = savingsOf(tag).filter(({ destino, para }) => destino === 'meta' && para === goal.id);
    const isViewer = tag === viewer;

    return {
      cents: Math.max(own.reduce((total, { cents }) => total + cents, 0), 0),
      entries: isViewer || person.mostra === 'valores' ? own : [],
      eu: isViewer,
      mostra: person.mostra === 'valores' ? 'valores' : 'total',
      nome: person.nome || 'Alguém',
      tag,
    };
  }).sort((a, b) => Number(b.eu) - Number(a.eu) || a.nome.localeCompare(b.nome));
  const alvoCents = Math.round(Number(goal.alvo) * 100);
  const totalCents = people.reduce((total, { cents }) => total + cents, 0);
  const missingCents = Math.max(alvoCents - totalCents, 0);
  const months = goal.prazo && goal.prazo >= today ? Math.max(monthsBetween(today, goal.prazo), 1) : 0;

  return {
    alvoCents,
    missingCents,
    monthlyCents: months ? Math.ceil(missingCents / months / 100) * 100 : 0,
    months,
    people,
    percent: Math.min(Math.floor((totalCents / alvoCents) * 100), 100),
    totalCents,
    waiting: Object.values(goal.participantes || {}).filter((person) => person?.estado === 'convite').map(({ nome }) => nome || 'Alguém'),
  };
}

module.exports = { RELATION, findGoals, goalProgress, parseAmountAnswer, parseGoalCommand };
