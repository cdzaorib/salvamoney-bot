'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { GROUPS, STATUSES, TYPES, countPending, selectPending } = require('../src/social/pending-center');
const { USERS, createHarness } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;
const DAY_MS = 24 * 60 * 60 * 1000;
const meOf = ({ phone, tag }) => ({ phone, tag });

const later = (harness, days) => {
  harness.clock.now = new Date(harness.clock.now.getTime() + days * DAY_MS);
};
const bills = (harness) => harness.service.platform.sharedBills;
const pendingOf = async (harness, user, options) => (await bills(harness).pendingCenter.list(meOf(user), options)).items;
const typesOf = (items) => items.map(({ type }) => type);
const only = (items, type) => {
  const found = items.filter((item) => item.type === type);

  assert.equal(found.length, 1, `uma pendência ${type}: ${typesOf(items).join(', ')}`);

  return found[0];
};

async function say(harness, user, ...texts) {
  let reply;

  for (const text of texts) {
    reply = await harness.say(user, text);
    harness.clock.now = new Date(harness.clock.now.getTime() + 1000);
  }

  return reply;
}

// O número que o bot diz: "Ana, você tem 6 pendências."
const saidOnWhatsApp = async (harness, user) => {
  const reply = await say(harness, user, 'pendências');

  return Number(/tem (\d+) pendências?/.exec(reply)?.[1] || 0);
};

test('pendências: uma cobrança é a mesma pendência para os dois lados, cada um com a sua vez', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 300 do hotel com Carlos e Bia', 'sim');

  const mine = only(await pendingOf(harness, carlos), 'charge_request');
  const hers = (await pendingOf(harness, ana)).filter(({ type }) => type === 'charge_sent');

  assert.deepEqual([mine.group, mine.status, mine.cents, mine.title, mine.person], ['answer', 'awaiting_you', 10000, 'Hotel', { name: 'Ana', tag: ana.tag }]);
  assert.deepEqual(mine.dates, { created: '2026-09-25', due: null, purchase: '2026-09-25' });
  assert.ok(['accept', 'refuse', 'contest'].every((action) => mine.actions.includes(action)));
  assert.deepEqual(hers.map(({ cents, person, status }) => [person.name, cents, status]), [['Carlos', 10000, 'awaiting_other'], ['Bia', 10000, 'awaiting_other']]);
  assert.ok(hers.every(({ actions }) => actions.includes('remind') && actions.includes('cancel') && !actions.includes('accept')));
  assert.equal(mine.history.length, 1);
  assert.deepEqual([mine.history[0].type, mine.history[0].by, mine.history[0].cents], ['criada', ana.tag, 10000]);
});

test('pendências: o identificador não muda enquanto a pendência existe, e a última alteração acompanha', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 200 do hotel com Carlos', 'sim');

  const before = only(await pendingOf(harness, ana), 'charge_sent');

  later(harness, 4);
  await bills(harness).charges.remind(meOf(ana), before.charges[0].id);

  const reminded = only(await pendingOf(harness, ana), 'charge_sent');

  assert.equal(reminded.id, before.id);
  assert.equal(reminded.createdAt, before.createdAt);

  await say(harness, carlos, 'aceito');

  const open = only(await pendingOf(harness, ana), 'to_receive');

  later(harness, 1);
  await say(harness, carlos, 'paguei 40 do hotel', 'sim');
  await say(harness, ana, 'confirmar pagamento');

  const after = only(await pendingOf(harness, ana), 'to_receive');

  assert.equal(after.id, open.id, 'pagar uma parte não troca o identificador');
  assert.equal(after.cents, 6000);
  assert.ok(after.updatedAt > open.updatedAt);
  assert.deepEqual(after.history.map(({ type }) => type), ['criada', 'lembrete', 'aceita', 'pagamento_informado', 'pagamento_confirmado'].filter((type) => after.history.some((step) => step.type === type)));
  assert.ok(after.history.some(({ by, cents, type }) => type === 'pagamento_confirmado' && by === ana.tag && cents === 4000));
});

