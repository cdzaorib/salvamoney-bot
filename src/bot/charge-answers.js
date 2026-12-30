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
  accept: new RegExp(`^${OPENING}(?:aceit(?:o|ar|a|ei)|reconheco|quero aceitar|pode aceitar)${THIS}(?: sim)?(?:,? pode (?:colocar|por|botar|lancar|anotar))?$`),
  acceptBare: new RegExp(`^${OPENING}(?:confirmo|concordo|participei|pode (?:colocar|por|botar|lancar|anotar|deixar)|(?:essa )?(?:e|eh) minha|(?:e|eh) isso)${THIS}(?: sim| mesmo| ai)?$`),
  agree: new RegExp(`^${OPENING}(?:aceit(?:o|ar|a)|aprov(?:o|ar|ado)|pode aceitar)${THIS}(?: sim)?$`),
  agreeLoose: new RegExp(`^${OPENING}(?:concordo|pode ser|(?:pode ser|fica) (?:esse|assim)|pode (?:ajustar|alterar|arrumar|baixar|corrigir|mudar|trocar)|(?:por mim )?(?:esta|ta) (?:certo|bom|otimo)|por mim (?:tudo )?(?:bem|certo|ok|beleza)|justo)${THIS}(?: sim| entao)?$`),
  cancel: /^(?:pode )?(?:cancel(?:ar?|o|e)|apagar?|excluir)(?: (?:a |essa )?(?:cobranca|conta|tudo))?$/,
  contest: /^(?:quero )?contest(?:ar?|o)(?: (?:o )?valor)?$|^(?:o )?valor (?:nao (?:e|eh|esta|ta) (?:certo|esse|correto)|(?:e|eh|esta|ta) errado)$|^valor errado$|^nao concordo(?: com (?:o |esse )?(?:valor|isso))?$|^nao (?:e|eh|era|foi) (?:ess[ea] valor|(?:isso )?tudo(?: isso)?)$/,
  deny: /^(?:nao|ainda nao) (?:recebi|chegou|caiu|entrou|vi)(?: (?:nada|ainda|aqui|nao|na conta|no banco|no extrato|o (?:pix|dinheiro|pagamento)|esse pagamento))*$|^(?:o )?(?:pix|pagamento|dinheiro) (?:ainda )?nao (?:chegou|caiu|entrou)$/,
  denyLoose: /^(?:aqui )?(?:ainda )?nao (?:chegou|caiu|entrou|veio|apareceu|esta|ta|tem)(?: (?:nada|ainda|aqui|na conta|no banco|no extrato|ate agora))*$|^(?:(?:ainda|aqui|recebi|chegou|caiu|entrou|veio) )*nada(?: (?:ainda|aqui|na conta|por aqui|ate agora))*$/,
  details: new RegExp([
    '^(?:(?:quero|queria|posso|me|deixa eu|deixe eu) )?(?:(?:ver|mostrar?|mostre|manda) )?(?:os |mais )?detalhes(?: (?:da|dessa|desta) (?:conta|cobranca|despesa))?$',
    '^(?:que|qual) (?:conta|cobranca|despesa)(?: (?:e|eh|foi))?(?: (?:essa|esta|isso))?$',
    '^(?:do que|de que|o que|sobre o que) (?:e|eh|se trata|foi)(?: (?:isso|ess[ae](?: (?:conta|cobranca|despesa|valor))?))?$|^como assim$',
    // "Quando foi isso?", "quem mais foi?", "quanto deu no total?"
    '^(?:de )?(?:quando|onde|que dia|com quem|quem(?: mais)?) (?:e|eh|era|foi|foram|pagou|participou|estava)(?: (?:isso|mesmo|junto|ess[ae](?: (?:conta|cobranca|despesa))?))*$',
    '^(?:quanto|qual (?:e |era )?o (?:valor|total)) ?(?:(?:e|eh|era|foi|deu|ficou|mesmo|no total|ao todo|tudo|a conta(?: toda)?) ?)*$',
  ].join('|')),
  keep: new RegExp(`^(?:(?:pode )?mant(?:er|enho|em|enha)(?: (?:em )?(?:${MONEY})(?: reais)?)?|(?:eu )?(?:nao aceito|nao concordo|recus(?:o|ar))|(?:o )?valor (?:e|eh|esta|ta) (?:esse|certo|correto)(?: mesmo)?|deixa (?:o valor )?(?:como esta|assim))(?: (?:o|esse|a|essa) (?:valor|cobranca|sugestao))?$`),
  mute: /^(?:parar?|pare) de (?:me )?lembrar(?: (?:disso|dessa conta|dessa cobranca))?$|^nao (?:me |precisa )?lembr(?:e|a|ar)(?: (?:mais|disso|mais disso))?$|^silenciar?(?: (?:os )?lembretes?)?$/,
  mistake: /^(?:(?:acho que|deve ser|deve ter sido|isso (?:e|foi)|foi|e|eh|so pode ser) )*(?:um )?(?:engano|equivoco)(?: (?:seu|teu|isso|ai))*$|^(?:(?:cobrou|mandou)(?: (?:a|para a?))? )?(?:pessoa|numero) errad[ao]$|^(?:isso )?(?:e|eh|era|foi) (?:para|com) outra pessoa$/,
  notMine: new RegExp(`^(?:mas )?(?:eu )?(?:${[
    '(?:essa |isso )?nao (?:e|eh|foi|era) (?:minha|meu|comigo|eu|para mim)',
    'nao (?:devo|pago|vou pagar)(?: (?:isso|nada|(?:ess[ae]|esta?)(?: (?:conta|cobranca|valor))?))*',
    'nao sei (?:do que|o que) (?:e|eh|se trata)(?: isso)?',
    'nao tenho nada a ver(?: com isso)?',
  ].join('|')})$`),
  otherDay: /^(?:(?:eu )?(?:vou pagar|pago|acerto|vejo|resolvo) )?(?:outro dia|depois|mais tarde|mais pra frente|assim que (?:der|puder))$|^(?:hoje|agora|esse mes) nao (?:da|consigo|posso|tenho)(?: pagar)?$|^nao (?:tenho|consigo|posso)(?: pagar)? (?:agora|hoje|esse mes)$/,
  otherValue: /^(?:(?:quero |vou |pode )?(?:propor|sugerir|cobrar|mandar|colocar) )?(?:um )?outro valor$|^(?:quero )?(?:corrigir|mudar|alterar|trocar|ajustar)(?: o)?(?: valor)?$/,
  // Reconhecer que o erro foi de quem cobrou: o valor sugerido está certo, ou a pessoa não estava mesmo na conta.
  ownMistake: /^(?:(?:e |eh |foi )?verdade|(?:voce |ele |ela )?tem razao|(?:eu )?(?:errei|me enganei|me confundi)(?: (?:mesmo|a conta|no valor|na conta))*|(?:foi )?(?:engano|erro|falha)(?: (?:meu|minha|mesmo))*|foi mal(?: mesmo)?)$/,
  // "Eu pago" e "te pago" são o que a pessoa vai fazer. "Pago", sozinho, é o que já foi feito.
  paid: /^(?:(?:sim|mas)[, ]+)?(?:(?:eu )?(?:ja )?(?:te |lhe )?(?:paguei|acertei|transferi|enviei|mandei|depositei|fiz(?: o)? pix|mandei o pix|pix feito)|(?:ja )?(?:esta|ta|foi) pag[oa]|pag[oa])(?: (?:tudo|isso|sim|ja|ele|ela|essa|essa conta|ontem|hoje))*$/,
  received: /^(?:(?:sim|ja|ok)[, ]+)*(?:recebi|recebido|chegou|caiu|entrou|veio)(?: (?:sim|aqui|tudo|certinho|ja|o (?:pix|dinheiro|pagamento)|na conta|esse pagamento))*$|^(?:o )?(?:pix|pagamento|dinheiro) (?:ja )?(?:chegou|caiu|entrou)$|^(?:ja )?(?:esta|ta)(?: aqui)? (?:aqui|na conta|no banco)$/,
  receivedBare: /^(?:sim[, ]+)?confirm(?:o|ado|ar)(?: (?:sim|o (?:recebimento|pagamento)|esse pagamento))?$/,
  refuse: /^(?:eu )?(?:recus(?:o|ar|a|ad[ao])|rejeito|nao (?:aceito|reconheco|quero aceitar|vou aceitar))(?: (?:isso|nada disso|(?:ess[ae]|est[ae]|a|o)(?: (?:conta|cobranca|despesa|divisao|valor|pagamento|novo valor))?))?(?=$|,? (?:motivo|porque|pois)\b|, \D+$)/,
  remind: /^(?:(?:pode )?(?:lembrar?|cobrar?)(?: (?:el[ea]|de novo|novamente))?|(?:enviar?|mandar?|manda) (?:um )?lembrete)$/,
  same: /^(?:(?:cobrar?|mandar?|manda|enviar?|reenviar?|pedir)(?: (?:de novo|novamente|outra vez))|reenviar)$/,
  share: /^(?:pode )?(?:(?:re)?divid(?:ir|e|a)|rach(?:ar|a)|repart(?:ir|e)|redistribu(?:ir|i|a))(?: (?:de novo|(?:o|esse) valor|(?:a|essa) parte(?: del[ea])?|isso))?(?: (?:entre|com|por) (?:todos|todo mundo|quem ficou|nos|os outros|a gente|os demais|o resto))?$/,
  seen: /^(?:entendi|vi(?: (?:aqui|sim))?|li(?: aqui)?|anotado|pode deixar|deixa comigo|ja vejo|vou ver|ta|top)$/,
  tooMuch: /^(?:(?:isso )?(?:esta|ta) |achei |que |muito )+(?:car[oa]|alt[oa]|salgad[oa]|errad[oa])(?: demais)?(?: (?:o|esse) valor)?$/,
  // "Vou pagar", "já te pago", "depois eu mando": reconhece a conta, sem dizer o dia.
  willPay: /^(?:(?:pode )?deixa que )?(?:(?:ja|depois|logo|mais tarde|daqui a pouco|quando (?:der|puder)|assim que (?:der|puder)) )?(?:eu (?:pago|mando|acerto|transfiro)|(?:eu )?(?:te|lhe) (?:pago|mando|acerto|transfiro|passo)|(?:eu )?vou (?:te )?(?:pagar|mandar|acertar|transferir|fazer(?: o)? pix)|ja faco o pix)(?: (?:sim|ja|isso|ess[ae](?: conta)?|(?:a )?minha parte|depois|logo|mais tarde|daqui a pouco|o pix|o dinheiro|quando (?:der|puder)|assim que (?:der|puder)))*$/,
  withMe: /^(?:pode )?(?:deix(?:a|ar|e|o)|fic(?:a|ar|o))(?: (?:essa|isso|a parte del[ea]))? (?:comigo|assim|como esta)$/,
  withMeLoose: /^(?:eu )?(?:pago|assumo|banco|cubro)(?: (?:essa parte|a parte del[ea]|tudo|isso|eu))?$/,
};

