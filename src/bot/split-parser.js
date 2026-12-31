'use strict';

const { foldText } = require('../ai/privacy');
const { saidAmounts } = require('./amount-text');
const { VALUE_SLOT } = require('./command-builder');
const { formatCents, fromCents, joinNames, parseMoneyToken, plainValue, toCents } = require('./finance-utils');
const { findFriendMentions, normalizeNickname } = require('./friend-matcher');
const { FRIEND_SLOT, INVITE, askFriend } = require('./missing-piece');
const { PHONE_TEXT } = require('./phone');

const SPLIT_VERB = /^(?:dividir|divide|dividi|divida|dividam|divido|dividimos|dividindo|divdir|dvidir|divir|dividr|rachar|racha|rache|rachem|racho|rachei|rachamos|rachando|ratear|rateia|rateie|rateei|rateamos)$/;
// "Divide" e "racha" pedem agora, sobre algo que a pessoa acabou de contar. "Dividir com Carlos" pode ser uma conta nova.
const SPLIT_ORDER = /^(?:divide|divida|dividam|racha|rache|rachem|rateia|rateie)$/;
// "Uma TV dividida com a Bia" é um pedido; "dividida em 10x" é só o parcelamento.
const SPLIT_DONE = /^(?:dividid[oa]s?|rachad[oa]s?)$/;
const HALVES = /^(?:meio [ae] meio|50\/50)(?: |$)/;
const CHARGE_VERB = /^(cobrar|cobra|cobre|cobrei)$/;
const OWE_VERB = /^(deve|devem|devendo)$/;
// "Tô devendo" e "fiquei devendo" são de quem fala. "A Bia tá me devendo" é da Bia.
const I_OWE_BEFORE = /(?:^| )(?:to|tou|estou|fiquei|fico|ficarei|ando|continuo|sigo|vou ficar)(?: (?:ainda|so|te|lhe|ja))* $/;
const NOT_BEFORE = /(?:^| )(?:nao|nem)(?: (?:quero|queria|vou|vamos|precisa|preciso|e|era|da|consigo|pode|pra|para|mais|me|se))* $/;
const DEBT_QUESTION = new Set(['algo', 'alguma', 'quanto', 'quanta', 'sera']);
const TOTAL_MARKERS = new Set(['dividir', 'divide', 'dividi', 'divida', 'divido', 'dividimos', 'divdir', 'dvidir', 'divir', 'dividr',
  'rachar', 'racha', 'rachei', 'rachamos', 'rachando', 'deu', 'total', 'gastei', 'paguei', 'foi', 'custou', 'saiu', 'conta']);
// "80 desses 200" e "dos 300 reais, 100 são meus": o valor logo depois é a conta inteira.
const OF_TOTAL = /^(?:dos|desses|destes|daqueles|nesses)$/;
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
  { den: 2, num: 1, pattern: /^metade$/ },
  { den: 3, num: 1, pattern: /^(terco|terca)$/ },
  { den: 4, num: 1, pattern: /^quart[oa]$/ },
  { den: 5, num: 1, pattern: /^quinto$/ },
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
// Palavras de ligação, de pedido e de acerto: contam a história da conta, mas não dão nome a ela.
const NOT_A_NAME = new Set([
  'acabou', 'agora', 'ai', 'ainda', 'alias', 'ando', 'ao', 'aqui', 'bancaram', 'bancou', 'cade', 'combinou', 'compraram', 'comprou',
  'conosco', 'continuo', 'dai', 'dar', 'depois', 'dessa', 'dessas', 'desse', 'desses', 'desta', 'deste', 'devo', 'devolve', 'devolver',
  'disse', 'disso', 'disto', 'dividiram', 'dividiu', 'eh', 'emprestado', 'emprestou', 'entao', 'era', 'eramos', 'essa', 'essas', 'esse',
  'esses', 'esta', 'estas', 'este', 'estes', 'estou', 'falou', 'favor', 'ficar', 'fico', 'fiquei', 'fomos', 'fui', 'gastamos', 'gente',
  'iguais', 'isso', 'isto', 'juntos', 'la', 'logo', 'mandar', 'mas', 'meu', 'meus', 'minha', 'minhas', 'nois', 'obrigada', 'obrigado',
  'oi', 'ola', 'outra', 'outras', 'outro', 'outros', 'paga', 'pagamos', 'pagando', 'pagaram', 'pagas', 'pago', 'pagos', 'partes', 'pode',
  'poderia', 'pois', 'porque', 'pq', 'preciso', 'prometeu', 'quem', 'quer', 'queria', 'quero', 'quinto', 'racharam', 'rachou', 'restante',
  'resto', 'sao', 'sendo', 'serio', 'sobra', 'somos', 'sou', 'tambem', 'tenho', 'to', 'tou', 'tudo', 'ultima', 'ultimo', 'valeu', 'vamos',
  'voce', 'vou',
]);
// "Almocei com a Bia" já diz o que foi comprado.
const MEALS = { almocamos: 'Almoço', almocei: 'Almoço', jantamos: 'Jantar', jantei: 'Jantar', lanchamos: 'Lanche', lanchei: 'Lanche' };

const TOTAL_QUESTION = 'Qual foi o valor total? Responda só o número, como *150*.';
const MAX_INSTALLMENTS = 24;
// Acima disso a mensagem é um texto colado, não alguém dizendo a parte de cada um.
const MAX_WORDS = 80;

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
const PIX_KEY_BEFORE = /(?<!\p{L})(?:(?:meu|minha)\s+)?(?:pix|chave)(?:\s+(?:[ée]|eh|[oa]|meu|minha|pix|cpf|cnpj|celular|telefone|n[uú]mero))*\s*:?\s*$/iu;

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
// "A Ana pagou", "ela que pagou", "quem pagou foi a Ana": a conta é da amiga, não de quem está falando.
// "A Ana me pagou" e "a Ana pagou a parte dela" falam de um acerto entre os dois, não de quem pagou a conta.
const PAID_NEXT = /^(?:(?:que|quem|ja|tambem) )*(?:(?:foi|e) (?:quem|que) )?(?:ja )?(?:acabou pagando|pagou|pagaram)(?! (?:(?:a|sua) parte|a d?el[ae]|(?:pra|para) mim|de volta)\b)\b/;
const PAID_BEFORE = /(?:^| )(?:quem pagou (?:foi|e|era) (?:[oa] )?|pag[oa]s? pel[oa] )$/;
// "A Bia comprou os ingressos, divide comigo": quem comprou também pagou, se quem fala não disse que foi ele.
const BOUGHT_NEXT = /^(?:(?:que|quem|ja|tambem) )*(?:(?:foi|e) (?:quem|que) )?(?:comprou|compraram|bancou|bancaram)\b/;
const PAY_WORD = /^(?:pagou|pagaram|pagando|comprou|compraram|bancou|bancaram)$/;
// Palavras de "quem pagou foi a Ana" e "ela já pagou tudo" não dão nome à compra.
const PAID_WORDS = /^(?:quem|ja|tambem|tudo|era|acabou|pagando|pagaram|dividiu|dividiram|rachou|racharam|gente|conosco|comprou|compraram|bancou|bancaram|pag[oa]s?)$/;
// "O Carlos dividiu a conta comigo", "a Bia rachou o uber com a gente": quem dividiu foi a amiga, e a conta é dela.
// Com "paguei" ou "gastei" na frase a conta é de quem fala, e a frase segue como sempre seguiu.
const THEY_SPLIT = /^(?:dividiu|dividiram|rachou|racharam)$/;
const SPLIT_NEXT = /^(?:(?:que|quem|ja|tambem) )*(?:dividiu|dividiram|rachou|racharam)\b/;
const SPEAKER_PAID = /(?:^| )(?:paguei|pagamos|gastei|gastamos|comprei|compramos|fui eu)(?: |$)/;
const WITH_SPEAKER = /(?:^| )(?:comigo|conosco|com (?:a gente|nos))(?: |$)/;
// "Com a gente" não diz quantas pessoas eram.
const WITH_GROUP = /(?:^| )(?:conosco|com (?:a gente|nos))(?: |$)/;
// "Comprei 2 pizzas por 80": depois de uma quantidade vem o nome da coisa, e não uma destas palavras.
const NOT_A_THING = /^(?:reais|real|contos?|pilas?|mil|vez|vezes|parcelas?|pessoas?|partes?|amig[oa]s?|colegas?|por|com|cada|para|pra|pro|entre|mais|dos|das|nos|nas|antes|depois)$/;
// Depois de "com", estas palavras falam do pagamento ou de um grupo, não do nome de alguém.
const NOT_A_PERSON = /^(?:juros|desconto|entrada|gorjeta|taxa|frete|certeza|urgencia|calma|carinho|amig[oa]s?|colegas?|galera|pessoal|turma|familia|gente|todos|todas|pessoas?|quem|voce|eles|elas|isso|esse|essa|este|esta)$/;

// ---- Escrita ----

const BIG_NUMBER = 'vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzentos|trezentos|quatrocentos|quinhentos|seiscentos|setecentos|oitocentos|novecentos';
const COUNTED_THING = 'por\\s+cento|vezes|parcelas|pessoas|dias|meses|anos|horas|minutos|unidades|itens|quilos';
// "Paguei cento e vinte": sem "reais" depois, o número por extenso também é o valor.
const SPOKEN_VALUE = new RegExp(`(?<!\\p{L})(?:${BIG_NUMBER})(?:\\s+e\\s+(?:${BIG_NUMBER}|${Object.keys(PEOPLE_NUMBERS).join('|').replace('tres', 'tr[eê]s')}))*(?!\\p{L}|\\s+(?:${COUNTED_THING})(?!\\p{L}))`, 'giu');
const SPOKEN_PERCENT = /((?:\p{L}+\s+){1,3})por\s+cento(?!\p{L})/giu;
const SPOKEN_TIMES = /(?<!\p{L})em\s+((?:\p{L}+\s+){1,3})(vezes|parcelas)(?!\p{L})/giu;
const SHORTHAND = { cmg: 'comigo', cmgo: 'comigo', conprei: 'comprei', nois: 'nos', pagei: 'paguei', tb: 'tambem', tbm: 'tambem' };
const KEY_WORDS = ['compra', 'dividi', 'divide', 'dividir', 'igualmente', 'metade', 'restante', 'ultima', 'ultimo'];
// Palavras de verdade a uma letra das de cima: "ele dividiu", "eles dividem", "compara", "as últimas compras".
const REAL_WORD = /^(?:compara|comparo|compras?|comprar|dividem|divides|dividia|dividira|dividiu|metades|restantes|ultimas|ultimos)$/;

// Um deslize de dedo: uma letra a menos, uma a mais ou duas vizinhas trocadas. Trocar uma letra por outra fica de fora,
// porque aí a palavra pode ser outra: "duvido" não é "divido".
function isSlipOf(word, target) {
  const found = [...target].findIndex((letter, index) => word[index] !== letter);
  const at = found < 0 ? target.length : found;
  const swapped = `${target.slice(0, at)}${target[at + 1] || ''}${target[at] || ''}${target.slice(at + 2)}`;

  return word === `${target.slice(0, at)}${target.slice(at + 1)}` || `${word.slice(0, at)}${word.slice(at + 1)}` === target || word === swapped;
}

function knownWord(norm) {
  if (SHORTHAND[norm] || norm.length < 5 || SPLIT_VERB.test(norm) || REAL_WORD.test(norm)) {
    return SHORTHAND[norm] || norm;
  }

  return KEY_WORDS.find((word) => word !== norm && isSlipOf(norm, word)) || norm;
}

// O mesmo pedido em uma forma só: "3 mil", "trinta por cento" e "dez vezes" em algarismos, "c/" e "p/" por extenso.
function plainRequest(text) {
  const inDigits = (words) => saidAmounts(`${words.trim()} reais`).replace(/\s+reais$/, '');

  return saidAmounts(text)
    .replace(/(^|\s)c\/\s*/gi, '$1com ')
    .replace(/(^|\s)p\/\s*/gi, '$1para ')
    .replace(/(\d)\s+por\s+cento(?!\p{L})/giu, '$1%')
    .replace(SPOKEN_PERCENT, (said, words) => (/\d$/.test(inDigits(words)) ? `${inDigits(words)}%` : said))
    .replace(SPOKEN_TIMES, (said, words, unit) => (/^\d+$/.test(inDigits(words)) ? `em ${inDigits(words)} ${unit}` : said))
    .replace(SPOKEN_VALUE, inDigits);
}

