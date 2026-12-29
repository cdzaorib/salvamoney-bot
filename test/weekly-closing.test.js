'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isWeeklyClosingCommand } = require('../src/bot/weekly-closing-service');
const { createWeeklyReportScheduler } = require('../src/bot/weekly-report-scheduler');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');
const { BANK, CARD, connectedEnv, fakePluggy, fromBank, onCard } = require('./helpers/fake-pluggy');

const { ana, bia } = USERS;
// Domingo, 20h05 em São Paulo.
const SUNDAY = new Date('2026-12-20T23:05:00.000Z');
const session = { group: 'SALVAMONEY', tag: ana.tag, user: ana.tag };

const spent = (date, desc, value, cat = 'Outros', fields = {}) => ({
  cat, createdAt: `${date}T12:00:00.000Z`, date, desc, origem: 'texto', value, ...fields,
});

// O banco de mentira guarda `null` no lugar do que foi apagado.
const expensesOf = (userValue) => Object.values(userValue(ana, 'gastos/2026_11')).filter(Boolean);

function closingSeed({ duplicated = true, extra = {} } = {}) {
  return baseSeed({
    [ana.tag]: {
      fixos: { a: { cat: 'Moradia', desc: 'Internet', dia: 28, value: 280 } },
      gastos: {
        '2026_11': {
          a: spent('2026-12-08', 'Mercado', 200, 'Alimentação'),
          b: spent('2026-12-18', 'Mercado', 120, 'Alimentação'),
          ...(duplicated ? { c: spent('2026-12-18', 'Mercado', 120, 'Alimentação') } : {}),
          d: spent('2026-12-19', 'Uber', 60, 'Transporte'),
        },
      },
      perfilFinanceiro: { diaRecebimento: 5 },
      preferencias: { relatorioSemanal: { ativo: true, diaSemana: 0, hora: 20, minuto: 0, timezone: 'America/Sao_Paulo' } },
      saldoInformado: { data: '2026-12-20', em: '2026-12-20T20:00:00.000Z', valor: 900 },
      ...extra,
    },
  });
}

function schedulerFor({ clock, firebase, sent, service }) {
  return createWeeklyReportScheduler({
    db: {}, firebaseOps: firebase.ops, logger: { error() {}, warn() {} },
    notificationSender: async (phone, message) => {
      sent.push({ message, phone });
      return true;
    },
    now: () => clock.now, weeklyReportService: { gerarRelatorioSemanal: service.gerarFechamentoSemanal },
  });
}

test('comando do fechamento aceita os nomes que as pessoas usam', () => {
  ['fechamento semanal', 'Fechamento da semana', 'meu fechamento', 'fechamento financeiro', 'quero ver o fechamento']
    .forEach((text) => assert.equal(isWeeklyClosingCommand(text), true, text));
  ['relatório da semana', 'minha fatura nubank fechou hoje', 'ativar fechamento semanal', 'fechamento do cartão dia 5']
    .forEach((text) => assert.equal(isWeeklyClosingCommand(text), false, text));
});

test('fechamento junta o livre, as contas, a semana e as duplicatas em uma mensagem', async () => {
  const { say, sessions, userValue } = createHarness({ now: SUNDAY, seed: closingSeed() });
  const reply = await say(ana, 'fechamento semanal');

  assert.match(reply, /^📊 \*Fechamento da semana\* · 14\/12 a 20\/12\n\nVocê ainda tem \*R\$ 620 livres\* até o dia 5\.\nSeparei R\$ 280 para contas\./);
  assert.match(reply, /28\/12 · Internet · R\$ 280,00/);
  assert.match(reply, /Gastos da semana: \*R\$ 300,00\*, 50% a mais que na semana anterior\.\nPesou mais: Alimentação, com R\$ 240,00/);
  assert.match(reply, /Há uma compra com possível duplicidade\. Quer revisar\? Responda \*SIM\*\.$/);
  assert.doesNotMatch(reply, /ativar fechamento semanal/, 'quem já recebe não precisa do convite');
  assert.equal(sessions[ana.phone].pendingAction.acao, 'fechamento');

  assert.match(await say(ana, 'sim'), /1 de 1.*Esse gasto está duas vezes\?/);
  await say(ana, '1');
  assert.equal(expensesOf(userValue).length, 3);
  assert.doesNotMatch(await say(ana, 'fechamento semanal'), /duplicidade/);
});

test('a pergunta do fechamento vale por dois dias e não atrapalha outras mensagens', async () => {
  const { clock, say, sessions } = createHarness({ now: SUNDAY, seed: closingSeed() });

  await say(ana, 'fechamento semanal');
  clock.now = new Date('2026-12-21T15:00:00.000Z');
  assert.match(await say(ana, 'gastei 12 no café'), /✅ (?:Anot|Pronto, anot)/);
  assert.match(await say(ana, 'não'), /Quando quiser, envie \*revisar\*/);
  assert.equal(sessions[ana.phone].pendingAction, undefined);

  await say(ana, 'fechamento semanal');
  clock.now = new Date('2026-12-24T15:00:00.000Z');
  assert.doesNotMatch(String(await say(ana, 'sim')), /1 de 1/);
});

