'use strict';

const { MONEY_TEXT, normalizedCommand, parsePositiveMoney, plainValue, toCents } = require('./finance-utils');

const MAX_LENGTH = 120;

// ─── PALAVRAS DE QUEM CORRIGE ─────────────────────────────
// Sozinhas com um valor, corrigem. Com um nome, "opa, mercado 60" é um gasto novo.
const OOPS = '(?:ops+|opa|epa|eita|ih+|xi+|vish|putz|poxa|desculp[ae]|perdao|foi mal|mal ai|alias|nao)';
// Estas só servem para corrigir.
const MISTAKE = `(?:${[
  'errei(?: (?:o|no|esse) valor| (?:a conta|aqui|isso))?', 'me (?:enganei|confundi|equivoquei)(?: (?:no|com o) valor)?', 'na (?:verdade|realidade|real)',
  'correcao', 'retificando', '(?:quis|quer|queria|quero) dizer', 'digo',
  '(?:anotei|coloquei|digitei|escrevi|falei|lancei|mandei) (?:o valor |isso )?errado', '(?:(?:o|esse) )?valor (?:(?:esta|ta|estava|foi|saiu) )?errado', '(?:isso )?(?:esta|ta) errado',
].join('|')})`;
const WRONG = `(?:${MISTAKE}|corrig\\w+(?: (?:o )?valor)?|corrija(?: (?:o )?valor)?|(?:(?:o|esse) )?(?:valor )?(?:certo|correto))`;
const BREAK = '(?:[\\s,:;.!…-]+)';
const SAYS = `(?:(?:${OOPS}|${WRONG}|(?:(?:o|esse) )?valor)${BREAK})`;
const WAS = '(?:(?:e|eh|era|foi|foram|sao|eram|deu|deram|custou|custaram|ficou|saiu|esta|ta|estava)(?: (?:por|em|de))?|(?:e|era|foi) (?:para|pra) (?:ser|ter sido)|dev(?:ia|eria) ser|tinha que ser)';
const SPENT = '(?:gastei|paguei)';
const ABOUT = '(?:(?:de|so|apenas|uns) )?';
const VALUE = `(${MONEY_TEXT})(?: reais| conto| contos)?`;
const NOT_THAT = `,?${BREAK}(?:e |mas )?nao (?:(?:e|era|foi|foram|eram|sao|os?) )?(?:de )?(?:${MONEY_TEXT})(?: reais)?`;
const AT_LAST = `,?${BREAK}(?:na (?:verdade|realidade|real)|errei|desculpa|foi mal|viu|ta|ok)`;
const NAME = '(\\p{L}[^\\d,;:]{1,40}?)';
const ARTICLE = '(?:(?:[oa]s?|ess[ea]|aquel[ea]|meus?|minhas?|n[oa]|d[oa]) )?';

const pattern = (source) => new RegExp(`^${source}$`, 'iu');
const FIXES = [
  // "Errei, foi 60", "o valor certo é 60" e "opa, 60, não 50".
  pattern(`${SAYS}+(?:${WAS} )?${ABOUT}${VALUE}(?:${NOT_THAT}|${AT_LAST})?`),
  pattern(`${SAYS}*${WRONG}${BREAK}(?:eu )?${SPENT} ${ABOUT}${VALUE}`),
  // "Foi 60, não 50", "60 e não 50" e "foi 60 na verdade".
  pattern(`(?:${WAS} )?${ABOUT}${VALUE}(?:${NOT_THAT}|${AT_LAST})`),
];
// "Não foi 50, foi 60" diz também qual valor estava errado. "Não gastei 30 no uber, foi 20", de qual gasto.
const NOT_FIRST = pattern(`${SAYS}*nao (?:(?:${WAS}|${SPENT}) )?${ABOUT}(?<wrong>${MONEY_TEXT})(?: reais)?(?: (?:com|em|n[oa]s?|d[aeo]s?|[oa]s?) (?:[oa]s? )?(?<name>\\p{L}[^\\d,;:.]{1,40}?))?` +
  `(?:,|;|\\.| e sim| mas(?: sim)?| e)*${BREAK}(?:(?:${WAS}|${SPENT}) )?${ABOUT}(?<value>${MONEY_TEXT})(?: reais)?`);
