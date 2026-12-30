'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { readForeign } = require('../src/bot/foreign-amount');
const { USERS } = require('./helpers/assistant-harness');
const { chatWith } = require('./helpers/finance-chat');

const { ana } = USERS;
const parcels = (chat) => chat.spent().map((item) => item.replace(/ \S+$/, ''));

test('dois gastos sem vírgula: o bot anota os claros e pergunta quando pode ser um só', async () => {
  const clear = chatWith();

  assert.match(await clear.say('mercado 50 uber 20'), /Anotei 2 gastos[^]*Total: R\$ 70,00/);
  assert.deepEqual(clear.spent(), ['mercado 50 Alimentação', 'uber 20 Transporte']);

  const question = /São 2 gastos ou um só\?[^]*\*1\* - \*almoço\* R\$ 35,00 e \*presente\* R\$ 12,00[^]*\*2\* - Um só: \*almoço 35 presente\*, R\$ 12,00/;

  for (const [answer, expected] of [
    ['1', ['almoço 35', 'presente 12']],
    ['são dois', ['almoço 35', 'presente 12']],
    ['2', ['almoço 35 presente 12']],
    ['é um só', ['almoço 35 presente 12']],
    ['não', []],
  ]) {
    const chat = chatWith();

    assert.match(await chat.say('almoço 35 presente 12'), question);
    assert.deepEqual(chat.spent(), [], 'nada é anotado antes da resposta');
    await chat.say(answer);
    assert.deepEqual(parcels(chat), expected, answer);
  }
});

test('a data vale para os dois gastos escolhidos na pergunta', async () => {
  const chat = chatWith();

  assert.match(await chat.talk('ontem almoço 35 presente 12', '1'), /almoço · R\$ 35,00 · Alimentação · 19\/10[^]*presente · R\$ 12,00 · Outros · 19\/10/);
});

test('"seguro 12x 150" pergunta se é a parcela ou o total; com "de", não precisa', async () => {
  for (const [answer, count, value] of [['1', 12, 150], ['cada parcela', 12, 150], ['2', 12, 12.5], ['é o total', 12, 12.5]]) {
    const chat = chatWith();

    assert.match(await chat.say('seguro 12x R$ 150'), /\*seguro\*: R\$ 150,00 é cada parcela ou o total\?[^]*12x de R\$ 150,00 \(R\$ 1\.800,00 no total\)[^]*R\$ 150,00 em 12x/);
    assert.deepEqual(chat.spent(), []);
    await chat.say(answer);
    assert.equal(chat.spent().length, count, answer);
    assert.match(chat.spent()[0], new RegExp(`^seguro \\(1/12x\\) ${value} `), answer);
  }

  const chat = chatWith();

  assert.match(await chat.say('seguro 12x de 150'), /parcelado![^]*Total: R\$ 1\.800,00/);
});

test('"2 livros de 40" pergunta se é o preço de cada um ou o total', async () => {
  for (const [answer, value] of [['1', 80], ['cada um', 80], ['2', 40], ['é o total', 40]]) {
    const chat = chatWith();

    assert.match(await chat.say('comprei 2 livros de 40 reais'), /\*2 livros\*: R\$ 40,00 é o preço de cada ou o total\?[^]*De cada: R\$ 80,00 no total[^]*O total: R\$ 40,00/);
    assert.deepEqual(chat.spent(), [], 'nada é anotado antes da resposta');
    await chat.say(answer);
    assert.match(chat.spent().join('; '), new RegExp(`^2 livros ${value} \\S+$`), answer);
  }
});

test('entrada e parcelas na mesma frase: o bot mostra como anotar cada uma', async () => {
  for (const text of ['moto 1000 de entrada e 10x de 300', 'comprei uma moto, 1.000 de entrada e 10x de R$ 300', 'moto com entrada de R$ 1.000 mais 10x de 300']) {
    const chat = chatWith();

    assert.match(await chat.say(text), /\*moto entrada 1000\*\n\*moto em 10x de 300\*/, text);
    assert.deepEqual(chat.spent(), [], text);
    await chat.talk('moto entrada 1000', 'moto em 10x de 300');
    assert.deepEqual(parcels(chat).slice(0, 2), ['moto entrada 1000', 'moto (1/10x) 300'], text);
  }
});

