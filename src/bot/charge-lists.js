'use strict';

const { betweenFriends, sum } = require('../social/charge-ledger');
const { detailsText, shortDate, statusText } = require('../social/charge-texts');
const { groupBy, isInformed, linesIn } = require('../social/charge-view');
const { chargeTitle, confirmedPayments } = require('./charge-list');
const { isPayable, saldoCents, wasAccepted } = require('./charge-state');
const { firstName, formatCents, formatDateBr, joinNames, toCents } = require('./finance-utils');
const { inPeriod } = require('./period-text');
const { hasOpenQuestion } = require('./user-data');

// O que a pessoa vê quando pergunta pelas contas com os amigos: a central de pendências, a lista de cobranças, o
// histórico de pagamentos, as contas que ela dividiu e o resumo de uma amizade. Só mostra, nunca muda nada.
const SPLIT = 'divisao:';
const MAX_PAYMENTS = 15;
const MAX_SPLITS = 12;
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const isMine = ({ kind }) => kind === 'acerto' || kind === 'cobranca';
const capital = (text) => `${text[0].toUpperCase()}${text.slice(1)}`;
// "Cobranças em aberto · outubro": o período fica junto do título.
const titled = (heading, period) => (period ? heading.replace(/\*$/, ` · ${period.name}*`) : heading);

// `none` completa "em outubro não há …", quando a pessoa pediu um período.
const FILTERS = {
  aceite: {
    empty: 'Nenhuma cobrança esperando resposta ✅',
    none: 'nenhuma cobrança esperando resposta',
    fits: (entry) => entry.section === 'responder' || (entry.section === 'esperando' && entry.charges.some((charge) => !wasAccepted(charge))),
    heading: '🧾 *Cobranças esperando resposta*',
  },
  confirmacao: {
    empty: 'Nenhum pagamento esperando confirmação ✅',
    none: 'nenhum pagamento esperando confirmação',
    fits: ({ charges }) => charges.some(isInformed),
    heading: '⏳ *Pagamentos esperando confirmação*',
  },
  pagamentos: {
    empty: 'Você não tem pagamentos pendentes com os amigos ✅',
    none: 'nenhum pagamento pendente com os amigos',
    fits: ({ charges, section }) => ['pagar', 'receber'].includes(section) || charges.some(isInformed),
    heading: '💸 *Pagamentos pendentes*',
  },
  vencidas: {
    empty: 'Nenhuma cobrança vencida ✅',
    none: 'nenhuma cobrança vencida',
    fits: ({ charges, day }) => charges.some((charge) => wasAccepted(charge) && isPayable(charge, day) && charge.vencimento && charge.vencimento < day),
    heading: '⏰ *Cobranças vencidas*',
  },
};
const ROLES = {
  credor: { empty: 'Ninguém te deve nada por aqui ✅', fits: (entry) => !isMine(entry), heading: '💸 *O que você tem a receber*', none: 'nada a receber dos amigos' },
  devedor: { empty: 'Você não deve nada para os amigos por aqui ✅', fits: isMine, heading: '💳 *O que você tem a pagar*', none: 'nada a pagar para os amigos' },
};