function tokenizeWithOriginal(text) {
  const prepared = String(text || '')
    .replace(/[*"“”]/g, ' ')
    // Cada linha da mensagem é uma frase.
    .replace(/([,;:.!?])?\s*\n+\s*/g, (_, mark = '.') => `${mark} `)
    .replace(/(\d)\s*%/g, '$1%')
    // Sem espaço depois: "João,Pedro", "João:50", "João/Pedro", "100,metade".
    .replace(/(\p{L})([,;:/])(?=[\p{L}\d])/gu, (_, letter, mark) => `${letter}${mark === '/' ? ',' : mark} `)
    .replace(/(\d),(?=\p{L})/gu, '$1, ')
    .replace(/[,;:](?=\s|$)/g, ' $& ')
    .replace(/[()]/g, ' , ')
    .replace(/\br\$\s*/gi, 'R$')
    .replace(/(\d)\s*x\b/gi, '$1x');
  const tokens = [];

  prepared.split(/\s+/).filter(Boolean).forEach((word) => {
    const original = word.replace(/[!?.]+$/g, '');

    if (original) {
      tokens.push({ ends: original !== word, norm: foldText(original), original });
    } else if (tokens.length) {
      tokens[tokens.length - 1].ends = true;
    }
  });

  return tokens;
}

function tokensOf(text) {
  return tokenizeWithOriginal(plainRequest(text)).map((token) => ({ ...token, norm: knownWord(token.norm) }));
}

const wordsOf = (tokens) => tokens.map(({ norm }) => norm);

// As palavras logo antes de um ponto da frase, sem passar para a frase anterior: em "hoje não. Divide 100", o "não" é outro assunto.
function wordsBefore(tokens, index) {
  const near = tokens.slice(Math.max(0, index - 6), index);

  return `${wordsOf(near.slice(near.findLastIndex(({ ends }) => ends) + 1)).join(' ')} `;
}

const span = (from, to) => Array.from({ length: to - from + 1 }, (_, offset) => from + offset);

// Os padrões daqui valem palavra por palavra, em uma linha com um espaço entre elas.
const wordPattern = (source) => new RegExp(`(?<=^| )(?:${source})(?= |$)`, 'g');

function findWords(words, pattern) {
  const line = words.join(' ');

  return [...line.matchAll(pattern)].map(({ 0: text, groups = {}, index }) => {
    const first = line.slice(0, index).split(' ').length - 1;

    return { first, groups, last: first + text.split(' ').length - 1, text };
  });
}

// ---- Valores ----

function moneyValue(token) {
  if (!/^(r\$)?\d{1,3}(\.\d{3})+(,\d{1,2})?$|^(r\$)?\d+([.,]\d{1,2})?$/.test(token)) {
    return null;
  }

  const value = parseMoneyToken(token);

  return value !== null && value > 0 ? value : null;
}

const asMoney = (value) => value.toFixed(2).replace('.', ',');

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

// "Um quarto de hotel" é um quarto de dormir; "um quarto da conta" e "paga um quarto" são a quarta parte.
function isBedroom(tokens, index) {
  return /^quartos?$/.test(tokens[index].norm) && /^(?:de|no|na|pra|para|com)$/.test(tokens[index + 1]?.norm || '') && !tokens[index].ends;
}

function fractionAt(tokens, index) {
  const token = tokens[index]?.norm;
  const match = token?.match(/^(\d)\/(\d)$/);

  if (match && Number(match[2]) > 0 && Number(match[1]) < Number(match[2])) {
    return { den: Number(match[2]), num: Number(match[1]), width: 1 };
  }

  const next = tokens[index + 1]?.norm;
  const multiplier = PEOPLE_NUMBERS[token] <= 3 ? PEOPLE_NUMBERS[token] : null;

  if (multiplier && next && !isBedroom(tokens, index + 1)) {
    const word = FRACTION_WORDS.find(({ pattern }) => pattern.test(next.replace(/s$/, '')));

    if (word && multiplier < word.den) {
      return { den: word.den, num: multiplier * word.num, width: 2 };
    }
  }

  const word = FRACTION_WORDS.find(({ pattern }) => pattern.test(token || ''));

  // "A terça parte" e "a quarta parte".
  return word && (word.den === 2 || next === 'parte') ? { den: word.den, num: 1, width: word.den === 2 ? 1 : 2 } : null;
}

// "O resto", "o que sobrar", "a diferença": quantas palavras dizem que é o que falta para fechar a conta.
function restWidth(tokens, index) {
  const [word, next, after] = wordsOf(tokens.slice(index, index + 3));

  if (/^(?:resto|restante|sobra|diferenca)$/.test(word)) {
    return /^d[oe]$/.test(next || '') && /^(?:mes|ano|dia|semana)$/.test(after || '') ? 0 : 1;
  }

  return word === 'que' && /^(?:sobr(?:a|ar|ou|asse)|falt(?:a|ar|ou)|rest(?:a|ar|ou))$/.test(next || '') ? 2 : 0;
}

// "20 cervejas" e "2 pizzas" são quantidades, não a conta.
function isQuantity(tokens, index) {
  const thing = tokens[index + 1]?.norm || '';

  return /^(?:[1-9]|1\d|20)$/.test(tokens[index].norm) && !tokens[index].ends && /^[a-z]{3,}s$/.test(thing) && !NOT_A_THING.test(thing) && !STOP_WORDS.has(thing);
}

const EACH_INSTALLMENT = wordPattern('(?:por|ao|a|cada|de cada|em cada|toda|todo) (?:mes|parcela)');

// A parte dita neste ponto da frase: um percentual, "o resto", uma fração ou um valor. `times` são as parcelas da compra:
// em "o João paga 150 por mês", a parte dele é a soma das parcelas.
function partAt(tokens, index, times) {
  const { norm } = tokens[index];
  const next = tokens[index + 1]?.norm;
  const percent = percentValue(norm, next);
  const rest = restWidth(tokens, index);
  const fraction = fractionAt(tokens, index);
  const value = isQuantity(tokens, index) ? null : moneyValue(norm);

  if (percent !== null) {
    return { kind: 'p', rule: { percent }, width: /%$/.test(norm) ? 1 : 2 };
  }

  if (rest) {
    return { kind: 'r', rule: { mode: 'restante' }, width: rest };
  }

  if (fraction) {
    return { kind: 'q', rule: { fraction: { den: fraction.den, num: fraction.num } }, width: fraction.width };
  }

  if (value === null) {
    return null;
  }

  const coin = Number(/^(?:reais|real)$/.test(next || ''));
  const [each] = findWords(wordsOf(tokens.slice(index + 1 + coin, index + 4 + coin)), EACH_INSTALLMENT);
  const isEach = times >= 2 && each?.first === 0;

  return {
    kind: 'v',
    rule: { explicitCents: toCents(value) * (isEach ? times : 1) },
    width: 1 + coin + (isEach ? each.last + 1 : 0),
  };
}

// ---- Pagamento, parcelas, pessoas e repetição ----

function installmentsFrom(tokens) {
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index].norm;
    let match = token.match(/^(\d{1,3})x$/);

    if (match) {
      return { count: Number(match[1]), indexes: [index] };
    }

    match = token.match(/^(\d{1,3})$/);

    if (match && ['vezes', 'parcelas', 'prestacoes'].includes(tokens[index + 1]?.norm)) {
      return { count: Number(match[1]), indexes: [index, index + 1] };
    }

    // "Parcelei em 10".
    if (match && tokens[index - 1]?.norm === 'em' && /^parcel/.test(tokens[index - 2]?.norm || '')) {
      return { count: Number(match[1]), indexes: [index] };
    }
  }

  return { count: null, indexes: [] };
}

// "10x de 300": o valor é o da parcela, e a conta é a soma delas.
function sumInstallments(tokens, { count, indexes }) {
  const at = Math.max(...indexes, -2) + 2;
  const price = count >= 2 && ['de', 'por'].includes(tokens[at - 1]?.norm) ? moneyValue(tokens[at]?.norm || '') : null;

  if (price !== null) {
    tokens[at] = { ...tokens[at], norm: asMoney(count * price) };
  }
}

const CARD_LEAD = new Set(['no', 'na', 'pelo', 'pela', 'cartao', 'credito', 'via']);

function detectPayment(tokens, cards) {
  const folded = wordsOf(tokens).join(' ');
  const sortedCards = [...(cards || [])]
    .map((card) => ({ card, parts: normalizeNickname(card.apelido).split(' ').filter(Boolean) }))
    .sort((a, b) => b.parts.length - a.parts.length);
  const bank = [];

  for (let index = 0; index < tokens.length; index++) {
    const previous = tokens[index - 1]?.norm;
    const lead = tokens[index - 2]?.norm || '';

    // "No Nubank", "no cartão Nubank" e "no cartão do Nubank".
    if (!CARD_LEAD.has(previous) && !(/^d[oae]$/.test(previous || '') && /^(?:cartao|credito)$/.test(lead))) {
      continue;
    }

    for (const { card, parts } of sortedCards) {
      const slice = tokens.slice(index, index + parts.length).map((token) => normalizeNickname(token.norm));

      if (parts.length && slice.join(' ') === parts.join(' ')) {
        // Em "no pix pelo Nubank", o nome é do banco: não é o cartão nem o que foi comprado.
        if (/^(?:pix|debito)$/.test(lead)) {
          bank.push(...span(index, index + parts.length - 1));
          break;
        }

        return {
          cardId: card.id,
          cardName: card.apelido,
          indexes: span(index, index + parts.length - 1),
          tipo: 'cartao',
        };
      }
    }
  }

  // "Meu pix é carlos@exemplo.com" é onde receber, e não como a conta foi paga.
  if (/(?<!\b(?:meu|minha|chave|seu) )\bpix\b/.test(folded)) {
    return { indexes: bank, tipo: 'pix' };
  }

  if (/\bdebito\b/.test(folded)) {
    return { indexes: bank, tipo: 'debito' };
  }

  if (/\b(cartao|credito)\b/.test(folded)) {
    return { indexes: [], tipo: 'cartao' };
  }

  return { indexes: [], tipo: null };
}

// "No pix" e "no cartão do Nubank" podem estar no meio da frase: "o João me paga no pix 80". Como foi pago não muda quem deve quanto.
function paymentWords(tokens, { indexes }) {
  const hidden = new Set(indexes);

  tokens.forEach(({ norm }, index) => /^(?:pix|debito|credito|cartao)$/.test(norm) && hidden.add(index));

  for (let index = tokens.length - 2; index >= 0; index--) {
    const isLead = /^(?:no|na|via|pelo|pela)$/.test(tokens[index].norm);
    const isInside = /^d[oae]$/.test(tokens[index].norm) && hidden.has(index - 1);

    if (hidden.has(index + 1) && (isLead || isInside)) {
      hidden.add(index);
    }
  }

  return hidden;
}

function daysIn(tokens) {
  return tokens.flatMap(({ norm }, index) => (
    /^dias?$/.test(norm) && /^\d{1,2}(?:\/\d{1,2})?$/.test(tokens[index + 1]?.norm || '') ? [index, index + 1] : []
  ));
}

// "Todo" sozinho antes do verbo é o que sobra de "todo dia 10 divido o aluguel" depois que alguém já tirou a data da frase.
const EVERY_MONTH = wordPattern([
  '(?:tod[oa]s? (?:os )?mes(?:es)?|cada mes|todo santo mes|mes a mes|mensalmente|(?:por|ao) mes)(?:(?: ,)? (?:(?:no|o|todo) )?dia (?<day>\\d{1,2}))?',
  'todo dia (?<every>\\d{1,2})(?: (?:do|de cada|de todo) mes)?',
  'dia (?<of>\\d{1,2}) de (?:cada|todo) mes',
  'todo(?= (?:divid|rach)\\w+(?: |$))',
].join('|'));

// O que se repete todo mês. Em uma compra parcelada, "por mês" fala das parcelas.
function recurringIn(tokens, installments, days) {
  const [found] = installments.count ? [] : findWords(wordsOf(tokens), EVERY_MONTH);

  if (!found) {
    return null;
  }

  const { day, every, of } = found.groups;
  const said = Number(day || every || of || (days.length === 2 && tokens[days[1]].norm));

  return { day: said >= 1 && said <= 31 ? said : null, indexes: span(found.first, found.last) };
}

function peopleNumber(token) {
  const norm = token?.norm || '';

  return /^\d{1,2}$/.test(norm) ? Number(norm) : PEOPLE_NUMBERS[norm] || null;
}