test('pendências: cada passo da cobrança aparece no grupo certo dos dois lados', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 200 do hotel com Carlos', 'sim');
  await say(harness, carlos, 'contestar motivo: era menos', '80');
  assert.equal(only(await pendingOf(harness, ana), 'charge_contested').group, 'decide');
  assert.equal(only(await pendingOf(harness, carlos), 'contest_sent').group, 'waiting');

  await say(harness, ana, 'aceitar sugestão');
  assert.equal(only(await pendingOf(harness, carlos), 'to_pay').cents, 8000);
  assert.equal(only(await pendingOf(harness, ana), 'to_receive').cents, 8000);

  await say(harness, carlos, 'já paguei', 'sim');

  const toConfirm = only(await pendingOf(harness, ana), 'payment_confirmation');

  assert.deepEqual([toConfirm.group, toConfirm.cents, toConfirm.status], ['decide', 8000, 'awaiting_you']);
  assert.ok(toConfirm.actions.includes('confirm_payment') && toConfirm.actions.includes('deny_payment'));
  assert.deepEqual([only(await pendingOf(harness, carlos), 'payment_sent').status], ['awaiting_other']);

  await say(harness, ana, 'confirmar pagamento');
  assert.deepEqual([await pendingOf(harness, ana), await pendingOf(harness, carlos)], [[], []], 'conta paga não é pendência');

  await say(harness, bia, 'dividir 90 de pizza com ana', 'sim');
  await say(harness, ana, 'recusar motivo: não fui');
  assert.deepEqual(await pendingOf(harness, ana), [], 'quem recusou não tem mais nada a fazer');
  assert.ok(only(await pendingOf(harness, bia), 'charge_refused').actions.includes('absorb'));
});

test('pendências: amizades, propostas e divisões de todo mês entram na mesma lista', async () => {
  const harness = createHarness();
  const { plans, recurring, settlements } = bills(harness);
  const { social } = harness.service.platform;

  // Contas nos dois sentidos, para dar o que compensar.
  await say(harness, ana, 'dividir 200 de mercado com carlos', 'sim');
  await say(harness, carlos, 'aceito', 'dividir 80 de pizza com ana', 'sim');
  await say(harness, ana, 'aceito');
  assert.equal((await settlements.propose(meOf(ana), carlos.tag)).code, 'proposed');
  assert.equal((await social.request(meOf(bia), carlos.tag, { origin: 'telefone' })).code, 'sent');
  assert.equal((await social.requestLater(meOf(ana), '5511988887777')).code, 'waiting');

  const toCarlos = await pendingOf(harness, carlos);
  const invite = only(toCarlos, 'friend_request');
  const netting = only(toCarlos, 'settlement_proposal');

  assert.deepEqual([invite.group, invite.status, invite.person.tag, invite.actions], ['friends', 'awaiting_you', bia.tag, ['accept', 'decline', 'block']]);
  assert.ok(invite.expiresAt > invite.createdAt);
  assert.deepEqual([netting.group, netting.cents, netting.person.name, netting.actions], ['proposals', 4000, 'Ana', ['accept', 'decline']]);
  assert.equal(toCarlos[0].type, 'friend_request', 'as amizades vêm primeiro');
  assert.equal(only(await pendingOf(harness, bia), 'friend_request_sent').status, 'awaiting_other');

  const toAna = await pendingOf(harness, ana);
  const waiting = only(toAna, 'friend_invite');

  assert.equal(only(toAna, 'settlement_proposal_sent').status, 'awaiting_other');
  assert.deepEqual([waiting.person, waiting.ending], [null, '7777'], 'de quem ainda não tem conta, só o final do número');

  await settlements.decline(meOf(carlos), netting.settlement.id);
  // Parcelar uma dívida.
  const debt = only(await pendingOf(harness, carlos), 'to_pay');

  assert.equal((await plans.propose(meOf(carlos), debt.charges[0].id, { count: 2 })).code, 'proposed');

  const proposal = only(await pendingOf(harness, ana), 'installment_proposal');

  assert.deepEqual([proposal.cents, proposal.plan.length, proposal.status], [10000, 2, 'awaiting_you']);
  assert.equal(only(await pendingOf(harness, carlos), 'installment_proposal_sent').id.split(':')[1], proposal.id.split(':')[1]);
  await plans.answer(meOf(ana), debt.charges[0].id, true);
  // Combinada em duas vezes: a dívida inteira, e quanto dela é da vez.
  assert.deepEqual((({ cents, dueNowCents }) => [cents, dueNowCents])(only(await pendingOf(harness, carlos), 'to_pay')), [10000, 5000]);

  // Dividir todo mês: a pergunta do mês fica pendente até ser respondida.
  const created = await recurring.create(meOf(ana), {
    day: 10,
    draft: { description: 'Internet', includePayer: true, installments: 1, kind: 'split', outsiders: 0, participants: [{ apelido: 'Carlos', cents: 5000, tag: carlos.tag }], payerCents: 5000, totalCents: 10000 },
    from: '2026-10',
  });

  assert.ok(created);
  assert.equal(typesOf(await pendingOf(harness, ana)).includes('recurring_split'), false, 'antes do dia não há nada a fazer');
  later(harness, 16);

  const monthly = only(await pendingOf(harness, ana), 'recurring_split');

  assert.deepEqual([monthly.group, monthly.cents, monthly.title, monthly.dates.due, monthly.actions], ['monthly', 10000, 'Internet', '2026-10-10', ['send', 'change', 'skip', 'stop']]);
});

