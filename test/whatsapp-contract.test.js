'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const express = require('express');
const { createNotifier } = require('../src/bot/notifier');
const { createWhatsAppChannel } = require('../src/channels/whatsapp');
const { createMessageDedupe } = require('../src/message-dedupe');
const { registerRoutes } = require('../src/routes');
const { createSafeLog } = require('../src/safe-log');
const { createWebhookParser } = require('../src/webhook-parser');
const { withApi } = require('./helpers/api-harness');
const { ANA, CLOUD, captureLogs, message, payload, startCloud } = require('./helpers/fake-meta');

// O contrato do canal (src/channels/whatsapp.js), conferido do mesmo jeito nos dois provedores. É só disto que o resto
// do bot depende: um provedor novo precisa passar aqui.
const KEY = 'chave-da-evolution-de-teste';
const AUDIO = Buffer.from('um áudio');
const PHOTO = Buffer.from([0xff, 0xd8, 0xff]);
const CSV = Buffer.from('data,valor\n2026-09-01,10');
const OFX = Buffer.from('OFXHEADER:100');

// Cada provedor diz como uma mensagem chega por ele e o que a pessoa vê quando algo sai. `down.value` derruba o envio.
const PROVIDERS = {
  async cloud(t, { bot, down }) {
    const media = {
      A: { bytes: AUDIO, mime: 'audio/ogg' }, C: { bytes: CSV, mime: 'application/vnd.ms-excel' }, F: { bytes: PHOTO, mime: 'image/jpeg' }, O: { bytes: OFX, mime: 'application/octet-stream' },
    };
    const refusal = { data: { error: { code: 190, message: `chave ${CLOUD.accessToken} de ${ANA}` } }, status: 401 };
    const { channel, graph, post, received } = await startCloud(t, {
      answer: () => ({ off: Object.assign(new Error('sem conexão'), { code: 'ECONNRESET' }), refused: refusal })[down.value], bot, media,
    });
    const incoming = {
      audio: { audio: { id: 'A' }, type: 'audio' },
      contact: { contacts: [{ name: { formatted_name: 'Carlos Lima' }, phones: [{ phone: '+55 11 92222-2222', wa_id: '5511922222222' }] }], type: 'contacts' },
      csv: { document: { filename: 'fatura.csv', id: 'C', mime_type: 'application/vnd.ms-excel' }, type: 'document' },
      ofx: { document: { filename: 'extrato.ofx', id: 'O', mime_type: 'application/octet-stream' }, type: 'document' },
      other: { document: { filename: 'contrato.pdf', id: 'O', mime_type: 'application/pdf' }, type: 'document' },
      photo: { image: { caption: 'almoço', id: 'F' }, type: 'image' },
      quote: { context: { id: 'AVISO-1' }, text: { body: 'aceito' } },
      pin: { text: { body: 'Qual o meu PIN de acesso?' } },
      text: { text: { body: 'mercado 45,90' } },
    };

    return {
      channel,
      receive: async (kind, id) => await post(payload({ messages: [message({ id, text: undefined, ...incoming[kind] })] })),
      received,
      secret: CLOUD.accessToken,
      sent: () => graph.sent().map(({ interactive, text, to }) => ({
        seen: text?.body || [interactive.body.text, ...(interactive.action.buttons || []).map(({ reply }) => reply.title), ...(interactive.action.sections?.[0].rows || []).map(({ title }) => title)].join('\n'), to,
      })),
    };
  },

  async evolution(t, { bot, down }) {
    const requests = [];
    const evolution = http.createServer(async (req, res) => {
      let body = '';

      for await (const chunk of req) {
        body += chunk;
      }

      if (down.value === 'off') {
        return req.socket.destroy();
      }

      requests.push({ body: JSON.parse(body), key: req.headers.apikey, url: req.url });
      res.writeHead(down.value ? 401 : 201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(down.value ? { message: `chave ${KEY} de ${ANA}` } : { key: { id: `EVO${requests.length}` } }));
    });

    evolution.listen(0, '127.0.0.1');
    await once(evolution, 'listening');
    t.after(() => evolution.close());

    const config = {
      evolutionApiKey: KEY, evolutionApiUrl: `http://127.0.0.1:${evolution.address().port}`, evolutionInstance: 'bot', requireRouteTokens: true, webhookToken: 'token-do-webhook', whatsapp: { cloud: CLOUD, provider: 'evolution' },
    };
    const safeLog = createSafeLog(false);
    const channel = createWhatsAppChannel({ config, safeLog });
    const received = [];
    const running = [];
    const app = express();

    app.use(express.json());
    registerRoutes({
      app: { delete() {}, get() {}, post: (path, handler) => app.post(path, (req, res) => running.push(handler(req, res))) },
      botService: {
        processarMensagem: async (phone, text, mediaInfo, options) => {
          received.push({ mediaInfo, options, phone, text });

          return await bot(phone, text, mediaInfo, options);
        },
      },
      config, messageDedupe: createMessageDedupe(), safeLog, sendMessage: channel.sendMessage, sessionStore: {}, webhookParser: createWebhookParser(),
    });
    // Este provedor já tem o endereço dele: não registra nada.
    channel.registerWebhook({ app: null, handleInbound: null });

    const server = app.listen(0, '127.0.0.1');

    await once(server, 'listening');
    t.after(() => server.close());

    const document = (fileName, mimetype, bytes) => ({ documentMessage: { base64: bytes.toString('base64'), fileName, mimetype } });
    const incoming = {
      audio: { audioMessage: { base64: AUDIO.toString('base64'), mimetype: 'audio/ogg' } },
      contact: { contactMessage: { displayName: 'Carlos Lima', vcard: 'BEGIN:VCARD\nTEL;waid=5511922222222:+55 11 92222-2222\nEND:VCARD' } },
      csv: document('fatura.csv', 'application/vnd.ms-excel', CSV),
      ofx: document('extrato.ofx', 'application/octet-stream', OFX),
      other: document('contrato.pdf', 'application/pdf', OFX),
      photo: { imageMessage: { base64: PHOTO.toString('base64'), caption: 'almoço', mimetype: 'image/jpeg' } },
      quote: { extendedTextMessage: { contextInfo: { stanzaId: 'AVISO-1' }, text: 'aceito' } },
      pin: { conversation: 'Qual o meu PIN de acesso?' },
      text: { conversation: 'mercado 45,90' },
    };

    return {
      channel,
      receive: async (kind, id) => {
        const body = { data: { key: { id, remoteJid: `${ANA}@s.whatsapp.net` }, message: incoming[kind] }, event: 'messages.upsert', sender: '5511900000000@s.whatsapp.net' };

        await fetch(`http://127.0.0.1:${server.address().port}/webhook`, { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'X-Webhook-Token': 'token-do-webhook' }, method: 'POST' });
        await Promise.all(running.splice(0));
      },
      received,
      secret: KEY,
      sent: () => requests.map(({ body }) => ({ seen: body.text, to: body.number })),
    };
  },
};