// Quantas pessoas dividiram a conta. "Por 4", "em 4 pessoas", "entre 4" e "éramos 4" dizem o total, e nem todas precisam
// estar no app; "e mais 2 pessoas" e "e 2 amigos", quantas além das citadas. "Entre nós quatro" conta quem fala, e aí os
// nomes têm que fechar (`isNamed`). "Em 3" sozinho pode ser pessoas ou parcelas (`unsure`).
function headCountFrom(tokens, taken, mentioned) {
  const found = { extras: 0, indexes: [], isNamed: false, total: null, unsure: null };
  const verbAt = tokens.findIndex(isSplitVerb);
  const numberAt = (index) => (taken.has(index) || found.indexes.includes(index) ? null : peopleNumber(tokens[index]));
  const isPeople = (index, noun = PEOPLE) => noun.test(tokens[index]?.norm || '');
  const endsAt = (index, allowed) => index >= tokens.length || tokens[index - 1].ends || allowed.has(tokens[index].norm);
  const take = (from, to) => found.indexes.push(...span(from, to));
  // "João pra 80" é a parte do João, e "para 80" não é gente que caiba em uma mesa. "Dividir 100 com João para 4" conta as pessoas.
  const isTheirPart = (index, at) => ['para', 'pra'].includes(tokens[index].norm) && (numberAt(at) > 10 ||
    (mentioned.has(index - 1) && tokens.some(({ norm }, other) => other < index - 1 && mentioned.has(other) && norm === tokens[index - 1].norm)));
  const isUs = (index) => /^n[oó](?:s|is)$/i.test(tokens[index]?.original || '') &&
    (/^n(?:ó|oi)/i.test(tokens[index].original) || ['entre', 'para', 'pra', 'por'].includes(tokens[index - 1]?.norm));
  // Sem "pessoas" depois, o número só conta gente quando vem depois do pedido de dividir e cabe na conta:
  // "rachei o presente que comprei por 80" e "dividi o ingresso por 60" falam de preço.
  const fitsBill = (index, at) => {
    const bills = tokens.filter((token, other) => other !== at && !taken.has(other) && moneyValue(token.norm) !== null);

    return verbAt >= 0 && verbAt < index && !PRICE_VERB.test(tokens[index - 1]?.norm || '') &&
      (bills.length ? bills.some((token) => moneyValue(token.norm) > numberAt(at)) : numberAt(at) <= 10);
  };

  tokens.forEach(({ norm }, index) => {
    const wePeople = ['eramos', 'somos', 'estavamos', 'estamos', 'fomos'].includes(norm);

    if (isUs(index) && numberAt(index + 1) >= 2) {
      found.total = numberAt(index + 1);
      found.isNamed = true;
      take(index, index + 1 + Number(isPeople(index + 2) || isPeople(index + 2, EVERYONE)));
    } else if (wePeople || ['por', 'em', 'entre', 'para', 'pra'].includes(norm)) {
      const at = index + 1 + Number((wePeople ? ['em', 'so', 'soh', 'apenas', 'somente'] : ['os', 'as', 'nos']).includes(tokens[index + 1]?.norm));
      const isEnd = numberAt(at) >= 2 && !isUs(index + 1) && endsAt(at + 1, AFTER_HEAD_COUNT);
      const alone = wePeople || (norm !== 'em' && fitsBill(index, at) && !isTheirPart(index, at));

      if (numberAt(at) >= 2 && !isUs(index + 1) && (isPeople(at + 1, EVERYONE) || (alone && isEnd))) {
        found.total = numberAt(at);
        take(index, at + Number(isPeople(at + 1, EVERYONE)));
      } else if (norm === 'em' && isEnd && verbAt >= 0 && verbAt < index) {
        found.unsure = numberAt(at);
        take(index, at);
      }
    } else if (norm === 'mais' && numberAt(index + 1)) {
      const before = tokens[index - 1]?.norm;
      const last = index + 1 + Number(isPeople(index + 2));
      const isEnd = isPeople(index + 2) || endsAt(index + 2, AFTER_EXTRA_PEOPLE);

      if (before === 'e' && tokens[index - 2]?.norm === 'eu' && isEnd) {
        // "Eu e mais 3": quem fala entra na conta, como em "nós quatro".
        found.total = numberAt(index + 1) + 1;
        found.isNamed = true;
        take(index, last);
      } else if (before === 'com' && isPeople(index + 2)) {
        // "Com mais 2 pessoas": os nomes que vierem depois são dessas duas.
        found.total = numberAt(index + 1) + 1;
        take(index, last);
      } else if (isPeople(index + 2) || (['e', ','].includes(before) && mentioned.has(index - 2) && numberAt(index + 1) <= 10 && isEnd)) {
        found.extras += numberAt(index + 1);
        take(index, last);
      }
    } else if (numberAt(index) && isPeople(index + 1) && ['com', 'e'].includes(tokens[index - 1]?.norm)) {
      if (tokens[index - 1].norm === 'e') {
        found.extras += numberAt(index);
      } else {
        found.total = numberAt(index) + 1;
      }

      take(index, index + 1);
    }
  });

  return found;
}

// ---- Quem fica com qual parte ----

const SPEAKER = '@eu';
const ALL_FRIENDS = '@todos';
const MINE = /^(?:meu|minha)s?$/;
// Não mudam quem deve o quê: "o Pedro ainda me deve 80", "o resto é só meu".
const FILLER = /^(?:agora|ai|ainda|alias|amanha|apenas|aqui|depois|entao|hoje|la|mesmo|ne|ok|ontem|so|soh|somente|tambem|tipo|viu)$/;
const AFTER_MINE = /^(?:[,;eoa]|as|com|eh|mas|os|que|sao|tudo)$/;

const PART = '#[vpqr]\\d+';
const PERSON = '(?:[oa] )?[@%]\\w+';
const PEOPLE_LIST = `${PERSON}(?:(?: ,| , e| e) ${PERSON})*`;
// "Metade [da conta]", "80 [desses 200]".
const OF_WHOLE = '(?<whole> (?:d[oae]s?|dess[ea]s?|dest[ea]s?|diss?o|disto)(?: (?!d[oae] )[a-z]+){0,2}(?: #v\\d+)?)?';
const IS = '(?:eh|sao|era|eram|foi|foram|fica|ficam|ficou|ficaram|sendo|seria|seriam|sera|serao|vai|vao|cabe|cabem|vai ser|vao ser|vai ficar|vao ficar|tem que ser)';
const OF = '(?:d[oae]|pr[oa]|para(?: [oa])?|com(?: [oa])?|ao)';
const OWNER_LEAD = `(?:(?:a )?(?:parte|cota|responsabilidade|conta) d[oae]|por conta d[oae]|${OF}|a)`;
// "Do João e da Bia", "do João, Bia e Pedro". Em "do João e a Bia paga o resto", a Bia já é outra história.
const OWNERS = `[@%]\\w+(?:(?: ,| , e| e) (?:${OF} [@%]\\w+|[@%]\\w+(?=(?: [,;.]| e| mas|$))))*`;
const LINK = '(?:me|te|nos|lhe|que|de|a|o|os|as|uns|umas|com|em|por|eh|ser|vai|vou|vao|vamos|ia|iam|ira|ficou|ficaram|fiquei|tem|tinha|precisa|precisam|pode|podem|quer|querem|disse|disseram|falou|falaram|prometeu|prometeram|combinou|combinaram|avisou|garantiu|topou|aceitou|quis|ta|tao|esta|estao|tava|estava|continua|su[ao]s?|outr[oa]s?|volta|pr[ao] @eu|para @eu|minha|meu)';
const SHARE = '(?:pag(?:a|am|o|amos|ar|ue)|dev(?:e|em|emos|endo|er)|fic(?:a|am|o|amos|ar)|fic(?:ou|aram) com|entr(?:a|am|o|amos|ar)|d[aá]|dao|dou|dar|devolv(?:e|em|er)|reembols(?:a|am|ar)|pass(?:a|am|ar)|mand(?:a|am|ar)|transfer(?:e|em|ir)|acert(?:a|am|ar)|banc(?:a|am|o|ar)|assum(?:e|em|o|ir)|cubro|cobrem|cobrir|arc(?:a|am|o|ar)|contribu(?:i|em|ir)|complet(?:a|am|ar)|inteir(?:a|am|ar))';
const PLURAL = /(?:^| )(?:pagam|pagamos|devem|devemos|ficam|ficamos|ficaram|entram|entramos|dao|devolvem|reembolsam|passam|mandam|transferem|acertam|bancam|assumem|cobrem|arcam|contribuem|completam|inteiram|vao|vamos|iam|tem|tao|estao|precisam|podem|querem|disseram|falaram|prometeram|combinaram|pagaram|deram|entraram)(?: |$)/;
// "Pagou 30" só é a parte de alguém depois do pedido de dividir. Fora dele, é um acerto que já aconteceu.
const SETTLED = '(?:ja )?(?:me )?(?:pagou|pagaram|paguei|deu|deram|entrou com|entraram com|gastou|gastaram|consumiu)';
const EACH = '(?: (?:pr[ao]|para|por|de|a|com))? cada(?: (?:um|uma|pessoa|qual|cabeca))?(?: (?:de nos|del[ea]s))?| por (?:pessoa|cabeca)';
const MY_VERB = '(?:pago|banco|cubro|assumo|(?:fico|entro|arco) com|(?:vou|quero) (?:pagar|bancar|assumir|cobrir|(?:ficar|entrar|arcar) com))';
const OF_THEIRS = '(?: (?:eh?|de|foi|fica|ficou|deu|da|em|sera|seria|vai|ser|com|era|sendo|dar|para|pra|por|[:=]))';

// Do mais explícito ao mais solto. `isStrong` marca as formas que falam de divisão mesmo sem a palavra "dividir".
const PART_PATTERNS = [
  // "Cada um paga 50", "50 pra cada".
  { isEach: true, isStrong: true, source: `(?:cada (?:um|uma|pessoa|qual|amig[oa])|todo mundo|todos|todas)(?: (?:del[ea]s|de nos))?(?<how>(?: ${LINK}| ${SHARE}){0,6}) (?<part>${PART})` },
  { isEach: true, isStrong: true, source: `(?<who>${PEOPLE_LIST})(?<how>(?: ${LINK}| ${SHARE}){0,6}) (?<part>${PART})(?:${EACH})` },
  { isEach: true, isStrong: true, source: `(?<part>${PART})(?:${EACH})` },
  // "Metade é do João", "100 são meus", "o resto fica com a Bia".
  { isStrong: true, source: `(?<part>${PART})${OF_WHOLE} ${IS} (?:tudo )?${OWNER_LEAD} (?<who>${OWNERS})` },
  { isStrong: true, source: `(?<part>#[pqr]\\d+)${OF_WHOLE} e d[oae] (?<who>${OWNERS})` },
  // "Comprei uma TV de 3000, metade do João": sem o "é", só no fim do trecho. "Paguei metade do João" é outra coisa.
  { isStrong: true, source: `(?<=(?:[,;.]|e) )(?<part>#[pqr]\\d+) (?:d[oae]|pr[oa]) (?<who>[@%]\\w+)(?=$| [,;.]| e )` },
  // "A parte do Pedro é 80", "a dele é 30".
  { isStrong: true, isWhole: true, source: `(?:partes?|cota|parcela|valor) d[oae] (?<who>${OWNERS})${OF_THEIRS}{0,4} (?:(?:[oa]s?|uns|umas) )?(?<part>${PART})` },
  { isStrong: true, isWhole: true, source: `a d[oae] (?<who>${OWNERS})${OF_THEIRS}{1,4} (?:(?:[oa]s?|uns|umas) )?(?<part>${PART})` },
  // "O Pedro ficou de me devolver 80", "a Bia vai me dar 30", "eu fico com 100".
  { isStrong: true, source: `(?<who>${PEOPLE_LIST})(?<how>(?: ${LINK}){0,6} ${SHARE}(?: ${LINK}| ${SHARE}){0,5}) (?<part>${PART})` },
  { isStrong: true, source: `${MY_VERB}(?: (?:[oa]s?|uns|umas|outr[oa]))* (?<part>${PART})` },
  // "O Pedro foi comigo e me deve 80": sem repetir o nome, só quando a frase cita um amigo.
  { isStrong: true, isTheirs: true, source: `(?<=(?:^|[,;.]|e|mas) )(?:me (?:deve|devolve|paga)|(?:vai|ficou de|tem que) me (?:pagar|devolver|dar|passar|mandar)) (?:[oa]s? )?(?<part>${PART})` },
  // "Vou receber 80 do Pedro".
  { isStrong: true, source: `(?:vou|vamos|tenho|falta|preciso|quero|a|pr[ao]|para)(?: (?:que|de|a))* receber(?: de volta)? (?:[oa]s? )?(?<part>${PART})(?: de volta)? d[oae] (?<who>[@%]\\w+)` },
];
const SETTLED_PATTERN = { source: `(?<who>${PEOPLE_LIST})(?<how> ${SETTLED}) (?:(?:[oa]s?|uns|umas|su[ao]) )*(?<part>${PART})` };
// Só o nome ao lado da parte: "Carlos 50 e Bia 30", "o Lucas 30%", "metade do João". Um valor assim também pode ser a conta inteira.
const NAME_FIRST = { isLoose: true, source: `(?<who>(?:[oa] )?@\\w+)(?: (?:[:=]|com|pra|para|pagando))? (?:(?:[oa]s?|uns|umas|outr[oa]|mais) )*(?<part>${PART})` };
const PART_FIRST = [
  { isLoose: true, source: `(?<part>#[pqr]\\d+)${OF_WHOLE}(?: (?:${OF}|[oa]|:))? (?<who>@\\w+)` },
  { isLoose: true, source: `(?<part>#v\\d+)(?: (?:d[oae]|pr[oa]|para(?: [oa])?|ao|[oa]|:))? (?<who>@\\w+)` },
];

[...PART_PATTERNS, SETTLED_PATTERN, NAME_FIRST, ...PART_FIRST].forEach((rule) => {
  rule.pattern = wordPattern(rule.source);
});

// "100 são meus" e "a minha é 50" falam da parte de quem escreve. "Meu irmão" e "minha casa", não.
function mineAt(tokens, at) {
  const [previous, { ends }, next] = [tokens[at - 1]?.norm, tokens[at], tokens[at + 1]];

  if (/^(?:partes?|cota|parcela)$/.test(next?.norm || '') && !ends) {
    return { said: ['parte', 'do', SPEAKER], width: 2 };
  }

  if (next && !ends && partAt(tokens, at + 1)) {
    return { said: [], width: 1 };
  }

  return !next || ends || AFTER_MINE.test(next.norm) || next.who || (previous === 'a' && isVerbToBe(next))
    ? { said: ['do', SPEAKER], width: 1 }
    : { said: [tokens[at].norm], width: 1 };
}

// "O João pagou tudo, tenho que devolver 45 pra ele" e "o João pagou, me cobra 45": com o amigo pagando a conta, isso é uma
// dívida de quem fala. Sem isso, "tenho que pagar 45 pro João" pode ser só um lembrete.
const TO_PAY_BACK = /^(?:(?:tenho (?:que|de)|preciso|vou|falta|fiquei de) (?:te |lhe )?(?:pagar|devolver|passar|mandar|dar|transferir|reembolsar|acertar)|me cobr[ae]r?)(?= |$)/;

function payBackWidth(tokens, at) {
  const [said] = wordsOf(tokens.slice(at, at + 4)).join(' ').match(TO_PAY_BACK) || [];

  return said ? said.split(' ').length : 0;
}

// O acento separa "metade é do João" de "o João e a Bia".
function isVerbToBe({ norm, original }) {
  return norm === 'eh' || /^[éè]$/i.test(original);
}

