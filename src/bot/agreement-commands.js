'use strict';

const { parsePositiveMoney } = require('./finance-utils');
const { takeNext } = require('./relative-date');

// Os pedidos sobre acordos entre amigos, do jeito que a pessoa escreve: juntar contas nos dois sentidos, acertar uma
// dívida em parcelas, as divisões que se repetem e quando quer ser lembrada. Só lê a frase: quem sabe se ela faz
// sentido (se existe mesmo uma dívida assim) é a conversa.
const OPENING = '(?:(?:eu )?(?:quero|queria|gostaria de|prefiro|posso|consigo|preciso|vou|vamos|bora|podemos|pode|deixa eu|da (?:pra|para)|tem como|(?:a gente|sera que) (?:pode|da pra)|e se a gente|por favor) )*';
const NUMBERS = { duas: 2, dois: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12 };
const NUMBER = `(\\d{1,2}|${Object.keys(NUMBERS).join('|')})`;
const numberOf = (word) => NUMBERS[word] || Number(word);

// ─── JUNTAR AS CONTAS ─────────────────────────────────────
// "Simplificar as contas com o Gabriel", "acerto de contas com a Ana", "desconta do que o Gabriel me deve".
const BILLS = '(?:(?:as |os |tudo |todas |todos |nossas |nossos |minhas |meus )*(?:contas|dividas|cobrancas|valores|pendencias|acertos)|tudo)';
const NETTING = [
  new RegExp(`^${OPENING}(?:simplifi(?:car?|que)|compens(?:ar?|e)|unific(?:ar?)|unifique|cruz(?:ar?|e)|abat(?:er?|a)|junt(?:ar?|e)) ${BILLS}(?: (?:com|entre mim e|entre eu e|minhas e d[oa]|d[oa]) (.+))?$`),
  new RegExp(`^${OPENING}(?:simplifi(?:car?|que)|compens(?:ar?|e)) com (.+)$`),
  new RegExp(`^${OPENING}(?:fazer |faz )?(?:um |o )?(?:acerto|encontro) de contas(?: com (.+))?$`),
  new RegExp(`^${OPENING}(?:acert(?:ar?|e)|quit(?:ar?|e)|zer(?:ar?|e)) (?:as contas|as nossas contas|nossas contas|tudo)(?: com (.+))?$`),
  new RegExp(`^${OPENING}fic(?:ar?|amos) quites?(?: com (.+))?$`),
  new RegExp(`^${OPENING}(?:desconta?r?|desconte|abat(?:er?|a)|tirar?) (?:isso |essa conta |o que (?:eu )?devo )?d(?:o|aquilo|os [\\d,.]+(?: reais)?) que (?:o |a )?(.+?) (?:ja )?(?:ta |esta )?me dev(?:e|endo)$`),
];
// Estes verbos só falam de contas entre pessoas: "simplificar com o Zé" é um pedido mesmo que o Zé não esteja na lista.
const SURE_NETTING = /simplif|compens|contas|dividas|cobrancas|quites?\b|me dev/;
const cleanPerson = (name) => String(name || '').replace(/^(?:o|a|os|as)\s+/, '').trim() || null;

function readNetting(command) {
  for (const pattern of NETTING) {
    const match = command.match(pattern);

    if (match) {
      return { action: 'netting', name: cleanPerson(match[1]), soft: !SURE_NETTING.test(command) };
    }
  }

  return null;
}

// ─── ACERTAR EM PARCELAS ──────────────────────────────────
const TIMES = `${NUMBER} ?(?:x|vezes|parcelas|prestacoes|meses)\\b`;
const IN_PARCELS = new RegExp(`\\b(?:em|de|por) ${TIMES}|\\b${NUMBER}x\\b`);
const PLAN_VERB = 'parcel(?:ar?|e|o|amento)|divid(?:ir|e|o)|pag(?:ar|o|a|ue)|acert(?:ar|o|a|e)|quit(?:ar|o)|faz(?:er)?|faco|deix(?:ar|a|o)';

// O plano dentro de uma frase: { count, first, rest }. "A partir do dia 10" e "todo dia 10" dizem a primeira data.
function readParcels(command, today) {
  const found = command.match(IN_PARCELS);
  const count = found ? numberOf(found[1] || found[2]) : null;
  const without = (found ? command.replace(found[0], ' ') : command).replace(/\s+/g, ' ').trim();
  const dated = without.match(/\b(?:(?:comecando|comeca|iniciando|a partir|com (?:a )?primeira|(?:a )?primeira(?: parcela)?|todo|toda|sempre)(?: (?:em|no|na|de|do|para|pra))?(?: o)?) ((?:dia |mes que vem|semana que vem|amanha|hoje|\d).*)$/);
  const { due } = dated ? takeNext(dated[1], today) : { due: null };

  return { count, first: due || null, rest: dated ? without.slice(0, dated.index).trim() : without };
}

const isParcelWord = (command) => /\bparcel\w*|\bprestac\w+/.test(command) || IN_PARCELS.test(command);

