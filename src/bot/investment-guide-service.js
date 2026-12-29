'use strict';

const { isProhibitedRequest } = require('../research/investment-catalog');
const { debtPath, parseAnswer } = require('./advisor-service');
const {
  MONEY_TEXT, formatDateBr, formatShort, normalizedCommand, parsePositiveMoney, toCents,
} = require('./finance-utils');
const { debtLabel, reserveMonths } = require('./financial-planner');
const { educationMessage, prohibitedMessage } = require('./investment-research-service');
const { parseInvestmentSimulation, simulateInvestment } = require('./investment-simulation');
const { savingsLadder } = require('./savings-ladder');
const { about } = require('./savings-spots');
const { sessionTag } = require('./user-data');

const DEFAULT_PERIODS = [12, 60, 120];
const EXAMPLE_CENTS = 30000;
const GUIDE = [
  /^(?:eu )?(?:quero|queria|gostaria de|posso|preciso|vou|pretendo|devo)(?: (?:comecar a|aprender a|saber (?:como|onde)))? investir(?: .{1,40})?$/,
  /^(?:como|onde|em que|no que) (?:eu )?(?:(?:devo|posso|comeco|comecar|faco|consigo) )?(?:a |para |pra )?(?:investir|invisto|aplicar|aplico|deixar (?:meu|o) dinheiro)(?: .{1,60})?$/,
  /^(?:me )?(?:ajud[ae]|ensin[ae]|explic[ae]|fal[ae]|orient[ae])(?: me)?(?: mais)?(?: a| com| sobre| de| como)? (?:investir|investimentos?)(?: .{1,40})?$/,
  /^(?:quais|qual)(?: sao)?(?: os| o)? (?:melhor(?:es)? )?investimentos?(?: .{1,40})?$/,
  /^(?:(?:meus )?investimentos?|comecar a investir|dicas? de investimentos?|vale a pena investir)$/,
];
const LUMP_SUM = new RegExp(`^(?:eu )?(?:tenho|sobrou|sobraram|recebi|estou com) (${MONEY_TEXT})(?: reais)? (?:para|pra) (?:investir|aplicar)$`, 'i');
const MONTHLY = new RegExp(`(${MONEY_TEXT})(?: reais)? (?:por|ao|todo|cada) mes`, 'i');

const RESERVE = /^(?:minha reserva(?: de emergencia)?|meu fundo de emergencia)$/;
const SELIC_TODAY = /^taxa selic hoje$/;

// O perfil de investidor, do mais cauteloso para o que aceita mais oscilação.
const RISKS = ['conservador', 'moderado', 'arrojado'];
const RISK_TEXT = '(conservador[a]?|moderad[oa]|arrojad[oa]|agressiv[oa])';
const RISK_SET = new RegExp(`^(?:(?:eu )?sou(?: um| uma)?(?: investidor| investidora)?(?: (?:mais|bem|meio))?|(?:o )?meu perfil(?: de (?:risco|investidor|investimento))?(?: e)?) ${RISK_TEXT}$`);
const RISK_KIND = '(?: de (?:investidor|investimento|risco))';
const RISK_VIEW = new RegExp(`^(?:(?:qual|como)(?: e)? (?:o )?meu perfil${RISK_KIND}|meu perfil${RISK_KIND}` +
  `|(?:quero |queria |como )?(?:descobrir|saber|definir|escolher|mudar|trocar)(?: (?:o )?meu| o)? perfil${RISK_KIND}` +
  `|nao sei (?:qual (?:e )?)?(?:o )?meu perfil${RISK_KIND}?|que tipo de investidor (?:eu )?sou|teste de perfil${RISK_KIND}?)$`);
