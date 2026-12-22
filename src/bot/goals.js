'use strict';

const { monthsBetween } = require('./card-cycle');
const { parseDeadline } = require('./date-text');
const { MONEY_TEXT, normalizedCommand, parsePositiveMoney } = require('./finance-utils');
const { cleanLabel, normalizeText } = require('./text-utils');

const MAX_VALUE = 100000000;
const WHO = '(?:(?:eu|n[oó]s|a gente) )?(?:quero|queremos|quer|vamos|vou|pretendo|preciso|precisamos|bora) ';
const CREATE = new RegExp(`^(?:${WHO})?(?:(?:criar|adicionar|cadastrar|fazer|abrir|come[cç]ar)(?: uma?)?(?: nova)?|nova) meta\\b`, 'i');
const GATHER = new RegExp(`^(?:${WHO})?(?:juntar|guardar|economizar|poupar)\\b`, 'i');
const CHANGE = /^(?:mudar?|alterar?|aumentar?|diminuir|atualizar?|trocar?)(?: o (?:valor|prazo))?(?: (?:d?[ao]|minha|nossa))? meta\b/i;
const BARE = /^(?:(?:minha|nossa) )?meta\b/i;
// "guardar 500 por mês" e "criar meta de economizar 500" são a meta do mês, que já existia.
const MONTHLY = /\b(?:(?:por|ao|todo|cada|(?:n?es[st]e|do)) m[eê]s|todos os meses|mensal(?:mente)?|mensais)\b/i;
const MONTHLY_NAME = /^(?:e )?(?:economi\w+|guardar|juntar|poupar|mes|gast\w+|despesas?|limite|orcamento)\b/;
const RELATION = /^(?:(?:minha?|meu) )?(?:espos[oa]|marido|mulher|namorad[oa]|noiv[oa]|parceir[oa]|companheir[oa]|amor)\b/;

const LIST = /^(?:(?:ver|mostrar|listar|quais (?:sao )?|como (?:estao|vao|andam)) )?(?:(?:as )?(?:minhas|nossas) |as )?metas(?: (?:de casal|do casal|em dupla|compartilhadas|juntos))?$/;
const PATTERNS = [
  ['accept', /^aceitar (?:o )?(?:convite (?:para |da |pra )?)?(?:a )?meta(?: (?:d[aeo] )?(?<goal>.+))?$/],
  ['decline', /^recusar (?:o )?(?:convite (?:para |da |pra )?)?(?:a )?meta(?: (?:d[aeo] )?(?<goal>.+))?$/],
  ['invite', /^(?:chamar?|convidar?|adicionar|incluir) (?:[ao] )?(?<person>.+?) (?:para|pra|na|a|em) (?:a )?(?:(?:minha|nossa) )?meta(?: (?:d[aeo] )?(?<goal>.+))?$/],
  ['invite', /^(?:compartilhar?|dividir) (?:a )?(?:minha )?meta (?:d[aeo] )?(?<goal>.+?) com (?:[ao] )?(?<person>.+)$/],
  ['share', /^mostrar (?<level>so o total|o total|cada valor|todos os valores|os valores|tudo) (?:na|da) meta (?:d[aeo] )?(?<goal>.+)$/],
  ['leave', /^(?:sair da|apagar(?: a)?|excluir(?: a)?|remover(?: a)?|encerrar(?: a)?|cancelar(?: a)?) (?:minha |nossa )?meta (?:d[aeo] )?(?<goal>.+)$/],
  ['view', /^(?:(?:ver|mostrar|como (?:esta|vai|anda)|quanto falta (?:para|pra)|progresso da) )?(?:a )?(?:(?:minha|nossa) )?meta (?:d[aeo] |para (?:[ao] )?)?(?<goal>.+)$/],
];

// Pessoa citada depois de "com": a tag vale em qualquer lugar; um nome, só no fim da frase.
function takePerson(text) {
  const tagged = text.match(/\bcom (?:[oa] )?(?:tag )?(\d{6})\b/i);

  if (tagged) {
    return { person: tagged[1], rest: text.replace(tagged[0], ' ') };
  }

  const named = text.match(/^(.*?)\bcom (?:[oa] )?(.+)$/i);

  return named ? { person: named[2].trim(), rest: named[1] } : { person: '', rest: text };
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
  const money = `${rest} ${/^\d{6}$/.test(person) ? '' : person}`.match(new RegExp(MONEY_TEXT, 'i'))?.[0];
  const amount = money ? parsePositiveMoney(money) : null;
  const cut = (part) => (money ? part.replace(money, ' ') : part).replace(/\b(?:no valor|reais)\b/gi, ' ');
  const nome = cleanLabel(cut(rest));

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

  if (goal && (goal.kind === 'criar' || goal.kind === 'mudar' || goal.valor || goal.prazo || goal.prazoInvalido)) {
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
  const same = goals.filter(({ nome }) => normalizeText(nome) === normalizeText(text).trim());
  const wanted = wordsOf(text);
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

module.exports = { RELATION, findGoals, goalProgress, parseGoalCommand };
