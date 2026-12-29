'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { baseSeed, createHarness, USERS } = require('./helpers/assistant-harness');

const { ana, carlos } = USERS;
const now = new Date('2026-12-14T14:30:00Z');

const expense = (date, desc, value, fields = {}) => ({ cat: 'Outros', createdAt: `${date}T12:00:00.000Z`, date, desc, value, ...fields });
// Um mês completo: cinco compras iguais, a partir do dia 2.
const month = (prefix, value) => Object.fromEntries([2, 8, 14, 20, 26].map((day) =>
  [`d${day}`, expense(`${prefix}-${String(day).padStart(2, '0')}`, 'Mercado', value, { cat: 'Alimentação' })]));
const start = (fields) => createHarness({ now, seed: baseSeed({ [ana.tag]: fields, [carlos.tag]: { perfilFinanceiro: { rendaMensal: 2000 } } }) });
const history = { '2026_8': month('2026-09', 300), '2026_9': month('2026-10', 280), '2026_10': month('2026-11', 320) };

test('o mês de agora usa o saldo livre, e os outros descontam gastos de sempre, parcelas e meta', async () => {
  const { firebase, say } = start({
    fixos: { aluguel: { cat: 'Moradia', desc: 'Aluguel', dia: 3, value: 600 } },
    gastos: {
      ...history,
      '2026_11': { a: expense('2026-12-03', 'Aluguel', 600), c: expense('2026-12-10', 'Celular (1/2x)', 400, { parcelaId: 'c' }) },
      '2027_0': { c: expense('2027-01-10', 'Celular (2/2x)', 400, { parcelaId: 'c' }) },
    },
    perfilFinanceiro: { diaRecebimento: 5, metaMensal: 200, rendaMensal: 3500 },
    saldoInformado: { data: '2026-12-14', em: '2026-12-14T12:00:00.000Z', valor: 1200 },
  });

  // Livre até o dia 5: 1200 - aluguel do dia 3 (600) - meta (200) = 400.
  assert.match(await say(ana, 'quanto posso gastar?'), /R\$ 400 livres\* até o dia 5/);

  const reply = await say(ana, 'posso comprar um celular de 1000 em 3x?');

  assert.match(reply, /Dezembro\/2026: \+R\$ 333,34 · sobram R\$ 66 até o dia 5/);
  assert.match(reply, /Janeiro\/2027: \+R\$ 333,33 · sobram R\$ 466/, '3500 - 1500 - 600 - 400 - 200 - 333,33');
  assert.match(reply, /Fevereiro\/2027: \+R\$ 333,33 · sobram R\$ 866/);
  assert.match(reply, /seus gastos de sempre \(R\$ 2\.100 por mês, sem parcelas\), as parcelas que já existem e R\$ 200 para a sua meta/);
  assert.match(reply, /^⚠️ \*Cabe, mas aperta agora\.\* 3x de R\$ 333,33\.\nFicam R\$ 3 por dia até o dia 5/);
  assert.equal(firebase.sets.length + firebase.updates.length + firebase.pushes.length, 0, 'simular não grava nada');
});

test('a resposta começa dizendo se cabe', async () => {
  const profile = { diaRecebimento: 5, metaMensal: 200, rendaMensal: 3500 };
  const seed = (fields) => ({
    gastos: history, perfilFinanceiro: profile, saldoInformado: { data: '2026-12-14', em: '2026-12-14T12:00:00.000Z', valor: 2000 }, ...fields,
  });
  const ask = async (text, fields) => await start(seed(fields)).say(ana, text);

  assert.match(await ask('posso comprar tv 3000 em 10x?'), /^✅ \*Cabe\.\* 10x de R\$ 300\.\n[\s\S]*Janeiro a setembro\/2027: \+R\$ 300 · sobram R\$ 1\.500/);
  assert.match(await ask('posso comprar moto 34000 em 20x?', { perfilFinanceiro: { ...profile, vencimentoCartao: 12 } }), /^⚠️ \*Cabe, mas fica justo\.\*[\s\S]*Por mês, ainda sobram R\$ 100\./);
  assert.match(await ask('posso comprar moto 38000 em 20x mês que vem'), /tira da sua meta\.\*[\s\S]*Em janeiro\/2027 faltariam R\$ 100 para guardar os R\$ 200/);
  assert.match(await ask('posso comprar carro 50000 em 20x?'), /^🚫 \*Não cabe\.\*[\s\S]*faltariam R\$ 500 para pagar tudo/);
  assert.match(await ask('posso comprar tv 3000 em 10x?', { perfilFinanceiro: { ...profile, orcamentoMensal: 1700 } }), /Passa do seu orçamento[\s\S]*R\$ 100 acima dos R\$ 1\.700/);
});

