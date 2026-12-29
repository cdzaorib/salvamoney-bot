'use strict';

const { foldText } = require('../ai/privacy');
const { VALUE_SLOT } = require('./command-builder');
const { fromCents, parseMoneyToken, toCents } = require('./finance-utils');
const { findFriendMentions, normalizeNickname } = require('./friend-matcher');
const { FRIEND_SLOT, askFriend } = require('./missing-piece');
const { PHONE_TEXT } = require('./phone');

const SPLIT_VERB = /^(dividir|divide|dividi|divida|divido|dividimos|divdir|dvidir|divir|dividr|rachar|racha|rachei|rachamos|rachando)$/;
const CHARGE_VERB = /^(cobrar|cobra|cobre|cobrei)$/;
const OWE_VERB = /^(deve|devem|devendo)$/;
const DEBT_QUESTION = new Set(['algo', 'alguma', 'quanto', 'quanta', 'sera']);
const TOTAL_MARKERS = new Set(['dividir', 'divide', 'dividi', 'divida', 'divido', 'dividimos', 'divdir', 'dvidir', 'divir', 'dividr',
  'rachar', 'racha', 'rachei', 'rachamos', 'rachando', 'deu', 'total', 'gastei', 'paguei', 'foi', 'custou', 'saiu', 'conta']);
const BEFORE_NOUN = new Set(['a', 'as', 'cada', 'da', 'de', 'em', 'essa', 'esta', 'minha', 'na', 'nossa', 'outra', 'qual', 'que', 'sem', 'sua',
  'tem', 'tenho', 'toda', 'uma']);
const EXCLUDE_PAYER_PATTERNS = [
  /\b(somente|so|apenas|soh)\s+entre\b/,
  /\bentre\s+eles\b/,
  /\bsem\s+mim\b/,
  /\beu\s+nao\s+(participei|participo|entro|comi|bebi)\b/,
  /\bnao\s+conta\s+comigo\b/,
];
const FRACTION_WORDS = [
  { den: 2, num: 1, pattern: /^(metade|meio)$/ },
  { den: 3, num: 1, pattern: /^(terco|terca)$/ },
  { den: 4, num: 1, pattern: /^quarto$/ },
];
const STOP_WORDS = new Set([
  'a', 'as', 'o', 'os', 'um', 'uma', 'e', 'de', 'do', 'da', 'dos', 'das', 'com', 'c', 'c/', 'entre', 'no', 'na', 'nos', 'nas',
  'pelo', 'pela', 'via', 'em', 'para', 'pra', 'pro', 'me', 'eu', 'mim', 'que', 'foi', 'deu', 'conta', 'total', 'reais', 'real',
  'r$', 'x', 'vezes', 'vez', 'parcelado', 'parcelada', 'parcelas', 'cada', 'igual', 'igualmente', 'metade', 'meio', 'terco',
  'terca', 'quarto', 'dois', 'duas', 'tres', 'parte', 'somente', 'so', 'soh', 'apenas', 'sem', 'eles', 'elas', 'deve', 'devem',
  'devendo', 'paga', 'pagam', 'pagou', 'vai', 'pagar', 'fica', 'ficou', 'cartao', 'credito', 'debito', 'pix', 'gastei',
  'paguei', 'custou', 'saiu', 'por', 'cento', 'ao', 'todo', 'valor', 'mais', 'nao', 'participei', 'participo', 'entro', ':',
  ',', ';', 'cobrar', 'cobra', 'cobre', 'ele', 'ela', 'dele', 'dela', 'hoje', 'ontem', 'comigo', 'comprei', 'compramos', 'ja',
]);

const TOTAL_QUESTION = 'Qual foi o valor total? Responda só o número, como *150*.';
const MAX_INSTALLMENTS = 24;

// Um WhatsApp ou o código de 6 dígitos no lugar do apelido: "com 11 98888-7777", "tag 222222", "cobrar 50 de 222222".
// Seis dígitos soltos são um valor ("dividir 123456 com Carlos"). Só são uma pessoa depois de "tag" ou "código",
// ou depois de "com", "de" e "para" quando a frase traz outro valor.
const NOT_IN_NUMBER = '(?<![\\p{L}\\d]|\\d[.,])';
const NUMBER_ENDS = '(?![.,]?\\d)';
const PHONE_REFERENCE = new RegExp(`${NOT_IN_NUMBER}(?:(?:n[uú]mero|whats(?:app)?|zap|telefone|celular)\\s+)?(${PHONE_TEXT})${NUMBER_ENDS}`, 'giu');
const LABELED_CODE = new RegExp(`${NOT_IN_NUMBER}(?:tag|c[oó]digo)(?:\\s+d?el[ae])?\\s*:?\\s*(\\d{6})${NUMBER_ENDS}`, 'giu');
const CODE_AFTER_WORD = new RegExp(`(?<=${NOT_IN_NUMBER}(?:com|c/|de|da|do|para|pra)\\s+)(\\d{6})${NUMBER_ENDS}`, 'giu');
const NEXT_CODE = new RegExp(`^\\s*(?:,|e|,\\s*e)\\s+(\\d{6})${NUMBER_ENDS}`, 'iu');
// O jeito antigo de cobrar, "cobrar 222222 80 jantar". Com um amigo citado pelo apelido, os seis dígitos são o valor:
// "cobrar 150000 do Carlos em 2 vezes".
const CODE_AFTER_CHARGE = new RegExp(`(?<=${NOT_IN_NUMBER}(?:cobrar|cobra|cobre|cobrei)\\s+)(\\d{6})${NUMBER_ENDS}`, 'giu');
// "Pix 11 98888-7777" e "meu pix é 11 98888-7777" dão a chave Pix de quem fala, não a pessoa da conta.
const PIX_KEY_BEFORE = /(?<!\p{L})(?:pix|chave)(?:\s+(?:[ée]|eh|[oa]|meu|minha|pix|cpf|cnpj|celular|telefone|n[uú]mero))*\s*:?\s*$/iu;

