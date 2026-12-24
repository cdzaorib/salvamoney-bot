'use strict';

const { daysBetween } = require('../bank/classify');
const { parsearGasto } = require('../expense-parser');
const { YEARLY, dateIn } = require('./annual-expense');
const { monthsBetween, parseIso } = require('./card-cycle');
const { annualCommand, fixedCommand, goalCommand, savedCommand } = require('./command-builder');
const { MONTH_NAMES, parseWishDeadline } = require('./date-text');
const { MONEY_TEXT, formatDateBr, formatShort, normalizedCommand, parsePositiveMoney, plainValue, toCents } = require('./finance-utils');
const { takeDate, takeWhen } = require('./relative-date');
const { cleanLabel, normalizeText } = require('./text-utils');

const MAX_LENGTH = 140;
const MAX_VALUE = 100000000;
const SOON_DAYS = 20;
// "Seguro do carro 2400 em março", dito em setembro, fala do próximo. Dito em abril, do que já foi pago.
const NEXT_ROUND_DAYS = 45;
const SIM = 'Responda *SIM* ou *NÃO*.';

const WANT = '(?:(?:eu|a gente|n[oó]s) )?(?:(?:quero|queria|queremos|pretendo|penso em|sonho em|planejo|preciso|precisamos|vou querer|gostaria de)|(?:estou|t[oôá]|tou|estamos) (?:querendo|pensando em|planejando|a fim de))(?: muito)? ';
const BUY = new RegExp(`^${WANT}(?:comprar|trocar de|pegar) (.+)$`, 'i');
const LIVE = new RegExp(`^${WANT}(?:fazer|ter|dar|pagar) ((?:a |o |uma? |minha |meu )?(?:nossa? )?(?:viage(?:m|ns)|curso|faculdade|p[oó]s|mestrado|interc[aâ]mbio|festa|casamento|reforma|obra|cirurgia|tratamento|reserva|entrada)\\b.*)$`, 'i');
const TRAVEL = new RegExp(`^${WANT}(viajar|casar|reformar)\\b(.*)$`, 'i');
const TRIP = { casar: 'Casamento', reformar: 'Reforma', viajar: 'Viagem' };
const ASKS_PRICE = /^(?:sera que )?(?:eu )?(?:posso|da (?:para|pra)|consigo|devo|vale a pena) comprar (?:uma? |o |a )?(.{2,40})$/;

const MUST_PAY = /\b(?:tenho|temos|terei|vou|vamos|preciso|vence|vencem|vencera|vem|tem|chega)\b/;
const ALREADY_PAID = /\b(?:paguei|pagamos|gastei|comprei|foi|deu)\b|(?<!^(?:eu |a gente )?)\bpago\b/;
// O que vem depois de "tenho que pagar", "vou gastar" ou "pago" é a conta.
const WILL_PAY = /^(?:.{0,30}?\b)?(?:(?:tenho|temos|vou ter|terei|vou|vamos|preciso)(?: que| de| para| pra)? (?:pagar|gastar)|costumo (?:pagar|gastar)|pago|gasto) (.+)$/i;
const HABIT = /^(?:(?:eu|a gente) )?(?:costumo|pago|gasto)\b/i;
// A conta chegou, mas pode ser que ainda não tenha sido paga.
const ARRIVED = [
  new RegExp(`^(?:(?:a|o|minha|meu) )?(?<nome>(?:(?:conta|boleto|fatura|mensalidade|carn[eê]) d[eoa]s? .{2,30}?)|luz|energia|[aá]gua|g[aá]s|internet|condom[ií]nio|telefone|celular|aluguel) (?:chegou|veio)(?: (?:em|por|de|no valor de))? (?<valor>${MONEY_TEXT})(?: reais)?$`, 'i'),
  new RegExp(`^(?:chegou|veio) (?:a|o|minha|meu|um|uma) (?<nome>(?:conta|boleto|fatura|mensalidade|carn[eê])(?: d[eoa]s? .{2,30}?)?)(?: (?:em|por|de|no valor de|deu))? (?<valor>${MONEY_TEXT})(?: reais)?$`, 'i'),
];
const BILL_KIND = /^(?:conta|boleto|fatura|mensalidade|carn[eê]) d[eoa]s? /i;
const DUE_WORD = /[\s,]+(?:(?:que |e )?venc(?:e|er|endo)|para|pra|pro|em)$/i;

const REMIND = /^(?:(?:voce )?(?:pode |consegue )?(?:me )?lembr(?:a|e|ar)|(?:(?:cria|criar|crie|coloca|colocar|coloque|bota|botar|quero|faz|fazer) )?(?:um )?lembrete|me avis(?:a|e) (?:de pagar|do vencimento|para pagar|pra pagar|quando (?:a |o )?.{2,30} (?:vencer|for vencer)))\b(.*)$/;
const REMIND_NOISE = /\b(?:de|do|da|para|pra|pagar|pagamento|vencimento|todo|todos|os|dia|mes|meses|cada|conta|boleto|que|vence|vencer|for|quando|o|a|no|na|reais|me|eu|tenho)\b/g;

