'use strict';

const { isBillDescription } = require('../bank/classify');
const { parsearGasto } = require('../expense-parser');
const { isBillName } = require('./bill-names');
const { isoFrom, parseIso } = require('./card-cycle');
const { MONEY_TEXT, normalizedCommand, parsePositiveMoney, plainValue, roundMoney } = require('./finance-utils');
const { splitBills } = require('./monthly-bills');
const { shiftIso, takeDate, takeNext, takeWhen } = require('./relative-date');
const { cleanLabel, normalizeText } = require('./text-utils');

const MAX_BILLS = 12;
const MAX_VALUE = 10000000;
const MAX_NAME_WORDS = 6;
// O nome de "tenho que pagar 300 dia 28".
const NO_NAME = 'Conta';

// ─── COMO A FRASE COMEÇA E TERMINA ────────────────────────
const START = '^(?:(?:e|ent[aã]o|olha|eu|a gente|n[oó]s|ainda|tamb[eé]m|agora|s[oó]|acho que)[,:]? +)*';
const DUTY = '(?:tenho|temos|tem|terei|teremos|vou|vamos|preciso|precisamos|devo|falta(?:m|va)?|fiquei|ficamos|combinei|combinamos)(?: (?:ter|que|de|para|pra))*';
const LEADS = [
  // "Tenho que pagar 300 de boleto" e "falta pagar o boleto de 300".
  { kind: 'deve', pattern: new RegExp(`${START}(?:${DUTY} )?(?:pagar|quitar|acertar|devolver) (?:mais )?`, 'i') },
  { kind: 'deve', pattern: new RegExp(`${START}(?:devo|(?:estou|t[oôá]|tou) devendo|fiquei devendo) (?=(?:R\\$ ?)?\\d)`, 'i') },
  // "Vou gastar 300 com dentista": é um plano, não uma conta.
  { kind: 'gasta', pattern: new RegExp(`${START}${DUTY} (?:gastar|desembolsar|comprar|levar) `, 'i') },
  { kind: 'costuma', pattern: new RegExp(`${START}(?:costumo (?:pagar|gastar)|pago|gasto) `, 'i') },
  // "Cadastrar boleto 300 dia 28" e "agendar dentista 200 dia 10".
  {
    kind: 'anota',
    pattern: /^(?:(?:anot|registr|adicion|cadastr|agend|mar(?:c|qu)|inclu|inser|insir|colo(?:c|qu)|cri|lan[cç])\p{L}+(?: a[ií])?|nov[oa]|bot[ae]|p[oõ]e|ponha)\s(?:(?:a|o|uma?|minha|meu|mais uma?) )?(?:(?:conta|pagamento|gasto|despesa)(?: d[eoa])?(?:\s|$))?/iu,
  },
  // "Tenho um boleto de 300 dia 28" e "vence uma conta de 90 sexta".
  { kind: 'tem', pattern: new RegExp(`${START}(?:tenho|temos|terei|tem|vou ter|vamos ter|vai ter|chegou|chegaram|veio|venc(?:e|em|er[aá])|vai vencer|(?:vou|vamos) (?:n[oa]s?|aos?|[aà]s?)) `, 'i') },
];
// Quem agenda ou marca uma consulta fala do que ainda vai pagar, mesmo sem dizer o dia.
const IS_AHEAD = /^agend|^mar(?:c|qu)\S+ (?:(?:a|o|uma?) )?(?:dentista|consulta|m[eé]dic|exame)|^\S+ (?:(?:a|uma|minha) )?conta\b/i;
const TO_PAY = /[\s,]+(?:(?:que|e) )?(?:(?:eu )?(?:ainda )?(?:vou|tenho que|preciso|falta|para|pra|a|[aà]) )?(?:pagar|vencer)$/i;
const LOOSE_END = /[\s,:]+(?:(?:que |e )?venc(?:e|em|er|endo)|para|pra|pro|em|at[eé]|que|e|no|na|o|a)$/i;
// Dinheiro que entra, que fica guardado ou que é um teto não é conta para pagar.
const OTHER_SUBJECT = new RegExp(`\\?\\s*$|\\b(?:${[
  'receb\\w*', 'ganh(?:o|a|ei|ar|amos)', 'guard(?:o|ar|ei|ado|ando)', 'junt(?:o|ar|ei|ando)', 'econom\\w*', 'poup\\w*', 'invest\\w*', 'aplic\\w*', 'salarios?', 'saldo',
  'sobr(?:a|ou|am|ar)', 'limites?', 'teto', 'metas?', 'emprest(?:ei|ar|ou)', '(?:para|pra) (?:gastar|investir)', 'quant[oa]s?', 'quando', 'qua(?:l|is)', 'simul\\w*',
  'chega', 'entra', 'cabe', '\\d{1,2} ?x', 'vezes', 'paguei', 'pagamos', 'gastei', 'comprei', 'quitei',
  '(?:todo|cada|por|ao) (?:santo )?(?:dia|semana|mes|ano)', 'todos os (?:dias|meses)', 'mensa(?:l|is|lmente)',
].join('|')})\\b`);
const A_BILL = /^(?:(?:um|uma|o|a|outro|outra|mais um|mais uma|minha|meu) )?(?:conta|d[ií]vida|presta[cç][aã]o|parcela)\b/i;
// Em "2 contas" e "10 parcelas de 100", o número é a quantidade. "Às 14" é a hora.
const COUNT = /^\d{1,2} (?!reais\b|contos\b)\p{L}+s\b/iu;
const HOUR = /\b[aà]s \d/i;
const ONLY_VALUE = new RegExp(`^(${MONEY_TEXT})(?: reais)?$`, 'i');
// "Tenho 300 de boleto" é uma conta. "Tenho 300 na carteira" é dinheiro.
const HAS_MONEY = new RegExp(`^(?:${MONEY_TEXT})(?: reais)?(?! (?:d[eoa]s?|com) )`, 'i');
const NOT_A_NAME = /^(?:vou|vamos|tenho|temos|quero|preciso|posso|chega|cai|entra|falta|sobra|da|deu|foi|era|sera|nao|se|me|eu|voce|vc|isso|isto|tudo|nada)\b/;
const NAME_END = /\s(?:fica|ficou|custa|sai|vai|est[aá]|deu|e|que)(?:\s.*)?$/iu;