test('valor em outra moeda nunca é anotado como se fosse real', async () => {
  const chat = chatWith();

  for (const [text, name] of [['gastei US$ 50 no steam', 'steam'], ['steam 20 euros', 'steam'], ['steam € 20', 'steam'], ['30 pesos no almoço', 'almoço'], ['comprei 100 dólares', '100 dólares']]) {
    assert.match(await chat.say(text), new RegExp(`^Só anoto em reais\\. Quanto deu \\*${name}\\* em reais\\?`), text);
  }

  assert.deepEqual(chat.spent(), []);
  assert.match(await chat.talk('ontem steam 20 dólares', 'deu 110 reais'), /✅ [^*\n]*\*steam\*[^]*R\$ 110,00[^]*19\/10\/2026/);
  assert.deepEqual(chat.spent(), ['steam 110 Lazer']);

  for (const text of ['recebi 500 dólares', 'guardei 100 dólares', 'meu salário é 3000 dólares', 'limite mercado 100 euros', 'gastei 50 dólares']) {
    assert.match(await chat.say(text), /^Só faço contas em reais/, text);
  }

  assert.match(await chat.say('quanto é 100 dólares?'), /não acompanho a cotação/);
  assert.equal(chat.userValue(ana, 'perfilFinanceiro/rendaMensal'), 4000);
  assert.deepEqual([chat.list('economias'), chat.list('alertas'), chat.spent()], [[], [], ['steam 110 Lazer']]);
});

test('com o valor em reais na frase, a outra moeda é só o nome', async () => {
  const chat = chatWith();

  await chat.say('comprei 100 dólares por 560');
  assert.deepEqual(parcels(chat), ['100 dólares 560']);
  assert.equal(readForeign('halter 5 libras 60'), null);
  assert.equal(readForeign('curso de libras 200'), null);
  assert.equal(readForeign('comprei 2 pesos'), null);
  assert.deepEqual(readForeign('viagem 2 mil dólares em 10x'), { amounts: ['2 mil dólares'], rest: 'viagem em 10x' });
});

test('dois pedidos na mesma mensagem são atendidos, um de cada vez', async () => {
  const chat = chatWith({ saldoInformado: { data: '2026-10-19', em: '2026-10-19T11:00:00.000Z', valor: 3000 } });
  const reply = await chat.say('guardei 100 e gastei 50 no mercado');

  assert.match(reply, /^➡️ \*gastei 50 no mercado\*\n✅ [^*\n]*\*mercado\*[^]*\n\n➡️ \*guardei 100\*\nAnotado ✅ Você guardou \*R\$ 100\*/);
  assert.deepEqual(chat.spent(), ['mercado 50 Alimentação']);
  assert.deepEqual(chat.list('economias').map(({ valor }) => valor), [100]);
  assert.equal(await chat.free(), '2.850');

  assert.match(await chat.say('desfazer'), /mercado[^]*guardado, R\$ 100/);
  assert.deepEqual([chat.spent(), chat.list('economias')], [[], []]);
});

test('a mesma mensagem entregue duas vezes não repete nenhum dos pedidos', async () => {
  const chat = chatWith({ saldoInformado: null });
  const twice = () => chat.sayAs(ana, 'guardei 100 na reserva, guardei 50 na viagem e gastei 30 no uber', { messageId: 'wamid.dois-pedidos' });

  await twice();
  await twice();
  assert.deepEqual(chat.spent(), ['uber 30 Transporte']);
  assert.deepEqual(chat.list('economias').map(({ valor }) => valor), [100, 50]);
});

test('uma parte sem verbo segue a anterior, e os gastos viram uma lista só', async () => {
  const chat = chatWith({ saldoInformado: null });

  assert.match(await chat.say('guardei 100 na reserva e 50 na viagem'), /➡️ \*guardei 100 na reserva\*[^]*➡️ \*guardei 50 na viagem\*/);
  assert.deepEqual(chat.list('economias').map(({ valor }) => valor), [100, 50]);
  assert.match(await chat.say('ontem recebi 500, paguei 90 de luz e 80 de água'), /➡️ \*ontem paguei 90 de luz, ontem 80 de água\*\n✅ Anotei 2 gastos[^]*19\/10[^]*19\/10[^]*➡️ \*ontem recebi 500\*\n💵/);
  assert.deepEqual(chat.spent(), ['luz 90 Moradia', 'água 80 Moradia']);
});

test('se um dos pedidos abre uma pergunta, o outro espera a resposta', async () => {
  const chat = chatWith();
  const reply = await chat.say('separei 300 para o boleto e 200 para o dentista');

  assert.match(reply, /Para que dia é \*Boleto\*, R\$ 300\?[^]*Depois de responder, mande também:\n\*separei 200 para o dentista\*$/);
  assert.match(await chat.say('28'), /Separei \*R\$ 300\* para \*Boleto\*, até 28\/10/);
  assert.match(await chat.say('separei 200 para o dentista'), /Para que dia é \*Dentista\*, R\$ 200\?/);
  assert.deepEqual(chat.spent(), []);
});

test('troco e desconto são do mesmo gasto, e pedidos demais não são misturados', async () => {
  const chat = chatWith();

  await chat.say('paguei 60 e recebi 10 de troco no mercado');
  assert.deepEqual([chat.spent(), chat.list('economias')], [[], []]);
  assert.match(await chat.say('guardei 10, recebi 20, gastei 30 no uber, investi 40, transferi 50 para a poupança e recebi 60'), /^Mande até 5 pedidos por mensagem/);
  assert.deepEqual([chat.spent(), chat.list('economias')], [[], []]);
});