function wordAt(tokens, at, { payer, pronoun }) {
  const { norm } = tokens[at];
  const payBack = payer ? payBackWidth(tokens, at) : 0;

  if (payBack) {
    return { said: ['devolvo'], width: payBack };
  }

  if (MINE.test(norm)) {
    return mineAt(tokens, at);
  }

  if (norm === 'eu' || norm === 'mim') {
    return { said: [SPEAKER], width: 1 };
  }

  if (norm === 'comigo') {
    return { said: ['com', SPEAKER], width: 1 };
  }

  if (isMyDebt(tokens, at)) {
    return { said: ['devo'], width: 1 };
  }

  if (/^el[ea]s?$/.test(norm)) {
    return { said: [norm.endsWith('s') ? ALL_FRIENDS : pronoun || norm], width: 1 };
  }

  if (/^del[ea]s?$/.test(norm) && !/^(?:um|uma|qual)$/.test(tokens[at - 1]?.norm || '')) {
    return { said: norm.endsWith('s') ? ['do', ALL_FRIENDS] : pronoun ? ['do', pronoun] : [norm], width: 1 };
  }

  return { said: FILLER.test(norm) ? [] : [isVerbToBe(tokens[at]) ? 'eh' : norm], width: 1 };
}

// A frase em sinais: cada amigo vira @0, @1…, quem fala vira @eu, e cada parte vira # com o tipo dela (v: valor,
// p: percentual, q: fração, r: resto) e um número. Assim um padrão só lê "o João paga 50", "ele fica com metade" e
// "eu entro com 30%". O que já foi lido (cartão, parcelas, dia) some da linha.
function signsOf({ hidden, installments, mentions, payer, tokens }, pronoun) {
  const parts = [];
  const signs = [];

  for (let at = 0, width = 1; at < tokens.length; at += width) {
    const mention = mentions.find(({ start }) => start === at);
    const part = mention || hidden.has(at) ? null : partAt(tokens, at, installments.count);
    const word = mention || part || hidden.has(at) ? { said: [], width: 1 } : wordAt(tokens, at, { payer, pronoun });

    width = mention ? mention.end - at + 1 : part ? part.width : word.width;

    const said = mention ? [mention.who] : part ? [`#${part.kind}${parts.length}`] : word.said;
    const isEnd = tokens.slice(at, at + width).some(({ ends }) => ends);

    if (part) {
      parts.push({ ...part, at, to: at + width - 1 });
    }

    [...said, ...(isEnd ? ['.'] : [])].forEach((sign) => signs.push({ at, sign, to: at + width - 1 }));
  }

  return { parts, signs };
}

const peopleIn = (who = SPEAKER) => who.match(/[@%]\w+/g);

// Guarda uma leitura: quem ficou com a parte e quais palavras ela explicou. Quem já tem parte não ganha outra.
function withPart(reading, { first, groups, last }, { isEach, isLoose, isStrong, isTheirs, isWhole }, { friends, payer, pronoun }) {
  const index = Number(groups.part.slice(2));
  const { kind } = reading.parts[index];
  const how = groups.how || '';
  const listed = peopleIn(isTheirs ? pronoun || '@ninguem' : groups.who).flatMap((who) => (who === ALL_FRIENDS ? friends : [who]));
  // "Com o João e o Pedro paga 30": o verbo no singular é só do último nome.
  const names = groups.how !== undefined && !isEach && !PLURAL.test(how) && !(groups.who || '').includes(ALL_FRIENDS) ? listed.slice(-1) : listed;
  const start = groups.who && names.length < listed.length ? reading.line.findLastIndex((sign, at) => at <= last && sign === names[0]) : first;
  const isStranger = names.some((who) => who.startsWith('%'));

  if (names.some((who) => who === '@ninguem' || reading.rules[who] || (!isStrong && who === payer)) || (isStranger && !/ (?:me|paga|pagar|deve|(?:fic|entr)(?:a|ar|ou) com)(?: |$)/.test(how || ' me'))) {
    return reading;
  }

  const next = {
    ...reading,
    given: [...reading.given, index],
    line: reading.line.map((sign, at) => (at >= start && at <= last ? '~' : sign)),
    read: [...reading.read, ...span(start, last)],
    strong: reading.strong + Number(Boolean(isStrong)),
    whole: reading.whole || Boolean(isWhole),
    wholes: groups.whole ? [...reading.wholes, groups.whole.trim()] : reading.wholes,
  };

  if (isEach && (!groups.who || !names.length)) {
    const isFriends = Boolean(groups.who) || /(?:^| )(?:me|pr[ao] @eu|para @eu)(?: |$)/.test(how) || /del[ea]s(?: |$)/.test(reading.line.slice(first, last + 1).join(' '));

    return { ...next, each: { index, isFriends } };
  }

  // "João e Pedro pagam 50": cada um, ou a soma dos dois? O resto, sim, se divide entre eles.
  if (names.length > 1 && !isEach && kind !== 'r') {
    return { ...next, doubt: { index, names } };
  }

  const rule = { index, isLoose: Boolean(isLoose && kind === 'v') };

  return { ...next, rules: { ...reading.rules, ...Object.fromEntries(names.map((who) => [who, rule])) } };
}

function readWith(reading, rules, people) {
  return rules.reduce((read, rule) => findWords(read.line, rule.pattern).reduce((next, found) => withPart(next, found, rule, people), read), reading);
}

// Lê a parte de cada pessoa. `isSplit` diz que a frase já pediu para dividir ou cobrar: aí "ele pagou 30" e só o nome ao lado
// do valor também contam.
function readParts(phrase, { isSplit, pronoun }) {
  const { parts, signs } = signsOf(phrase, pronoun);
  const people = { friends: [...new Set(phrase.mentions.map(({ who }) => who))].filter((who) => /^@\d/.test(who)), payer: phrase.payer, pronoun };
  const start = { doubt: null, each: null, given: [], line: signs.map(({ sign }) => sign), parts, read: [], rules: {}, strong: 0, whole: false, wholes: [] };
  const sure = readWith(start, [...PART_PATTERNS, ...(isSplit ? [SETTLED_PATTERN] : [])], people);
  // "João 50, Bia 30" ou "50 João, 30 Bia": vale a ordem que explica mais partes.
  const [best] = [[NAME_FIRST, ...PART_FIRST], [...PART_FIRST, NAME_FIRST]].map((order) => readWith(sure, order, people))
    .sort((one, other) => other.given.length - one.given.length);
  const reading = isSplit || sure.strong || best.given.filter((index) => parts[index].kind !== 'v').length > 1 ? best : sure;

  return {
    ...reading,
    left: parts.filter((_, index) => !reading.given.includes(index)),
    signs: signs.map(({ sign }) => sign),
    used: new Set(reading.read.flatMap((at) => span(signs[at].at, signs[at].to))),
  };
}

// ---- Contas ----

const takesRest = (rule) => rule?.mode === 'restante';
const total = (values) => values.reduce((sum, value) => sum + value, 0);

// Quantos centavos a regra de uma pessoa dá, com as frações. Sem regra, ou quando ela fica com o resto, null.
function exactCents({ explicitCents, fraction, percent } = {}, totalCents) {
  if (Number.isInteger(explicitCents)) {
    return explicitCents;
  }

  if (percent !== undefined && percent !== null) {
    return totalCents * percent / 100;
  }

  return fraction ? totalCents * fraction.num / fraction.den : null;
}

function modeOf({ explicitCents, fraction, percent }) {
  return Number.isInteger(explicitCents) ? 'explicito' : percent !== undefined && percent !== null ? 'percentual' : fraction ? 'fracao' : 'igual';
}

// Cada um dos três com 33,33% soma 99,99%: a conta está fechada. O centavo que sobra é de quem pagou.
function percentagesClose(rules) {
  return rules.every(({ percent }) => percent !== undefined && percent !== null) && Math.abs(total(rules.map(({ percent }) => percent)) - 100) <= 0.1;
}

// Prioridade: 1) valor devido explícito; 2) percentual ou fração; 3) o resto, para quem ficou com ele; 4) divisão igual.
// Quem pagou absorve as diferenças de arredondamento; nenhum valor passa de 2 casas.
// `outsiders` são as pessoas da conta que não estão no app: a parte delas fica com quem pagou.
// `own` é a parte de quem pagou, quando ela foi dita na frase.
function computeShares({ includePayer, outsiders = 0, own = null, people, totalCents }) {
  if (totalCents === null) {
    return people.some(({ explicitCents }) => !Number.isInteger(explicitCents))
      ? { error: 'missing_total' }
      : { participants: people.map((person) => ({ ...person, cents: person.explicitCents, mode: 'explicito' })), payerCents: null };
  }

  const stated = people.filter((person) => exactCents(person, totalCents) !== null);
  const open = people.filter((person) => !stated.includes(person) && !takesRest(person));
  const takers = people.filter((person) => !stated.includes(person) && takesRest(person));
  const isTaken = takers.length > 0 || takesRest(own);
  const rules = [...stated, ...(own && !takesRest(own) ? [own] : [])];
  // Um percentual como 33,33 não é exato no computador: a folga evita perder um centavo inteiro.
  const roundDown = (rule) => Math.floor(exactCents(rule, totalCents) + 1e-6);
  const fixedSum = total(rules.map(roundDown));
  const isClosed = percentagesClose(rules);

  // "O resto é do Gabriel" só diz um valor quando as outras partes foram ditas.
  if (isTaken && (open.length || !rules.length)) {
    return { error: 'missing_part', missing: open };
  }

  if ((fixedSum > totalCents && !isClosed) || total(stated.map(roundDown)) > totalCents) {
    return { error: 'over_total', fixedSum, rules };
  }

  const absent = isTaken ? 0 : outsiders;
  const sharers = isTaken ? takers.length + Number(takesRest(own)) : open.length + Number(includePayer && !own) + absent;
  const each = sharers ? Math.floor(Math.max(0, totalCents - fixedSum) / sharers) : 0;
  const participants = [
    ...stated.map((person) => ({ ...person, cents: roundDown(person), mode: modeOf(person) })),
    ...takers.map((person) => ({ ...person, cents: each, mode: 'restante' })),
    ...open.map((person) => ({ ...person, cents: each, mode: 'igual' })),
  ];

  if (participants.some(({ cents }) => cents <= 0)) {
    return { error: 'zero_share' };
  }

  // Todo mundo já disse a sua parte: o que sobra, além do arredondamento, não é de ninguém.
  if (!sharers && !isClosed && totalCents - total(rules.map((rule) => exactCents(rule, totalCents))) > 1 - 1e-6) {
    return { error: 'under_total', fixedSum, rules };
  }

  const payerCents = totalCents - total(participants.map(({ cents }) => cents));

  return {
    // Quem não disse a própria parte e viu os amigos ficarem com a conta inteira só pagou.
    includePayer: Boolean(own) || (includePayer && !takers.length && payerCents > 0),
    outsiders: absent,
    outsidersCents: absent * each,
    participants,
    payerCents,
  };
}

// Quanto as partes somam. Com todas em percentual, a soma também sai em percentual.
function saidSum({ fixedSum, rules }) {
  const percents = rules.map(({ percent }) => percent).filter((percent) => percent !== undefined && percent !== null);

  return percents.length === rules.length ? `${plainValue(total(percents))}%` : formatCents(fixedSum);
}

// O que dizer quando as partes não fecham.
function shareProblem({ error, fixedSum, missing = [], rules = [] }, { bill = 'o total', own }) {
  if (error === 'zero_share') {
    return 'Com esses valores a parte de alguém ficou zerada. Confira os valores e envie de novo.';
  }

  if (error === 'missing_part') {
    return missing.length
      ? `Faltou dizer a parte de ${joinNames(missing.map(({ apelido }) => apelido))}. Exemplo: *${missing[0].apelido} paga 30*.`
      : 'Para saber quanto é o resto, preciso das outras partes. Exemplo: *eu pago 50*.';
  }

  return `${own ? 'A sua parte e a dos amigos somam' : 'Os valores dos amigos somam'} ${saidSum({ fixedSum, rules })}, ${
    error === 'over_total' ? 'mais' : 'menos'} que ${bill}. Confira e envie de novo.`;
}

// ---- Códigos e telefones ----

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

// ---- A frase ----

// "Minha dívida" é um nome; "divida 150 com Carlos" é um pedido. "Não divide ainda" não é.
function isSplitVerb({ norm, original }, index, tokens) {
  return SPLIT_VERB.test(norm) && !NOT_BEFORE.test(wordsBefore(tokens, index)) &&
    (norm !== 'divida' || !(/í/i.test(original) || BEFORE_NOUN.has(tokens[index - 1]?.norm)));
}

// "Tô devendo 30" e "devendo 30 pra Bia" são dívidas de quem fala; "a Bia tá me devendo 30", não.
function isMyDebt(tokens, index) {
  return tokens[index].norm === 'devendo' && (I_OWE_BEFORE.test(wordsBefore(tokens, index)) || index === 0 || Boolean(tokens[index - 1].ends));
}

// A frase está na terceira pessoa ("o Carlos dividiu comigo") e não diz que quem fala pagou.
function saysTheySplit(tokens) {
  return tokens.some(({ norm }) => THEY_SPLIT.test(norm)) && !SPEAKER_PAID.test(wordsOf(tokens).join(' '));
}

// "Paguei 100 do almoço e o Carlos dividiu comigo": quem fala pagou, então a divisão é de quem fala.
// "Com a gente" fica de fora, porque não diz quantas pessoas eram.
function theySplitWithPayer(tokens) {
  const all = wordsOf(tokens).join(' ');

  return tokens.some(({ norm }) => THEY_SPLIT.test(norm)) && SPEAKER_PAID.test(all) && / comigo(?: |$)/.test(all) && !WITH_GROUP.test(all);
}

