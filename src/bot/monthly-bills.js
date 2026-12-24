'use strict';

const { findBrand } = require('../bank/brands');
const { isUtility } = require('../bank/classify');
const { detectarCategoria } = require('./categories');
const { fixedCommand, limitCommand } = require('./command-builder');
const { MONTH_NAMES } = require('./date-text');
const { MONEY_TEXT, formatShort, normalizedCommand, parsePositiveMoney, plainValue, toCents } = require('./finance-utils');
const { parseFinancialProfileCommand } = require('./financial-profile-service');
const { isFixedExpenseCommand, parseFixedExpense } = require('./fixed-expense-service');
const { parseAmountAnswer } = require('./goals');
const { cleanLabel, normalizeText } = require('./text-utils');
const { sessionTag } = require('./user-data');

const MAX_BILLS = 12;
const MAX_LENGTH = 300;
const WEEKS_PER_MONTH = 52 / 12;

// Com estas contas, "meu aluguel é 1200" já diz que se repete todo mês.
const KNOWN = new RegExp(`\\b(?:${[
  'aluguel', 'condominio', 'luz', 'energia', 'agua', 'gas', 'internet', 'wi-?fi', 'telefone', 'plano', 'convenio', 'academia', 'escola', 'colegio',
  'creche', 'faculdade', 'curso', 'mensalidade', 'assinatura', 'streaming', 'financiamento', 'prestacao', 'parcela', 'consorcio', 'emprestimo',
  'seguro', 'faxineira', 'diarista', 'baba', 'pensao', 'terapia',
].join('|')})\\b`);
// Comida e transporte também acontecem todo mês, mas não têm dia para vencer.
const HABITS = new Set(['Alimentação', 'Lazer', 'Roupas', 'Transporte']);

const OTHER_SUBJECT = new RegExp(`\\d ?x\\b|\\b(?:${[
  'receb\\w*', 'ganh\\w*', 'salario', 'pagamento', 'guard\\w*', 'econom\\w*', 'junt\\w*', 'poup\\w*', 'separ\\w*', 'reserv\\w*', 'invest\\w*', 'aplic\\w*', 'rend\\w*',
  'simul\\w*', 'sobr\\w*', 'fech\\w*', 'relatorios?', 'resumos?', 'configur\\w+', 'ativ(?:ar|e|o)', 'desativ\\w+', 'muito', 'demais', 'car[oa]s?', 'barat[oa]s?', '(?:mais|menos) (?:de|que)',
  'falt\\w*', 'limites?', 'teto', 'maximo', 'orcamento', 'metas?', 'cart(?:ao|oes)', 'faturas?', 'credito', 'parcel(?:ei|ar|ad\\w+)', 'vezes', 'vale', 'v[rat]', 'ticket',
  'auxilio', 'beneficio', 'cai', 'tir\\w+', 'quanto', 'quando', 'qual', 'quais', 'onde', 'como', 'por ?que', 'sera', 'posso', 'consigo', 'quero', 'queria', 'devo', 'avis\\w+', 'alertas?',
  'lembr\\w+', 'anos?', 'anua(?:l|is)', 'apag\\w+', 'remov\\w+', 'exclu\\w+', 'mud\\w+', 'troc\\w+', 'list\\w+', 'mostr\\w+', 'ver', 'paguei', 'pagou', 'pagamos',
  'pagam?', 'gastam?', 'gastar', 'gaste', 'gastei', 'comprei', 'foi', 'me', 'cobr\\w+', 'divid\\w+', 'rach\\w+', 'nao', 'parei', 'cancel\\w+', 'emprest(?:ei|ar|ou)', 'hoje', 'ontem', 'amanha',
  '(?:mes|semana) que vem', 'proxim[oa]', ...MONTH_NAMES.map(normalizeText),
].join('|')})\\b`);