const BARE = pattern(`${WAS} ${ABOUT}${VALUE}`);
const NAMED = [
  // "Correção: mercado 60" e "errei, o mercado foi 60".
  pattern(`${SAYS}*${WRONG}${BREAK}(?:que )?${ARTICLE}${NAME} (?:${WAS} )?${ABOUT}${VALUE}(?:${NOT_THAT})?`),
  // "Na verdade gastei 60 no mercado". O nome vem depois.
  pattern(`${SAYS}*${WRONG}${BREAK}(?:(?:eu )?${SPENT}|${WAS}) ${ABOUT}(?<value>${MONEY_TEXT})(?: reais)? (?:com|em|n[oa]s?|d[aeo]s?|[oa]s?) (?:[oa]s? )?(?<name>\\p{L}[^\\d,;:]{1,40})`),
  // "O mercado foi 60, não 50" e "o valor do mercado foi 60".
  pattern(`${SAYS}*${ARTICLE}${NAME} (?:${WAS} )?${ABOUT}${VALUE}${NOT_THAT}`),
  pattern(`(?:o )?valor (?:certo |correto )?d[aeo]s? ${NAME} ${WAS} ${ABOUT}${VALUE}(?:${NOT_THAT})?`),
];
// "Na verdade recebo 3000" conta outra coisa: não há gasto chamado "recebo".
const NOT_A_NAME = new RegExp(`^(?:${WAS}|${SPENT}|${WRONG}|${OOPS}|valor|que|nao|de|do|da|por|em|para|pra|pro|com|eu|voce|el[ea]|nos|a gente|agora|dia|data|vencimento|prazo|fechamento|nome|` +
  'gasto(?! (?:fixo |com |d[eo] |n[oa] )?\\p{L})|(?:compr|gast|ganh|guard|junt|pag|poup|rend|cust)(?:ei|ou|ar|ava)|(?:compr|ganh|guard|junt|pag|poup)o|receb(?:o|i|er)|tenho|tinha|tem|vou|vai|quer(?:o|ia)|preciso|posso|' +
  'devo|estou|esta|fui|sobr(?:a|ou)|falt(?:a|ou))(?: |$)| (?:para|pra|pro|de|por|em)$', 'iu');

const clean = (text) => normalizedCommand(text).replace(/\br\$ ?/g, '').replace(/[.,;]+$/, '');
// Uma pergunta, um texto longo ou uma tag de 6 números não corrigem valor nenhum.
const isReadable = (value) => String(value || '').length <= MAX_LENGTH && !/\n|\?\s*$|(?<![\d.,])\d{6}(?![\d.,])/.test(String(value || '').trim());

// O valor certo do que já foi anotado: "errei, foi 60", "não foi 50, foi 60" e "correção: mercado 60".
function readValueFix(text) {
  const { groups: replaced } = text.match(NOT_FIRST) || {};

  if (replaced) {
    return { isBare: false, kind: 'correcao', name: replaced.name || '', value: parsePositiveMoney(replaced.value), wrong: parsePositiveMoney(replaced.wrong) };
  }

  const fixed = FIXES.map((item) => text.match(item)).find(Boolean) || null;
  const bare = fixed ? null : text.match(BARE);
  const [, name = '', said] = (!fixed && !bare && NAMED.map((item) => text.match(item)).map((match) => match && [match[0], ...(match.groups?.name ? [match.groups.name, match.groups.value] : match.slice(1))])
    .find((match) => match && !NOT_A_NAME.test(match[1]))) || [];
  const amount = parsePositiveMoney((fixed || bare)?.[1] || said);

  return amount ? { isBare: Boolean(bare), kind: 'correcao', name: name.trim(), value: amount, wrong: null } : null;
}

// ─── MUDAR PELO NOME ──────────────────────────────────────
const CHANGE = '(?:alter(?:ar|a|e)|mud(?:ar|a|e)|troc(?:ar|a)|troque|ajust(?:ar|a|e)|atualiz(?:ar|a|e)|edit(?:ar|a|e)|corrig(?:ir|e)|corrija|modific(?:ar|a)|modifique|' +
  'aument(?:ar|a|e)|diminu(?:ir|i|a)|reduz(?:ir|a)?|subir|baix(?:ar|a|e)|pass(?:ar|a|e))';
