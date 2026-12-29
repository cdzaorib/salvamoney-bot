'use strict';

const { MONTH_NAMES } = require('./date-text');
const { MONEY_TEXT, TELL_VERB, normalizedCommand, parsePositiveMoney } = require('./finance-utils');
const { normalizeText } = require('./text-utils');

const FIFTH_WORKDAY = 7;
const EXAMPLE = '*recebo 3000 todo dia 5*';
const ONLY_VALUE = `Responda só o valor, ou conte também o dia: ${EXAMPLE}.`;
const ASK_MONTHLY = `Quanto cai na sua conta por mês, mais ou menos? ${ONLY_VALUE}`;
const ASK_TOTAL = 'Some tudo o que entra por mês e me mande o total, para eu não esquecer nenhuma parte. Responda só o valor, como *3800*.';
const ASK_RAISE = 'Parabéns pelo aumento! 🎉 Quanto você recebe por mês agora? Responda só o valor, como *3500*.';

// "Mudar o dia do pagamento para 10".
const TOLD_DAY = new RegExp(`^(?:${TELL_VERB} )?(?:(?:o|meu) )?dia d[aeo] (?:(?:meu|minha) )?(?:salario|pagamento|recebimento)(?: (?:para|e|no|o|dia|agora|mudou))* (\\d{1,2})$`);
const OPENING = '(?:(?:oi|ola|opa|entao|olha|bom|agora|hoje|atualmente|finalmente|eu|ja|e|ai|que)[,!]? )*';
const ABOUT = '(?:(?:uns|umas|cerca de|mais ou menos|em torno de|por volta de|quase|so|apenas|em media|na media|de|e|no valor de|agora|hoje) )*';
// Número solto que não é valor: "2 vezes", "13º", "10%", "2 salários".
const VALUE = `${MONEY_TEXT}(?![\\d%ºª]|[oa]\\b| ?(?:x|vezes|dias?|horas?|anos?|meses|salarios?|filh[oa]s?)\\b)`;
const PERIOD = '(?:(?:por|todo|ao|no|cada) mes|mensa(?:l|is|lmente)|(?:por|toda|cada|a cada) (?:quinzena|semana)|a cada 15 dias|quinzena(?:l|is)|semana(?:l|is)|por ano|ao ano|anua(?:l|is))';
// Depois do valor só pode vir o que ainda fala do salário: "to ganhando 50 reais de desconto" não fala.
const TAIL = `(?: (?:reais|contos?))?(?=$|,| (?:${PERIOD}|limpos?|liquid[oa]s?|brut[oa]s?|fix[oa]s?|livres?|agora|em media|mais|e|mas|de salario|de renda|na|como|com|dia|todo dia|todos os|pel[oa])\\b)`;
const MONTHLY = `${ABOUT}${VALUE}${TAIL}`;

const NOUN = '(?:salario|ordenado|remuneracao|pro ?labore|renda(?: mensal)?|aposentadoria|mesada|bolsa (?:de estudos?|do estagio|auxilio|familia))';
const LINK = '(?:(?:e|de|em|para|pra|agora|hoje|mensal|atual|novo|nova|liquid[oa]|brut[oa]|fix[oa]|foi|vai ser|ta|esta|fica|ficou|por mes|uns|umas|cerca de|mais ou menos|no valor de|na conta) )*';
// "Cadastrar salário 3000" e "mudar o valor da minha renda para 3500". "Colocar salário na poupança" e
// "cadastrar salário da Bia 3000" falam de outra coisa.
const TOLD = new RegExp(`^${TELL_VERB} (?:(?:o )?valor d[oa] )?(?=(?:(?:o|a|meu|minha|novo|nova) )*(?:salario|renda(?! fixa))(?: mensal)?:?` +
  `(?: (?:agora|atual)$| ${LINK}(?:${MONEY_TEXT}|(?:(?:no|o|todo) )?(?:dia|quinto|ultimo)\\b)|$))`);
