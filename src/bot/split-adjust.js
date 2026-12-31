'use strict';

const { foldText } = require('../ai/privacy');
const { MONTH } = require('./date-text');
const { formatCents, formatDateBr, fromCents, joinNames, plainValue } = require('./finance-utils');
const { findFriendMentions, normalizeNickname } = require('./friend-matcher');
const { INVITE } = require('./missing-piece');
const { takeWhen } = require('./relative-date');
const {
  ALL_FRIENDS, MAX_INSTALLMENTS, NOT_A_NAME, NOT_A_PERSON, PEOPLE_LIST, SPEAKER, STOP_WORDS, computeShares, eachShare, findWords, personReferences,
  readPhrase, readingDoubt, saidSum, savedOwn, savedPerson, statedRule, wordPattern, wordsOf,
} = require('./split-parser');

// A prévia da divisão está na tela e a pessoa responde com uma correção, do jeito dela: "foi no pix", "tira o Pedro", "o João
// paga 80". Aqui a mensagem vira mudanças no rascunho, e as partes são refeitas pela regra que cada pessoa tinha.
// Uma palavra que não faça parte de uma correção devolve a mensagem para o resto do bot: "gastei 30 no uber" é outro assunto.

// Acima disso a mensagem é um texto colado, não uma correção.
const MAX_WORDS = 40;
const MAX_LENGTH = 400;
const MAX_NAME = 60;
// Um número pequeno sozinho costuma ser a opção de um menu, e não o valor da conta.
const MENU_CENTS = 1000;
const METHODS = { debito: 'débito', pix: 'Pix' };

// O lugar do que a pessoa escreveu em um exemplo que completa o pedido dela: "tira o Pedro" vira "tira o Pedro e divide igual".
const ASKED = '{pedido}';

// Uma correção que a pessoa pediu e não dá para fazer. `examples` são mensagens que podem resolver, e `about` diz se o problema é
// alguém que não está na divisão ("ausente") ou que já está ("repetido").
class Refusal extends Error {
  constructor(message, { about = null, examples = [] } = {}) {
    super(message);
    Object.assign(this, { about, examples });
  }
}

