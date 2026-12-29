'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { ALL_FEATURES, baseSeed, createHarness, USERS } = require('./helpers/assistant-harness');

const { ana } = USERS;
const NOW = new Date('2026-12-22T14:30:00Z');
const PROFILE = { perfilFinanceiro: { diaRecebimento: 5, metaMensal: 200, rendaMensal: 3500 }, saldoInformado: { data: '2026-12-22', em: '2026-12-22T12:00:00.000Z', valor: 2000 } };

const start = (fields = PROFILE, now = NOW, features = { ...ALL_FEATURES, conversationalAi: false }) =>
  createHarness({ features, now, seed: baseSeed({ [ana.tag]: fields }) });
const expenses = (chat) => Object.values(chat.userValue(ana, 'gastos') || {}).flatMap((month) => Object.values(month || {})).filter(Boolean);
const bills = (chat) => Object.values(chat.userValue(ana, 'fixos') || {}).filter(Boolean).map(({ desc, dia, value }) => [desc, value, dia]);

test('a conta que ainda vai vencer vira conta do mês, e o dinheiro dela sai do saldo livre', async () => {
  const chat = start();

  assert.match(await chat.say(ana, 'quanto posso gastar?'), /R\$ 1\.800 livres/);
  assert.match(await chat.say(ana, 'aluguel 900 dia 28'), /é para 28\/12\. Ainda não é gasto, então não anotei\.\nQuer que eu cadastre para todo dia 28/);
  assert.match(await chat.say(ana, 'sim'), /Gasto fixo cadastrado/);
  assert.deepEqual(bills(chat), [['Aluguel', 900, 28]]);
  assert.match(await chat.say(ana, 'quanto posso gastar?'), /R\$ 900 livres[^]*Separei R\$ 900 para contas/);
  assert.match(await chat.say(ana, 'aluguel 900 dia 28'), /já está nas suas contas, todo dia 28[^]*R\$ 900 livres/);
  assert.match(await chat.say(ana, 'aluguel 950 dia 28'), /está nas suas contas com R\$ 900, todo dia 28\.\nQuer que eu mude para R\$ 950/);
  assert.match(await chat.say(ana, 'sim'), /Gasto fixo atualizado/);
  assert.deepEqual(bills(chat), [['Aluguel', 950, 28]]);
  assert.equal(expenses(chat).length, 0);
});

test('sem o dia, o bot pergunta quando vence, e não sugere juntar para o aluguel', async () => {
  const chat = start();

  assert.match(await chat.say(ana, 'aluguel 900 mês que vem'), /Que dia vence \*Aluguel\*, R\$ 900\?/);
  assert.match(await chat.say(ana, 'dia 10'), /Gasto fixo cadastrado/);
  assert.deepEqual(bills(chat), [['Aluguel', 900, 10]]);
  assert.match(await chat.say(ana, 'dentista 300 mês que vem'), /Que tal juntar antes\? \*Dentista\*: R\$ 300 até 31\/01\/2027\.\n/);
});

test('uma lista com o dia por vir não é anotada no mês passado', async () => {
  const chat = start();

  assert.match(await chat.say(ana, 'aluguel 900 e condomínio 400 dia 28'), /• \*Aluguel\*: R\$ 900, todo dia 28\n• \*Condomínio\*: R\$ 400, todo dia 28\nResponda \*SIM\*/);
  assert.match(await chat.say(ana, 'sim'), /2 contas cadastradas/);
  assert.deepEqual(bills(chat), [['Aluguel', 900, 28], ['Condomínio', 400, 28]]);
  assert.match(await chat.say(ana, 'uber 20, mercado 50 dia 28'), /Esse dia ainda não chegou, então não anotei nada\.\nSe já pagou, diga também o mês: \*dia 28\/11\*/);
  assert.match(await chat.say(ana, 'tv 1200 em 6x dia 28'), /não anotei\. Se já comprou, envie \*comprei tv 1200 em 6x\*/);
  assert.equal(expenses(chat).length, 0);
  await chat.say(ana, 'gastei 20 no uber e 50 no mercado dia 28');
  assert.deepEqual(expenses(chat).map(({ date }) => date), ['2026-11-28', '2026-11-28'], 'com o verbo no passado, é do mês passado');
});