const RISK_QUESTION = [
  'Quando o dinheiro investido oscila, qual destes é mais o seu jeito?',
  '*1.* Prefiro render menos e não ver o valor cair (conservador)',
  '*2.* Aceito alguma oscilação para render mais em alguns anos (moderado)',
  '*3.* Aguento quedas fortes, pensando em muitos anos (arrojado)',
  'Responda *1*, *2* ou *3*. Se não souber, responda *não sei*.',
].join('\n');
const RISK_MEANS = {
  arrojado: 'Você aceita oscilações fortes. Com a reserva pronta, uma parte maior do dinheiro de longo prazo pode ir para a bolsa.',
  conservador: 'Você prefere segurança: renda fixa de baixo risco, sabendo quanto rende e sem ver o valor cair.',
  moderado: 'Você aceita alguma oscilação: a maior parte fica em renda fixa, e uma parte pequena do dinheiro de longo prazo pode ir para a bolsa.',
};
const RISK_NAMES = { arrojado: /\b(?:arrojad[oa]s?|agressiv[oa]s?)\b/, conservador: /\bconservador(?:a|es|as)?\b/, moderado: /\bmoderad[oa]s?\b/ };
const RISK_HINTS = [
  [/\b(?:seguranca|segur[oa]|nao (?:quero|gosto de|posso|aguento|consigo) (?:perder|ver cair|arriscar|risco)|medo|sem risco|(?:pouco|baixo|menos|nenhum) risco)\b/, 'conservador'],
  [/\b(?:meio[- ]termo|equilibr\w+|um pouco de risco|algum risco|alguma oscilacao|mais ou menos)\b/, 'moderado'],
  [/\b(?:(?:alto|muito|mais) risco|gosto de risco|aguento|quedas fortes)\b/, 'arrojado'],
];

const QUESTIONS = {
  dividas: 'Você tem dívida com juros, como cartão atrasado, cheque especial ou empréstimo? Responda *não* ou, por exemplo, *cartão 2000*.',
  idade: 'Você tem 18 anos ou mais? Responda *sim* ou *não*.',
  perfilRisco: RISK_QUESTION,
  reservaAtual: 'Quanto você já tem guardado hoje? Responda um valor ou *nada*.',
};

// "2", "moderado", "sou mais conservadora" ou "não quero perder dinheiro". Entre dois perfis, vale o mais cauteloso.
function readRisk(text) {
  const command = normalizedCommand(text);
  const [, number] = command.match(/^(?:(?:a |o )?(?:opcao|numero|alternativa) )?([123])$/) || [];

  if (number) {
    return RISKS[Number(number) - 1];
  }

  const named = RISKS.filter((risk) => RISK_NAMES[risk].test(command));

  return named[0] || (RISK_HINTS.find(([pattern]) => pattern.test(command)) || [])[1] || null;
}

// O perfil só muda a conversa de quem já pode investir: sem dívida cara e maior de idade.
function missingFields(profile, skipped = [], { expensiveDebts = [] } = {}) {
  const ageOpen = !profile.idadeConfirmada && !skipped.includes('idade');
  const known = {
    dividas: profile.dividasInformadas === true || Object.keys(profile.dividas || {}).length > 0,
    idade: Boolean(profile.idadeConfirmada),
    // Quem respondeu "não sei" uma vez não ouve a mesma pergunta toda vez que fala de investir.
    perfilRisco: RISKS.includes(profile.perfilRisco) || profile.perfilRiscoPulado === true || expensiveDebts.length > 0 ||
      !(profile.idadeConfirmada === 'maior' || ageOpen),
    reservaAtual: Number.isFinite(Number(profile.reservaAtual ?? NaN)),
  };

  return ['dividas', 'reservaAtual', 'idade', 'perfilRisco'].filter((field) => !known[field] && !skipped.includes(field));
}

function durationText(months) {
  const years = Math.floor(months / 12);
  const rest = months % 12;

  return [
    years ? `${years} ${years === 1 ? 'ano' : 'anos'}` : '',
    rest || !years ? `${rest} ${rest === 1 ? 'mês' : 'meses'}` : '',
  ].filter(Boolean).join(' e ');
}

function percentText(value) {
  return `${String(Math.round(value * 100) / 100).replace('.', ',')}%`;
}

function debtLines([debt], { lumpCents, essentialsCents }) {
  const balance = toCents(debt.saldo);
  const interest = debt.jurosMensal;
  const lumpLine = lumpCents > balance
    ? `• Use ${formatShort(balance)} para quitar essa dívida e deixe os outros ${formatShort(lumpCents - balance)} como reserva.`
    : `• Use os ${formatShort(lumpCents)} para abater essa dívida primeiro.`;

  return [
    `📈 *Antes de investir: quitar a dívida (${debtLabel(debt.tipo)})*`,
    interest
      ? `São ${formatShort(balance)} a ${percentText(interest)} ao mês. Nenhuma aplicação segura rende tanto: cada R$ 100 que você quita deixa de custar ${formatShort(interest * 100)} por mês.`
      : `São ${formatShort(balance)}, e esse tipo de dívida tem os juros mais altos do mercado. Nenhuma aplicação segura rende tanto.`,
    '',
    lumpCents ? lumpLine : '• Use o que sobrar do mês para abater essa dívida primeiro.',
    ...(lumpCents > balance ? [] : [
      '• Pergunte ao banco se dá para trocar por um empréstimo com juros menores.',
      `• Para imprevistos, guarde só um valor pequeno${essentialsCents ? `, perto de ${formatShort(essentialsCents)}` : ''}.`,
    ]),
  ];
}