// Quem não esteve, não usou ou não comprou. O nome que vier junto ("nesse almoço") precisa ser o da conta.
const NOT_THERE = new RegExp('^(?:mas )?(?:eu )?(?:nao|nem) (?:cheguei a )?(?:fui|participei|estava|estive|comi|bebi|almocei|jantei|usei|andei|viajei|comprei|pedi|entrei|dividi|combinei)' +
  '(?: (?:eu|la|junto|nada|isso|disso|nesse dia|com (?:voces?|eles|elas?|ele|ninguem)))*(?: (?:(?:n?ess[ae]|dess[ae]|n[oa]|d[oa]|[oa]|pr[ao]) )?(\\D+?))?(?: com (?:voces?|eles|elas?|ele))?(?: nao)?$');
// "Que almoço?", "qual almoço é esse?"
const WHICH_ONE = /^(?:que|qual) (\D+?)(?: (?:e|eh|foi|era) (?:ess[ae]|isso|mesmo))?$/;
// "Era 50", "foi só 50", "não era 75, era 50", "tá errado, fica 60 então": o valor sozinho, que só faz sentido com a conta na frente.
const DID = '(?:comi|bebi|consumi|pedi|usei|peguei)';
const BEFORE_VALUE = `(?:(?:na verdade|mas|nao|isso|(?:isso |o valor )?(?:esta|ta) errado|errado|nao (?:e|eh|era|foi) (?:isso|tudo isso|(?:${MONEY})(?: reais)?)|eu so ${DID}(?: [a-z ]{1,30})?|so ${DID}(?: [a-z ]{1,30})?),? )*`;
const VALUE_VERB = '(?:era|foi|e|eh|sao|deu|seria|pode ser|fic(?:a|ou)|fech[ao](?:mos)?|cobrar?|propo(?:r|nho)|sugiro|aceito|(?:corrig(?:ir|e)|mud(?:ar|a|e)|alter(?:ar|a|e)|ajust(?:ar|a|e)|baix(?:ar|a|e)|coloc(?:ar|a|o)|bot(?:ar|a|o)|deix(?:ar|a|o)|faz|faco|poe)(?: o valor)?)';
const ONLY_VALUE = new RegExp(`^${BEFORE_VALUE}(?:acho que )?(?:(?:a )?minha parte )?(?:${VALUE_VERB}\\s+)?(?:(?:em|por|para|pra) )?(?:so |de |uns )?(${MONEY})(?: reais| conto| pila)?(?: (?:entao|mesmo|(?:esta|ta) bom|e pronto))*$`);
const PLAIN_VALUE = new RegExp(`^(${MONEY})(?: reais)?$`);
// "Eu só bebi, foi 20": o começo da frase explica o valor.
const EXPLAINED = new RegExp(`^(?:eu )?so ${DID}\\b[^,]*,`);
// "Comi só 30" e "não era 50?" dizem o valor sem pedir a mudança: o bot confirma antes de enviar.
const MAYBE_VALUE = new RegExp(`^(?:(?:eu )?${DID} (?:uns )?(${MONEY})(?: reais)?|nao (?:era|foi|e|eh|seria) (?:so |uns )?(${MONEY})(?: reais)?)$`);
// "Veio 20", "só chegou 20", "foi 20 só": o que entrou, para quem ouviu que a pessoa pagou.
const CAME = new RegExp(`^(?:(?:sim|ja|ok|so|mas)[, ]+)*(recebi|veio|vieram|chegou|chegaram|caiu|cairam|entrou|entraram|foi|foram|era|eram|mandou|pagou)(?: (?:aqui|na conta|so|os|uns))* (${MONEY})(?: reais| conto)?(?: (?:so|sim|aqui|na conta|por enquanto|mesmo))*$`);
const THEY_CAME = new RegExp(`^(?:sim[, ]+)?os (${MONEY})(?: reais)? (?:ja )?(?:chegaram|cairam|entraram|vieram|estao aqui|estao na conta)(?: (?:sim|aqui|na conta|ja))*$`);
// "Pago metade agora", "te mando 30 hoje": ainda vai acontecer.
const WILL_PAY_PART = new RegExp(`^(?:eu )?(?:vou (?:te )?(?:pagar|mandar)|(?:te )?(?:pago|mando|passo)) (?:so )?(?:a )?(?:metade|uma parte|(?:${MONEY})(?: reais)?)(?: (?:agora|hoje|ja|por enquanto|primeiro|e o resto depois))*$`);
// "Aceito pagar 50", "só pago 50": o valor que a pessoa topa. Já "pago 75" só aceita a conta quando ela é de 75.
const AGREES_TO = new RegExp(`^(?:eu )?(?:(aceito|topo)(?: (?:pagar|receber))?|so (?:aceito|devo|pago|topo|vou pagar)(?: pagar)?)(?: (?:os|uns|esses))? (${MONEY})(?: reais)?$`);
const PAYS = new RegExp(`^(?:eu )?(?:te )?(?:pago|vou pagar)(?: (?:os|esses))? (${MONEY})(?: reais)?(?: sim)?$`);
// "Aceito, pago sexta" e "aceito e já paguei": o que vem depois do aceite diz mais do que ele.
const ACCEPTED = /^(?:eu )?(?:aceito|reconheco|sim)(?: sim)?(?:,| e| mas)+ (?:mas )?/;
const amountOf = (match) => (match ? parsePositiveMoney(match[1]) : null);