const clean = (value) => String(value || '').normalize('NFC').trim().replace(/[!.\s]+$/, '').replace(/\s+/g, ' ');

// Tira o começo e o fim que só dizem que ainda falta pagar: "tenho que pagar 300 de boleto" vira "300 de boleto".
function takeLead(text) {
  const { kind = '', pattern = /^/ } = LEADS.find((lead) => lead.pattern.test(text)) || {};
  let body = text.replace(pattern, '');
  const isToPay = TO_PAY.test(body);

  body = body.replace(TO_PAY, '');

  while (LOOSE_END.test(body)) {
    body = body.replace(LOOSE_END, '');
  }

  return { body: body.trim(), kind: isToPay ? 'deve' : kind };
}

function nameOf(value) {
  const nome = cleanLabel(String(value || '').replace(NAME_END, ''));

  return !NOT_A_NAME.test(normalizeText(nome)) && nome.split(' ').length <= MAX_NAME_WORDS ? nome : undefined;
}

// O nome e o valor, com vazio e null no que faltar. `isPlan` diz que a frase já falou em pagar ou gastar.
function nameAndValue(body, isPlan) {
  const said = body.replace(/(\d(?: reais)?) (?:ao|[aà]|aos|[aà]s) (?=\p{L})/iu, '$1 para ');
  const [, alone] = said.match(ONLY_VALUE) || [];

  if (COUNT.test(said) || HOUR.test(said)) {
    return null;
  }

  if (alone || !/\d/.test(said)) {
    return { nome: alone ? '' : nameOf(said), valor: alone ? parsePositiveMoney(alone) : null };
  }

  const expense = parsearGasto(isPlan ? `gastei ${said}` : said);

  return expense && expense.valor <= MAX_VALUE ? { nome: nameOf(expense.desc), valor: expense.valor } : null;
}

