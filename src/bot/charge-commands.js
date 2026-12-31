'use strict';

const { normalizedCommand, parsePositiveMoney } = require('./finance-utils');
const { tokenize } = require('./friend-matcher');

// O que a pessoa pede ou responde sobre as contas com os amigos, do jeito que ela escreve. Aqui só se lê a frase:
// quem sabe se existe mesmo uma cobrança para ela é obligation-service.js. Marcas que vão junto da leitura:
//   natural   "aceito", "chegou": não diz de qual cobrança, só vale quando dá para saber
//   soft      também pode ser outro assunto: sem cobrança para ela, a frase segue para o resto do bot
const MONEY = '(?:r\\$\\s*)?\\d{1,3}(?:\\.\\d{3})*(?:,\\d{1,2})?|(?:r\\$\\s*)?\\d+(?:[.,]\\d{1,2})?';
const CHARGE_INDEX = '(?:cobranca|conta|numero|n|#)?\\s*(\\d{1,3})';

function parseIndex(command) {
  const match = command.match(/\b(?:cobranca|#)\s*(\d{1,3})\b/) || command.match(/#(\d{1,3})\b/);

  return match ? Number(match[1]) : null;
}

function parseReason(original) {
  const match = String(original || '').match(/\b(?:motivo|porque|pois)\s*:?\s*(.+)$/i);

  return match ? match[1].trim().slice(0, 140) : '';
}

const amountOf = (text) => (text ? parsePositiveMoney(text) : null);
const cleanName = (name) => String(name || '').replace(/^(?:o|a)\s+/, '').trim();
const PRONOUN = /^(?:el[ea]|essa pessoa)$/;
// "Ele me mandou 20": a pessoa é a da última conta, e quem decide é a conversa.
const personOf = (name) => (PRONOUN.test(cleanName(name)) ? { name: null, pronoun: true } : { name: cleanName(name) });

// "30 daqueles 100", "30 dos 100 que ele devia": quanto foi agora e de quanto a pessoa está falando.
const PART_OF = `(?:\\s+(?:d(?:aqueles|esses|os|aquele|esse)|de um total de)\\s+(${MONEY})(?:\\s+reais)?(?:\\s+que\\s+.+)?)?`;

// "O resto", "o que faltava": quanto falta quem sabe é a conta.
const LEFT = /^(?:o )?(?:resto|restante|saldo|que (?:ainda )?(?:falta|faltava|faltou|sobrou))\b/;

function parsePaymentForms(command, { bareVerbs, connectors, friendVerbs }) {
  let match = command.match(new RegExp(`^${bareVerbs}(?:\\s+(?:a\\s+)?cobranca)?$`));

  if (match) {
    return { amount: null, index: null, name: null };
  }

  match = command.match(new RegExp(`^${bareVerbs}\\s+(?:a\\s+)?metade$`));

  if (match) {
    return { amount: null, half: true, index: null, name: null };
  }

  match = command.match(new RegExp(`^${bareVerbs}\\s+(?:a\\s+)?(cobranca\\s+|#)?(\\d{1,3})$`));

  if (match) {
    // "recebi 2" (legado) indica o número da cobrança; se não existir, vira valor.
    return { ambiguousNumber: !match[1], amount: null, index: Number(match[2]), name: null };
  }

  match = command.match(new RegExp(`^${bareVerbs}\\s+(${MONEY})(?:\\s+reais)?(?:\\s+(?:da|na|de)\\s+cobranca\\s+(\\d{1,3}))?$`));

  if ((match && /r\$|[.,]\d{1,2}$|reais/.test(match[0])) || (match && match[2])) {
    return { amount: amountOf(match[1]), index: match[2] ? Number(match[2]) : null, name: null };
  }

  match = command.match(new RegExp(`^${bareVerbs}\\s+(${MONEY})(?:\\s+reais)?\\s+(?:d(?:aqueles|esses|os))\\s+(${MONEY})(?:\\s+reais)?$`));

  if (match) {
    return { amount: amountOf(match[1]), index: null, name: null, of: amountOf(match[2]) };
  }

  match = command.match(new RegExp(`^${friendVerbs}(?:\\s+(${MONEY})(?:\\s+reais)?)?${PART_OF}\\s+${connectors}\\s+(.+)$`));

  if (match && !/\d/.test(match[3]) && !LEFT.test(match[3])) {
    return { amount: amountOf(match[1]), index: null, ...personOf(match[3]), ...(match[2] ? { of: amountOf(match[2]) } : {}) };
  }

  return null;
}

// "Paguei o cinema pra Bia", "fiz o pix do almoço", "paguei 20 do almoço pra Ana", "quitei tudo com a Ana": a conta e
// a pessoa vêm em qualquer ordem, e quem sabe se existe uma conta assim é o quadro. Marcas da leitura:
//   about     o resto da frase, que precisa ser todo explicado por uma conta em aberto
//   all       "tudo", "as contas", "o resto"
//   left      "o resto", "o que faltava": fala de uma conta que já foi paga em parte
//   sure      a frase só pode ser sobre um acerto ("cobrança", "minha parte", "pix"); sem isso, o bot confirma
// Palavras que ligam a frase, sem dizer de qual conta ela fala.
const LINKS = new Set(('a as ao aos cobranca cobrancas com conta contas da das de do dos em eu falta faltava faltou ja la minha minhas na no nas nos o os ' +
  'ontem metade para parte pela pelo pix pra pras pro pros que devia devo hoje agora restante resto saldo sobrou toda todas todo tudo').split(' '));
const subjectWords = (text) => tokenize(text).filter((word) => !LINKS.has(word));
const SETTLED = new RegExp(`^(?:eu\\s+)?(?:ja\\s+)?(paguei|quitei|acertei|zerei|devolvi|(?:fiz|mandei)\\s+(?:o|um)\\s+pix|transferi|mandei)\\s+(?:(?:de|os|uns)\\s+)?(?:(${MONEY})(?:\\s+reais)?\\s+)?(.+)$`);
const GOT_FOR = new RegExp(`^(?:(?:ja\\s+)?recebi|(.+?)\\s+(?:ja\\s+)?me\\s+(?:pagou|transferiu|mandou|devolveu|acertou|fez (?:o|um) pix(?: de)?))\\s+(?:(?:os|uns)\\s+)?(?:(${MONEY})(?:\\s+reais)?\\s+)?(.+)$`);

function readSettled(verb, amount, rest) {
  const isShare = /\bcobranca\b|\bminha parte\b/.test(rest);
  const left = LEFT.test(rest);
  const all = left || /^(?:tudo|todas?|as contas|as cobrancas|a conta toda)\b/.test(rest);

  return {
    about: rest,
    amount: amountOf(amount),
    index: null,
    name: null,
    // "Paguei 50 de mercado" e "paguei 50 no mercado" são gastos: só "50 do mercado" fala de uma conta que já existe.
    sure: isShare || /pix|transferi|devolvi|zerei|quitei|acertei/.test(verb),
    ...(all ? { all: true } : {}),
    ...(left ? { left: true } : {}),
    ...(amount && !/^d[oa]s?\b/.test(rest) ? { loose: true } : {}),
  };
}

// ─── A CONTA DITA PELO NOME ───────────────────────────────
// "Contestar o mercado, foi 60", "recusar a do Carlos porque não fui": o nome da conta vem antes do valor e do motivo.
const REASON_TAIL = /(?:,|\s(?:motivo|porque|por que|pq|pois|ja que|valor|na verdade|o certo|minha parte)\b).*$/;
const VALUE_TAIL = /(?:\s(?:o|certo|era|eram|foi|seria|deu|e|eh|sao|para|pra|por|so|de|uns|r\$))*\s(?:r\$ ?)?\d.*$/;
const THIS_ONE = /^(?:(?:ess[ae]|est[ae]|aquel[ae]|isso|isto|aqui|ai|sim|mesmo|[ao]|cobranca|conta|divida)(?: |$))+/;

function topicOf(text) {
  const topic = ` ${text}`.replace(/^(?: o)? valor d[aeo]s? /, ' ').replace(REASON_TAIL, '').replace(VALUE_TAIL, '').trim().replace(THIS_ONE, '');

  return subjectWords(topic).length ? topic : '';
}

// A frase cita uma conta: é esta? `label` é o nome dela com o de quem está do outro lado.
function speaksOf(label, about) {
  const names = new Set(tokenize(label));

  return subjectWords(about).every((word) => names.has(word));
}

// ─── DESISTIR DE UMA COBRANÇA ─────────────────────────────
// "Cancela a cobrança do uber", "desfazer a divisão da pizza", "não quero mais cobrar o Carlos". Só vale quando a frase fala de cobrança,
// divisão ou dívida: "cancelar mercado" é um gasto, e "cancelar Netflix", uma assinatura. Marcas da leitura:
//   all       a conta inteira, com todo mundo ("as cobranças da pizza", "a divisão")
//   isSplit   a frase disse "divisão": sem nome, é a última que a pessoa fez
const GIVE_UP = '(?:cancel(?:ar?|e)|apag(?:ar?|ue)|exclu(?:ir?|a)|remov(?:er?|a)|retir(?:ar?|e)|tir(?:ar?|e)|desfa(?:zer|z|ca)|esque(?:cer?|ca)|perdo(?:ar?|e)|anul(?:ar?|e))';
const CANCEL = new RegExp(`^(?:(?:eu )?(?:quero|queria|preciso|pode|vou|gostaria de|da pra|da para|tem como) )?${GIVE_UP} ` +
  '((?:(?:todas?|todos|as?|os?|ess[ae]s?|aquelas?|minhas?|meus?) )*)(cobrancas?|dividas?|divis(?:ao|oes)|rateios?)(?: (.+))?$');
const NOT_CHARGING = /^(?:eu )?nao (?:quero|vou|preciso)(?: mais)? cobrar(?: mais)?(?: nada)?(?: (.+?))?(?: mais)?$/;
const NO_NEED = /^(?:o |a )?(.+?) nao (?:precisa|vai precisar)(?: mais)?(?: me)? pagar(?: mais)?(?: (?:o |a |por |pel[oa] )?(.+))?$/;

function readCancel(command) {
  const [asked, before, thing, rest] = command.match(CANCEL) || [];

  if (asked) {
    const about = (rest || '').trim();
    const [index] = thing === 'cobranca' && about.match(/^\d{1,3}$/) || [];
    const isSplit = /^(?:divis|rateio)/.test(thing);

    return {
      about: index ? '' : about, action: 'cancel', index: index ? Number(index) : null,
      ...(isSplit || /s$/.test(thing) || /\btod[ao]s\b/.test(before) ? { all: true } : {}),
      ...(isSplit ? { isSplit } : {}),
      // "Apagar a dívida do cartão" fala das dívidas da própria pessoa.
      ...(/^divida/.test(thing) ? { soft: true } : {}),
    };
  }

  const [waived, who, about] = command.match(NO_NEED) || [];
  const [stopped, whom] = command.match(NOT_CHARGING) || [];

  return waived ? { about: about || '', action: 'cancel', all: true, index: null, ...personOf(who), soft: true }
    : stopped ? { about: '', action: 'cancel', all: true, index: null, ...(whom ? personOf(whom.replace(/^(?:d[oa]s?|o|a|para|pra|pro) /, '')) : { name: null, pronoun: true }), soft: true } : null;
}

// ─── VER ──────────────────────────────────────────────────
const PENDING = /^(?:(?:ver |mostrar |quais (?:sao )?)?(?:as )?(?:minhas )?pendencias|pendentes?|(?:eu )?tenho (?:alguma |algo |alguma coisa |alguma conta |alguma cobranca )?pendentes?|(?:eu )?tenho (?:alguma )?pendencias?|o que (?:e que )?(?:eu )?tenho (?:de )?pendente|o que (?:esta|ta|ficou) pendente|central de pendencias|tem (?:algo|alguma coisa) (?:pendente|esperando)(?: (?:pra|para) mim)?)$/;
const LISTS = [
  [/^(?:cobrancas|minhas cobrancas|(?:minhas )?contas com (?:os )?(?:meus )?amigos|acertos|meus acertos)$/, {}],
  [/^(?:cobrancas recebidas|a pagar|valores a pagar|o que (?:eu )?tenho a pagar|quanto (?:eu )?devo|(?:para|pra) quem (?:eu )?devo|quem (?:eu )?devo|quanto (?:eu )?devo (?:para|pros|aos) (?:os )?(?:meus )?amigos)$/, { role: 'devedor' }],
  [/^(?:cobrancas enviadas|a receber|valores a receber|o que (?:eu )?tenho a receber|quem (?:esta |ta )?me dev(?:e|endo)|quem (?:e que )?me deve|quanto (?:e que )?me devem|quanto (?:eu )?tenho a receber(?: dos (?:meus )?amigos)?|(?:o que|quanto)(?: ainda)? falta(?: (?:eu|para eu|pra eu|pra mim))? receber(?: dos (?:meus )?amigos)?)$/, { role: 'credor' }],
  [/^(?:cobrancas|pagamentos|contas) (?:aguardando|esperando|para|pra|a) confirm(?:acao|ar)$|^(?:confirmacoes pendentes|pagamentos (?:para|pra|a) confirmar)$/, { filter: 'confirmacao' }],
  [/^(?:minhas )?cobrancas (?:vencidas|atrasadas|em atraso)$/, { filter: 'vencidas' }],
  [/^(?:meus )?pagamentos pendentes$/, { filter: 'pagamentos' }],
  [/^cobrancas (?:aguardando|esperando) (?:o )?(?:meu )?aceite$|^(?:cobrancas|contas) (?:para|pra|a) (?:aceitar|responder)$/, { filter: 'aceite' }],
];
const SPLITS = /^(?:(?:minhas |ver (?:as )?(?:minhas )?)?divisoes|(?:as )?contas (?:que (?:eu )?(?:ja )?dividi|divididas)|(?:o que|quais contas) (?:eu )?(?:ja )?dividi)$/;
const HISTORY = /^(?:ver (?:o )?)?(?:meu )?historico (?:de pagamentos?|d[ae]s? cobrancas?|d[oe]s? (?:acertos|pagamentos))(?: (?:com|d[oae]) (?:o |a )?(\D+))?$|^(?:meus )?pagamentos (?:feitos|recebidos|confirmados)$/;

// "Quanto eu devo pro Carlos?", "o Carlos me deve algo?", "como estão as contas com o Carlos?". Sem uma palavra de
// pergunta, "tô devendo pro Carlos" é o começo de uma conta nova, e só a interrogação diz que não.
const I_OWE = '(?:ainda )?(?:devo|(?:estou|to|tou) devendo)(?: ainda)?';
const OWES = '(?:ainda )?(?:me dev(?:e|em)|(?:est(?:a|ao)|t(?:a|ao)) me devendo)(?: ainda)?';
const HOW_MUCH = '(?:quanto|algo|alguma coisa|algum dinheiro|alguma grana)';
const TO_WHOM = '(?:para|pra|pro|ao|a|com)(?: [oa])?';
const WITH_PERSON = [
  ['devedor', new RegExp(`^(?:quanto|o que|oq)(?: e que| que)? (?:eu )?${I_OWE} ${TO_WHOM} (\\D+)$`)],
  ['devedor', new RegExp(`^(?:sera que )?(?:eu )?${I_OWE} ${HOW_MUCH} ${TO_WHOM} (\\D+)$`)],
  ['devedor', new RegExp(`^(?:sera que )?(?:eu )?${I_OWE} ${TO_WHOM} (\\D+?) ${HOW_MUCH}$`)],
  ['devedor', new RegExp(`^(?:sera que )?(?:eu )?${I_OWE} ${TO_WHOM} (\\D+)$`), true],
  ['devedor', new RegExp(`^(?:sera que )?(?:eu )?tenho (?:que pagar )?${HOW_MUCH} (?:para|pra) pagar ${TO_WHOM} (\\D+)$`)],
  ['credor', new RegExp(`^(?:quanto|o que|oq)(?: e que| que)? (?:[oa] )?(\\D+?) ${OWES}$`)],
  ['credor', new RegExp(`^(?:sera que )?(?:[oa] )?(\\D+?) ${OWES} ${HOW_MUCH}$`)],
  ['credor', new RegExp(`^(?:sera que )?(?:[oa] )?(\\D+?) ${OWES}$`), true],
  ['credor', /^(?:quanto|o que) (?:eu )?tenho (?:a|para|pra) receber d[oae] (\D+)$/],
  [null, /^(?:como|quais|qual)(?: e que)?(?: (?:e|esta|estao|ta|tao|sao|ficou|ficaram|anda|andam))? (?:as |a |o )?(?:minhas? |nossas? |meu )?(?:contas?|situacao|saldo|acertos?|dividas?) (?:com|entre (?:eu|mim) e) (?:[oa] )?(\D+)$/],
];
// "Quanto o Carlos já me pagou?", "quanto eu paguei pra Ana?", "quem me pagou?": o que já foi acertado.
const PAID_ME = '(?:ja )?me (?:pagou|pagaram|devolveu|devolveram|transferiu|transferiram|mandou|mandaram)(?: de volta)?';
const PAYMENTS_WITH = [
  ['credor', new RegExp(`^quem(?: e que)? ${PAID_ME}$`)],
  ['credor', new RegExp(`^(?:quanto|o que|quais contas)(?: e que| que)? (?:[oa]s? )?(\\D+?) ${PAID_ME}$`)],
  ['credor', new RegExp(`^quanto ${PAID_ME}$`)],
  ['devedor', new RegExp(`^(?:quanto|o que|quais contas)(?: e que| que)? (?:eu )?(?:ja )?(?:paguei|devolvi|transferi|mandei) ${TO_WHOM} (\\D+)$`)],
  [null, /^(?:(?:ver|mostrar) )?(?:os )?(?:meus )?pagamentos (?:d[oae]|com)(?: [oa])? (\D+)$/],
];
// "Quanto eu devo pro banco?" não é com amigos: sem uma pessoa conhecida, a frase segue para quem entende de dívidas.
function readWithPerson(command, isQuestion) {
  for (const [role, pattern] of PAYMENTS_WITH) {
    const match = command.match(pattern);

    if (match) {
      return { action: 'history', name: /^(?:os )?(?:meus )?amigos$/.test(match[1] || 'amigos') ? null : cleanName(match[1]), role, soft: true };
    }
  }

  for (const [role, pattern, needsMark] of WITH_PERSON) {
    const [, name] = (!needsMark || isQuestion) && command.match(pattern) || [];

    if (name && !/^(?:quem|alguem|voce|ninguem|ele|ela|eles|elas)$/.test(name) && !/^(?:os )?(?:meus )?amigos$/.test(name)) {
      return { action: 'list_with', name: cleanName(name), ...(role ? { role } : {}), soft: true };
    }
  }

  return null;
}

function readList(command, isQuestion = false) {
  if (PENDING.test(command)) {
    return { action: 'pending' };
  }

  const [, extra] = LISTS.find(([pattern]) => pattern.test(command)) || [];

  if (extra) {
    return { action: 'list', ...extra };
  }

  if (SPLITS.test(command)) {
    return { action: 'splits' };
  }

  const history = command.match(HISTORY);

  if (history) {
    return { action: 'history', name: history[1] ? cleanName(history[1]) : null };
  }

  const withName = command.match(/^(?:cobrancas|extrato|pendencias|historico|contas|acertos)\s+com\s+(.+)$/);

  if (withName) {
    return { action: 'list_with', name: cleanName(withName[1]) };
  }

  const person = readWithPerson(command, isQuestion);

  if (person) {
    return person;
  }

  const one = command.match(/^(?:(?:ver |mostrar |quero ver )?(?:os )?detalhes(?: d[ae])?|ver|abrir|mostrar|historico d[ae])\s+(?:a\s+)?cobranca\s+(\d{1,3})$|^cobranca\s+(\d{1,3})$|^detalhes\s+(\d{1,3})$/);

  return one ? { action: 'details', index: Number(one[1] || one[2] || one[3]) } : null;
}

// ─── O VALOR CERTO ────────────────────────────────────────
// "Minha parte era 50", "o certo é 50", "contesto, era 50". Por parcela só quando a pessoa diz.
const RIGHT_VALUE = new RegExp(`\\b(?:minha parte|a minha|meu|o (?:valor )?certo|(?:o )?valor(?: certo| correto)?|na verdade|sugiro|sugestao)\\b[^\\d]{0,24}?(${MONEY})(?:\\s+reais)?(?:\\s+(por (?:mes|parcela)|cada parcela|no total|ao todo))?`);
const WAS_VALUE = new RegExp(`\\b(?:era|foi|seria|deu|e|eh|sao|eram)\\s+(?:so\\s+|de\\s+|uns\\s+)?(${MONEY})(?:\\s+reais)?(?:\\s+(por (?:mes|parcela)|cada parcela|no total|ao todo))?`);
const perOf = (text) => (/mes|parcela/.test(text || '') ? 'parcela' : text ? 'total' : null);

// O valor dentro da frase, sem confundir com o número da cobrança.
function readValue(command) {
  const plain = command.replace(/\b(?:cobranca|#)\s*\d{1,3}\b/g, ' ').replace(/\s+/g, ' ').trim();
  const match = plain.match(RIGHT_VALUE) || plain.match(WAS_VALUE) || plain.match(new RegExp(`(${MONEY})(?:\\s+reais)?(?:\\s+(por (?:mes|parcela)|cada parcela|no total|ao todo))?$`));

  return match ? { amount: amountOf(match[1]), per: perOf(match[2]) } : { amount: null, per: null };
}

const CONTEST = /^(?:(?:eu )?(?:quero|queria|vou|preciso) )?contest(ar|o)\b,?(?: (?:a )?cobranca (\d{1,3})\b| (\d{1,3})\b(?![.,]\d| reais))?(.*)$/;

function readContest(command, original) {
  const [asked, ending, index, bare, rest] = command.match(CONTEST) || [];

  if (asked) {
    const { amount, per } = readValue(rest.replace(/\b(?:motivo|porque|pois)\b.*$/, ''));
    const about = index || bare ? '' : topicOf(rest.trim());

    return {
      ...(about ? { about } : {}),
      action: 'contest',
      // "Contestar 1" é o número da lista. Sem esse número na lista, é o valor.
      ...(bare && !amount ? { ambiguousNumber: true } : {}),
      index: index || bare ? Number(index || bare) : null,
      reason: parseReason(original),
      suggested: amount,
      ...(per ? { per } : {}),
      ...(ending === 'o' ? { soft: true } : {}),
    };
  }

  // "Minha parte era 50" não diz "cobrança", mas só pode ser sobre uma conta dividida.
  if (/^(?:nao,? )?(?:mas )?(?:a )?minha parte (?:nao (?:e|eh|era|foi) (?:ess[ea]|isso|tudo isso),? )?(?:(?:na verdade )?(?:e|eh|era|foi|seria|deu|devia ser|deveria ser|tinha que ser)|na verdade|so)\b/.test(command)) {
    const { amount, per } = readValue(command);

    return amount ? { action: 'contest', index: null, own: true, reason: parseReason(original), suggested: amount, ...(per ? { per } : {}) } : null;
  }

  return null;
}

// Quem cobrou muda o valor: "mudar a cobrança 2 para 50", "a parte do Gabriel é 50".
function readProposal(command, original) {
  const change = command.match(new RegExp(`^(?:mudar|alterar|corrigir|trocar|atualizar|ajustar|reduzir|baixar|aumentar)\\s+(?:o\\s+valor\\s+(?:d[ae]\\s+)?)?(?:a\\s+)?cobranca\\s+(.+?)\\s+(?:para|pra|por)\\s+(${MONEY})(?:\\s+reais)?(?:\\s+(por (?:mes|parcela)|cada parcela|no total|ao todo))?(?:\\s+(?:motivo|porque|pois)\\b.*)?$`));

  if (change) {
    const byNumber = /^\d{1,3}$/.test(change[1]);

    return {
      about: byNumber ? '' : change[1], action: 'propose', amount: amountOf(change[2]), index: byNumber ? Number(change[1]) : null,
      per: perOf(change[3]), reason: parseReason(original),
    };
  }

  const part = command.match(new RegExp(`^(?:na verdade,? )?a parte d(?:o|a|e)\\s+(\\D+?)\\s+(?:na verdade\\s+)?(?:e|eh|era|foi|seria|deu)\\s+(?:so\\s+|de\\s+)?(${MONEY})(?:\\s+reais)?(?:\\s+(por (?:mes|parcela)|cada parcela|no total|ao todo))?$`));

  return part ? { about: '', action: 'propose', amount: amountOf(part[2]), index: null, name: cleanName(part[1]), per: perOf(part[3]), reason: '', soft: true } : null;
}

// "Vou pagar o Carlos amanhã". Sem o nome, só vale logo depois do aviso, e quem lê é a mesa de avisos.
const PROMISE = /^(?:eu )?(?:so )?(?:vou (?:conseguir )?(?:te )?(?:pagar|acertar|transferir|mandar(?: o pix)?|fazer o pix)|(?:te )?pago|acerto|pagarei|faco o pix|mando o pix|(?:consigo|posso) (?:te )?pagar)\b\s*(.*)$/;

function readPromise(command) {
  const match = command.match(PROMISE);

  return match ? { rest: match[1] } : null;
}

// "Confirmar o pagamento do Carlos", "confirmo que recebi 40 da Bia": o mesmo que "recebi", dito para o aviso.
const CONFIRMING = /^(?:(?:quero|pode|vou)\s+)?confirm(?:ar|o|a)\s+(?:(?:o\s+)?(?:recebimento|pagamento|pix)|que\s+(?:ja\s+)?recebi(?:\s+o\s+(?:pagamento|pix))?)(?:\s+de(?=\s+(?:r\$\s*)?\d))?(?=$|\s)/;

// ─── A FRASE INTEIRA ──────────────────────────────────────
function parseObligationCommand(text) {
  const original = String(text || '').trim();
  const command = normalizedCommand(original);
  const list = readList(command, /\?\s*$/.test(original));
  let match;

  if (list) {
    return list;
  }

  // Comando antigo "marcar cobrança N como paga": segue o fluxo de confirmação.
  match = command.match(/^marcar\s+(?:a\s+)?cobranca\s+(\d{1,3})\s+como\s+paga$/) ||
    command.match(/^marcar\s+como\s+paga\s+(\d{1,3})$/);

  if (match) {
    return { action: 'mark_paid_auto', index: Number(match[1]) };
  }

  match = command.match(/^(?:cobrar novamente|lembrar|cobrar de novo|(?:re)?enviar (?:um )?lembrete(?: (?:para|pro|pra))?|mandar (?:um )?lembrete(?: (?:para|pro|pra))?)\s+(?:o\s+|a\s+|para\s+)?(.+)$/);

  if (match) {
    const index = parseIndex(match[1]);

    // "Lembrar Carlos" também pode ser um pedido sobre uma conta: sem cobrança aberta para ele, a frase segue adiante.
    return { action: 'remind', index, name: index ? null : match[1], ...(!index && /^lembrar\b/.test(command) ? { soft: true } : {}) };
  }

  // "Cobrar o Carlos de novo" e "cobrar Carlos", sem valor: havendo cobrança aberta para ele, é o lembrete dela.
  match = command.match(/^cobrar\s+(?:o\s+|a\s+)?(\D+?)(?:\s+(?:de novo|novamente|outra vez|mais uma vez))?$/);

  if (match) {
    return { action: 'remind', index: null, name: match[1], soft: true };
  }

  if (/^(?:silenciar|desligar|desativar|parar|tirar)\s+(?:os\s+|de\s+(?:mandar|enviar)\s+)?lembretes?\b|^(?:parar?|pare) de (?:me )?lembrar(?:\s+(?:d[ae]s?\s+)?cobrancas?\b.*)?$|^nao (?:quero|precisa)(?: (?:mais|receber|de))* lembretes?$/.test(command)) {
    return { action: 'silence', index: parseIndex(command), value: true };
  }

  if (/^(?:reativar|ativar|ligar|religar)\s+(?:os\s+)?lembretes?\b/.test(command)) {
    return { action: 'silence', index: parseIndex(command), value: false };
  }

  if (/^(nao recebi|ainda nao recebi)\b/.test(command)) {
    return { action: 'deny_receipt', index: parseIndex(command) };
  }

  match = command.match(/^(aprovar|aceitar|aceito)\s+(?:a\s+)?sugestao(?:\s+(?:da\s+)?(?:cobranca\s+)?(\d{1,3}))?$/);

  if (match) {
    return { action: 'approve_suggestion', index: match[2] ? Number(match[2]) : null };
  }

  match = command.match(/^manter\s+(?:a\s+)?cobranca\s+(\d{1,3})$/);

  if (match) {
    return { action: 'keep', index: Number(match[1]) };
  }

  // "Aceitar 1" e "aceitar cobrança": sem o número, vale a cobrança que estiver esperando resposta.
  match = command.match(/^aceitar(?:\s+(?:a\s+)?(cobranca))?(?:\s+(\d{1,3}))?$/);

  if (match && (match[1] || match[2])) {
    return { action: 'accept', index: match[2] ? Number(match[2]) : null };
  }

  if (/^aceit(?:ar|o)\s+(?:todas?(?: as cobrancas)?|tudo)$/.test(command)) {
    return { action: 'accept', all: true, index: null };
  }

  if (/^(?:eu )?(?:recus(?:ar|o)|rejeit(?:ar|o)|nao aceito)\s+(?:todas?(?: (?:as cobrancas|elas))?|tudo|nenhuma(?: (?:delas|cobranca))?)(?=$|\s+(?:motivo|porque|pois)\b)/.test(command)) {
    return { action: 'refuse', all: true, index: null, reason: parseReason(original) };
  }

  match = command.match(/^recusar(?:\s+(?:a\s+)?(cobranca))?(?:\s+(\d{1,3})\b|(?=$|\s+(?:motivo|porque|pois)\b))/);

  if (match && (match[1] || match[2])) {
    return { action: 'refuse', index: match[2] ? Number(match[2]) : null, reason: parseReason(original) };
  }

  // "Aceitar a do Carlos", "não reconheço o cinema", "recusar o cinema porque não fui". Sem o artigo, "aceitar Carlos" também pode
  // ser um convite de amizade: aí só vale o nome da conta ("aceitar mercado").
  match = command.match(/^(?:(?:eu )?(?:quero|queria|vou|pode) )?(aceitar|aceito|recusar|recuso|rejeito|nao (?:aceito|reconheco)) ((?:[ao]|ess[ae]) )?((?:cobranca |conta )?)(.+)$/);

  if (match && !/^(?:motivo|porque|pois)\b/.test(match[4])) {
    const about = topicOf(match[4]);

    if (about && !/^(?:(?:[oa]s?|d[oae]s?) )*(?:amig|amizade|convite|termo|sugest|ia\b|valor|privacidade)/.test(about)) {
      const verb = match[1].startsWith('aceit') ? 'accept' : 'refuse';

      return { about, action: verb, index: null, reason: verb === 'refuse' ? parseReason(original) : '', soft: true, ...(match[2] || match[3] ? {} : { titled: true }) };
    }
  }

  // Respostas do jeito que a pessoa fala, sem o número (`natural`): só valem quando dá para saber de qual
  // cobrança ela fala. Em qualquer outro caso a frase segue para o resto do bot.
  if (/^(?:(?:ok|sim|ta bom|tudo bem)[, ]+)?(?:eu )?aceito(?: sim)?$|^aceitar$/.test(command)) {
    return { action: 'accept', index: null, natural: true };
  }

  if (/^(?:(?:eu )?(?:recuso|nao aceito)|recusar)(?=$|\s+(?:motivo|porque|pois)\b)/.test(command)) {
    return { action: 'refuse', index: null, natural: true, reason: parseReason(original) };
  }

  const value = readContest(command, original) || readProposal(command, original);

  if (value) {
    return value;
  }

  const given = readCancel(command);

  if (given) {
    return given;
  }

  // Devedor informa pagamento (formas explícitas para não confundir com gastos).
  const payment = parsePaymentForms(command, {
    friendVerbs: '(?:eu\\s+)?(?:ja\\s+)?(?:paguei|fiz o pix|fiz um pix de|mandei o pix|mandei|transferi)',
    bareVerbs: '(?:eu\\s+)?(?:ja\\s+)?(?:paguei|fiz o pix|mandei o pix|transferi)',
    connectors: '(?:pro|pra|para o|para a|para|ao|a|o)',
  });

  if (payment) {
    return { action: 'inform_payment', ...payment, raw: original };
  }

  // Credor confirma recebimento. "Recebi o pagamento da cobrança 1" é o mesmo que "recebi cobrança 1".
  const confirming = CONFIRMING.test(command);
  const received = command.replace(CONFIRMING, 'recebi').replace(/^((?:ja\s+)?recebi)\s+o\s+pagamento(?=$|\s)/, '$1').replace(/^((?:ja\s+)?recebi)\s+da\s+cobranca\b/, '$1 cobranca');
  const receipt = parsePaymentForms(received, {
    friendVerbs: '(?:ja\\s+)?recebi',
    bareVerbs: '(?:ja\\s+)?recebi',
    connectors: '(?:do|da|de)',
  });

  if (receipt) {
    return { action: 'confirm_receipt', ...receipt, ...(confirming ? { confirming } : {}), raw: original };
  }

  match = command.match(new RegExp(`^(.+?)\\s+(?:ja\\s+)?me\\s+(?:pagou|pagaram|transferiu|mandou|devolveu|fez (?:o|um) pix(?: de)?)(?:\\s+(?:o pix de\\s+)?(${MONEY})(?:\\s+reais)?${PART_OF})?$`));

  if (match) {
    return { action: 'confirm_receipt', amount: amountOf(match[2]), index: null, ...personOf(match[1]), ...(match[3] ? { of: amountOf(match[3]) } : {}), raw: original };
  }

  // Quem cobrou responde ao aviso de pagamento: "recebi sim", "chegou", "não chegou", "o Carlos pagou".
  if (/^(?:(?:sim|ja)[, ]+)?(?:recebi sim|(?:chegou|caiu)(?: sim| aqui)?)$|^sim[, ]+recebi$|^(?:o )?(?:pix|pagamento|dinheiro) (?:ja )?(?:chegou|caiu)$|^(?:ja )?(?:chegou|caiu) o (?:pix|pagamento|dinheiro)$/.test(command)) {
    return { action: 'confirm_receipt', amount: null, index: null, name: null, natural: true, raw: original };
  }

  if (/^(?:ainda )?nao (?:chegou|caiu)(?: nada| ainda)?$|^(?:o )?(?:pix|pagamento|dinheiro) (?:ainda )?nao (?:chegou|caiu)$|^(?:ainda )?nao (?:chegou|caiu) o (?:pix|pagamento|dinheiro)$/.test(command)) {
    return { action: 'deny_receipt', index: null, natural: true };
  }

  match = command.match(/^(?:o |a )?(\D+?) (?:ja )?pagou$/);

  if (match) {
    return { action: 'confirm_receipt', amount: null, index: null, name: match[1], natural: true, raw: original };
  }

  match = command.match(GOT_FOR);

  if (match && !/\d/.test(match[3])) {
    return { action: 'confirm_receipt', ...readSettled('recebi', match[2], [match[3], match[1]].filter(Boolean).join(' ')), raw: original };
  }

  // "A Bia pagou o cinema": só se a Bia tiver mesmo essa conta com quem escreveu.
  match = command.match(/^(?:o |a )?(\D+?) (?:ja )?pagou (\D+)$/);

  if (match) {
    return { ...readSettled('pagou', null, `${match[2]} ${match[1]}`), action: 'confirm_receipt', onlyNamed: true, raw: original };
  }

  match = command.match(SETTLED);

  if (match && !/\d/.test(match[3])) {
    return { action: 'inform_payment', ...readSettled(match[1], match[2], match[3]), raw: original };
  }

  const promise = readPromise(command);

  return promise?.rest ? { action: 'promise', raw: original, soft: true } : null;
}

// A frase só pode ser sobre as contas com os amigos? Nesse caso, a resposta é a delas, e não a geral.
function asksAboutBills(text) {
  const command = normalizedCommand(text);

  return Boolean(readList(command, /\?\s*$/.test(String(text || ''))) || readCancel(command));
}

module.exports = { CHARGE_INDEX, MONEY, asksAboutBills, parseIndex, parseObligationCommand, readPromise, readValue, speaksOf, subjectWords };
