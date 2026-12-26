'use strict';

const { sameMerchant } = require('../bank/merchant');
const { addDaysIso } = require('./card-cycle');
const { validCategories } = require('./categories');
const { normalizedCommand, parsePositiveMoney, plainValue } = require('./finance-utils');
const { SAVINGS_PLACE } = require('./savings-advice-service');
const { normalizeText } = require('./text-utils');
const { readChange } = require('./value-fix');

const VERB = '(mov(?:er|a|e)|mud(?:ar|a|e)|troc(?:ar|a)|troque|coloc(?:ar|a)|coloque|bot(?:ar|a|e)|classific(?:ar|a)|classifique|corrig(?:ir|e)|corrija|pass(?:ar|a|e))';
const CATEGORY_WORD = '(?:(?:n?a |o )?categoria )?';
const MOVE = [
  new RegExp(`^${VERB} ${CATEGORY_WORD}(?:(.+) )?(?:para|pra|pro) ${CATEGORY_WORD}(.+)$`, 'i'),
  new RegExp(`^${VERB} ${CATEGORY_WORD}(.+) (?:em|como|na categoria) ${CATEGORY_WORD}(.+)$`, 'i'),
];
const CATEGORY_OF = /^(?:a )?categoria d[aeo]s? (.+?) (?:é|eh|deve ser|devia ser|deveria ser) (.+)$/i;
// "sempre que for no uber, coloca em trabalho" e "uber é sempre trabalho".
const ALWAYS = [
  new RegExp(`^(?:que \\S+ (?:em |no |na |com |o |a )?)?(.+?),? ${VERB}(?: isso)? (?:em|como|para|pra) ${CATEGORY_WORD}(.+)$`, 'i'),
  /^(?:que \S+ )?(.+?),? (é|eh|em|vai para|vai pra) (.+)$/i,
];
const THIS_ONE = /^(?:(?:n[ãa]o|opa|ops)[,.!]+ )?(?:(?:isso|isto|ess[ae]|est[ae]|[ao] ([uú]ltim[ao]))(?: (?:compra|gasto|lan[cç]amento|a[ií]|aqui))? )?(?:é|eh|foi|era) (?:d[aeo] |uma? |em |n[ao] |a |o )?(?:categoria )?(.+)$/i;
// "O uber de ontem foi lazer". Com "foi no", a frase fala do lugar: "o almoço foi no trabalho".
const DESCRIBED = /^(?:acho que |na verdade |entao )*(?:[ao]s? |ess[ae]s? |aquel[ae]s? |minhas? |meus? )(.{2,50}?) (?:(?:é|eh|e|são|sao) (?:d[aeo] |em )?|(?:foi|foram|era) (?:de )?)(?:(?:um )?gasto (?:de|com) |(?:da )?categoria )?(\p{L}+(?: \p{L}+){0,2})$/iu;
// Categorias que as pessoas costumam criar. "O uber foi caro" não pede uma categoria "Caro".
const COMMON_NEW = /^(?:trabalho|empresa|negocio|mercado|presentes?|viage(?:m|ns)|pets?|cachorro|gatos?|filh[oa]s?|familia|beleza|cuidados pessoais|delivery|restaurantes?|lanches?|carro|moto|combustivel|doac(?:ao|oes)|impostos?|faculdade|escola|hobby|jogos|eletronicos|igreja|dizimo|assinaturas?|contas)$/;
const JUST_AMOUNT = /^(?:r\$ ?)?\d[\d.,]*(?: reais)?$/i;
const LIST_RULES = /^(?:(?:ver |quais (?:sao )?(?:as )?)?minhas regras|(?:ver |listar )?regras(?: de categorias?)?|o que voce (?:ja )?aprendeu(?: comigo)?)$/;
const FORGET_RULE = /^(?:esquecer|esqueca|esquece|apagar|apaga|apague|remover|remova|excluir|tirar|cancelar) (?:a |minha )?regra (?:d[aeo]s? |n[oº]? ?|numero )?(.+)$/;
const ORGANIZE = /^(?:(?:organizar|arrumar|revisar|corrigir|ajustar) (?:as |minhas )?categorias?|(?:ver |quais )?(?:compras|gastos) (?:sem categoria|em outros)|o que (?:esta|ta|tem) em outros)$/;

