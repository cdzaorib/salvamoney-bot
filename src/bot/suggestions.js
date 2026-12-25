'use strict';

const { daysBetween } = require('../bank/classify');
const { YEARLY, dateIn } = require('./annual-expense');
const { monthsBetween, parseIso } = require('./card-cycle');
const { annualCommand, fixedCommand, goalCommand, savedCommand } = require('./command-builder');
const { MONTH_NAMES, parseWishDeadline } = require('./date-text');
const { MONEY_TEXT, formatDateBr, formatShort, normalizedCommand, parsePositiveMoney, plainValue, toCents } = require('./finance-utils');
const { takeDate, takeWhen } = require('./relative-date');
const { cleanLabel, normalizeText } = require('./text-utils');

const MAX_LENGTH = 140;
const MAX_VALUE = 100000000;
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

// "300 na poupança" e "cofrinho 200": tem valor, mas é dinheiro guardado, não gasto.
const PIGGY_BANK = '(?:(?:poupan[cç]a|caixinha|cofrinho|cofre|cdb|lc[ia]|investimentos?|aplica[cç](?:[aã]o|[oõ]es))(?: d[aeo] \\p{L}+)?' +
  '|reserva(?: de emerg[eê]ncia)?|fundo de emerg[eê]ncia|tesouro(?: \\p{L}+)?|renda fixa|previd[eê]ncia(?: privada)?|bitcoin|cripto(?:moedas?)?)';
const PUT_ASIDE = [
  new RegExp(`^(?:mais )?(?<value>${MONEY_TEXT})(?: reais)? (?:em|n[oa]s?|para|pr[ao]) (?:minha |meu |[oa]s? )?(?<place>${PIGGY_BANK})$`, 'iu'),
  new RegExp(`^(?<place>${PIGGY_BANK}):?(?: de)? (?<value>${MONEY_TEXT})(?: reais)?$`, 'iu'),
];

const clean = (value) => String(value || '').normalize('NFC').trim().replace(/[?!.]+$/g, '').replace(/[^\S\n]+/g, ' ');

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
  const months = prazo ? monthsBetween(today, prazo) : 0;
  const monthly = months > 1 ? `, uns ${formatShort(Math.ceil(cents / months / 100) * 100)} por mês` : '';

  return {
    message: [
      `${intro} *${name}*: ${formatShort(cents)}${prazo ? ` até ${formatDateBr(prazo)}${monthly}` : ''}.`,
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

// Desejos e despesas do ano ditos do jeito da pessoa. O bot mostra o que entendeu, com o comando
// pronto, e só faz depois do SIM.
function createSuggestions({ canSpend, dateUtils, now = () => new Date() }) {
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

  async function process(session, phone, value) {
    const text = clean(value).replace(/\s+/g, ' ');

    if (!text || text.length > MAX_LENGTH || String(value).includes('\n')) {
      return null;
    }

    const today = dateUtils.todayIso(now());
    const special = putAside(text) || yearlyBill(text, today);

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