// O que a frase pede. `split` é um pedido de dividir de quem fala, `shared` é o mesmo pedido dito de outro jeito
// ("paguei 100 e o Carlos dividiu comigo") e `theirs` é a divisão que um amigo fez.
function asksOf(tokens, hasFriend) {
  const all = wordsOf(tokens).join(' ');
  const verbAt = tokens.findIndex(isSplitVerb);
  // "Uma TV dividida com a Bia" e "meio a meio com a Bia" só pedem uma divisão quando citam um amigo.
  const softAt = verbAt < 0 && hasFriend
    ? tokens.findIndex(({ norm }, index) => (SPLIT_DONE.test(norm) || HALVES.test(wordsOf(tokens.slice(index, index + 3)).join(' '))) && !NOT_BEFORE.test(wordsBefore(tokens, index)))
    : -1;
  const charge = tokens.some(({ norm }) => CHARGE_VERB.test(norm));
  const owe = tokens.some(({ norm }, index) => OWE_VERB.test(norm) && !isMyDebt(tokens, index));
  const own = verbAt >= 0 || softAt >= 0;
  const shared = !own && !charge && !owe && theySplitWithPayer(tokens);
  const theirs = !own && !shared && !charge && !owe && saysTheySplit(tokens);
  const theirAt = tokens.findIndex(({ norm }) => THEY_SPLIT.test(norm));

  return {
    charge,
    isOrder: verbAt >= 0 && SPLIT_ORDER.test(tokens[verbAt].norm),
    owe,
    shared,
    speakerPaid: SPEAKER_PAID.test(all),
    split: own || shared,
    theirs,
    verbAt: verbAt >= 0 ? verbAt : softAt >= 0 ? softAt : shared ? theirAt : -1,
  };
}

// Onde a frase cita cada pessoa: @0, @1… são os amigos, @y0 é um nome que serve para mais de um amigo e %x0, %x1… são
// nomes próprios que não são de amigos. Estes só viram pessoa se a frase der uma parte para eles: "metade é do Marcos".
function mentionsOf(tokens, { ambiguous, matches }, hidden) {
  const mentions = [];
  const taken = new Set();
  const add = (start, end, who) => {
    mentions.push({ end, start, who });
    span(start, end).forEach((index) => taken.add(index));
  };
  const names = matches.map(({ friend }, order) => ({ order, parts: normalizeNickname(friend.apelido).split(' ') }));
  const nameAt = (index) => normalizeNickname(tokens[index].norm);

  // O apelido mais longo primeiro: "João Pedro" antes de "João".
  [...names].sort((one, other) => other.parts.length - one.parts.length).forEach(({ order, parts }) => {
    const isOnly = !names.some((other) => other.order !== order && other.parts.join(' ') === parts[0]);

    for (let index = 0; index < tokens.length; index++) {
      const end = index + parts.length - 1;

      if (end < tokens.length && span(index, end).every((at, offset) => !taken.has(at) && nameAt(at) === parts[offset])) {
        add(index, end, `@${order}`);
      } else if (parts.length > 1 && isOnly && !taken.has(index) && nameAt(index) === parts[0]) {
        add(index, index, `@${order}`);
      }
    }
  });

  // "Ele" e "ela" são o amigo da frase, quando só um foi citado: "dividir 100 com a Ana, ela pagou".
  if (matches.length === 1) {
    tokens.forEach(({ norm }, index) => /^el[ea]$/.test(norm) && !taken.has(index) && add(index, index, '@0'));
  }

  tokens.forEach(({ norm, original }, index) => {
    const word = ambiguous.findIndex((item) => item.word === nameAt(index));
    const before = tokens[index - 1];
    const isName = before && !before.ends && /^\p{Lu}\p{Ll}+$/u.test(original) && !/^(?:n[oa]s?|em|pel[oa])$/.test(before.norm) &&
      !hidden.has(index) && !STOP_WORDS.has(norm) && !NOT_A_NAME.has(norm);

    if (!taken.has(index) && word >= 0) {
      add(index, index, `@y${word}`);
    } else if (!taken.has(index) && isName) {
      add(index, index, `%x${index}`);
    }
  });

  mentions.forEach(({ start, who }) => {
    tokens[start] = { ...tokens[start], who };
  });

  return mentions.sort((one, other) => one.start - other.start);
}

// "Comprei 2 pizzas por 80": o 2 é a quantidade, e o preço é o que vem depois do "por".
// Só vale quando o preço é maior que a quantidade e a frase fala de compra, para "dividir 150 da pizza por 3" seguir como está.
// Com "cada" depois do preço ("2 ingressos por 150 cada", "3 cervejas a 15 cada"), a conta é a quantidade vezes o preço.
function quantitiesIn(tokens, taken) {
  const saysPrice = tokens.some(({ norm }) => PRICE_VERB.test(norm));

  return tokens.flatMap(({ norm }, at) => {
    const thing = tokens[at + 1]?.norm || '';

    if (taken.has(at) || !/^\d{1,3}$/.test(norm) || !/^\p{L}{3,}$/u.test(thing) || NOT_A_THING.test(thing) || tokens[at + 1].who) {
      return [];
    }

    const afterPrice = (index) => tokens[index + 2 + Number(/^reais?$/.test(tokens[index + 2]?.norm || ''))]?.norm || '';
    const leadAt = tokens.findIndex((token, index) => index > at + 1 && index <= at + 4 && !taken.has(index + 1) &&
      (token.norm === 'por' || (/^(?:a|de)$/.test(token.norm) && afterPrice(index) === 'cada')));
    const price = leadAt < 0 ? null : moneyValue(tokens[leadAt + 1]?.norm || '');
    const after = leadAt < 0 ? '' : afterPrice(leadAt);

    return price !== null && price > Number(norm) && (price >= 10 || saysPrice) && !PEOPLE.test(after) && !EVERYONE.test(after)
      ? [{ at, eachAt: after === 'cada' ? tokens.findIndex((token, index) => index > leadAt && token.norm === 'cada') : null, priceAt: leadAt + 1 }]
      : [];
  });
}

// "Iphone 15 de 5000" e "TV 50 de 3000": o primeiro número é o modelo, e a conta é o valor depois do "de".
function modelNumbersIn(tokens, taken) {
  return tokens.flatMap(({ norm }, at) => {
    const [before, after] = [tokens[at - 1], tokens[at + 1]?.norm || ''];
    const price = /^(?:de|por)$/.test(after) ? moneyValue(tokens[at + 2]?.norm || '') : null;

    return /^\d{1,3}$/.test(norm) && !taken.has(at) && price > Number(norm) * 2 && /^\p{L}{2,}$/u.test(before?.norm || '') && !before.who &&
      !STOP_WORDS.has(before.norm) && !NOT_A_NAME.has(before.norm) && !SPLIT_VERB.test(before.norm) && !CHARGE_VERB.test(before.norm) ? [at] : [];
  });
}

// O amigo citado nesse trecho é quem pagou a conta?
// "Dividi 100 com Carlos, ele pagou 30" não conta: dito depois do pedido e menor que a conta, o valor é a parte do amigo.
function paidTheBill(tokens, { end, start }, taken, asks) {
  const words = (from, to) => wordsOf(tokens.slice(Math.max(0, from), Math.max(0, to))).join(' ');

  if (PAID_BEFORE.test(`${words(start - 5, start)} `)) {
    return true;
  }

  // "O Carlos dividiu a conta comigo": sem um "dividi" de quem fala, a divisão é do amigo.
  if (SPLIT_NEXT.test(words(end + 1, end + 4))) {
    return !tokens.some(isSplitVerb) && !asks.speakerPaid && WITH_SPEAKER.test(words(0, tokens.length));
  }

  const isBuyer = BOUGHT_NEXT.test(words(end + 1, end + 6)) && !asks.speakerPaid;

  if (!isBuyer && !PAID_NEXT.test(words(end + 1, end + 6))) {
    return false;
  }

  let at = tokens.findIndex((token, index) => index > end && PAY_WORD.test(token.norm)) + 1;

  at += Number(['so', 'apenas', 'somente', 'uns'].includes(tokens[at]?.norm));

  const norm = tokens[at]?.norm || '';
  const value = moneyValue(norm);
  const isPart = percentValue(norm, tokens[at + 1]?.norm) !== null || Boolean(fractionAt(tokens, at)) ||
    (value !== null && tokens.some((token, index) => index !== at && !taken.has(index) && moneyValue(token.norm) > value));

  return !(isPart && at > asks.verbAt);
}

// "Meu pix é 11 98888-7777" diz onde a pessoa quer receber: não é um valor, nem como a conta foi paga. "No pix 11 98888-7777"
// diz as duas coisas, e só o telefone sai.
function withoutPixKey(text) {
  return [...text.matchAll(PHONE_REFERENCE)].reverse().reduce((left, { 0: phone, index }) => {
    const [lead] = left.slice(0, index).match(PIX_KEY_BEFORE) || [];
    const start = lead === undefined ? 0 : index - lead.length;
    const isPayment = !/^\s*(?:meu|minha)\s/i.test(lead) && /(?:^|\s)(?:no|via|pelo|por)\s+$/i.test(left.slice(0, start));

    return lead === undefined ? left : `${left.slice(0, isPayment ? index : start)}${left.slice(index + phone.length)}`;
  }, text);
}

// Tudo o que dá para saber da frase antes de decidir o que responder. `isSplit` diz que a conversa já é sobre uma divisão:
// aí "João 80" é a parte dele, mesmo sem a palavra "dividir".
function readPhrase(typed, { cards, friends, isSplit = false }) {
  const text = plainRequest(withoutPixKey(String(typed || '').normalize('NFC')));
  const tokens = tokensOf(text);
  const { ambiguous, matches } = findFriendMentions(text, friends, { requireVerb: false });
  const payment = detectPayment(tokens, cards);
  const installments = installmentsFrom(tokens);

  sumInstallments(tokens, installments);

  const days = daysIn(tokens);
  const recurring = recurringIn(tokens, installments, days);
  const hidden = new Set([...paymentWords(tokens, payment), ...installments.indexes, ...days, ...(recurring?.indexes || [])]);
  const mentions = mentionsOf(tokens, { ambiguous, matches }, hidden);
  const mentioned = new Set(mentions.filter(({ who }) => who.startsWith('@')).flatMap(({ end, start }) => span(start, end)));
  const taken = () => new Set([...mentioned, ...hidden]);

  quantitiesIn(tokens, taken()).forEach(({ at, eachAt, priceAt }) => {
    if (eachAt !== null) {
      tokens[priceAt] = { ...tokens[priceAt], norm: asMoney(Number(tokens[at].norm) * moneyValue(tokens[priceAt].norm)) };
      hidden.add(eachAt);
    }

    hidden.add(at);
  });
  modelNumbersIn(tokens, taken()).forEach((index) => hidden.add(index));

  const headCount = headCountFrom(tokens, taken(), mentioned);

  headCount.indexes.forEach((index) => hidden.add(index));

  const asks = asksOf(tokens, matches.length > 0);
  const payer = mentions.find((mention) => /^@\d/.test(mention.who) && paidTheBill(tokens, mention, taken(), asks))?.who || null;
  const phrase = { ambiguous, asks, friends, headCount, hidden, installments, matches, mentions, payer, payment, recurring, text, tokens, typed: String(typed || '') };
  const pronoun = payer || (matches.length === 1 ? '@0' : null);

  return { ...phrase, pronoun, reading: readParts(phrase, { isSplit: isSplit || asks.split || asks.charge || asks.owe, pronoun }) };
}

// ---- Nomes ----

// Nomes próprios que ganharam uma parte e não são de amigos: "metade é do Marcos".
function strangersIn({ mentions, reading, tokens }) {
  return mentions.filter(({ who }) => who.startsWith('%') && (reading.rules[who] || reading.doubt?.names.includes(who)))
    .map(({ start }) => tokens[start].original);
}

// Nomes citados depois de "com"/"entre" que não correspondem a amigos cadastrados.
// Gramática: com NOME ((, | e) NOME)* — qualquer outra palavra encerra a lista.
function unknownNames({ mentions, reading, tokens }) {
  const known = new Set(mentions.filter(({ who }) => who.startsWith('@')).flatMap(({ end, start }) => span(start, end)));
  const unknown = strangersIn({ mentions, reading, tokens });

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
        if (['e', ','].includes(current.norm) && !tokens[cursor - 1].ends) {
          expectName = true;
          continue;
        }

        break;
      }

      // "Entre eu, Carlos e João": quem fala também é um nome da lista, e ela continua depois dele.
      if (known.has(cursor) || ['eu', 'mim'].includes(current.norm)) {
        expectName = false;
        continue;
      }

      if (!looksLikeName(tokens, cursor)) {
        break;
      }

      unknown.push(MINE.test(current.norm) ? `${current.original} ${tokens[cursor + 1].original}` : current.original);
      cursor += Number(MINE.test(current.norm));
      expectName = false;
    }
  });

  return [...new Set(unknown)];
}