const EVERY_MONTH = /\b(?:todos os meses|(?:todo|cada|por|ao|a cada) mes|mensa(?:l|is|lmente))\b/;
const DAY = /\b(?:(?:no |todo |todos os |cada )?(?:santo )?dia|todos os dias) (\d{1,2})\b(?! ?\/)(?: (?:de )?(?:todo|cada|do) mes)?/;
const EVERY_DAY_N = /\btodos? (?:os |santo )?dias? \d{1,2}\b/;
const DUE = /\b(?:vence|vencimento|vencendo)\b/;
const UNTIL = /\b(?:ate|por mais|durante)\b.*$/;
const FIXED_COMMAND = /^(?:(?:adicion|cadastr|inclu|coloc|cri|registr|anot|lanc)\w+ )?(?:(?:um|uma|o|a|meu|minha) )?(?:(?:gasto|conta|despesa|custo) )?fix[oa]\b:?\s*/;
const KIND = '(?:fix[ao]s|mensais|do mes|de todo mes|da casa)';
const LIST_OPENING = new RegExp(`^(?:(?:as |os )?(?:minhas|meus|nossas|nossos) (?:contas|despesas|gastos)(?: ${KIND})*(?: sao)?|(?:as |os )?(?:contas|despesas|gastos)(?: ${KIND})+(?: sao)?|(?:contas|despesas|gastos)(?=:))\\s*:?\\s+`);
const REGISTER = /^(?:cadastr\w+|(?:adicion|inclu|coloc)\w+ (?:a |uma |minha )?conta)\b/;
const WHO = '^(?:(?:eu|a gente|nos) )?';
const STATEMENTS = [
  /^(?:o |a )?(?:meu|minha|nosso|nossa)s? .+ (?:e|custa|fica|sai|vem|da|esta|ta)(?: (?:em|por|de|uns|umas|cerca|mais|ou|menos))* (?:r\$ ?)?\d[\d.,]*(?: reais)?$/,
  new RegExp(`${WHO}(?:pago|assino|(?:tenho|temos|tem|preciso) (?:que |de |para )?pagar)\\b`),
  new RegExp(`${WHO}(?:tenho|temos|vou|vamos)\\b.*\\d`),
];
const SPENDS = new RegExp(`${WHO}(?:gasto|gastamos)\\b`);
const RHYTHMS = [
  { label: 'por semana', pattern: /\b(?:por|toda|cada|a cada) semana\b|\bsemana(?:l|is|lmente)\b/, times: WEEKS_PER_MONTH },
  { label: 'por quinzena', pattern: /\bquinzena(?:l|lmente)?\b|\b(?:cada|a cada) 15 dias\b/, times: 2 },
  { label: 'por dia', pattern: /\b(?:por|todo|cada) dia\b(?! ?\d)|\btodos os dias\b(?! ?\d)|\bdiari(?:o|a|amente)\b/, times: 30 },
];

const VALUE = new RegExp(`(?<![\\d.,/])${MONEY_TEXT}(?: reais)?(?![\\d/%])`, 'i');
const LEAD = new RegExp(`^(?:(?:${[
  'eu', 'a gente', 'nos', 'tenho', 'temos', 'tem', 'preciso', 'vou', 'vamos', 'pago', 'pagar', 'pagando', 'estou', 'to', 'tou', 'dou', 'mando', 'gasto', 'gastamos', 'assin(?:o|ei)',
  'cadastr\\w+', 'adicion\\w+', 'inclu\\w+', 'coloc\\w+', 'que', 'de', 'd[ao]s?', 'com', 'em', 'n[oa]', 'para', 'uma?', '[oa]s?', 'meus?', 'minhas?', 'noss[oa]s?', 'uns', 'umas',
  'contas?', 'despesas?', 'boletos?', 'faturas?', 'fix[oa]s?', 'todo', 'e',
].join('|')})(?:[\\s,:]+|$))+`);
const TAIL = /(?:(?:^|[\s,]+)(?:e|custa|fica|sai|vem|da|ta|esta|de|em|por|uns|umas|cerca|mais|ou|menos|no|valor|que|vence|vencendo|vencimento|com|todo|reais|sempre))+[\s,.:]*$/;
const VAGUE = /^(?:isso|isto|tudo|nada|coisas?|valor|muito|pouco|bastante|la|aqui|dinheiro|gente|pessoas?)$/;

const NOT_SURE = /^(?:(?:eu )?nao (?:sei|lembro|tenho certeza)|sei la|varia|depende|tanto faz|qualquer (?:um|dia))\b/;
const DAY_NOISE = /\b(?:e|eh|vence|cai|pago|n?[oa]|todo|dia|mes|d[eo]|sempre|acho que|uns?|la pel[oa]|por volta|cada|eu)\b/g;
const LAST_DAY = /\b(?:ultimo dia|fi(?:m|nal) do mes)\b/;