// O que pode vir depois de "por 4" ou "em 3": o resto do pedido, não uma coisa contada ("por 4 reais").
const AFTER_HEAD_COUNT = new Set([',', ';', 'a', 'c', 'c/', 'cartao', 'com', 'credito', 'da', 'de', 'debito', 'do', 'e', 'em', 'entre', 'na',
  'no', 'o', 'pela', 'pelo', 'pix', 'via']);
const AFTER_EXTRA_PEOPLE = new Set([',', ';', 'na', 'no', 'pela', 'pelo', 'via']);
// "Em 4 pessoas" conta todo mundo. "Entre 3 amigos" pode contar ou não quem fala, por isso não vale como total.
const EVERYONE = /^(?:pessoas|partes)$/;
const PEOPLE = /^(?:pessoas?|amig[oa]s?|colegas?|outr[oa]s?)$/;
const PEOPLE_NUMBERS = { cinco: 5, dez: 10, dois: 2, duas: 2, nove: 9, oito: 8, quatro: 4, seis: 6, sete: 7, tres: 3, um: 1, uma: 1 };
// "Comprei por 80", "saiu por 60": depois destas palavras, "por" fala de preço.
const PRICE_VERB = /^(?:comprei|comprou|compramos|comprado|comprada|saiu|custou|paguei|pagamos|ficou|vendi)$/;
// "Eu pago 50", "minha parte é 50", "eu fico com 50": a parte de quem pagou a conta.
const OWN_SHARE_LEADS = [['eu', 'fico', 'com'], ['eu', 'entro', 'com'], ['eu', 'vou', 'pagar'], ['minha', 'parte'], ['eu', 'pago'],
  ['fico', 'com'], ['entro', 'com'], ['vou', 'pagar']];
const OWN_SHARE_FILLERS = new Set(['e', 'eh', 'foi', 'fica', 'de', 'so', 'apenas', ':']);
// Entre o apelido e o valor, estas palavras dizem que o valor é a parte do amigo: "Carlos paga 30", "Carlos me deve 150".
const SAYS_SHARE = /^(?:pag\w+|dev\w+|fic\w+|[:=])$/;
// "A Ana pagou", "ela que pagou", "quem pagou foi a Ana": a conta é da amiga, não de quem está falando.
// "A Ana me pagou" e "a Ana pagou a parte dela" falam de um acerto entre os dois, não de quem pagou a conta.
const PAID_NEXT = /^(?:(?:que|quem|ja|tambem) )*(?:(?:foi|e) (?:quem|que) )?(?:ja )?(?:acabou pagando|pagou|pagaram)(?! (?:(?:a|sua) parte|a d?el[ae]|(?:pra|para) mim|de volta)\b)\b/;
const PAID_BEFORE = /(?:^| )quem pagou (?:foi|e|era) (?:[oa] )?$/;
// Palavras de "quem pagou foi a Ana" e "ela já pagou tudo" não dão nome à compra.
const PAID_WORDS = /^(?:quem|ja|tambem|tudo|era|acabou|pagando|pagaram|dividiu|dividiram|rachou|racharam|gente|conosco)$/;
// "O Carlos dividiu a conta comigo", "a Bia rachou o uber com a gente": quem dividiu foi a amiga, e a conta é dela.
// Com "paguei" ou "gastei" na frase a conta é de quem fala, e a frase segue como sempre seguiu.
const THEY_SPLIT = /^(?:dividiu|dividiram|rachou|racharam)$/;
const SPLIT_NEXT = /^(?:(?:que|quem|ja|tambem) )*(?:dividiu|dividiram|rachou|racharam)\b/;
const SPEAKER_PAID = /(?:^| )(?:paguei|pagamos|gastei|gastamos|comprei|compramos|fui eu)(?: |$)/;
const WITH_SPEAKER = /(?:^| )(?:comigo|conosco|com (?:a gente|nos))(?: |$)/;
// "Com a gente" não diz quantas pessoas eram.
const WITH_GROUP = /(?:^| )(?:conosco|com (?:a gente|nos))(?: |$)/;
// "Comprei 2 pizzas por 80": depois de uma quantidade vem o nome da coisa, e não uma destas palavras.
const NOT_A_THING = /^(?:reais|real|contos?|pilas?|mil|vez|vezes|parcelas?|pessoas?|partes?|amig[oa]s?|colegas?|por|com|cada|para|pra|pro|entre)$/;

function tokenizeWithOriginal(text) {
  const prepared = String(text || '')
    .replace(/(\d)\s*%/g, '$1%')
    .replace(/[,;:](?=\s|$)/g, ' $& ')
    .replace(/\br\$\s*/gi, 'R$')
    .replace(/(\d)\s*x\b/gi, '$1x');

  return prepared.split(/\s+/).filter(Boolean).map((original) => ({
    norm: foldText(original).replace(/[!?.]+$/g, ''),
    original: original.replace(/[!?.]+$/g, ''),
  }));
}

function moneyValue(token) {
  if (!/^(r\$)?\d{1,3}(\.\d{3})+(,\d{1,2})?$|^(r\$)?\d+([.,]\d{1,2})?$/.test(token)) {
    return null;
  }

  const value = parseMoneyToken(token);

  return value !== null && value > 0 ? value : null;
}

function percentValue(token, next) {
  let match = token.match(/^(\d{1,3}(?:[.,]\d{1,2})?)%$/);

  if (match) {
    return Number(match[1].replace(',', '.'));
  }

  if (next === 'por' && /^\d{1,3}$/.test(token)) {
    return null;
  }

  match = token.match(/^(\d{1,3})$/);

  return match && next === '%' ? Number(match[1]) : null;
}

function fractionAt(tokens, index) {
  const token = tokens[index]?.norm;
  const match = token?.match(/^(\d)\/(\d)$/);

  if (match && Number(match[2]) > 0 && Number(match[1]) < Number(match[2])) {
    return { den: Number(match[2]), num: Number(match[1]), width: 1 };
  }

  const prefix = tokens[index]?.norm;
  const next = tokens[index + 1]?.norm;
  const multiplier = prefix === 'dois' || prefix === 'duas' ? 2 : prefix === 'tres' ? 3 : prefix === 'um' || prefix === 'uma' ? 1 : null;

  if (multiplier && next) {
    const word = FRACTION_WORDS.find(({ pattern }) => pattern.test(next.replace(/s$/, '')));

    if (word && multiplier < word.den) {
      return { den: word.den, num: multiplier * word.num, width: 2 };
    }
  }

  const word = FRACTION_WORDS.find(({ pattern }) => pattern.test(token || ''));

  return word && word.den === 2 ? { den: 2, num: 1, width: 1 } : null;
}

