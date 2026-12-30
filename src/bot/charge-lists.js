'use strict';

const { betweenFriends, sum } = require('../social/charge-ledger');
const { detailsText, shortDate, statusText } = require('../social/charge-texts');
const { groupBy, isInformed } = require('../social/charge-view');
const { chargeTitle, confirmedPayments } = require('./charge-list');
const { isPayable, saldoCents, wasAccepted } = require('./charge-state');
const { firstName, formatCents, formatDateBr, joinNames } = require('./finance-utils');
const { hasOpenQuestion } = require('./user-data');

// O que a pessoa vê quando pergunta pelas contas com os amigos: a central de pendências, a lista de cobranças, o
// histórico de pagamentos, as contas que ela dividiu e o resumo de uma amizade. Só mostra, nunca muda nada.
const SPLIT = 'divisao:';
const MAX_PAYMENTS = 15;
const MAX_SPLITS = 12;
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const isMine = ({ kind }) => kind === 'acerto' || kind === 'cobranca';

const FILTERS = {
  aceite: {
    empty: 'Nenhuma cobrança esperando resposta ✅',
    fits: (entry) => entry.section === 'responder' || (entry.section === 'esperando' && entry.charges.some((charge) => !wasAccepted(charge))),
    heading: '🧾 *Cobranças esperando resposta*',
  },
  confirmacao: {
    empty: 'Nenhum pagamento esperando confirmação ✅',
    fits: ({ charges }) => charges.some(isInformed),
    heading: '⏳ *Pagamentos esperando confirmação*',
  },
  pagamentos: {
    empty: 'Você não tem pagamentos pendentes com os amigos ✅',
    fits: ({ charges, section }) => ['pagar', 'receber'].includes(section) || charges.some(isInformed),
    heading: '💸 *Pagamentos pendentes*',
  },
  vencidas: {
    empty: 'Nenhuma cobrança vencida ✅',
    fits: ({ charges, day }) => charges.some((charge) => wasAccepted(charge) && isPayable(charge, day) && charge.vencimento && charge.vencimento < day),
    heading: '⏰ *Cobranças vencidas*',
  },
};
const ROLES = {
  credor: { empty: 'Ninguém te deve nada por aqui ✅', fits: (entry) => !isMine(entry), heading: '💸 *O que você tem a receber*' },
  devedor: { empty: 'Você não deve nada para os amigos por aqui ✅', fits: isMine, heading: '💳 *O que você tem a pagar*' },
};