const WANT = '(?:(?:eu )?(?:quero|queria|pode|preciso|vou|da para) )?';
const EACH_MONTH = '(?: (?:por|ao|todo|cada|no) mes| mensa(?:l|is))?';
const ASKED = new RegExp(`^${SAYS}*${WANT}${CHANGE} (?:(?:(?:o|esse) )?valor (?:d[aeo]s? )?)?(?:${ARTICLE}(?<name>\\p{L}[^\\d,;:]{1,40}?) )?(?:(?:de )?(?<wrong>${MONEY_TEXT})(?: reais)? )?(?:para|pra) (?<value>${MONEY_TEXT})(?: reais)?${EACH_MONTH}$`, 'iu');
// "O aluguel subiu para 950" e "a netflix agora custa 55" falam da conta, não de um gasto.
const NEW_PRICE = '(?:e|eh|sao|esta|ta|ficou|custa|vai ser|vem|passou a ser)(?: de)?';
const NOW = new RegExp(`^(?:${[
  `${ARTICLE}${NAME} (?:(?:subiu|aumentou|caiu|baixou|diminuiu|passou|mudou|foi|reajustou)(?: de (?:${MONEY_TEXT})(?: reais)?)? (?:para|pra)|(?:agora|a partir de agora) ${NEW_PRICE}) ${VALUE}`,
  `(?:agora|a partir de agora) ${ARTICLE}${NAME.replace('(', '(?<name>')} ${NEW_PRICE} (?<value>${MONEY_TEXT})(?: reais)?`,
].join('|')})${EACH_MONTH}$`, 'iu');
// "O aluguel é 950" conta quanto a conta custa.
const THIS_MONTH = '(?:(?:d?esse|d?este|n?esse|n?este) mes )?';
const IS = new RegExp(`^${ARTICLE}${NAME} ${THIS_MONTH}(?:e|eh|sao|vai ser|esta|ta|custa)(?: (?:em|de|por))? ${VALUE}${EACH_MONTH}$`, 'iu');
// "O boleto veio 350" é o valor da conta que chegou. "O mercado foi 60" pode ser o valor certo do que já
// foi anotado, ou outra compra.
const [CAME, WAS_SPENT] = ['veio|vem|chegou|vai vir|ficou|deu', 'foi|custou|saiu']
  .map((verbs) => new RegExp(`^(?:${SAYS})?${ARTICLE}${NAME} ${THIS_MONTH}(?:${verbs})(?: (?:em|de|por|com))? ${VALUE}$`, 'iu'));
const ARRIVED = new RegExp(`^(?:chegou|veio) (?:[oa]|meu|minha) ${NAME}(?: (?:em|de|por|no valor de|deu))? ${VALUE}$`, 'iu');
// "Opa, mercado 60", logo depois de "mercado 50".
const SAID_AGAIN = new RegExp(`^(?:${OOPS}${BREAK})+${ARTICLE}${NAME} ${VALUE}$`, 'iu');
const SPENT_ON = new RegExp(`^(?:${SAYS})?(?:foi|foram|deu|ficou|custou|saiu)(?: por)? ${ABOUT}(?<value>${MONEY_TEXT})(?: reais)? (?:(?:com|em|n[oa]s?|d[aeo]s?) )?(?:[oa]s? )?(?<name>\\p{L}[^\\d,;:]{1,40})$`, 'iu');

// "Alterar o aluguel para 950", "a netflix subiu para 55" e "o boleto veio 350".
function readNamedChange(text) {
  const [kind, match] = [['pedido', ASKED], ['agora', NOW], ['conta', IS], ['veio', CAME], ['veio', ARRIVED], ['foi', WAS_SPENT], ['foi', SPENT_ON], ['foi', SAID_AGAIN]].map(([how, item]) => [how, text.match(item)]).find(([, found]) => found) || [];
  const said = match?.groups?.value ? match.groups : { name: match?.[1], value: match?.[2] };
  const name = (said.name || '').trim();

  return match && !NOT_A_NAME.test(name)
    ? { isBare: false, kind, name, value: parsePositiveMoney(said.value), wrong: said.wrong ? parsePositiveMoney(said.wrong) : null } : null;
}

// O novo valor de algo que o bot já conhece, dito de qualquer jeito. Sem `name`, é o que acabou de ser
// anotado. `wrong` é o valor que estava errado, e `isBare` marca a frase solta, como "foi 60", que também
// pode responder a uma pergunta. `kind` diz como a pessoa falou: 'correcao' ("errei, foi 60"), 'pedido'
// ("mudar para 60"), 'agora' ("subiu para 60"), 'conta' ("é 60"), 'veio' ("veio 60") ou 'foi' ("foi 60").
function readChange(value) {
  const text = isReadable(value) ? clean(value) : '';

  return readValueFix(text) || readNamedChange(text);
}