function installmentsFrom(tokens) {
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index].norm;
    let match = token.match(/^(\d{1,3})x$/);

    if (match) {
      return { count: Number(match[1]), indexes: [index] };
    }

    match = token.match(/^(\d{1,3})$/);

    if (match && ['vezes', 'parcelas'].includes(tokens[index + 1]?.norm)) {
      return { count: Number(match[1]), indexes: [index, index + 1] };
    }
  }

  return { count: null, indexes: [] };
}

function detectPayment(tokens, cards) {
  const folded = tokens.map((token) => token.norm).join(' ');
  const sortedCards = [...(cards || [])]
    .map((card) => ({ card, parts: normalizeNickname(card.apelido).split(' ').filter(Boolean) }))
    .sort((a, b) => b.parts.length - a.parts.length);

  for (let index = 0; index < tokens.length; index++) {
    const previous = tokens[index - 1]?.norm;

    if (!['no', 'na', 'pelo', 'pela', 'cartao', 'via'].includes(previous)) {
      continue;
    }

    for (const { card, parts } of sortedCards) {
      const slice = tokens.slice(index, index + parts.length).map((token) => normalizeNickname(token.norm));

      if (parts.length && slice.join(' ') === parts.join(' ')) {
        return {
          cardId: card.id,
          cardName: card.apelido,
          indexes: Array.from({ length: parts.length }, (_, offset) => index + offset),
          tipo: 'cartao',
        };
      }
    }
  }

  if (/\bpix\b/.test(folded)) {
    return { indexes: [], tipo: 'pix' };
  }

  if (/\bdebito\b/.test(folded)) {
    return { indexes: [], tipo: 'debito' };
  }

  if (/\b(cartao|credito)\b/.test(folded)) {
    return { indexes: [], tipo: 'cartao' };
  }

  return { indexes: [], tipo: null };
}