// `agreements` traz o que os combinados têm a mostrar: { canNet(eu, pessoa), pending(tag) → { groups, waiting } }.
function createChargeLists({ agreements = null, board, dateOf, friendService, now, splits, userData }) {
  // A pergunta que fecha a lista. No meio de outra conversa a lista não toma o lugar da pergunta que já estava aberta.
  function asList(session, blocks) {
    const busy = hasOpenQuestion(session, now());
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

  // `soft`: a pergunta pode ser sobre outra dívida ("quanto eu devo pro banco?"), então só responde quando a pessoa existe.
  async function list({ session, world }, { filter = null, name = null, role = null, soft = false } = {}) {
    const people = name ? board.findPeople(world, name).tags : null;

    if (people && !people.length) {
      return soft ? null : `Não encontrei o amigo "${name}".`;
    }

    if (people && role) {
      return await owed({ session, world }, people, role);
    }

    const chosen = FILTERS[filter] || ROLES[role] || null;
    const entries = world.entries.filter((entry) => (!people || people.includes(entry.view.other)) && (!chosen || chosen.fits(entry)));

    if (!entries.length) {
      return people ? 'Não há cobranças em aberto entre vocês.' : chosen?.empty || 'Você não tem cobranças em aberto ✅';
    }

    const heading = people ? `📋 *Contas com ${entries[0].who}*` : chosen?.heading || '📋 *Cobranças em aberto*';

    return asList(session, [[heading, role ? summary(entries, role) : people ? await netLine(world, people) : ''].filter(Boolean).join('\n'), await board.show(world, entries)]);
  }

  // "Quanto eu devo pro Carlos?": o lado que a pessoa perguntou, e uma linha sobre o outro quando ele também existe.
  async function owed({ session, world }, people, role) {
    const [mine, theirs] = [world.entries.filter((entry) => people.includes(entry.view.other) && ROLES[role].fits(entry)),
      world.entries.filter((entry) => people.includes(entry.view.other) && !ROLES[role].fits(entry))];
    const nameOf = (tags) => joinNames(tags.map((tag) => world.names.get(tag) || firstName(world.entries.find(({ view }) => view.other === tag)?.who) || 'essa pessoa'));
    const who = nameOf(people);
    // Perguntando por duas pessoas, o outro lado pode ser só de uma delas.
    const others = [...new Set(theirs.map(({ view }) => view.other))];
    const { toPayCents, toReceiveCents } = between(world, people);
    const verb = people.length > 1 ? 'devem' : 'deve';
    const other = !others.length ? '' : role === 'devedor' ? toReceiveCents && `${nameOf(others)} te ${others.length > 1 ? 'devem' : 'deve'} ${formatCents(toReceiveCents)}`
      : toPayCents && `você deve ${formatCents(toPayCents)} para ${nameOf(others)}`;

    if (!mine.length) {
      return [role === 'devedor' ? `Você não deve nada para ${who} por aqui ✅` : `${who} não te ${verb} nada por aqui.`,
        other ? `Do outro lado, ${other}. Para ver: *contas com ${nameOf([others[0]])}*` : ''].filter(Boolean).join('\n');
    }

    const heading = role === 'devedor' ? `💳 *O que você deve para ${who}*` : `💸 *O que ${who} te ${verb}*`;

    return asList(session, [
      [heading, summary(mine, role), other ? `Do outro lado, ${other}. ${await netLine(world, people)}` : ''].filter(Boolean).join('\n'),
      await board.show(world, mine),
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

  // A central de pendências: os convites de amizade e as contas, em uma lista só.
  async function pending({ session, world }) {
    const [contact, friends, others] = await Promise.all([userData.getContact(world.tag), friendService?.social.overview(world.me), agreements?.pending(world.tag)]);
    const invites = (friends?.received || []).map((friend) => ({ line: `${friendService.withEnding(friend)} quer adicionar você`, ref: `amizade:${friend.tag}` }));
    const sent = (friends?.sent.length || 0) + (friends?.waiting.length || 0);
    const groups = [...(invites.length ? [{ heading: '👥 *Amizades*', items: invites }] : []), ...(others?.groups || [])];
    const count = world.entries.length + groups.reduce((all, { items }) => all + items.length, 0) + sent + (others?.waiting.length || 0);
    const name = contact?.firstName && contact.firstName !== 'Alguém' ? contact.firstName : '';

    if (!count) {
      return 'Você não tem nada pendente ✅';
    }

    const outside = [sent ? `📨 ${plural(sent, 'convite seu espera', 'convites seus esperam')} resposta. Para ver: *meus convites*` : '', ...(others?.waiting || [])].filter(Boolean).join('\n');
    const heading = `${name ? `${name}, você` : 'Você'} tem ${plural(count, 'pendência', 'pendências')}.`;

    if (!world.entries.length && !groups.length) {
      return [heading, outside].join('\n\n');
    }

    return asList(session, [heading, await board.show(world, world.entries, { groups }), outside]);
  }

  // Os pagamentos já confirmados, dos mais novos para os mais antigos. As parcelas pagas juntas viram uma linha.
  async function history({ world }, name) {
    const people = name ? board.findPeople(world, name).tags : null;

    if (people && !people.length) {
      return `Não encontrei o amigo "${name}".`;
    }

    const paid = [...world.lists.received.map((charge) => ({ charge, mine: true, other: charge.tagOrigem, otherName: charge.nomeOrigem })),
      ...world.lists.sent.map((charge) => ({ charge, mine: false, other: charge.tagDestino, otherName: charge.nomeDestino }))]
      .filter(({ other }) => !people || people.includes(other))
      .flatMap((row) => confirmedPayments(row.charge).map((payment) => ({ ...row, ...payment })));
    const rows = [...groupBy(paid, ({ em, mine, other }) => `${em}|${mine}|${other}`).values()]
      .sort((a, b) => String(b[0].em).localeCompare(String(a[0].em)));

    if (!rows.length) {
      return people ? 'Ainda não há pagamentos confirmados entre vocês.' : 'Ainda não há pagamentos confirmados com os amigos por aqui.';
    }

    const total = (mine) => sum(paid.filter((row) => row.mine === mine), ({ cents }) => cents);

    return [
      '📜 *Histórico de pagamentos*',
      [total(true) && `Você pagou ${formatCents(total(true))}`, total(false) && `${total(true) ? 'e recebeu' : 'Você recebeu'} ${formatCents(total(false))}`].filter(Boolean).join(' ') + '.',
      '',
      ...rows.slice(0, MAX_PAYMENTS).map((items) => {
        const [{ em, mine, other, otherName }] = items;
        const who = world.names.get(other) || firstName(otherName) || 'Alguém';
        const value = formatCents(sum(items, ({ cents }) => cents));

        return `• ${shortDate(dateOf(em))}: ${mine ? `você pagou ${value} para ${who}` : `${who} pagou ${value} para você`} (${[...new Set(items.map(({ charge }) => chargeTitle(charge)))].join(', ')})`;
      }),
      ...(rows.length > MAX_PAYMENTS ? ['', `Mostrei os ${MAX_PAYMENTS} mais recentes, de ${rows.length}.`] : []),
    ].join('\n');
  }

  // As contas que a pessoa pagou e dividiu, com o destino de cada parte do dinheiro.
  async function shared({ session, world }) {
    const all = await splits.list(world.me);

    if (!all.length) {
      return 'Você ainda não dividiu nenhuma conta por aqui. Para começar: *dividir 100 com* e o nome do amigo.';
    }

    const lines = all.slice(0, MAX_SPLITS).map(({ data, descricao, ledger, requests }, index) => [
      `${index + 1}. *${descricao}*, ${shortDate(data)}: ${formatCents(ledger.totalCents)} com ${plural(requests.length, 'pessoa', 'pessoas')}`,
      `   ${moneyLine(ledger)}`,
    ].join('\n'));

    await board.remember(world, all.slice(0, MAX_SPLITS).map(({ id }) => `${SPLIT}${id}`));

    const busy = hasOpenQuestion(session, now());

    return {
      message: ['🧾 *Contas que você dividiu*', '', ...lines, '', busy ? '' : 'Quer ver alguma de perto? Responda com o número.'].join('\n').trim(),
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