// "Anotar que recebi 500" e "adicionar 13º 3000" pedem a anotação de um dinheiro que entrou.
const NOTED = /^(?:(?:quero|queria|pode) )?(?:adicion|cadastr|anot|registr|inclu|lanc|inform)\w*(?: ai)?:? (?:que )?(?:(?:eu|uma?|mais uma?|outr[oa]|o|a|meu|minha) )*/;
const WORKPLACE = '(?:trabalho|emprego|empresa|patrao|patroa|chefe|trampo|estagio)';
const GOT_JOB = `${OPENING}(?:consegui|arrumei|arranjei|comecei|entrei|achei)\\b.{0,30}\\b`;

const INCOME = [
  `^${OPENING}(?:to|tou|estou|venho) (?:recebendo|ganhando) ${MONTHLY}`,
  `^${OPENING}(?:passei|comecei|vou passar|vou comecar) a (?:receber|ganhar) ${MONTHLY}`,
  `^${OPENING}(?:o |a )?(?:meu |minha )(?:novo |nova )?${NOUN} ${LINK}${VALUE}${TAIL}`,
  `^${OPENING}(?:[oa] )?(?:nov[oa] )?(?:salario|renda(?: mensal)?):? ${LINK}${VALUE}${TAIL}`,
  `^${OPENING}(?:o |a )?(?:meu|minha) ${WORKPLACE}(?: novo| nova| atual)? (?:me )?(?:paga|pagam|ta pagando|esta pagando) ${MONTHLY}`,
  `^${GOT_JOB}${WORKPLACE}\\b.{0,30}?\\b(?:ganhando|recebendo|paga|pagando|(?:pra|para) (?:ganhar|receber)|(?:salario|renda) de) ${MONTHLY}`,
  `^${GOT_JOB}(?:emprego|estagio|vaga)(?: novo| nova)? (?:de|por) ${MONTHLY}`,
  `\\bpromovid[oa]\\b.{0,40}\\b(?:receber|ganhar|ganho|recebo|ganhando|recebendo|pra|para|salario de) ${MONTHLY}`,
  `^${OPENING}(?:(?:sou|trabalho|vivo)\\b.{0,40}? e )?(?:eu )?(?:tiro|faco|faturo|vou (?:receber|ganhar)|consigo (?:tirar|fazer)) ${ABOUT}${VALUE}(?: reais)? ${PERIOD}(?! (?:pra|para|d[aeo])\\b)`,
].map((pattern) => new RegExp(pattern));
// "Meu salário subiu para 5000", "tive um aumento para 5000". Sem o "para", o número é só a diferença.
const CHANGED = `(?:(?:o )?(?:meu )?salario .{0,20}?\\b(?:subiu|aumentou|passou|mudou|foi|caiu|baixou|diminuiu)|(?:tive|ganhei|recebi|consegui) (?:um |o )?aumento)\\b`;
const NEW_VALUE = new RegExp(`^${OPENING}${CHANGED}.{0,30}? (?:para|pra) ${ABOUT}(${VALUE})`);
const RAISE = new RegExp(`^${OPENING}(?:(?:tive|ganhei|recebi|consegui|me deram) (?:um |o )?aumento|(?:o )?(?:meu )?salario .{0,20}?\\b(?:subiu|aumentou))\\b`);

