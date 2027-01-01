'use strict';

const { VALUE_SLOT } = require('./command-builder');
const { formatDateBr, formatShort, joinNames, normalizedCommand, plainValue, toCents } = require('./finance-utils');
const { findFriendMentions } = require('./friend-matcher');
const { RELATION, findGoals, goalProgress, parseAmountAnswer, parseGoalCommand } = require('./goals');
const { listSavings, newSaving } = require('./month-goal');
const { phoneEnding } = require('./phone');
const { about } = require('./savings-spots');
const { cleanLabel, normalizeText } = require('./text-utils');
const { sessionTag, userPath } = require('./user-data');

// A meta de uma pessoa só também mora aqui: chamar alguém depois não muda nada de lugar.
const ROOT = 'metasCompartilhadas';
const MAX_GOALS = 20;
const MAX_PEOPLE = 5;
const REINVITE_MS = 24 * 60 * 60 * 1000;
const ENTRIES_SHOWN = 5;
const HEAVY_SHARE = 30;
const MONTHLY_NAME = /^(?:economia|economizar|mensal|mes)\b/;
const inviteText = ({ nome }) => `💞 Você tem um convite para *${nome}*. Responda *aceitar meta ${nome}* ou *recusar meta ${nome}*.`;
const HOW_TO = 'Mande o nome e o valor. Exemplo: *criar meta viagem 5000 até dezembro*.';
const NOT_ACTIVE = 'As metas em dupla ainda não estão ativas por aqui.';
const NOT_FOUND = 'Não achei essa meta. Para ver todas: *minhas metas*.';

function bar(percent) {
  const filled = Math.min(Math.floor(percent / 10), 10);

  return `${'▰'.repeat(filled)}${'▱'.repeat(10 - filled)} ${percent}%`;
}

function totalLine({ alvoCents, missingCents, prazo, totalCents }) {
  return missingCents
    ? `*${formatShort(totalCents)}* de ${formatShort(alvoCents)}. Faltam ${formatShort(missingCents)}${prazo ? ` até ${formatDateBr(prazo)}` : ''}.`
    : `*${formatShort(totalCents)}* de ${formatShort(alvoCents)}. Meta batida! 🎉`;
}

function paceLine({ missingCents, monthlyCents, nome, people, prazo }) {
  if (!missingCents || !prazo) {
    return '';
  }

  if (!monthlyCents) {
    return `O prazo já passou. Para mudar: *meta ${nome} até dezembro*.`;
  }

  return people.length > 1
    ? `São ${formatShort(monthlyCents)} por mês até lá. Dividindo por igual, ${formatShort(Math.ceil(monthlyCents / people.length / 100) * 100)} para cada um.`
    : `São ${formatShort(monthlyCents)} por mês até lá.`;
}

function peopleLines({ people }) {
  return people.length > 1 ? people.map(({ cents, eu, nome }) => `• ${eu ? 'Você' : nome}: ${formatShort(cents)}`) : [];
}

function entryLines({ people }) {
  const entries = people.filter(({ eu }) => !eu).flatMap(({ entries: own, nome }) => own.map((entry) => ({ ...entry, nome })))
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.em).localeCompare(String(a.em))).slice(0, ENTRIES_SHOWN);

  return entries.length ? ['', 'Últimos valores:', ...entries.map(({ cents, date, nome }) =>
    `• ${formatDateBr(date).slice(0, 5)} · ${nome} ${cents < 0 ? 'tirou' : 'guardou'} ${formatShort(Math.abs(cents))}`)] : [];
}

function progressText(goal) {
  const others = goal.people.filter(({ eu }) => !eu).map(({ nome }) => nome);

  return [
    `🎯 *${goal.nome}*${others.length ? ` · você e ${joinNames(others)}` : ''}`,
    bar(goal.percent),
    totalLine(goal),
    ...peopleLines(goal),
    paceLine(goal),
    ...goal.waiting.map((nome) => `Esperando ${nome} aceitar o convite.`),
    ...entryLines(goal),
  ].filter((line, index, all) => line || all[index + 1]?.startsWith('Últimos')).join('\n');
}