// ─── "ERREI", SEM DIZER O QUÊ ─────────────────────────────
const UNSAID = pattern(`(?:${OOPS}${BREAK})*(?:${[
  'errei(?: (?:o|no|esse) valor| (?:a conta|aqui|isso))?', 'me (?:enganei|confundi|equivoquei)(?: (?:no|com o) valor)?',
  '(?:coloquei|digitei|escrevi|falei|mandei) (?:o valor |isso )?errado', '(?:(?:o|esse) )?valor (?:(?:esta|ta|estava|foi|saiu) )?errado',
  `nao (?:e|era|foi) (?:isso|(?:bem )?(?:esse|este) (?:o )?valor|bem isso|(?:de )?(?:${MONEY_TEXT})(?: reais)?)`, `nao (?:eram|foram|sao|${SPENT}) (?:${MONEY_TEXT})(?: reais)?(?: hoje| ontem)?`,
].join('|')})(?: nao)?`);

// "Errei" e "não foi 50": falta contar o que mudou.
const saysItIsWrong = (text) => UNSAID.test(clean(text));

const THIS = '(?:isso|isto|ess[ea](?: (?:gasto|compra|valor|conta))?|nada disso|o ultimo|a ultima)';
const NOTE_IT = '(?:anot|cadastr|consider|coloc|cont|lanc|marc|registr|salv)\\w*';
const NEVER_MIND = pattern(`(?:${OOPS}${BREAK})*(?:${[
  `nao (?:gastei|comprei|paguei|fiz|usei|e meu|foi meu)(?: (?:com|em))? ${THIS}`, `nao (?:era|e) (?:para|pra) (?:ter )?${NOTE_IT}(?: ${THIS})?`,
  `nao (?:precisa(?:va)?|quero|queria) ${NOTE_IT}(?: ${THIS})?`, `nao ${NOTE_IT} ${THIS}`, `(?:ignor|desconsider)(?:a|ar|e)(?: ${THIS})?`,
  '(?:isso )?(?:foi|era) (?:sem querer|(?:por |um )?engano|(?:so )?(?:um )?teste|(?:so )?brincadeira)',
].join('|')})`);

// "Ignora isso" e "era só um teste" pedem para tirar o que acabou de ser anotado.
const saysNeverMind = (text) => NEVER_MIND.test(clean(text));

// ─── CONTAR DE NOVO ───────────────────────────────────────
const RETOLD = new RegExp(`^(?:${SAYS})*${MISTAKE}${BREAK}(?=\\S)`, 'iu');
// "Guardei 350" e "tenho 2500" só trazem o valor novo do que já foi contado.
const RETOLD_AMOUNTS = [
  ['economias', pattern(`(?:eu )?(?:guardei|juntei|poupei|separei|economizei) ${ABOUT}${VALUE}`)],
  ['saldoInformado', pattern(`(?:eu )?(?:tenho|(?:es)?tou com) ${ABOUT}${VALUE}`)],
];
const WHEN = '(?:hoje|ontem|anteontem|(?:n[oa] )?(?:dia \\d|semana passada|mes passado|segunda|terca|quarta|quinta|sexta|sabado|domingo).*)';
const PLACE = '(?:n[oa]s?|com|em|pel[oa]|via) .{2,30}';
const FIELD = '(?:nome|data|dia|cartao|loja|lugar|mes)';
// O dia, o cartão, o lugar e o nome: "foi ontem", "foi no nubank" e "não era mercado, era farmácia".
const DETAILS = [
  pattern(`(?:${SAYS})*(?:(?:isso|ess[ea](?: (?:gasto|compra))?) )?(?:e|era|foi) (?:${WHEN}|${PLACE})`),
  pattern(`(?:${SAYS})*nao (?:e|era|foi) (?:n[oa] |com |[oa] )?\\p{L}.{1,30}?,? (?:e|era|foi) .{2,30}`),
  pattern(`(?:${SAYS})*(?:errei (?:[oa] )?${FIELD}|(?:[oa] )?${FIELD}(?: (?:certo|correto))? (?:e|era|esta|ta|foi) .{2,30})`),
  pattern(`(?:${SAYS})*${MISTAKE}${BREAK}(?:${WAS}|${WHEN}|${PLACE})(?: .+)?`),
];

// A frase inteira que vem depois de "na verdade" ou de "errei", como a pessoa escreveu.
function readRetold(value) {
  const text = String(value || '').trim().normalize('NFC');
  const [opening] = text.replace(/\p{L}/gu, (letter) => letter.normalize('NFD')[0]).match(RETOLD) || [];

  return opening ? text.slice(opening.length) : null;
}