function reserveLines({ adult, essentialsCents, lumpCents, monthlyCents, months, reserveCents, risk, targetCents }) {
  const missing = targetCents - reserveCents;
  const time = monthlyCents ? Math.ceil(missing / monthlyCents) : 0;

  return [
    '📈 *Seu próximo passo: a reserva de emergência*',
    'Ela paga imprevistos sem você cair em dívida.',
    targetCents
      ? `Para os seus gastos, ${months} meses de reserva são ${formatShort(targetCents)}. Você já tem ${formatShort(reserveCents)}.`
      : `O comum é ter de 3 a 6 meses de gastos guardados. Você já tem ${formatShort(reserveCents)}. Com um mês de gastos anotados, eu calculo o seu valor.`,
    ...(targetCents && lumpCents
      ? [`Os ${formatShort(lumpCents)} ${lumpCents >= missing ? 'completam a reserva.' : `cobrem ${Math.floor(lumpCents / missing * 100)}% do que falta.`}`]
      : []),
    ...(targetCents && !lumpCents && time > 0 && time <= 600
      ? [`Guardando ${formatShort(monthlyCents)} por mês, você chega lá em ${durationText(time)}.${reserveCents < essentialsCents ? ` A primeira parada é ter 1 mês guardado: ${formatShort(essentialsCents)}.` : ''}`]
      : []),
    '',
    ...(adult ? [
      '*Onde deixar:* Tesouro Selic ou CDB de 100% do CDI com resgate no mesmo dia. O risco é baixo e dá para sacar quando precisar.',
      '*Evite para esse dinheiro:* ações e cripto. O valor pode estar em baixa justo no dia em que você precisar.',
      '',
      '*Depois da reserva*, escolha pelo prazo:',
      ...termLines(risk).slice(1),
    ] : ['Deixe em um lugar que rende todo dia, tem risco baixo e permite sacar na hora.']),
  ];
}

// "Quanto guardar para emergências?": o valor sai dos gastos da própria pessoa.
function reserveMessage({ goalCents, habit, incomeCents, profile }) {
  const months = reserveMonths(profile);
  const monthCents = toCents(profile.despesasEssenciais) || habit?.cents || 0;
  const reserveCents = toCents(profile.reservaAtual);
  const targetCents = Math.round(monthCents / 1000) * 1000 * months;
  const missing = targetCents - reserveCents;
  const pace = goalCents || (incomeCents > 0 ? savingsLadder(incomeCents, profile.faixasEconomia)[0].cents : 0);
  const has = reserveCents > 0 ? `Você já tem ${formatShort(reserveCents)}.` : '';

  if (!monthCents) {
    return [
      '🛟 *Reserva de emergência*',
      'O comum é ter de 3 a 6 meses dos seus gastos guardados. Quem gasta R$ 2.000 por mês, por exemplo, precisa de R$ 6.000 a R$ 12.000.',
      has,
      'Com um mês de gastos anotados, eu calculo o seu valor. Para começar já: *quanto devo guardar?*',
    ].filter(Boolean).join('\n');
  }

  return [
    '🛟 *Sua reserva de emergência*',
    `Você gasta ${about(monthCents)} por mês. ${months} meses são *${formatShort(targetCents)}*.`,
    has,
    ...(missing > 0 ? [
      ...(reserveCents < monthCents ? [`Comece por 1 mês, ${about(monthCents)}. Isso já segura a maioria dos sustos.`] : []),
      ...(pace && missing / pace <= 600 ? [`Guardando ${formatShort(pace)} por mês, você completa em ${durationText(Math.ceil(missing / pace))}.`] : []),
      'Deixe onde rende todo dia e dá para sacar na hora. Quando guardar, me avise: *guardei 100 na reserva*.',
    ] : ['Sua reserva está completa. 👏 Para o próximo passo: *como investir*.']),
  ].filter(Boolean).join('\n');
}