const WHEN = '(?:hoje|agora|ontem|na conta|(?:d|n)?es[st]e mes|do mes|finalmente)';
const ARRIVED = '(?:caiu|entrou|pingou|chegou|saiu)';
const REST = `(?: ${WHEN}| (?:de|no valor de|foi)| ${VALUE}(?: reais)?)*`;
const RECEIVED = [
  `^${OPENING}(?:recebi|${ARRIVED})(?: ${WHEN})? (?:o |a )?(?:meu |minha )?(?:salario|ordenado|pro ?labore|aposentadoria)${REST}$`,
  `^${OPENING}(?:recebi (?:o )?meu|${ARRIVED}(?: ${WHEN})? (?:o )?(?:meu )?) ?pagamento${REST}$`,
  `^${OPENING}(?:o |a )?(?:meu |minha )?(?:salario|pagamento|ordenado|aposentadoria) (?:ja )?${ARRIVED}${REST}$`,
  `^${OPENING}(?:recebi|${ARRIVED})(?: ${WHEN})? ${ABOUT}${VALUE}(?: reais)? d[eo] (?:meu )?(?:salario|pagamento|ordenado|aposentadoria)(?: ${WHEN})*$`,
].map((pattern) => new RegExp(pattern));
// "Minha mãe me deu 100" e "o João me pagou 50".
const GAVE_ME = '(?:[a-z]+ ){0,4}me (?:deu|deram|pagou|pagaram|mandou|mandaram|enviou|enviaram|transferiu|transferiram|devolveu|devolveram|depositou|depositaram)';
const BEFORE = `(?:${WHEN}|anteontem|(?:n?a )?semana passada|(?:n?o )?mes passado|(?:n?o )?dia \\d{1,2}(?:/\\d{1,2})?)`;
const EXTRA = [
  `^${OPENING}(?:recebi|ganhei|entrou|entraram|caiu|pingou|fui pag[oa](?: em)?|${GAVE_ME}|vendi .{1,40} (?:por|de))(?: ${WHEN})? (?:(?:um|uma) (?:pix|transferencia|deposito|bonus|extra|comissao) de )?${ABOUT}(${VALUE}|${MONEY_TEXT}(?= dia \\d))(?: (?:reais|contos?))?(?: ${BEFORE})?(?: (?!de desconto)(?:d[aeo]s?|com|n[oa]) .{1,40})?$`,
  `^${OPENING}(?:n?a semana passada|n?o mes passado|(?:semana|mes) passad[oa]|anteontem|ontem),? (?:eu )?(?:recebi|ganhei|entrou|caiu) ${ABOUT}(${VALUE})(?: (?:reais|contos?))?(?: (?!de desconto)(?:d[aeo]s?|com|n[oa]) .{1,40})?$`,
].map((pattern) => new RegExp(pattern));
// Dinheiro que vem de vez em quando e tem nome: "13º 3000", "minha comissão foi 500" e "800 de freela".
const WINDFALL = '(?:(?:13[oº°]?|decimo)(?: terceiro)?(?: salario)?|rendas? extras?|bonus|plr|ppr|comiss(?:ao|oes)|rescisao|restituicao|reembolso|cashback|freelas?|freelances?|bicos?|horas? extras?|abono(?: salarial)?|pis|fgts|heranca)';
const CAME = `(?:(?:recebi|ganhei|tive|entrou|entraram|caiu|pingou|chegou|saiu|veio|peguei|saquei|fiz)(?: ${WHEN})? )?`;
const OWNER = '(?:(?:o|a|os|as|um|uma|meu|minha|meus|minhas|do|da|de) )*';
const NAMED_EXTRA = [
  `^${OPENING}${CAME}${OWNER}${WINDFALL}(?: (?:d[aeo]s?|n[oa]|pel[oa]) (?:(?:o|a|meu|minha) )?[a-z][a-z ]{1,24}?)?[,:]?(?: (?:e|foi|deu|veio|caiu|entrou|saiu|de|no valor de))* ${ABOUT}(${VALUE})(?: (?:reais|contos?))?(?: ${WHEN})?$`,
  `^${OPENING}${CAME}${ABOUT}(${VALUE})(?: (?:reais|contos?))? (?:d[aeo]|com|em|n[oa]) ${OWNER}${WINDFALL}(?: ${WHEN})?$`,
  // "Receita de 500", "pix recebido 500" e só "entrada 500". A "entrada do carro 5000" e a "receita federal" são gastos.
  `^${OPENING}${OWNER}(?:(?:receitas?(?: extras?)?|recebimentos?|(?:pix|transferencia|deposito|pagamento|dinheiro|valor) recebid[oa])(?: d[aeo]s? [a-z][a-z ]{1,24}?)?|entradas?):?(?: (?:e|foi|deu|de|no valor de))* ${ABOUT}(${VALUE})(?: (?:reais|contos?))?(?: ${WHEN})?$`,
].map((pattern) => new RegExp(pattern));