// "Almocei com a Bia, rachei 60": depois da vírgula vem o pedido, e não mais um nome. "Com Carlos, pizza de ontem" também muda
// de assunto: em minúsculas, a palavra só é um nome quando a frase continua como uma lista ou diz o que a pessoa paga.
function looksLikeName(tokens, at) {
  const { ends, norm, original } = tokens[at];
  const next = tokens[at + 1]?.norm || '';

  if (MINE.test(norm)) {
    return !ends && /^\p{L}{2,}$/u.test(next) && !STOP_WORDS.has(next) && !NOT_A_NAME.has(next) && !NOT_A_PERSON.test(next) && tokens[at - 1]?.norm !== ',';
  }

  const isWord = !STOP_WORDS.has(norm) && !NOT_A_NAME.has(norm) && !NOT_A_PERSON.test(norm) && !/\d/.test(norm) &&
    /^[\p{L}][\p{L}'-]*$/u.test(original) && !SPLIT_VERB.test(norm) && !CHARGE_VERB.test(norm);

  return isWord && (tokens[at - 1]?.norm !== ',' || /^\p{Lu}/u.test(original) || !next || ends ||
    /^(?:[,;e]|n[oa]|em|pel[oa]|via|pag\w+|vai|fica|deve)$/.test(next));
}

// Palavras que dão nome à compra: o que sobra da frase depois de tirar pessoas, valores, pagamento e verbos.
function nameWords(tokens, used) {
  return tokens
    .map((token, index) => ({ ...token, index }))
    .filter(({ index, norm, original }) => !used.has(index) && !STOP_WORDS.has(norm) && !NOT_A_NAME.has(norm) && !/\d/.test(norm) &&
      !SPLIT_VERB.test(norm) && !SPLIT_DONE.test(norm) && !CHARGE_VERB.test(norm) && /^[\p{L}][\p{L}'-]*$/u.test(original));
}

// O nome da compra vem do trecho que diz o valor. Sem nome ali, vale a frase inteira.
function describe(tokens, used, { billAt = -1, fallback = 'Divisão' } = {}) {
  const isBreak = ({ ends, norm }) => ends || norm === ',' || norm === ';';
  const from = billAt < 0 ? 0 : tokens.findLastIndex((token, index) => index < billAt && isBreak(token)) + 1;
  const next = tokens.findIndex((token, index) => index >= billAt && isBreak(token));
  const words = nameWords(tokens, used);
  const near = words.filter(({ index }) => billAt >= 0 && index >= from && (next < 0 || index <= next));
  const text = (near.length ? near : words).slice(0, 4).map(({ norm, original }) => MEALS[norm] || original).join(' ');

  return text ? `${text[0].toUpperCase()}${text.slice(1)}` : fallback;
}

// ---- O valor da conta ----

const hasMoney = (tokens) => tokens.some(({ norm }) => moneyValue(norm) !== null);
const isFriend = (who) => /^@\d/.test(who);
const ruleOf = ({ parts, rules }, who) => (rules[who] ? { ...parts[rules[who].index].rule } : null);

// "Isso", "essa compra", "o último gasto", "a compra que acabei de fazer": a frase aponta para algo que a pessoa já contou.
const TIME_WORD = '(?:mes|semana|ano|dia|fim|final|manha|tarde|noite|vez|hora|segunda|terca|quarta|quinta|sexta|sabado|domingo|cartao|credito|jeito|forma|parcela|pix)';
const POINTING = wordPattern([
  '(?<!(?:^| )por )d?is[st]o',
  `[dn]?(?:ess[ea]|est[ea]|aquel[ea])(?! ${TIME_WORD}(?: |$))`,
  `ultim[oa](?! ${TIME_WORD}(?: |$))`,
  'que (?:eu )?(?:te )?(?:acabei|falei|mandei|registrei|lancei|anotei|contei)',
].join('|'));
const POINTING_WORD = /^(?:compra|gasto|despesa|lancamento|pagamento|coisa|parada|negocio|nota|comanda|ultim[oa]s?|aquel[ea]|acabei|falei|mandei|registrei|lancei|anotei|contei|fazer|registrar|contar|comprar|pouco)$/;
// "A conta deu 300", "um total de 300", "80 desses 200": entre dois valores, este é a conta inteira.
const SAYS_TOTAL = /(?:^| )(?:total|tudo|todo|deu|conta|dos|desses|destes|daqueles|nesses|somou|fechou)(?: (?:de|em|foi|ficou|deu|e|eh|por|:|uns))* $/;

// Os valores que não são a parte de ninguém. Em "o Carlos me deve 50 do almoço de 90", o 90 só vale como conta quando a frase
// diz isso: "a conta deu 90", "50 desses 90". Um número comprido demais é uma chave Pix.
function billsIn({ asks, reading, tokens }) {
  const isSaid = ({ at }) => OF_TOTAL.test(tokens[at - 1]?.norm || '') || wordsOf(tokens.slice(Math.max(0, at - 3), at)).some((word) => TOTAL_MARKERS.has(word));
  const free = reading.left.filter(({ at, kind }) => kind === 'v' && !/^\d{8,}$/.test(tokens[at].norm));
  const bills = asks.split || !(asks.charge || asks.owe) ? free : free.filter(isSaid);
  const sure = bills.filter(({ at }) => SAYS_TOTAL.test(wordsBefore(tokens, at)));
  const values = (list) => new Set(list.map(({ rule }) => rule.explicitCents)).size;

  return values(bills) > 1 && values(sure) === 1 ? sure : bills;
}

// "Dividir com Carlos 150" e "eu pago 100 e divido com Carlos": o único valor da frase é a conta inteira, não a parte de alguém.
function billAmongParts({ asks, reading }) {
  const rules = Object.entries(reading.rules);
  const kindOf = ({ index }) => reading.parts[index].kind;
  const mine = reading.rules[SPEAKER];
  const others = rules.filter(([who]) => who !== SPEAKER);

  if (rules.some(([, rule]) => kindOf(rule) === 'r') || asks.charge || asks.owe) {
    return null;
  }

  if (mine && kindOf(mine) === 'v' && (asks.split ? reading.parts[mine.index].at < asks.verbAt : others.length && others.every(([, rule]) => kindOf(rule) !== 'v'))) {
    return SPEAKER;
  }

  const values = reading.parts.filter(({ kind }, index) => kind === 'v' && index !== reading.each?.index);
  const [loose] = rules.filter(([, { isLoose }]) => isLoose);

  return asks.split && loose && values.length === 1 ? loose[0] : null;
}

// Separa a conta inteira das partes: { at, cents } e a leitura sem a parte que na verdade era a conta.
function billOf(phrase) {
  const { reading } = phrase;
  const [bill] = billsIn(phrase);
  const who = bill ? null : billAmongParts(phrase);
  const part = bill || (who && reading.parts[reading.rules[who].index]) || null;

  return {
    bill: part && { at: part.at, cents: part.rule.explicitCents },
    reading: who ? { ...reading, rules: Object.fromEntries(Object.entries(reading.rules).filter(([name]) => name !== who)) } : reading,
  };
}

// A compra de que a frase fala sem dizer o valor. Volta { needsLast }, { last }, { error }, ou null para perguntar o total.
function lastPurchase({ asks, headCount, tokens }, lastExpense, { isShare, names, nouns }) {
  const points = findWords(wordsOf(tokens), POINTING).length > 0;
  // "Comprei uma TV, divide com o João" conta outra compra, e falta o valor dela.
  const isLast = points || (!asks.speakerPaid && (asks.isOrder || headCount.isNamed || isShare));

  if (!isLast) {
    return null;
  }

  if (lastExpense === undefined) {
    return { needsLast: true };
  }

  if (!Number.isInteger(lastExpense?.cents) || lastExpense.cents <= 0) {
    return null;
  }

  const known = foldText(lastExpense.description || '').split(/[^a-z0-9]+/).filter(Boolean);
  const things = nouns.filter((noun) => !POINTING_WORD.test(noun));
  const isSame = !things.length || things.some((noun) => known.some((word) => word === noun || word === `${noun}s` || `${word}s` === noun));

  if (isSame) {
    return { last: lastExpense };
  }

  return points ? {
    error: `A última compra que você me contou foi *${lastExpense.description}*, de ${formatCents(lastExpense.cents)}. É essa? Envie *divide essa última compra com ${names}*. Se for outra, diga o valor, como *dividir 80 com ${names}*.`,
  } : null;
}

// O que a última compra já diz: a pessoa não precisa repetir. O que ela disser agora vale mais.
function purchaseDetails(last, { installments, payment }) {
  const type = foldText(last.paymentType || '');
  const known = last.cardId || /cartao|credito/.test(type) ? 'cartao' : /pix/.test(type) ? 'pix' : /debito/.test(type) ? 'debito' : null;
  const name = String(last.description || '').trim();

  return {
    ...(/^\d{4}-\d{2}-\d{2}$/.test(last.date || '') ? { date: last.date } : {}),
    count: installments.count || last.installments || null,
    description: name ? `${name[0].toUpperCase()}${name.slice(1)}` : 'Divisão',
    expenseRef: last.ref ?? null,
    payment: payment.tipo ? payment : { cardId: last.cardId || null, cardName: last.cardName || null, tipo: known },
  };
}

// ---- Quem entra na conta ----

// Quem aparece na frase sem entrar na conta: "o presente da Bia", "paguei 90 pro João", "sem o Pedro".
function asidesIn({ asks, mentions, reading: { rules, signs } }) {
  const aside = new Map();
  let isPreviousAside = false;

  signs.forEach((sign, at) => {
    if (!/^@/.test(sign)) {
      return;
    }

    const before = `${signs.slice(Math.max(0, at - 4), at).join(' ')} `;
    const isListed = /@\w+ (?:, |e |, e )(?:(?:d[oae]|[oa]) )?$/.test(before);
    const isAside = /(?:^| )sem (?:[oa] )?$/.test(before) || /(?:^| )(?!(?:partes?|cota|metade|resto|restante|sobra|com|entre|cobr\w+|mais) )[a-z]{3,} d[oae] $/.test(before) ||
      /(?:^| )(?:#v\d+|(?!(?:pag\w+|dev\w+|divid\w+|rach\w+) )[a-z]{4,}) (?:pr[oa]|para(?: [oa])?) $/.test(before);

    isPreviousAside = isListed ? isPreviousAside : isAside;
    aside.set(sign, (aside.get(sign) ?? true) && isPreviousAside);
  });

  const friends = [...new Set(mentions.map(({ who }) => who).filter(isFriend))];
  const out = friends.filter((who) => aside.get(who) && !rules[who]);

  // Se todo mundo ficaria de fora, o "do João" é o jeito de dizer com quem: "divide o almoço do João comigo".
  return out.length < friends.length && !asks.theirs ? out : [];
}

// Os amigos depois de "com" e "entre": "almocei com a Bia e o João".
function withWhom({ reading: { signs } }) {
  const lists = signs.join(' ').matchAll(new RegExp(`(?<=^| )(?:com|entre) (${PEOPLE_LIST})(?= |$)`, 'g'));

  return [...new Set([...lists].flatMap(([, list]) => peopleIn(list)).filter(isFriend))];
}

function membersOf(phrase, reading) {
  const friends = phrase.matches.map((_, order) => `@${order}`);
  const { asks } = phrase;

  if (asks.split || asks.charge || asks.owe) {
    const asides = asidesIn(phrase);
    // "O João pagou o almoço, cobra 45 da Bia": quem pagou não deve nada, a não ser que a frase diga.
    const isPayerOut = (who) => !asks.split && who === phrase.payer && !reading.rules[who];

    return friends.filter((who) => !asides.includes(who) && !isPayerOut(who));
  }

  // Sem um pedido de dividir, só entra quem tem parte. "Minha parte é 30" e "metade cada" valem para quem estava junto.
  const stated = friends.filter((who) => reading.rules[who]);

  return stated.length ? stated : withWhom(phrase);
}

const friendOf = ({ matches }, who) => matches[Number(who.slice(1))].friend;
const namesOf = (phrase, members) => joinNames(members.map((who) => friendOf(phrase, who).apelido));

// "Dividir 100 por 2 com Carlos e Bia": foram ditas menos pessoas do que os nomes da frase.
function tooManyNames({ extras, total: said }, names, includePayer) {
  const all = [...(includePayer ? ['você'] : []), ...names, ...(extras ? [`mais ${extras}`] : [])];
  const named = names.length + (includePayer ? 1 : 0) + extras;

  return `Você falou em ${said} pessoas, mas contei ${named}: ${joinNames(all)}. Confira e envie de novo.${
    includePayer && said === named - 1 ? ' Se você não entrou na conta, escreva *sem mim* no fim.' : ''}`;
}

// "50 cada" vale para todo mundo da conta, e a soma tem que fechar com ela. "Cada um me paga 50" fala só dos amigos.
// Volta as partes como divisão igual, ou o que perguntar. Sem o total, "50 cada" diz quanto deu a conta.
function eachShare({ index, isFriends }, parts, { cents, seats }) {
  const { rule } = parts[index];
  const friends = seats.friends;
  const all = friends + seats.payer + seats.absent;
  const bill = cents ?? (Number.isInteger(rule.explicitCents) && !isFriends ? rule.explicitCents * all : null);
  const closes = (people) => bill !== null && Math.abs(exactCents(rule, bill) * people - bill) < people;

  if (isFriends) {
    return { bill: cents, rule };
  }

  if (bill === null || closes(all)) {
    return { bill };
  }

  if (closes(friends)) {
    return { bill, isPayerOut: true };
  }

  const said = Number.isInteger(rule.explicitCents) ? formatCents(rule.explicitCents) : rule.percent !== undefined ? `${plainValue(rule.percent)}%` : `${rule.fraction.num}/${rule.fraction.den}`;

  const problem = `${said} para cada uma das ${all} pessoas não fecha com a conta de ${formatCents(bill)}.`;

  return { error: `${problem} Confira e envie de novo.`, problem };
}

// ---- Perguntas ----

// A mesma frase com um lugar para o que falta: a resposta da pessoa completa o pedido.
function withSlots(tokens, { needsFriend = false, valueAt = null }) {
  const words = tokens.map(({ ends, original }, index) => (ends && index < tokens.length - 1 ? `${original}.` : original));

  return [
    ...(valueAt === null ? words : [...words.slice(0, valueAt), VALUE_SLOT, ...words.slice(valueAt)]),
    ...(needsFriend ? ['com', FRIEND_SLOT] : []),
  ].join(' ');
}

// Sem a palavra "dividir" na frase, o pedido montado começa por ela: "dividir {valor}, metade é do João".
function askTotal({ asks, friends, tokens }, { needsFriend = false } = {}) {
  const isAsked = asks.verbAt >= 0;

  return {
    error: TOTAL_QUESTION,
    ...(friends.length ? {
      template: `${isAsked ? '' : `dividir ${VALUE_SLOT}, `}${withSlots(tokens, { needsFriend, valueAt: isAsked ? asks.verbAt + 1 : null })}`,
    } : {}),
  };
}

// "Entre nós quatro" conta quem fala. Os nomes que faltam precisam aparecer: a diferença não pode cair no colo de quem pagou.
function askNames({ friends, headCount, tokens }, named) {
  const missing = headCount.total - named;

  return {
    error: [
      `Você falou em ${headCount.total} pessoas, e ${missing === 1 ? 'falta 1 nome' : `faltam ${missing} nomes`}.`,
      askFriend('dividir', friends),
      ...(friends.length ? [`Quem não está por aqui entra assim: *dividir 100 com ${friends[0].apelido} e mais ${missing === 1 ? 1 : missing - 1}*.`] : []),
    ].join(' '),
    ...(friends.length ? { template: withSlots(tokens, { needsFriend: true }) } : {}),
  };
}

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

const notFriends = (names) => ({ error: `Não encontrei ${names.join(', ')} entre seus amigos. ${INVITE}` });

// O que a leitura das partes deixou em dúvida. Uma parte sem dono não pode sumir da conta.
function readingDoubt(phrase, members = []) {
  const { reading: { doubt, left, parts }, tokens } = phrase;
  const asWritten = ({ at, to }) => tokens.slice(at, to + 1).map(({ original }) => original).join(' ');
  const [first = '@0'] = members;

  if (doubt) {
    const names = doubt.names.map((who) => (who === SPEAKER ? 'você' : isFriend(who) ? friendOf(phrase, who).apelido : who));
    const said = asWritten(parts[doubt.index]);
    const example = names.map((name) => (name === 'você' ? `eu pago ${said}` : `${name} paga ${said}`));

    return { error: `*${said}* é a parte de cada pessoa ou a soma de ${joinNames(names)}? Diga quanto é de cada uma. Exemplo: *${joinNames(example)}*.` };
  }

  const lost = left.find(({ kind }) => kind === 'p' || kind === 'q');

  return lost ? {
    error: `Não entendi com quem fica *${asWritten(lost)}*. Se for a parte de alguém, diga o nome: *${friendOf(phrase, first).apelido} paga ${asWritten(lost)}*.${
      lost.kind === 'p' ? ' Se for gorjeta ou desconto, envie o total já com isso.' : ''}`,
  } : null;
}

function manyBills(phrase, bills, members) {
  const values = [...new Set(bills.map(({ rule }) => rule.explicitCents))];

  return values.length < 2 ? null : {
    error: `Vi mais de um valor: ${joinNames(values.map(formatCents))}. Se é uma conta só, envie o total: *dividir ${plainValue(fromCents(total(values)))} com ${namesOf(phrase, members)}*. Se são contas diferentes, envie uma de cada vez.`,
  };
}

// ---- Passos ----
// Cada passo responde à frase ou deixa para o próximo (undefined). Null quer dizer que a frase não é daqui.

const QUESTION_WORD = /^(?:quanto|quanta|quantos|qual|quais|quando|sera)$/;
// Renda, reserva e empréstimo não são conta para dividir: "metade do salário é da Bia", "guardei metade".
const OTHER_MONEY = /^(?:salario|renda|reserva|poupanca|guard\w+|recebi|recebemos|ganhei|ganhamos|vendi|vendemos|venda|invest\w+|emprest\w+|lucro|premio|comissao|bonus|mesada|aposentadoria|economi\w+|juntei|orcamento|saldo|heranca)$/;
// "Paguei 200 em dinheiro" é uma conta; "um terço do meu dinheiro", não.
const MY_MONEY = /(?:^| )(?:meu|minha|nosso|nossa|do|da) (?:dinheiro|grana|patrimonio)(?: |$)/;
const ALREADY_PAID = /(?:^| )me (?:pagou|pagaram|deu|devolveu|passou|mandou|transferiu)(?: |$)/;

const LEAD_TO = '(?:pr[oa]|para(?: [oa])?|ao?)';
const BETWEEN = '(?: (?!(?:pr[oa]|para|ao|e|mas) )[^@#%,;.\\s]\\S*){0,6}';
const I_OWE = '(?<!(?:^| )(?:nao|nem|quanto|quantos|se|(?<!acho )que)(?: @eu)? )(?:devo|devolvo)';
const DEBTS = [
  `${I_OWE}(?: (?:[oa]s?|uma?|uns|umas|mais))* (?<part>${PART})${BETWEEN} ${LEAD_TO} (?<who>[@%]\\w+)`,
  `${I_OWE}${BETWEEN} ${LEAD_TO} (?<who>[@%]\\w+)${BETWEEN} (?<part>${PART})`,
].map(wordPattern);
const ANOTHER_DEBT = wordPattern(`(?:e|,) (?:@eu )?(?:devo )?(?<part>${PART})${BETWEEN} ${LEAD_TO} (?<who>[@%]\\w+)`);
const DEBT_TO_PAYER = wordPattern(`${I_OWE}(?: (?:[oa]s?|uma?|uns|umas))* (?<part>${PART})(?![^,;.]* (?:pr[oa]|para|ao) )`);
const DEBT_WITHOUT_VALUE = wordPattern(`${I_OWE}${BETWEEN} ${LEAD_TO} (?<who>@\\w+)`);
// "O Carlos deve 50 pra Bia" e "a gente deve 50 pro João": a dívida não é com quem fala.
const OWED_TO_FRIEND = new RegExp(`(?:^| )dev(?:e|em|endo)(?: [^@,;.]\\S*){0,6} (?:pr[oa]|para(?: [oa])?|ao) [@%](?!eu)`);

function usedBy({ hidden, mentions, reading }, members) {
  const names = mentions.filter(({ who }) => members.includes(who)).flatMap(({ end, start }) => span(start, end));

  return new Set([...hidden, ...reading.used, ...names]);
}

// "O Carlos me deve algo?" pergunta pelo saldo. Sem valor na frase, não é um pedido de cobrança.
function debtQuestion({ asks, reading, tokens, typed }) {
  const isQuestion = !hasMoney(tokens) && (/\?\s*$/.test(typed) || tokens.some(({ norm }) => DEBT_QUESTION.has(norm)));

  return asks.owe && !asks.charge && !asks.split && (isQuestion || OWED_TO_FRIEND.test(reading.signs.join(' '))) ? null : undefined;
}

function askDebt(friend) {
  return { error: `Quanto você deve para *${friend.apelido}*? Responda só o valor, como *50*.`, template: `devo ${VALUE_SLOT} para ${friend.apelido}` };
}

// A dívida de quem fala: "devo 45 pro João", "o João pagou 90, minha parte é metade".
function oweTo(phrase, who, part) {
  const friend = friendOf(phrase, who);
  const bills = billsIn(phrase).filter(({ at }) => at !== part.at);
  const known = bills.length && new Set(bills.map(({ rule }) => rule.explicitCents)).size === 1 ? bills[0].rule.explicitCents : null;
  const cents = Number.isInteger(part.rule.explicitCents) ? part.rule.explicitCents : known === null || takesRest(part.rule) ? 0 : Math.floor(exactCents(part.rule, known) + 1e-6);

  return cents > 0 ? {
    owe: {
      apelido: friend.apelido,
      cents,
      description: describe(phrase.tokens, usedBy(phrase, phrase.mentions.map((mention) => mention.who)), { billAt: part.at, fallback: '' }) || null,
      tag: friend.tag,
    },
  } : askDebt(friend);
}

// "Devo 45 pro João", "tô devendo 30 pra Bia do almoço", "o João pagou tudo, eu devo 45 para ele". Só vale com um amigo:
// "devo 500 no cartão" é assunto de outra parte do bot.
function myDebt(phrase) {
  const { asks, ambiguous, payer, reading: { parts, signs }, tokens, typed } = phrase;
  const read = (patterns) => patterns.map((pattern) => findWords(signs, pattern)).find((found) => found.length) || [];
  const partIn = ({ groups }) => parts[Number(groups.part.slice(2))];

  if (!signs.some((sign) => /^devo(?:lvo)?$/.test(sign)) || /\?\s*$/.test(typed)) {
    return undefined;
  }

  // "Vou pagar 45 pra Bia" só é dívida com quem pagou a conta.
  const [debt] = read(DEBTS).filter(({ groups, text }) => !text.startsWith('devolvo') || groups.who === payer);

  if (debt) {
    const isMany = read([ANOTHER_DEBT]).some(({ groups }) => groups.who !== debt.groups.who) || asks.owe || asks.charge;

    if (debt.groups.who.startsWith('@y')) {
      return whichFriend(ambiguous[Number(debt.groups.who.slice(2))]);
    }

    return !isFriend(debt.groups.who) ? null
      : isMany ? { error: `Me conte uma dívida por vez, como *devo 45 para ${friendOf(phrase, debt.groups.who).apelido}*.` }
        : oweTo(phrase, debt.groups.who, partIn(debt));
  }

  const [toPayer] = payer ? read([DEBT_TO_PAYER]) : [];
  const [noValue] = payer || tokens.some((_, index) => isMyDebt(tokens, index)) ? read([DEBT_WITHOUT_VALUE]) : [];

  if (toPayer) {
    return oweTo(phrase, payer, partIn(toPayer));
  }

  return noValue && isFriend(noValue.groups.who) ? askDebt(friendOf(phrase, noValue.groups.who)) : undefined;
}

// "Comprei uma TV de 3000, metade é do João" divide a conta sem usar a palavra "dividir". Fora disso, a frase não é daqui.
function notASplit({ asks, reading, tokens, typed }) {
  const words = wordsOf(tokens);
  const shares = reading.given.filter((index) => reading.parts[index].kind !== 'v');

  if (asks.split || asks.charge || asks.owe || asks.theirs) {
    return undefined;
  }

  return tokens.length <= MAX_WORDS && (reading.strong > 0 || shares.length > 1) && !/\?\s*$/.test(typed) && !/^(?:se|caso)$/.test(words[0]) &&
    !words.some((word) => QUESTION_WORD.test(word) || OTHER_MONEY.test(word)) && !ALREADY_PAID.test(words.join(' ')) && !MY_MONEY.test(words.join(' ')) ? undefined : null;
}

function withoutFriends(phrase, lastExpense) {
  const { ambiguous, asks, friends, headCount, installments, matches, tokens } = phrase;

  if (matches.length || ambiguous.length) {
    return undefined;
  }

  const [bill] = billsIn(phrase);

  // Sem um amigo na frase, "paguei 100 e meu irmão dividiu comigo" segue como um gasto comum.
  if (!asks.split || asks.shared) {
    const strangers = strangersIn(phrase);

    return asks.charge ? chargeWithoutFriend(tokens, friends) : strangers.length && bill && !asks.owe && !asks.theirs ? notFriends(strangers) : null;
  }

  const unknown = unknownNames(phrase);

  if (unknown.length) {
    return notFriends(unknown);
  }

  // "Comprei uma TV de 3000 e dividi em 10x" fala das parcelas.
  if (installments.count && !headCount.isNamed && /^(?:dividi|dividimos|divido)$/.test(tokens[asks.verbAt].norm) && !/(?:^| )(?:com|entre)(?: |$)/.test(wordsOf(tokens).join(' '))) {
    return null;
  }

  if (!friends.length) {
    return { error: askFriend('dividir', friends) };
  }

  const nouns = nameWords(tokens, usedBy(phrase, [])).map(({ norm }) => norm);
  const last = bill ? null : lastPurchase(phrase, lastExpense, { names: friends[0].apelido, nouns });

  if (last?.needsLast || last?.error) {
    return last;
  }

  if (!bill && !last?.last) {
    return askTotal(phrase, { needsFriend: true });
  }

  return headCount.isNamed ? askNames(phrase, 1 + headCount.extras) : { error: askFriend('dividir', friends), template: withSlots(tokens, { needsFriend: true }) };
}

const whichFriend = ({ options, word }) => ({
  ambiguity: `Qual ${word[0].toUpperCase()}${word.slice(1)}? ${options.map((friend) => friend.apelido).join(' ou ')}. Reenvie usando o apelido completo.`,
});

function unclearPerson({ ambiguous, asks, matches, pronoun, reading, tokens }) {
  const isAsked = asks.split || asks.charge || asks.owe;

  const owners = [...Object.keys(reading.rules), ...(reading.doubt?.names || [])];

  if (ambiguous.length && !asks.theirs && (isAsked || owners.some((who) => who.startsWith('@y')))) {
    return whichFriend(ambiguous[0]);
  }

  // Pronome ("ele paga 30%") só é associado quando há um único amigo citado.
  return isAsked && !pronoun && matches.length > 1 && tokens.some(({ norm }) => ['ele', 'ela'].includes(norm))
    ? { ambiguity: 'Não sei a quem "ele/ela" se refere. Reenvie usando o apelido. Exemplo: dividir 90 com Carlos e Ana, Ana paga 30' }
    : undefined;
}

// Quem pagou foi o amigo: é ele quem registra a divisão. O que se sabe da conta vai na resposta, para ele só copiar.
function billPaidBy(phrase) {
  const { headCount, payer, reading, tokens } = phrase;
  const { bill } = billOf(phrase);
  const members = membersOf(phrase, reading);
  const mine = ruleOf(reading, SPEAKER);
  const unknownSeats = !headCount.extras && WITH_GROUP.test(wordsOf(tokens).join(' '));
  const seats = headCount.total || (unknownSeats ? null : new Set([payer, ...members]).size + 1 + headCount.extras);
  const ownCents = bill && mine && !takesRest(mine) ? Math.floor(exactCents(mine, bill.cents) + 1e-6) : null;
  const { apelido, tag } = friendOf(phrase, payer);

  return {
    apelido,
    description: describe(tokens, usedBy(phrase, [payer, ...members]), { billAt: bill?.at, fallback: '' }) || null,
    others: members.filter((who) => who !== payer).map((who) => friendOf(phrase, who).apelido),
    shareCents: bill ? ownCents ?? (seats ? Math.floor(bill.cents / seats) : null) : null,
    tag,
    totalCents: bill ? bill.cents : null,
  };
}

// Daqui não sai cobrança contra quem pagou a conta: ou ele registra, ou quem fala anota o que deve.
function friendPaid(phrase) {
  const { asks, payer, reading } = phrase;

  if (!asks.split && (asks.charge || asks.owe)) {
    return undefined;
  }

  if (!payer) {
    return asks.theirs ? null : undefined;
  }

  if (asks.split || asks.theirs) {
    return { paidBy: billPaidBy(phrase) };
  }

  return reading.rules[SPEAKER] && !asks.speakerPaid ? oweTo(phrase, payer, reading.parts[reading.rules[SPEAKER].index]) : null;
}

// "Cobrar do Carlos o almoço de 50": em um pedido de cobrança, o valor logo depois do nome é a parte da pessoa.
function withNearbyValues({ asks, matches, mentions, payer, reading, tokens }) {
  if (!asks.charge && !asks.owe) {
    return reading;
  }

  return matches.reduce((read, _, order) => {
    const who = `@${order}`;
    const isNear = ({ end }, { at }) => at > end && at <= end + 5 && !tokens.slice(end + 1, at).some((token) => token.who || [',', ';'].includes(token.norm));
    const part = read.rules[who] || who === payer ? null : read.left.find((item) => item.kind === 'v' && mentions.some((mention) => mention.who === who && isNear(mention, item)));

    return part ? {
      ...read,
      left: read.left.filter((item) => item !== part),
      rules: { ...read.rules, [who]: { index: read.parts.indexOf(part), isLoose: false } },
      used: new Set([...read.used, ...span(part.at, part.to)]),
    } : read;
  }, reading);
}

// As pessoas ditas e as que faltam. `absent` são as que não estão no app: a parte delas fica com quem pagou.
function seatsOf(phrase, members, includePayer) {
  const { headCount } = phrase;
  const named = members.length + Number(includePayer) + headCount.extras;
  const said = headCount.total;

  if (headCount.unsure && headCount.unsure !== named) {
    return { error: `São ${headCount.unsure} pessoas ou ${headCount.unsure} parcelas? Envie de novo com *em ${headCount.unsure} pessoas* ou *em ${headCount.unsure}x*.` };
  }

  if (said !== null && said < named) {
    return { error: tooManyNames(headCount, members.map((who) => friendOf(phrase, who).apelido), includePayer) };
  }

  if (headCount.isNamed && said > named) {
    return { missing: said - named, named };
  }

  return { absent: (said ?? named) - (named - headCount.extras), friends: members.length, payer: Number(includePayer) };
}

// O total da conta: dito na frase, tirado da última compra ou de "50 cada". Volta { answer } quando falta perguntar algo.
function settleTotal(phrase, lastExpense, { bill, members, reading, seats }) {
  const { asks, tokens } = phrase;
  const isAsked = asks.split || asks.charge || asks.owe;
  const kinds = Object.values(reading.rules).map(({ index }) => reading.parts[index].kind);
  const isShare = kinds.some((kind) => kind !== 'v');
  const points = findWords(wordsOf(tokens), POINTING).length > 0;
  const isEachValue = reading.each && !reading.each.isFriends && reading.parts[reading.each.index].kind === 'v';

  if (bill) {
    return { totalCents: bill.cents };
  }

  // "O Carlos me deve 50" é uma cobrança direta: não precisa da conta inteira.
  if ((asks.charge || asks.owe) && !isShare) {
    return { totalCents: null };
  }

  // "Racha o uber com a Bia, 20 cada" já diz quanto deu.
  if (isEachValue && !points) {
    return { totalCents: null };
  }

  // Sem pedido de dividir e sem o total, "o Pedro ficou de me devolver 80" não diz de que conta fala.
  if (!isAsked && !isShare && !reading.whole && !reading.each && !points) {
    return { answer: null };
  }

  const wholes = reading.wholes.flatMap((whole) => whole.split(' ')).filter((word) => /^[a-z]{3,}$/.test(word) && !STOP_WORDS.has(word) && !NOT_A_NAME.has(word));
  const nouns = [...nameWords(tokens, usedBy({ ...phrase, reading }, members)).map(({ norm }) => norm), ...wholes];
  const last = lastPurchase(phrase, lastExpense, { isShare: !asks.split, names: namesOf(phrase, members), nouns });

  if (last?.last) {
    return { last: last.last, totalCents: last.last.cents };
  }

  if (last?.needsLast || last?.error) {
    return { answer: last };
  }

  // "Metade da casa é da Bia" não fala da última compra, e nem é um pedido.
  return { answer: !isAsked && !asks.speakerPaid && lastExpense ? null : askTotal(phrase, { needsFriend: Boolean(seats.missing) }) };
}

const statedRule = ({ explicitCents, fraction, percent } = {}) => (Number.isInteger(explicitCents) ? { explicitCents }
  : percent !== undefined && percent !== null ? { percent } : fraction ? { fraction: { den: fraction.den, num: fraction.num } } : {});

// A regra de cada parte fica guardada no rascunho: se o total mudar, dá para refazer a conta.
const savedOwn = (own) => (own ? (takesRest(own) ? { mode: 'restante' } : statedRule(own)) : null);
const savedPerson = ({ apelido, cents, mode, tag, ...rule }) => ({ apelido, cents, ...statedRule(rule), mode, tag });

function draftOf(phrase, { bill, count, details, kind, members, own, reading, shares, totalCents }) {
  const { recurring, tokens } = phrase;
  const payment = details.payment || phrase.payment;

  return {
    ...(details.date ? { date: details.date } : {}),
    description: details.description || describe(tokens, usedBy({ ...phrase, reading }, [...members, phrase.payer]), { billAt: bill?.at, fallback: kind === 'charge' ? 'Cobrança' : 'Divisão' }),
    ...('expenseRef' in details ? { expenseRef: details.expenseRef } : {}),
    includePayer: shares.includePayer ?? true,
    installments: count >= 2 ? Math.min(count, MAX_INSTALLMENTS) : null,
    kind,
    // Pessoas da conta que não estão no app: a parte delas fica com quem pagou.
    ...(shares.outsiders > 0 ? { outsiders: shares.outsiders, outsidersCents: shares.outsidersCents } : {}),
    own: savedOwn(own),
    participants: shares.participants.map(savedPerson),
    payerCents: shares.payerCents,
    payment: { cardId: payment.cardId || null, cardName: payment.cardName || null, tipo: payment.tipo || null },
    ...(recurring ? { recurring: { day: recurring.day } } : {}),
    totalCents,
  };
}

function askShare({ asks, mentions, tokens }, people) {
  const [{ apelido, who }] = people;

  return people.length > 1
    ? { error: `Quanto é de cada pessoa? Exemplo: *cobrar ${people.map((person) => `${person.apelido} 40`).join(' e ')}*.` }
    : {
      error: `Quanto ${asks.charge ? 'você quer cobrar de' : 'é a parte de'} *${apelido}*? Responda só o valor, como *50*.`,
      template: withSlots(tokens, { valueAt: mentions.find((mention) => mention.who === who).end + 1 }),
    };
}

// Junta tudo: quem está na conta, o total e a parte de cada pessoa.
function splitOf(phrase, lastExpense) {
  const { asks, headCount, installments, payment, text } = phrase;
  const { bill, reading } = billOf({ ...phrase, reading: withNearbyValues(phrase) });
  const known = { ...phrase, reading };
  const members = membersOf(known, reading);
  const unknown = unknownNames(known);
  const isAsked = asks.split || asks.charge || asks.owe;

  // "Eu pago 50%" sozinho, sem ninguém junto, não diz com quem.
  if (!members.length && !(reading.doubt && bill)) {
    return null;
  }

  if (unknown.length) {
    return { error: `Não encontrei ${unknown.join(', ')} entre seus amigos. Confira o apelido em: meus amigos` };
  }

  const doubt = readingDoubt(known, members) || manyBills(known, billsIn(known), members);

  if (doubt) {
    return doubt;
  }

  const mine = ruleOf(reading, SPEAKER);
  const folded = foldText(text).replace(/\s+/g, ' ').trim();
  // Quem diz a própria parte participa da conta.
  const wantsIn = Boolean(mine) || !EXCLUDE_PAYER_PATTERNS.some((pattern) => pattern.test(folded));
  const seats = bill || !(asks.charge || asks.owe) ? seatsOf(known, members, wantsIn) : { absent: 0, friends: members.length, payer: 1 };

  // No Pix e no débito não há parcelas: o pedido segue como uma conta só.
  if ((bill || !(asks.charge || asks.owe)) && installments.count > MAX_INSTALLMENTS && !['pix', 'debito'].includes(payment.tipo)) {
    return { error: `Consigo dividir em até ${MAX_INSTALLMENTS} parcelas. Envie de novo com ${MAX_INSTALLMENTS} parcelas ou menos.` };
  }

  if (seats.error) {
    return { error: seats.error };
  }

  const people = members.map((who) => ({ apelido: friendOf(phrase, who).apelido, tag: friendOf(phrase, who).tag, who, ...ruleOf(reading, who) }));
  const isShareOnly = [...people, mine || {}].every(({ explicitCents }) => explicitCents === undefined);
  const early = !bill && isShareOnly && !reading.each && (mine || people.some((person) => modeOf(person) !== 'igual' || takesRest(person)))
    ? computeShares({ includePayer: wantsIn, outsiders: seats.absent || 0, own: mine, people, totalCents: 1000000 }) : {};

  // "Eu pago 60% e o João 30%" não fecha com conta nenhuma: não adianta perguntar o total antes.
  if (['missing_part', 'over_total', 'under_total'].includes(early.error)) {
    return { error: shareProblem(early, { own: mine }) };
  }

  const settled = settleTotal(known, lastExpense, { bill, members, reading, seats });

  if ('answer' in settled) {
    return settled.answer;
  }

  if (seats.missing) {
    return askNames(known, seats.named);
  }

  const each = reading.each ? eachShare(reading.each, reading.parts, { cents: settled.totalCents, seats }) : {};

  if (each.error) {
    return { error: each.error };
  }

  const totalCents = settled.totalCents ?? each.bill ?? null;
  const kind = totalCents === null && (asks.charge || asks.owe) ? 'charge' : 'split';

  if (totalCents === null && kind === 'split') {
    return isAsked ? askTotal(known) : null;
  }

  const shares = computeShares({
    includePayer: wantsIn && !each.isPayerOut,
    outsiders: seats.absent,
    own: mine,
    people: each.rule ? people.map((person) => ({ ...each.rule, ...person })) : people,
    totalCents,
  });

  if (shares.error === 'missing_total') {
    return askShare(known, people);
  }

  const details = settled.last ? purchaseDetails(settled.last, phrase) : {};

  if (shares.error) {
    return { error: shareProblem(shares, { bill: settled.last ? `o total da última compra (*${details.description}*, ${formatCents(totalCents)})` : undefined, own: mine }) };
  }

  const eachAt = reading.each ? reading.parts[reading.each.index].at : -1;

  return { draft: draftOf(phrase, { bill: bill || (eachAt >= 0 ? { at: eachAt } : null), count: details.count ?? installments.count, details, kind, members, own: mine, reading, shares, totalCents }) };
}

const STEPS = [debtQuestion, myDebt, notASplit, withoutFriends, unclearPerson, friendPaid, splitOf];

// `phoneOwners` diz de quem é cada WhatsApp citado na frase: { '11 98888-7777': '222222' }.
// `lastExpense` é a última compra que a pessoa contou: undefined quando ninguém procurou ainda, null quando não há nenhuma.
function parseSplitMessage(typed, { cards = [], friends = [], lastExpense, phoneOwners = {} } = {}) {
  // O código ou o WhatsApp de um amigo vale como o apelido dele. Daqui em diante a frase é a mesma.
  const text = withNicknames(typed, friends, phoneOwners);
  const phrase = readPhrase(text ?? typed, { cards, friends });
  const { asks } = phrase;

  if (text === null) {
    return debtQuestion(phrase) === undefined && ((asks.split && !asks.shared) || asks.charge || asks.owe)
      ? { error: `Para ${asks.split ? 'dividir' : 'cobrar'}, a pessoa precisa ser sua amiga aqui. Envie *adicionar amigo* com o PIN de amizade ou o WhatsApp dela, com DDD.` }
      : null;
  }

  for (const step of STEPS) {
    const answer = step(phrase, lastExpense);

    if (answer !== undefined) {
      return answer;
    }
  }

  return null;
}

module.exports = {
  // As correções da prévia (split-adjust.js) leem com as mesmas regras.
  ALL_FRIENDS,
  MAX_INSTALLMENTS,
  NOT_A_NAME,
  NOT_A_PERSON,
  PEOPLE_LIST,
  SPEAKER,
  STOP_WORDS,
  computeShares,
  eachShare,
  findWords,
  parseSplitMessage,
  personReferences,
  readPhrase,
  readingDoubt,
  saidSum,
  savedOwn,
  savedPerson,
  statedRule,
  tokenizeWithOriginal,
  wordPattern,
  wordsOf,
};
