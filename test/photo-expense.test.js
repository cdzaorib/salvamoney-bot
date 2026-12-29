'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { USERS } = require('./helpers/assistant-harness');
const { chatWith } = require('./helpers/finance-chat');

const { ana } = USERS;
const RECEIPT = { cat: 'Alimentação', data: '2026-10-20', desc: 'Mercado Extra', encontrou_gasto: true, valor: 45.9 };

// Manda uma foto em 20/10/2026. `reading` é o que o leitor de imagens respondeu.
async function sendPhoto(reading = {}) {
  const asked = [];
  const chat = chatWith({}, {
    groq: {
      analisarImagem: async (...args) => {
        asked.push(args);

        return JSON.stringify({ ...RECEIPT, ...reading });
      },
    },
  });
  const media = { base64: 'QUJD', mimeType: 'image/jpeg', type: 'image' };
  const reply = String(await chat.service.processarMensagem(ana.phone, '', media, { messageId: 'foto-1' }));
  const saved = Object.entries(chat.userValue(ana, 'gastos') || {})
    .flatMap(([month, items]) => Object.values(items || {}).map(({ date, value }) => [month, date, value]));

  return { asked, chat, reply, saved };
}

test('a compra da foto fica no dia que aparece nela', async () => {
  const { asked, reply, saved } = await sendPhoto();

  assert.deepEqual(saved, [['2026_9', '2026-10-20', 45.9]]);
  assert.doesNotMatch(reply, /Data:/);
  assert.deepEqual(asked, [['QUJD', 'image/jpeg', '2026-10-20']]);

  for (const data of ['2026-09-30', '30/09/2026', '2026-09-30T14:32:00']) {
    const old = await sendPhoto({ data });

    assert.deepEqual(old.saved, [['2026_8', '2026-09-30', 45.9]], data);
    assert.match(old.reply, /Data: 30\/09\/2026/);
  }
});

test('um dia que não existe, que não chegou ou que a foto não mostra vira hoje', async () => {
  for (const data of [null, undefined, '', 'YYYY-MM-DD', '2026-02-30', '2026-13-01', '0000-00-00', '20/10', '2026-10-21', '2027-01-05', 20261020]) {
    const { saved } = await sendPhoto({ data });

    assert.deepEqual(saved, [['2026_9', '2026-10-20', 45.9]], String(data));
  }
});

test('o valor da foto pode vir como texto', async () => {
  for (const [valor, value] of [['45,90', 45.9], ['R$ 1.234,56', 1234.56], ['1.250', 1250], [1234.5, 1234.5]]) {
    assert.deepEqual((await sendPhoto({ valor })).saved, [['2026_9', '2026-10-20', value]], String(valor));
  }

  for (const valor of [undefined, null, 0, 'ilegível', -20]) {
    const { reply, saved } = await sendPhoto({ valor });

    assert.match(reply, /Qual foi o valor/);
    assert.deepEqual(saved, [], String(valor));
  }
});

test('dinheiro recebido, transferência própria e fatura do cartão não viram gasto pela foto', async () => {
  for (const desc of ['Pix recebido de João', 'Transferência recebida', 'Transferência entre contas', 'Pix entre minhas contas', 'TED mesma titularidade']) {
    const { chat, reply, saved } = await sendPhoto({ desc, valor: 1250 });

    assert.match(reply, /não anotei como gasto[^]*envie \*recebi 1250\*/, desc);
    assert.deepEqual(saved, [], desc);
    assert.match(await chat.say('recebi 1250'), /R\$ 1\.250/);
  }

  const bill = await sendPhoto({ desc: 'Fatura Nubank', valor: 800 });

  assert.match(bill.reply, /Você já anota aqui as compras desse cartão\?/);
  assert.deepEqual(bill.saved, []);
});