// "Recebo 500 semana que vem" é um dinheiro que ainda vai chegar, não quanto a pessoa ganha por mês.
const LATER = `(?:(?:a partir d[eo] |para |pra )?(?:amanha|(?:n?a )?(?:semana que vem|proxima semana)|(?:n?o )?(?:(?:mes|ano) que vem|proximo (?:mes|ano)|(?:fim|final) do ano)|(?:em |no mes de )?(?:${MONTH_NAMES.map(normalizeText).join('|')})))`;
const WILL_GET = '(?:eu )?(?:recebo|ganho|(?:vou|vamos) (?:passar a |comecar a )?(?:receber|ganhar)|(?:vai|vao) (?:cair|entrar|pingar)|(?:o )?(?:meu )?(?:novo )?salario (?:novo )?(?:vai|sera|sobe|passa|aumenta)(?: (?:ser|subir|aumentar|passar|mudar|ir))?(?: para| pra| a ser)?)';
const COMING = [
  `^${OPENING}${LATER},? ${WILL_GET} ${ABOUT}(${VALUE})`,
  `^${OPENING}${WILL_GET} ${ABOUT}(${VALUE})(?: (?:reais|contos?))?(?: d[aeo]s? (?!mes\\b|ano\\b).{1,30}?)? ${LATER}\\b`,
  `^${OPENING}(?:vou|vamos) receber ${ABOUT}(${VALUE})(?: (?:reais|contos?))?(?: d[aeo]s? (?!(?:mes|ano|salario|desconto)\\b).{1,30})?$`,
].map((pattern) => new RegExp(pattern));
const ARRIVES_TODAY = new RegExp(`^${OPENING}recebo ${ABOUT}(${VALUE})(?: (?:reais|contos?))? hoje$`);

// Frases que já eram aceitas. Se falta o número, vale mostrar um exemplo.
const DIRECT = new RegExp(`^${OPENING}(?:(?:recebo|ganho)|(?:o |a )?(?:meu salario|minha renda)|renda mensal|(?:(?:tenho|faco|tiro) )?(?:uma )?renda extra(?= .*\\d))\\b`);
// Uma parte da renda não pode apagar o salário que a pessoa já contou.
const ONE_PART = new RegExp(`${VALUE}(?: reais)? (?:de|com) (?:alugue(?:l|is)|pensao|dividendos?|comissao|bicos?|freelas?|horas? extras?)\\b|\\brenda extra\\b`);
// "Recebo 800 dia 20 e 2200 dia 5": guardar só a primeira parte deixaria a renda pela metade.
const TWO_PARTS = new RegExp(`${MONEY_TEXT}(?: reais)? (?:no |todo )?dia \\d{1,2}\\b,?(?: e| mais)* (?:(?:recebo|ganho|outros|outra parte|mais) )*${MONEY_TEXT}(?: reais)? (?:no |todo )?dia \\d`);
const TOLD_AGAIN = /\b(?:nao|ainda|atras\w+|gast\w+|pag(?:o|uei|ar)|compr\w+|sobr\w+|falt\w+|dev\w+|quero|queria|acab\w+)\b/;

function findValue(command) {
  const withoutDay = command.replace(/\b(?:todo )?dia \d{1,3}\b/g, ' ');
  const match = withoutDay.match(new RegExp(`(?<![\\d.,/-])(${VALUE})`));

  return match ? { before: withoutDay.slice(0, match.index), value: parsePositiveMoney(match[1]) } : null;
}

function findDay(command) {
  const match = command.match(/\bdia (\d{1,3})\b/);

  if (match) {
    return { value: Number(match[1]) };
  }

  if (/\b(?:quinto|5[oº°]?) dia util\b/.test(command)) {
    return { note: `O quinto dia útil muda de mês para mês, então uso o dia ${FIFTH_WORKDAY}.`, value: FIFTH_WORKDAY };
  }

  return /\b(?:ultimo dia|(?:fim|final) do mes)\b/.test(command) ? { value: 30 } : null;
}