// O que muda de um perfil para o outro. Bolsa e cripto só entram no dinheiro que fica 5 anos ou mais.
const RISK_LINES = {
  arrojado: [
    '• Pelo seu perfil *arrojado*, uma parte maior do longo prazo pode ir para ETFs de ações e ações de várias empresas. O valor oscila bastante, então só o que você não vai precisar por 5 anos ou mais.',
    '• Cripto, se você quiser, só uma parcela pequena: dá para perder boa parte dela.',
  ],
  conservador: ['• Pelo seu perfil *conservador*, o caminho é a renda fixa: você sabe quanto rende e o valor não fica balançando.'],
  desconhecido: ['• Como ainda não sei o seu perfil de investidor, fiquei no mais cauteloso. Para me contar: *sou conservador*, *sou moderado* ou *sou arrojado*.'],
  moderado: ['• Pelo seu perfil *moderado*, uma parte pequena do longo prazo pode ir para ETFs de ações. O valor oscila bastante, então só o que você não vai precisar por 5 anos ou mais.'],
};

function termLines(risk) {
  return [
    '• Até 1 ano: Tesouro Selic ou CDB com resgate no mesmo dia.',
    '• De 1 a 5 anos: CDB, LCI ou LCA que vençam na data do plano. LCI e LCA não pagam imposto de renda hoje.',
    '• Mais de 5 anos: Tesouro IPCA+, que acompanha a inflação se você ficar até o vencimento.',
    ...(RISK_LINES[risk] || RISK_LINES.desconhecido),
  ];
}

function investLines({ adult, lumpCents, monthlyCents, risk }) {
  return [
    '📈 *Sua base está pronta: sem dívida cara e com a reserva completa* 👏',
    lumpCents
      ? `Separe os ${formatShort(lumpCents)} pelo prazo em que vai usar o dinheiro:`
      : `Agora dá para investir${monthlyCents ? ` ${formatShort(monthlyCents)} por mês` : ''}, escolhendo pelo prazo em que vai usar o dinheiro:`,
    '',
    ...(adult ? termLines(risk) : [
      '• O que vai usar logo precisa de risco baixo e resgate rápido.',
      '• O que é para daqui a muitos anos pode oscilar mais, em troca de render mais.',
    ]),
  ];
}

function parseGuideCommand(text) {
  const command = normalizedCommand(text);
  const lump = command.match(LUMP_SUM);

  if (!lump && !GUIDE.some((pattern) => pattern.test(command))) {
    return null;
  }

  const monthly = command.match(MONTHLY);

  return {
    lumpCents: toCents(lump ? parsePositiveMoney(lump[1]) : 0),
    monthlyCents: toCents(monthly ? parsePositiveMoney(monthly[1]) : 0),
    prohibited: isProhibitedRequest(command),
  };
}