for (const [name, start] of Object.entries(PROVIDERS)) {
  const open = async (t, bot = () => 'Anotado ✅') => {
    const down = { value: '' };

    return { down, ...await start(t, { bot, down }) };
  };

  test(`contrato do WhatsApp (${name}): o que o canal oferece e o que diz saber fazer`, async (t) => {
    captureLogs(t);

    const { channel } = await open(t);

    assert.deepEqual(Object.keys(channel).sort(), ['capabilities', 'name', 'registerWebhook', 'sendMessage']);
    assert.equal(channel.name, name);
    assert.deepEqual(Object.keys(channel.capabilities).sort(), ['buttons', 'deliveryStatus', 'lists', 'sessionWindow', 'templates']);
    assert.ok(Object.values(channel.capabilities).every((value) => typeof value === 'boolean'));
    assert.deepEqual([typeof channel.sendMessage, typeof channel.sendMessage.tracked, typeof channel.registerWebhook], ['function', 'function', 'function']);
  });

  test(`contrato do WhatsApp (${name}): quem pede o PIN recebe a mensagem inteira em texto, entra no painel com ela, e nada disso vai para o log`, async (t) => {
    const logs = captureLogs(t);

    await withApi(async ({ call, service }) => {
      const { receive, sent } = await open(t, service.processarMensagem);

      await receive('pin', 'M1');

      const [{ seen, to }] = sent();
      const [pin] = seen.match(/(?<!\d)\d{8}(?!\d)/);

      assert.equal(to, ANA);
      assert.match(seen, /^Ana, aqui está seu PIN[^]*Acesse:\nhttps:\/\/painel\.example\/\n/);

      // O provedor entrega a mesma mensagem outra vez: a pessoa não recebe um segundo PIN no lugar do que está digitando.
      await receive('pin', 'M1');
      assert.equal(sent().length, 1);

      const { json, status } = await call('/auth/pin', { body: { device: 'Navegador', phone: ANA, pin } });

      assert.equal(status, 200);
      assert.ok(!logs.some((line) => line.includes(pin) || line.includes(json.token)));
    }, { harness: { configOverrides: { appWebUrl: 'https://painel.example' } } });
  });

  test(`contrato do WhatsApp (${name}): uma mensagem sai, com o id dela, e as respostas possíveis sempre chegam à pessoa`, async (t) => {
    const logs = captureLogs(t);
    const { channel, receive, sent, secret } = await open(t);

    await receive('text', 'M1');
    assert.deepEqual(sent().splice(0), [{ seen: 'Anotado ✅', to: ANA }]);

    assert.equal(await channel.sendMessage(ANA, 'Bia informou um pagamento.'), true);
    assert.equal(await channel.sendMessage('+55 (11) 91111-1111', 'Uma resposta.', 'M1'), true);
    assert.deepEqual(sent().slice(1), [{ seen: 'Bia informou um pagamento.', to: ANA }, { seen: 'Uma resposta.', to: ANA }]);

    for (const count of [1, 2, 3, 4, 10, 12]) {
      const titles = Array.from({ length: count }, (_, index) => `Conta ${index + 1}`);
      const text = 'Qual destas contas?';
      const result = await channel.sendMessage.tracked(ANA, [text, '', ...titles.map((title, index) => `${index + 1}. ${title}`)].join('\n'), {
        buttons: titles.map((title, index) => ({ id: `cobranca:c${index}:ver`, title })), text,
      });
      const { seen } = sent().at(-1);

      assert.deepEqual(Object.keys(result).sort(), ['id', 'ok']);
      assert.ok(result.ok === true && typeof result.id === 'string' && result.id);
      assert.ok([text, ...titles].every((part) => seen.includes(part)), `${count} opções`);
    }

    assert.doesNotMatch(logs.join('\n'), new RegExp([ANA, secret, 'Bia informou', 'Qual destas', 'mercado'].join('|')));
  });

  test(`contrato do WhatsApp (${name}): o que não saiu é dito, sem lançar erro e sem vazar nada no log`, async (t) => {
    const logs = captureLogs(t);
    const { channel, down, receive, secret, sent } = await open(t);
    const buttons = [{ id: 'cobranca:c1:aceitar', title: 'Aceitar' }];

    await receive('text', 'M1');

    for (const problem of ['refused', 'off']) {
      down.value = problem;
      assert.equal(await channel.sendMessage(ANA, 'oi'), false);
      assert.equal(await channel.sendMessage(ANA, 'oi', 'M1'), false);
      assert.deepEqual(await channel.sendMessage.tracked(ANA, 'oi\n\n1. Aceitar', { buttons, text: 'oi' }), { id: null, ok: false });
    }

    down.value = '';

    const count = sent().length;

    for (const empty of ['', null, undefined]) {
      assert.equal(await channel.sendMessage(ANA, empty), false);
      assert.deepEqual(await channel.sendMessage.tracked(ANA, empty), { id: null, ok: false });
    }

    assert.equal(sent().length, count, 'mensagem vazia não vai a lugar nenhum');
    assert.doesNotMatch(logs.join('\n'), new RegExp(`${ANA}|${secret}`));
  });

  test(`contrato do WhatsApp (${name}): cada tipo de mensagem chega ao bot do mesmo jeito, e a repetida é descartada`, async (t) => {
    captureLogs(t);

    const { receive, received, sent } = await open(t);
    const kinds = ['text', 'quote', 'audio', 'photo', 'csv', 'ofx', 'other', 'contact'];

    for (const kind of [...kinds, ...kinds]) {
      await receive(kind, `M-${kind}`);
    }

    const file = (type, bytes, mimeType) => ({ base64: bytes.toString('base64'), mediaUrl: null, mimeType, type });

    assert.deepEqual(received.map(({ mediaInfo, options, phone, text }) => ({ mediaInfo: mediaInfo?.type ? mediaInfo : null, options, phone, text })), [
      ['text', 'mercado 45,90', null],
      ['quote', 'aceito', null],
      ['audio', '', file('audio', AUDIO, 'audio/ogg')],
      ['photo', 'almoço', file('image', PHOTO, 'image/jpeg')],
      ['csv', '', file('invoice-csv', CSV, 'text/csv')],
      ['ofx', '', file('statement-ofx', OFX, 'application/x-ofx')],
      ['other', '', { base64: null, fileKind: 'pdf', mediaUrl: null, mimeType: null, type: 'file-unsupported' }],
      ['contact', '', { base64: null, contacts: [{ name: 'Carlos Lima', phone: '5511922222222' }], mediaUrl: null, mimeType: null, type: 'contact' }],
    ].map(([kind, text, mediaInfo]) => ({
      mediaInfo, options: { botPhone: '5511900000000', messageId: `M-${kind}`, ...(kind === 'quote' ? { quotedId: 'AVISO-1' } : {}) }, phone: ANA, text,
    })));
    assert.deepEqual(sent().map(({ to }) => to), kinds.map(() => ANA), 'uma resposta para cada mensagem');
  });
}