// `agreements` traz o que os combinados têm a mostrar: { canNet(eu, pessoa), pending(tag) → { groups, waiting } }.
// `center` é a central de pendências que o painel também usa: a conta do que está pendente sai sempre dela.
function createChargeLists({ agreements = null, board, center, dateOf, friendService, now, splits, userData }) {
  // No meio de outra conversa a lista não toma o lugar da pergunta que já estava aberta. A pergunta de outra lista, sim:
  // "1" fala sempre da última que apareceu.
  const isBusy = (session) => hasOpenQuestion(session, now()) && session.pendingAction?.acao !== 'abrir';

  // A pergunta que fecha a lista.
  function asList(session, blocks) {
    const busy = isBusy(session);
    const question = busy ? 'Para ver uma delas, envie *cobrança* e o número.' : 'Qual delas você quer resolver? Responda com o número.';

    return {
      message: [...blocks, question].filter(Boolean).join('\n\n'),
      ...(busy ? {} : { pendingAction: { acao: 'abrir', pergunta: question, tipo: 'charge_pick' } }),
    };
  }

  // Quanto é certo, e quanto ainda depende de alguém aceitar: um pedido sem resposta não é dinheiro a receber.
  function summary(entries, role) {
    const agreed = entries.filter(({ section }) => ['decidir', 'futuras', 'pagar', 'receber'].includes(section)).flatMap(({ charges }) => charges.filter((charge) => wasAccepted(charge)));
    const waiting = entries.flatMap(({ charges }) => charges.filter((charge) => !wasAccepted(charge) && isPayable(charge)));
    const [sure, unsure] = [sum(agreed, saldoCents), sum(waiting, saldoCents)];

    // Tudo já combinado: o total aparece no título da lista logo abaixo.
    return !unsure ? '' : [
      sure ? `Já combinado: ${formatCents(sure)}.` : '',
      unsure ? (role === 'credor' ? `Esperando aceite: ${formatCents(unsure)}. Só conta como certo depois da resposta.` : `Falta a sua resposta: ${formatCents(unsure)}. Só vira dívida se você aceitar.`) : '',
    ].filter(Boolean).join(' ');
  }

  // As linhas de um período. A conta de outubro é a que foi feita ou a que vence em outubro. `byDue`: "quanto eu devo este
  // mês?" fala do que é para pagar até o fim dele, com o que ficou para trás.
  function during(world, entries, period, { byDue = false } = {}) {
    if (!period) {
      return entries;
    }

    const isNow = byDue && period.from && period.from <= world.day && world.day <= period.to;
    const range = isNow ? { from: null, to: period.to } : period;

    return linesIn(entries, ({ data, vencimento }) => inPeriod(byDue ? vencimento || data : [data, vencimento], range))
      .map((entry) => (entries.includes(entry) ? entry : board.entryOf(world, entry)));
  }

  // O que ficou de fora do período, para a pessoa não achar que é só aquilo.
  function outside(all, shown, period, command) {
    const rest = period ? all.filter((entry) => !shown.includes(entry)) : [];
    const late = rest.filter(FILTERS.vencidas.fits);

    return !rest.length ? '' : late.length
      ? `⏰ Fora desse período ainda há ${plural(late.length, 'cobrança vencida', 'cobranças vencidas')}. Para ver: *cobranças vencidas*`
      : `Há mais fora desse período. Para ver tudo: *${command}*`;
  }

  // `soft`: a pergunta pode ser sobre outra dívida ("quanto eu devo pro banco?"), então só responde quando a pessoa existe.
  async function list({ session, world }, { filter = null, name = null, period = null, role = null, soft = false } = {}) {
    const people = name ? board.findPeople(world, name).tags : null;

    if (people && !people.length) {
      return soft ? null : `Não encontrei o amigo "${name}".`;
    }

    if (people && role) {
      return await owed({ session, world }, people, role, period);
    }

    const chosen = FILTERS[filter] || ROLES[role] || null;
    const all = world.entries.filter((entry) => (!people || people.includes(entry.view.other)) && (!chosen || chosen.fits(entry)));
    const entries = during(world, all, period, { byDue: Boolean(role) });
    const more = outside(all, entries, period, people ? `contas com ${world.names.get(people[0]) || name}` : 'cobranças');

    if (!entries.length) {
      return period ? [`${capital(period.when)} não há ${chosen?.none || (people ? 'cobranças em aberto entre vocês' : 'nenhuma cobrança em aberto')} ✅`, more].filter(Boolean).join('\n')
        : people ? 'Não há cobranças em aberto entre vocês.' : chosen?.empty || 'Você não tem cobranças em aberto ✅';
    }

    const heading = titled(people ? `📋 *Contas com ${entries[0].who}*` : chosen?.heading || '📋 *Cobranças em aberto*', period);

    return asList(session, [
      [heading, role ? summary(entries, role) : people && !period ? await netLine(world, people) : ''].filter(Boolean).join('\n'),
      await board.show(world, entries),
      more,
    ]);
  }

  // "Quanto eu devo pro Carlos?": o lado que a pessoa perguntou, e uma linha sobre o outro quando ele também existe.
  async function owed({ session, world }, people, role, period = null) {
    const [all, theirs] = [world.entries.filter((entry) => people.includes(entry.view.other) && ROLES[role].fits(entry)),
      world.entries.filter((entry) => people.includes(entry.view.other) && !ROLES[role].fits(entry))];
    const mine = during(world, all, period, { byDue: true });
    const nameOf = (tags) => joinNames(tags.map((tag) => world.names.get(tag) || firstName(world.entries.find(({ view }) => view.other === tag)?.who) || 'essa pessoa'));
    const who = nameOf(people);
    // Perguntando por duas pessoas, o outro lado pode ser só de uma delas.
    const others = [...new Set(theirs.map(({ view }) => view.other))];
    const { toPayCents, toReceiveCents } = between(world, people);
    const verb = people.length > 1 ? 'devem' : 'deve';
    // Com um período, a resposta fica só no que foi perguntado.
    const other = period || !others.length ? '' : role === 'devedor' ? toReceiveCents && `${nameOf(others)} te ${others.length > 1 ? 'devem' : 'deve'} ${formatCents(toReceiveCents)}`
      : toPayCents && `você deve ${formatCents(toPayCents)} para ${nameOf(others)}`;
    const more = outside(all, mine, period, `contas com ${nameOf([people[0]])}`);

    if (!mine.length) {
      const place = period ? period.when : 'por aqui';

      return [role === 'devedor' ? `Você não deve nada para ${who} ${place} ✅` : `${who} não te ${verb} nada ${place}.`, more,
        other ? `Do outro lado, ${other}. Para ver: *contas com ${nameOf([others[0]])}*` : ''].filter(Boolean).join('\n');
    }

    const heading = titled(role === 'devedor' ? `💳 *O que você deve para ${who}*` : `💸 *O que ${who} te ${verb}*`, period);

    return asList(session, [
      [heading, summary(mine, role), other ? `Do outro lado, ${other}. ${await netLine(world, people)}` : ''].filter(Boolean).join('\n'),
      await board.show(world, mine),
      more,
    ]);
  }

  // Só as contas entre as duas pessoas, vistas por quem perguntou.
  const between = (world, tags) => betweenFriends({
    received: world.lists.received.filter((charge) => tags.includes(charge.tagOrigem)),
    sent: world.lists.sent.filter((charge) => tags.includes(charge.tagDestino)),
  }, world.day);

  async function netLine(world, tags) {
    const { netCents, toPayCents, toReceiveCents } = between(world, tags);

    if (!toPayCents || !toReceiveCents) {
      return '';
    }

    return [
      netCents ? `No fim das contas, ${netCents > 0 ? 'você recebe' : 'você paga'} ${formatCents(Math.abs(netCents))}.` : 'No fim das contas, vocês estão quites.',
      tags.length === 1 ? await netHint(world, tags[0]) : '',
    ].filter(Boolean).join(' ');
  }

  // Vocês se devem: dá para fazer um pagamento só, se os dois quiserem.
  const netHint = async (world, tag) => (await agreements?.canNet(world.me, tag)
    ? `Dá para fazer um pagamento só: *juntar as contas com ${world.names.get(tag) || 'essa pessoa'}*` : '');

  // A central de pendências: os convites de amizade, as propostas e as contas, em uma lista só. O que está pendente quem
  // diz é a central que o painel também usa; aqui cada coisa ganha o seu texto.
  async function pending({ session, world }, { period = null } = {}) {
    const [contact, { items }, others] = await Promise.all([
      userData.getContact(world.tag), center.list(world.me, { from: period?.from, lists: world.lists, to: period?.to }), agreements?.pending(world.tag),
    ]);
    const known = new Set(items.map(({ ref }) => ref));
    const invites = items.filter(({ type }) => type === 'friend_request').map(({ friend, ref }) => ({ line: `${friendService.withEnding(friend)} quer adicionar você`, ref }));
    const sent = items.filter(({ type }) => ['friend_invite', 'friend_request_sent'].includes(type)).length;
    const groups = [...(invites.length ? [{ heading: '👥 *Amizades*', items: invites }] : []),
      ...(others?.groups || []).map((group) => ({ ...group, items: group.items.filter(({ ref }) => known.has(ref)) })).filter((group) => group.items.length)];
    const name = contact?.firstName && contact.firstName !== 'Alguém' ? contact.firstName : '';

    if (!items.length) {
      return period ? `${capital(period.when)} não há nada pendente ✅` : 'Você não tem nada pendente ✅';
    }

    const outside = [sent ? `📨 ${plural(sent, 'convite seu espera', 'convites seus esperam')} resposta. Para ver: *meus convites*` : '',
      ...(others?.waiting || []).filter(({ refs }) => refs.some((ref) => known.has(ref))).map(({ line }) => line)].filter(Boolean).join('\n');
    const heading = `${name ? `${name}, você` : 'Você'} tem ${plural(items.length, 'pendência', 'pendências')}${period ? ` ${period.when}` : ''}.`;
    const entries = items.filter(({ entry }) => entry).map(({ entry }) => board.entryOf(world, entry));

    if (!entries.length && !groups.length) {
      return [heading, outside].join('\n\n');
    }

    return asList(session, [heading, await board.show(world, entries, { groups }), outside]);
  }

  // Os pagamentos já confirmados, dos mais novos para os mais antigos. As parcelas pagas juntas viram uma linha.
  // `role`: "quanto o Carlos me pagou?" (credor) e "quanto eu paguei pra Ana?" (devedor) falam de um lado só.
  async function history({ world }, { name = null, period = null, role = null, soft = false } = {}) {
    const people = name ? board.findPeople(world, name).tags : null;

    if (people && !people.length) {
      return soft ? null : `Não encontrei o amigo "${name}".`;
    }

    const own = [
      ...(role === 'credor' ? [] : world.lists.received.map((charge) => ({ charge, mine: true, other: charge.tagOrigem, otherName: charge.nomeOrigem }))),
      ...(role === 'devedor' ? [] : world.lists.sent.map((charge) => ({ charge, mine: false, other: charge.tagDestino, otherName: charge.nomeDestino }))),
    ].filter(({ other }) => !people || people.includes(other));
    const paid = own.flatMap((row) => confirmedPayments(row.charge).map((payment) => ({ ...row, ...payment }))).filter(({ em }) => !period || inPeriod(dateOf(em), period));
    const rows = [...groupBy(paid, ({ em, mine, other }) => `${em}|${mine}|${other}`).values()]
      .sort((a, b) => String(b[0].em).localeCompare(String(a[0].em)));
    // O que alguém disse que pagou e a outra pessoa ainda não confirmou não entra na soma.
    const informed = own.filter(({ charge }) => isInformed(charge) && (!period || inPeriod(dateOf(charge.pagamentoInformado?.em || charge.updatedAt), period)));
    const waiting = sum(informed, ({ charge }) => toCents(charge.pagamentoInformado?.valor));
    const notYet = waiting ? `⏳ Esperando confirmação: ${formatCents(waiting)}. Só conta depois de confirmado.` : '';
    const who = people ? joinNames(people.map((tag) => world.names.get(tag) || firstName(own.find(({ other }) => other === tag)?.otherName) || 'essa pessoa')) : null;

    if (!rows.length) {
      const place = period ? period.when : 'por aqui';

      return [role && who ? (role === 'credor' ? `${who} ainda não te pagou nada ${place}.` : `Você ainda não pagou nada para ${who} ${place}.`)
        : period ? `${capital(period.when)} não há pagamentos confirmados ${people ? 'entre vocês' : 'com os amigos'}. Para ver todos: *histórico de pagamentos*`
          : people ? 'Ainda não há pagamentos confirmados entre vocês.' : 'Ainda não há pagamentos confirmados com os amigos por aqui.', notYet].filter(Boolean).join('\n');
    }

    const total = (mine) => sum(paid.filter((row) => row.mine === mine), ({ cents }) => cents);
    const totals = role && who ? (role === 'credor' ? `${who} já te pagou *${formatCents(total(false))}*` : `Você já pagou *${formatCents(total(true))}* para ${who}`)
      : [total(true) && `Você pagou ${formatCents(total(true))}`, total(false) && `${total(true) ? 'e recebeu' : 'Você recebeu'} ${formatCents(total(false))}`].filter(Boolean).join(' ');

    return [
      titled('📜 *Histórico de pagamentos*', period),
      `${totals}.`,
      '',
      ...rows.slice(0, MAX_PAYMENTS).map((items) => {
        const [{ em, mine, other, otherName }] = items;
        const person = world.names.get(other) || firstName(otherName) || 'Alguém';
        const value = formatCents(sum(items, ({ cents }) => cents));

        return `• ${shortDate(dateOf(em))}: ${mine ? `você pagou ${value} para ${person}` : `${person} pagou ${value} para você`} (${[...new Set(items.map(({ charge }) => chargeTitle(charge)))].join(', ')})`;
      }),
      ...(rows.length > MAX_PAYMENTS ? ['', `Mostrei os ${MAX_PAYMENTS} mais recentes, de ${rows.length}.`] : []),
      ...(notYet ? ['', notYet] : []),
    ].join('\n');
  }

  // As contas que a pessoa pagou e dividiu, com o destino de cada parte do dinheiro.
  async function shared({ session, world }, { period = null } = {}) {
    const all = (await splits.list(world.me)).filter(({ data }) => !period || inPeriod(data, period));

    if (!all.length && period) {
      return `${capital(period.when)} você não dividiu nenhuma conta por aqui. Para ver todas: *contas que dividi*`;
    }

    if (!all.length) {
      return 'Você ainda não dividiu nenhuma conta por aqui. Para começar: *dividir 100 com* e o nome do amigo.';
    }

    const lines = all.slice(0, MAX_SPLITS).map(({ data, descricao, ledger, requests }, index) => [
      `${index + 1}. *${descricao}*, ${shortDate(data)}: ${formatCents(ledger.totalCents)} com ${plural(requests.length, 'pessoa', 'pessoas')}`,
      `   ${moneyLine(ledger)}`,
    ].join('\n'));

    await board.remember(world, all.slice(0, MAX_SPLITS).map(({ id }) => `${SPLIT}${id}`));

    const busy = isBusy(session);

    return {
      message: [titled('🧾 *Contas que você dividiu*', period), '', ...lines, '', busy ? '' : 'Quer ver alguma de perto? Responda com o número.'].join('\n').trim(),
      ...(busy ? {} : { pendingAction: { acao: 'abrir', tipo: 'charge_pick' } }),
    };
  }

  const moneyLine = ({ confirmedCents, pendingCents, receivedCents }) => [
    receivedCents && `recebido ${formatCents(receivedCents)}`, confirmedCents && `a receber ${formatCents(confirmedCents)}`, pendingCents && `esperando resposta ${formatCents(pendingCents)}`,
  ].filter(Boolean).join(' · ') || 'nada a receber';

  // Uma divisão vista por quem pagou: para onde foi cada centavo e em que ponto está cada pessoa.
  async function split({ world }, splitId) {
    const found = await splits.get(world.me, splitId);

    if (!found) {
      return 'Não encontrei essa divisão.';
    }

    const { ledger, requests } = found;

    return [
      `🧾 *${found.descricao}*, ${formatDateBr(found.data)}`,
      `💰 Você pagou: ${formatCents(ledger.totalCents)}`,
      `🙋 Ficou com você: ${formatCents(ledger.ownCents)}${ledger.returnedCents ? ` (${formatCents(ledger.returnedCents)} voltaram de quem recusou ou de valores corrigidos)` : ''}`,
      ...(ledger.receivedCents ? [`✅ Já recebido: ${formatCents(ledger.receivedCents)}`] : []),
      ...(ledger.confirmedCents ? [`💸 A receber: ${formatCents(ledger.confirmedCents)}`] : []),
      ...(ledger.pendingCents ? [`⌛ Esperando resposta: ${formatCents(ledger.pendingCents)}`] : []),
      '',
      ...requests.map((charges) => {
        const { view, who } = board.entryOf(world, { charges, id: null, kind: null, section: null });

        return `• ${who}: ${formatCents(view.values.reduce((all, value) => all + value, 0))}, ${statusText(view, who, world.day)}`;
      }),
      ...(ledger.confirmedCents || ledger.pendingCents ? ['', 'Para resolver alguma: *cobranças*'] : []),
    ].join('\n');
  }

  // O que há entre duas pessoas, para o perfil da amizade. Nada do que cada uma tem fora dessas contas aparece aqui.
  async function profile(world, friendTag) {
    const { awaitingMeCents, awaitingThemCents, netCents, open, settled, toPayCents, toReceiveCents } = between(world, [friendTag]);
    const who = world.names.get(friendTag) || 'seu amigo';

    return [
      `💸 Você tem a receber: ${formatCents(toReceiveCents)}`,
      `💳 Você deve: ${formatCents(toPayCents)}`,
      ...(awaitingThemCents ? [`⌛ Falta ${who} responder: ${formatCents(awaitingThemCents)}`] : []),
      ...(awaitingMeCents ? [`🧾 Falta você responder: ${formatCents(awaitingMeCents)}`] : []),
      `⏳ Pendências: ${open}`,
      `✅ Contas resolvidas: ${settled}`,
      ...(toPayCents || toReceiveCents ? [netCents ? `Saldo líquido entre vocês: ${formatCents(Math.abs(netCents))} ${netCents > 0 ? 'a receber' : 'a pagar'}.` : 'Saldo líquido entre vocês: zerado.'] : []),
      ...(toPayCents && toReceiveCents ? [await netHint(world, friendTag)].filter(Boolean) : []),
    ];
  }

  const details = (world, entry) => detailsText(entry.view, entry.who, { dateOf, day: world.day, viewer: world.tag });

  return { details, history, list, pending, profile, shared, split };
}

module.exports = { createChargeLists };