function refuse(message, options) {
  throw new Refusal(message, options);
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plainCents = (cents) => plainValue(fromCents(cents));
const isIn = (people, friend) => people.some(({ tag }) => tag === friend.tag);
const namesOf = (people) => joinNames(people.map(({ apelido }) => apelido));

// ---- O nome, a data e o que estava errado ----

const CHANGE = '(?:muda|mude|mudar|troca|troque|trocar|altera|altere|alterar|corrige|corrija|corrigir|ajusta|ajuste|ajustar|passa|passe|passar)';
const PAID_WITH = 'pix|d[eé]bito|cr[eé]dito|cart[aã]o';
// "O nome é Jantar", "muda a descrição para Jantar", "nome: Jantar" e "chama de Jantar". "Meu nome é Ana" e "me chama de Ana" são outra
// conversa.
const NAME_LEAD = new RegExp([
  `(?<!\\p{L})(?<!(?:meu|seu|teu|em)\\s)(?:(?:${CHANGE}|coloca|coloque|bota|p[oõ]e|deixa)\\s+)?(?:[oa]\\s+)?(?:nome|descri[cç][aã]o|t[ií]tulo)`,
  '(?:\\s+(?:cert[oa]|corret[oa]|disso|(?:d[oa]|dess[ea])\\s+(?:conta|compra|divis[aã]o|gasto)))?',
  '(?:\\s*[:=]|\\s+(?:[eé]|eh|foi|era|fica|vai\\s+ser|para|pra|como|de)(?!\\p{L})\\s*:?)',
  '|(?<!\\p{L})(?<!(?:me|te)\\s)(?:chama|chame|chamar|renomeia|renomeie|renomear)(?:\\s+(?:isso|[oa]|ess[ea]|conta|compra|divis[aã]o|gasto))*\\s+(?:de|para|pra|como)(?!\\p{L})',
].join(''), 'iu');
// O nome vai até a vírgula, o ponto ou outra correção: "o nome é Jantar e foi no pix".
const NAME_ENDS = new RegExp([
  '\\s*(?:[,;\\n]|[.!?](?=\\s|$))',
  `\\s(?:(?:e|mas)\\s+)?(?:(?:foi|passei|paguei)\\s+)?(?:n[oa]|em|via)\\s+(?:${PAID_WITH}|\\d{1,2}\\s*(?:x|vezes|parcelas))(?!\\p{L})`,
  '\\s(?:e|mas)\\s+(?:foi|deu|tira|coloca|bota|inclui|adiciona|divide|eu|n[aã]o|o\\s+total|(?:a|minha)\\s+parte|(?:[oa]\\s+)?\\p{L}+\\s+(?:paga|fica\\s+com|deve|n[aã]o|tamb[eé]m))(?!\\p{L})',
].join('|'), 'iu');

const asTitle = (name) => `${name[0].toUpperCase()}${name.slice(1)}`;

function takeName(text) {
  const lead = text.match(NAME_LEAD);

  if (!lead) {
    return { name: null, rest: text };
  }

  const after = text.slice(lead.index + lead[0].length).trim();
  const [quoted, inside] = after.match(/^["“'‘]+([^"”'’]+)["”'’]+/) || [];
  const end = after.search(NAME_ENDS);
  const said = quoted || (end < 0 ? after : after.slice(0, end));
  const name = (inside || said).replace(/\s+/g, ' ').trim();

  if (!/\p{L}/u.test(name)) {
    refuse(ASK.nome);
  }

  if (name.length > MAX_NAME) {
    refuse(`Esse nome é comprido demais. Envie um com até ${MAX_NAME} letras, como *o nome é Jantar*.`);
  }

  return { name: asTitle(name), rest: `${text.slice(0, lead.index)}, ${after.slice(said.length)}` };
}

// "O total tá errado, é 190" diz o mesmo que "o total é 190".
const WAS_WRONG = /\s+(?:t[aá]|est[aá]|ficou|saiu|veio)\s+errad[oa]\s*[,.;:]?\s*(?=\p{L}|\d)/giu;
const CLAUSE_BREAK = /\s*(?:[;!\n]+|[,.](?!\d))\s*|\s+(?:e|mas)\s+(?=n[aã]o\s)|\s+(?=(?:em\s+vez|ao\s+inv[eé]s|no\s+lugar)\s+d[eo]\s+(?:r\$\s*)?\d)/iu;
// "Não foi 180", "não no pix", "não é o Pedro": o que vem depois é o que estava errado. "O Pedro não participou" é outra coisa.
const DENIAL = new RegExp([
  `^(?:(?:ah|opa|ops|mas|e)\\s+)*n[aã]o\\s+(?:(?:foi|foram|[eé]|eh|era|eram|s[aã]o)\\s+(?!parcelad)|(?=(?:(?:com|n[oa]|em|por|[oa]s?|${PAID_WITH}|ontem|hoje)(?!\\p{L})|r\\$|\\d)))`,
  '|^(?:em\\s+vez|ao\\s+inv[eé]s|no\\s+lugar)\\s+d[eo]\\s+',
].join(''), 'iu');
const SAID_AGAIN = /\s+(?:(?:mas|e)\s+)?(?:sim\s+)?(?=(?:foi|foram|é|eh|era)\s)/iu;
const OTHER_WAY = '(?:dinheiro(?: vivo)?|especie|boleto|cheque|ted|doc|transferencia|vr|va|vale(?: (?:refeicao|alimentacao))?|ticket)';
const PAID_BY = new RegExp(`^(?:pix|debito|credito|cartao|${OTHER_WAY})$`);
const SWAP = new RegExp(`(?<!\\p{L})${CHANGE}\\s+(?:de\\s+|d?[oa]\\s+)?(?<from>(?:(?!\\s(?:pel[oa]|por|para|pra|pro)\\s).)+)\\s+(?:pel[oa]|por|para|pra|pro)\\s+(?<to>.+)$`, 'iu');

// Pagamento, parcelas ou valor: "troca o pix pelo débito" é o mesmo que "não foi no pix, foi no débito".
function factOf(text, cards) {
  const plain = foldText(text).replace(/^(?:cartao|n?[oa]) /, '').replace(/[.!]+$/, '').trim();

  if (PAID_BY.test(plain) || cards.some(({ apelido }) => normalizeNickname(apelido) === normalizeNickname(plain))) {
    return 'pagamento';
  }

  return /^\d{1,2} ?(?:x|vezes|parcelas)$/.test(plain) ? 'parcelas' : /^(?:r\$ ?)?\d[\d.,]*(?: reais)?$/.test(plain) ? 'valor' : null;
}

// Separa o que a pessoa disse que estava errado do que ela disse que é o certo.
function takeDenials(text, cards) {
  const { from, to } = text.match(SWAP)?.groups || {};
  const fact = from && factOf(from, cards);

  if (fact && fact === factOf(to, cards)) {
    return { denied: [from], rest: text.replace(SWAP, () => ` foi ${fact === 'pagamento' ? 'no ' : ''}${to}`) };
  }

  const denied = [];
  const clauses = text.split(CLAUSE_BREAK).filter(Boolean);
  const said = clauses.flatMap((clause) => {
    const [lead] = clause.match(DENIAL) || [];

    if (!lead) {
      return /^n[aã]o$/iu.test(clause) ? [] : [clause];
    }

    const [wrong, ...right] = clause.slice(lead.length).split(SAID_AGAIN);

    denied.push(wrong);

    return right.length ? [right.join(' ')] : [];
  });

  return { denied, rest: said.length === clauses.length ? text : said.join(', ') };
}

const PAST = /\b(?:foi|era|fui|fomos|comprei|compramos|paguei|pagamos|gastei|gastamos|passei|dividi|dividimos|almocei|almocamos|jantei|jantamos)\b/;
const PLAN = /\b(?:vou|vai|vamos|vao|a pagar)\b/;
const WEEKDAY = /\b(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)\b(?!(?:-feira| feira)? passad)/;
const EVERY_MONTH = /\b(?:tod[oa]s?(?: os)?|cada) (?:mes|meses|dia)\b/;
// "Só esse mês" fala da repetição, e "a quinta parte", de uma fração. O calendário leria os dois como uma data.
const NOT_A_DAY = /\b(?:(?:n?[ed]ss[ea]|n?[ed]st[ea]) (?:mes|vez)|(?:terca|quinta) parte)\b/;
// O calendário só lê "dia 12 de agosto". Em "foi 12 de agosto", e em "muda a data pra ontem", falta ou sobra uma palavra.
const DAY_AND_MONTH = new RegExp(`(?<=^|\\s)(?<!\\bdia\\s)(?=\\d{1,2}\\s+de\\s+${MONTH}(?!\\p{L}))`, 'giu');
const TO_A_DAY = /(?<!\p{L})(?:para|pra|pro)\s+(?:[oa]\s+)?(?=(?:dia\s+\d|\d{1,2}\/\d|anteontem|ontem|hoje))/giu;
const dayAndMonth = (iso) => formatDateBr(iso).slice(0, 5);

function takeDay(text, { draft, todayIso }) {
  const plain = foldText(text);
  const isOther = !todayIso || EVERY_MONTH.test(plain) || NOT_A_DAY.test(plain);
  const when = isOther ? {} : takeWhen(text.replace(DAY_AND_MONTH, 'dia ').replace(TO_A_DAY, ''), todayIso);

  // "Vence dia 10" fala de um vencimento, e "no mês" não diz o dia.
  if ((!when.date && !when.due) || when.isDue || (when.date === todayIso && !when.hasDay)) {
    return { date: null, rest: text };
  }

  // "Amanhã", "vou pagar dia 28" e "ok, na segunda" são planos, e não o dia de uma compra.
  if (!PAST.test(plain) && (!when.date || (when.ahead && PLAN.test(plain)) || (when.rest && WEEKDAY.test(plain)))) {
    return { date: null, isPlan: true, rest: text };
  }

  return { date: when.date, doubt: dayDoubt(when, plain, { draft, todayIso }), rest: when.rest };
}

// Quando o dia dito pode não ser o da compra, volta a pergunta. Ela só sai depois que o resto da frase fizer sentido: em "luz 100 dia
// 28", o dia é o de outra conta.
function dayDoubt({ ahead, date, due }, plain, { draft, todayIso }) {
  const [, day] = plain.match(/\bdia (\d{1,2})(?![\d/])/) || [];

  // Em uma conta de todo mês, "muda pro dia 10" pode ser o dia da repetição.
  if (draft.recurring && day && !PAST.test(plain)) {
    return `O dia ${day} é o de todo mês ou o desta compra? Envie *todo dia ${day}* ou *foi dia ${day}*.`;
  }

  if (!date || date > todayIso) {
    return 'Esse dia ainda não chegou. Envie o dia da compra, como *foi ontem* ou *foi dia 12*.';
  }

  // "Dia 28", dito no dia 25: o mês passado é o mais provável, mas quem sabe é a pessoa.
  if (ahead && !PAST.test(plain)) {
    const [next, last] = [due, date].map(due.slice(5) === date.slice(5) ? formatDateBr : dayAndMonth);

    return `O dia ${next} ainda não chegou. Se a compra foi no dia ${last}, envie *foi dia ${last}*.`;
  }

  return null;
}

// "Não é restaurante, é mercado": quem nega o nome que está na prévia diz o nome certo.
function takeRename({ denied, rest }, { cards, draft, friends }) {
  const plain = (text) => foldText(text).replace(/^(?:um|uma|[oa]) /, '').trim();
  const [, name] = rest.match(/^(?:foi|é|eh|era)\s+(?:(?:um|uma|o|a)\s+)?(\p{L}[\p{L}' -]*)$/iu) || [];
  const isRename = name && name.length <= MAX_NAME && denied.some((text) => plain(text) === plain(draft.description || '')) && !factOf(name, cards) &&
    !findFriendMentions(name, [...friends, ...draft.participants], { requireVerb: false }).matches.length;

  return isRename ? { name: asTitle(name), rest: '' } : { name: null, rest };
}

// ---- As palavras de uma correção ----

const PUT = '(?:coloca|coloque|colocar|inclui|inclua|incluir|adiciona|adicione|adicionar|acrescenta|acrescente|acrescentar|bota|bote|botar|poe|ponha|insere|inserir|junta|juntar)';
const DROP = '(?:tira|tire|tirar|remove|remova|remover|exclui|exclua|excluir|retira|retire|retirar)';
const IN_THE_BILL = '(?: (?:n[ao]|d[ao]|ness[ae]|dess[ae]) (?:conta|divisao|lista|rateio))?';
const SWAPS = [
  `(?:${CHANGE}|substitui|substitua|substituir) (?<out>${PEOPLE_LIST}) (?:pel[oa]|por|pr[oa]|para(?: [oa])?) (?:(?<into>${PEOPLE_LIST})|~)`,
  '(?:no lugar|em vez|ao inves) d[oae] (?<out>[@%]\\w+)',
].map(wordPattern);
const EVERYBODY = '(?:tod[oa]s|todo mundo|os dois|as duas|geral)';
// "O João paga tudo" deixa os outros de fora, quem fala também.
const PAYS_ALL = [
  `(?<who>${PEOPLE_LIST}) (?:(?:vai|vao|vou|quer|querem|quero) )?pag(?:a|am|o|ar) (?:tudo(?: sozinh[oa])?|(?:a conta|o total)(?: (?:toda|inteira|todo|inteiro))?)`,
  `(?:cobra|cobrar) tudo d[oae] (?<who>${PEOPLE_LIST})`,
  `(?:(?:eh|fica) )?tudo (?:pr[oa]|para(?: [oa])?|d[oae]|com(?: [oa])?) (?<who>${PEOPLE_LIST})`,
].map(wordPattern);
// "O Pedro não vai pagar" não diz com quem fica a parte dele. "O Pedro não foi" diz: ele não estava na conta.
const UNPAID = [
  `(?<who>${PEOPLE_LIST}) (?:paga|pagam|pago|fica com|ficam com|deve|devem) (?:0|zero|nada)`,
  `(?<who>${PEOPLE_LIST}) nao (?:(?:vai|vao|vou|quer|querem|quero|quis|pode|podem|precisa|precisam|tem que|ia) )?pag(?:a|am|o|ar|ou)(?: nada)?${IN_THE_BILL}`,
  `nao (?:precisa )?(?:cobra|cobre|cobrar)(?: nada)?(?: d[oae])? (?<who>${PEOPLE_LIST})`,
].map(wordPattern);
const LEAVE = [
  `${DROP} (?<all>${EVERYBODY})${IN_THE_BILL}`,
  `${DROP} (?:(?:a )?parte d[oae] )?(?<who>${PEOPLE_LIST})${IN_THE_BILL}`,
  `(?:sem|menos|exceto) (?<who>${PEOPLE_LIST})`,
  `nao (?:coloca|inclui|adiciona|bota|poe|conta|divide)(?: (?:com|d[oae]))? (?<who>${PEOPLE_LIST})`,
  `(?<who>${PEOPLE_LIST}) (?:nao (?:particip\\w+|entr\\w+|vai|vao|vou|foi|foram|fui|com(?:eu|i|eram)|beb(?:eu|i|eram)|conta|(?:es)?tavam?|quis|quer|quero)(?: (?:entrar|participar|nada|ir|junto))*|(?:fica|ficou|fico|fiquei|sai|saiu|ta|esta)(?: (?:de|pra))? fora|saiu|desistiu)${IN_THE_BILL}`,
].map(wordPattern);
const JOIN = [
  `${PUT}(?: (?:com|mais))? (?<who>${PEOPLE_LIST})${IN_THE_BILL}`,
  `(?:falt(?:ou|aram|ava)|esqueci(?: d[oae])?)(?: (?:de )?(?:colocar|incluir|botar|adicionar))? (?<who>${PEOPLE_LIST})`,
  `(?<who>${PEOPLE_LIST}) (?:entr(?:a|am|o|ou|aram|ei)|particip(?:a|am|o|ou|aram|ei)|(?:es)?tavam?|(?:foi|foram|fui) junto)(?: junto)?${IN_THE_BILL}`,
  `mais (?<who>${PEOPLE_LIST})`,
].map(wordPattern);
const ME_IN = wordPattern(`me ${PUT}${IN_THE_BILL}`);
const ME_OUT = wordPattern(`me ${DROP}${IN_THE_BILL}`);
// "O João paga 80 e o resto divide igual": o resto não tem um dono só.
const REST_FOR_ALL = [
  `(?:o )?#r\\d+ (?:(?:a gente|nos|@todos|eh|fica|vai ser) )*(?:divid\\w+|rach\\w+|igual|em partes iguais)(?: (?:por igual|igual|igualmente|em partes iguais|entre (?:nos|todos|@todos|a gente)))?`,
  '(?:divid\\w+|rach\\w+) (?:igual )?(?:o )?#r\\d+(?: (?:por igual|igual|igualmente|em partes iguais|entre (?:nos|todos|@todos|a gente)))?',
].map(wordPattern);
const EQUAL = wordPattern('(?:(?:por|em|de|tudo|todo mundo|todos) )*(?:igual|iguais|igualmente|partes iguais|forma igual|meio [ae] meio|50/50)(?: (?:pr[ao]|para|entre)(?: [oa]s)? (?:todo mundo|todos|todas|dois|tres|quatro|nos|gente|@todos))?');

const THE_TOTAL = '(?:[oa] )?(?:total|valor|conta|compra|preco|gasto|despesa)';
const TOTALS = [
  '(?:[oa] )?(?:total|valor)(?: (?:cert[oa]|corret[oa]|final|total|real))?(?: d[ao] (?:conta|compra))?(?: (?:eh|e|foi|deu|era|fica|ficou|para|pra|por|em|:|=))* (?<part>#v\\d+)',
  `${THE_TOTAL}(?: (?:cert[oa]|corret[oa]|total|inteir[oa]|tod[oa]))?(?: (?:eh|e|foi|deu|era|fica|ficou|:|=))+(?: (?:de|por|em|uns))? (?<part>#v\\d+)`,
  '(?:foi|foram|deu|era|eram|custou|saiu|ficou|fica|sao|eh|somou|fechou|da)(?: (?:por|em|uns|tudo))? (?<part>#v\\d+)(?: (?:no total|ao todo|tudo|no final|de total))?',
  `${CHANGE}(?: ${THE_TOTAL})?(?: d[eo] #v\\d+)? (?:para|pra|por) (?<part>#v\\d+)`,
  '(?<part>#v\\d+) (?:no total|ao todo|de total|no todo|tudo)',
].map(wordPattern);
// "A conta de 190" é o total, e "dividir a conta de 190 com a Bia" é outro pedido.
const TOTAL_OF = wordPattern(`${THE_TOTAL} de (?<part>#v\\d+)`);
// Depois de "na verdade" e "errei", ou antes de "no débito" e "ontem", um valor sozinho é o total certo.
const CORRECTING = /(?:^| )(?:na verdade|na real|alias|errei|(?:me )?enganei|corrigindo|correcao|corrige|falei errado|digo|quis dizer|ops|desculpa)(?: |$)/;
const IT_WAS = wordPattern('(?:foi|deu|custou|saiu|ficou)(?: (?:por|em))? #v\\d+');
const LOOSE_TOTAL = wordPattern('(?:(?:@eu )?(?:paguei|gastei) )?(?:uns )?(?<part>#v\\d+)');
const AT_ONCE = wordPattern('(?:(?:foi|paguei) )?(?:a vista|(?:sem|tira|tirar|remove) (?:[oa]s? )?parcel(?:a|ar|as|amento)|nao parcelei|nao (?:foi|eh|e) parcelad[oa])');
const PER_INSTALLMENT = wordPattern('(?:por parcela|parcela por parcela|mes a mes|todo mes|cada mes)');
const ALL_AT_ONCE = wordPattern('(?:pelo total|(?:cobra|cobrar|acerto|acertar)(?: tudo)? de uma vez|uma cobranca so)');
const ONLY_NOW = wordPattern('(?:n?ess[ea]|n?est[ea]|dess[ea]|dest[ea]) (?:mes|vez)');
const NO_FEES = wordPattern('sem juros');
const SAYS_INSTALLMENTS = /^parcel(?:ei|ad[oa]|amos|ar)$/;

// Palavras que cercam uma correção sem mudar o que ela diz.
const GLUE = new Set([
  'a', 'acho', 'agora', 'ah', 'ai', 'ajusta', 'ajustar', 'ajuste', 'alias', 'altera', 'alterar', 'altere', 'arruma', 'arrumar', 'as',
  'assim', 'beleza', 'blz', 'bom', 'bora', 'bota', 'c', 'cartao', 'certa', 'certo', 'claro', 'cobra', 'cobrar', 'coloca', 'colocar',
  'coloque', 'com', 'como', 'compra', 'compramos', 'comprei', 'confirma', 'confirmo', 'consegue', 'conta', 'correcao', 'correta', 'correto',
  'corrige', 'corrigindo', 'corrigir', 'corrija', 'da', 'das', 'data', 'de', 'deixa', 'desculpa', 'desculpe', 'despesa', 'deu', 'digo',
  'divide', 'dividi', 'dividimos', 'dividir', 'divisao', 'dizer', 'do', 'dos', 'e', 'edita', 'editar', 'eh', 'eita', 'em', 'enganei',
  'entre', 'era', 'eram', 'errei', 'essa', 'esse', 'esta', 'eu', 'faca', 'falei', 'favor', 'faz', 'fica', 'ficou',
  'fiz', 'foi', 'foram', 'forma', 'gasto', 'gastei', 'gostaria', 'isso', 'lembrei', 'mal', 'mas', 'me', 'melhor', 'mesmo', 'muda',
  'mudar', 'mude', 'na', 'no', 'nos', 'o', 'obrigada', 'obrigado', 'oi', 'ok', 'opa', 'ops', 'os', 'pagamento', 'pagamos', 'pagar',
  'pago', 'paguei', 'para', 'parcela', 'parcelada', 'parcelado', 'parcelamos', 'parcelar', 'parcelas', 'parcelei', 'passa', 'passamos',
  'passar', 'passe', 'passei', 'pela', 'pelo', 'perfeito', 'pf', 'pfv', 'poe', 'pode', 'poderia', 'por', 'pra', 'preciso', 'preco',
  'prefiro', 'pro', 'que', 'queria', 'quero', 'quis', 'racha', 'rachar', 'reais', 'real', 'registra', 'registrar', 'sao', 'ser', 'sera',
  'sim', 'ta', 'tem', 'todo', 'todos', 'total', 'troca', 'trocar', 'troque', 'tudo', 'um', 'uma', 'uns', 'usamos', 'usei', 'vai', 'valeu',
  'valor', 'vc', 'verdade', 'via', 'voce', 'vou', SPEAKER,
]);
const POLITE = /^(?:(?:e|oi|opa|entao|sera que|voce|vc) )*(?:pode|poderia|consegue|da pra|da para|tem como|bora|vamos)\b/;
const IS_WRONG = wordPattern('(?:(?:ta|esta|ficou|veio|saiu) (?:tudo )?|(?:conta|data|descricao|divisao|nome|pagamento|total|valor) )errad[oa]');
// O que usa as palavras de uma correção e é outro assunto: um gasto novo, um Pix feito, o saldo, a fatura, uma faixa de valor.
const NEW_SPENDING = wordPattern('(?:paguei|pagamos|gastei|gastamos|comprei|compramos|passei|parcelei)(?: (?:uns|por|em))? #v\\d+');
const VALUE_RANGE = wordPattern('entre #v\\d+ e #v\\d+');
const MONEY_MOVED = /(?:^| )(?:(?:faz|faca|fazer|fiz|mand\w+|envi\w+|transfer\w+) (?:(?:um|o|os) )?(?:pix|ted|doc|transferencia)|(?:tem|tenho|tinha|sobrou|sobraram) (?:uns )?(?:r\$)?\d\S*)(?: |$)/;
const CARD_BILL = /(?:^| )(?:(?:pagamento|conta|boleto|fatura|limite|saldo) d[oe]|(?:pagar|paguei|pago|quitar|quitei) o)(?: (?:d[oe] )?cartao)+(?: |$)|^(?:o )?(?:cartao )+(?:r\$)?\d/;
const SURE_PAYER = /(?:^| )(?:quem|que|foi|pag[oa] pel[oa])(?: |$)/;
// Recados sobre outros acertos: "o João me pagou 80", "recebi 80 do João".
const OTHER_TALK = /(?:^| )(?:me (?:pagou|pagaram|deu|devolveu|passou|mandou|transferiu)|ja (?:me )?(?:pagou|pagaram|recebi)|recebi|emprest\w+)(?: |$)/;
const NOT_ME = /(?:^| )(?:nao (?:fui|foi) eu(?: (?:que|quem) pag\w+)?|eu nao paguei|quem pagou nao fui eu)(?: |$)/;
const I_ONLY_PAID = wordPattern('(?:@eu )?(?:nao (?:particip\\w+|entrei|comi|bebi)|paguei)');
const PAYER_WORDS = /^(?:acabou|bancou|comprou|del[ea]|fui|nao|pag\w+|quem)$/;
const ONLY = /^(?:so|soh|somente|apenas)$/;
// "Só com o João", "só eu e o João", "cobra só do João". "Só a do João ficou" fala de outra coisa.
const ONLY_THEM = wordPattern('(?:so|soh|somente|apenas)(?: (?:com|comigo|entre|eu|mim|nos|dois|duas|pra|para|pro|e|,|:))*(?: (?:[oa]s?|d[oa]))? [@%]\\w+|[@%]\\w+ (?:so|soh|somente|apenas)');
const ALSO = /^(?:tambem|faltou|faltaram|faltava|esqueci|junto)$/;

// "Tira o desconto", "faltou a gorjeta", "coloca mais 10": o bot não refaz contas que não viu. Vale o total já pronto.
const CHANGE_WORD = new RegExp(`^(?:${PUT}|${DROP}|com|sem|mais|menos)$`);
const FEES = /^(?:gorjeta|taxas?|desconto|frete|entrega|couvert|imposto|servico)$/;
const MATH_WORD = /^(?:mais|menos|aument\w+|diminu\w+|descont\w+|som(?:a|e|ar)|abat\w+)$/;
const MATH = wordPattern('(?:(?:coloca|coloque|adiciona|acrescenta|bota|inclui|som(?:a|e|ar)|tir(?:a|e|ar)|descont(?:a|e|ar)|diminu(?:i|a|ir)|aument(?:a|e|ar)|abat(?:e|er))(?: (?:mais|menos|uns))*|mais|menos) #[vp]\\d+');
// Dinheiro, boleto e vale não têm um nome próprio na divisão: ela fica sem dizer como foi paga.
const PAID_OTHERWISE = wordPattern(`(?:em|no|na|com|via|por|pel[oa]) ${OTHER_WAY}`);

const SAYS_IT_WAS = /^(?:foi|foram|eh|era|eram|deu|custou|saiu|ficou)$/;

// A pessoa disse o que está errado, e não o que é certo: "não foi no pix", "muda a data".
const ASK = {
  data: 'Que dia foi? Envie, por exemplo, *foi ontem* ou *foi dia 12*.',
  nome: 'Qual é o nome certo? Envie, por exemplo, *o nome é Jantar*.',
  pagamento: 'Como foi pago? Envie *foi no pix*, *foi no débito* ou *foi no cartão*.',
  parcelas: 'Em quantas vezes foi? Envie, por exemplo, *foi no cartão em 3x* ou *à vista*.',
  valor: 'Qual é o total certo? Envie, por exemplo, *foi 190*.',
};
const TOPICS = {
  data: 'data', descricao: 'nome', dia: 'data', forma: 'pagamento', nome: 'nome', pagamento: 'pagamento', parcela: 'parcelas',
  parcelamento: 'parcelas', parcelas: 'parcelas', preco: 'valor', titulo: 'nome', total: 'valor', valor: 'valor',
};
const ADDS = new RegExp(`^${PUT}$`);
const HELP_TOPICS = /^(?:divisao|errad[oa]|partes?|pessoas?|lista|coisa|algo|algum|alguma)$/;
const WANTS_CHANGE = new RegExp(`^(?:${CHANGE}|arrumar?|editar?|errad[oa]|errei|enganei)$`);
const NOT_RIGHT = /^(?:(?:e|mas|ops|opa) )*nao (?:ta|esta|ficou|e|eh|foi|era|saiu)(?: (?:tudo|bem))? (?:isso|assim|cert[oa]|corret[oa])$/;

function askWhatToChange({ kind, participants }) {
  const [{ apelido }] = participants;
  const examples = kind === 'charge' ? [`${apelido} paga 50`, 'o nome é Jantar']
    : ['foi no pix', 'o total é 190', participants.length > 1 ? `tira ${apelido}` : 'divide igual', `${apelido} paga 50`];

  refuse(`O que mudar? Envie só a mudança, como ${examples.slice(0, -1).map((phrase) => `*${phrase}*`).join(', ')} ou *${examples[examples.length - 1]}*.`);
}

// ---- A frase ----

const peopleIn = (who = '') => who.match(/[@%]\w+/g) || [];
const friendIn = ({ matches }, who) => matches[Number(who.slice(1))].friend;
const isFriend = (who) => /^@\d/.test(who);

// Tira da frase o que cada padrão explica. O que sobrar no fim precisa ser palavra de ligação.
function lineReader(signs) {
  let line = signs;

  return {
    left: () => line.filter((sign) => sign !== '~' && !/^[,;:.=]$/.test(sign)),
    signs: () => line,
    take: (...patterns) => patterns.flatMap((pattern) => {
      const found = findWords(line, pattern);

      line = line.map((sign, at) => (found.some(({ first, last }) => at >= first && at <= last) ? '~' : sign));

      return found;
    }),
  };
}

// Nem todo nome próprio é uma pessoa: em "é o Inter", "cartão Itaú" e "pix do Inter", ele é do cartão ou do banco.
function withoutCardNames({ mentions, reading, tokens }, cards) {
  const cardWords = new Set(cards.flatMap(({ apelido }) => normalizeNickname(apelido).split(' ')));

  return reading.line.map((sign) => {
    const mention = sign.startsWith('%') && mentions.find(({ who }) => who === sign);

    if (!mention) {
      return sign;
    }

    const { norm } = tokens[mention.start];
    const lead = wordsOf(tokens.slice(Math.max(0, mention.start - 2), mention.start)).join(' ');

    return cardWords.has(normalizeNickname(norm)) || /(?:^| )(?:cartao|pix|debito|credito)(?: d[oae])?$/.test(lead) ? norm : sign;
  });
}

// A frase palavra por palavra, com os nomes no lugar: "só" e "também" não estão entre os sinais do leitor.
const spokenLine = ({ mentions, tokens }) => tokens.flatMap(({ norm }, at) => {
  const mention = mentions.find(({ end, start }) => at >= start && at <= end);

  return !mention ? [norm] : mention.start === at ? [mention.who] : [];
});

// A mensagem lida em partes: o nome, a data, o que estava errado e o que a pessoa diz que é o certo.
function readCorrection(typed, context) {
  const { cards, draft, friends, todayIso } = context;
  const known = [...friends, ...draft.participants.filter((person) => !isIn(friends, person))];
  const read = (text) => readPhrase(text, { cards, friends: known, isSplit: true });
  const { name, rest: unnamed } = takeName(typed.replace(WAS_WRONG, ' '));
  const denials = takeDenials(unnamed, cards);
  const { name: rename, rest: said } = takeRename(denials, context);
  const { date, doubt, isPlan, rest } = takeDay(said, context);
  const phrase = read(rest);
  const plain = foldText(typed).replace(/[,.!:;]/g, ' ').replace(/\s+/g, ' ').trim();

  return {
    cards,
    date,
    dayDoubt: doubt,
    denied: denials.denied.map((text) => ({ ...read(text), hasDay: Boolean(todayIso && takeWhen(text, todayIso).date) })),
    draft,
    friends,
    isMarked: CORRECTING.test(plain) || denials.denied.length > 0,
    isPlan,
    line: lineReader(withoutCardNames(phrase, cards)),
    name: name || rename,
    phrase,
    said: plain,
    typed,
    words: wordsOf(phrase.tokens),
  };
}

// "Gastei 190" é um gasto novo, "fatura do Nubank" é outra conta, e "cobrar 50 do Lucas", que não está na divisão, é outra cobrança.
function isOtherSubject({ cards, draft, isMarked, isPlan, phrase, typed, words }) {
  const { asks, payer, reading: { left, parts, rules, signs } } = phrase;
  const says = (pattern) => findWords(signs, pattern).length > 0;
  const isOutside = (who) => who.startsWith('%') || (isFriend(who) && !isIn(draft.participants, friendIn(phrase, who)));
  const isValue = ({ kind }) => kind === 'v';
  const line = words.join(' ');
  const named = cards.reduce((text, { apelido }) => text.replace(wordPattern(escaped(normalizeNickname(apelido))), 'cartao'), line);
  const isSpending = !isMarked && (says(NEW_SPENDING) || (asks.speakerPaid && left.some(isValue) && !says(IT_WAS)));
  // "O João pagou 90 do almoço, divide com a gente" é outra conta, e "o Carlos pagou" fala de quem não está nesta.
  const isTheirBill = payer && (parts.some(isValue) || asks.split || asks.theirs || (isOutside(payer) && !SURE_PAYER.test(line)));
  const isRequest = (asks.charge || asks.owe) && signs.some(isOutside) && !words.some((word) => ALSO.test(word));
  const isSplit = asks.split && asks.verbAt >= 0 && Object.keys(rules).some(isOutside);

  return isPlan || signs.includes('devo') || OTHER_TALK.test(line) || MONEY_MOVED.test(line) || CARD_BILL.test(named) || says(VALUE_RANGE) ||
    isSpending || Boolean(isTheirBill) || isRequest || isSplit || ((asks.charge || asks.split) && personReferences(typed).length > 0);
}

// "Quem pagou foi o João", "foi no cartão da Bia": a divisão é de quem pagou, e daqui sairia uma cobrança ao contrário.
function refuseOtherPayer({ draft, phrase, said, words }) {
  const [holder] = findWords(phrase.reading.signs, wordPattern('d[ao] (?<who>@\\d+)')).map(({ groups }) => groups.who);
  const isTheirCard = holder && /(?:^| )cartao d[ao] /.test(words.join(' '));
  const who = phrase.payer || (isTheirCard ? holder : null);
  const name = who && friendIn(phrase, who).apelido;

  if (name && draft.kind === 'charge') {
    refuse(`Se ${name} já pagou, não precisa cobrar. Envie ${draft.participants.length > 1 ? `*tira ${name}*` : '*cancelar*'}.`);
  }

  if (who || NOT_ME.test(said)) {
    refuse(`Quem pagou a conta é quem registra a divisão. Envie *cancelar* e peça para ${name || 'essa pessoa'} registrar por aqui.${
      name && !isTheirCard ? ` Se for só a parte de ${name}, envie *${name} paga ${plainCents(exampleCents(billFrom(draft)))}*.` : ''}`);
  }
}

function notInTheBill(names, people) {
  return refuse(`${asTitle(joinNames(names))} não ${names.length > 1 ? 'estão' : 'está'} nesta divisão. Quem está: ${namesOf(people)}. Para tirar alguém, envie, por exemplo, *tira ${people[0].apelido}*.`, { about: 'ausente' });
}

function unknownFriend(name, { kind }) {
  return `Não encontrei *${name}* entre seus amigos. ${INVITE}${kind === 'charge' ? '' : ' Para contar essa pessoa sem cobrar, envie *mais 1 pessoa*.'}`;
}

// O amigo por trás de cada nome. Quando ele serve para dois amigos, "tira o Beto" fala do que está na divisão, e "coloca o Beto",
// do outro.
function friendOf({ draft, phrase }, who, { isLeaving = false, isNew = false } = {}) {
  if (who.startsWith('%')) {
    const name = phrase.tokens[phrase.mentions.find((mention) => mention.who === who).start].original;

    return isLeaving ? notInTheBill([name], draft.participants) : refuse(unknownFriend(name, draft));
  }

  if (!who.startsWith('@y')) {
    return friendIn(phrase, who);
  }

  const { options } = phrase.ambiguous[Number(who.slice(2))];
  const fitting = options.filter((option) => isIn(draft.participants, option) !== isNew);

  return fitting.length === 1 ? fitting[0] : refuse(`Qual deles? ${options.map(({ apelido }) => `*${apelido}*`).join(' ou ')}. Envie de novo com o apelido completo.`);
}

// ---- As mudanças ----

function refuseUnpaid(people) {
  const names = namesOf(people);
  const seats = people.length === 1 ? 'mais 1 pessoa' : `mais ${people.length} pessoas`;

  refuse(`A parte de ${names} fica com quem? Para dividir entre quem sobra, envie *tira ${names}*. Para ficar com você, envie *tira ${names} e ${seats}*.`);
}

// As palavras sobre quem entra e quem sai. Os nomes só são procurados depois que a frase inteira fizer sentido.
function peopleWords({ denied, line, phrase }) {
  const says = (pattern) => phrase.tokens.some(({ norm }) => pattern.test(norm));
  const isOnlyThem = findWords(spokenLine(phrase), ONLY_THEM).length > 0;
  const whole = line.take(...PAYS_ALL).flatMap(({ groups }) => peopleIn(groups.who));
  const swaps = line.take(...SWAPS);
  const unpaid = line.take(...UNPAID).flatMap(({ groups }) => peopleIn(groups.who));
  const leaving = [...swaps, ...line.take(...LEAVE)].flatMap(({ groups }) => (groups.all ? [ALL_FRIENDS] : peopleIn(groups.out || groups.who)));
  const joining = [...swaps.map(({ groups }) => groups.into), ...line.take(...JOIN).map(({ groups }) => groups.who)].flatMap(peopleIn);
  // "Não é o Pedro, é a Bia": o nome do trecho negado sai.
  const wrong = denied.filter(({ payer }) => !payer)
    .flatMap((item) => [...new Set(item.mentions.map(({ who }) => who))].filter(isFriend).map((who) => friendIn(item, who)));
  const isSwap = swaps.length > 0 || wrong.length > 0;
  const isOnly = says(ONLY) && !isSwap;
  const isMe = line.left().includes(SPEAKER);
  const signs = line.signs();
  const loose = signs.map((sign, at) => ({ isListed: isInList(signs, at), sign })).filter(({ sign }) => /^[@%]/.test(sign) && ![SPEAKER, ALL_FRIENDS].includes(sign));
  // Só um nome que o leitor não conhece precisa de uma lista em volta para ser de uma pessoa.
  const isPerson = ({ isListed, sign }) => sign.startsWith('@') || isListed || isSwap || says(ALSO) || isOnlyThem;
  const named = [...new Set(loose.filter(isPerson).map(({ sign }) => sign))];
  // "Só entre João e Pedro" e "só eles" deixam de fora quem fala; "só com o João" e "só eu e o João", não.
  const isWithoutMe = !isMe && (named.length ? says(/^entre$/) : line.left().includes(ALL_FRIENDS));

  return {
    isAlso: says(ALSO) || isSwap,
    isList: says(/^(?:com|entre)$/),
    isMeIn: line.take(ME_IN).length > 0 || joining.includes(SPEAKER) || (isMe && says(ALSO) && !named.length),
    isMeOut: line.take(ME_OUT).length > 0 || [...leaving, ...unpaid].includes(SPEAKER) || (isOnly && (isWithoutMe || line.take(I_ONLY_PAID).length > 0)),
    isOnly: isOnly && isOnlyThem && named.length > 0,
    isSwap,
    joining,
    leaving,
    named,
    strange: [...loose.filter((item) => !isPerson(item)).map(({ sign }) => sign), ...(isOnly && named.length && !isOnlyThem && !says(ALSO) ? ['so'] : [])],
    unpaid,
    whole,
    wrong,
  };
}

// "Com o Marcos" e "João e Marcos" falam de pessoas. Em "João Silva" e "TV Samsung", o nome solto não é de ninguém da conta.
function isInList(signs, at) {
  const [last = '', before = ''] = signs.slice(0, at).filter((sign) => !/^[oa]s?$/.test(sign)).reverse();

  return /^(?:com|entre|mais)$/.test(last) || (/^[e,]$/.test(last) && /^[@%]/.test(before));
}

function peopleChanges(correction, { isMeIn, isMeOut, isOnly, isSwap, joining, leaving, named, unpaid, whole, wrong, ...said }) {
  const { draft } = correction;
  const people = (list, options) => [...new Set(list)].filter((who) => who !== SPEAKER)
    .flatMap((who) => (who === ALL_FRIENDS ? draft.participants : [friendOf(correction, who, options)]));
  const free = people(unpaid);

  if (free.length && free.length < draft.participants.length) {
    refuseUnpaid(free);
  }

  if (whole.includes(SPEAKER)) {
    refuse('Assim ninguém divide a conta com você. Para mudar, envie, por exemplo, *divide igual*. Para desistir, *cancelar*.');
  }

  const changes = {
    into: people(joining, { isNew: true }),
    isMeIn,
    isMeOut: isMeOut || whole.length > 0,
    isSwap,
    only: whole.length ? people(whole) : isOnly ? people(named) : null,
    out: [...people(leaving, { isLeaving: true }), ...free, ...wrong],
  };

  return isOnly || !named.length ? changes : withNamed(correction, changes, named, said);
}

// Nomes sem um pedido claro: "com a Bia", "a Bia também". Uma lista com todo mundo que já estava só acrescenta os outros.
function withNamed(correction, changes, named, { isAlso, isList }) {
  const { draft, phrase, words } = correction;
  const isPlain = isList || !words.some((word) => WANTS_CHANGE.test(word));
  const isNew = (who) => !isFriend(who) || !isIn(draft.participants, friendIn(phrase, who));
  const fresh = named.filter(isNew);
  const known = named.filter((who) => !isNew(who)).map((who) => friendIn(phrase, who));

  if (isAlso || (isPlain && fresh.length && known.length === draft.participants.length)) {
    return { ...changes, into: [...changes.into, ...(isAlso ? named : fresh).map((who) => friendOf(correction, who, { isNew: true }))] };
  }

  const people = namesOf([...known, ...fresh.map((who) => friendOf(correction, who, { isNew: true }))]);

  if (fresh.length) {
    const others = namesOf(fresh.map((who) => friendOf(correction, who, { isNew: true })));

    refuse(`Quer colocar ${others} junto ou dividir só com ${people}?`, { examples: [`coloca ${others}`, `só com ${people}`] });
  }

  if (isList && known.length < draft.participants.length) {
    refuse(`Quer dividir só com ${people}?`, { examples: [`só com ${people}`] });
  }

  return changes;
}

// "3x de 60": o leitor já somou as parcelas, e o valor depois delas é o total.
function installmentTotal({ installments, reading, tokens }) {
  const last = Math.max(-1, ...installments.indexes);

  return installments.count >= 2
    ? reading.left.find(({ at, kind }) => kind === 'v' && at === last + 2 && /^(?:de|por|a)$/.test(tokens[last + 1].norm)) : null;
}

// As palavras sobre o total. "190 no débito" e "190 ontem" falam da conta inteira; em "dividir 190 com a Bia", o valor é de outro pedido.
function moneyWords({ draft, isMarked, line, phrase }, isPaid) {
  const { asks, reading: { parts }, tokens } = phrase;
  const summed = installmentTotal(phrase);
  const isEqual = line.take(...REST_FOR_ALL, EQUAL).length > 0;
  const isSplit = asks.split && asks.verbAt >= 0;
  const value = parts.find(({ kind }) => kind === 'v');
  const isFirst = value && tokens.slice(0, value.at).every(({ norm }) => GLUE.has(norm)) && !line.left().some((sign) => aboutOf(draft).has(sign));
  const patterns = [...TOTALS, ...(isSplit ? [] : [TOTAL_OF]), ...(isMarked || (isPaid && isFirst && !isSplit) ? [LOOSE_TOTAL] : [])];
  const said = line.take(...patterns).map(({ groups }) => parts[Number(groups.part.slice(2))]);

  return { isEqual, summed, totals: [...new Set([...said, ...(summed ? [summed] : [])].map(({ rule }) => rule.explicitCents))] };
}

const refuseManyTotals = (totals) => refuse(`Vi mais de um valor: ${joinNames(totals.map(formatCents))}. Envie só o total certo, como *o total é ${plainCents(totals[0])}*.`);

function moneyChanges(correction, { isEqual, totals }) {
  const { draft, phrase, words } = correction;
  const { each, parts, rules } = phrase.reading;
  // "Coloca a Bia com 50" e "a Bia paga 50" colocam a Bia na conta. "Bia 50", sozinho, pode ser outra coisa.
  const isAdding = words.some((word) => [ADDS, ALSO, WANTS_CHANGE].some((pattern) => pattern.test(word))) || Object.values(rules).some(({ isLoose }) => !isLoose);
  const [newcomer] = isAdding ? [] : Object.keys(rules).filter((who) => isFriend(who) && rules[who].isLoose && !isIn(draft.participants, friendIn(phrase, who)));

  if (newcomer) {
    const { apelido } = friendIn(phrase, newcomer);
    const part = parts[rules[newcomer].index];
    const said = part.rule.explicitCents ? plainCents(part.rule.explicitCents) : phrase.tokens.slice(part.at, part.to + 1).map(({ original }) => original).join(' ');

    refuse(`${apelido} ainda não está nesta divisão.`, { examples: [`coloca ${apelido} com ${said}`] });
  }

  if (totals.length > 1) {
    refuseManyTotals(totals);
  }

  return {
    each: each ? { ...each, parts } : null,
    isEqual,
    rules: Object.entries(rules).map(([who, { index }]) => ({ friend: who === SPEAKER ? null : friendOf(correction, who), rule: { ...parts[index].rule } })),
    totalCents: totals.length ? totals[0] : null,
  };
}

// O cartão pelo nome, sem o "no" antes: "Nubank", "é o Inter". Volta também as palavras do nome, que não são outro assunto.
function cardIn({ hidden, payment, tokens }, cards) {
  const words = tokens.map(({ norm }) => normalizeNickname(norm));

  for (const { apelido, id } of payment.cardId ? [] : cards) {
    const parts = normalizeNickname(apelido).split(' ').filter(Boolean);
    const isHere = (index) => parts.every((part, offset) => words[index + offset] === part && !hidden.has(index + offset) && !tokens[index + offset].who?.startsWith('@'));

    if (parts.length && words.some((_, index) => isHere(index))) {
      // "No pix do Inter": o nome é do banco.
      return { payment: payment.tipo && payment.tipo !== 'cartao' ? payment : { cardId: id, cardName: apelido, tipo: 'cartao' }, words: parts };
    }
  }

  return { payment, words: [] };
}

function paymentChanges({ cards, denied, draft, line, phrase, words }) {
  const { headCount, installments, recurring } = phrase;
  const { payment, words: cardWords } = cardIn(phrase, cards);
  const isOtherwise = !payment.tipo && (line.take(PAID_OTHERWISE).length > 0 || PAID_BY.test(words.join(' ')));
  const isAtOnce = line.take(AT_ONCE).length > 0;
  const isAllAtOnce = line.take(ALL_AT_ONCE).length > 0;
  const isPerInstallment = line.take(PER_INSTALLMENT).length > 0 || Boolean(recurring && draft.installments);
  const isOnlyNow = Boolean(draft.recurring) && (line.take(ONLY_NOW).length > 0 || denied.some((item) => item.recurring));
  // "Com mais 2 pessoas" soma às que já estão na divisão.
  const isMore = /(?:^| )com mais \w+ (?:pessoas?|amig|outr)/.test(words.join(' '));

  line.take(NO_FEES);

  return {
    cardWords,
    count: isAtOnce ? 1 : installments.count,
    // "Parcelei no cartão" sem dizer em quantas vezes.
    isCountMissing: !installments.count && !isAtOnce && !draft.installments && words.some((word) => SAYS_INSTALLMENTS.test(word)),
    headCount: isMore && headCount.total ? { ...headCount, extras: headCount.total - 1, total: null } : headCount,
    mode: isAllAtOnce ? 'total' : isPerInstallment ? 'parcela' : null,
    payment: payment.tipo || isOtherwise ? { cardId: payment.cardId || null, cardName: payment.cardName || null, tipo: payment.tipo || null } : null,
    // null desmarca o "todo mês"; undefined não mexe nele.
    recurring: isOnlyNow ? null : recurring && !draft.installments ? { day: recurring.day } : undefined,
  };
}

const saysPeople = ({ isMeIn, isMeOut, isOnly, joining, leaving, unpaid, whole, wrong }) => isMeIn || isMeOut || isOnly || [joining, leaving, unpaid, whole, wrong].some((list) => list.length > 0);
const saysMoney = ({ reading: { each, rules } }, { isEqual, totals }) => isEqual || Boolean(each) || totals.length > 0 || Object.keys(rules).length > 0;
const saysPayment = ({ count, headCount, mode, payment, recurring }) => Boolean(count || headCount.total || headCount.extras || mode || payment || recurring !== undefined);

// Um valor que ninguém explicou: "190" pode ser o total ou a parte de alguém.
function looseValue({ draft, line, phrase, words }, { summed, totals }, hasChange) {
  const [sign] = line.left().filter((item) => /^#v/.test(item));
  const part = sign && phrase.reading.parts[Number(sign.slice(2))];

  if (!part || part === summed) {
    return null;
  }

  const { explicitCents } = part.rule;
  const [first] = draft.participants;
  const count = phrase.tokens[part.at].norm;
  const before = words[part.at - 1];

  if (/^(?:em|por)$/.test(before) && /^\d{1,2}$/.test(count) && Number(count) >= 2 && Number(count) <= MAX_INSTALLMENTS) {
    return refuse(before === 'por' ? `São ${count} pessoas? Envie *somos ${count}*.` : `São ${count} parcelas ou ${count} pessoas? Envie *em ${count}x* ou *somos ${count}*.`);
  }

  if (totals.length) {
    refuseManyTotals([...totals, explicitCents]);
  }

  if (!hasChange && explicitCents < MENU_CENTS) {
    return null;
  }

  // Em uma cobrança direta de uma pessoa só, o único valor é o dela.
  if (draft.kind === 'charge' && draft.participants.length === 1) {
    return { friend: first, rule: { explicitCents } };
  }

  const said = plainCents(explicitCents);

  return refuse(`${formatCents(explicitCents)} é o total ou a parte de alguém?`, {
    examples: [...(draft.kind === 'charge' ? [] : [`o total é ${said}`]), `${first.apelido} paga ${said}`],
  });
}

// As palavras do nome da compra que está na tela.
const aboutOf = ({ description }) => new Set(foldText(description || '').split(/[^a-z0-9]+/).filter((word) => word && !GLUE.has(word)));

// O que sobrou da frase: palavra de ligação, o nome da compra que está na tela, ou outro assunto.
function strangeWords({ cards, draft, line, phrase, said, words }, { cardWords, payment }, { totals }) {
  const about = aboutOf(draft);
  const isPayer = phrase.payer || NOT_ME.test(said);

  line.take(IS_WRONG);

  const strange = line.left().filter((sign) => !/^[@%#]/.test(sign) && !GLUE.has(sign) && !ALSO.test(sign) && !about.has(sign) &&
    !cardWords.includes(normalizeNickname(sign)) && !(isPayer && PAYER_WORDS.test(sign)));
  const isFee = strange.some((word) => FEES.test(word)) && strange.every((word) => FEES.test(word) || CHANGE_WORD.test(word)) &&
    (words.some((word) => CHANGE_WORD.test(word) || ALSO.test(word)) || phrase.reading.parts.some(({ kind }) => kind === 'p'));
  const isMath = strange.length > 0 && strange.every((word) => CHANGE_WORD.test(word) || MATH_WORD.test(word)) && findWords(phrase.reading.signs, MATH).length > 0;

  // "Com a gorjeta deu 198" já traz o total pronto.
  if (isFee && totals.length) {
    return [];
  }

  const [, seats] = words.join(' ').match(/^(?:e )?mais ([2-9])$/) || [];

  if (seats && draft.kind !== 'charge') {
    refuse(`São mais ${seats} pessoas? Envie *mais ${seats} pessoas*. Se for no valor, envie o total já com isso, como *o total é 190*.`);
  }

  if (isFee || isMath) {
    const who = words.length && phrase.matches.length ? phrase.matches[0].friend : draft.kind === 'charge' ? draft.participants[0] : null;

    refuse(who ? `Envie a parte já pronta, como *${who.apelido} paga ${plainCents(exampleCents(billFrom(draft)))}*.` : 'Envie o total já com isso, como *o total é 190*.');
  }

  const [name] = strange;
  const isCard = payment?.tipo === 'cartao' && !payment.cardId && strange.length === 1 && new RegExp(`(?:^| )cartao (?:d[oae] )?${escaped(name)}(?: |$)`).test(words.join(' '));

  if (isCard) {
    refuseCard(phrase.tokens.find(({ norm }) => norm === name).original, cards);
  }

  return strange;
}

function refuseCard(name, cards) {
  refuse(cards.length
    ? `Não encontrei o cartão *${name}*. Os seus: ${joinNames(cards.map(({ apelido }) => `*${apelido}*`))}. Envie, por exemplo, *foi no ${cards[0].apelido}*.`
    : `Você ainda não cadastrou o cartão *${name}*. Para seguir sem ele, envie *foi no cartão*.`);
}

// "Metade", "30%" e "o resto" sem dizer de quem.
function refuseLostPart({ draft, line, phrase }) {
  const { doubt, parts } = phrase.reading;
  const [first] = draft.participants;
  const sign = line.left().find((item) => /^#[pqr]\d/.test(item));
  const lost = sign && parts[Number(sign.slice(2))];

  if (doubt) {
    refuse(readingDoubt(phrase).error);
  }

  if (lost) {
    const said = phrase.tokens.slice(lost.at, lost.to + 1).map(({ original }) => original).join(' ');

    refuse(`*${said[0].toUpperCase()}${said.slice(1)}* é a parte de quem?`, {
      examples: lost.kind === 'r' ? ['o resto é meu', `o resto é de ${first.apelido}`] : [`${first.apelido} paga ${said}`, `eu pago ${said}`],
    });
  }
}

// A correção começou e falta o que é o certo: "não foi no pix", "muda a data", "tá errado".
function askWhatIsRight({ denied, draft, said, words }, strange) {
  const wrong = denied.map(({ hasDay, installments, payment, reading }) => (
    payment.tipo ? 'pagamento' : installments.count ? 'parcelas' : hasDay ? 'data' : reading.left.some(({ kind }) => kind === 'v') ? 'valor' : null
  )).find(Boolean);
  const topics = words.map((word) => TOPICS[word]).filter(Boolean);
  const isAsked = NOT_RIGHT.test(said) || (words.some((word) => WANTS_CHANGE.test(word)) && strange.every((word) => TOPICS[word] || HELP_TOPICS.test(word)));

  if (strange.length && !isAsked) {
    return;
  }

  if (wrong || (isAsked && topics.length)) {
    const topic = wrong || topics[0];

    refuse(draft.kind === 'charge' && topic === 'valor' ? `Qual é o valor certo? Envie, por exemplo, *${draft.participants[0].apelido} paga 50*.` : ASK[topic]);
  }

  if (isAsked) {
    askWhatToChange(draft);
  }
}

// Tudo o que a mensagem muda, ou null quando ela fala de outra coisa.
function changesIn(correction) {
  const { date, dayDoubt: doubt, draft, line, name, phrase } = correction;

  if (isOtherSubject(correction)) {
    return null;
  }

  const { isCountMissing, ...payment } = paymentChanges(correction);
  const people = peopleWords(correction);
  const money = moneyWords(correction, Boolean(date || payment.payment || payment.count));
  const strange = [...strangeWords(correction, payment, money), ...people.strange];
  const isChange = Boolean(name || date) || saysPeople(people) || saysMoney(phrase, money) || saysPayment(payment);
  const isLoose = line.left().some((sign) => sign.startsWith('#v'));
  const isKnown = isChange || doubt || isCountMissing || phrase.payer || NOT_ME.test(correction.said) || phrase.reading.left.length || people.named.length;
  // "Dividir 100 com a Bia" é um pedido novo; "foi 190, divide igual", não. "Almoço 35" é um gasto novo; "o almoço foi 35", não.
  const isNew = isLoose && ((phrase.asks.split && phrase.asks.verbAt >= 0) || (line.left().some((sign) => aboutOf(draft).has(sign)) && !line.left().some((sign) => SAYS_IT_WAS.test(sign))));

  if ((strange.length && isKnown) || isNew || (draft.kind === 'charge' && money.totals.length && Object.keys(phrase.reading.rules).length)) {
    return null;
  }

  refuseOtherPayer(correction);

  if (doubt) {
    refuse(doubt);
  }

  if (isCountMissing) {
    refuse(ASK.parcelas);
  }

  // "Do João é 80": o valor pode ser a parte dele, e não a conta.
  if (money.totals.length && people.named.some(isFriend) && !people.isAlso && !people.isList && !people.isOnly) {
    const [cents] = money.totals;
    const { apelido } = friendIn(phrase, people.named.find(isFriend));

    refuse(`${formatCents(cents)} é o total ou a parte de ${apelido}?`, { examples: [`o total é ${plainCents(cents)}`, `${apelido} paga ${plainCents(cents)}`] });
  }

  refuseLostPart(correction);

  const changes = { ...payment, ...peopleChanges(correction, people), ...moneyChanges(correction, money), date, name };
  const hasChange = isChange || changes.into.length > 0;
  const value = looseValue(correction, money, hasChange);

  if (!hasChange && !value) {
    askWhatIsRight(correction, strange);

    return null;
  }

  return { ...changes, rules: value ? [...changes.rules, value] : changes.rules };
}

// ---- O rascunho ----

// A regra guardada de cada pessoa. Um rascunho de antes das regras só tem o valor: ele vale como o que foi dito.
function ruleOf({ cents, mode, ...person }) {
  const rule = statedRule(person);

  return mode === 'restante' ? { mode } : Object.keys(rule).length || !mode || mode === 'igual' ? rule : { explicitCents: cents };
}

function billFrom(draft) {
  return {
    includePayer: draft.includePayer !== false,
    outsiders: draft.outsiders || 0,
    own: draft.own ? { ...draft.own } : null,
    people: draft.participants.map((person) => ({ apelido: person.apelido, rule: ruleOf(person), tag: person.tag })),
    totalCents: draft.totalCents ?? null,
  };
}

const asPerson = ({ apelido, tag }, rule = {}) => ({ apelido, rule, tag });
const isOpen = ({ rule }) => !Object.keys(rule).length;

// Um valor que cabe nesta conta, para o exemplo da mensagem.
function exampleCents({ includePayer, people, totalCents }) {
  return totalCents === null ? 5000 : Math.max(1, Math.floor(totalCents / (people.length + Number(includePayer)) / 100) * 100 || Math.floor(totalCents / 4));
}

function withPeople(bill, { into, isMeIn, isMeOut, isSwap, only, out }) {
  const missing = out.filter((friend) => !isIn(bill.people, friend));
  const repeated = into.filter((friend) => isIn(bill.people, friend));

  if (missing.length) {
    notInTheBill(missing.map(({ apelido }) => apelido), bill.people);
  }

  if (repeated.length) {
    refuse(`${namesOf(repeated)} já ${repeated.length > 1 ? 'estão' : 'está'} nesta divisão. Para mudar a parte, envie, por exemplo, *${repeated[0].apelido} paga ${plainCents(exampleCents(bill))}*.`, { about: 'repetido' });
  }

  // Na troca, quem entra fica com a parte de quem sai.
  const heir = isSwap && out.length === 1 && into.length === 1 ? into[0] : null;
  const kept = bill.people.flatMap((person) => (!isIn(out, person) ? [person] : heir ? [asPerson(heir, person.rule)] : []));
  const people = only ? only.map((friend) => bill.people.find(({ tag }) => tag === friend.tag) || asPerson(friend))
    : [...kept, ...(heir ? [] : into.map((friend) => asPerson(friend)))];

  return {
    ...bill,
    includePayer: isMeOut ? false : bill.includePayer || isMeIn,
    // Quem foi contado sem nome e agora tem um deixa de ser "outra pessoa".
    outsiders: Math.max(0, bill.outsiders - (heir ? 0 : into.length)),
    own: isMeOut ? null : bill.own,
    people,
  };
}

function withHeadCount(bill, { extras, isNamed, total }, friends) {
  const named = bill.people.length + Number(bill.includePayer);

  if (total !== null && total < named) {
    const all = joinNames([...(bill.includePayer ? ['você'] : []), ...bill.people.map(({ apelido }) => apelido)]);

    refuse(`Você falou em ${total} pessoas, mas a divisão já tem ${named}: ${all}. Para tirar alguém, envie, por exemplo, *tira ${bill.people[0].apelido}*.`);
  }

  // "Entre nós cinco" fala de gente conhecida: os nomes que faltam precisam aparecer.
  if (isNamed && total > named) {
    const missing = total - named;
    const others = friends.filter((friend) => !isIn(bill.people, friend)).slice(0, missing);
    const seats = missing === 1 ? 'mais 1 pessoa' : `mais ${missing} pessoas`;

    refuse(`Você falou em ${total} pessoas, e ${missing === 1 ? 'falta 1 nome' : `faltam ${missing} nomes`}.${
      others.length === missing ? ` Envie com os nomes, como *coloca ${namesOf(others)}*.` : ''} Quem não está por aqui entra assim: *${seats}*.`);
  }

  return { ...bill, outsiders: total !== null ? total - named : bill.outsiders + extras };
}

// As partes que a pessoa disse agora valem mais que as antigas. Quem ganhou uma parte está na conta.
function withRules(bill, rules) {
  return rules.reduce((next, { friend, rule }) => {
    if (!friend) {
      return { ...next, includePayer: true, own: rule };
    }

    return isIn(next.people, friend)
      ? { ...next, people: next.people.map((person) => (person.tag === friend.tag ? { ...person, rule } : person)) }
      : { ...next, outsiders: Math.max(0, next.outsiders - 1), people: [...next.people, asPerson(friend, rule)] };
  }, bill);
}

const equalBill = (bill) => ({ ...bill, own: null, people: bill.people.map((person) => ({ ...person, rule: {} })) });

// "50 cada" fecha com a conta e vira divisão igual. "Cada um me paga 50" e "cobrar 50 de cada" dizem só a parte dos amigos.
function withEach(bill, { parts, ...each }, rules) {
  const forAll = (rule) => ({
    ...bill,
    own: rules.some(({ friend }) => !friend) ? bill.own : null,
    people: bill.people.map((person) => ({ ...person, rule: { ...rule } })),
  });

  if (bill.totalCents === null) {
    return forAll(parts[each.index].rule);
  }

  const seats = { absent: bill.outsiders, friends: bill.people.length, payer: Number(bill.includePayer) };
  const { isPayerOut, problem, rule } = eachShare(each, parts, { cents: bill.totalCents, seats });

  if (problem) {
    const cents = parts[each.index].rule.explicitCents;
    const examples = cents ? [`cada um me paga ${plainCents(cents)}`, `o total é ${plainCents(cents * (seats.absent + seats.friends + seats.payer))}`] : ['divide igual'];

    refuse(problem, { examples });
  }

  return rule ? forAll(rule) : { ...equalBill(bill), includePayer: bill.includePayer && !isPayerOut };
}

const sharesOf = ({ includePayer, outsiders, own, people, totalCents }) => computeShares({
  includePayer,
  outsiders,
  own,
  people: people.map(({ apelido, rule, tag }) => ({ apelido, tag, ...rule })),
  totalCents,
});

// As partes não fecham com a conta: a mensagem diz o que falta e mostra o pedido completo.
function refuseShares(shares, bill, rules) {
  const { error, missing = [] } = shares;
  const changed = rules.map(({ friend }) => (friend ? friend.tag : SPEAKER));
  const share = plainCents(exampleCents(bill));
  const open = bill.people.filter(isOpen);
  const pays = (person) => `${person.apelido} paga ${share}`;

  if (error === 'missing_total') {
    refuse(`Quanto é a parte de ${namesOf(open)}?`, { examples: open.map(pays) });
  }

  if (error === 'missing_part') {
    const isAskedNow = rules.some(({ rule }) => rule.mode === 'restante');
    const others = missing.length ? missing.map(pays).join(', ') : `eu pago ${share}`;

    refuse(`Para saber quanto é o resto, falta a parte de ${missing.length ? namesOf(missing) : 'mais alguém'}.`, {
      examples: isAskedNow ? [`${others} e ${ASKED}`] : [others, `${ASKED} e divide igual`],
    });
  }

  if (error === 'zero_share' && open.length === bill.people.length) {
    refuse('Assim ninguém divide a conta com você. Para mudar, envie, por exemplo, *divide igual*. Para desistir, *cancelar*.');
  }

  if (error === 'zero_share') {
    refuse(`Assim a parte de ${namesOf(open.length ? open : bill.people.filter(({ tag }) => changed.includes(tag)))} fica zerada.`, {
      examples: [...(open.length ? [`${ASKED} e tira ${namesOf(open)}`] : []), `${ASKED} e divide igual`],
    });
  }

  const sum = `As partes somam ${saidSum(shares)}, ${error === 'over_total' ? 'mais' : 'menos'} que o total de ${formatCents(bill.totalCents)}.`;

  if (error === 'over_total') {
    const others = bill.people.filter(({ tag }) => changed.includes(tag)).map(pays);

    refuse(sum, { examples: [...others, ...(changed.includes(SPEAKER) ? [`eu pago ${share}`] : []), `${ASKED} e divide igual`] });
  }

  // Quem acabou de dizer a própria parte não fica com o resto: ele é de um amigo.
  const taker = bill.includePayer && !changed.includes(SPEAKER) ? 'meu' : `de ${bill.people[0].apelido}`;

  refuse(sum, { examples: [`${ASKED} e o resto é ${taker}`, `${ASKED} e divide igual`] });
}

// Refaz a conta. Com só duas pessoas, quem não foi citado fica com o que sobrar: em uma conta de 200, "o João paga 80" deixa
// 120 para quem fala, mesmo que antes ele tivesse dito a própria parte.
function settle(bill, rules) {
  const shares = sharesOf(bill);
  const changed = rules.map(({ friend }) => (friend ? friend.tag : SPEAKER));

  if (shares.error && changed.length === 1 && bill.people.length + Number(bill.includePayer) + bill.outsiders === 2) {
    const open = {
      ...bill,
      own: changed.includes(SPEAKER) ? bill.own : null,
      people: bill.people.map((person) => (changed.includes(person.tag) ? person : { ...person, rule: {} })),
    };
    const again = sharesOf(open);

    if (!again.error) {
      return { bill: open, shares: again };
    }
  }

  return shares.error ? refuseShares(shares, bill, rules) : { bill, shares };
}

// O pagamento e as parcelas andam juntos: no Pix e no débito não há parcela.
function withPayment(draft, { count, mode, payment }) {
  if (!payment && !count && !mode) {
    return draft;
  }

  // "Foi no cartão", sem dizer qual, não troca o cartão que já está na divisão.
  const isSameCard = payment?.tipo === 'cartao' && !payment.cardId && draft.payment?.tipo === 'cartao';
  const paid = payment && !isSameCard ? payment : draft.payment;
  const isCard = paid?.tipo === 'cartao' || (!payment && !paid?.tipo);
  const installments = !isCard || count === 1 ? null : count || draft.installments || null;

  if (count >= 2 && !isCard) {
    refuse(`${METHODS[paid.tipo] ? `No ${METHODS[paid.tipo]}` : 'Fora do cartão'} não tem parcela. Se foi no cartão, envie *foi no cartão em ${count}x*.`);
  }

  if (count > MAX_INSTALLMENTS) {
    refuse(`Consigo dividir em até ${MAX_INSTALLMENTS} parcelas. Envie de novo com ${MAX_INSTALLMENTS} parcelas ou menos.`);
  }

  if (mode && !installments) {
    refuse('Esta conta não está parcelada. Se ela foi parcelada no cartão, envie, por exemplo, *foi no cartão em 3x*.');
  }

  // Sem uma escolha guardada, o bot pergunta se o acerto é por parcela ou pelo total.
  const chosen = mode || (['parcela', 'total'].includes(draft.installmentMode) ? draft.installmentMode : null);

  return { ...draft, installmentMode: installments ? chosen : 'unica', installments, payment: paid };
}

// Cada parcela vira uma cobrança, e nenhuma pode sair zerada.
function refuseTinyInstallments({ installmentMode, installments, participants }) {
  const small = installments && installmentMode !== 'total' ? participants.find(({ cents }) => cents < installments) : null;

  if (small) {
    refuse(`O valor é pequeno demais para ${installments} parcelas: a parte de ${small.apelido} (${formatCents(small.cents)}) daria menos de R$ 0,01 por parcela. Envie menos parcelas, ou *à vista*.`);
  }
}

// "Cobrar 50 do João" não tem conta inteira, pagamento nem parcelas: só quanto cada pessoa deve.
function chargeRules(draft, { count, each, headCount, isEqual, isMeIn, isMeOut, mode, payment, rules, totalCents }) {
  const [first] = draft.participants;
  const isMoney = ({ explicitCents }) => Number.isInteger(explicitCents);
  const isSplit = count || headCount.extras || headCount.total || isEqual || isMeIn || isMeOut || mode || payment;

  if (isSplit || rules.some(({ friend, rule }) => !friend || !isMoney(rule)) || (each && !isMoney(each.parts[each.index].rule))) {
    refuse(`Aqui é só a cobrança do valor de cada pessoa, como *${first.apelido} paga 50*. Para dividir uma compra, envie *cancelar* e depois, por exemplo, *dividir 100 com ${first.apelido}*.`);
  }

  if (totalCents !== null && draft.participants.length > 1) {
    refuse(`${formatCents(totalCents)} é a parte de quem? Envie, por exemplo, *${first.apelido} paga ${plainCents(totalCents)}*.`);
  }

  return totalCents === null ? rules : [...rules, { friend: first, rule: { explicitCents: totalCents } }];
}

function applyTo({ draft, friends }, changes) {
  const { date, each, headCount, isEqual, name, recurring, totalCents } = changes;
  const isCharge = draft.kind === 'charge';
  const rules = isCharge ? chargeRules(draft, changes) : changes.rules;
  const bill = [
    (current) => withPeople(current, changes),
    (current) => (isEqual ? equalBill(current) : current),
    (current) => withRules(current, rules),
    (current) => (totalCents === null || isCharge ? current : { ...current, totalCents }),
    (current) => (headCount.total || headCount.extras ? withHeadCount(current, headCount, friends) : current),
    (current) => (each ? withEach(current, each, rules) : current),
  ].reduce((current, step) => step(current), billFrom(draft));

  if (!bill.people.length) {
    refuse(`Sem ${namesOf(draft.participants)} não sobra ninguém para dividir. Para trocar, envie, por exemplo, *troca ${draft.participants[0].apelido} por* e o nome. Para desistir, *cancelar*.`);
  }

  const { bill: settled, shares } = settle(bill, rules);
  const byTag = new Map(shares.participants.map((person) => [person.tag, person]));
  const { outsiders, outsidersCents, recurring: known, ...rest } = structuredClone(draft);
  const repeats = recurring === undefined ? known : recurring;
  const next = {
    ...withPayment(rest, changes),
    ...(date ? { date } : {}),
    ...(name ? { description: name } : {}),
    includePayer: shares.includePayer ?? settled.includePayer,
    ...(shares.outsiders > 0 ? { outsiders: shares.outsiders, outsidersCents: shares.outsidersCents } : {}),
    own: savedOwn(settled.own),
    // As pessoas continuam na ordem em que apareceram na prévia.
    participants: settled.people.map(({ tag }) => savedPerson(byTag.get(tag))),
    payerCents: shares.payerCents,
    ...(repeats ? { recurring: repeats } : {}),
    totalCents: settled.totalCents,
  };

  refuseTinyInstallments(next);

  return next;
}

// ---- A mensagem ----

const DECORATION = /[*_~`]|\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}\u200d\ufe0f]/gu;
// Uma palavra onde deveria estar um nome: "tira o marcos", "coloca minha mãe também", "o marcos paga 50".
const RELATIVES = '(?:avo|chefe|colega|cunhad[oa]|espos[oa]|filh[oa]|irma|irmao|mae|marido|mulher|namorad[oa]|net[oa]|noiv[oa]|pai|prim[oa]|sobrinh[oa]|sogr[oa]|ti[oa]|vizinh[oa])';
const A_NAME = `(?<name>(?:meu|minha) ${RELATIVES}|[a-z]{2,})`;
const NAME_SPOTS = [
  `(?:${PUT}|${DROP}|faltou|esqueci)(?: d?[oae])? ${A_NAME}`,
  `(?:${CHANGE}|substitui|substitua) (?:[oa] )?${A_NAME} (?:pel[oa]|por)`,
  `(?:${CHANGE}|substitui|substitua) (?:[oa] )?[a-z]+ (?:pel[oa]|por) ${A_NAME}`,
  `(?:sem [oa]|com [oa]|parte d[oae]|cota d[oae]) ${A_NAME}`,
  `(?:com|entre) (?:[^ ]+ ){1,6}e(?: [oa])? ${A_NAME}`,
  `(?:so|somente|apenas) (?:com|entre) (?:[oa] )?${A_NAME}`,
  `(?:[oa] )?${A_NAME} (?:paga|fica com|ficou com|vai pagar|entra com|nao participou|nao entra|nao paga|tambem)`,
].map((source) => new RegExp(`(?<=^| )${source}(?= |$)`, 'g'));
// O bot tem outros assuntos, e "coloca lembrete" não fala de uma pessoa.
const NOT_PEOPLE = /^(?:alguem|aluguel|almoco|amig[oa]s?|avisos?|bonus|cadastro|caixinha|cartoes|categorias?|codigo|comida|comprovante|contas?|contatos?|convite|economia|extrato|faturas?|foto|gastos?|jantar|lancamentos?|lembretes?|limites?|lista|loja|mercado|metas?|musica|nada|numero|orcamento|otim[oa]|perfil|pin|poupanca|renda|reservas?|resumo|salario|saldo|senha|tag|telefone|vencimento|whatsapp|zap)$/;

function isNameLike(word) {
  return !GLUE.has(word) && !STOP_WORDS.has(word) && !NOT_A_NAME.has(word) && !TOPICS[word] &&
    ![FEES, HELP_TOPICS, NOT_A_PERSON, NOT_PEOPLE, PAID_BY].some((pattern) => pattern.test(word));
}

function strangersIn(text, { cards, draft, friends }) {
  const { tokens } = readPhrase(text, { cards, friends: [...friends, ...draft.participants], isSplit: true });
  const line = wordsOf(tokens).join(' ');

  return NAME_SPOTS.flatMap((pattern) => [...line.matchAll(pattern)]).flatMap(({ 0: found, groups: { name }, index }) => {
    const words = name.split(' ');
    const at = line.slice(0, index + found.lastIndexOf(name)).split(' ').length - 1;
    const said = tokens.slice(at, at + words.length);

    return isNameLike(words[words.length - 1]) && said.every(({ who }) => !who) ? [said.map(({ original }) => original).join(' ')] : [];
  });
}

// O que a mensagem pede para a prévia: { draft }, { refusal } ou null.
function answerTo(typed, context) {
  try {
    const changes = changesIn(readCorrection(typed, context));

    return changes && { draft: applyTo(context, changes) };
  } catch (error) {
    if (error instanceof Refusal) {
      return { refusal: error };
    }

    throw error;
  }
}

// "Coloca o marcos também": se a frase só faz sentido com essa palavra sendo um amigo, ela é um nome que não está na lista.
function strangerAnswer(text, context) {
  const as = (name) => answerTo(text, { ...context, friends: [...context.friends, { apelido: name, tag: `?${name}` }] });
  const name = strangersIn(text, context).find(as);
  const { refusal } = (name && as(name)) || {};

  return !name ? null : refusal?.about === 'ausente' ? { refusal } : { refusal: new Refusal(unknownFriend(name, context.draft)) };
}

const PRONOUN = /(?<!\p{L})(d?)el[ea](?!\p{L})/giu;
const MAX_TRIES = 10;

// "Ela paga 50", com uma pessoa só na divisão, é ela. Com mais de uma, e em "coloca ela", o bot pergunta o nome.
function pronounAnswer(text, context) {
  const { draft, friends } = context;
  const { ambiguous, matches } = findFriendMentions(text, [...friends, ...draft.participants], { requireVerb: false });
  const as = ({ apelido }) => text.replace(PRONOUN, (_, of) => `${of ? 'de ' : ''}${apelido}`);
  const [first, ...others] = draft.participants;

  if (as(first) === text || matches.length || ambiguous.length) {
    return null;
  }

  const answer = answerTo(as(first), context);

  if (!answer || (!others.length && answer.refusal?.about !== 'repetido')) {
    return answer && { ...answer, typed: as(first) };
  }

  const people = [...draft.participants, ...friends.filter((friend) => !isIn(draft.participants, friend))].slice(0, MAX_TRIES);
  const named = people.map(as).find((phrase) => answerTo(phrase, context)?.draft);

  return { refusal: new Refusal('Não sei quem é "ele" ou "ela". Envie com o nome da pessoa.', { examples: named ? [named] : [] }) };
}

// A prévia continua como estava, então o exemplo precisa funcionar nela: só aparece o que dá certo de verdade.
function messageOf({ examples, message }, typed, context) {
  const said = typed.replace(/[\s.,;!?]+$/, '');
  const found = examples.map((example) => example.replace(ASKED, () => said)).filter((example) => answerTo(example, context)?.draft).slice(0, 2);

  if (found.length) {
    return `${message} Exemplo: ${found.map((example) => `*${example}*`).join(' ou ')}.`;
  }

  return examples.length ? `${message} Envie tudo em uma mensagem, com a parte de cada pessoa.` : message;
}

// Lê uma correção escrita enquanto a prévia está na tela. Volta { draft } com as partes refeitas, { error } com o que enviar
// quando a correção é ambígua ou não fecha, ou null quando a mensagem não fala da divisão. O rascunho recebido não muda.
function adjustSplitDraft(draft, typed, { cards = [], friends = [], todayIso } = {}) {
  const text = String(typed || '').normalize('NFC').replace(DECORATION, ' ').replace(/[^\S\n]+/g, ' ').trim();
  const context = { cards, draft, friends, todayIso };
  // "Pode tirar o Pedro?" é um pedido; "quanto o João paga?" é uma pergunta.
  const isQuestion = /\?\s*$/.test(text) && !POLITE.test(foldText(text));

  if (!text || isQuestion || !draft?.participants?.length || text.length > MAX_LENGTH || text.split(/\s+/).length > MAX_WORDS) {
    return null;
  }

  const answer = pronounAnswer(text, context) || answerTo(text, context) || strangerAnswer(text, context);

  return answer?.refusal ? { error: messageOf(answer.refusal, answer.typed || text, context) } : answer && { draft: answer.draft };
}

module.exports = { adjustSplitDraft };