// "Devo 50 para o João": combinado entre pessoas, sem juros nem parcela.
const OWE = new RegExp(`^(?:eu )?(?:devo|(?:estou|t[oô]|tou) devendo|fiquei (?:devendo|de pagar)|tenho que pagar) (${MONEY_TEXT})(?: reais)? (?:para|pra|pro|ao?) (?:[oa] )?(\\p{L}[\\p{L} ]{1,29})$`, 'iu');

// "300 na poupança" e "cofrinho 200": tem valor, mas é dinheiro guardado, não gasto.
const PIGGY_BANK = '(?:(?:poupan[cç]a|caixinha|cofrinho|cofre|cdb|lc[ia]|investimentos?|aplica[cç](?:[aã]o|[oõ]es))(?: d[aeo] \\p{L}+)?' +
  '|reserva(?: de emerg[eê]ncia)?|fundo de emerg[eê]ncia|tesouro(?: \\p{L}+)?|renda fixa|previd[eê]ncia(?: privada)?|bitcoin|cripto(?:moedas?)?)';
const PUT_ASIDE = [
  new RegExp(`^(?:mais )?(?<value>${MONEY_TEXT})(?: reais)? (?:em|n[oa]s?|para|pr[ao]) (?:minha |meu |[oa]s? )?(?<place>${PIGGY_BANK})$`, 'iu'),
  new RegExp(`^(?<place>${PIGGY_BANK}):?(?: de)? (?<value>${MONEY_TEXT})(?: reais)?$`, 'iu'),
];

function exampleMonth(today, months = 6) {
  return MONTH_NAMES[(parseIso(today).monthIndex + months) % 12];
}

// O preço vem depois de "de", "por" ou "custa". Assim o 15 de "iPhone 15 de 5000" não vira valor.
function priceIn(text) {
  const priced = text.match(new RegExp(`(?:\\b(?:de|por|custa|custando|que custa|uns|umas|cerca de|com|valor de)|R\\$)\\s*(${MONEY_TEXT})(?: reais)?(?=$|[\\s,.])`, 'i'));
  const loose = priced ? null : text.match(new RegExp(`(?<![\\d.,/])(${MONEY_TEXT})(?: reais)?(?=$|\\s|,)`, 'i'));
  const match = priced || loose;
  const value = match && parsePositiveMoney(match[1]);

  return value && value <= MAX_VALUE ? { text: match[0], value } : null;
}

function readWish(text, today) {
  const deadline = parseWishDeadline(text, today);

  if (deadline?.invalid) {
    return null;
  }

  const withoutDate = deadline ? text.replace(deadline.text, ' ') : text;
  const price = priceIn(withoutDate);
  const nome = cleanLabel((price ? withoutDate.replace(price.text, ' ') : withoutDate)
    .replace(/\b(?:guardad[oa]s?|gastando|gastar|pagando|que custa|custando|custa|no valor|reais|depois|logo|um dia|m[eê]s que vem)\b/gi, ' '));

  return {
    nome: /\p{L}{2}/u.test(nome) ? nome : '',
    // Prazo dentro deste mês é para já: vale ver se cabe, não juntar.
    prazo: deadline && monthsBetween(today, deadline.iso) >= 1 ? deadline.iso : null,
    valor: price?.value || null,
  };
}

function goalSuggestion({ nome, prazo, valor }, today, intro = '🎯 Que tal juntar para isso?') {
  // Número no nome confunde o valor: "iPhone 15" vira "iPhone".
  const name = [nome, cleanLabel(nome.replace(/\d+/g, ' '))].find((option) => option && goalCommand({ nome: option, prazo, valor }, today));

  if (!name) {
    return null;
  }

  const cents = toCents(valor);
  const monthly = prazo ? Math.ceil(cents / Math.max(monthsBetween(today, prazo), 1) / 100) * 100 : 0;

  return {
    message: [
      `${intro} *${name}*: ${formatShort(cents)}${prazo ? ` até ${formatDateBr(prazo)}, uns ${formatShort(monthly)} por mês` : ''}.`,
      `Quer que eu crie essa meta? ${SIM}`,
    ].join('\n'),
    pending: { acao: 'comando', comando: goalCommand({ nome: name, prazo, valor }, today) },
  };
}