test('contrato do WhatsApp: quem manda um aviso recebe o motivo quando repetir não adianta, sem saber qual é o provedor', async () => {
  const answers = [{ id: null, ok: false, reason: 'fora_da_janela' }, { id: null, ok: false }, { id: 'A1', ok: true }];
  const notify = createNotifier({ notificationSender: Object.assign(async () => true, { tracked: async () => answers.shift() }) });

  assert.deepEqual(await notify.tracked(ANA, 'oi'), { id: null, ok: false, reason: 'fora_da_janela' });
  assert.deepEqual(await notify.tracked(ANA, 'oi'), { id: null, ok: false });
  assert.deepEqual(await notify.tracked(ANA, 'oi'), { id: 'A1', ok: true });
});

test('contrato do WhatsApp: a página de estado diz qual provedor está ligado', () => {
  const providerOf = (whatsapp) => {
    const pages = new Map();
    let body = null;

    registerRoutes({
      app: { delete() {}, get: (path, handler) => pages.set(path, handler), post() {} }, botService: {}, config: { whatsapp }, messageDedupe: {}, safeLog: createSafeLog(false),
      sendMessage: null, sessionStore: {}, webhookParser: createWebhookParser(),
    });
    pages.get('/')({}, { json: (value) => { body = value; } });

    return body.provider;
  };

  assert.deepEqual([{ provider: 'cloud' }, { provider: 'evolution' }, undefined].map(providerOf), ['cloud', 'evolution', 'evolution']);
});
