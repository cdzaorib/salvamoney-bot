'use strict';

const { validDay } = require('./card-cycle');
const { MONEY_TEXT, formatShort, fromCents, normalizedCommand, parsePositiveMoney, plainValue, toCents } = require('./finance-utils');
const { debtLabel } = require('./financial-planner');
const { newSaving, savedTowardsGoal } = require('./month-goal');
const { roundFriendly, savingsLadder } = require('./savings-ladder');
const { about } = require('./savings-spots');
const { sessionTag } = require('./user-data');

const MIN_INCOME_CENTS = 10000;
const MAX_VALUE = 10000000;
const INCOME_ANSWER = new RegExp(`^(?:(?:agora|eu|e|eh|sao|da|uns|umas|cerca de|mais ou menos|em media|passou (?:a ser|para)|(?:subiu|foi) para|vai ser|recebo|ganho),? )*(${MONEY_TEXT})(?: reais)?(?: (?:por|todo|ao) mes)?(?: (?:todo )?dia (\\d{1,2}))?$`, 'i');
const LEVEL_ANSWERS = [/^(?:o |a )?(?:bom|1|primeir[oa])$/, /^(?:o |a )?(?:muito bom|2|segund[oa])$/, /^(?:o |a )?(?:excelente|3|terceir[oa])$/];

const EVERY_MONTH = '(?:(?:por|ao|todo|todos os|cada) (?:mes|meses)|mensal|mensais|mensalmente)';
const ADVICE = /^(?:quanto (?:eu )?(?:devo|deveria|posso|preciso|e bom|e ideal|consigo|da (?:pra|para)) (?:guardar|economizar|poupar|juntar)|quanto (?:guardar|economizar|poupar)|como (?:eu )?(?:guardar|economizar|poupar|juntar) dinheiro|me ajud[ae] a (?:guardar|poupar|juntar)(?: dinheiro)?|quero (?:comecar a )?(?:guardar|economizar|poupar|juntar)(?: dinheiro)?)(?: (?:por|todo|ao|esse|este|no) mes)?$/;
const EXAMPLE = new RegExp(`^quanto devo guardar ganhando (${MONEY_TEXT})$`, 'i');
const GOAL = [
  new RegExp(`^(?:(?:eu )?(?:quero|vou|pretendo|preciso) )?(?:guardar|economizar|poupar|juntar) (${MONEY_TEXT})(?: reais)? ${EVERY_MONTH}$`, 'i'),
  new RegExp(`^(?:minha )?meta (?:mensal )?(?:e |de )?(?:guardar |economizar |poupar )?(${MONEY_TEXT})(?: reais)? ${EVERY_MONTH}$`, 'i'),
  new RegExp(`^(?:(?:eu )?(?:quero|vou|pretendo|preciso) )?(?:guardar|poupar|juntar) (${MONEY_TEXT})(?: reais)?$`, 'i'),
  // "Meta do mês 200", "definir minha meta mensal de 200", "minha meta é guardar 200".
  new RegExp(`^(?:(?:criar?|defin(?:ir|e|a)|coloc(?:ar?|que)|bot(?:ar?|e)|quero|nova|uma|minha|a) )*meta (?:(?:d[oe]|deste|desse|para o|pro) mes|mensal)(?: (?:e|de|em|para|pra|guardar|economizar|poupar|juntar))* (${MONEY_TEXT})(?: reais)?$`, 'i'),
  new RegExp(`^(?:a )?(?:minha )?meta e (?:de )?(?:guardar|poupar|juntar) (${MONEY_TEXT})(?: reais)?(?: (?:n?esse|n?este|no) mes)?$`, 'i'),
  new RegExp(`^(?:mudar?|alterar?|aumentar?|diminuir|trocar?|atualizar?) (?:o valor d)?(?:a )?minha meta(?: (?:do mes|mensal|de economia))? (?:para|pra) (${MONEY_TEXT})(?: reais)?(?: ${EVERY_MONTH})?$`, 'i'),
];
const MOVE = '(?:adicion|bot|coloc|deposit)(?:ar?|ei)|coloque|coloquei|bote|poe|ponha|pus|mandei|joguei|passei|transfer(?:i|ir)|transfere';
const SAVED = new RegExp(`^(?:eu )?(?:ja )?(guardei|poupei|juntei|economizei|separei|reservei|investi|apliquei|${MOVE}) (?:mais )?(${MONEY_TEXT})(?: reais)?(?: (?:hoje|agora|ontem|(?:n?esse|n?este) (?:mes|ano)|(?:em|para|pra|pro|n[oa]s?|d[oa]s?) (.{1,60})))?$`, 'i');
const TAKEN = new RegExp(`^(?:eu )?(?:tirei|usei|resgatei|saquei|retirei|peguei) (${MONEY_TEXT})(?: reais)? (?:d[oae]s?|que) (?:minhas? |meus? |que )?(?:(reserva)(?: de emergencia)?|poupanca|guardad[oa]|guardei|caixinha|cofrinho|cofre|investimentos?|economias?)$`, 'i');
const TAKEN_FROM = new RegExp(`^(?:eu )?(?:tirei|usei|resgatei|retirei|peguei) (${MONEY_TEXT})(?: reais)? (?:d[oae]s?|que guardei para) (.{2,60})$`, 'i');
const UNDO = /^(?:desfazer|apagar|cancelar) (?:o |a )?(?:ultim[oa] )?(?:guardado|guardei|valor guardado|economia)$/;
const SUMMARY = /^(?:quanto (?:eu )?(?:ja )?(?:guardei|poupei|juntei|tenho guardado|consegui guardar)|minhas economias|meu guardado)(?: (?:(?:n?esse|n?este) (?:mes|ano)|ate agora))?$/;
const SAVINGS_PLACE = /\b(?:poupanca|caixinha|cofrinho|cofre|reserva|tesouro|cdb|lc[ia]|fundos?|ac(?:ao|oes)|etfs?|fiis?|bolsa|cripto\w*|bitcoin|renda fixa|corretora|previdencia|investimentos?|banco)\b/;
const A_GOAL = /^metas? /;
// "economizei 50 no mercado" é ter gasto menos; "investi 500 em um curso" é gasto.
const MOVES = new RegExp(`^(?:${MOVE})$`);
const NEEDS_PLACE = new RegExp(`^(?:apliquei|economizei|investi|${MOVE})$`);