// A renda é guardada por mês. Diária e hora mudam demais para adivinhar.
function perMonth(command, value) {
  const several = command.match(/\b(\d|dois|duas|tres) salarios? de \D{0,12}?\d/);

  if (/\bsalarios? minimos?\b|\b(?:por|ao) dia\b|\b(?:por|a) (?:hora|diaria)\b|\bpor (?:plantao|corrida|aula|evento)\b/.test(command)) {
    return null;
  }

  if (several) {
    return { value: value * ({ dois: 2, duas: 2, tres: 3 }[several[1]] || Number(several[1])) };
  }

  if (/\b(?:por|toda|cada) quinzena\b|\bquinzena(?:l|is)\b|\ba cada 15 dias\b/.test(command)) {
    return { note: 'Contei duas quinzenas por mês.', value: value * 2 };
  }

  if (/\b(?:por|toda|cada) semana\b|\bsemana(?:l|is)\b/.test(command)) {
    return { note: 'Contei quatro semanas por mês.', value: value * 4 };
  }

  return /\b(?:por|ao) ano\b|\banua(?:l|is)\b/.test(command) ? { note: 'Dividi o valor do ano por 12.', value: Math.round(value * 100 / 12) / 100 } : { value };
}

function build({ day, note, value }, received) {
  return {
    ...(day ? { day: day.value } : {}),
    notes: [note, day?.note].filter(Boolean),
    ...(received ? { received: true } : {}),
    ...(value ? { value } : {}),
  };
}

function valueIn(command, patterns) {
  const found = patterns.map((pattern) => command.match(pattern)).find(Boolean);

  return found ? parsePositiveMoney(found[1]) : null;
}

// Entende quando a pessoa conta quanto e quando recebe. Devolve null se a frase fala de outra coisa,
// { ask } quando falta um dado, { extra } para dinheiro que não é o salário e { coming } para o que ainda vai cair.
// `named` diz que o dinheiro extra tem nome, como 13º.
function parseIncome(text) {
  const said = normalizedCommand(text);
  const noted = said.replace(NOTED, '');

  if (noted !== said && !TOLD.test(said)) {
    return parseIncome(noted);
  }

  const command = said.replace(TOLD_DAY, 'meu salario cai dia $1').replace(TOLD, '');
  const changed = valueIn(command, [NEW_VALUE]);
  const coming = valueIn(command, COMING);

  if (coming) {
    return { coming };
  }

  if (changed) {
    return build({ value: changed });
  }

  if (RAISE.test(command)) {
    return { ask: ASK_RAISE };
  }

  const named = valueIn(command, NAMED_EXTRA);

  if (named) {
    return { extra: named, named: true };
  }

  const today = valueIn(command, [ARRIVES_TODAY]);

  if (today) {
    return { extra: today };
  }

  const received = RECEIVED.some((pattern) => pattern.test(command));
  const direct = command !== said || DIRECT.test(command);

  if (!received && !direct && !INCOME.some((pattern) => pattern.test(command))) {
    const extra = valueIn(command, EXTRA);

    return extra ? { extra } : null;
  }

  const found = findValue(command);
  const day = findDay(command);

  // "Meu salário ainda não caiu" e "meu salário acabou, gastei 500" não dizem quanto a pessoa ganha.
  if (direct && TOLD_AGAIN.test(found ? found.before : command)) {
    return null;
  }

  if (!found && /\bsalarios? minimos?\b/.test(command)) {
    return { ask: ASK_MONTHLY };
  }

  if (!found?.value) {
    const isAsked = TOLD.test(said);

    return received || day ? build({ day }, received) : { ask: isAsked ? `Quanto você recebe por mês? ${ONLY_VALUE}` : `Não consegui identificar a renda ou o dia de recebimento. Exemplo: ${EXAMPLE.replace(/\*/g, '')}` };
  }

  if (TWO_PARTS.test(command) || (ONE_PART.test(command) && !/\bsalario\b/.test(command))) {
    return { ask: ASK_TOTAL };
  }

  const monthly = perMonth(command, found.value);

  return monthly ? build({ day, ...monthly }, received) : { ask: ASK_MONTHLY };
}

module.exports = { parseIncome };