// Logo depois do aviso, sem dizer de qual conta: "em 3 vezes", "posso pagar em 3x?", "aceito, mas em 3 vezes".
function readPlanAnswer(command, today) {
  if (!isParcelWord(command) || /\d[.,]\d{2}\b|r\$/.test(command)) {
    return null;
  }

  const { count, first, rest } = readParcels(command, today);
  const left = rest.replace(new RegExp(`\\b(?:${PLAN_VERB}|parcelad[oa]|parcelas?|mas|so que|se for|se puder|pode ser|pode|posso|consigo|quero|queria|prefiro|da|pra|para|tem como|aceito|aceitar|ok|sim|eu|te|vou|por mes|isso|essa conta|essa cobranca|essa divida|ess[ae]|a|o|e|em|de|por favor|pfv|mim|me)\\b|[,.!?]`, 'g'), ' ').trim();

  return left ? null : { ...(/\baceit(?:o|ar)\b/.test(command) ? { accepts: true } : {}), count, first };
}

// "Parcelar a dívida com o Carlos em 3 vezes", "posso pagar o Carlos em 3x?", "deixa o Gabriel me pagar em 3 vezes".
// `about` é o que sobra: precisa ser uma conta em aberto. `sure` diz que a frase só pode ser sobre uma dívida.
function readPlan(command, today) {
  if (!isParcelWord(command)) {
    return null;
  }

  const { count, first, rest } = readParcels(command, today);
  const match = rest.match(new RegExp(`^${OPENING}(?:(${PLAN_VERB})\\b ?)(.*)$`)) || rest.match(/^()(?:o |a )?(\S.*?) (?:vai |pode |quer )?(?:me )?(?:pagar|pagando|parcelar)(?: isso| tudo)?$/);

  // "Parcela do Carlos", sem dizer em quantas vezes, é uma pergunta sobre a parcela, e não um pedido.
  if (!match || (!count && !/^parcel(?:ar|e|o)$/.test(match[1] || ''))) {
    return null;
  }

  const about = match[2].replace(/\bme (?:pagar?|parcelar?)\b|\b(?:pagar|parcelar)(?: isso)?$/g, ' ').replace(/\s+/g, ' ').trim();
  const [, index] = about.match(/^(?:a )?(?:cobranca|conta|divida)? ?#?(\d{1,3})$/) || [];

  // "Dividir 1200 em 3 vezes com o Carlos" é uma conta nova, e não uma dívida que já existe.
  if (/\d/.test(about) && !index) {
    return null;
  }

  const debt = /\b(?:divid(?:a|as)|dev(?:o|e|endo|ido)|cobrancas?|fiquei devendo|minha parte)\b/;

  return about || index ? {
    about: about.replace(debt, ' ').replace(/\b(?:o que|que|eu|d[oa]s?|com|para|pra|pro|ao?|os?|as?|me|minha|meu|toda?|tudo|te|lhe)\b|[,.!?]/g, ' ').replace(/\s+/g, ' ').trim(),
    action: 'plan', count, first, index: index ? Number(index) : null, soft: !debt.test(about) && !index,
  } : null;
}

// ─── TODO MÊS ─────────────────────────────────────────────
const REPEATED = '(?:que (?:se )?repetem?(?: todo mes)?|recorrentes?|mensa(?:l|is)|de todo mes|fix[oa]s com (?:os )?amigos)';
const RECURRING_LIST = new RegExp(`^(?:(?:ver |mostrar |quais (?:sao )?)?(?:as )?(?:minhas )?(?:divisoes|contas divididas|contas com (?:os )?amigos|cobrancas) ${REPEATED}|(?:o que|quais contas) (?:eu )?(?:divido|dividimos) todo mes|(?:minhas )?(?:repeticoes|recorrencias))$`);
// "Parar a divisão da internet" fala da repetição. "Cancelar a divisão da internet", sem dizer que é mensal, é desfazer
// uma divisão já feita.
const STOP_VERB = '(?:parar?|pare|cancel(?:ar?|e)|encerr(?:ar?|e)|desativ(?:ar?|e)|tir(?:ar?|e)|remov(?:er?|a)|acab(?:ar|a|e) com|termin(?:ar?|e))';
const STOP_REPEAT = new RegExp(`^(?:(?:quero|queria|pode|vou|preciso) )?(?:${STOP_VERB} (?:de repetir|de dividir(?= .*\\btodo mes)|(?:a |as )?(?:repeticao|recorrencia)(?: d[aeo]s?)?|(?:a |as )?divis(?:ao|oes) (?:mensa(?:l|is)|recorrentes?|de todo mes)(?: d[aeo]s?)?)|(?:parar?|pare) (?:com )?a divisao(?: d[aeo]s?)?|nao (?:quero (?:mais )?)?repetir(?: mais)?|nao (?:quero mais dividir|(?:quero )?dividir mais)|nao repet(?:e|ir) mais)(?: todo mes)?(?: (?:o |a |d[oa] )?(.+?))?(?: todo mes)?$`);
const CHANGE_REPEAT = /^(?:mudar?|alterar?|trocar?|passar?) (?:o |a )?(dia|valor|total) d[aeo] (?:divisao (?:mensal |recorrente )?(?:d[aeo] )?|repeticao d[aeo] )(.+?) (?:para|pra|pro) (?:o )?(?:dia )?(.+)$/;

function readRecurring(command) {
  if (RECURRING_LIST.test(command)) {
    return { action: 'recurring_list' };
  }

  const stop = command.match(STOP_REPEAT);

  if (stop) {
    return { about: stop[1] || '', action: 'recurring_stop' };
  }

  const change = command.match(CHANGE_REPEAT);

  if (!change) {
    return null;
  }

  const day = change[1] === 'dia' ? Number(change[3].match(/^\d{1,2}$/)?.[0]) : null;
  const amount = change[1] === 'dia' ? null : parsePositiveMoney(change[3].replace(/ reais$/, ''));

  return day || amount ? { about: change[2], action: 'recurring_change', amount, day } : null;
}

// ─── OS LEMBRETES ─────────────────────────────────────────
const ABOUT_REMINDERS = '(?: (?:d[ao]s?|sobre)(?: (?:minhas |meus )?(?:cobrancas|contas|acertos|dividas|pagamentos)(?: (?:com|dos) (?:os )?(?:meus )?amigos)?)?)?';
const BEFORE = new RegExp(`^${OPENING}(?:me )?(?:lembr(?:ar?|e|ete)|avis(?:ar?|e)|receber (?:o )?(?:lembrete|aviso)|(?:os )?(?:lembretes?|avisos?))${ABOUT_REMINDERS} (?:com )?${NUMBER} dias? (?:antes|de antecedencia)(?: (?:de vencer|do vencimento|das (?:minhas )?(?:contas|cobrancas)(?: (?:com|dos) (?:os )?amigos)?))?$`);
const ONLY_DAY = new RegExp(`^${OPENING}(?:me )?(?:lembr(?:ar?|e)|avis(?:ar?|e)|(?:os )?lembretes?)${ABOUT_REMINDERS} (?:so|somente|apenas) no dia(?: (?:de vencer|do vencimento))?$|^so (?:quero )?(?:o )?lembrete no dia$`);
const REPEAT = new RegExp(`^${OPENING}(?:me )?(?:(?:repet(?:ir|e|a)|mandar?|envi(?:ar?|e)) (?:o |os )?lembretes?|lembr(?:ar?|e)(?: de novo)?|(?:os )?lembretes?)${ABOUT_REMINDERS} (?:a cada|de) ${NUMBER} (?:em \\S+ )?dias?(?: (?:se|enquanto|quando) (?:eu )?(?:atrasar|estiver atrasad[oa]|nao pagar))?$`);
const NO_REPEAT = /^(?:nao (?:quero )?repet(?:ir|e|a)|parar? de repetir) (?:os |o )?lembretes?$/;
const SHOW = /^(?:(?:ver |mostrar |configurar |ajustar |mudar )?(?:(?:os )?(?:meus )?|as configuracoes d(?:e|os) )lembretes (?:d[ae]s? (?:minhas )?cobrancas?|d[oe]s? (?:meus )?(?:acertos|pagamentos)|com (?:os )?amigos)|(?:configurar|ajustar|mudar|ver) (?:os )?(?:meus )?lembretes|quando voce me lembra(?: d[ae]s (?:cobrancas|contas))?)$/;

function readReminders(command) {
  const before = command.match(BEFORE);
  const repeat = command.match(REPEAT);

  return before ? { action: 'reminders', before: numberOf(before[1]) }
    : ONLY_DAY.test(command) ? { action: 'reminders', before: 0, repeat: 0 }
      : NO_REPEAT.test(command) ? { action: 'reminders', repeat: 0 }
        : repeat ? { action: 'reminders', repeat: numberOf(repeat[1]) }
          : SHOW.test(command) ? { action: 'reminders' } : null;
}

// "Cancelar a proposta", "desistir da proposta para o Gabriel": desfaz o que a própria pessoa propôs.
const WITHDRAW = /^(?:quero |pode |vou )?(?:cancel(?:ar?|e|o)|desist(?:ir|o|i)|retir(?:ar?|e|o)) (?:d?[ao]s? )?(?:minhas? )?propostas?(?: (?:com|para|pra|pro|de|do|da) (?:o |a )?(.+))?$/;

function readWithdraw(command) {
  const match = command.match(WITHDRAW);

  return match ? { action: 'withdraw', name: cleanPerson(match[1]) } : null;
}

const parseAgreementCommand = (command) => readNetting(command) || readReminders(command) || readWithdraw(command);

module.exports = { NUMBER, numberOf, parseAgreementCommand, readPlan, readPlanAnswer, readRecurring };