function createChargeAnswers({ today }) {
  // "Vou pagar amanhã" e "pago dia 5". Sobrando qualquer outra palavra ("vou pagar a luz amanhã"), não é daqui.
  // `alone` aceita também só o dia ("semana que vem", "até sexta"), que responde a um lembrete.
  function readDay(command, { alone = false } = {}) {
    const promise = readPromise(command);

    if (!promise && !alone) {
      return null;
    }

    const { due, rest } = takeNext(promise ? promise.rest : command, today());
    const others = promise ? /\b(?:isso|essa|esta|tudo|voce|o pix|essa conta|para|pra|el[ea]|ate|so|la)\b/g : /\b(?:acho que|ate|em|eu (?:pago|mando)|la|na|no|para|pode ser|pra|pro|so|talvez|te (?:pago|mando))\b/g;

    return due && !rest.replace(others, ' ').trim() ? due : null;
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

  const reasonIn = (text) => String(text).match(/\b(?:motivo|porque|pois)\s*:?\s*(.+)$/i)?.[1] || String(text).match(/^[^,]+,\s*(\D+)$/)?.[1] || null;

  // "Não fui nesse almoço": quem não estava não deve. O nome dito junto precisa ser o da conta.
  function readAbsence(text, command) {
    const [absent, topic = ''] = command.match(NOT_THERE) || [];
    const reason = String(text).trim();

    return absent ? { ...(subjectWords(topic).length ? { about: topic } : {}), reason } : PATTERNS.notMine.test(command) || PATTERNS.mistake.test(command) ? { reason } : null;
  }

  // "Veio 20", "foi 20 só": quanto entrou. Só com "foi" ou "era", o bot confirma antes de registrar.
  function readCame(command) {
    const [, verb = '', value = command.match(THEY_CAME)?.[1]] = command.match(CAME) || [];

    return value ? { amount: parsePositiveMoney(value), ...(/^(?:era|foi|foram|mandou|pagou)/.test(verb) ? { unsure: true } : {}) } : null;
  }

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

      const rest = command.replace(ACCEPTED, '');
      const answered = rest === command ? loose : said;
      const paid = PATTERNS.paid.test(rest) ? {} : readPaid(rest === command ? text : rest, 'inform_payment');
      const date = readDay(rest);

      if (paid) {
        return answered('paguei', paid);
      }

      if (date) {
        return answered('prometer', { date });
      }

      const absence = readAbsence(text, command);

      if (absence) {
        return loose('recusar', absence);
      }

      if (PATTERNS.willPay.test(rest)) {
        return answered('aceitar');
      }

      if (PATTERNS.tooMuch.test(command)) {
        return loose('contestar');
      }

      const whole = amountOf(command.match(PAYS));

      if (whole) {
        return loose('aceitar', { amount: whole });
      }

      if (sure || PATTERNS.acceptBare.test(command)) {
        return bare('aceitar');
      }

      // "Ok" e "beleza" podem ser só um "vi": com o dinheiro de alguém no meio, o bot mostra as opções de novo.
      return later || leave ? bare('adiar') : no ? bare('recusar') : agreed || PATTERNS.seen.test(command) || WILL_PAY_PART.test(command) ? bare('mostrar') : null;
    },

    // Alguém não concordou com o valor que a pessoa cobrou.
    contestacao(text, command, { agreed, later, no, sure }) {
      if (PATTERNS.agree.test(command)) {
        return said('concordar');
      }

      if (PATTERNS.agreeLoose.test(command) || PATTERNS.ownMistake.test(command)) {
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

      return later ? bare('adiar') : agreed || sure || no || PATTERNS.seen.test(command) ? bare('mostrar') : null;
    },

    // Alguém disse que pagou.
    pagamento(text, command, { agreed, later, leave, no, sure }) {
      if (PATTERNS.deny.test(command)) {
        return said('nao_recebi');
      }

      if (PATTERNS.received.test(command)) {
        return said('recebi');
      }

      if (PATTERNS.denyLoose.test(command)) {
        return loose('nao_recebi');
      }

      // "Recebi 600" também é dinheiro que entrou de outro lugar: com valor, só logo depois do aviso.
      const partial = readPaid(text, 'confirm_receipt') || readCame(command);
      const alone = amountOf(command.match(PLAIN_VALUE));

      if (partial || alone) {
        return loose('recebi', partial || { amount: alone, asks: true });
      }

      return sure || PATTERNS.receivedBare.test(command) ? bare('recebi')
        : later || leave ? bare('adiar') : no ? bare('nao_recebi') : agreed || PATTERNS.seen.test(command) ? bare('mostrar') : null;
    },

    // Alguém não reconheceu a conta: o que fazer com aquela parte.
    recusa(text, command, { agreed, later, leave }) {
      if (PATTERNS.withMe.test(command)) {
        return said('ficar');
      }

      if (PATTERNS.withMeLoose.test(command) || PATTERNS.ownMistake.test(command)) {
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
      const date = readDay(command, { alone: true });

      if (paid) {
        return loose('paguei', paid);
      }

      if (date) {
        return loose('prometer', { date });
      }

      if (later || PATTERNS.otherDay.test(command) || PATTERNS.willPay.test(command)) {
        return loose('outro_dia');
      }

      if (WILL_PAY_PART.test(command)) {
        return loose('ciente');
      }

      // "Ok" para um lembrete é só um "vi".
      return agreed || leave || PATTERNS.seen.test(command) ? bare('ciente') : sure || no ? bare('mostrar') : null;
    },

    // Uma conta que a pessoa tem a receber, aberta por ela na lista.
    receber(text, command, { later, leave }) {
      const received = PATTERNS.received.test(command) ? {} : readPaid(text, 'confirm_receipt') || readCame(command);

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

    return (VALUE_FOR[kind] ? readValueAlone(kind, typed, text, command) : null) || readWhich(command);
  }

  // Um número sozinho, sem dizer o que é, só vira proposta depois de a pessoa confirmar.
  function readValueAlone(kind, typed, text, command) {
    const [, agrees, agreed] = command.match(AGREES_TO) || [];

    // "Aceito 2" é o número da lista.
    if (agreed && !(/^(?:eu )?aceito \d$/.test(command))) {
      return loose(VALUE_FOR[kind], { amount: parsePositiveMoney(agreed), unsure: true, ...(agrees ? { agrees: true } : {}) });
    }

    const amount = amountOf(command.match(ONLY_VALUE));

    if (amount) {
      const isNumber = /^aceito\b/.test(command) && amount < 10;
      const [, why] = command.match(EXPLAINED) ? String(text).match(/^([^,]+),/) || [] : [];

      return isNumber ? null : loose(VALUE_FOR[kind], { amount, ...(why ? { reason: why.trim() } : {}), ...(PLAIN_VALUE.test(command) || /^aceito\b|\bacho que\b/.test(command) ? { unsure: true } : {}) });
    }

    const [, did, asked] = command.match(MAYBE_VALUE) || [];
    // "Comi 30" pode ser um gasto novo. "Comi só 30" compara com o valor do aviso.
    const maybe = asked ? /\?\s*$/.test(typed) && asked : /(?:^|\s)(?:s[oó]|apenas|somente)(?=\s)/i.test(typed) && did;

    return maybe ? loose(VALUE_FOR[kind], { amount: parsePositiveMoney(maybe), unsure: true }) : null;
  }

  function readWhich(command) {
    const [, topic = ''] = command.match(WHICH_ONE) || [];

    return subjectWords(topic).length ? loose('detalhes', { about: topic }) : null;
  }

  return { read, readDay };
}

module.exports = { PLAIN_VALUE, createChargeAnswers };
