'use strict';

const { readPlanAnswer } = require('./agreement-commands');
const { MONEY, parseObligationCommand, readPromise, subjectWords } = require('./charge-commands');
const { normalizedCommand, parsePositiveMoney } = require('./finance-utils');
const { takeNext } = require('./relative-date');

// Como a pessoa responde a uma conta que está na frente dela: um aviso que chegou ou um item que ela abriu na lista.
// `read` devolve { action, strength, ... } ou null, quando a frase não responde àquele assunto. A força da frase
// (bare, loose, said) é explicada em notice-desk.js. Um valor dito junto vem em `amount`, um dia, em `date`, e a conta citada
// pelo nome ("contestar o mercado"), em `about`: a resposta só vale para ela.
const bare = (action, extra) => ({ action, strength: 'bare', ...extra });
const loose = (action, extra) => ({ action, strength: 'loose', ...extra });
const said = (action, extra) => ({ action, strength: 'said', ...extra });

const THIS = '(?: (?:ess[ae]|est[ae]|a|o|da|do|dess[ae])(?: (?:conta|cobranca|despesa|divisao|valor|parte|pagamento|sugestao|novo valor))?)?';
const THANKS = /[,!.\s]+(?:muito )?(?:valeu|vlw|obrigad[oa]|brigad[oa]|brigad[ãa]o|por favor|pfv|pf|mano|cara)[!.\s]*$/i;
const OPENING = '(?:(?:ok|sim|ta bom|tudo bem|certo|claro|pode ser)[, ]+)?(?:eu )?';
const PATTERNS = {
  accept: new RegExp(`^${OPENING}(?:aceit(?:o|ar|a)|reconheco|quero aceitar|pode aceitar)${THIS}(?: sim)?(?:,? pode (?:colocar|por|botar|lancar|anotar))?$`),
  acceptBare: new RegExp(`^${OPENING}(?:confirmo|concordo|participei|pode (?:colocar|por|botar|lancar|anotar|deixar)|(?:essa )?(?:e|eh) minha|(?:e|eh) isso)${THIS}(?: sim| mesmo| ai)?$`),
  agree: new RegExp(`^${OPENING}(?:aceit(?:o|ar|a)|aprov(?:o|ar|ado)|pode aceitar)${THIS}(?: sim)?$`),
  agreeLoose: new RegExp(`^${OPENING}(?:concordo|(?:pode ser|fica) (?:esse|assim)|(?:por mim )?(?:esta|ta) (?:certo|bom|otimo))${THIS}(?: sim)?$`),
  cancel: /^(?:pode )?(?:cancel(?:ar?|o|e)|apagar?|excluir)(?: (?:a |essa )?(?:cobranca|conta|tudo))?$/,
  contest: /^(?:quero )?contest(?:ar?|o)(?: (?:o )?valor)?$|^(?:o )?valor (?:nao (?:e|eh|esta|ta) (?:certo|esse|correto)|(?:e|eh|esta|ta) errado)$|^valor errado$|^nao concordo(?: com (?:o |esse )?(?:valor|isso))?$|^nao (?:e|eh|era|foi) (?:ess[ea] valor|(?:isso )?tudo(?: isso)?)$/,
  deny: /^(?:nao|ainda nao) (?:recebi|chegou|caiu|entrou|vi)(?: (?:nada|ainda|aqui|nao|o (?:pix|dinheiro|pagamento)|esse pagamento))*$|^(?:o )?(?:pix|pagamento|dinheiro) (?:ainda )?nao (?:chegou|caiu|entrou)$/,
  details: /^(?:(?:quero|queria|posso|me|deixa eu|deixe eu) )?(?:(?:ver|mostrar?|mostre|manda) )?(?:os |mais )?detalhes(?: (?:da|dessa|desta) (?:conta|cobranca|despesa))?$|^(?:que|qual) (?:conta|cobranca|despesa) (?:e|eh|foi) (?:essa|esta|isso)$|^(?:do que|de que|o que|sobre o que) (?:e|eh|se trata|foi) (?:isso|ess[ae](?: (?:conta|cobranca|despesa|valor))?)$/,
  keep: new RegExp(`^(?:(?:pode )?mant(?:er|enho|em|enha)(?: (?:em )?(?:${MONEY})(?: reais)?)?|(?:eu )?(?:nao aceito|nao concordo|recus(?:o|ar))|(?:o )?valor (?:e|eh|esta|ta) (?:esse|certo|correto)(?: mesmo)?|deixa (?:o valor )?(?:como esta|assim))(?: (?:o|esse|a|essa) (?:valor|cobranca|sugestao))?$`),
  mute: /^(?:parar?|pare) de (?:me )?lembrar(?: (?:disso|dessa conta|dessa cobranca))?$|^nao (?:me |precisa )?lembr(?:e|a|ar)(?: (?:mais|disso|mais disso))?$|^silenciar?(?: (?:os )?lembretes?)?$/,
  notMine: /^(?:mas )?(?:eu )?(?:(?:essa |isso )?nao (?:e|eh|foi) (?:minha|meu|comigo)|nao (?:participei|fui(?: eu)?|estava(?: la| junto)?|devo(?: isso| nada| essa)?|comi(?: nada)?|sei (?:do que|o que) (?:e|eh|se trata)(?: isso)?)|nao tenho nada a ver(?: com isso)?|(?:isso|essa conta) (?:nao )?(?:esta|ta) errad[ao])$/,
  otherDay: /^(?:(?:eu )?(?:vou pagar|pago|acerto|vejo|resolvo) )?(?:outro dia|depois|mais tarde|mais pra frente|assim que (?:der|puder))$|^(?:hoje|agora) nao (?:da|consigo|posso)(?: pagar)?$/,
  otherValue: /^(?:(?:quero |vou |pode )?(?:propor|sugerir|cobrar|mandar|colocar) )?(?:um )?outro valor$|^(?:quero )?(?:corrigir|mudar|alterar|trocar|ajustar)(?: o)?(?: valor)?$/,
  paid: /^(?:(?:sim|mas)[, ]+)?(?:eu )?(?:(?:ja )?(?:te |lhe )?(?:paguei|acertei|transferi|fiz o pix|mandei o pix|pix feito)|(?:ja )?(?:esta|ta|foi) pag[oa]|pag[oa])(?: (?:tudo|isso|sim|ja|ele|ela|essa|essa conta|ontem|hoje))*$/,
  received: /^(?:(?:sim|ja|ok)[, ]+)*(?:recebi|recebido|chegou|caiu|entrou)(?: (?:sim|aqui|tudo|certinho|ja|o (?:pix|dinheiro|pagamento)|na conta|esse pagamento))*$|^(?:o )?(?:pix|pagamento|dinheiro) (?:ja )?(?:chegou|caiu|entrou)$/,
  receivedBare: /^(?:sim[, ]+)?confirm(?:o|ado|ar)(?: (?:sim|o (?:recebimento|pagamento)|esse pagamento))?$/,
  refuse: /^(?:eu )?(?:recus(?:o|ar|a)|rejeito|nao (?:aceito|reconheco|quero aceitar|vou aceitar))(?: (?:ess[ae]|est[ae]|a|o)(?: (?:conta|cobranca|despesa|divisao|valor|pagamento|novo valor))?)?(?=$|,? (?:motivo|porque|pois)\b)/,
  remind: /^(?:(?:pode )?(?:lembrar?|cobrar?)(?: (?:el[ea]|de novo|novamente))?|(?:enviar?|mandar?|manda) (?:um )?lembrete)$/,
  same: /^(?:(?:cobrar?|mandar?|manda|enviar?|reenviar?|pedir)(?: (?:de novo|novamente|outra vez))|reenviar)$/,
  share: /^(?:pode )?(?:(?:re)?divid(?:ir|e|a)|rach(?:ar|a)|repart(?:ir|e)|redistribu(?:ir|i|a))(?: (?:de novo|(?:o|esse) valor|(?:a|essa) parte(?: del[ea])?|isso))?(?: (?:entre|com|por) (?:todos|todo mundo|quem ficou|nos|os outros|a gente|os demais|o resto))?$/,
  withMe: /^(?:pode )?(?:deix(?:a|ar|e|o)|fic(?:a|ar|o))(?: (?:essa|isso|a parte del[ea]))? (?:comigo|assim|como esta)$/,
  withMeLoose: /^(?:eu )?(?:pago|assumo|banco|cubro)(?: (?:essa parte|a parte del[ea]|tudo|isso|eu))?$/,
};