// Acha no texto sem acento e corta no original, para o nome continuar como a pessoa escreveu.
function cut(text, pattern) {
  const match = normalizeText(text).match(pattern);

  return match
    ? { match, rest: `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.replace(/[^\S\n]+/g, ' ').trim() }
    : { match: null, rest: text };
}

const says = (text, pattern) => pattern.test(normalizeText(text));
const isKnown = (text) => says(text, KNOWN) || Boolean(findBrand(normalizeText(text))?.assinatura);
const countValues = (text) => (cut(text, DAY).rest.match(new RegExp(VALUE.source, 'gi')) || []).length;

function billName(text) {
  const name = cleanLabel(cut(cut(text, LEAD).rest, TAIL).rest) || (says(text, /\bboleto\b/) ? 'Boleto' : '');

  return /\p{L}{2}/u.test(name) && !/\d/.test(name) && name.split(' ').length <= 5 && !says(name, VAGUE) ? name : null;
}

function readBill(text) {
  const until = cut(text, UNTIL);
  const day = cut(cut(until.rest, EVERY_MONTH).rest, DAY);
  const { match: amount, rest } = cut(cut(day.rest, EVERY_MONTH).rest, VALUE);
  const bill = {
    dia: day.match ? Number(day.match[1]) : null,
    nome: billName(rest),
    termina: Boolean(until.match),
    valor: amount ? parsePositiveMoney(amount[0].replace(/ ?reais/i, '')) : null,
  };
  const isValid = bill.nome && (!day.match || (bill.dia >= 1 && bill.dia <= 31)) && (!amount || bill.valor) &&
    fixedCommand({ dia: bill.dia || 1, nome: bill.nome, valor: bill.valor || 1 });

  return isValid ? bill : null;
}

// "aluguel 1200, luz 150 e internet 99": cada parte tem um valor só. "Internet e telefone 150" é uma conta.
function splitBills(text) {
  return countValues(text) < 2 ? [text] : text.split(/\s*(?:\n|;|,(?!\d))\s*/).flatMap((part) => (countValues(part) > 1 ? part.split(/\s+e\s+/i) : [part])).map((part) => part.trim()).filter(Boolean);
}

// A fatura da luz é uma conta da casa. A do cartão tem o próprio assistente.
function subjectOf(plain) {
  const said = plain.replace(UNTIL, '');

  return isUtility(said) && !/\bcartao\b/.test(said) ? said.replace(/\bfaturas?\b/, '') : said;
}

// Lê contas que se repetem todo mês. Volta null quando a frase fala de outra coisa.
function parseMonthlyBills(value) {
  const text = String(value || '').normalize('NFC').trim().replace(/[!.\s]+$/g, '').replace(/[^\S\n]+/g, ' ');
  const plain = normalizeText(text);

  if (!text || text.endsWith('?') || text.length > MAX_LENGTH || plain.length !== text.length || OTHER_SUBJECT.test(subjectOf(plain)) || parseFinancialProfileCommand(text)) {
    return null;
  }

  const list = cut(text, LIST_OPENING);
  const command = cut(text, FIXED_COMMAND);
  const isExplicit = Boolean(command.match);
  const hasDay = DAY.test(plain);
  const said = normalizeText(cut(text, DAY).rest);
  const isMonthly = isExplicit || Boolean(list.match) || EVERY_MONTH.test(plain) || EVERY_DAY_N.test(plain) || (DUE.test(plain) && hasDay) ||
    (REGISTER.test(plain) && hasDay) || (isKnown(text) && [REGISTER, ...STATEMENTS].some((pattern) => pattern.test(said)));
  const rhythm = RHYTHMS.find(({ pattern }) => pattern.test(plain));

  if (!isMonthly && !rhythm) {
    return null;
  }

  const body = (isExplicit ? command : list).rest;
  const bills = (rhythm ? [cut(body, rhythm.pattern).rest] : splitBills(body)).map(readBill);
  // Sem o valor, só o que com certeza é uma conta: "resumo mensal" não é.
  const isEnough = (bill) => bill && (bill.valor || (!rhythm && bills.length === 1 && (isExplicit || isKnown(bill.nome))));

  if (!bills.length || bills.length > MAX_BILLS || !bills.every(isEnough)) {
    return null;
  }

  const [first] = bills;
  const isHabit = !isExplicit && bills.length === 1 && first.valor && !first.dia && !isKnown(text) && (SPENDS.test(plain) || HABITS.has(detectarCategoria(first.nome)));

  return { bills, isExplicit, kind: rhythm ? 'ritmo' : isHabit ? 'habito' : 'conta', rhythm };
}

// Comando com o que já se sabe da conta: o que faltar, o bot pergunta.
function billCommand({ dia = null, nome, valor = null }) {
  const command = ['gasto fixo', nome, valor && plainValue(valor), dia && `dia ${dia}`].filter(Boolean).join(' ');
  const { bills: [bill] } = parseMonthlyBills(command) || { bills: [] };

  return bill?.nome === nome && bill.dia === dia && bill.valor === valor ? command : null;
}

function line({ dia, nome, valor }) {
  return `• *${nome}*: ${formatShort(toCents(valor))}, todo dia ${dia}`;
}

// Cadastra as contas do mês do jeito que a pessoa conta. O que faltar (valor ou dia) o bot pergunta,
// uma conta por vez, e só então grava.
function createMonthlyBills({ dateUtils, financeData, now = () => new Date(), register }) {
  function question(bills, isFirst) {
    const { nome, valor } = bills.find((bill) => !bill.valor || !bill.dia);

    if (!valor) {
      return `Quanto é *${nome}* por mês?`;
    }

    return isFirst
      ? `Que dia vence *${nome}*, ${formatShort(toCents(valor))}? Responda só o dia, como *10*. Com ele, eu já separo esse dinheiro todo mês.`
      : `E *${nome}*, ${formatShort(toCents(valor))}: que dia vence?`;
  }

  async function save(session, bills) {
    const answers = [];

    for (const bill of bills) {
      answers.push(await register(session, fixedCommand(bill)));
    }

    const total = bills.reduce((sum, { valor }) => sum + toCents(valor), 0);
    const endings = bills.filter(({ termina }) => termina).map(({ nome }) => `Quando terminar de pagar, envie *apagar fixo ${nome.toLowerCase()}*.`);

    return [
      bills.length === 1 ? answers[0] : [`📌 *${bills.length} contas cadastradas*`, ...bills.map(line), `Total: ${formatShort(total)} por mês.`].join('\n'),
      ...endings,
      ...(bills.length === 1 ? [] : ['Elas já entram em *quanto posso gastar?*']),
    ].filter(Boolean).join('\n\n');
  }

  const isComplete = (bills) => bills.every(({ dia, valor }) => dia && valor);

  async function habit({ nome, valor }, session) {
    const [custom] = await financeData.readAll(sessionTag(session), ['categorias']);
    const { categoria, command } = limitCommand({ categoria: nome.toLowerCase(), valor }, custom || {});
    const intro = `Não anotei ${formatShort(toCents(valor))} de uma vez, porque conto cada gasto quando ele acontece.`;

    return command
      ? { message: `${intro}\nQuer um aviso se passar disso no mês com *${categoria}*? Responda *SIM* ou *NÃO*.`, pending: { acao: 'comando', comando: command } }
      : `${intro}\nVá anotando assim: *${nome.toLowerCase()} 50*.`;
  }

  async function process(session, text) {
    const parsed = parseMonthlyBills(text);

    if (!parsed) {
      return null;
    }

    const { bills, isExplicit, kind, rhythm } = parsed;
    const [{ nome, valor }] = bills;

    if (kind === 'habito') {
      return await habit(bills[0], session);
    }

    if (kind === 'ritmo') {
      return [
        `💡 *${nome}*: ${formatShort(toCents(valor))} ${rhythm.label} dá ${rhythm.times === 30 ? 'até' : 'uns'} ${formatShort(Math.round(valor * rhythm.times) * 100)} por mês.`,
        `Anote cada pagamento quando ele acontecer: *${nome.toLowerCase()} ${plainValue(valor)}*.`,
      ].join('\n');
    }

    if (!isComplete(bills)) {
      return { message: question(bills, true), pending: { acao: 'contas', contas: bills } };
    }

    if (isExplicit) {
      const isReady = isFixedExpenseCommand(text) && normalizeText(parseFixedExpense(text)?.desc) === normalizeText(nome);

      return isReady ? null : await save(session, bills);
    }

    return {
      message: bills.length === 1
        ? `Quer que eu cadastre *${nome}*, ${formatShort(toCents(valor))} todo dia ${bills[0].dia}? Responda *SIM* ou *NÃO*.`
        : ['Quer que eu cadastre estas contas?', ...bills.map(line), 'Responda *SIM* ou *NÃO*.'].join('\n'),
      pending: { acao: 'contas', contas: bills },
    };
  }

  function dayIn(text) {
    const answer = normalizedCommand(text).replace(/(\d)\s*[ºo°](?=\s|$)/g, '$1');
    const day = LAST_DAY.test(answer) ? 31 : Number(answer.replace(/\bprimeiro\b/, '1').replace(DAY_NOISE, ' ').trim().match(/^\d{1,2}$/)?.[0]);

    return day >= 1 && day <= 31 ? day : null;
  }

  async function reply(session, { contas }, { no, text, yes }) {
    const bills = Object.values(contas || {});
    const missing = bills.find(({ dia, valor }) => !dia || !valor);

    if (no) {
      return { clear: true, message: 'Tudo bem, não cadastrei nada.' };
    }

    if (!missing) {
      return yes ? { clear: true, message: await save(session, bills) } : null;
    }

    if (NOT_SURE.test(normalizedCommand(text))) {
      return `Pode ser aproximado, como *${missing.valor ? 10 : 120}*. Para corrigir depois, é só cadastrar de novo com o mesmo nome.`;
    }

    const answered = missing.valor
      ? { dia: dayIn(text) }
      : { valor: parseAmountAnswer(text, dateUtils.todayIso(now()))?.valor || null };

    if (!answered.dia && !answered.valor) {
      return null;
    }

    const updated = bills.map((bill) => (bill === missing ? { ...bill, ...answered } : bill));

    return isComplete(updated)
      ? { clear: true, message: await save(session, updated) }
      : { message: question(updated, false), pending: { acao: 'contas', contas: updated } };
  }

  return { process, reply };
}

module.exports = { billCommand, createMonthlyBills, parseMonthlyBills };