// Cada conta da frase. O dia dito uma vez só vale para todas: "boleto 300 e dentista 200 dia 28".
function readParts(text, today, { isDuty, isPlan }) {
  const parts = splitBills(text).map((part) => {
    const { due, hasDay, rest } = isDuty ? takeNext(part, today) : takeWhen(part, today, { isBill: isBillName(part) });

    return { due, hasDay, ...nameAndValue(takeLead(rest).body, isPlan) };
  });
  const dated = parts.filter(({ due }) => due);

  return parts.length <= MAX_BILLS && parts.every(({ nome, valor }) => nome !== undefined && (nome || valor))
    ? parts.map((part) => (dated.length === 1 ? { ...part, due: dated[0].due, hasDay: dated[0].hasDay } : part))
    : null;
}

// ─── CONTAS CONTADAS EM UMA CONVERSA ──────────────────────
// Lê o que a pessoa ainda vai pagar ou gastar: `kind` é como ela falou, e cada conta traz o que se
// sabe dela. Null quando a frase é de outra coisa.
function readUpcoming(value, today) {
  const text = clean(value);

  if (OTHER_SUBJECT.test(normalizeText(text))) {
    return null;
  }

  const next = takeNext(text, today);
  const { body, kind } = takeLead(next.rest);
  const isBill = isBillName(body) || A_BILL.test(body);
  const isDuty = kind === 'deve' || (kind === 'anota' && (isBill || IS_AHEAD.test(text))) || (isBill && Boolean(next.due) && !/\d/.test(body)) ||
    (kind === 'tem' && Boolean(next.due || isBill) && !HAS_MONEY.test(body));

  if (!isDuty && (['costuma', 'gasta'].includes(kind) ? !next.due && kind === 'costuma' : !takeWhen(text, today, { isBill: isBillName(text) }).ahead || kind === 'tem')) {
    return null;
  }

  const bills = readParts(text, today, { isDuty, isPlan: isDuty || ['costuma', 'gasta'].includes(kind) });
  // "Vou pagar o dentista 200 no cartão" não tira dinheiro da conta nesse dia.
  const isOnCard = /\bcartao\b/.test(normalizeText(text)) && (kind === 'gasta' || !bills?.some(({ nome }) => isBillDescription(nome)));
  const isClear = !isOnCard && bills?.every(({ due, nome, valor }) => (nome || isDuty) && (valor || (isBill && due)));

  return isClear ? { bills: bills.map((bill) => ({ ...bill, nome: bill.nome || NO_NAME })), kind } : null;
}