// Nomes citados depois de "com"/"entre" que não correspondem a amigos cadastrados.
// Gramática: com NOME ((, | e) NOME)* — qualquer outra palavra encerra a lista.
function unknownNames(tokens, usedIndexes) {
  const unknown = [];

  tokens.forEach((token, index) => {
    if (!['com', 'entre', 'c/'].includes(token.norm)) {
      return;
    }

    let expectName = true;

    for (let cursor = index + 1; cursor < tokens.length; cursor++) {
      const current = tokens[cursor];

      if (expectName && ['o', 'a', 'os', 'as'].includes(current.norm)) {
        continue;
      }

      if (!expectName) {
        if (['e', ','].includes(current.norm)) {
          expectName = true;
          continue;
        }

        break;
      }

      // "Entre eu, Carlos e João": quem fala também é um nome da lista, e ela continua depois dele.
      if (usedIndexes.has(cursor) || ['eu', 'mim'].includes(current.norm)) {
        expectName = false;
        continue;
      }

      // "Almocei com a Bia, rachei 60": depois da vírgula vem o pedido, e não mais um nome.
      if (STOP_WORDS.has(current.norm) || /\d/.test(current.norm) || !/^[\p{L}][\p{L}'-]*$/u.test(current.original) ||
        SPLIT_VERB.test(current.norm) || CHARGE_VERB.test(current.norm)) {
        break;
      }

      unknown.push(current.original);
      expectName = false;
    }
  });

  return [...new Set(unknown)];
}

function describe(tokens, usedIndexes, fallback = 'Divisão') {
  const words = tokens
    .filter((token, index) => !usedIndexes.has(index))
    .filter((token) => !STOP_WORDS.has(token.norm))
    .filter((token) => !/\d/.test(token.norm))
    .filter((token) => /^[\p{L}][\p{L}'-]*$/u.test(token.original))
    .map((token) => token.original)
    .slice(0, 4);
  const text = words.join(' ').trim();

  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : fallback;
}

// Os verbos do pedido não fazem parte do nome da compra.
function verbIndexes(tokens) {
  return tokens.flatMap(({ norm }, index) => (SPLIT_VERB.test(norm) || CHARGE_VERB.test(norm) ? [index] : []));
}

// A parte de quem pagou, quando ela foi dita: um valor, um percentual ou uma fração do total.
function ownCentsOf(own, totalCents) {
  if (!own) {
    return null;
  }

  if (Number.isInteger(own.explicitCents)) {
    return own.explicitCents;
  }

  return own.fraction ? Math.floor(totalCents * own.fraction.num / own.fraction.den) : Math.floor(totalCents * own.percent / 100);
}

// Prioridade: 1) valor devido explícito; 2) percentual ou fração; 3) divisão igual.
// Quem pagou absorve as diferenças de arredondamento; nenhum valor passa de 2 casas.
// `outsiders` são as pessoas da conta que não estão no app: a parte delas fica com quem pagou.
// `own` é a parte de quem pagou, quando ela foi dita na frase.
function computeShares({ includePayer, outsiders = 0, own = null, people, totalCents }) {
  const fixed = [];
  const equal = [];

  people.forEach((person) => {
    if (Number.isInteger(person.explicitCents)) {
      fixed.push({ ...person, cents: person.explicitCents, mode: 'explicito' });
    } else if (person.percent !== undefined && person.percent !== null) {
      fixed.push({ ...person, cents: totalCents === null ? null : Math.floor(totalCents * person.percent / 100), mode: 'percentual' });
    } else if (person.fraction) {
      fixed.push({ ...person, cents: totalCents === null ? null : Math.floor(totalCents * person.fraction.num / person.fraction.den), mode: 'fracao' });
    } else {
      equal.push(person);
    }
  });

  if (totalCents === null) {
    if (equal.length || fixed.some((person) => person.cents === null)) {
      return { error: 'missing_total' };
    }

    return {
      participants: fixed,
      payerCents: null,
    };
  }

  const ownCents = ownCentsOf(own, totalCents);
  const fixedSum = fixed.reduce((total, person) => total + person.cents, 0) + (ownCents || 0);

  if (fixedSum > totalCents) {
    return { error: 'over_total', fixedSum };
  }

  const remainder = totalCents - fixedSum;
  const divisor = equal.length + (includePayer && ownCents === null ? 1 : 0) + outsiders;
  const each = divisor > 0 ? Math.floor(remainder / divisor) : 0;
  const participants = [
    ...fixed,
    ...equal.map((person) => ({ ...person, cents: each, mode: 'igual' })),
  ];
  const friendsSum = participants.reduce((total, person) => total + person.cents, 0);

  if (participants.some((person) => person.cents <= 0)) {
    return { error: 'zero_share' };
  }

  // Com a parte de quem pagou dita e todos os amigos com valor, o que sobra não é de ninguém.
  if (ownCents !== null && divisor === 0 && remainder > 0) {
    return { error: 'under_total', fixedSum };
  }

  return {
    outsidersCents: outsiders * each,
    participants,
    payerCents: totalCents - friendsSum,
  };
}

// O que a pessoa escreveu no lugar do apelido: { phone } ou { tag }, com a posição no texto.
// `ifAlone` marca os seis dígitos que só são uma pessoa quando a frase não cita nenhum amigo pelo apelido.
function personReferences(text) {
  const typed = String(text || '');
  const spans = (pattern, key) => [...typed.matchAll(pattern)]
    .map((match) => ({ end: match.index + match[0].length, [key]: match[1], start: match.index }));
  const phones = spans(PHONE_REFERENCE, 'phone').filter(({ start }) => !PIX_KEY_BEFORE.test(typed.slice(0, start)));
  const sure = [...phones, ...spans(LABELED_CODE, 'tag')];
  const maybe = [...spans(CODE_AFTER_WORD, 'tag'), ...spans(CODE_AFTER_CHARGE, 'tag').map((span) => ({ ...span, ifAlone: true }))]
    .filter(({ start }) => !sure.some((other) => start >= other.start && start < other.end));
  const listed = [...sure, ...maybe];

  // "Com 222222 e 333333": a lista de pessoas continua.
  for (let index = 0; index < listed.length; index++) {
    const { end } = listed[index];
    const next = typed.slice(end).match(NEXT_CODE);

    if (next) {
      maybe.push({ end: end + next[0].length, start: end + next[0].length - 6, tag: next[1] });
      listed.push(maybe[maybe.length - 1]);
    }
  }

  const rest = [...listed].sort((a, b) => b.start - a.start)
    .reduce((left, { end, start }) => `${left.slice(0, start)} ${left.slice(end)}`, typed);

  return [...sure, ...(hasAmount(rest) ? maybe : [])].sort((a, b) => a.start - b.start);
}

// O número de parcelas ("em 10 vezes") não é outro valor da frase.
function hasAmount(text) {
  const tokens = tokenizeWithOriginal(text);
  const counted = installmentsFrom(tokens).indexes;

  return tokens.some(({ norm }, index) => !counted.includes(index) && moneyValue(norm) !== null);
}

// Troca cada código ou WhatsApp pelo apelido do amigo. Volta null quando algum não é de um amigo ativo.
function withNicknames(text, friends, phoneOwners) {
  const typed = String(text || '');
  const namesFriend = () => findFriendMentions(typed, friends).matches.length > 0;

  return personReferences(typed).reverse().reduce((named, { end, ifAlone, phone, start, tag }) => {
    if (named === null || (ifAlone && namesFriend())) {
      return named;
    }

    const friend = friends.find((item) => item.tag === (tag || phoneOwners[phone]));

    return friend ? `${named.slice(0, start)}${friend.apelido}${named.slice(end)}` : null;
  }, typed);
}

function peopleNumber(token) {
  const norm = token?.norm || '';

  return /^\d{1,2}$/.test(norm) ? Number(norm) : PEOPLE_NUMBERS[norm] || null;
}

// Quantas pessoas dividiram a conta, quando nem todas estão no app. "Por 4", "em 4 pessoas", "entre 4" e
// "éramos 4" dizem o total de pessoas; "e mais 2 pessoas" e "e 2 amigos", quantas além das citadas.
function headCountFrom(tokens, taken, mentioned) {
  const found = { extras: 0, indexes: [], total: null };
  const verbAt = tokens.findIndex(isSplitVerb);
  const numberAt = (index) => (taken.has(index) || found.indexes.includes(index) ? null : peopleNumber(tokens[index]));
  const isPeople = (index, noun = PEOPLE) => noun.test(tokens[index]?.norm || '');
  const endsAt = (index, allowed) => index >= tokens.length || allowed.has(tokens[index].norm);
  const take = (from, to) => found.indexes.push(...Array.from({ length: to - from + 1 }, (_, offset) => from + offset));
  // Sem "pessoas" depois, o número só conta gente quando vem depois do pedido de dividir e cabe na conta:
  // "rachei o presente que comprei por 80" e "dividi o ingresso por 60" falam de preço.
  const fitsBill = (index, at) => {
    const bills = tokens.filter((token, other) => other !== at && !taken.has(other) && moneyValue(token.norm) !== null);

    return verbAt >= 0 && verbAt < index && !PRICE_VERB.test(tokens[index - 1]?.norm || '') &&
      (bills.length ? bills.some((token) => moneyValue(token.norm) > numberAt(at)) : numberAt(at) <= 10);
  };

  tokens.forEach(({ norm }, index) => {
    const wePeople = ['eramos', 'somos', 'estavamos', 'fomos'].includes(norm);

    if (wePeople || ['por', 'em', 'entre', 'para', 'pra'].includes(norm)) {
      const at = index + 1 + Number((wePeople ? ['em'] : ['os', 'as', 'nos']).includes(tokens[index + 1]?.norm));
      const alone = wePeople || (['por', 'entre'].includes(norm) && fitsBill(index, at));

      if (numberAt(at) >= 2 && (isPeople(at + 1, EVERYONE) || (alone && endsAt(at + 1, AFTER_HEAD_COUNT)))) {
        found.total = numberAt(at);
        take(index, at + Number(isPeople(at + 1, EVERYONE)));
      }
    } else if (norm === 'mais' && numberAt(index + 1)) {
      const afterFriend = ['e', ','].includes(tokens[index - 1]?.norm) && mentioned.has(index - 2) && numberAt(index + 1) <= 10;

      if (isPeople(index + 2) || (afterFriend && endsAt(index + 2, AFTER_EXTRA_PEOPLE))) {
        found.extras += numberAt(index + 1);
        take(index, index + 1 + Number(isPeople(index + 2)));
      }
    } else if (numberAt(index) && isPeople(index + 1) && tokens[index - 1]?.norm === 'e') {
      found.extras += numberAt(index);
      take(index, index + 1);
    }
  });

  return found;
}

// A parte de quem pagou, dita depois do pedido de dividir: "dividir 100 com Carlos e Bia, eu pago 50".
// Antes do pedido, "eu pago 100 e divido com Carlos" fala da conta inteira.
function ownShareFrom(tokens, taken, from) {
  for (let index = from; index < tokens.length; index++) {
    const lead = OWN_SHARE_LEADS.find((words) => words.every((word, offset) => tokens[index + offset]?.norm === word && !taken.has(index + offset)));
    let at = index + (lead?.length || 0);

    while (lead && OWN_SHARE_FILLERS.has(tokens[at]?.norm) && at < index + lead.length + 2) {
      at += 1;
    }

    const norm = lead && !taken.has(at) ? tokens[at]?.norm || '' : '';
    const percent = percentValue(norm, tokens[at + 1]?.norm);
    const fraction = norm ? fractionAt(tokens, at) : null;
    const value = moneyValue(norm);
    const width = fraction ? fraction.width : 1;

    if (percent !== null || fraction || value !== null) {
      return {
        ...(percent !== null ? { percent } : fraction ? { fraction } : { explicitCents: toCents(value) }),
        indexes: Array.from({ length: at + width - index }, (_, offset) => index + offset),
      };
    }
  }

  return null;
}

// O amigo citado nesse trecho é quem pagou a conta?
// "Dividi 100 com Carlos, ele pagou 30" não conta: dito depois do pedido e menor que a conta, o valor é a parte do amigo.
function paidTheBill(tokens, { end, start }, taken) {
  const words = (from, to) => tokens.slice(Math.max(0, from), Math.max(0, to)).map((token) => token.norm).join(' ');

  if (PAID_BEFORE.test(`${words(start - 5, start)} `)) {
    return true;
  }

  // "O Carlos dividiu a conta comigo": sem um "dividi" de quem fala, a divisão é do amigo.
  if (SPLIT_NEXT.test(words(end + 1, end + 4))) {
    return !tokens.some(isSplitVerb) && !SPEAKER_PAID.test(words(0, tokens.length)) && WITH_SPEAKER.test(words(0, tokens.length));
  }

  if (!PAID_NEXT.test(words(end + 1, end + 6))) {
    return false;
  }

  let at = tokens.findIndex((token, index) => index > end && /^(?:pagou|pagaram|pagando)$/.test(token.norm)) + 1;

  at += Number(['so', 'apenas', 'somente', 'uns'].includes(tokens[at]?.norm));

  const norm = tokens[at]?.norm || '';
  const value = moneyValue(norm);
  const isPart = percentValue(norm, tokens[at + 1]?.norm) !== null || Boolean(fractionAt(tokens, at)) ||
    (value !== null && tokens.some((token, index) => index !== at && !taken.has(index) && moneyValue(token.norm) > value));

  return !(isPart && at > tokens.findIndex(isSplitVerb));
}

// Quem pagou foi o amigo: é ele quem registra a divisão. O que se sabe da conta vai na resposta, para ele só copiar.
function billPaidBy(whoPaid, tokens, taken, { headCount, matches, own }) {
  const billAt = tokens.findIndex((token, index) => !taken.has(index) && moneyValue(token.norm) !== null);
  const billCents = billAt < 0 ? null : toCents(moneyValue(tokens[billAt].norm));
  const unknownSeats = !headCount.extras && WITH_GROUP.test(tokens.map(({ norm }) => norm).join(' '));
  const seats = headCount.total || (unknownSeats ? null : matches.length + 1 + headCount.extras);
  const unnamed = tokens.flatMap(({ norm }, index) => (PAID_WORDS.test(norm) ? [index] : []));

  return {
    apelido: whoPaid.friend.apelido,
    description: describe(tokens, new Set([...taken, ...verbIndexes(tokens), ...unnamed]), '') || null,
    others: matches.filter((match) => match !== whoPaid).map(({ friend }) => friend.apelido),
    shareCents: billCents === null ? null : own?.explicitCents ?? (seats ? Math.floor(billCents / seats) : null),
    totalCents: billCents,
  };
}

// "Dividir 100 por 2 com Carlos e Bia": foram ditas menos pessoas do que os nomes da frase.
function tooManyNames({ extras, total }, people, includePayer) {
  const names = [...(includePayer ? ['você'] : []), ...people.map((person) => person.apelido), ...(extras ? [`mais ${extras}`] : [])];
  const named = people.length + (includePayer ? 1 : 0) + extras;

  return `Você falou em ${total} pessoas, mas contei ${named}: ${names.slice(0, -1).join(', ')} e ${names.at(-1)}. Confira e envie de novo.${
    includePayer && total === named - 1 ? ' Se você não entrou na conta, escreva *sem mim* no fim.' : ''}`;
}

// A frase está na terceira pessoa ("o Carlos dividiu comigo") e não diz que quem fala pagou.
function saysTheySplit(tokens) {
  return tokens.some(({ norm }) => THEY_SPLIT.test(norm)) && !SPEAKER_PAID.test(tokens.map(({ norm }) => norm).join(' '));
}

// "Paguei 100 do almoço e o Carlos dividiu comigo": quem fala pagou, então a divisão é de quem fala.
// "Com a gente" fica de fora, porque não diz quantas pessoas eram.
function theySplitWithPayer(tokens) {
  const all = tokens.map(({ norm }) => norm).join(' ');

  return tokens.some(({ norm }) => THEY_SPLIT.test(norm)) && SPEAKER_PAID.test(all) && / comigo(?: |$)/.test(all) && !WITH_GROUP.test(all);
}

// "Comprei 2 pizzas por 80": o 2 é a quantidade, e o preço é o que vem depois do "por".
// Só vale quando o preço é maior que a quantidade e a frase fala de compra, para "dividir 150 da pizza por 3" seguir como está.
// Com "cada" depois do preço ("2 ingressos por 150 cada"), a conta é a quantidade vezes o preço.
function quantitiesIn(tokens, taken) {
  const saysPrice = tokens.some(({ norm }) => PRICE_VERB.test(norm));

  return tokens.flatMap(({ norm }, at) => {
    const thing = tokens[at + 1]?.norm || '';

    if (taken.has(at) || !/^\d{1,3}$/.test(norm) || !/^\p{L}{3,}$/u.test(thing) || NOT_A_THING.test(thing)) {
      return [];
    }

    const porAt = tokens.findIndex((token, index) => index > at + 1 && index <= at + 4 && token.norm === 'por');
    const price = porAt < 0 || taken.has(porAt + 1) ? null : moneyValue(tokens[porAt + 1]?.norm || '');
    const after = tokens[porAt + 2]?.norm || '';

    return price !== null && price > Number(norm) && (price >= 10 || saysPrice) && !PEOPLE.test(after) && !EVERYONE.test(after)
      ? [{ at, each: after === 'cada', priceAt: porAt + 1 }]
      : [];
  });
}

// "Minha dívida" é um nome; "divida 150 com Carlos" é um pedido.
function isSplitVerb({ norm, original }, index, tokens) {
  return SPLIT_VERB.test(norm) && (norm !== 'divida' || !(/í/i.test(original) || BEFORE_NOUN.has(tokens[index - 1]?.norm)));
}

function hasSplitIntent(tokens) {
  return tokens.some(isSplitVerb);
}

// A mesma frase com um lugar para o que falta: a resposta da pessoa completa o pedido.
function withSlots(tokens, { needsFriend = false, valueAt = null }) {
  const words = tokens.map(({ original }) => original);

  return [
    ...(valueAt === null ? words : [...words.slice(0, valueAt), VALUE_SLOT, ...words.slice(valueAt)]),
    ...(needsFriend ? ['com', FRIEND_SLOT] : []),
  ].join(' ');
}

const hasMoney = (tokens) => tokens.some(({ norm }) => moneyValue(norm) !== null);

// "Cobrar 50" e "cobrar 50 do João": falta a pessoa, ou ela ainda não está nos amigos.
function chargeWithoutFriend(tokens, friends) {
  const [verb, ...rest] = tokens;

  if (!friends.length || !CHARGE_VERB.test(verb.norm)) {
    return null;
  }

  const value = rest.find(({ norm }) => moneyValue(norm) !== null);
  const isOther = rest.some(({ norm }) => !STOP_WORDS.has(norm) && moneyValue(norm) === null);

  return {
    error: value
      ? `${isOther ? 'Não achei essa pessoa entre seus amigos. ' : ''}${askFriend('cobrar', friends)}`
      : 'Quanto você quer cobrar? Responda só o valor, como *50*.',
    template: `cobrar ${value ? value.norm.replace('r$', '') : VALUE_SLOT} de ${FRIEND_SLOT}`,
  };
}

// `phoneOwners` diz de quem é cada WhatsApp citado na frase: { '11 98888-7777': '222222' }.
function parseSplitMessage(typed, { cards = [], friends = [], phoneOwners = {} } = {}) {
  // O código ou o WhatsApp de um amigo vale como o apelido dele. Daqui em diante a frase é a mesma.
  const text = withNicknames(typed, friends, phoneOwners);
  const tokens = tokenizeWithOriginal(text ?? typed);
  const chargeIntent = tokens.some((token) => CHARGE_VERB.test(token.norm));
  const oweIntent = tokens.some((token) => OWE_VERB.test(token.norm));
  const ownSplit = hasSplitIntent(tokens);
  // "Paguei 100 e o Carlos dividiu comigo" é a divisão de quem fala, dita de outro jeito.
  const sharedWithMe = text !== null && !ownSplit && !chargeIntent && !oweIntent && theySplitWithPayer(tokens);
  const splitIntent = ownSplit || sharedWithMe;
  const splitVerbAt = tokens.findIndex(sharedWithMe ? ({ norm }) => THEY_SPLIT.test(norm) : isSplitVerb);
  // "O Carlos dividiu comigo" nunca vira divisão: no máximo a resposta diz que quem pagou é quem registra.
  const theirSplit = text !== null && !splitIntent && !chargeIntent && !oweIntent && saysTheySplit(tokens);

  if (!splitIntent && !chargeIntent && !oweIntent && !theirSplit) {
    return null;
  }

  // "O Carlos me deve algo?" pergunta pelo saldo. Sem valor na frase, não é um pedido de cobrança.
  if (oweIntent && !chargeIntent && !splitIntent && !hasMoney(tokens) && (/\?\s*$/.test(typed) || tokens.some(({ norm }) => DEBT_QUESTION.has(norm)))) {
    return null;
  }

  if (text === null) {
    return {
      error: `Para ${splitIntent ? 'dividir' : 'cobrar'}, a pessoa precisa ser sua amiga aqui. Envie *adicionar amigo* e o WhatsApp dela, com DDD.`,
    };
  }

  const folded = foldText(text).replace(/\s+/g, ' ').trim();
  const { ambiguous, matches } = findFriendMentions(text, friends);

  if (!matches.length && !ambiguous.length) {
    // Sem um amigo na frase, "paguei 100 e meu irmão dividiu comigo" segue como um gasto comum.
    if (!splitIntent || sharedWithMe) {
      return chargeIntent ? chargeWithoutFriend(tokens, friends) : null;
    }

    const unknown = unknownNames(tokens, new Set());

    if (unknown.length) {
      return {
        error: `Não encontrei ${unknown.join(', ')} entre seus amigos. Para adicionar: *adicionar amigo* e o WhatsApp da pessoa, com DDD.`,
      };
    }

    const needsTotal = !hasMoney(tokens);

    return {
      error: friends.length && needsTotal ? TOTAL_QUESTION : askFriend('dividir', friends),
      ...(friends.length ? { template: withSlots(tokens, { needsFriend: true, valueAt: needsTotal ? splitVerbAt + 1 : null }) } : {}),
    };
  }

  if (ambiguous.length && !theirSplit) {
    const { options, word } = ambiguous[0];

    return {
      ambiguity: `Qual ${word[0].toUpperCase()}${word.slice(1)}? ${options.map((friend) => friend.apelido).join(' ou ')}. Reenvie usando o apelido completo.`,
    };
  }

  // Mapeia menções para índices de tokens (todas as ocorrências de cada apelido).
  const occurrences = new Map();
  const usedIndexes = new Set();
  const people = [];

  matches.forEach(({ friend }) => {
    const parts = normalizeNickname(friend.apelido).split(' ');
    const ranges = [];

    for (let index = 0; index < tokens.length; index++) {
      if (usedIndexes.has(index)) {
        continue;
      }

      const slice = tokens.slice(index, index + parts.length).map((token) => normalizeNickname(token.norm));

      if (slice.join(' ') === parts.join(' ')) {
        ranges.push({ end: index + parts.length - 1, start: index });
        slice.forEach((_, offset) => usedIndexes.add(index + offset));
        index += parts.length - 1;
      } else if (parts.length > 1 && normalizeNickname(tokens[index].norm) === parts[0] &&
        !matches.some((other) => other.friend.tag !== friend.tag && normalizeNickname(other.friend.apelido) === parts[0])) {
        ranges.push({ end: index, start: index });
        usedIndexes.add(index);
      }
    }

    occurrences.set(friend.tag, ranges);
  });

  // Pronome ("ele paga 30%") só é associado quando há um único amigo citado.
  if (!theirSplit && matches.length > 1 && tokens.some((token) => ['ele', 'ela'].includes(token.norm))) {
    return {
      ambiguity: 'Não sei a quem "ele/ela" se refere. Reenvie usando o apelido. Exemplo: dividir 90 com Carlos e Ana, Ana paga 30',
    };
  }

  if (matches.length === 1) {
    tokens.forEach((token, index) => {
      if (['ele', 'ela'].includes(token.norm) && !usedIndexes.has(index)) {
        occurrences.get(matches[0].friend.tag).push({ end: index, start: index });
        usedIndexes.add(index);
      }
    });
  }

  const mentioned = new Set(usedIndexes);

  // O "dividiu" do amigo é o verbo do pedido: não é nome de compra nem de pessoa.
  if (sharedWithMe) {
    tokens.forEach(({ norm }, index) => THEY_SPLIT.test(norm) && usedIndexes.add(index));
  }

  const payment = detectPayment(tokens, cards);

  payment.indexes.forEach((index) => usedIndexes.add(index));

  const installments = installmentsFrom(tokens);

  installments.indexes.forEach((index) => usedIndexes.add(index));

  const quantities = quantitiesIn(tokens, usedIndexes).map(({ at, each, priceAt }) => {
    if (each) {
      const total = (Number(tokens[at].norm) * moneyValue(tokens[priceAt].norm)).toFixed(2).replace('.', ',');

      tokens[priceAt] = { ...tokens[priceAt], norm: total };
    }

    usedIndexes.add(at);

    return at;
  });

  const headCount = headCountFrom(tokens, usedIndexes, mentioned);

  headCount.indexes.forEach((index) => usedIndexes.add(index));

  const own = splitIntent ? ownShareFrom(tokens, usedIndexes, splitVerbAt + 1) : null;

  (own?.indexes || []).forEach((index) => usedIndexes.add(index));

  const whoPaid = splitIntent || theirSplit
    ? matches.find(({ friend }) => occurrences.get(friend.tag).some((range) => paidTheBill(tokens, range, usedIndexes)))
    : null;

  // Daqui não sai cobrança contra quem pagou a conta.
  if (whoPaid) {
    return { paidBy: billPaidBy(whoPaid, tokens, usedIndexes, { headCount, matches, own }) };
  }

  if (theirSplit) {
    return null;
  }

  const mentionStarts = [...occurrences.values()].flat().map((range) => range.start);

  function valueAfter(range, person) {
    // Valor logo após o apelido ("Carlos me deve 150", "Carlos 50", "Carlos paga 30%").
    let saysShare = false;

    for (let cursor = range.end + 1; cursor <= range.end + 5 && cursor < tokens.length; cursor++) {
      if (mentionStarts.includes(cursor) || [',', ';'].includes(tokens[cursor].norm)) {
        return false;
      }

      if (usedIndexes.has(cursor)) {
        continue;
      }

      const percent = percentValue(tokens[cursor].norm, tokens[cursor + 1]?.norm);

      if (percent !== null) {
        person.percent = percent;
        usedIndexes.add(cursor);
        return true;
      }

      const fraction = fractionAt(tokens, cursor);

      if (fraction) {
        person.fraction = fraction;
        for (let offset = 0; offset < fraction.width; offset++) {
          usedIndexes.add(cursor + offset);
        }
        return true;
      }

      const value = moneyValue(tokens[cursor].norm);

      if (value !== null && !['vezes', 'parcelas'].includes(tokens[cursor + 1]?.norm)) {
        person.explicitCents = toCents(value);
        // Sem "paga" ou "deve" no meio, o número pode ser a conta inteira: "dividir com Carlos 150".
        person.looseAt = saysShare ? null : cursor;
        usedIndexes.add(cursor);
        return true;
      }

      saysShare = saysShare || SAYS_SHARE.test(tokens[cursor].norm);
    }

    return false;
  }

  function valueBefore(range, person) {
    // Forma "cobrar 80 do Carlos": valor antes do apelido.
    const before = tokens[range.start - 1]?.norm;
    const valueIndex = ['do', 'da', 'pro', 'pra', 'de', 'para'].includes(before) ? range.start - 2 : null;
    const value = valueIndex !== null && !usedIndexes.has(valueIndex) ? moneyValue(tokens[valueIndex]?.norm || '') : null;

    if (value !== null && (chargeIntent || oweIntent)) {
      person.explicitCents = toCents(value);
      usedIndexes.add(valueIndex);
      return true;
    }

    return false;
  }

  matches.forEach(({ friend }) => {
    const person = { apelido: friend.apelido, tag: friend.tag };
    const ranges = occurrences.get(friend.tag) || [];

    if (!ranges.some((range) => valueAfter(range, person))) {
      ranges.some((range) => valueBefore(range, person));
    }

    people.push(person);
  });

  const unknown = unknownNames(tokens, usedIndexes);

  if (unknown.length) {
    return {
      error: `Não encontrei ${unknown.join(', ')} entre seus amigos. Confira o apelido em: meus amigos`,
    };
  }

  // "Dividir com Carlos 150": o único valor da frase é a conta inteira, não a parte do Carlos.
  const loose = people.filter((person) => Number.isInteger(person.looseAt));
  const counted = [...installments.indexes, ...quantities, ...headCount.indexes, ...(own?.indexes || [])];
  const amounts = tokens.filter((token, index) => !counted.includes(index) && moneyValue(token.norm) !== null);
  let totalCents = null;

  if (splitIntent && !chargeIntent && !oweIntent && amounts.length === 1 && loose.length === 1) {
    const [person] = loose;

    totalCents = person.explicitCents;
    person.explicitCents = null;
    // A parte do amigo pode estar em outro ponto da frase: "dividir com Carlos 150, ele paga 30%".
    occurrences.get(person.tag).some((range) => valueAfter(range, person));
  }

  // Total: primeiro valor livre depois de um marcador ("dividir 150", "a conta deu 300").
  for (let index = 0; totalCents === null && index < tokens.length; index++) {
    if (usedIndexes.has(index)) {
      continue;
    }

    const value = moneyValue(tokens[index].norm);

    if (value === null || percentValue(tokens[index].norm, tokens[index + 1]?.norm) !== null) {
      continue;
    }

    const window = tokens.slice(Math.max(0, index - 3), index).map((token) => token.norm);

    if (window.some((word) => TOTAL_MARKERS.has(word)) || splitIntent) {
      totalCents = toCents(value);
      usedIndexes.add(index);
      break;
    }
  }

  // Quem diz a própria parte participa da conta.
  const includePayer = Boolean(own) || !EXCLUDE_PAYER_PATTERNS.some((pattern) => pattern.test(folded));
  const kind = totalCents === null && (chargeIntent || oweIntent) ? 'charge' : 'split';

  // No Pix e no débito não há parcelas: o pedido segue como uma conta só.
  if (kind === 'split' && installments.count > MAX_INSTALLMENTS && !['pix', 'debito'].includes(payment.tipo)) {
    return { error: `Consigo dividir em até ${MAX_INSTALLMENTS} parcelas. Envie de novo com ${MAX_INSTALLMENTS} parcelas ou menos.` };
  }

  if (kind === 'split' && totalCents === null) {
    return { error: TOTAL_QUESTION, template: withSlots(tokens, { valueAt: splitVerbAt + 1 }) };
  }

  // Quem está na conta: os amigos citados, quem pagou e as pessoas que não estão no app.
  const named = people.length + (includePayer ? 1 : 0) + headCount.extras;
  const outsiders = kind === 'split' ? (headCount.total ?? named) - (named - headCount.extras) : 0;

  if (kind === 'split' && headCount.total !== null && headCount.total < named) {
    return { error: tooManyNames(headCount, people, includePayer) };
  }

  const shares = computeShares({ includePayer, outsiders, own, people, totalCents });

  if (shares.error === 'missing_total') {
    const [{ apelido, tag }] = people;
    const [mention] = occurrences.get(tag);

    return people.length > 1
      ? { error: `Quanto é de cada pessoa? Exemplo: *cobrar ${people.map((person) => `${person.apelido} 40`).join(' e ')}*.` }
      : { error: `Quanto ${chargeIntent ? 'você quer cobrar de' : 'é a parte de'} *${apelido}*? Responda só o valor, como *50*.`, template: withSlots(tokens, { valueAt: mention.end + 1 }) };
  }

  if (shares.error === 'over_total' || shares.error === 'under_total') {
    return {
      error: `${own ? 'A sua parte e a dos amigos somam' : 'Os valores dos amigos somam'} R$ ${fromCents(shares.fixedSum).toFixed(2).replace('.', ',')}, ${
        shares.error === 'over_total' ? 'mais' : 'menos'} que o total. Confira e envie de novo.`,
    };
  }

  if (shares.error === 'zero_share') {
    return {
      error: 'Com esses valores a parte de alguém ficou zerada. Confira os valores e envie de novo.',
    };
  }

  verbIndexes(tokens).forEach((index) => usedIndexes.add(index));

  return {
    draft: {
      description: describe(tokens, usedIndexes, kind === 'charge' ? 'Cobrança' : 'Divisão'),
      includePayer,
      installments: installments.count && installments.count >= 2 ? Math.min(installments.count, MAX_INSTALLMENTS) : null,
      kind,
      // Pessoas da conta que não estão no app: a parte delas fica com quem pagou.
      ...(outsiders > 0 ? { outsiders, outsidersCents: shares.outsidersCents } : {}),
      participants: shares.participants.map((person) => ({
        apelido: person.apelido,
        cents: person.cents,
        mode: person.mode,
        tag: person.tag,
      })),
      payerCents: shares.payerCents,
      payment: {
        cardId: payment.cardId || null,
        cardName: payment.cardName || null,
        tipo: payment.tipo,
      },
      totalCents,
    },
  };
}

module.exports = {
  computeShares,
  parseSplitMessage,
  personReferences,
  tokenizeWithOriginal,
};