test('o envio automático manda o fechamento uma vez e aceita o SIM depois', async () => {
  const harness = createHarness({ now: SUNDAY, seed: closingSeed() });
  const sent = [];
  const scheduler = schedulerFor({ ...harness, sent });

  assert.deepEqual(await scheduler.runOnce(), { failed: 0, sent: 1 });
  assert.deepEqual(await scheduler.runOnce(), { failed: 0, sent: 0 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].phone, ana.phone);
  assert.match(sent[0].message, /R\$ 620 livres[\s\S]*Responda \*SIM\*/);

  harness.clock.now = new Date('2026-12-21T15:00:00.000Z');
  assert.match(await harness.say(ana, 'sim'), /Esse gasto está duas vezes/);
});

test('o envio automático não toma o lugar de outra conversa nem mexe na sessão de outra conta', async () => {
  const busy = createHarness({ now: SUNDAY, seed: closingSeed() });

  busy.sessions[ana.phone].pendingAction = { expiresAt: '2026-12-20T23:10:00.000Z', id: 'x', tipo: 'split' };
  const message = await busy.service.gerarFechamentoSemanal(session, 'relatório da semana', { phone: ana.phone });

  assert.match(message, /Para revisar, envie \*revisar\*\.$/);
  assert.equal(busy.sessions[ana.phone].pendingAction.tipo, 'split');

  const swapped = createHarness({ now: SUNDAY, seed: closingSeed() });

  swapped.sessions[ana.phone] = { group: 'SALVAMONEY', tag: bia.tag, user: bia.tag };
  assert.match(await swapped.service.gerarFechamentoSemanal(session, 'relatório da semana', { phone: ana.phone }), /envie \*revisar\*/);
  assert.deepEqual(swapped.sessions[ana.phone], { group: 'SALVAMONEY', tag: bia.tag, user: bia.tag });
});

test('sem dados para o fechamento o envio automático segue com o relatório de sempre', async () => {
  const { service } = createHarness({ now: SUNDAY, seed: baseSeed() });

  assert.match(await service.gerarFechamentoSemanal(session, 'relatório da semana', { phone: ana.phone }), /^📊 \*Resumo da semana\*\nNenhum gasto registrado nos últimos 7 dias\./);
});

test('com o banco conectado o fechamento considera o que ainda não foi lançado, sem lançar sozinho', async () => {
  const world = {
    accounts: [CARD, { ...BANK, balance: 1000 }],
    bills: [{
      accountId: 'card', billClosingDate: '2026-12-15T00:00:00.000Z', dueDate: '2026-12-26T00:00:00.000Z', id: 'b', payments: [], totalAmount: 300,
    }],
    pages: [[
      fromBank('s', 'Salario Empresa X', 3000, '2026-12-05'), onCard('c1', 'Supermercado Bom', 90, '2026-12-17'),
      onCard('c2', 'Uber Trip', 30, '2026-12-19'),
    ]],
  };
  const { say, userValue } = createHarness({
    env: connectedEnv(ana), fetchImpl: fakePluggy(world).fetchImpl, now: SUNDAY,
    seed: closingSeed({ duplicated: false, extra: { gastos: { '2026_11': { d: spent('2026-12-19', 'uber', 30, 'Transporte') } }, saldoInformado: null } }),
  });
  const reply = await say(ana, 'fechamento semanal');

  assert.match(reply, /R\$ 420 livres\* até o dia 5\.\nSeparei R\$ 580 para contas e fatura do cartão/);
  assert.match(reply, /Gastos da semana: \*R\$ 120,00\*/, 'a compra anotada e a do banco são a mesma');
  assert.match(reply, /Já considerei uma compra do banco que você não lançou \(R\$ 90,00\)/);
  assert.equal(expensesOf(userValue).length, 1);

  await say(ana, 'ativar conciliação automática');
  assert.match(await say(ana, 'fechamento semanal'), /Lancei uma compra do banco \(R\$ 90,00\)/);
  assert.equal(expensesOf(userValue).length, 2);
});

test('banco fora do ar não derruba o fechamento', async () => {
  const world = { fail: () => true };
  const { say } = createHarness({
    env: connectedEnv(ana), fetchImpl: fakePluggy(world).fetchImpl, now: SUNDAY, seed: closingSeed({ duplicated: false }),
  });

  assert.match(await say(ana, 'fechamento semanal'), /R\$ 620 livres[\s\S]*Não consegui falar com o banco agora/);
});

test('preferências aceitam o nome fechamento', async () => {
  const { say, userValue } = createHarness({ now: SUNDAY, seed: baseSeed() });

  assert.equal(await say(ana, 'ativar fechamento semanal'), 'Fechamento semanal ativado ✅ Vou te enviar todo domingo às 20h.');
  assert.match(await say(ana, 'configurar fechamento semanal sexta 19h'), /Fechamento semanal configurado ✅ Vou te enviar toda sexta-feira às 19:00/);
  assert.equal(userValue(ana, 'preferencias/relatorioSemanal/diaSemana'), 5);
  assert.equal(await say(ana, 'desativar fechamento semanal'), 'Fechamento semanal desativado.');
});