// "Era 50", "foi só 50", "50": o valor sozinho, que só faz sentido com a conta na frente.
const ONLY_VALUE = new RegExp(`^(?:(?:na verdade|mas),? )?(?:(?:era|foi|e|eh|sao|deu|seria|pode ser|fech[ao](?:mos)?(?: em| por)?|cobrar?|propo(?:r|nho)|sugiro|(?:corrigir|mudar|alterar)(?: o valor)? (?:para|pra))\\s+)?(?:so |de |uns )?(${MONEY})(?: reais| conto| pila)?$`);
const PLAIN_VALUE = new RegExp(`^(${MONEY})(?: reais)?$`);
const amountOf = (match) => (match ? parsePositiveMoney(match[1]) : null);

function createChargeAnswers({ today }) {
  // "Vou pagar amanhã" e "pago dia 5". Sobrando qualquer outra palavra ("vou pagar a luz amanhã"), não é daqui.
  function readDay(command) {
    const promise = readPromise(command);

    if (!promise) {
      return null;
    }

    const { due, rest } = takeNext(promise.rest, today());

    return due && !rest.replace(/\b(?:isso|essa|esta|tudo|voce|o pix|essa conta|para|pra|el[ea])\b/g, ' ').trim() ? due : null;
  }

  // Um valor junto da resposta: "paguei 30", "recebi só 30". Um número pequeno pode ser o da lista, e aí não é daqui.
  function readPaid(text, action) {
    const command = parseObligationCommand(text);

    if (command?.action !== action || command.name || command.pronoun || command.of || (command.index && !command.ambiguousNumber)) {
      return null;
    }

    // "Paguei a conta" e "paguei minha parte" são sobre o aviso. "Paguei 50 de mercado" diz do que está falando.
    if (command.about && subjectWords(command.about).length) {
      return null;
    }

    const amount = command.amount || (command.ambiguousNumber && command.index >= 10 ? command.index : null);

    return command.half || /\bmetade\b/.test(command.about || '') ? { half: true } : amount ? { amount } : command.ambiguousNumber ? null : {};
  }

  // Quem recebeu a cobrança dizendo que o valor é outro: "minha parte era 50", "contesto, era 50 por mês".
  function readRightValue(text) {
    const command = parseObligationCommand(text);

    // "Contestar 2" é o número da lista, e "contesto 50", o valor.
    if (command?.action !== 'contest' || (command.index && !(command.ambiguousNumber && command.index >= 10))) {
      return null;
    }

    return {
      ...(command.about ? { about: command.about } : {}), amount: command.ambiguousNumber ? command.index : command.suggested, per: command.per || null, reason: command.reason || null,
    };
  }

  const reasonIn = (text) => String(text).match(/\b(?:motivo|porque|pois)\s*:?\s*(.+)$/i)?.[1] || null;

  const READERS = {
    // Alguém pediu uma parte de uma conta (ou um novo valor).
    cobranca(text, command, { agreed, later, leave, no, sure }) {
      const value = readRightValue(text);

      if (value) {
        return said('contestar', value);
      }

      if (PATTERNS.accept.test(command)) {
        return said('aceitar');
      }

      if (PATTERNS.refuse.test(command)) {
        return said('recusar', { reason: reasonIn(text) });
      }

      if (PATTERNS.contest.test(command)) {
        return said('contestar');
      }

      const paid = PATTERNS.paid.test(command) ? {} : readPaid(text, 'inform_payment');
      const date = readDay(command);

      if (paid) {
        return loose('paguei', paid);
      }

      if (date) {
        return loose('prometer', { date });
      }

      if (PATTERNS.notMine.test(command)) {
        return loose('recusar', { reason: String(text).trim() });
      }

      if (sure || PATTERNS.acceptBare.test(command)) {
        return bare('aceitar');
      }

      // "Ok" e "beleza" podem ser só um "vi": com o dinheiro de alguém no meio, o bot mostra as opções de novo.
      return later || leave ? bare('adiar') : no ? bare('recusar') : agreed ? bare('mostrar') : null;
    },

    // Alguém não concordou com o valor que a pessoa cobrou.
    contestacao(text, command, { agreed, later, no, sure }) {
      if (PATTERNS.agree.test(command)) {
        return said('concordar');
      }

      if (PATTERNS.agreeLoose.test(command)) {
        return loose('concordar');
      }

      if (PATTERNS.keep.test(command)) {
        return said('manter');
      }

      if (PATTERNS.otherValue.test(command)) {
        return said('propor');
      }

      if (PATTERNS.cancel.test(command)) {
        return bare('cancelar');
      }

      return later ? bare('adiar') : agreed || sure || no ? bare('mostrar') : null;
    },

    // Alguém disse que pagou.
    pagamento(text, command, { agreed, later, leave, no, sure }) {
      if (PATTERNS.deny.test(command)) {
        return said('nao_recebi');
      }

      if (PATTERNS.received.test(command)) {
        return said('recebi');
      }

      // "Recebi 600" também é dinheiro que entrou de outro lugar: com valor, só logo depois do aviso.
      const partial = readPaid(text, 'confirm_receipt');

      if (partial) {
        return loose('recebi', partial);
      }

      return sure || PATTERNS.receivedBare.test(command) ? bare('recebi') : later || leave ? bare('adiar') : no ? bare('nao_recebi') : agreed ? bare('mostrar') : null;
    },

    // Alguém não reconheceu a conta: o que fazer com aquela parte.
    recusa(text, command, { agreed, later, leave }) {
      if (PATTERNS.withMe.test(command)) {
        return said('ficar');
      }

      if (PATTERNS.withMeLoose.test(command)) {
        return loose('ficar');
      }

      if (PATTERNS.share.test(command)) {
        return said('redistribuir');
      }

      if (PATTERNS.otherValue.test(command)) {
        return said('propor');
      }

      if (PATTERNS.same.test(command)) {
        return said('propor', { same: true });
      }

      return later ? bare('adiar') : leave || agreed ? bare('ficar') : null;
    },

    // Um lembrete, ou uma conta que a pessoa já aceitou.
    acerto(text, command, { agreed, later, leave, no, sure }) {
      const value = readRightValue(text);

      if (value || PATTERNS.contest.test(command)) {
        return said('contestar', value || {});
      }

      if (PATTERNS.mute.test(command)) {
        return loose('silenciar');
      }

      const paid = PATTERNS.paid.test(command) ? {} : readPaid(text, 'inform_payment');
      const date = readDay(command);

      if (paid) {
        return loose('paguei', paid);
      }

      if (date) {
        return loose('prometer', { date });
      }

      if (later || PATTERNS.otherDay.test(command)) {
        return loose('outro_dia');
      }

      // "Ok" para um lembrete é só um "vi".
      return agreed || leave ? bare('ciente') : sure || no ? bare('mostrar') : null;
    },

    // Uma conta que a pessoa tem a receber, aberta por ela na lista.
    receber(text, command, { later, leave }) {
      const received = PATTERNS.received.test(command) ? {} : readPaid(text, 'confirm_receipt');

      if (received) {
        return loose('recebi', received);
      }

      if (PATTERNS.remind.test(command)) {
        return loose('lembrar');
      }

      if (PATTERNS.otherValue.test(command)) {
        return loose('propor');
      }

      if (later || leave) {
        return bare('adiar');
      }

      return PATTERNS.cancel.test(command) ? loose('cancelar') : null;
    },
  };
  // De quais assuntos dá para sair parcelando: um pedido que chegou, uma dívida ou uma conta a receber.
  const CAN_SPLIT_UP = new Set(['acerto', 'cobranca', 'receber']);
  // Em que ação um valor solto se encaixa, para cada assunto.
  const VALUE_FOR = { acerto: 'contestar', cobranca: 'contestar', contestacao: 'propor', receber: 'propor', recusa: 'propor' };

  function read(kind, typed, answer) {
    // "Aceito, valeu!" e "recebi só 30" dizem o mesmo que "aceito" e "recebi 30".
    const text = String(typed || '').replace(THANKS, '').replace(/\b(?:só|so|apenas|somente)\s+(?=(?:R\$\s*)?\d)/gi, '').trim();
    const command = normalizedCommand(text);
    const [, digit] = command.match(/^(?:(?:a )?opcao |numero )?([1-9])$/) || [];

    if (digit) {
      return bare('opcao', { number: Number(digit) });
    }

    if (PATTERNS.details.test(command)) {
      return loose('detalhes');
    }

    // "Aceito, mas em 3 vezes", "posso parcelar?"
    const plan = CAN_SPLIT_UP.has(kind) ? readPlanAnswer(command, today()) : null;

    if (plan) {
      return plan.accepts ? said('parcelar', plan) : loose('parcelar', plan);
    }

    const reading = READERS[kind]?.(text, command, answer);

    if (reading) {
      return reading;
    }

    const amount = VALUE_FOR[kind] ? amountOf(command.match(ONLY_VALUE)) : null;

    // Um número sozinho, sem dizer o que é, só vira proposta depois de a pessoa confirmar.
    return amount ? loose(VALUE_FOR[kind], { amount, ...(PLAIN_VALUE.test(command) ? { unsure: true } : {}) }) : null;
  }

  return { read, readDay };
}

module.exports = { PLAIN_VALUE, createChargeAnswers };