function parseSaved(command) {
  const match = command.match(SAVED);
  const value = match && parsePositiveMoney(match[2]);

  if (!value || value > MAX_VALUE) {
    return null;
  }

  const [, verb, , rest] = match;
  const target = rest ? rest.replace(/^(?:minha |meu |a |o |um |uma )/, '') : '';
  const isSaving = target ? !NEEDS_PLACE.test(verb) || SAVINGS_PLACE.test(target) || A_GOAL.test(target) : !MOVES.test(verb);

  return isSaving ? { action: 'saved', target, value, verb } : null;
}

function parseSavingsCommand(text) {
  const command = normalizedCommand(text);

  if (ADVICE.test(command)) {
    return { action: 'advice' };
  }

  const income = parsePositiveMoney((command.match(EXAMPLE) || [])[1]);

  if (income && income <= MAX_VALUE) {
    return { action: 'example', value: income };
  }

  if (SUMMARY.test(command)) {
    return { action: 'summary' };
  }

  if (UNDO.test(command)) {
    return { action: 'undo' };
  }

  const goal = GOAL.map((pattern) => command.match(pattern)).find(Boolean);
  const goalValue = goal && parsePositiveMoney(goal[1]);

  if (goalValue && goalValue <= MAX_VALUE) {
    return { action: 'goal', value: goalValue };
  }

  const taken = command.match(TAKEN);
  const takenFrom = !taken && command.match(TAKEN_FROM);
  const takenValue = (taken || takenFrom) && parsePositiveMoney((taken || takenFrom)[1]);

  if (takenValue && takenValue <= MAX_VALUE) {
    return taken
      ? { action: 'taken', reserve: Boolean(taken[2]), value: takenValue }
      : { action: 'takenFrom', target: takenFrom[2], value: takenValue };
  }

  return parseSaved(command);
}

