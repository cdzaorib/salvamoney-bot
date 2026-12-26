'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWebhookParser } = require('../src/webhook-parser');
const { baseSeed, createHarness, USERS } = require('./helpers/assistant-harness');

const now = new Date('2026-12-14T15:00:00Z');

test('fatura CSV mantém lançamentos anteriores, exclui pagamentos e confirma somente as compras sem possível duplicata', async () => {
  const { say, userValue } = createHarness({ now, seed: baseSeed({
    [USERS.ana.tag]: { gastos: { '2026_11': {
      a: { date: '2026-12-10', desc: 'Padaria', value: 10 },
      b: { date: '2026-12-12', desc: 'Mercado do bairro', value: 40 },
    } } },
  }) });
  const input = [
    'prévia fatura', 'data;descricao;valor',
    '10/12/2026;Padaria;10,00', '12/12/2026;Supermercado;40,00',
    '13/12/2026;"Loja; Centro";22,35', '14/12/2026;Pagamento de fatura;100,00',
  ].join('\n');
  const preview = await say(USERS.ana, input);
  assert.match(preview, /1 compra\(s\) nova\(s\) · R\$ 22,35/);
  assert.match(preview, /Já registradas ou repetidas no CSV: 2\..* Créditos\/pagamentos: 1/);
  assert.equal(Object.keys(userValue(USERS.ana, 'gastos/2026_11')).length, 2);
  const confirmation = preview.match(/confirmar fatura [a-f0-9]{6}/)[0];
  assert.match(await say(USERS.carlos, confirmation), /indisponível ou expirada/);
  assert.match(await say(USERS.ana, confirmation), /Importei 1 compra/);
  assert.match(await say(USERS.ana, input), /0 compra\(s\) nova\(s\)/);
  const entries = Object.values(userValue(USERS.ana, 'gastos/2026_11'));
  assert.equal(entries.length, 3);
  assert.equal(entries.find((row) => row.origem === 'fatura_csv').desc, 'Loja; Centro');
});

test('webhook recognizes a CSV attachment and passes its bytes to the invoice preview', async () => {
  const { service, userValue } = createHarness({ now });
  const parser = createWebhookParser();
  const body = { data: { base64: Buffer.from('date,title,amount\n2026-12-10,"Loja, centro",12.25').toString('base64'),
    message: { documentMessage: { fileName: 'fatura.csv', caption: 'prévia fatura' } } } };
  const reply = await service.processarMensagem(USERS.ana.phone, parser.getTextFromWebhook(body), parser.getMediaInfo(body));
  assert.match(reply, /R\$ 12,25/);
  assert.equal(userValue(USERS.ana, 'gastos'), undefined);
});

test('saldo informado na pergunta separa fixos futuros, parcelas, extras e o que a pessoa quer guardar', async () => {
  const { say } = createHarness({ now, seed: baseSeed({
    [USERS.ana.tag]: {
      perfilFinanceiro: { diaRecebimento: 20 },
      fixos: { internet: { dia: 16, value: 100, desc: 'Internet' } },
      gastos: { '2026_11': {
        wifi: { date: '2026-12-16', value: 100, desc: 'Internet' },
        celular: { date: '2026-12-17', value: 200, parcelaId: 'p1' },
        outra: { date: '2026-12-20', value: 500, parcelaId: 'p2' },
      } },
    },
  }) });
  const result = await say(USERS.ana, 'quanto posso gastar saldo 1000 extras 150 guardando 200');
  assert.match(result, /\*R\$ 350 livres\* até o dia 20/);
  assert.match(result, /Separei R\$ 450 para contas, parcelas e gastos extras e R\$ 200 para a sua meta/);
});