test('quando só o dinheiro de agora não dá, mostra a partir de quando cabe', async () => {
  const { say } = start({
    gastos: history, perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 3500 },
    saldoInformado: { data: '2026-12-14', em: '2026-12-14T12:00:00.000Z', valor: 100 },
  });
  const reply = await say(ana, 'simular compra 1200 em 4x ou à vista 1000');

  assert.match(reply, /Neste mês faltariam R\$ 200 para pagar tudo\.\nSe a primeira parcela vencer depois do dia 5, cabe\./);
  assert.match(reply, /À vista hoje: R\$ 1\.000 · R\$ 200 a menos no total · faltam R\$ 900 para pagar tudo/);
});

test('com o vencimento do cartão, a primeira parcela entra no mês da fatura', async () => {
  const { say } = start({
    gastos: history, perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 3500, vencimentoCartao: 12 },
    saldoInformado: { data: '2026-12-14', em: '2026-12-14T12:00:00.000Z', valor: 100 },
  });
  const reply = await say(ana, 'posso comprar tv 1200 em 4x?');

  assert.match(reply, /^✅ \*Cabe\.\*/);
  assert.match(reply, /Janeiro a abril\/2027: \+R\$ 300 · sobram R\$ 1\.700/);
  assert.match(reply, /a primeira parcela vem na fatura de 12\/01/);
  assert.doesNotMatch(reply, /Dezembro/);
});

test('sem histórico, responde com o que sabe e pede quanto a pessoa costuma gastar', async () => {
  const { say } = start({ despesasAnuais: { i: { dia: 10, mes: 2, nome: 'IPVA', valor: 1200 } }, perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 3000 } });
  const reply = await say(ana, 'simular compra 600 em 2x mês que vem');

  assert.match(reply, /^🤔 \*Depende dos seus gastos do dia a dia\*, que ainda não conheço\. 2x de R\$ 300/);
  assert.match(reply, /Janeiro a fevereiro\/2027: \+R\$ 300 · sobram R\$ 2\.300/, 'separa R$ 400 por mês do IPVA');
  assert.match(reply, /\*simular compra 600 em 2x gastos 1800\*/);
  assert.match(await say(ana, 'simular compra 600 em 2x mês que vem gastos 2500 guardando 100'), /⚠️ \*Cabe nas contas, mas tira da sua meta|🚫 \*Não cabe/);
  assert.match(await say(carlos, 'simular compra 600 em 2x'), /Depende dos seus gastos/, 'os dados da Ana não entram na conta do Carlos');
});

test('pede a renda ou o formato correto e bloqueia a consulta de quem saiu da conta', async () => {
  const { say, sessions } = createHarness({ now });

  assert.match(await say(ana, 'simular compra 0,02 em 3x'), /pelo menos R\$ 0,01/);
  assert.match(await say(ana, 'simular compra 50 em 99x'), /1 a 72 parcelas/);
  assert.match(await say(ana, 'simular compra 600 em 2x gastos 0'), /Cadastre sua renda líquida/);
  // Perder a sessão não tira ninguém da conta (ela é o número). Sair, sim.
  delete sessions[ana.phone];
  assert.match(await say(ana, 'simular compra 600 em 2x gastos 0'), /Cadastre sua renda líquida/);
  await say(ana, 'sair da conta');
  assert.equal(await say(ana, 'simular compra 600 em 2x gastos 0'), 'Você saiu da sua conta. Para voltar, é só mandar *entrar* 🙂');
});
