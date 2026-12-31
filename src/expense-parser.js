'use strict';

const { daysBetween, isBankName } = require('./bank/classify');
const { isBillName, isMonthlyName } = require('./bot/bill-names');
const { detectarCategoria } = require('./bot/categories');
const { RIDE_99, readPairs } = require('./bot/expense-pairs');
const { readForeign } = require('./bot/foreign-amount');
const { takeWhen } = require('./bot/relative-date');
const { readDeed } = require('./bot/spoken-deed');
const { normalizeText } = require('./bot/text-utils');

const RECENT_DAYS = 7;
const FAR_DAYS = 14;

function parseMoney(raw) {
  const c = String(raw || '')
    .replace(/r\$/gi, '')
    .replace(/\s/g, '')
    .trim();

  let n = c;

  // Aqui o ponto separa o milhar: "1.200" são mil e duzentos. Em "12.50", ele separa os centavos.
  if (/^[1-9]\d{0,2}(?:\.\d{3})+(?:,\d{1,2})?$/.test(c)) {
    n = c.replace(/\./g, '').replace(',', '.');
  } else if (c.includes(',') && !c.includes('.')) {
    n = c.replace(',', '.');
  }

  const v = parseFloat(n);

  return isFinite(v) ? v : null;
}

const MONEY = '(?:R\\$\\s*)?\\d{1,3}(?:\\.\\d{3})*(?:[,.]\\d{1,2})?|(?:R\\$\\s*)?\\d+(?:[,.]\\d{1,2})?';
// O traço também abre a frase: "- mercado 50" vem de uma lista, e "-50 mercado" diz que o dinheiro saiu.
const OPENING = /^(?:[-–—•*]\s*(?=\S))?(?:(?:eu|e|j[aá]|tamb[eé]m|ent[aã]o|a[ií]|agora|olha|opa|oi|acabei de|acabo de|ops+|epa|eita|ih+|xi+|vish|putz|poxa|desculp[ae]|perd[aã]o|ali[aá]s|n[aã]o(?=,))[,:!.]*\s+)*/i;
const PLACE = '(?:com|em|n[oa]s?|numa?|d[eoa]s?|pr[aoô]|para)';
// "Adicionar uber 20", "coloca 20 de uber aí" e "novo gasto: uber 20" pedem a anotação: o verbo não é parte do nome.
const NOTE = `(?:${[
  'anot(?:ar?|e)', 'registr(?:ar?|e)', 'lan[cç]ar?', 'marc(?:ar|a(?![- ]texto))', 'marque', 'adicion(?:ar?|e)', 'inclu(?:ir|a|i)', 'inserir', 'insira', 'cadastr(?:ar?|e)',
  'coloca', 'coloque', 'bote', 'p[oõ]e', 'ponha', `bota(?=\\s+(?:a[ií]\\s|(?:${MONEY})\\s+(?:reais\\s+)?${PLACE}\\s))`, 'nov[oa](?=\\s+(?:gasto|despesa|compra)\\b)',
].join('|')})\\b`;
// "Adicionar cartão Nubank", "cadastrar renda 3000" e "coloca 300 na poupança" falam de outra coisa.
const NOT_A_NOTE = `\\s+(?:a[ií]\\s+)?(?:(?:${MONEY})\\s+(?:reais\\s+)?(?:n[oa]|pr[ao]|para\\s+[oa])\\s+(?:minha\\s+|meu\\s+)?` +
  '(?:poupan[cç]a|cofrinho|cofre|caixinha|reserva|carteira|metas?|conta(?!\\s+d[eoa]))' +
  `|(?:(?:uma?|uns|umas|[oa]s?|meus?|minhas?|mais|outr[oa]|nov[oa])\\s+)*(?:${[
    'cart(?:[aã]o|[oõ]es)', 'categorias?', 'metas?', 'amig[oa]s?', 'pessoas?', 'limites?', 'or[cç]amentos?', 'lembretes?', 'alertas?', 'rendas?', 'sal[aá]rios?', 'saldos?',
    'cobran[cç]as?', 'divis(?:[aã]o|[oõ]es)', 'd[ií]vidas?', 'regras?', '(?:(?:gastos?|despesas?|contas?)\\s+)?(?:fix[oa]s?|anua(?:l|is))',
  ].join('|')}))\\b`;
// "dei 20 pro flanelinha" e "foi 30 o uber" são gastos; "dei 2 voltas" não é.
const SPENT = new RegExp(`^(?:(?:gastei|gasto|gastamos|paguei|pago|pagamos|quitei|quitamos|assinei|assinamos|comprei|compramos|parcelei|parcelamos|lancei)\\b(?:\\s+a[ií](?=\\s))?(?:\\s+parcelad[oa]\\b)?` +
  `|(?:passei|torrei|deixei|dei|mandei|desembolsei)(?=\\s+(?:uns\\s+)?(?:${MONEY})\\s+(?:reais\\s+)?${PLACE}\\s)` +
  `|reservei(?=\\s+(?:${MONEY})\\s+(?:reais\\s+)?n[oa]\\s)` +
  // "Tive uma despesa de 30 com mercado" e "fiz um gasto de 30 no mercado".
  `|(?:tive|tivemos|fiz|fizemos)\\s+(?:uma?|mais\\s+uma?|outr[oa])\\s+(?:gasto|despesa)(?:\\s+(?:de|com)(?=\\s+(?:uns\\s+)?(?:R\\$\\s*)?\\d))?(?=\\s)` +
  `|(?:foi|foram|deu|custou|ficou|saiu)(?:\\s+por)?(?=\\s+(?:uns\\s+)?(?:${MONEY})\\s+(?:reais\\s+)?(?:[oa]s?|n[oa]s?|de)\\s)` +
  `|(?:(?:esqueci de|faltou)\\s+(?:anotar|lan[cç]ar|registrar|colocar|marcar)|${NOTE}(?!${NOT_A_NOTE}))(?:\\s+a[ií](?=[\\s:,]))?[:,]?` +
  '(?:\\s+(?:que\\s+)?(?:eu\\s+)?(?:gastei|paguei|comprei)(?=\\s)|\\s+(?:(?:uma?|[oa]|mais uma?|meu|minha|nov[oa])\\s+)?(?:gasto|despesa|compra)(?=[\\s:,]|$)(?:\\s+parcelad[oa]\\b)?[:,]?(?:\\s+(?:com|n[oa]|d[eoa]|em)(?=\\s))?)?(?=\\s|$))\\s*', 'i');