function privacyQuestion(goal, names) {
  return [
    `O que ${joinNames(names)} pode${names.length > 1 ? 'm' : ''} ver do que você guarda para *${goal.nome}*?`,
    '*1* · só o total que você já guardou',
    '*2* · cada valor com a data, e um aviso quando você guardar',
    'Seus gastos, sua renda e suas outras metas nunca aparecem.',
  ].join('\n');
}

// O que muda na meta quando alguém sai. Sem mais ninguém dentro, ela some com os convites em aberto.
function leaveChanges(id, goal, tag) {
  const others = Object.entries(goal?.participantes || {}).filter(([other, person]) => other !== tag && person);

  return others.some(([, { estado }]) => estado === 'ativa')
    ? { [`${ROOT}/${id}/participantes/${tag}`]: null }
    : { [`${ROOT}/${id}`]: null, ...Object.fromEntries(others.map(([other]) => [`${userPath(other)}/metas/${id}`, null])) };
}

// Metas com nome, de uma pessoa ou de um casal. Cada um guarda na própria conta e mantém o
// próprio orçamento; aqui só se soma o que cada um marcou para a meta.
// "Minha meta está boa?" pergunta da meta do mês, não de uma meta chamada "boa".
const NOT_A_NAME = /\b(?:e|esta|ta|foi|vai|era|boa|bem|ruim|alta|baixa|batida|atingida|certa|atual|mensal|semanal|anual|principal|pessoal|financeira|nova)\b/;