test('pendências: cartão parcelado mostra a parcela da vez e as próximas; o que venceu aparece como vencido', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 1000 da tv com Carlos em 5x no nubank', 'sim');
  await say(harness, carlos, 'aceito');

  const upcoming = only(await pendingOf(harness, carlos), 'upcoming_payment');

  assert.deepEqual([upcoming.group, upcoming.status, upcoming.cents, upcoming.charges.length], ['upcoming', 'upcoming', 50000, 5]);

  later(harness, 20);

  const items = await pendingOf(harness, carlos);
  const late = only(items, 'to_pay');

  assert.deepEqual([late.status, late.cents, late.dates.due], ['overdue', 10000, '2026-10-10']);
  assert.equal(only(items, 'upcoming_payment').cents, 40000);
  assert.equal(countPending(items).overdue, 1);

  // Só as do período: a parcela de novembro, e não as quatro que faltam.
  const november = await pendingOf(harness, carlos, { from: '2026-11-01', to: '2026-11-30' });

  assert.deepEqual(november.map(({ cents, type }) => [type, cents]), [['upcoming_payment', 10000]]);
  assert.equal(november[0].id, only(items, 'upcoming_payment').id, 'o filtro não muda o identificador');
  // A compra foi em setembro: pela data da compra, tudo conta; pela do vencimento, nada.
  assert.equal((await pendingOf(harness, carlos, { dateField: 'purchase', from: '2026-09-01', to: '2026-09-30' })).length, 2);
  assert.equal((await pendingOf(harness, carlos, { dateField: 'due', from: '2026-09-01', to: '2026-09-30' })).length, 0);
});

test('pendências: os filtros combinam entre si', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 300 do hotel com Carlos e Bia', 'sim', 'dividir 100 de uber com Carlos', 'sim');
  await say(harness, bia, 'aceito');

  const items = await pendingOf(harness, ana);

  assert.equal(items.length, 3);
  assert.deepEqual(typesOf(selectPending(items, { person: bia.tag })), ['to_receive']);
  assert.equal(selectPending(items, { person: carlos.tag }).length, 2);
  assert.equal(selectPending(items, { person: [carlos.tag, bia.tag], status: 'awaiting_other' }).length, 2);
  assert.equal(selectPending(items, { group: ['receive', 'waiting'] }).length, 3);
  assert.equal(selectPending(items, { person: bia.tag, type: 'charge_sent' }).length, 0);

  const counts = countPending(items);

  assert.deepEqual([counts.total, counts.awaitingYou, counts.overdue], [3, 0, 0]);
  // O que ainda não foi aceito fica fora do que há a receber.
  assert.deepEqual(counts.groups.filter(({ count }) => count).map(({ cents, count, group }) => [group, count, cents]), [['receive', 1, 10000], ['waiting', 2, 15000]]);
});

test('pendências: o WhatsApp diz o mesmo número que a central', async () => {
  const harness = createHarness();
  const { settlements } = bills(harness);
  const { social } = harness.service.platform;
  const same = async () => {
    for (const user of [ana, bia, carlos]) {
      assert.equal(await saidOnWhatsApp(harness, user), (await pendingOf(harness, user)).length, user.name);
    }
  };

  await same();
  await say(harness, ana, 'dividir 300 do hotel com Carlos e Bia', 'sim', 'dividir 1000 da tv com Bia em 5x no nubank', 'sim');
  await same();
  await say(harness, carlos, 'aceito', 'dividir 80 de pizza com ana', 'sim');
  await say(harness, bia, 'dividir 60 de uber com ana', 'sim');
  await same();
  await say(harness, ana, 'aceitar todas', 'sim');
  await say(harness, bia, 'aceitar todas', 'sim');
  // Duas propostas minhas ao mesmo tempo são duas pendências, ainda que o texto as mostre em uma linha.
  assert.equal((await settlements.propose(meOf(ana), carlos.tag)).code, 'proposed');
  assert.equal((await settlements.propose(meOf(ana), bia.tag)).code, 'proposed');
  assert.equal(typesOf(await pendingOf(harness, ana)).filter((type) => type === 'settlement_proposal_sent').length, 2);
  await same();
  await social.request(meOf(bia), carlos.tag, { origin: 'telefone' });
  await social.requestLater(meOf(bia), '5511988887777');
  await same();
  harness.restart();
  await same();
});

test('pendências: tudo o que sai da central está na lista de tipos', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 300 do hotel com Carlos e Bia', 'sim');

  const items = await pendingOf(harness, ana);

  assert.ok(items.length > 0);
  items.forEach(({ group, id, status, type }) => {
    assert.ok(GROUPS.includes(group) && STATUSES.includes(status) && TYPES[group].includes(type), type);
    assert.ok(id.startsWith(`${type}:`));
  });
  assert.equal(new Set(items.map(({ id }) => id)).size, items.length);
});