const NOTES = new RegExp(`^${NOTE}`, 'i');
// "Gostaria de registrar uma despesa de 30 no mercado" e "pode anotar 30 de mercado pra mim?": o pedido educado some e fica a anotação.
const ASKING = new RegExp('^(?:(?:eu|voc[eê]|vc)\\s+)?(?:(?:gostaria|precis(?:o|ava)|queria|quero)(?:\\s+de)?(?:\\s+que\\s+(?:voc[eê]|vc))?' +
  '|(?:pode(?:ria)?|consegue|d[aá]\\s+(?:pra|para)|tem\\s+como)(?:\\s+(?:voc[eê]|vc))?|me\\s+ajud[ae](?:\\s+a)?|por\\s+(?:favor|gentileza),?)' +
  `\\s+(?:me\\s+)?(?=${NOTE})`, 'i');
// Um pedido assim costuma vir com interrogação e "por gentileza" no fim.
const ASKED_END = /[\s,]*(?:,?\s*(?:por favor|por gentileza|pf+v?r?|(?:pra|para) mim))*[\s?!.]*$/i;
const withoutAsking = (text) => (ASKING.test(text) ? text.replace(ASKING, '').replace(ASKED_END, '') : text);
const isNote = (verb) => NOTES.test(verb) || /^bota\b/i.test(verb);
// "Cadastrar boleto 300" e "adicionar luz 120": a conta entra na lista das que faltam pagar.
const ADDS = /^(?:adicion|inclu|inserir|insira|cadastr)\S*(?:\s+a[ií])?\s*$/i;
const A_BILL = /^(?:(?:uma?|[oa]|mais uma?|minha|meu)\s+)?contas?\b/i;
// "Marcar dentista 200" é um compromisso.
const APPOINTMENT = /^(?:(?:uma?|[oa]|meu|minha)\s+)?(?:dentista|consultas?|m[eé]dic[oa]|exames?)\b/i;
const POLITE = /[\s,]+(?:a[ií]|por favor|pf+v?|(?:pra|para) mim)$/i;
const JUST_SPENT = /^(?:gastar|pagar|comprar)\s+/i;
// "aluguel 1200 já pago" e "o boleto 300 vencido" contam o que aconteceu com a conta, não o nome dela.
const ALREADY_PAID = /\s+(?:j[aá]\s+)?(?:foi\s+)?pag[oa]s?$/i;
const PAID_LATE = /[\s,]+(?:que\s+)?(?:j[aá]\s+)?(?:(?:estava|tava)\s+)?(?:venceu|vencid[oa]s?|atrasad[oa]s?|em\s+atraso)$/i;
const ABOUT = /^(?:uns|umas|cerca de|mais ou menos|mais(?: de)?|quase|s[oó]|por volta de|em torno de)\s+(?=(?:R\$\s*)?\d)/i;
// Sem "gastei" na frente, "35 uber" é um gasto. "Agora ganho 4000", "tenho que pagar 900 de IPTU",
// "emprestei 50 pro Carlos" e "50 reais é muito?" têm valor, mas falam de outra coisa.
const NOT_SPENT = new RegExp(`\\?\\s*$|^(?:foi|deu|custou|ficou|saiu) \\S+$|^(?:(?:nos|a gente) )?(?:eramos|somos|fomos|estavamos)(?: em| so| apenas)* \\d{1,2}(?: pessoas?)?$|^(?:errei|na verdade|quis dizer|correcao)\\b(?! d[eoa]\\b)|\\b(?:${[
  'ganh(?:o|a|ei|ar|ando)', 'receb(?:o|e|i|er|endo)', 'salarios?', 'rendas?(?! (?:para|de) [a-z])', 'emprego', 'promovid[oa]', 'entrou', 'sobrou', 'sobra',
  'tenho', 'tem', 'preciso', 'precisa', 'vou', 'vai', 'vamos', 'quero', 'queria', 'pretendo', 'devo', 'posso', 'consigo', 'amanha',
  'lembr(?:a|ar|e|ete)', 'avis(?:a|ar|e)', 'guard(?:ei|ar|ando)', 'junt(?:ei|ar|ando)', 'economiz(?:ei|ar|ando)', 'poup(?:ei|ar)',
  'invest(?:i|ir|indo)', '(?:mov|pag|pass|tir|bot|coloc|cobr|compr|envi|mand|mud|troc|transfer)[aei]r', 'divid\\w+', 'rach\\w+',
  'separ(?:ar?|e|ei|ando)', 'reserv(?:ar|e|ei|ando)', 'agend(?:ar|e|ei|ando)', '(?:agenda|marquei) (?:[oa] |uma? )?(?:dentista|consulta|medic[oa]|exames?|pagamento|boleto|conta)',
  'emprestei', 'pedi (?:dinheiro|emprestad[oa]|(?:r\\$ ?)?\\d[\\d.,]*(?: reais)? (?:para|pr[ao]|ao?))', 'joguei', 'botei', 'coloquei', 'depositei', 'pus', 'transferi', 'vendi', 'perdi', 'achei', 'cobrei', 'devolv\\w+', '(?:falt|rest)(?:am?|ou|aram|ando)', '(?:aceit|contest|recus)(?:ar|ei|o)', 'concordo',
  'sera', 'quanto', 'quando', 'quais', 'qual', 'onde', 'como', 'por ?que', 'saldo', 'limite', 'no maximo', 'me segur\\w+', 'custam?',
  '(?:me|nos) (?:deu|deram|pag\\w+|mand\\w+|dev\\w+|emprest\\w+)', 'minhas? faturas?', '(?:faturas?|cartao)\\b.*\\b(?:veio|vem|esta|ta|fechou|fecha|vence)', 'chegou', 'chegaram',
  'e (?:de )?(?:r\\$ ?)?\\d[\\d.,]*',
].join('|')})\\b`);
// "Não gastei 50 no mercado" e "alterar o aluguel para 950" têm um valor e um nome, mas não são gastos.
// "Troca de óleo 150" e "ajuste da calça 30" são.
const NEVER_SPENT = new RegExp(`^(?:(?:eu|mas|e|ops|opa|eita|hoje|ainda|acho que|entao)[, ]+)*(?:(?:nao|nunca|jamais|nem)\\b(?!,)|(?:${[
  'alter(?:ar?|e)', 'mud(?:ar|a|e)', 'trocar', 'troque', 'ajust(?:ar|a)', 'atualiz(?:ar|a|e)', 'edit(?:ar|a|e)', 'corrig(?:ir|e)', 'corrija', 'modific(?:ar|a)', 'modifique', 'renome(?:ar|ia|ie)',
  'aument(?:ar|a|e)', 'diminu(?:ir|i|a)', 'reduz(?:ir|a)?', 'subir', 'baix(?:ar|e)', '(?:troca|ajuste|baixa)(?=.* (?:para|pra|pro|por) )',
].join('|')})\\b(?! d[eoa]\\b))|\\b(?:subiu|aumentou|baixou|caiu|diminuiu|passou|mudou|reajustou)(?: de \\S+(?: reais)?)? (?:para|pra) (?:r\\$ ?)?\\d`);
// "paguei 600 de IPVA" e "gastei 50 com uber" falam do IPVA e do uber.
const LINK_WORDS = /^(?:(?:com|em|n[oa]s?|numa?|d[eoa]s?|pr[ao]|para) )+(?:(?:os?|as?|uma?s?|uns) )?/i;
// "O ipva foi 1800 em janeiro" já aconteceu. "Pago 1800 de ipva em janeiro" conta um costume.
const HAPPENED = /\b(?:foi|foram|deu|deram|custou|custaram|ficou|saiu)\b/;
const HABIT = /^(?:gasto|pago)\b/i;
const UNIT = /^(?:dias?|m[eê]s|meses|anos?|horas?|minutos?|vezes|parcelas?|pessoas?|km|por (?:cento|dia|semana|m[eê]s|ano)|ao m[eê]s|mensa(?:l|is)|(?:tod[oa]s?|cada)(?: (?:os|o|as|a))?(?: (?:dias?|semanas?|m[eê]s|meses|anos?))?$)/i;
const ANOTHER_AMOUNT = /(?:^|\s)(?:e|mais|\+)\s+(?:R\$\s*)?\d|,\s+(?:R\$\s*)?\d/i;
// "mercado 50, uber 20 e feira" é uma lista, não o nome de um lugar.
const LIST_LEFTOVER = /^e\s|\D\d.*(?:,| e ).|(?:,| e ).*\d/i;
// "No débito" e "no pix" dizem como foi pago, não onde. No cartão, o dinheiro só sai na fatura.
const PAYMENT = /(?:^|\s)(?:(?:n[oa]|em|com(?:\s+o)?|pelo|via)\s+(?:(cart[aã]o\s+de\s+d[eé]bito|d[eé]bito|pix|dinheiro|esp[eé]cie)|(cart[aã]o(?:\s+de\s+cr[eé]dito)?|cr[eé]dito(?!\s+d[eoa]\b)))(?=\s|$)|(?<!\bd[eoa]\s)(?:(d[eé]bito|pix)|(cr[eé]dito))$|[aà]\s+vista(?=\s|$))/i;