function retoldAmount(value) {
  const [node, match] = RETOLD_AMOUNTS.map(([key, item]) => [key, clean(value).match(item)]).find(([, found]) => found) || [];

  return match ? { node, value: parsePositiveMoney(match[1]) } : null;
}

const changesDetail = (text) => DETAILS.some((item) => item.test(clean(text)));

// ─── O QUE NÃO ACONTECEU ──────────────────────────────────
const NOT_SPENT = /^(?:(?:mas|e|eu|entao|hoje|ops|opa|na verdade|acho que|ainda)[, ]+)*(?:nao|nunca) (?:(?:cheguei a|cheguei|tinha|tenho) )?(gastei|gasto|paguei|pago|comprei|quitei|gastar|pagar|comprar)\b ?(?:(?:ainda|nada|nem) )*(.*)$/u;
const NOTHING = /^(?:mas |e |eu |hoje |ainda )*(?:nao|nunca) (?:(?:gastei|comprei|paguei|teve gasto|tive gastos?) (?:nada|dinheiro|nenhum real|um centavo)(?: .{0,25})?|(?:gastei|comprei)(?: (?:hoje|ontem|ainda))?)$/;
const WITHOUT_DATE = /(?:^|[, ]+)(?:hoje|ontem|ainda|nao|mais|esse mes|este mes|agora)$/;

const VAGUE = /^(?:muito|pouco|tanto|tudo|isso|demais|quase|so|que|como|com|em|bem|mal|mais|menos|toa|nada)(?: |$)/;

// "Não paguei a luz" e "não gastei 50 no mercado": o que não aconteceu, e o valor quando ele foi dito.
// "Não paguei ainda" volta sem nome.
function readNotSpent(value) {
  const text = clean(value);
  const [, verb, said = ''] = (!/\?\s*$/.test(String(value).trim()) && text.match(NOT_SPENT)) || [];

  if (!verb) {
    return null;
  }

  if (NOTHING.test(text)) {
    return { isBill: false, name: '', nothing: true, value: null };
  }

  let rest = said;

  while (WITHOUT_DATE.test(rest)) {
    rest = rest.replace(WITHOUT_DATE, '');
  }

  const amount = rest.match(new RegExp(`(?:^|\\s)(?:de )?(${MONEY_TEXT})(?: reais)?(?=\\s|$)`, 'i'));
  const name = rest.replace(amount?.[0] || '', ' ').replace(/\s+/g, ' ').trim().replace(/^(?:(?:com|em|n[oa]s?|d[eoa]s?|[oa]s?|uma?|meu|minha) )+/, '').trim();

  return !/\d/.test(name) && !VAGUE.test(name) && name.split(' ').length <= 5
    ? { isBill: /^(?:pag|quit)/.test(verb), name, nothing: false, value: amount ? parsePositiveMoney(amount[1]) : null }
    : null;
}

// ─── A MESMA FRASE COM OUTRO VALOR ────────────────────────
// Datas, parcelas, prazos e tags não são dinheiro.
const NOT_MONEY = /\bdia \d{1,2}(?:\/\d{1,2})?(?:\/\d{2,4})?|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\b(?:em|at[eé]|desde|de) (?:19|20)\d{2}(?!\d|[.,]\d)|\b\d{1,3} ?(?:x|vezes|parcelas?|dias?(?! \d)|semanas?|m[eê]s(?:es)?|anos?|horas?|%|por cento)(?!\p{L})|\b\d{6}\b/giu;

function amountsIn(text) {
  const masked = String(text || '').replace(NOT_MONEY, (part) => ' '.repeat(part.length));

  return [...masked.matchAll(new RegExp(`(?<![\\d/])${MONEY_TEXT}(?![\\d/%])`, 'gi'))].filter(([amount]) => parsePositiveMoney(amount));
}

// "Posso comprar um tênis de 300?" com 350. Com mais de um valor na frase, só dá para saber qual mudou
// quando a pessoa disse o que estava errado.
function withAmount(text, value, wrong = null) {
  const amounts = amountsIn(text).filter(([amount]) => !wrong || toCents(parsePositiveMoney(amount)) === toCents(wrong));

  if (amounts.length !== 1) {
    return null;
  }

  const [{ 0: old, index }] = amounts;

  return `${text.slice(0, index)}${plainValue(value)}${text.slice(index + old.length)}`;
}

const saysAmount = (text) => amountsIn(text).length > 0;

module.exports = { changesDetail, readChange, readNotSpent, readRetold, retoldAmount, saysAmount, saysItIsWrong, saysNeverMind, withAmount };