function annualSuggestion({ dia = null, mes, nome, valor }) {
  const command = annualCommand({ dia, mes, nome, valor });

  return command && {
    message: [
      `📅 *${nome}*: ${formatShort(toCents(valor))} em ${MONTH_NAMES[mes - 1]}, todo ano.`,
      `Quer que eu anote e separe um pouco em cada salário? ${SIM}`,
    ].join('\n'),
    pending: { acao: 'comando', comando: command },
  };
}

function fixedSuggestion({ dia, nome, valor }) {
  const command = fixedCommand({ dia, nome, valor });

  return command && {
    message: `Quer que eu cadastre *${nome}*, ${formatShort(toCents(valor))} todo dia ${dia}? ${SIM}`,
    pending: { acao: 'comando', comando: command },
  };
}

function savedSuggestion({ nome = '', valor }, link = 'para') {
  const command = savedCommand({ nome, valor });

  return command && {
    message: `🐷 Anoto que você guardou ${formatShort(toCents(valor))}${nome ? ` ${link} *${nome}*` : ''}? ${SIM}`,
    pending: { acao: 'comando', comando: command },
  };
}

function putAside(text) {
  const { place, value } = PUT_ASIDE.map((pattern) => text.match(pattern)).find(Boolean)?.groups || {};
  const valor = parsePositiveMoney(value);

  return valor && valor <= MAX_VALUE ? savedSuggestion({ nome: place.toLowerCase(), valor }, 'em') : null;
}

// "Em janeiro tenho que pagar o IPTU de 900": volta todo ano, então vale separar um pouco por mês.
function yearlyBill(text, today) {
  const plain = normalizeText(text);
  const [found] = text.match(YEARLY) || [];
  const { ahead, date: last, due, rest } = takeWhen(text, today);
  const isComing = ahead || (last && daysBetween(last, today) > NEXT_ROUND_DAYS);

  if (!found || !(MUST_PAY.test(plain) || isComing) || ALREADY_PAID.test(plain)) {
    return null;
  }

  const nome = cleanLabel(found);
  const date = dateIn(text) || (ahead && { exact: takeDate(text, today).ahead, day: Number(due.slice(8)), month: parseIso(due).monthIndex + 1, text: '' });
  const price = priceIn(ahead ? rest : text.replace(date?.text || '', ' '));
  const month = MONTH_NAMES[(date?.month || (parseIso(today).monthIndex + 1) % 12 + 1) - 1];

  if (!date || !price) {
    return `*${nome}* pesa menos quando você separa um pouco por mês. Me conte o valor e o mês: *despesa anual ${nome} ${price ? plainValue(price.value) : 900} em ${month}*.`;
  }

  return annualSuggestion({ dia: date.exact ? date.day : null, mes: date.month, nome, valor: price.value });
}

// "Dentista 300 mês que vem" e "vou pagar 900 de condomínio dia 30" têm valor, mas ainda não são gasto.
function readLater(text, today) {
  const { ahead, due, rest } = takeWhen(text, today);

  if (!ahead || parsearGasto(text, today)) {
    return null;
  }

  const body = rest.replace(DUE_WORD, '');
  const [, owed] = body.match(WILL_PAY) || [];
  const expense = parsearGasto(owed ? `gastei ${owed}` : body, today);

  return expense && expense.valor <= MAX_VALUE ? { due, isHabit: HABIT.test(body), nome: cleanLabel(expense.desc), valor: expense.valor } : null;
}

// "A conta de luz veio 120" ainda pode estar por pagar: anotar sem perguntar contaria duas vezes depois.
function arrivedBill(text) {
  const { nome, valor } = ARRIVED.map((pattern) => text.match(pattern)).find(Boolean)?.groups || {};
  const price = parsePositiveMoney(valor);

  return price && price <= MAX_VALUE ? {
    message: `📄 *${cleanLabel(nome)}*, ${formatShort(toCents(price))}: já pagou? Responda *SIM* para eu anotar o gasto de hoje.\nSe ainda vai pagar, me conte quando: *${nome.replace(BILL_KIND, '').toLowerCase()} ${plainValue(price)} vence dia 10*.`,
    pending: { acao: 'gasto', desc: nome, sugestao: price, validadeMin: 10 },
  } : null;
}