const JUST_MONEY = new RegExp(`^(?:${MONEY})$`, 'i');
const COIN = /(\d)\s*(?:reais|real|contos?|pilas?|mangos?)\b/gi;

function cleanText(text) {
  return text
    .replace(COIN, '$1')
    .replace(/\breais\b/gi, '')
    .replace(/(^|\s)[-–—](?=\d)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

// O aplicativo 99, a cachaça 51 e o bar 1001: um nome só de algarismos.
const JUST_A_NUMBER = /^\d{2,4}$/;
const APP_99 = new RegExp(`^(${RIDE_99})\\s+(${MONEY})$`, 'i');
// Em "99 pop 25 reais" e "gasolina 200 reais posto 7", quem tem "reais" é o valor. O outro número é do nome.
const IN_REAIS = new RegExp(`(?<![\\d.,])(${MONEY})\\s*(?:reais|real|contos?|pilas?|mangos?)(?!\\p{L})`, 'giu');

function saidInReais(text) {
  const [marked, another] = [...String(text).matchAll(IN_REAIS)];
  const rest = marked && !another ? text.replace(marked[0], ' ').replace(/\s+/g, ' ').trim() : '';

  return /\d/.test(rest) && (/\p{L}/u.test(rest) || JUST_A_NUMBER.test(rest)) ? { rest, valor: parseMoney(marked[1]) } : null;
}

function takePayment(text) {
  const match = text.match(PAYMENT);
  const rest = match ? text.replace(match[0], ' ').replace(/\s+/g, ' ').trim() : text;

  return { conta: match?.[2] || match?.[4] ? 'cartao' : null, rest };
}

function placeName(text) {
  return (text.replace(LINK_WORDS, '') || text).replace(/^[-–—=:]\s+|[\s,.;:=–—-]+$/g, '').trim();
}

// "comprei um tênis de 300" fala do tênis, não de "um tênis de".
function itemName(text) {
  return text.replace(/^(?:(?:mais\s+)?uma?|n?[oa]s?|em|uns|umas|meu|minha)\s+/i, '').replace(/[\s,:]*(?:\s(?:(?:custou|deu|foi|ficou|saiu|veio)(?: em| por| de)?|de|por|no valor de))?[\s,:=–—-]*$/i, '').trim();
}

// "Dia 10" é uma data e "em 2027" é um ano.
function isDate(before, amount) {
  return /\bdia$/i.test(before) || (/\b(?:em|at[eé]|desde|pa?ra)$/i.test(before) && /^(?:19|20)\d{2}$/.test(amount));
}

// "2 pizzas por 80", "3 camisetas 90" e "1 kg de carne 45": o primeiro número é a quantidade.
const QUANTITY = '(?:1\\s|\\d{1,3}\\s+(?=\\p{L}+s\\s)|\\d+(?:[.,]\\d+)?\\s*(?=(?:kg|g|ml|l|un|lt)\\s))\\s*(?!(?:[dn]?[oa]s?|de|pr[ao]s?|para|com|em|uns|umas)\\s)';
const SEVERAL = new RegExp(`^(${QUANTITY}.+?)\\s+(?:(de|por|deu|custou|custaram)\\s+)?(${MONEY})(?:\\s+(${PLACE}\\s+.+))?$`, 'iu');

// "3 camisetas de 50 cada" e "duas pizzas a 40 cada uma": o preço é o de uma, e o gasto é o de todas.
const COUNTS = { cinco: 5, dez: 10, dois: 2, doze: 12, duas: 2, nove: 9, oito: 8, quatro: 4, seis: 6, sete: 7, tres: 3 };
const NOT_ITEMS = '(?:amig[oa]s?|colegas?|dias?|m[eê]s|meses|parcelas?|pessoas?|semanas?|vezes)\\b';
const UNIT_PRICE = new RegExp(`^(\\d{1,3}|${Object.keys(COUNTS).join('|').replace('tres', 'tr[eê]s')})\\s+((?!${NOT_ITEMS})\\p{L}\\D*?)\\s+(?:(?:a|custando|custou|custaram|de|deu|foi|por|saiu)\\s+)?` +
  `(${MONEY})\\s+(?:cada(?:\\s+uma?)?|(?:a|por)\\s+unidade)(?:\\s+(${PLACE}\\s+.+))?$`, 'iu');

function readUnitPrice(text) {
  const [, count, item, price, place] = text.match(UNIT_PRICE) || [];
  const many = COUNTS[normalizeText(count || '')] || Number(count);

  return many > 0 ? { desc: [count, item, place].filter(Boolean).join(' '), valor: Math.round(parseMoney(price) * 100) * many / 100 } : null;
}

function amountAndName(said, isExplicit) {
  const text = cleanText(said);
  const ofEach = readUnitPrice(text);

  if (ofEach) {
    return ofEach;
  }

  const several = text.match(SEVERAL);

  if (several) {
    // Em "2 livros de 40", não dá para saber se 40 é o total.
    return several[2]?.toLowerCase() === 'de' && !/^1\s/.test(several[1]) ? null : { desc: [several[1], several[4]].filter(Boolean).join(' '), valor: parseMoney(several[3]) };
  }

  const priced = saidInReais(said);

  if (priced) {
    return { desc: placeName(itemName(priced.rest)), valor: priced.valor };
  }

  const [, app, fare] = text.match(APP_99) || [];

  if (app) {
    return { desc: app, valor: parseMoney(fare) };
  }

  const { isSure, one } = readPairs(text) || {};

  if (one || isSure) {
    return one ? { desc: placeName(itemName(one.rest)), valor: parseMoney(one.amount) } : null;
  }

  const first = text.match(new RegExp(`^(${MONEY})\\s+(.+)$`, 'i'));

  if (first && !/\p{L}/u.test(first[2])) {
    return first[1] === '99' && JUST_A_NUMBER.test(first[2]) ? { desc: '99', valor: parseMoney(first[2]) } : null;
  }

  if (first && !UNIT.test(first[2])) {
    return { desc: placeName(first[2]).replace(/^[oa]s?\s+/i, ''), valor: parseMoney(first[1]) };
  }

  const last = text.match(new RegExp(`^(.+?)\\s+(${MONEY})$`, 'i'));

  if (last) {
    return isDate(last[1], last[2]) ? null : { desc: itemName(last[1]), valor: parseMoney(last[2]) };
  }

  // "comprei pão 8 na padaria". Sem o verbo, só vale um nome curto: "uber 20 no inter".
  const middle = text.match(new RegExp(`^(${isExplicit ? '\\D+?' : '(?!(?:l[aá]|hoje|se|foi|foram|deu|eu|n[oó]s|me) )\\p{L}+(?:\\s\\p{L}+)?'})\\s+(${MONEY})\\s+(${PLACE}\\s+.+)$`, 'iu'));

  return middle ? { desc: `${itemName(middle[1])} ${middle[3]}`, valor: parseMoney(middle[2]) } : aroundValue(text, isExplicit);
}

const isKnown = (name) => detectarCategoria(name) !== 'Outros';

// "Farmácia 35 remédio" e "mercado 50 nubank": o nome vem dos dois lados do valor.
function aroundValue(text, isExplicit) {
  const [, before, amount, after] = text.match(new RegExp(`^(\\p{L}+(?:\\s\\p{L}+)?)\\s+(${MONEY})\\s+(\\p{L}+(?:\\s\\p{L}+)?)$`, 'iu')) || [];

  if (!before || UNIT.test(after) || !(isExplicit || isKnown(before) || isKnown(after))) {
    return null;
  }

  const [bank] = [before, after].filter(isBankName);
  const name = [before, after].filter((part) => part !== bank).join(' ');

  return { desc: bank ? `${name} no ${bank}` : name, valor: parseMoney(amount) };
}

// "Passei o cartão no mercado 300" e "usei 300 do cartão" são compras no cartão. O de outra pessoa, não.
const ITS_CARD = 'cart[aã]o\\b(?!\\s+d[aeo]s?\\s+(?!cr[eé]dito|d[eé]bito))';
const USED_CARD = [
  [new RegExp(`^(?:passei|usei)\\s+(?:n?o\\s+(?:meu\\s+)?|meu\\s+)(?=${ITS_CARD})`, 'i'), 'gastei no '],
  [new RegExp(`^usei\\s+((?:uns\\s+)?(?:${MONEY})(?:\\s+reais)?)\\s+[nd]o\\s+(?:meu\\s+)?(?=${ITS_CARD})`, 'i'), 'gastei $1 no '],
  [/^passei\s+(?=n?o\s+(?:d[eé]bito|cr[eé]dito|pix)\s)/i, 'gastei '],
];

// O verbo do começo da frase e o resto dela. "Anota aí 20 de uber, por favor" fica só com "20 de uber".
function readVerb(text) {
  const opened = USED_CARD.reduce((said, [pattern, meaning]) => said.replace(pattern, meaning), withoutAsking(String(text || '').trim().replace(OPENING, '')));
  const [verb = ''] = opened.match(SPENT) || [];
  const said = opened.slice(verb.length);

  return { opened, said: isNote(verb) ? said.replace(POLITE, '') : said, verb, ...(verb ? null : readDeed(opened)) };
}

// "Anota uber 20" não diz que o dinheiro já saiu. "Anota que gastei 20" diz.
function hasSpent(verb) {
  return Boolean(verb) && (!isNote(verb) || /\b(?:gastei|paguei|comprei)\b/i.test(verb));
}

// Um pedido de anotação que fala do que ainda vai ser pago.
function isToPay(verb, said) {
  return (ADDS.test(verb) && (isBillName(said) || A_BILL.test(said))) || (/^mar/i.test(verb) && APPOINTMENT.test(said));
}

// Só o que já passou é a data do gasto: em "paguei o aluguel do mês que vem", o mês fica no nome. O
// vencimento também não é: "paguei o boleto que vence dia 28" e "paguei a luz dia 10/11/2026" foram pagos hoje.
function readDate(texto, hoje) {
  // Sem "paguei", o "boleto 300 para sexta" ainda vai vencer.
  const isBill = isBillName(texto) && !hasSpent(readVerb(texto).verb);
  const { ahead = false, date = null, due = null, isDue = false, rest } = hoje ? takeWhen(texto, hoje, { isBill }) : {};
  // No dia 2, "mercado 50 dia 30" é de dias atrás. A conta que vence dia 30 ainda vai chegar.
  const isRecent = Boolean(date && due) && date <= hoje && daysBetween(date, hoje) <= RECENT_DAYS && daysBetween(hoje, due) > FAR_DAYS && !isMonthlyName(rest);

  return { ahead, date: date > hoje ? null : date, isRecent, rest: date || isDue ? rest : String(texto || '').trim() };
}

// "Uber 20 dia 28", dito no dia 22, ainda não é gasto. "Gastei 20 no uber dia 28" é do mês passado.
function isStillToCome({ ahead, isRecent, rest }, verb) {
  return ahead && (/^pago\b/i.test(verb) || (!isRecent && (hasSpent(verb) ? HABIT.test(verb) : !HAPPENED.test(normalizeText(rest)))));
}

// "Não gastei 50" não é gasto, e "20 dólares" não diz quanto deu em reais.
const isNotExpense = (texto) => NEVER_SPENT.test(normalizeText(texto).trim()) || Boolean(readForeign(texto));

// Lê um gasto escrito do jeito de cada pessoa. Com `hoje`, entende também "ontem", "dia 20" e "em agosto".
function parsearGasto(texto, hoje = '') {
  const when = readDate(texto, hoje);
  const { date, rest } = when;
  const spoken = readVerb(rest);
  const { opened } = spoken;
  const [justSpent = ''] = (!spoken.verb && opened !== rest && /acab[eo]i? de/i.test(rest) && opened.match(JUST_SPENT)) || [];
  const verb = spoken.verb || justSpent;

  if (isNotExpense(texto) || isStillToCome(when, verb) || (verb ? isToPay(verb, spoken.said) : NOTES.test(opened) || NOT_SPENT.test(normalizeText(texto)))) {
    return null;
  }

  const said = spoken.said.slice(justSpent.length).trim().replace(ABOUT, '').replace(ALREADY_PAID, '');
  const text = verb && isBillName(said) ? said.replace(PAID_LATE, '') : said;
  const paid = takePayment(text);

  // "Gastei 50 no débito" não diz com o quê.
  if (verb && paid.rest !== text && !paid.conta && JUST_MONEY.test(cleanText(paid.rest))) {
    return null;
  }

  // "gastei 120 no cartão": sem o lugar, o jeito de pagar é tudo o que a pessoa contou.
  const found = [paid.rest, text].map((option) => amountAndName(option, Boolean(verb))).find((option) => option?.desc && option.valor > 0);

  // "Coloca 300 no nubank" leva o dinheiro de um lugar para outro.
  if (!found || saysNothing(found.desc) || ANOTHER_AMOUNT.test(found.desc) || LIST_LEFTOVER.test(found.desc) || (isNote(verb) && isBankName(found.desc))) {
    return null;
  }

  return { ...found, ...(date && date !== hoje ? { data: date } : {}), ...(paid.conta ? { conta: paid.conta } : {}) };
}

// Palavras que acompanham um valor sem dizer com o que ele foi: "acho que uns 300", "comi só 30", "isso 50", "veio 20". Nada disso é
// um gasto com esse nome.
const NOT_A_NAME = new Set([
  'acho achei creio penso talvez tipo cerca quase mais menos volta aproximadamente sei la maximo minimo ate so somente apenas ser deve verdade mesmo entao agora ja ai',
  'nao sim mas ok blz beleza certo errado ne ta esta estava tava pago',
  'foi era eram sao e deu da ficou fica saiu sai custou custa veio vem faz fez faria comi bebi comeu bebeu despesa valor preco',
  'isso isto aquilo esse essa este esta aquele aquela tudo todo toda total outro outra meu minha seu sua eu ele ela eles elas voce vc nos',
  'a o as os um uma uns umas de do dos das que por no na pelo pela ou em com para pra pro entre torno media faixa',
].join(' ').split(' '));
const plainWords = (text) => normalizeText(text).replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(Boolean);

// Em "uns 50 ou 60", o 60 também não é um nome. Só "99" é: o aplicativo.
function saysNothing(desc) {
  const words = plainWords(desc);

  return words.some((word) => NOT_A_NAME.has(word)) && words.every((word) => NOT_A_NAME.has(word) || /^(?!99$)\d+$/.test(word));
}

const MAX_CLEAR_WORDS = 5;

// "Gastei 30 no mercado" e "uber 35" são claros. Uma frase longa sem o verbo pode ser outro pedido
// com um número no meio: "preparei o bolso e separei uns trocados, 200".
function isClearExpense(texto, hoje = '') {
  const { rest } = readDate(texto, hoje);
  const { opened, verb } = readVerb(rest);

  return opened !== rest || Boolean(verb) || cleanText(opened).split(' ').length <= MAX_CLEAR_WORDS;
}

// "Presente de aniversário da minha mãe 120" é longo, mas é um gasto. "Troquei de firma, agora são 5200" é conversa.
const TALK = /,|\b(?:sao|esta|estao|era|eram|agora|nao|mas|porque|que|se|eu|ele|ela|voce|nos|a gente)\b|\b[a-z]{2,}(?:ei|ou|aram|iram|ando|endo|indo)\b/;

function soundsLikeTalk(texto, hoje = '') {
  return !isClearExpense(texto, hoje) && TALK.test(normalizeText(readDate(texto, hoje).rest));
}

const MONEY_WORD = /^(?:reais|real|contos?|pilas?|mil|k)$/;

// Logo depois de uma pergunta, "1500", "uns 300" e "no máximo 2 mil" são só a resposta: um valor e
// nada que dê nome a um gasto. "Mercado 30", "gastei 30" e "anota 30 de pão" continuam sendo gastos.
function couldBeAnAnswer(texto, hoje = '') {
  const said = readDate(texto, hoje).rest.replace(/[.!]+$/, '');
  const { opened, verb } = readVerb(said);

  if (verb || opened !== said || !/\d/.test(said)) {
    return false;
  }

  return plainWords(normalizeText(said).replace(/r\$|\d[\d.,]*/g, ' ')).every((word) => NOT_A_NAME.has(word) || MONEY_WORD.test(word));
}

const HALF_NOTE = /^(?:anot|registr)|\b(?:gasto|despesa|compra|gastei|paguei|comprei)\b/i;
const VAGUE = /\b(?:muito|demais|pouco|tudo|nada|menos|mais|bastante|tanto|besteiras?|gastos?|despesas?|compras?|cobrancas?|dinheiro|errado|algo|algum\w*|coisas?|isso|isto|aqui)\b/;

// "800" e "R$ 800" não dizem de quê. Já "5" pode ser a opção de uma lista, e "123456", uma tag.
const LONE_VALUE = /^(?:(?:R\$\s*)?\d[\d.,]* ?reais|R\$\s*\d[\d.,]*|\d{2,5}(?:[.,]\d{1,2})?|\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?)$/i;

// "Gastei 50" e "paguei a luz": devolve o que já se sabe, para perguntar só o que falta.
function parsearGastoIncompleto(texto, hoje = '') {
  const { date, rest } = readDate(texto, hoje);
  const { isLoose, opened, said, verb } = readVerb(rest.replace(/[.!]+$/, ''));
  const paid = takePayment(cleanText(said).replace(ABOUT, '').replace(/\s+mesmo$/i, ''));
  // "Era 50" e "gastei isso, 50": tem o valor, e o resto não dá nome a nada.
  const vague = NOT_SPENT.test(normalizeText(texto)) ? null : amountAndName(paid.rest, Boolean(verb));
  const value = JUST_MONEY.test(paid.rest) ? parseMoney(paid.rest) : vague && saysNothing(vague.desc) && !/\d/.test(vague.desc) ? vague.valor : null;
  // Um número sozinho pode ser outra coisa. Com palavras em volta ("uns 5"), é um valor.
  const isLone = !verb && (LONE_VALUE.test(opened.trim()) || (value !== null && /\p{L}/u.test(opened)));

  if (!(verb || isLone) || /\?\s*$/.test(texto) || isNotExpense(texto)) {
    return null;
  }

  const known = { ...(date && date !== hoje ? { data: date } : {}), ...(paid.conta ? { conta: paid.conta } : {}) };

  if (value !== null) {
    return value > 0 ? { ...known, valor: value, ...(isLone ? { solto: true } : {}) } : null;
  }

  const desc = placeName(itemName(paid.rest));

  // "Adicionar foto", "marcar reunião" e "fui na escola" não são gastos pela metade.
  if (isLoose || (isNote(verb) && !HALF_NOTE.test(verb))) {
    return null;
  }

  return desc && !/\d/.test(desc) && desc.split(' ').length <= 4 && !VAGUE.test(normalizeText(desc)) ? { ...known, desc } : null;
}

// "20 no uber", "uber 20" e "35 uber". Em "2 pizzas", o número é a quantidade.
const CLEAR_AMOUNT = new RegExp([
  '^R\\$\\s*\\d', `^(?:${MONEY})\\s+(?:reais|real|contos?|${PLACE})\\s`, '^(?:\\d{2,}|\\d+[.,]\\d{2})\\s+\\p{L}+(?<!s)$',
  `^\\D+\\s(?:${MONEY})(?:\\s+(?:reais|contos?))?(?:\\s+${PLACE}\\s.+)?$`,
].join('|'), 'iu');
// "Gastei 50 no mercado e guardei 100": o segundo valor não é um gasto.
const DEEDS = 'guardei|poupei|juntei|economizei|investi|apliquei|recebi|ganhei|emprestei|transferi|vendi|devolvi|tirei|saquei|separei|depositei|coloquei';
const OTHER_DEED = new RegExp(`^(?:(?:eu|j[aá]|tamb[eé]m|depois)\\s+)*(?:${DEEDS})\\b`, 'i');
const NEXT_EXPENSE = new RegExp(`\\s*(?:\\n|;|,(?!\\d)|\\.(?=\\s+\\p{L})|\\s(?:e|mais|\\+)\\s(?:mais\\s)?|(?<!(?<!\\p{L})(?:que|eu|j[aá]|n[aã]o))\\s(?=(?:gastei|paguei|comprei|${DEEDS})\\s))\\s*`, 'iu');

const splitExpenses = (text) => text.split(NEXT_EXPENSE)
  .map((part) => part.replace(/^[-•*]\s*/, '').replace(/\s+(?:a[ií]|depois|tamb[eé]m|e)$/i, '').trim()).filter(Boolean);

// "gastei 20 no uber e 30 no almoço" ou uma lista com um gasto por linha. Se uma parte não for
// clara, nada é lido: anotar metade seria pior do que perguntar.
function parsearVariosGastos(texto, hoje = '') {
  const list = String(texto || '').trim().replace(/^[^\n\d]*:\s*\n/, '');
  const when = readDate(list, list.includes('\n') ? '' : hoje);
  const { date, rest } = when;
  const { opened, said: listed, verb } = readVerb(rest);

  if (NEVER_SPENT.test(normalizeText(list)) || isStillToCome(when, verb) || isToPay(verb, listed) || (!verb && NOTES.test(opened))) {
    return null;
  }

  const parts = splitExpenses(listed).flatMap((part) => {
    const pairs = readPairs(part);

    return pairs?.isSure ? pairs.many : [part];
  });

  if (parts.some((part) => OTHER_DEED.test(part))) {
    return null;
  }

  const expenses = parts.map((part) => {
    const { said, verb: own } = readVerb(part);
    const text = readDate(said, hoje).rest;
    const isClear = CLEAR_AMOUNT.test(text) || APP_99.test(text) || saidInReais(text) || readUnitPrice(cleanText(text));

    return isClear ? parsearGasto(verb || own ? `gastei ${said}` : said, hoje) : null;
  });

  return expenses.length > 1 && expenses.every(Boolean)
    ? expenses.map((expense) => ({ ...(date && date !== hoje ? { data: date } : {}), ...expense }))
    : null;
}

// "Almoço 35 presente 12" pode ser uma lista ou o nome de um gasto só. Devolve as duas leituras.
function parsearListaIncerta(texto, hoje = '') {
  const { many = [], isSure } = readPairs(readVerb(readDate(texto, hoje).rest).said) || {};
  const gasto = many.length && !isSure ? parsearGasto(texto, hoje) : null;
  const lista = many.slice(0, -1).reduce((text, part) => text.replace(part, `${part},`), String(texto || '').replace(/\s+/g, ' ').trim());
  const gastos = gasto && parsearVariosGastos(lista, hoje);

  return gastos ? { gasto, gastos, lista } : null;
}

// "em 10x", "em 10 vezes" ou "em 10x de 200", que traz o valor de cada parcela. "10x 200" também, mas
// sem o "em": "TV em 10x 2000" diz o total depois.
const EQUAL = '(?:\\s+(?:iguais|fixas|sem juros))*';
const PLAN = new RegExp(`(?:,?\\s*parcelad[oa])?,?\\s*\\b(em\\s+)?(\\d{1,2})\\s*(?:x|vezes|parcelas)\\b${EQUAL}(?:\\s+(de\\s+)?(${MONEY})(?![\\d.,]*\\d)(?:\\s+reais)?(?:\\s+cada(?: uma)?)?)?${EQUAL}`, 'i');

// O preço à vista não costuma ser menor do que isto perto da soma das parcelas. O 42 de "tênis 42 em 3x de 100" é do nome.
const CASH_SHARE = 0.4;

const installments = ({ data, desc }, parcelas, valor) => ({ desc, parcelas, valor, ...(data ? { data } : {}) });

function readPlan(texto) {
  const text = String(texto || '').trim();
  const [whole, says, count, each, amount] = text.match(PLAN) || [];

  return whole ? { amount, isEach: Boolean(each), isTotal: Boolean(amount && says && !each), parcelas: Number(count), rest: text.replace(whole, ' ').replace(/\s+/g, ' ').trim() } : null;
}

const sumOf = ({ amount, parcelas }) => Math.round(parseMoney(amount) * 100) * parcelas / 100;

// "Fone 199,90 em 3x de 66,63" traz os dois valores. Com juros, vale a soma das parcelas.
function withCashPrice(plan, hoje) {
  const known = parsearGasto(plan.rest, hoje);
  const sum = sumOf(plan);
  const cents = plan.parcelas / 100;

  return known && known.valor <= sum + cents && known.valor >= sum * CASH_SHARE ? installments(known, plan.parcelas, sum - known.valor <= cents ? known.valor : sum) : null;
}

function parsearParcelamento(texto, hoje = '') {
  const plan = readPlan(texto);

  if (!plan) {
    return null;
  }

  const { amount, isTotal, parcelas, rest } = plan;

  if (!amount || isTotal) {
    const known = parsearGasto(isTotal ? `${rest} ${amount}` : rest, hoje);

    return known && installments(known, parcelas, known.valor);
  }

  // Sem o total na frase, um valor simbólico só para ler o nome e a data.
  const named = withCashPrice(plan, hoje) || parsearGasto(`${rest} 1`, hoje);

  return named && (named.parcelas ? named : installments(named, parcelas, sumOf(plan)));
}

// "Seguro 12x 150" não diz se 150 é cada parcela ou o total. Devolve as duas leituras.
function parsearParcelaIncerta(texto, hoje = '') {
  const plan = readPlan(texto);

  if (!plan?.amount || plan.isEach || plan.isTotal || withCashPrice(plan, hoje)) {
    return null;
  }

  const { amount, parcelas, rest } = plan;
  const readings = [`${rest} em ${parcelas}x de ${amount}`, `${rest} ${amount} em ${parcelas}x`].map((text) => ({ ...parsearParcelamento(text, hoje), texto: text }));

  return readings.every(({ valor }) => valor > 0) ? readings : null;
}

// "2 livros de 40" não diz se 40 é o preço de cada um ou dos dois. Devolve as duas leituras.
const SOME_PRICE = new RegExp(`^(.*?\\d{1,3} (?!${NOT_ITEMS})\\p{L}+s(?: \\D*?)?) de (${MONEY})(?: reais)?( \\D+)?$`, 'iu');

function parsearPrecoIncerto(texto, hoje = '') {
  const [, items, price, end = ''] = String(texto || '').replace(/\s+/g, ' ').trim().match(SOME_PRICE) || [];

  if (!price || parsearGasto(texto, hoje)) {
    return null;
  }

  const readings = [`${items} de ${price} cada${end}`, `${items} por ${price}${end}`].map((text) => ({ ...parsearGasto(text, hoje), texto: text }));

  return readings.every(({ valor }) => valor > 0) ? readings : null;
}

// "Paguei 60 e recebi 10 de troco" fala de um gasto só.
const SAME_DEAL = /\b(?:troco|desconto|cashback|reembolso|de volta)\b/i;
const NAMED_AMOUNT = new RegExp(`^(?:${MONEY})(?:\\s+reais)?\\s+${PLACE}\\s`, 'i');
const LEADING_DAY = /^(?:hoje|ontem|anteontem)[,\s]+/i;
const MAX_REQUEST_LENGTH = 400;

// O que uma parte da frase pede: um gasto, uma compra parcelada ou outra coisa, como "guardei". Sem verbo,
// ela segue a parte anterior: "guardei 100 na reserva e 50 na viagem". Vazio quando não dá para saber.
function requestOf(part, last) {
  const [deed] = part.match(OTHER_DEED) || [];

  if (deed) {
    return /\d/.test(part) ? deed : '';
  }

  if (parsearParcelamento(part)) {
    return 'parcelas';
  }

  if (SPENT.test(part)) {
    return /\d/.test(part) || parsearGastoIncompleto(part)?.desc ? 'gasto' : '';
  }

  return OTHER_DEED.test(last) ? NAMED_AMOUNT.test(part) && last : (parsearGasto(part) || parsearVariosGastos(part)) && 'gasto';
}

// Pedidos diferentes na mesma frase: "recebi 3000 e paguei 900 de aluguel". Os gastos comuns ficam na
// frente, numa lista só. Null quando a frase tem um pedido só ou uma parte que não dá para entender.
function pedidosJuntos(texto) {
  const text = String(texto || '').trim();
  const [day = ''] = text.match(LEADING_DAY) || [];
  const spent = [];
  const others = [];
  let last = '';

  for (const part of text.length > MAX_REQUEST_LENGTH || SAME_DEAL.test(text) ? [] : splitExpenses(text.slice(day.length))) {
    const request = requestOf(part, last);

    if (!request) {
      return null;
    }

    (request === 'gasto' ? spent : others).push(`${day}${request === last && OTHER_DEED.test(last) && !OTHER_DEED.test(part) ? `${last} ` : ''}${part}`);
    last = request;
  }

  const requests = [spent.join(', '), ...others].filter(Boolean);

  return others.length && requests.length > 1 ? requests : null;
}

module.exports = {
  isClearExpense,
  parseMoney,
  parsearGasto,
  parsearGastoIncompleto,
  parsearListaIncerta,
  parsearParcelaIncerta,
  parsearParcelamento,
  parsearPrecoIncerto,
  parsearVariosGastos,
  pedidosJuntos,
  couldBeAnAnswer, soundsLikeTalk,
};