// Conversa sobre investir: descobre em que etapa a pessoa está e fala do próximo passo dela.
function createInvestmentGuideService({
  advisorOn = false, canResearch = false, currentSelic, dateUtils, financeData, loadSituation, now = () => new Date(),
}) {
  async function saveRisk(session, risk) {
    await financeData.note(sessionTag(session), {
      'perfilFinanceiro/perfilInvestidorAtualizadoEm': now().toISOString(),
      'perfilFinanceiro/perfilRisco': risk,
      'perfilFinanceiro/perfilRiscoPulado': false,
      'perfilFinanceiro/revisaoPendente': false,
    });
  }

  function riskSaved(risk) {
    return [`Anotado ✅ Seu perfil de investidor é *${risk}*.`, RISK_MEANS[risk], 'Para ver o seu próximo passo: *como investir*'].join('\n');
  }

  // "Qual é o meu perfil?": mostra o que a pessoa já contou ou ajuda a descobrir.
  async function riskView(session) {
    const { profile } = await loadSituation(sessionTag(session));
    const risk = RISKS.includes(profile.perfilRisco) ? profile.perfilRisco : '';

    if (!risk) {
      return { message: RISK_QUESTION, pending: { acao: 'investir', campo: 'perfilRisco', opcoes: {}, pulados: [], soPerfil: true } };
    }

    return [
      `🪞 Seu perfil de investidor é *${risk}*.`,
      RISK_MEANS[risk],
      `Para mudar: ${RISKS.filter((other) => other !== risk).map((other) => `*sou ${other}*`).join(' ou ')}. Para ver o seu próximo passo: *como investir*`,
    ].join('\n');
  }

  function guide(situation, { lumpCents, monthlyCents }) {
    const { expensiveDebts, goalCents, habit, incomeCents, profile } = situation;

    if (profile.idadeConfirmada === 'menor') {
      return educationMessage();
    }

    const months = reserveMonths(profile);
    const essentialsCents = toCents(profile.despesasEssenciais) || habit?.cents || 0;
    const [firstLevel] = incomeCents > 0 ? savingsLadder(incomeCents, profile.faixasEconomia) : [];
    const plan = {
      adult: profile.idadeConfirmada === 'maior',
      essentialsCents,
      lumpCents,
      monthlyCents: monthlyCents || goalCents || firstLevel?.cents || 0,
      months,
      reserveCents: toCents(profile.reservaAtual),
      risk: RISKS.includes(profile.perfilRisco) ? profile.perfilRisco : '',
      targetCents: essentialsCents * months,
    };
    const hasReserve = plan.targetCents > 0 && plan.reserveCents >= plan.targetCents;
    const lines = expensiveDebts.length
      ? debtLines(expensiveDebts, plan)
      : hasReserve ? investLines(plan) : reserveLines(plan);
    const example = Math.round((plan.monthlyCents || EXAMPLE_CENTS) / 100);

    return [
      ...lines,
      '',
      ...(expensiveDebts.length ? [] : [`Para ver quanto rende: *simular investimento ${example} por mês por 12 meses*.`]),
      ...(canResearch ? ['Para comparar opções com fontes oficiais: *pesquisar investimentos*.'] : []),
      'Isto é informação geral, não uma recomendação individual.',
    ].join('\n');
  }

  // Pergunta só o que falta saber, uma coisa por vez, e lembra das respostas.
  async function askOrGuide(session, options, { greet = false, skipped = [] } = {}) {
    const situation = await loadSituation(sessionTag(session));
    const [field, ...rest] = missingFields(situation.profile, skipped, situation);

    if (!field) {
      return { clear: true, message: guide(situation, options) };
    }

    const count = rest.length + 1;
    // A pergunta do perfil some se aparecer uma dívida cara ou se a pessoa for menor de idade.
    const upTo = rest.includes('perfilRisco') ? 'até ' : '';
    const intro = count === 1 ? 'Só uma pergunta antes, para falar do seu caso.' : `Boa! São ${upTo}${count} perguntas rápidas para eu falar do seu caso.`;

    return {
      message: [...(greet ? [intro, ''] : []), QUESTIONS[field]].join('\n'),
      pending: { acao: 'investir', campo: field, opcoes: options, pulados: skipped },
    };
  }

  async function reply(session, pending, { later, leave, no, sure, text }) {
    const { campo: field, opcoes: options = {} } = pending;
    const skipped = Object.values(pending.pulados || {});
    const command = normalizedCommand(text);

    if (later || /^(?:pular|nao sei|(?:prefiro nao|nao quero) (?:dizer|falar|responder))$/.test(command)) {
      if (field === 'perfilRisco') {
        await financeData.note(sessionTag(session), { 'perfilFinanceiro/perfilRiscoPulado': true });
      }

      return pending.soPerfil
        ? { clear: true, message: 'Sem problema. Na dúvida, o mais cauteloso é o conservador, e é assim que eu sigo com você por enquanto. Quando quiser escolher: *sou moderado*, por exemplo.' }
        : await askOrGuide(session, options, { skipped: [...skipped, field] });
    }

    if (leave) {
      return { clear: true, message: 'Tudo bem. Quando quiser, envie *como investir*.' };
    }

    if (field === 'perfilRisco') {
      const risk = readRisk(text);

      if (!risk) {
        return null;
      }

      await saveRisk(session, risk);

      return pending.soPerfil ? { clear: true, message: riskSaved(risk) } : await askOrGuide(session, options, { skipped });
    }

    if (field === 'dividas' && sure) {
      return { message: 'Qual é a dívida e quanto falta pagar? Por exemplo: *cartão 2000 juros 12% ao mês*.' };
    }

    const answer = field === 'reservaAtual' && no ? { reservaAtual: 0 } : parseAnswer(field, sure ? 'sim' : text);

    if (!answer || answer.message) {
      return answer;
    }

    const { divida, ...fields } = answer;

    await financeData.note(sessionTag(session), {
      ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [`perfilFinanceiro/${key}`, value])),
      ...(divida ? { [debtPath(divida)]: divida, 'perfilFinanceiro/dividasInformadas': true } : {}),
    });

    return await askOrGuide(session, options, { skipped });
  }

  function simulationLines({ initialCents, monthlyCents }, annualRate, months) {
    const { earnedCents, investedCents, netCents, taxCents } = simulateInvestment({ annualRate, initialCents, monthlyCents, months });
    const whole = (cents) => formatShort(Math.round(cents / 100) * 100);

    return { earned: whole(earnedCents), invested: whole(investedCents), net: whole(netCents), tax: whole(taxCents) };
  }

  async function simulate(command) {
    if (command.error) {
      return 'Diga quanto e por quanto tempo. Exemplos:\n• *simular investimento 500 por mês por 12 meses*\n• *simular investimento 1000 mais 200 por mês por 2 anos a 10% ao ano*';
    }

    const { initialCents, monthlyCents, months, rate } = command;
    const selic = rate?.annual ? null : await currentSelic();
    const annualRate = rate?.annual || (selic ? selic * (rate?.ofSelic || 100) / 100 : null);

    if (!annualRate) {
      return 'Não consegui consultar a Selic no Banco Central agora. Envie com a taxa que quer usar: *simular investimento 500 por mês por 12 meses a 10% ao ano*.';
    }

    const amount = [initialCents ? formatShort(initialCents) : '', monthlyCents ? `${formatShort(monthlyCents)} por mês` : ''].filter(Boolean).join(' + ');
    const source = rate?.annual
      ? `Usei a taxa que você informou: ${percentText(annualRate)} ao ano.`
      : `Usei ${rate?.ofSelic ? `${percentText(rate.ofSelic)} do CDI, que acompanha a Selic: hoje ela está em` : 'a Selic de hoje,'} ${percentText(selic)} ao ano (Banco Central, ${formatDateBr(dateUtils.todayIso(now()))}). Ela muda com o tempo.`;
    const footer = [source, 'É uma estimativa, não uma garantia. LCI e LCA não pagam imposto de renda hoje.'];

    if (!months) {
      return [
        `📈 *${amount}*, depois do imposto:`,
        ...DEFAULT_PERIODS.map((period) => {
          const { invested, net } = simulationLines(command, annualRate, period);

          return `• em ${durationText(period)}: *${net}* (você colocou ${invested})`;
        }),
        '',
        ...footer,
      ].join('\n');
    }

    const { earned, invested, net, tax } = simulationLines(command, annualRate, months);

    return [
      `📈 *${amount} por ${durationText(months)}*`,
      `Você coloca: ${invested}`,
      `Rende: cerca de ${earned}`,
      `Imposto de renda: cerca de ${tax}`,
      `No fim você tem: *${net}*`,
      '',
      ...footer,
    ].join('\n');
  }

  async function selicToday() {
    const selic = await currentSelic();

    return selic
      ? [
        `📈 A Selic está em *${percentText(selic)} ao ano* (Banco Central, ${formatDateBr(dateUtils.todayIso(now()))}).`,
        'O CDI anda quase junto. Um CDB de 100% do CDI e o Tesouro Selic rendem perto disso, antes do imposto.',
        'Para ver quanto dá no seu caso: *simular investimento 500 por mês por 12 meses*.',
      ].join('\n')
      : 'Não consegui consultar a taxa no Banco Central agora. Tente de novo daqui a pouco, ou veja o que ela muda para você: *o que é a selic?*';
  }

  async function process(session, text) {
    const plain = normalizedCommand(text);

    if (SELIC_TODAY.test(plain)) {
      return await selicToday();
    }

    if (RESERVE.test(plain)) {
      return reserveMessage(await loadSituation(sessionTag(session)));
    }

    const simulation = parseInvestmentSimulation(text);

    if (simulation) {
      return await simulate(simulation);
    }

    const [, said] = plain.match(RISK_SET) || [];

    if (said) {
      const risk = readRisk(said);

      await saveRisk(session, risk);

      return riskSaved(risk);
    }

    // Com a orientação financeira ligada, "meu perfil de investidor" mostra o perfil financeiro inteiro.
    if (RISK_VIEW.test(plain) && !(advisorOn && plain === 'meu perfil de investidor')) {
      return await riskView(session);
    }

    const command = parseGuideCommand(text);

    if (!command) {
      return null;
    }

    return command.prohibited
      ? prohibitedMessage()
      : await askOrGuide(session, { lumpCents: command.lumpCents, monthlyCents: command.monthlyCents }, { greet: true });
  }

  return { process, reply };
}

module.exports = { createInvestmentGuideService, parseGuideCommand, readRisk };