function ladderLines(incomeCents, profile, note = '') {
  return [
    `💰 Com ${formatShort(incomeCents)} por mês${note}:`,
    ...savingsLadder(incomeCents, profile.faixasEconomia).map(({ cents, nivel }) => `• guardar ${formatShort(cents)} é *${nivel}*`),
  ];
}

function monthsText({ months }) {
  return months === 1 ? 'No último mês' : `Nos últimos ${months} meses`;
}

function cutLine({ flexible }) {
  return flexible ? ` Onde dá para mexer: ${flexible.nome}, com ${formatShort(roundFriendly(flexible.cents))} por mês.` : '';
}

// Compara os níveis com o que a pessoa realmente gasta.
function habitLines(levels, { habit, surplusCents }) {
  if (surplusCents === null) {
    return ['Quando você tiver um mês de gastos anotados, eu digo qual deles cabe no seu bolso.'];
  }

  const spent = `${monthsText(habit)} você gastou ${about(habit.cents)} por mês`;

  if (surplusCents <= 0) {
    return [`${spent}, ${surplusCents < 0
      ? `${about(-surplusCents)} a mais do que recebe. Antes de guardar, o primeiro passo é zerar essa diferença.`
      : 'tudo o que recebe. Antes de guardar, o primeiro passo é abrir uma folga.'}${cutLine(habit)}`];
  }

  const left = `${spent}, então sobram ${about(surplusCents)}.`;
  const fits = levels.filter(({ cents }) => cents <= surplusCents).pop();
  const next = levels[levels.indexOf(fits) + 1];

  if (!fits) {
    return [`${left} Comece guardando ${formatShort(roundFriendly(surplusCents / 2, Math.floor))} e aumente aos poucos.${cutLine(habit)}`];
  }

  return [
    `${left} O *${fits.nivel}* já cabe no seu mês. 👏`,
    ...(next ? [`Para chegar ao *${next.nivel}*, faltam ${about(next.cents - surplusCents)}.${cutLine(habit)}`] : []),
  ];
}

function questionLine(currentGoal, { habit, surplusCents }) {
  if (surplusCents !== null && surplusCents <= 0) {
    return `Se quiser começar pequeno, envie: *guardar 50 por mês*.${habit ? ' Para ver onde cortar: *onde posso economizar?*' : ''}`;
  }

  return currentGoal > 0
    ? `Sua meta hoje é guardar ${formatShort(currentGoal)} por mês. Para mudar, responda *bom*, *muito bom* ou *excelente*.`
    : 'Qual você quer como meta? Responda *bom*, *muito bom* ou *excelente*, ou mande outro valor: *guardar 800 por mês*.';
}

function debtLine([debt]) {
  return debt
    ? [`⚠️ Você tem dívida com juros altos (${debtLabel(debt.tipo)}, ${formatShort(toCents(debt.saldo))}). Use esse valor primeiro para quitá-la: ela cresce mais rápido do que qualquer aplicação rende.`]
    : [];
}

const PAY_ARRIVED = '💰 Salário na conta! O melhor momento de guardar é agora, antes de gastar.';

function payGoalLines({ goalCents: goal, month, savings }) {
  const missing = goal - savedTowardsGoal(savings, { from: month });

  return [
    PAY_ARRIVED,
    missing > 0
      ? `Separe *${formatShort(missing)}* para a meta deste mês e me avise: *guardei ${formatShort(missing).replace('R$ ', '')}*.`
      : 'A meta deste mês já está guardada. 👏',
    'Para ver o que fica livre: *quanto posso gastar?*',
  ].join('\n');
}