// ─── NO WHATSAPP, POR PERÍODO ─────────────────────────────
test('período no WhatsApp: a resposta fica no que foi pedido e diz que há mais', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 300 do hotel com Carlos e Bia', 'sim', 'dividir 1000 da tv com Carlos em 5x no nubank', 'sim');
  await say(harness, carlos, 'aceitar todas', 'sim');

  const november = await say(harness, carlos, 'o que eu tenho a pagar em novembro?');

  assert.match(november, /O que você tem a pagar · novembro/);
  assert.match(november, /Tv \(2\/5\), R\$ 100,00/);
  assert.doesNotMatch(november, /Hotel/);
  assert.match(november, /Há mais fora desse período/);
  assert.match(await say(harness, carlos, 'o que eu tenho a pagar em agosto?'), /^Em agosto não há nada a pagar para os amigos/);
  assert.match(await say(harness, ana, 'quanto o Carlos me deve em dezembro?'), /O que Carlos te deve · dezembro[\s\S]*Tv \(3\/5\)/);
  assert.match(await say(harness, ana, 'pendências deste mês'), /você tem 3 pendências neste mês/);
  assert.match(await say(harness, ana, 'contas que dividi em agosto'), /^Em agosto você não dividiu nenhuma conta/);
});

test('período no WhatsApp: "quanto eu devo este mês" conta o que ficou para trás', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 1000 da tv com Carlos em 5x no nubank', 'sim');
  await say(harness, carlos, 'aceito');
  later(harness, 60);

  const reply = await say(harness, carlos, 'quanto eu devo esse mês?');

  assert.match(reply, /A pagar \(R\$ 200,00\)/);
  assert.match(reply, /Tv \(1\/5\)[\s\S]*venceu em 10\/10/);
  // Por um mês que ainda vem, o que está vencido é avisado e não some.
  assert.match(await say(harness, carlos, 'quanto eu devo em dezembro?'), /Fora desse período ainda há 2 cobranças vencidas/);
});

test('pagamentos no WhatsApp: "quanto o Carlos já me pagou?" só soma o que foi confirmado', async () => {
  const harness = createHarness();

  await say(harness, ana, 'dividir 200 do hotel com Carlos', 'sim');
  await say(harness, carlos, 'aceito', 'paguei 40 do hotel', 'sim');
  assert.match(await say(harness, ana, 'quanto o Carlos já me pagou?'), /ainda não te pagou nada por aqui\.\n⏳ Esperando confirmação: R\$ 40,00/);
  assert.match(await say(harness, ana, 'confirmo o pagamento do Carlos'), /Pagamento parcial registrado/);
  assert.match(await say(harness, ana, 'quanto o Carlos já me pagou?'), /Carlos já te pagou \*R\$ 40,00\*/);
  assert.match(await say(harness, ana, 'quanto o Carlos já me pagou em julho?'), /ainda não te pagou nada em julho/);
  assert.match(await say(harness, carlos, 'quanto eu já paguei pra Ana?'), /Você já pagou \*R\$ 40,00\* para Ana/);
  assert.match(await say(harness, ana, 'quem me pagou esse mês?'), /Carlos pagou R\$ 40,00 para você/);
  // Quem não é amigo não vira resposta: a frase é de outro assunto.
  assert.doesNotMatch(await say(harness, ana, 'quanto eu paguei pro mercado?'), /amigo "mercado"/);
});

test('pagamentos no WhatsApp: um valor recebido é de quem avisou, e na dúvida o bot pergunta', async () => {
  const scene = async () => {
    const harness = createHarness();

    await say(harness, ana, 'dividir 300 do hotel com Carlos e Bia', 'sim');
    await say(harness, carlos, 'aceito', 'paguei 40 do hotel', 'sim');

    return harness;
  };

  for (const text of ['recebi 40', 'recebi 40 reais', 'confirmar pagamento de 40', 'confirmar recebimento', 'confirmo que recebi 40 do Carlos']) {
    assert.match(await say(await scene(), ana, text), /Pagamento parcial registrado ✅ \*Hotel\* — de Carlos/, text);
  }

  // Logo depois do aviso do Carlos, "recebi 30" é uma resposta a ele. Mais tarde, pode ter sido a Bia.
  assert.match(await say(await scene(), ana, 'recebi 30 reais'), /de Carlos\n.*pago R\$ 30,00/);

  const reply = await say(await scene(), ana, 'oi', 'recebi 30 reais');

  assert.match(reply, /Qual delas\?[\s\S]*Carlos informou um pagamento de R\$ 40,00[\s\S]*Bia/);
  assert.match(await say(createHarness(), ana, 'confirmar pagamento'), /Não encontrei cobrança em aberto/);
});