// O bot não manda lembrete no dia. O que ele faz é mostrar a conta antes e já separar o dinheiro.
function reminder(text) {
  const [, rest] = normalizedCommand(text).match(REMIND) || [];

  if (rest === undefined || /\bgastar\b/.test(rest)) {
    return null;
  }

  const day = Number(rest.match(/\bdia (\d{1,2})\b/)?.[1]) || null;
  const withoutDay = rest.replace(/\bdia \d{1,2}\b/, ' ');
  const value = withoutDay.match(new RegExp(MONEY_TEXT, 'i'))?.[0];
  const asked = normalizedCommand(text).match(/quando (?:a |o )?(.{2,30}?) (?:vencer|for vencer)/)?.[1];
  const nome = (asked || withoutDay.replace(value || '', ' ')).replace(REMIND_NOISE, ' ').replace(/[,.:]/g, ' ').replace(/\s+/g, ' ').trim() || 'luz';
  const suggestion = value && day && day <= 31 ? fixedSuggestion({ dia: day, nome, valor: parsePositiveMoney(value) }) : null;
  const intro = 'Ainda não mando lembrete no dia do vencimento. Mas, com a conta cadastrada, ela aparece em *contas a pagar* e no *fechamento semanal*, e eu já separo o dinheiro dela.';

  return suggestion
    ? { ...suggestion, message: `${intro}\n\n${suggestion.message}` }
    : `${intro}\n\nPara cadastrar: *gasto fixo ${nome} 120 dia ${day && day <= 31 ? day : 10}*`;
}

function personalDebt(text, canCharge) {
  const [, amount, name] = text.match(OWE) || [];
  const value = parsePositiveMoney(amount);

  return value ? [
    `Quando você pagar, anote assim e eu conto no seu mês: *paguei ${plainValue(value)} para ${name}*.`,
    ...(canCharge ? ['Se essa pessoa também usa o SalvaMoney, peça uma cobrança por aqui: ela fica guardada em *quanto eu devo?*'] : []),
  ].join('\n') : null;
}

// Desejos, contas futuras e lembretes ditos do jeito da pessoa. O bot mostra o que entendeu,
// com o comando pronto, e só faz depois do SIM.
function createSuggestions({ canCharge = false, canSpend, dateUtils, now = () => new Date() }) {
  async function purchase(session, phone, { nome, prazo, valor }, today) {
    if (!valor) {
      return nome ? `Quanto custa? Com o preço eu digo se cabe agora: *posso comprar ${nome.toLowerCase()} de 300?*\nPara juntar aos poucos: *criar meta ${nome} 300 até ${exampleMonth(today)}*.` : null;
    }

    if (prazo) {
      return nome ? goalSuggestion({ nome, prazo, valor }, today) : null;
    }

    const answer = await canSpend(session, phone, `posso gastar ${plainValue(valor)}?`);

    return [
      answer, ...(nome && goalCommand({ nome, valor }, today) ? [`Se preferir juntar antes: *criar meta ${nome} ${plainValue(valor)} até ${exampleMonth(today)}*.`] : []),
    ].join('\n\n');
  }

  // Longe, dá para juntar antes. Perto, o que importa é se cabe.
  async function later(session, phone, { due, isHabit, nome, valor }, today) {
    if (daysBetween(today, due) > SOON_DAYS) {
      return isHabit
        ? annualSuggestion({ mes: parseIso(due).monthIndex + 1, nome, valor })
        : goalSuggestion({ nome, prazo: due, valor }, today, '📅 Ainda não é gasto, então não anotei. Que tal juntar antes?');
    }

    return [
      `📅 *${nome}*, ${formatShort(toCents(valor))}, é para ${formatDateBr(due).slice(0, 5)}: ainda não anotei. Quando pagar, envie *${nome.toLowerCase()} ${plainValue(valor)}*.`,
      await canSpend(session, phone, `posso gastar ${plainValue(valor)}?`),
    ].join('\n\n');
  }

  async function process(session, phone, value) {
    const text = String(value || '').normalize('NFC').trim().replace(/[?!.]+$/g, '').replace(/\s+/g, ' ');

    if (!text || text.length > MAX_LENGTH || String(value).includes('\n')) {
      return null;
    }

    const today = dateUtils.todayIso(now());
    const coming = readLater(text, today);
    const special = putAside(text) || arrivedBill(text) || yearlyBill(text, today) || reminder(text) || (coming && await later(session, phone, coming, today)) || personalDebt(text, canCharge);

    if (special) {
      return special;
    }

    const bought = text.match(BUY);

    if (bought) {
      return await purchase(session, phone, readWish(bought[1], today) || {}, today);
    }

    const [, asked] = normalizedCommand(text).match(ASKS_PRICE) || [];

    if (asked && !/\d/.test(asked)) {
      return await purchase(session, phone, { nome: cleanLabel(asked) }, today);
    }

    const travel = text.match(TRAVEL);
    const wish = travel || text.match(LIVE)
      ? readWish(travel ? `${TRIP[travel[1].toLowerCase()]} ${travel[2]}` : text.match(LIVE)[1], today)
      : null;

    if (!wish?.nome) {
      return null;
    }

    return wish.valor
      ? goalSuggestion(wish, today)
      : `Quanto você quer juntar, e até quando? Exemplo: *criar meta ${wish.nome} 5000 até ${exampleMonth(today)}*.`;
  }

  return { process };
}

module.exports = { SIM, annualSuggestion, createSuggestions, fixedSuggestion, goalSuggestion, savedSuggestion };