function createGoalService({ canShare = false, dateUtils, db, financeData, firebaseOps, loadSituation, now = () => new Date(), onReached = async () => {}, tell = async () => false, userData }) {
  // `tell` escreve para outra pessoa pelo código dela e devolve se saiu agora. `onReached` é quando a pessoa completa a meta.
  const today = () => dateUtils.todayIso(now());

  async function write(changes) {
    await firebaseOps.update(firebaseOps.ref(db), changes);
  }

  // Com a função desligada, a meta continua, mas só com os dados de quem está vendo.
  async function load(tag) {
    const index = (await financeData.read(tag, 'metas')) || {};
    const ids = Object.keys(index).filter((id) => index[id]);
    const saved = await Promise.all(ids.map((id) => userData.read(`${ROOT}/${id}`)));
    const found = ids.map((id, position) => ({ ...saved[position], estado: index[id], id }))
      .filter(({ alvo, estado, nome, participantes }) => nome && Number(alvo) > 0 && participantes?.[tag] && (canShare || estado === 'ativa'))
      .map((goal) => (canShare ? goal : { ...goal, participantes: { [tag]: goal.participantes[tag] } }));
    const tags = [...new Set(found.filter(({ estado }) => estado === 'ativa').flatMap(({ participantes }) =>
      Object.keys(participantes).filter((other) => participantes[other]?.estado === 'ativa')))];
    const savings = new Map(await Promise.all(tags.map(async (other) => [other, listSavings(await financeData.read(other, 'economias'))])));

    return found.map((goal) => ({
      ...goal, ...goalProgress(goal, { savingsOf: (other) => savings.get(other) || [], today: today(), viewer: tag }),
    })).sort((a, b) => String(a.criadaEm).localeCompare(String(b.criadaEm)));
  }

  async function active(tag) {
    return (await load(tag)).filter(({ estado }) => estado === 'ativa');
  }

  // Uma meta só, ou o texto que explica por que não deu para escolher.
  function pick(goals, name) {
    const found = name ? findGoals(goals, name) : goals;

    if (found.length === 1) {
      return { goal: found[0] };
    }

    return { error: found.length ? `Qual delas? ${joinNames(found.map(({ nome }) => `*${nome}*`))}. Mande o nome completo.` : NOT_FOUND };
  }

  // Um amigo pelo nome, o WhatsApp da pessoa ou, como antes, o código de 6 dígitos.
  async function person(session, text) {
    const tag = sessionTag(session);
    const [otherTag] = String(text).match(/^\s*\d{6}\s*$/) || [];

    if (otherTag) {
      return otherTag.trim() === tag ? null : await userData.getContact(otherTag.trim());
    }

    if (/\d{4}/.test(String(text)) && !/\p{L}/u.test(String(text))) {
      return (await userData.getContactByPhone(text, { ownerPhone: session.phone })).contact;
    }

    const friends = Object.entries((await financeData.read(tag, 'amigos')) || {})
      .filter(([, friend]) => friend?.estado === 'ativa' && friend.apelido).map(([friendTag, friend]) => ({ ...friend, tag: friendTag }));
    const { matches } = findFriendMentions(text, friends, { requireVerb: false });

    return matches.length === 1 ? await userData.getContact(matches[0].friend.tag) : null;
  }

  function unknownPerson(goal) {
    return [
      'Não achei essa pessoa. Ela precisa ter conta no SalvaMoney.',
      `Use o nome de um amigo seu ou o WhatsApp dela, com DDD: *convidar 11 98888-7777 para a meta ${goal.nome}*`,
    ].join('\n');
  }

  async function notifyOthers(goal, tag, message) {
    const others = canShare ? goal.people.filter((item) => item.tag !== tag) : [];

    await Promise.all(others.map(async (other) => await tell(other.tag, message)));
  }

  // Quem não é amigo nem divide outra meta com você recebe no máximo um convite por dia,
  // mesmo que a meta seja apagada e criada de novo.
  async function invitedToday(tag, other, existing) {
    const isRecent = (iso) => now().getTime() - Date.parse(iso) < REINVITE_MS;

    if (isRecent(existing?.convidadoEm)) {
      return true;
    }

    const isFriend = (await financeData.read(tag, `amigos/${other}`))?.estado === 'ativa';

    return !isFriend && !(await active(tag)).some(({ people }) => people.some((item) => item.tag === other)) &&
      isRecent(await userData.read(`${userPath(other)}/convitesMeta/${tag}`));
  }

  async function invite(session, goal, text) {
    const tag = sessionTag(session);

    if (!canShare) {
      return { message: `${NOT_ACTIVE} Sua meta continua valendo só para você.` };
    }

    const contact = await person(session, text);

    if (!contact || contact.tag === tag) {
      return { message: unknownPerson(goal) };
    }

    const existing = goal.participantes[contact.tag];

    if (existing?.estado === 'ativa') {
      return { message: `${contact.firstName} já está nessa meta.` };
    }

    if (await invitedToday(tag, contact.tag, existing)) {
      return { message: existing?.estado === 'recusado'
        ? `${contact.firstName} não aceitou o convite. Você pode tentar de novo amanhã.`
        : `Você já convidou ${contact.firstName} hoje. Falta a pessoa responder.` };
    }

    if (Object.values(goal.participantes).filter(Boolean).length >= MAX_PEOPLE) {
      return { message: `Cada meta aceita até ${MAX_PEOPLE} pessoas.` };
    }

    const me = await userData.getContact(tag);

    await write({
      [`${ROOT}/${goal.id}/participantes/${contact.tag}`]: {
        convidadoEm: now().toISOString(), convidadoPor: tag, estado: 'convite', mostra: 'total', nome: contact.firstName,
      },
      [`${userPath(contact.tag)}/convitesMeta/${tag}`]: now().toISOString(),
      [`${userPath(contact.tag)}/metas/${goal.id}`]: 'convite',
    });

    const sent = await tell(contact.tag, [
      `💞 ${me?.firstName || 'Alguém'}${me?.phone ? ` (WhatsApp com final ${phoneEnding(me.phone)})` : ''} convidou você para juntar *${formatShort(goal.alvoCents)}* para *${goal.nome}*${goal.prazo ? ` até ${formatDateBr(goal.prazo)}` : ''}.`,
      'Cada um guarda na própria conta e mantém o próprio orçamento. Vocês só acompanham juntos o progresso.',
      '',
      `Responda *aceitar meta ${goal.nome}* ou *recusar meta ${goal.nome}*.`,
    ].join('\n'));

    return {
      message: [
        sent
          ? `Convite enviado para ${contact.firstName} ✅`
          : `Convite criado, mas não consegui avisar ${contact.firstName} pelo WhatsApp agora. O aviso vai depois, ou peça para enviar *aceitar meta ${goal.nome}*.`,
        privacyQuestion(goal, [contact.firstName]),
      ].join('\n\n'),
      pending: { acao: 'meta', meta: goal.id, passo: 'mostrar' },
    };
  }

  // Compara o que a meta pede por mês com o que costuma sobrar ou, sem histórico, com a renda.
  async function fitLine(tag, goal) {
    const { incomeCents, surplusCents } = await loadSituation(tag);
    const mine = Math.ceil(goal.monthlyCents / Math.max(goal.people.length, 1) / 100) * 100;

    if (surplusCents === null && incomeCents > 0 && mine > 0) {
      const share = Math.round((mine / incomeCents) * 100);

      return `Isso dá ${share}% da sua renda.${share > HEAVY_SHARE ? ' É bastante: com um prazo maior fica mais leve.' : ''}`;
    }

    if (surplusCents === null || surplusCents <= 0) {
      return '';
    }

    const left = `Costuma sobrar ${about(surplusCents)} por mês`;

    if (!goal.monthlyCents) {
      const months = Math.ceil(goal.missingCents / surplusCents);

      return months <= 120 ? `${left}. Guardando tudo, você chega lá em ${months} ${months === 1 ? 'mês' : 'meses'}.` : '';
    }

    return mine <= surplusCents
      ? `${left}, então cabe. 👏`
      : `${left}. Para caber, aumente o prazo ou corte um pouco dos gastos.`;
  }

  async function create(session, { nome, person: other, prazo, valor }) {
    const tag = sessionTag(session);
    const goals = await load(tag);

    if (goals.length >= MAX_GOALS) {
      return `Você já tem ${MAX_GOALS} metas. Apague uma antes de criar outra: *minhas metas*.`;
    }

    const me = await userData.getContact(tag);
    const id = `m${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const timestamp = now().toISOString();
    const saved = {
      alvo: valor, criadaEm: timestamp, criadaPor: tag, nome, prazo,
      participantes: { [tag]: { desde: timestamp, estado: 'ativa', mostra: 'total', nome: me?.firstName || 'Alguém' } },
    };

    await write({ [`${ROOT}/${id}`]: saved, [`${userPath(tag)}/metas/${id}`]: 'ativa' });
    await financeData.note(tag, {}, { comando: `apagar meta ${nome}`, correcao: `mudar meta ${nome} para ${VALUE_SLOT}` });

    const goal = { ...saved, id, ...goalProgress({ ...saved, id }, { savingsOf: () => [], today: today(), viewer: tag }) };
    const invitation = other ? await invite(session, goal, other) : null;

    return {
      ...invitation,
      message: [
        [
          `🎯 Meta *${nome}* criada: juntar *${formatShort(goal.alvoCents)}*${prazo ? ` até ${formatDateBr(prazo)}` : ''}.`,
          paceLine(goal),
          await fitLine(tag, goal),
          `Quando guardar, me avise: *guardei 100 para ${nome}*.`,
          ...(!other && canShare ? [`Para juntar com alguém: *convidar Carlos para a meta ${nome}* (o nome de um amigo seu ou o WhatsApp da pessoa).`] : []),
        ].filter(Boolean).join('\n'),
        invitation?.message,
      ].filter(Boolean).join('\n\n'),
    };
  }

  async function change(session, goal, { prazo, valor }) {
    const tag = sessionTag(session);

    await write({
      ...(valor ? { [`${ROOT}/${goal.id}/alvo`]: valor } : {}),
      ...(prazo ? { [`${ROOT}/${goal.id}/prazo`]: prazo } : {}),
    });

    const updated = (await active(tag)).find(({ id }) => id === goal.id);

    await notifyOthers(updated, tag, [
      `🎯 ${updated.people.find(({ eu }) => eu)?.nome} mudou a meta *${goal.nome}*.`, totalLine(updated),
    ].join('\n'));

    return `Meta atualizada ✅\n\n${progressText(updated)}`;
  }

  async function save(session, command) {
    if (command.prazoInvalido) {
      return 'Esse prazo já passou ou não existe. Exemplo: *até dezembro* ou *até 15/03/2027*.';
    }

    const tag = sessionTag(session);
    const goals = await active(tag);
    // "com as crianças" faz parte do nome; "com Bia" é um convite.
    const isName = command.person && !/^\p{Lu}|^\d{6}$/u.test(command.person) && !RELATION.test(normalizeText(command.person)) &&
      !(await person(tag, command.person));
    const goal = isName ? { ...command, nome: cleanLabel(`${command.nome} com ${command.person}`), person: '' } : command;

    if (goal.kind === 'mudar') {
      const { error, goal: found } = pick(goals, goal.nome);

      return error || !(goal.valor || goal.prazo) ? error || `Para quanto? Exemplo: *mudar meta ${found.nome} para 6000*.` : await change(session, found, goal);
    }

    const same = goals.find(({ nome }) => normalizeText(nome) === normalizeText(goal.nome));

    if (same && goal.person && !goal.valor) {
      return await invite(session, same, goal.person);
    }

    if (same) {
      return goal.kind === 'meta' ? await change(session, same, goal)
        : `Você já tem a meta *${same.nome}*. Para mudar o valor: *mudar meta ${same.nome} para ${goal.valor || 6000}*.`;
    }

    // "Meta 200" e "minha meta é 200" não dizem se é para guardar todo mês ou para juntar para alguma coisa.
    if (!goal.nome) {
      return goal.valor
        ? `Meta de ${formatShort(toCents(goal.valor))} para quê?\n• Guardar todo mês: *guardar ${plainValue(goal.valor)} por mês*\n• Juntar para alguma coisa: *criar meta viagem ${plainValue(goal.valor)}*`
        : goal.kind === 'criar' ? HOW_TO : null;
    }

    return goal.valor ? await create(session, goal) : {
      message: `Boa! 🎯 Quanto você quer juntar para *${goal.nome}*${goal.prazo ? '' : ', e até quando'}? Exemplo: *5000${goal.prazo ? '' : ' até dezembro'}*.`,
      pending: { acao: 'meta', nome: goal.nome, passo: 'valor', pessoa: goal.person, prazo: goal.prazo },
    };
  }

  async function replyAmount(session, { nome, pessoa, prazo }, { no, text }) {
    if (no) {
      return { clear: true, message: 'Tudo bem. Quando quiser, envie *criar meta viagem 5000 até dezembro*.' };
    }

    const answer = parseAmountAnswer(text, today());

    if (!answer) {
      return null;
    }

    const result = await save(session, { kind: 'criar', nome, person: pessoa || '', ...answer, prazo: answer.prazo || prazo || null });

    return typeof result === 'string' ? { clear: true, message: result } : { clear: true, ...result };
  }

  // Sem uma meta em andamento com esse nome, vale lembrar do convite.
  function inviteFor(goals, name) {
    const [invited] = findGoals(goals.filter(({ estado }) => estado === 'convite'), name);

    return invited ? inviteText(invited) : null;
  }

  async function show(session, name) {
    const goals = await load(sessionTag(session));
    const found = findGoals(goals.filter(({ estado }) => estado === 'ativa'), name);

    if (!found.length) {
      const nome = !MONTHLY_NAME.test(name) && /^\p{L}+(?: \p{L}+){0,2}$/u.test(name) && !NOT_A_NAME.test(name) ? cleanLabel(name) : '';

      return inviteFor(goals, name) || (nome ? `Você ainda não tem a meta *${nome}*. Para criar: *criar meta ${nome.toLowerCase()} 5000 até dezembro*.` : null);
    }

    return found.length === 1 ? progressText(found[0]) : pick(found, name).error;
  }

  async function list(session) {
    const goals = await load(sessionTag(session));
    const invites = goals.filter(({ estado }) => estado === 'convite');
    const mine = goals.filter(({ estado }) => estado === 'ativa');

    if (!goals.length) {
      return `Você ainda não tem metas com nome. ${HOW_TO}\nPara a meta do mês: *quanto devo guardar?*`;
    }

    return [
      ...(mine.length ? ['🎯 *Suas metas*', '', ...mine.flatMap((goal) => {
        const others = goal.people.filter(({ eu }) => !eu).map(({ nome }) => nome);

        return [`*${goal.nome}*${others.length ? ` · com ${joinNames(others)}` : ''}`, `${bar(goal.percent)} · ${formatShort(goal.totalCents)} de ${formatShort(goal.alvoCents)}`, ''];
      })] : []),
      ...invites.map(inviteText),
      ...(mine.length ? [`Para ver uma delas: *meta ${mine[0].nome}*.`] : []),
    ].join('\n');
  }

  async function answerInvite(session, name, accepted) {
    if (!canShare) {
      return NOT_ACTIVE;
    }

    const tag = sessionTag(session);
    const { error, goal } = pick((await load(tag)).filter(({ estado }) => estado === 'convite'), name);

    if (error) {
      return error === NOT_FOUND ? 'Não achei convite de meta para você.' : error;
    }

    const timestamp = now().toISOString();

    await write(accepted ? {
      [`${ROOT}/${goal.id}/participantes/${tag}/desde`]: timestamp,
      [`${ROOT}/${goal.id}/participantes/${tag}/estado`]: 'ativa',
      [`${userPath(tag)}/metas/${goal.id}`]: 'ativa',
    } : {
      [`${ROOT}/${goal.id}/participantes/${tag}/estado`]: 'recusado',
      [`${userPath(tag)}/metas/${goal.id}`]: null,
    });
    await tell(goal.participantes[tag].convidadoPor, accepted
      ? `💞 ${goal.participantes[tag].nome} aceitou juntar para *${goal.nome}* com você. Para acompanhar: *meta ${goal.nome}*.`
      : `${goal.participantes[tag].nome} não aceitou o convite para a meta *${goal.nome}*.`);

    if (!accepted) {
      return 'Convite recusado.';
    }

    const joined = (await active(tag)).find(({ id }) => id === goal.id);
    const others = joined.people.filter(({ eu }) => !eu).map(({ nome }) => nome);

    return {
      message: ['Combinado! 💞', progressText(joined), ...(others.length ? [privacyQuestion(joined, others)] : [])].join('\n\n'),
      ...(others.length ? { pending: { acao: 'meta', meta: goal.id, passo: 'mostrar' } } : {}),
    };
  }

  async function setShare(session, goal, level) {
    await write({ [`${ROOT}/${goal.id}/participantes/${sessionTag(session)}/mostra`]: level });

    return level === 'valores'
      ? `Combinado. Quem está em *${goal.nome}* vê cada valor que você guardar e recebe um aviso.\nPara mudar: *mostrar só o total na meta ${goal.nome}*.`
      : `Combinado. Quem está em *${goal.nome}* vê só o total que você já guardou.\nPara mudar: *mostrar cada valor na meta ${goal.nome}*.`;
  }

  function askLeave(goal) {
    const others = goal.people.filter(({ eu }) => !eu).map(({ nome }) => nome);

    return {
      message: [
        others.length ? `Sair da meta *${goal.nome}*? Ela continua com ${joinNames(others)}, sem o que você guardou.` : `Apagar a meta *${goal.nome}*?`,
        'O dinheiro anotado continua nas suas economias. Responda *SIM* ou *NÃO*.',
      ].join('\n'),
      pending: { acao: 'meta', meta: goal.id, passo: 'sair' },
    };
  }

  async function leave(session, goal) {
    const tag = sessionTag(session);
    const name = goal.people.find(({ eu }) => eu)?.nome;
    const mine = listSavings(await financeData.read(tag, 'economias')).filter(({ destino, para }) => destino === 'meta' && para === goal.id);

    await write({
      ...leaveChanges(goal.id, await userData.read(`${ROOT}/${goal.id}`), tag),
      [`${userPath(tag)}/metas/${goal.id}`]: null,
      ...Object.fromEntries(mine.map(({ id }) => [`${userPath(tag)}/economias/${id}/destino`, 'geral'])),
    });
    await financeData.note(tag, {});
    await notifyOthers(goal, tag, `${name} saiu da meta *${goal.nome}*. Ela continua com você. Para ver: *meta ${goal.nome}*.`);

    return goal.people.length > 1 ? `Você saiu da meta *${goal.nome}*.` : `Meta *${goal.nome}* apagada.`;
  }

  // Destino de "guardei 200 para a viagem" e de "tirei 100 da viagem", com valor negativo.
  async function deposit(session, { target, value }) {
    const tag = sessionTag(session);
    const goals = await load(tag);
    const found = findGoals(goals.filter(({ estado }) => estado === 'ativa'), target);

    if (found.length !== 1) {
      return found.length ? pick(found, target).error : inviteFor(goals, target);
    }

    const [goal] = found;
    const cents = toCents(value);
    const me = goal.people.find(({ eu }) => eu);

    if (me.cents + cents < 0) {
      return `Você tem ${formatShort(me.cents)} guardados para *${goal.nome}*, então não dá para tirar ${formatShort(-cents)}.`;
    }

    await financeData.note(tag, newSaving({ cents, destino: 'meta', now: now(), para: goal.id, today: today() }));

    const updated = (await active(tag)).find(({ id }) => id === goal.id);
    const reached = goal.missingCents > 0 && !updated.missingCents;

    if (cents > 0 && (reached || me.mostra === 'valores')) {
      await notifyOthers(updated, tag, [
        reached ? `🎉 Vocês chegaram na meta *${goal.nome}*!` : `🎯 ${me.nome} guardou ${formatShort(cents)} para *${goal.nome}*.`,
        `${bar(updated.percent)}\n${totalLine(updated)}`,
      ].join('\n'));
    }

    if (cents > 0 && reached) {
      await onReached(session, updated);
    }

    return `${cents > 0 ? `Anotado ✅ *${formatShort(cents)}* guardados.` : `Anotado. Você tirou *${formatShort(-cents)}*.`}\n\n${progressText(updated)}`;
  }

  async function reply(session, pending, { no, text, yes }) {
    if (pending.passo === 'valor') {
      return await replyAmount(session, pending, { no, text });
    }

    const goal = (await active(sessionTag(session))).find(({ id }) => id === pending.meta);

    if (!goal) {
      return { clear: true, message: NOT_FOUND };
    }

    if (pending.passo === 'sair') {
      return yes || no ? { clear: true, message: yes ? await leave(session, goal) : 'Tudo bem, nada mudou.' } : null;
    }

    const answer = normalizedCommand(text);

    if (/^(?:2|dois|cada valor|(?:mostrar )?(?:os )?(?:valores|tudo)|cada valor com a data)$/.test(answer)) {
      return { clear: true, message: await setShare(session, goal, 'valores') };
    }

    return no || /^(?:1|um|(?:mostrar )?(?:so )?(?:o )?total)$/.test(answer) ? { clear: true, message: await setShare(session, goal, 'total') } : null;
  }

  async function process(session, text) {
    const command = parseGoalCommand(text, today());

    if (!command) {
      return null;
    }

    if (command.action === 'save') {
      return await save(session, command);
    }

    if (command.action === 'list' || command.action === 'view') {
      return command.action === 'list' ? await list(session) : await show(session, command.goal);
    }

    if (command.action === 'accept' || command.action === 'decline') {
      return await answerInvite(session, command.goal, command.action === 'accept');
    }

    // "cancelar meta de economia" é a meta do mês.
    if (MONTHLY_NAME.test(command.goal || '')) {
      return null;
    }

    const { error, goal } = pick(await active(sessionTag(session)), command.goal);

    if (error) {
      // Convite para uma meta que ainda não existe: diz qual faltou e como criar, em vez de só "não achei".
      return error === NOT_FOUND && command.goal && command.action === 'invite'
        ? `Você ainda não tem a meta *${cleanLabel(command.goal)}*. Crie primeiro: *criar meta ${String(command.goal).toLowerCase()} 5000 até dezembro*. Depois é só repetir o convite.`
        : error;
    }

    const actions = {
      invite: () => invite(session, goal, command.person),
      leave: () => askLeave(goal),
      share: () => setShare(session, goal, /total/.test(command.level) ? 'total' : 'valores'),
    };

    return await actions[command.action]();
  }

  // O aviso de que a meta foi alcançada, com os números de agora. Null: alguém tirou dinheiro dela, ou ela não existe mais.
  async function reachedText(tag, id) {
    const goal = (await active(tag)).find((item) => item.id === id);

    return goal && !goal.missingCents
      ? [`🎉 *${goal.people.length > 1 ? 'Vocês chegaram' : 'Você chegou'} na meta ${goal.nome}!*`, `${bar(goal.percent)}\n${totalLine(goal)}`].join('\n') : null;
  }

  return { active, deposit, process, reachedText, reply };
}

module.exports = { ROOT, createGoalService, leaveChanges };