const NOISE = new Set([
  'a', 'anteontem', 'aquela', 'aquele', 'as', 'com', 'compra', 'compras', 'da', 'das', 'de', 'despesa', 'despesas', 'do',
  'dos', 'em', 'essa', 'esse', 'esta', 'este', 'eu', 'fiz', 'foi', 'gasto', 'gastos', 'hoje', 'isso', 'isto', 'lancamento',
  'lancamentos', 'meu', 'meus', 'minha', 'minhas', 'na', 'nas', 'no', 'nos', 'o', 'ontem', 'os', 'que', 'reais', 'toda',
  'todas', 'todo', 'todos', 'ultima', 'ultimas', 'ultimo', 'ultimos', 'um', 'uma', 'valor',
]);
// "mudar o uber para débito" fala da forma de pagamento, não da categoria.
const NOT_A_CATEGORY = /^(?:.*\d.*|(?:a )?vista|amanha|boleto|cartao.*|credito|debito|dinheiro|ela|ele|especie|fixos?|hoje|mim|nada|nos|ontem|pag[ao]|parcelad[ao]|pendente|pix|quitad[ao]|tod[ao]s?|voces?|segunda.*|terca.*|quarta.*|quinta.*|sexta.*|sabado|domingo)$/;
const SAME_AS = { casa: 'Moradia', comida: 'Alimentação', diversao: 'Lazer', estudo: 'Educação' };

function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);

  [...a].forEach((letter, row) => {
    const current = [row + 1];

    [...b].forEach((other, column) => {
      current.push(Math.min(previous[column + 1] + 1, current[column] + 1, previous[column] + (letter === other ? 0 : 1)));
    });
    previous = current;
  });

  return previous[b.length];
}

function comparable(name) {
  return normalizeText(name).trim().replace(/s\b/g, '');
}

// Aceita plural, falta de acento e erro de digitação: "transprote" é Transporte.
function findCategory(name, customCategories) {
  const wanted = comparable(name);
  const labels = validCategories(customCategories);
  const slack = wanted.length >= 8 ? 2 : Number(wanted.length >= 5);

  return labels.find((label) => comparable(label) === wanted) || SAME_AS[wanted] ||
    labels.find((label) => slack && editDistance(comparable(label), wanted) <= slack) || null;
}

function canBeCategory(name) {
  const plain = normalizeText(name).trim();

  return /^\p{L}[\p{L} &-]{1,39}$/u.test(name) && plain.split(' ').length <= 3 && !NOT_A_CATEGORY.test(plain) && !SAVINGS_PLACE.test(plain);
}

function parseTarget(raw, today) {
  const text = normalizeText(raw || '');
  const day = text.match(/\bdia (\d{1,2})(?:\/(\d{1,2}))?\b/);
  const relative = text.match(/\b(anteontem|ontem|hoje)\b/)?.[1];
  const words = text.replace(/\bdia \d{1,2}(?:\/\d{1,2})?\b|r\$/g, ' ').split(/\s+/).map((word) => word.replace(/[,;]+$/, ''))
    .filter((word) => word && !NOISE.has(word));
  const date = relative && addDaysIso(today, -{ anteontem: 2, hoje: 0, ontem: 1 }[relative]);

  return {
    all: /\btod[ao]s\b/.test(text),
    hasDay: Boolean(day || relative),
    names: words.filter((word) => !/^\d/.test(word)),
    numbers: words.filter((word) => /^\d/.test(word)),
    onDay: (iso) => (!date || iso === date) &&
      (!day || (iso.slice(8) === day[1].padStart(2, '0') && (!day[2] || iso.slice(5, 7) === day[2].padStart(2, '0')))),
  };
}