// ─── FOI OU VAI SER? ──────────────────────────────────────
// "Dentista 200 sexta" pode ser a sexta que passou ou a que vem. "Na sexta" e "sábado" contam o que já
// passou, menos em uma consulta, que se marca antes.
const APPOINTMENT = /\b(?:dentista|consulta|medic[oa]|exames?|terapia|psicolog[oa]|fisioterap\w+|veterinari[oa])\b/;
const WEEKDAY = /\b(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/;
const OPEN_WEEKDAY = /(?<!\bn[oa] )\b(?:segunda|terca|quarta|quinta|sexta)\b|\b(?:n?ess|n?est)[ea] (?:sabado|domingo)\b/;
const SETTLED = /\b(?:passad[oa]|retrasad[oa]|ultim[oa]|proxim[oa]|que vem|foi|fui|deu|teve|era|\w{2,}(?:ei|amos|emos|imos|ou))\b/;

// O gasto com os dois dias possíveis: `data` é a última vez que esse dia passou, e `due`, a próxima.
function readEither(value, today) {
  const text = clean(value);
  const said = normalizeText(text);
  const { date, rest } = takeDate(text, today);

  if (!date || !(APPOINTMENT.test(said) ? WEEKDAY : OPEN_WEEKDAY).test(said) || SETTLED.test(said) || OTHER_SUBJECT.test(said) || takeLead(text).kind) {
    return null;
  }

  const { nome, valor } = nameAndValue(rest, false) || {};

  return nome && valor && !isBillName(nome) ? { data: date, due: shiftIso(date, date === shiftIso(today, -7) ? 14 : 7), nome, valor } : null;
}

const DAY_NAME = '(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:-feira| feira)?';
const WENT = [
  new RegExp(`^(?:(?:sim|ja|eu|isso|e|eh|acho que) )*(?:foi|fui|passou|paguei|gastei)(?: (?:ja|sim|n?[oa]|ess[ea]|ultim[oa]|passad[oa]|que passou|${DAY_NAME}))*$`),
  new RegExp(`^(?:(?:n?[oa] )?(?:ultim[oa](?: ${DAY_NAME})?|(?:${DAY_NAME} )?(?:passad[oa]|que passou))|ja)$`),
];
const WILL_BE = [
  new RegExp(`^(?:(?:ainda|nao|eu|isso|e|eh|acho que) )*(?:vai(?: ser)?|sera|vou(?: (?:pagar|ir|fazer))?|nao(?: foi)?)(?: (?:ainda|n?[oa]|ess[ea]|proxim[oa]|que vem|${DAY_NAME}))*$`),
  new RegExp(`^(?:n?[oa] )?(?:proxim[oa](?: ${DAY_NAME})?|(?:${DAY_NAME} )?que vem)$`),
];
const DAY_ONLY = /^(?:(?:foi|vai ser|e|eh|n?o|em) )*(?:dia )?(\d{1,2})(?: ?\/ ?\d{1,2})?$/;

// A resposta para "já foi ou vai ser?": 'foi', 'vai' ou null. Aceita também um dos dois dias.
function eitherAnswer(value, { data, due }) {
  const said = normalizedCommand(String(value || '').replace(/[,;]/g, ' '));
  const day = Number(said.match(DAY_ONLY)?.[1]);

  if (day) {
    return { [parseIso(data).day]: 'foi', [parseIso(due).day]: 'vai' }[day] || null;
  }

  if (WENT.some((pattern) => pattern.test(said))) {
    return 'foi';
  }

  return said !== 'nao' && WILL_BE.some((pattern) => pattern.test(said)) ? 'vai' : null;
}

// A conta chegou, mas pode ser que ainda não tenha sido paga.
const ARRIVED = [
  new RegExp(`^(?:(?:a|o|minha|meu) )?(?<nome>(?:(?:conta|boleto|fatura|mensalidade|carn[eê]) d[eoa]s? \\D{2,30}?)|luz|energia|[aá]gua|g[aá]s|internet|condom[ií]nio|telefone|celular|aluguel) (?:chegou|veio)(?: (?:em|por|de|no valor de))? (?<valor>${MONEY_TEXT})(?: reais)?$`, 'i'),
  new RegExp(`^(?:chegou|veio) (?:a|o|minha|meu|um|uma) (?<nome>(?:conta|boleto|fatura|mensalidade|carn[eê])(?: d[eoa]s? \\D{2,30}?)?)(?: (?:em|por|de|no valor de|deu))? (?<valor>${MONEY_TEXT})(?: reais)?$`, 'i'),
];
// "O boleto veio 350" e "a escola ficou 900" também, quando o nome é de conta.
const CAME_AS = new RegExp(`^(?:(?:a|o|minha|meu|ess[ea]) )?(?<nome>\\p{L}\\D{1,30}?) (?:(?:d?esse|d?este) m[eê]s )?(?:chegou|veio|deu|ficou)(?: (?:em|por|de|no valor de))? (?<valor>${MONEY_TEXT})(?: reais)?$`, 'iu');
// "Devo 50 para o João": combinado entre pessoas, sem juros nem parcela.
const OWE = new RegExp(`^(?:eu )?(?:devo|(?:estou|t[oô]|tou) devendo|fiquei (?:devendo|de pagar)|tenho que pagar) (?<valor>${MONEY_TEXT})(?: reais)? (?:para|pra|pro|ao?) (?:[oa] )?(?<nome>\\p{L}[\\p{L} ]{1,29})$`, 'iu');

function named(match) {
  const { nome, valor } = match?.groups || {};
  const value = parsePositiveMoney(valor);

  return value && value <= MAX_VALUE && !isBillDescription(nome) ? { nome: cleanLabel(nome), valor: value } : null;
}

// "A conta de luz veio 120" e "chegou um boleto de 300".
function readArrived(value) {
  const text = clean(value);
  const bill = named(text.match(CAME_AS));

  return named(ARRIVED.map((pattern) => text.match(pattern)).find(Boolean)) || (bill && isBillName(bill.nome) ? bill : null);
}

// Com o dia, "tenho que pagar 50 para o João sexta" é uma conta como as outras.
function readDebt(value, today) {
  const text = clean(value);

  return takeNext(text, today).due ? null : named(text.match(OWE));
}

// ─── LEMBRETES ────────────────────────────────────────────
const REMIND = /^(?:(?:voce )?(?:pode |consegue )?(?:me )?lembr(?:a|e|ar)|(?:(?:cria|criar|crie|coloca|colocar|coloque|bota|botar|quero|faz|fazer) )?(?:um )?lembrete|me avis(?:a|e) (?:de pagar|do vencimento|para pagar|pra pagar|quando (?:a |o )?.{2,30} (?:vencer|for vencer)))\b(.*)$/;
const REMIND_NOISE = /\b(?:de|do|da|para|pra|pagar|pagamento|vencimento|todo|todos|os|dia|mes|meses|cada|conta|boleto|que|vence|vencer|for|quando|o|a|no|na|reais|me|eu|tenho)\b/g;
const REMIND_BILL = /\b(?:pagar|pagamento|contas?|boletos?|faturas?|vencimento|vence|vencer|parcelas?|mensalidades?)\b/;
const REMIND_LINK = /^\s*(?:(?:d[eoa]s?|para|pra|que|pagar|(?:(?:eu )?(?:tenho|preciso) (?:que|de))) )+/i;
// "2 dias antes" diz quando avisar: não é o nome nem o valor da conta.
const ADVANCE = /\s*\b(?:com )?(?:\d{1,2}|uma?|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|quinze) dias? (?:antes|de antecedencia)\b.*$/i;

// "Me lembra de pagar o boleto 300 dia 28". `said` é a frase sem o pedido; o resto serve para quando
// ela não diz o bastante: "me avisa quando a luz vencer".
function readReminder(value) {
  const whole = clean(value).replace(/\?+$/, '');
  const text = whole.replace(ADVANCE, '');
  const command = normalizedCommand(text);
  const [, rest] = command.match(REMIND) || [];

  // "Me lembra 2 dias antes", sem a conta, é o ajuste dos lembretes, e não uma conta nova.
  if (rest === undefined || /\bgastar\b/.test(rest) || (text !== whole && !rest.trim())) {
    return null;
  }

  const day = Number(rest.match(/\bdia (\d{1,2})\b/)?.[1]);
  const withoutDay = rest.replace(/\bdia \d{1,2}\b/, ' ');
  const amount = withoutDay.match(new RegExp(MONEY_TEXT, 'i'))?.[0];
  const asked = command.match(/quando (?:a |o )?(.{2,30}?) (?:vencer|for vencer)/)?.[1];
  const name = (asked || withoutDay.replace(amount || '', ' ')).replace(REMIND_NOISE, ' ').replace(/[,.:]/g, ' ').replace(/\s+/g, ' ').trim();

  // "Lembra do que eu falei?" é conversa. Para ser um lembrete, a frase precisa falar de pagar, de uma conta ou de um dia.
  if (/^(?:voce )?(?:pode |consegue )?(?:me )?lembr/.test(command) && !asked && !day && !amount && !REMIND_BILL.test(rest) && !isBillName(name)) {
    return null;
  }

  return {
    dia: day >= 1 && day <= 31 ? day : null,
    nome: name || 'luz',
    said: text.slice(text.length - rest.length).replace(REMIND_LINK, ''),
    valor: amount ? parsePositiveMoney(amount) : null,
  };
}

// ─── PEDIDOS DIRETOS ──────────────────────────────────────
const ADD = /^(?:(?:nov[ao]s?|(?:anot|adicion|cadastr|registr|cri|coloc|inclu|marc|lan[cç]|agend)\p{L}+) )?(?:(?:a|as|o|uma?|minhas?|mais uma) )?contas? (?:(?:a|para|pra) pagar|avulsas?)(?=$|[\s:,])[:,]?\s*(.*)$/iu;
const SET_ASIDE = /^(?:(?:eu )?(?:quero|queria|vou|preciso|pode|j[aá]) )?(separ(?:ar|a|e|ei|ando)|reserv(?:ar|a|e|ei|ando)|guard(?:ar|a|e|ei|ando)|deix(?:ar|a|e|ei)) (.+)$/i;
const ASIDE = /\s*\b(?:separad|reservad|guardad)[oa]s?\b/i;
// "Reserva hotel 300" e "reservei 300 no hotel" são a compra de uma hospedagem.
const ASIDE_START = new RegExp(`^(?:(?:${MONEY_TEXT})(?!(?: reais)? n[oa] )(?=\\s|$)|(?:(?:um |o )?dinheiro )?(?:para|pra|pro) )`, 'i');
const REMOVE = /^(?:(?:pode|quero|vou) )?(?:apagar?|apague|remover?|remova|excluir?|exclua|deletar?|delete|tirar?|tire|cancelar?|cancele|desmarcar?|desmarque) (?:(?:as?|os?|ess[ae]|aquel[ae]|minhas?|meus?) )?(?:(contas?)( (?:a|para|pra) pagar| avulsas?)?(?: d[eoa])?(?= |$) ?)?(.*)$/;
// "Apagar meta viagem" e "remover cartão Nubank" têm o próprio comando.
const OTHER_THING = /^(?:(?:d[aeo]s?|[oa]s?|minhas?|meus?) )*(?:metas?|cart(?:ao|oes)|categorias?|regras?|amig\w+|alertas?|limites?|gastos?|compras?|fixos?|assinaturas?|cobrancas?|divis(?:ao|oes)|despesas?|parcelas?|salarios?|renda|orcamentos?|ac(?:ao|oes)|dados|historico|ultim[oa]s?|tudo|tod[oa]s?)\b/;
const GIVE_UP = /^(?:eu )?nao (?:vou|preciso|precisarei|quero|tenho)(?: mais)?(?: ter)?(?: que| de)?(?: mais)? pagar(?: mais)? (?:(?:as?|os?|ess[ae]|aquel[ae]|minhas?|meus?) )?(?:contas? d[eoa] )?(.+)$/;

function setAside(text, today) {
  const [, verb, target] = text.match(SET_ASIDE) || [];
  const isKept = Boolean(target) && ASIDE.test(target);
  const rest = target?.replace(ASIDE, '').trim();

  if (!rest || !(ASIDE_START.test(rest) || (/^[oa]s? /i.test(rest) && isBillName(rest))) || (/^deix/i.test(verb) && !isKept && !isBillName(rest))) {
    return null;
  }

  const bills = readParts(rest, today, { isDuty: true, isPlan: true });

  return bills?.every(({ valor }) => valor) ? { action: 'aside', bills, isDone: /ei$/i.test(verb), isSaving: /^guard/i.test(verb) } : null;
}

// "Tenho um boleto para pagar" ainda não diz qual.
const UNSAID = /^(?:eu )?(?:tenho|tem|chegou|chegaram) (?:(?:um|uma|uns|umas|algum|alguma|alguns|algumas|vari[oa]s|outr[oa]|mais um|mais uma|dois|duas|tres|\d{1,2}) )?(?:(?:boletos?|carnes?)(?: (?:para|pra|a) pagar)?|contas? (?:para|pra|a) pagar)$/;

// "Conta a pagar boleto 300 dia 28", "separar 300 para o boleto", "apagar conta boleto" e "não vou mais
// pagar o dentista". Sem nada depois de "conta a pagar", `bills` volta vazio.
function parseBillCommand(value, today) {
  const text = clean(value);
  const command = normalizedCommand(text);
  const [, added] = text.match(ADD) || [];
  const [, bill, toPay, removed] = command.match(REMOVE) || [];
  const [, dropped] = command.match(GIVE_UP) || [];

  if (/\?\s*$/.test(String(value || ''))) {
    return null;
  }

  if (UNSAID.test(command)) {
    return { action: 'add', bills: [], isOnce: false };
  }

  if (added !== undefined) {
    const bills = added ? readParts(added, today, { isDuty: true, isPlan: true }) : [];

    return bills && { action: 'add', bills: bills.map((item) => ({ ...item, nome: item.nome || NO_NAME })), isOnce: /\bavulsas?\b/i.test(text) };
  }

  if (dropped) {
    return { action: 'remove', isBill: true, isGivenUp: true, isToPay: true, nome: dropped };
  }

  if (removed !== undefined && !/\d/.test(removed) && (removed || bill) && !OTHER_THING.test(removed)) {
    return { action: 'remove', isBill: Boolean(bill), isToPay: Boolean(toPay), nome: removed };
  }

  return setAside(text, today);
}

// O pedido com o que já se sabe da conta, lido de volta para garantir que diz a mesma coisa. Sem o dia
// ou o valor, o próprio pedido pergunta.
function toPayCommand({ dia = null, mes = null, nome, valor = null }, today) {
  const command = ['conta a pagar', nome, valor && plainValue(valor), dia && `dia ${dia}${mes ? `/${mes}` : ''}`].filter(Boolean).join(' ');
  const { bills: [bill, ...others] = [] } = parseBillCommand(command, today) || {};

  return bill?.nome === nome && bill.valor === (valor && roundMoney(valor)) && Boolean(bill.due) === Boolean(dia) && !others.length
    ? { command, due: bill.due }
    : null;
}

// ─── A RESPOSTA PARA "QUE DIA?" ───────────────────────────
const DAY_NOISE = /\b(?:e|eh|vence|vencem|cai|pago|vou|pagar|n?[oa]|d[aeo]|para|pra|acho|que|uns?|la|pel[oa]|por|volta|la|em|dia|ate|ser|vai|sera)\b/g;

// "28", "dia 28", "28/12", "sexta" ou "amanhã". `month` é o mês que a pessoa já tinha dito, como em "mês que vem".
function dayAnswer(value, today, month = null) {
  const text = clean(value).replace(/(\d)\s*[ºo°](?=\s|$)/g, '$1').replace(/\bprimeiro\b/i, '1');
  const [day] = normalizeText(text).replace(DAY_NOISE, ' ').trim().match(/^\d{1,2}$/) || [];

  if (day) {
    const { monthIndex, year } = parseIso(month || today);
    const inMonth = Number(day) >= 1 && Number(day) <= 31 ? isoFrom(year, monthIndex, Number(day)) : null;

    return month || !inMonth || inMonth >= today ? inMonth : isoFrom(year, monthIndex + 1, Number(day));
  }

  const { due, hasDay, rest } = takeNext(`vence ${text}`, today);

  return due && (hasDay || due > shiftIso(today, 1)) && !normalizeText(rest).replace(DAY_NOISE, ' ').replace(/[\s,.]+/g, '') ? due : null;
}

module.exports = { NO_NAME, dayAnswer, eitherAnswer, parseBillCommand, readArrived, readDebt, readEither, readReminder, readUpcoming, toPayCommand };