test('no começo do mês, uma compra do fim do mês passado é anotada na hora', async () => {
  const chat = start({}, new Date('2026-12-02T14:30:00Z'));

  assert.match(await chat.say(ana, 'mercado 50 dia 30'), /✅ (?:Anot|Pronto, anot)[^]*30\/11\/2026/);
  assert.match(await chat.say(ana, 'uber 20, padaria 15 dia 29'), /Anotei 2 gastos[^]*29\/11/);
  assert.match(await chat.say(ana, 'aluguel 900 dia 30'), /é para 30\/12\. Ainda não é gasto/, 'uma conta de todo mês ainda vai vencer');
  assert.equal(expenses(chat).length, 3);
});

test('com o ano escrito, um dia que ainda não chegou também não vira gasto', async () => {
  for (const text of ['boleto 300 dia 10/01/2027', 'boleto 300 dia 10/01/27', 'boleto 300 dia 10 de janeiro de 2027', 'passagem 800 dia 10/03/2027', 'mercado 50 dia 28/12/2026']) {
    const chat = start();

    assert.match(await chat.say(ana, text), /não anotei/, text);
    assert.equal(expenses(chat).length, 0, text);
  }

  const chat = start();

  // O que já foi pago é de hoje: o dia por vir é o vencimento.
  await chat.say(ana, 'paguei o boleto 300 dia 10/01/2027');
  await chat.say(ana, 'mercado 50 dia 10/12/2026');
  assert.deepEqual(expenses(chat).map(({ date, desc, value }) => [desc, value, date]), [['boleto', 300, '2026-12-22'], ['mercado', 50, '2026-12-10']]);
});

test('um comando com o dia por vir continua sendo o mesmo comando', async () => {
  const chat = start({});

  assert.match(await chat.say(ana, 'gasto fixo aluguel 900 dia 28'), /Gasto fixo cadastrado/);
  await chat.say(ana, 'me lembra de pagar a água 80 dia 30');
  assert.match(await chat.say(ana, 'sim'), /Gasto fixo cadastrado/);
  assert.equal(bills(chat).length, 2);

  const reply = await chat.say(ana, 'adicionar cartão Nubank 5502 0912 3456 7890 cvv 123 vence dia 28');

  assert.match(reply, /Não guardo número do cartão/);
  assert.doesNotMatch(reply, /5502|7890/);
  assert.match(await chat.say(ana, 'fatura 1200 para o dia 10'), /Fatura: \*R\$ 1\.200\*, para pagar em 10\/01/);
  assert.match(await chat.say(ana, '3000 todo dia 5'), /é o seu salário ou uma conta\?/);
  assert.equal(expenses(chat).length, 0);
});

test('uma frase longa que só parece gasto é confirmada antes', async () => {
  const chat = start({}, NOW, {});

  assert.match(await chat.say(ana, 'troquei de firma, agora são 5200'), /Não tenho certeza se isso é um gasto\. Anoto \*troquei de firma, agora são\*, R\$ 5\.200\?/);
  assert.match(await chat.say(ana, 'não'), /não anotei nada/);
  assert.equal(expenses(chat).length, 0);
  await chat.say(ana, 'o conserto que eu fiz no carro ontem, 380');
  assert.match(await chat.say(ana, 'sim'), /✅ (?:Anot|Pronto, anot)/);
  await chat.say(ana, 'presente de aniversário da minha mãe 120');
  assert.deepEqual(expenses(chat).map(({ date, value }) => [date, value]), [['2026-12-21', 380], ['2026-12-22', 120]]);
});

test('"lembra do que eu falei?" é conversa; só vira lembrete quando fala de conta, de pagar ou de um dia', async () => {
  const chat = start();

  for (const text of ['lembra do que eu falei?', 'você lembra o que eu te pedi ontem?', 'lembra de mim?']) {
    assert.doesNotMatch(await chat.say(ana, text), /lembrete|gasto fixo/i, text);
  }

  for (const text of ['me lembra de pagar a luz dia 10', 'lembra da luz', 'me lembra do boleto']) {
    assert.match(await chat.say(ana, text), /^Ainda não mando lembrete no dia do vencimento\./, text);
    await chat.say(ana, 'cancelar');
  }
});