function parseCategoryCommand(value) {
  const original = String(value || '').normalize('NFC').trim().replace(/[?!.]+$/g, '').replace(/\s+/g, ' ').replace(/,? por favor$/i, '');
  const command = normalizedCommand(original);

  if (LIST_RULES.test(command)) {
    return { action: 'rules' };
  }

  if (ORGANIZE.test(command)) {
    return { action: 'organize' };
  }

  if (FORGET_RULE.test(command)) {
    return { action: 'forget', name: command.match(FORGET_RULE)[1] };
  }

  if (original.length > 120 || /\n/.test(String(value))) {
    return null;
  }

  const fixed = readChange(original);

  // "Não foi 50, foi 60" fala do gasto que tem esse valor.
  if (fixed && !fixed.name) {
    return { action: 'move', always: false, canCreate: false, explicit: true, name: plainValue(fixed.value), target: fixed.wrong ? plainValue(fixed.wrong) : '' };
  }

  const always = /\bsempre\b/i.test(original);
  const text = always ? original.replace(/\bsempre\b,?/i, ' ').replace(/\s+/g, ' ').trim() : original;
  const cleanName = (name) => name.replace(/^(?:as?|os?|minhas?|meus?) /i, '').trim();
  const moved = MOVE.map((pattern) => text.match(pattern)).find(Boolean);

  if (moved) {
    const [, verb, target = '', name] = moved;

    return {
      action: 'move',
      always,
      // "passa o almoço para a Ana" não é uma categoria nova.
      canCreate: !/^pass/i.test(verb),
      explicit: /^(?:mov|classifi)/i.test(verb) || /\bcategoria\b/i.test(text),
      name: cleanName(name),
      target,
    };
  }

  const direct = text.match(CATEGORY_OF);

  if (direct) {
    return { action: 'move', always, canCreate: true, explicit: true, name: cleanName(direct[2]), target: direct[1] };
  }

  const rule = always && ALWAYS.map((pattern) => text.match(pattern)).find(Boolean);

  if (rule) {
    const [, target, link, name] = rule;

    // "eu sempre gasto muito em lazer" é um comentário, não um pedido.
    return {
      action: 'move', always, canCreate: false, explicit: !/^em$/i.test(link) && !/^eu /i.test(target) && target.split(' ').length <= 3,
      name: cleanName(name), target,
    };
  }

  const current = text.match(THIS_ONE);

  // "Foi 60 no mercado" tem um valor e um lugar: não é o nome de uma categoria.
  if (current && (!/\d/.test(current[2]) || JUST_AMOUNT.test(current[2]))) {
    return { action: 'move', always: false, canCreate: false, explicit: false, justNow: !current[1], known: true, name: cleanName(current[2]), target: '' };
  }

  const described = text.match(DESCRIBED);

  return described ? {
    action: 'move', always, canCreate: false, canSuggest: COMMON_NEW.test(normalizeText(described[2])), explicit: false,
    name: cleanName(described[2]), target: described[1],
  } : null;
}

// O valor, quando a mudança é de valor e não de categoria: "mudar uber para 30".
function newValueOf({ name }) {
  return JUST_AMOUNT.test(name) ? parsePositiveMoney(name.replace(/ reais$/i, '')) : null;
}

// "O último", "esse gasto" e "o de ontem" não dizem o nome de nada.
const saysNoName = (raw, today) => !parseTarget(raw, today).names.length;

// "Errei, foi 45" e "muda o último para 45": o valor certo do que acabou de ser anotado, e o errado, se foi dito.
function readLastFix(text, today) {
  const change = readChange(text);

  if (change && !change.name) {
    return change;
  }

  const command = parseCategoryCommand(text);
  const target = command?.action === 'move' ? parseTarget(command.target, today) : null;
  const value = target && !target.names.length && !target.numbers.length && !target.hasDay && !target.all ? newValueOf(command) : null;

  return value ? { name: '', value, wrong: null } : null;
}

function matchesTarget(description, { names, numbers }, valueMatches) {
  const text = normalizeText(description);
  const words = text.split(/[^a-z0-9]+/);
  const has = (word) => words.includes(word) || (word.length >= 4 && text.includes(word));

  return numbers.every((word) => has(word) || valueMatches(parsePositiveMoney(word))) &&
    (names.every(has) || sameMerchant(description, names.join(' ')));
}

module.exports = { canBeCategory, comparable, findCategory, matchesTarget, newValueOf, parseCategoryCommand, parseTarget, readLastFix, saysNoName };
