'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

const { ana } = USERS;
const now = new Date('2026-12-22T15:00:00.000Z');

const start = (fields) => createHarness({
  now,
  seed: baseSeed({
    [ana.tag]: {
      fixos: { aluguel: { cat: 'Moradia', desc: 'Aluguel', dia: 28, value: 900 } },
      gastos: { '2026_11': { m: { cat: 'Alimentação', createdAt: '2026-12-10T12:00:00.000Z', date: '2026-12-10', desc: 'Mercado', value: 200 } } },
      perfilFinanceiro: { diaRecebimento: 5, metaMensal: 400, rendaMensal: 3500 },
      saldoInformado: { data: '2026-12-22', em: '2026-12-22T12:00:00.000Z', valor: 1700 },
      ...fields,
    },
  }),
});

const free = (text) => (text.match(/ainda tem \*(R\$ [\d.]+) livres\* até o dia 5/) || [])[1];

test('toda resposta que fala do que sobra usa o mesmo saldo livre', async () => {
  const { say } = start();

  for (const text of ['quanto posso gastar?', 'minha meta', 'plano da semana', 'como estou financeiramente?', 'meu saldo é 1700']) {
    assert.equal(free(await say(ana, text)), 'R$ 400', text);
  }

  assert.match(await say(ana, 'plano da semana'), /R\$ 28,57 por dia/);

  const bought = await say(ana, 'parcelei 300 fone em 3x');

  assert.match(bought, /3x de R\$ 100,00/);
  assert.equal(free(bought), 'R$ 300');
  assert.doesNotMatch(bought, /ainda cabem/);
  assert.equal(free(await say(ana, 'quanto posso gastar?')), 'R$ 300');
  assert.equal(free(await say(ana, 'minha meta')), 'R$ 300');
});

test('minha meta mostra o que já foi guardado e o que falta, sem projeção que ignora as contas', async () => {
  const { say } = start();

  await say(ana, 'guardei 150');

  const partly = await say(ana, 'minha meta');

  assert.match(partly, /Você já guardou R\$ 150,00 e faltam R\$ 250,00\./);
  assert.match(partly, /Separei R\$ 900 para contas e R\$ 250 para a sua meta\./);
  assert.doesNotMatch(partly, /projetada|prevista/);

  await say(ana, 'guardei 250');
  assert.match(await say(ana, 'minha meta'), /Você já guardou R\$ 400,00\. Meta batida! 🎉/);
});

test('quando falta para a meta, o plano, o relatório e o Econômico dizem o mesmo valor', async () => {
  const { say } = start({
    preferencias: { personalidade: { id: 'economico' } },
    saldoInformado: { data: '2026-12-22', em: '2026-12-22T12:00:00.000Z', valor: 1050 },
  });

  assert.match(await say(ana, 'minha meta'), /contas estão cobertas até o dia 5, mas faltam \*R\$ 250\*/);
  assert.match(await say(ana, 'relatório da semana'), /Recuperar a meta do mês: faltam R\$ 250,00/);

  const plan = await say(ana, 'plano da semana');

  assert.match(plan, /faltam \*R\$ 250\* para guardar o que você planejou/);
  assert.match(plan, /1\. Deixe para depois do salário tudo o que puder esperar\./);
  assert.match(await say(ana, 'gastei 30 no mercado'), /Impacto na meta: faltam R\$ 280,00 para guardar os R\$ 400,00/);
});

test('saldo, extras e quanto guardar na mesma frase usam a mesma conta, com a fatura do cartão', async () => {
  const { say, userValue } = start({
    gastos: { '2026_11': { t: { cat: 'Roupas', conta: 'cartao', createdAt: '2026-12-10T12:00:00.000Z', date: '2026-12-10', desc: 'Tênis', value: 120 } } },
    perfilFinanceiro: { diaRecebimento: 5, metaMensal: 400, rendaMensal: 3500, vencimentoCartao: 28 },
  });
  const answer = await say(ana, 'quanto posso gastar saldo 1500 extras 100 guardando 200');

  assert.equal(free(answer), 'R$ 180');
  assert.match(answer, /Separei R\$ 1\.120 para contas, fatura do cartão e gastos extras e R\$ 200 para a sua meta/);
  assert.match(answer, /• Gastos extras · R\$ 100,00/);
  assert.equal(userValue(ana, 'saldoInformado/valor'), 1500);
});