// Conversa sobre guardar dinheiro: quanto é bom para esta renda, a meta do mês e o que já foi guardado.
function createSavingsAdviceService({ destinations = [], financeData, loadSituation, now = () => new Date() }) {
  // `justPaid`: a pessoa acabou de contar que o salário caiu.
  async function advise(session, { justPaid = false } = {}) {
    const situation = await loadSituation(sessionTag(session));

    if (situation.incomeCents < MIN_INCOME_CENTS) {
      return {
        message: `${justPaid ? 'Boa! 🎉 Quanto caiu' : 'Quanto você recebe por mês'}? Responda só o valor, ou conte também o dia: *recebo 3000 todo dia 5*.\nCom isso eu digo quanto é bom, muito bom e excelente guardar.`,
        pending: { acao: 'renda' },
      };
    }

    if (justPaid && situation.goalCents > 0) {
      return { clear: true, message: payGoalLines(situation) };
    }

    const levels = savingsLadder(situation.incomeCents, situation.profile.faixasEconomia);
    const canChoose = situation.surplusCents === null || situation.surplusCents > 0;

    return {
      message: [
        ...(justPaid ? [[PAY_ARRIVED]] : []),
        ladderLines(situation.incomeCents, situation.profile, situation.profile.tipoRenda === 'variavel' ? ', contando um mês mais fraco' : ''),
        habitLines(levels, situation),
        debtLine(situation.expensiveDebts),
        [questionLine(situation.goalCents, situation)],
      ].filter((lines) => lines.length).map((lines) => lines.join('\n')).join('\n\n'),
      ...(canChoose ? { pending: { acao: 'guardar', valores: levels.map(({ cents }) => cents) } } : { clear: true }),
    };
  }

  // "Quanto guardar ganhando 3000?" pode ser a renda de outra pessoa: mostra sem gravar.
  async function example(session, value) {
    const cents = toCents(value);
    const { incomeCents, profile } = await loadSituation(sessionTag(session));

    if (cents < MIN_INCOME_CENTS) {
      return await advise(session);
    }

    return {
      message: [
        ladderLines(cents, profile).join('\n'),
        incomeCents === cents
          ? 'Para ver o que cabe nos seus gastos: *quanto devo guardar?*'
          : `Essa é a sua renda? Responda *SIM* e eu anoto${incomeCents ? ` no lugar de ${formatShort(incomeCents)}` : ''}.`,
      ].join('\n\n'),
      ...(incomeCents === cents ? {} : { pending: { acao: 'comando', comando: `recebo ${plainValue(value)}` } }),
    };
  }

  // Resposta a "quanto você recebe por mês?": só o valor já basta.
  async function replyIncome(session, pending, { no, text }) {
    if (no) {
      return { clear: true, message: 'Tudo bem. Quando quiser, envie *recebo 3000 todo dia 5*.' };
    }

    const [, amount, day] = normalizedCommand(text).match(INCOME_ANSWER) || [];
    const value = amount && parsePositiveMoney(amount);

    if (!value || value > MAX_VALUE) {
      return null;
    }

    await financeData.note(sessionTag(session), {
      'perfilFinanceiro/rendaMensal': value,
      ...(validDay(day) ? { 'perfilFinanceiro/diaRecebimento': validDay(day) } : {}),
      'perfilFinanceiro/updatedAt': now().toISOString(),
    });

    return await advise(session);
  }

  async function setGoal(session, cents) {
    const tag = sessionTag(session);
    const { month, surplusCents } = await loadSituation(tag);
    const path = `metasEconomia/${financeData.monthKeyOf(month)}`;
    const timestamp = now().toISOString();
    const value = fromCents(cents);

    await financeData.note(tag, {
      'perfilFinanceiro/metaMensal': value,
      [`${path}/ativo`]: true,
      [`${path}/createdAt`]: (await financeData.read(tag, `${path}/createdAt`)) || timestamp,
      [`${path}/descricao`]: 'Economia mensal',
      [`${path}/updatedAt`]: timestamp,
      [`${path}/valorMeta`]: value,
    });

    return {
      clear: true,
      message: [
        `Meta definida ✅ Guardar *${formatShort(cents)} por mês*. Em um ano, são ${formatShort(cents * 12)}.`,
        ...(surplusCents !== null && surplusCents < cents
          ? [`⚠️ Pelos seus gastos recentes, vai precisar gastar ${about(cents - Math.max(surplusCents, 0))} a menos por mês.`]
          : []),
        '',
        'Esse valor já fica separado quando você perguntar *quanto posso gastar?*.',
        'Quando guardar, me avise: *guardei 500*. Para saber onde deixar o dinheiro: *como investir*.',
      ].join('\n'),
    };
  }

  // Onde o valor guardado fica entre bom, muito bom e excelente para a renda desta pessoa.
  function levelLine({ incomeCents, profile }, saved) {
    if (saved <= 0 || incomeCents < MIN_INCOME_CENTS) {
      return '';
    }

    const levels = savingsLadder(incomeCents, profile.faixasEconomia);
    const reached = levels.filter(({ cents }) => cents <= saved).pop();
    const next = levels[levels.indexOf(reached) + 1];

    return [
      ...(reached ? [`Para a sua renda, isso já é *${reached.nivel}*${next ? '.' : '! 🏆'}`] : []),
      ...(next ? [`Com mais ${formatShort(next.cents - saved)}, fica *${next.nivel}*.`] : []),
    ].join(' ');
  }

  function progressLine(situation) {
    const { goalCents: goal, month, savings } = situation;
    const saved = savedTowardsGoal(savings, { from: month });

    if (saved < 0) {
      return `Neste mês você tirou ${formatShort(-saved)} a mais do que guardou.`;
    }

    const progress = goal > 0 && saved < goal ? `Neste mês: ${formatShort(saved)} de ${formatShort(goal)}. Faltam ${formatShort(goal - saved)}.` : '';
    const total = goal > 0
      ? `Neste mês já são ${formatShort(saved)}. Meta de ${formatShort(goal)} batida! 🎉`
      : `Neste mês você já guardou ${formatShort(saved)}. Para ter uma meta: *quanto devo guardar?*`;

    return [progress || total, levelLine(situation, saved)].filter(Boolean).join('\n');
  }

  // Grava o que foi guardado (ou retirado, com valor negativo) e atualiza a reserva junto.
  async function record(session, { cents, reserve, target }) {
    const tag = sessionTag(session);
    const situation = await loadSituation(tag);
    const destino = reserve ? 'reserva' : 'geral';
    const reserveCents = Math.max(toCents(situation.profile.reservaAtual) + cents, 0);

    await financeData.note(tag, {
      ...newSaving({ cents, destino, now: now(), para: target, today: situation.today }),
      ...(reserve ? { 'perfilFinanceiro/reservaAtual': fromCents(reserveCents) } : {}),
    });

    return {
      progress: progressLine({ ...situation, savings: [...situation.savings, { cents, date: situation.today, destino }] }),
      reserveLine: reserve ? `Sua reserva agora tem ${formatShort(reserveCents)}.` : '',
    };
  }

  // Despesa anual e meta com nome têm a própria conta. Valor negativo tira dela.
  async function toDestination(session, { target, value }) {
    for (const destination of target ? destinations : []) {
      const result = await destination(session, { target, value });

      if (result) {
        return result;
      }
    }

    return null;
  }

  async function save(session, { target, value, verb }) {
    const result = await toDestination(session, { target, value });

    if (result) {
      return result;
    }

    // "Separei 200 para o aluguel" e "reservei 300 no hotel" não são guardar.
    if (['reservei', 'separei'].includes(verb) && target && !SAVINGS_PLACE.test(target)) {
      return null;
    }

    const cents = toCents(value);
    const { progress, reserveLine } = await record(session, { cents, reserve: /\breserva\b/.test(target), target });

    return [
      `Anotado ✅ Você guardou *${formatShort(cents)}*.`, progress, reserveLine,
      A_GOAL.test(target) && `Não achei essa meta, então contei nas suas economias. Para criar: *quero juntar 5000 para ${target.replace(A_GOAL, '')}*.`,
    ].filter(Boolean).join('\n');
  }

  async function take(session, { reserve, value }) {
    const cents = toCents(value);
    const { progress, reserveLine } = await record(session, { cents: -cents, reserve, target: '' });

    return [`Anotado. Você tirou *${formatShort(cents)}* do que tinha guardado.`, reserveLine || progress].join('\n');
  }

  async function undo(session) {
    const tag = sessionTag(session);
    const { profile, savings } = await loadSituation(tag);
    // O uso da reserva anual é desfeito quando o pagamento é apagado.
    const last = savings.filter(({ pagamento }) => !pagamento)
      .sort((a, b) => String(b.em).localeCompare(String(a.em)))[0];

    if (!last) {
      return 'Não há nada guardado para desfazer.';
    }

    await financeData.note(tag, {
      [`economias/${last.id}`]: null,
      ...(last.destino === 'reserva'
        ? { 'perfilFinanceiro/reservaAtual': fromCents(Math.max(toCents(profile.reservaAtual) - last.cents, 0)) }
        : {}),
    });

    return `Desfeito ✅ Tirei o registro de ${formatShort(Math.abs(last.cents))}.`;
  }

  async function summary(session) {
    const situation = await loadSituation(sessionTag(session));
    const year = situation.today.slice(0, 4);
    const inYear = savedTowardsGoal(situation.savings, { from: `${year}-01-01` });
    const reserve = toCents(situation.profile.reservaAtual);
    const savedFor = (wanted) => situation.savings.filter(({ destino }) => destino === wanted).reduce((total, { cents }) => total + cents, 0);

    return [
      '🐷 *O que você já guardou*',
      progressLine(situation),
      ...(inYear > 0 ? [`Em ${year}: ${formatShort(inYear)}.`] : []),
      ...(reserve > 0 ? [`Reserva de emergência: ${formatShort(reserve)}.`] : []),
      ...(savedFor('anual') > 0 ? [`Para despesas anuais: ${formatShort(savedFor('anual'))}.`] : []),
      ...(savedFor('meta') > 0 ? [`Nas suas metas: ${formatShort(savedFor('meta'))}. Para ver: *minhas metas*.`] : []),
    ].join('\n');
  }

  async function reply(session, pending, { no, text, yes }) {
    const command = normalizedCommand(text);
    const chosen = LEVEL_ANSWERS.findIndex((pattern) => pattern.test(command));
    const values = Object.values(pending.valores || {});

    if (chosen >= 0 && values[chosen] > 0) {
      return await setGoal(session, values[chosen]);
    }

    const value = new RegExp(`^${MONEY_TEXT}(?: reais)?$`, 'i').test(command) ? parsePositiveMoney(command.replace(/ reais$/, '')) : null;

    if (value && value <= MAX_VALUE) {
      return await setGoal(session, toCents(value));
    }

    if (no) {
      return { clear: true, message: 'Tudo bem. Quando quiser, pergunte *quanto devo guardar?*' };
    }

    return yes ? { message: 'Qual deles? Responda *bom*, *muito bom* ou *excelente*.' } : null;
  }

  async function process(session, text) {
    const command = parseSavingsCommand(text);

    if (!command) {
      return null;
    }

    const actions = {
      advice: () => advise(session),
      example: () => example(session, command.value),
      goal: () => setGoal(session, toCents(command.value)),
      saved: () => save(session, command),
      summary: () => summary(session),
      taken: () => take(session, command),
      takenFrom: () => toDestination(session, { target: command.target, value: -command.value }),
      undo: () => undo(session),
    };

    return await actions[command.action]();
  }

  return { advise, process, reply, replyIncome };
}

module.exports = { SAVINGS_PLACE, createSavingsAdviceService, parseSavingsCommand };
