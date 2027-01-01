'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { once } = require('node:events');
const http = require('node:http');
const express = require('express');
const { createInboundHandler } = require('../src/channels/inbound');
const { keepRawBody } = require('../src/channels/whatsapp');
const { MAX_TEXT, createCloudClient, registerCloudWebhook, splitText, validSignature } = require('../src/channels/whatsapp-cloud');
const { createMessageDedupe } = require('../src/message-dedupe');
const { createSafeLog } = require('../src/safe-log');

const CLOUD = { accessToken: 'chave-de-acesso-de-teste', apiVersion: 'v23.0', appSecret: 'segredo-do-app-de-teste', phoneNumberId: '100200300', verifyToken: 'token-de-conferencia' };
const NOW = Date.UTC(2026, 8, 25, 15);
const sign = (raw, secret = CLOUD.appSecret) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
const message = (fields = {}) => ({ from: '5511999990001', id: 'wamid.TESTE1', timestamp: String(NOW / 1000 - 5), type: 'text', text: { body: 'mercado 45,90' }, ...fields });
const payload = (messages, { phoneNumberId = CLOUD.phoneNumberId, statuses } = {}) => ({
  entry: [{ changes: [{ field: 'messages', value: { contacts: [{ profile: { name: 'Ana' }, wa_id: '5511999990001' }], messages, messaging_product: 'whatsapp', metadata: { display_phone_number: '55 11 90000-0000', phone_number_id: phoneNumberId }, statuses } }], id: '999' }],
  object: 'whatsapp_business_account',
});

// A Meta de mentira: guarda cada pedido e responde como a Graph API.
async function fakeGraph(t, { media = {}, refuseButtons = false, sendStatus = 200 } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';

    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      requests.push({ auth: req.headers.authorization, body: body ? JSON.parse(body) : null, method: req.method, url: req.url });

      const url = `http://127.0.0.1:${server.address().port}`;
      const id = decodeURIComponent(req.url.split('/').at(-1));

      if (req.method === 'POST' && req.url === `/v23.0/${CLOUD.phoneNumberId}/messages`) {
        const status = refuseButtons && requests.at(-1).body.type === 'interactive' ? 400 : sendStatus;

        res.writeHead(status, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(status === 200 ? { messages: [{ id: 'wamid.RESPOSTA' }], messaging_product: 'whatsapp' } : { error: { code: 131047, message: 'texto que não pode ir para o log 5511999990001' } }));
      }

      if (req.method === 'GET' && req.url.startsWith('/v23.0/') && media[id]) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        // O endereço do arquivo precisa ser https; o teste troca pelo servidor local na hora de baixar.
        return res.end(JSON.stringify({ file_size: media[id].size ?? media[id].bytes.length, id, mime_type: media[id].mime, url: `https://arquivos.invalid/baixar/${id}` }));
      }

      if (req.method === 'GET' && req.url.startsWith('/baixar/') && media[id]) {
        res.writeHead(200, { 'Content-Type': media[id].mime });
        return res.end(media[id].bytes);
      }

      res.writeHead(404);
      res.end();

      return url;
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  return { requests, url: `http://127.0.0.1:${server.address().port}` };
}

async function start(t, { graph = {}, reply = 'Anotado ✅' } = {}) {
  const meta = await fakeGraph(t, graph);
  const axios = require('axios');
  // Os arquivos da Meta ficam em outro endereço https; aqui eles são servidos pelo servidor local.
  const client = createCloudClient({
    cloud: CLOUD,
    graphUrl: meta.url,
    http: { get: (url, options) => axios.get(url.replace('https://arquivos.invalid', meta.url), options), post: axios.post },
    safeLog: createSafeLog(false),
  });
  const received = [];
  const botService = {
    processarMensagem: async (phone, text, mediaInfo, options) => {
      received.push({ mediaInfo, options, phone, text });

      return typeof reply === 'function' ? reply(text) : reply;
    },
  };
  const app = express();

  app.use(express.json({ verify: keepRawBody }));
  registerCloudWebhook({
    app, client, cloud: CLOUD, now: () => NOW,
    handleInbound: createInboundHandler({ botService, messageDedupe: createMessageDedupe(), safeLog: createSafeLog(false), sendMessage: client.sendMessage }),
  });

  const server = app.listen(0, '127.0.0.1');

  await once(server, 'listening');
  t.after(() => server.close());

  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (body, { raw = JSON.stringify(body), signature = sign(raw) } = {}) => {
    const response = await fetch(`${base}/webhook/whatsapp`, { body: raw, headers: { 'Content-Type': 'application/json', ...(signature ? { 'X-Hub-Signature-256': signature } : {}) }, method: 'POST' });

    // O trabalho segue depois da confirmação: espera o bot terminar.
    await new Promise((resolve) => setTimeout(resolve, 120));

    return response.status;
  };

  return { base, client, post, received, sent: () => meta.requests.filter(({ method }) => method === 'POST'), meta };
}

// Durante os testes, o log não é impresso: só conferido quando o teste pede.
function captureLogs(t) {
  const lines = [];
  const original = { error: console.error, log: console.log, warn: console.warn };

  Object.keys(original).forEach((level) => {
    console[level] = (...args) => lines.push(args.map(String).join(' '));
  });
  t.after(() => Object.assign(console, original));

  return lines;
}

test('WhatsApp oficial: a conferência do endereço só passa com o token combinado', async (t) => {
  captureLogs(t);

  const { base } = await start(t);
  const verify = async (query) => await fetch(`${base}/webhook/whatsapp?${new URLSearchParams(query)}`);
  const ok = await verify({ 'hub.challenge': '1158201444', 'hub.mode': 'subscribe', 'hub.verify_token': CLOUD.verifyToken });

  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '1158201444');
  assert.match(ok.headers.get('content-type'), /^text\/plain/);
  assert.equal((await verify({ 'hub.challenge': '1', 'hub.mode': 'subscribe', 'hub.verify_token': 'errado' })).status, 403);
  assert.equal((await verify({ 'hub.challenge': '1', 'hub.mode': 'unsubscribe', 'hub.verify_token': CLOUD.verifyToken })).status, 403);
  assert.equal((await verify({ 'hub.challenge': '1' })).status, 403);
});

test('WhatsApp oficial: a assinatura cobre o corpo exato do pedido', () => {
  const raw = Buffer.from('{"a":"ção"}');

  assert.equal(validSignature('segredo', raw, sign(raw, 'segredo')), true);
  assert.equal(validSignature('segredo', raw, sign(raw, 'segredo').toUpperCase().replace('SHA256', 'sha256')), true, 'maiúsculas no hexadecimal');
  assert.equal(validSignature('segredo', Buffer.from('{"a": "ção"}'), sign(raw, 'segredo')), false, 'um espaço a mais muda a assinatura');
  assert.equal(validSignature('outro', raw, sign(raw, 'segredo')), false);
  assert.equal(validSignature('segredo', raw, sign(raw, 'segredo').slice(7)), false, 'sem o prefixo');
  assert.equal(validSignature('segredo', raw, 'sha256=abc'), false);
  assert.equal(validSignature('segredo', raw, ''), false);
  assert.equal(validSignature('', raw, sign(raw, '')), false, 'sem segredo configurado, nada passa');
  assert.equal(validSignature('segredo', undefined, sign(raw, 'segredo')), false);
});

test('WhatsApp oficial: mensagem assinada chega ao bot e a resposta sai pela Graph API', async (t) => {
  captureLogs(t);

  const { post, received, sent } = await start(t);

  assert.equal(await post(payload([message()])), 200);
  assert.deepEqual(received, [{ mediaInfo: null, options: { botPhone: '5511900000000', messageId: 'wamid.TESTE1' }, phone: '5511999990001', text: 'mercado 45,90' }]);
  assert.deepEqual(sent(), [{
    auth: `Bearer ${CLOUD.accessToken}`,
    body: { messaging_product: 'whatsapp', recipient_type: 'individual', text: { body: 'Anotado ✅', preview_url: false }, to: '5511999990001', type: 'text' },
    method: 'POST',
    url: `/v23.0/${CLOUD.phoneNumberId}/messages`,
  }]);
});

test('WhatsApp oficial: sem assinatura válida, nada é processado', async (t) => {
  const logs = captureLogs(t);
  const { post, received, sent } = await start(t);
  const body = payload([message()]);

  assert.equal(await post(body, { signature: '' }), 401);
  assert.equal(await post(body, { signature: sign(JSON.stringify(body), 'segredo-errado') }), 401);
  assert.equal(await post(body, { signature: sign(JSON.stringify(payload([message({ text: { body: 'outro texto' } })]))) }), 401, 'assinatura de outro corpo');
  assert.equal(await post(body, { signature: 'sha256=' }), 401);
  assert.deepEqual(received, []);
  assert.deepEqual(sent(), []);
  assert.ok(logs.some((line) => /assinatura ausente ou inválida/.test(line)));
});

test('WhatsApp oficial: entrega repetida, mensagem antiga, outro número e avisos de status não viram resposta', async (t) => {
  captureLogs(t);

  const { post, received, sent } = await start(t);

  // A Meta reenvia quando não recebe a confirmação a tempo.
  await post(payload([message()]));
  await post(payload([message()]));
  assert.equal(received.length, 1, 'a repetida não é processada de novo');

  // Cópia de um pedido antigo, com assinatura válida.
  await post(payload([message({ id: 'wamid.VELHA', timestamp: String(NOW / 1000 - 8 * 24 * 60 * 60) })]));
  await post(payload([message({ id: 'wamid.SEM_DATA', timestamp: undefined })]));
  // Evento de outro número do mesmo app.
  await post(payload([message({ id: 'wamid.OUTRO' })], { phoneNumberId: '999888777' }));
  // Aviso de entrega, sem mensagem.
  await post(payload(undefined, { statuses: [{ id: 'wamid.X', recipient_id: '5511999990001', status: 'delivered', timestamp: String(NOW / 1000) }] }));
  // Outro tipo de objeto e outro campo.
  await post({ entry: [{ changes: [{ field: 'messages', value: payload([message({ id: 'wamid.Y' })]).entry[0].changes[0].value }] }], object: 'page' });
  await post({ entry: [{ changes: [{ field: 'account_update', value: payload([message({ id: 'wamid.Z' })]).entry[0].changes[0].value }] }], object: 'whatsapp_business_account' });
  // Tipos que o bot não trata.
  await post(payload([message({ id: 'wamid.FIG', sticker: { id: 's1' }, text: undefined, type: 'sticker' }), message({ id: 'wamid.REACAO', reaction: { emoji: '👍', message_id: 'x' }, text: undefined, type: 'reaction' })]));
  // Corpos estranhos, mas assinados, não derrubam nada.
  assert.equal(await post({ object: 'whatsapp_business_account' }), 200);
  assert.equal(await post({ entry: 'x', object: 'whatsapp_business_account' }).catch(() => 200), 200);

  assert.equal(received.length, 1);
  assert.equal(sent().length, 1);
});

test('WhatsApp oficial: áudio, foto e fatura em CSV são baixados com a chave e entregues ao bot', async (t) => {
  captureLogs(t);

  const media = {
    A1: { bytes: Buffer.from('audio de teste'), mime: 'audio/ogg; codecs=opus' },
    C1: { bytes: Buffer.from('data,valor\n2026-09-01,10'), mime: 'text/comma-separated-values' },
    G1: { bytes: Buffer.from('x'), mime: 'image/jpeg', size: 25 * 1024 * 1024 },
    I1: { bytes: Buffer.from([0xff, 0xd8, 0xff, 0x00]), mime: 'image/jpeg' },
  };
  const { meta, post, received, sent } = await start(t, { graph: { media } });

  await post(payload([message({ audio: { id: 'A1', mime_type: 'audio/ogg; codecs=opus' }, id: 'wamid.AUDIO', text: undefined, type: 'audio' })]));
  await post(payload([message({ id: 'wamid.FOTO', image: { caption: 'almoço', id: 'I1', mime_type: 'image/jpeg', sha256: 'x' }, text: undefined, type: 'image' })]));
  await post(payload([message({ document: { filename: 'fatura-setembro.CSV', id: 'C1', mime_type: 'text/comma-separated-values' }, id: 'wamid.CSV', text: undefined, type: 'document' })]));

  assert.deepEqual(received.map(({ mediaInfo, text }) => [mediaInfo.type, mediaInfo.mimeType, Buffer.from(mediaInfo.base64, 'base64').toString('latin1').slice(0, 14), text]), [
    ['audio', 'audio/ogg; codecs=opus', 'audio de teste', ''],
    ['image', 'image/jpeg', 'ÿØÿ\0', 'almoço'],
    ['invoice-csv', 'text/csv', 'data,valor\n202', ''],
  ]);
  assert.ok(meta.requests.filter(({ method }) => method === 'GET').every(({ auth }) => auth === `Bearer ${CLOUD.accessToken}`), 'os dois pedidos do arquivo levam a chave');
  assert.equal(sent().length, 3);

  const downloads = () => meta.requests.filter(({ method, url }) => method === 'GET' && url.includes('C1')).length;
  const before = downloads();

  // Arquivo grande demais, arquivo que não existe mais e documento que o bot não lê.
  await post(payload([message({ id: 'wamid.GRANDE', image: { id: 'G1', mime_type: 'image/jpeg' }, text: undefined, type: 'image' })]));
  await post(payload([message({ audio: { id: 'SUMIU' }, id: 'wamid.SUMIU', text: undefined, type: 'audio' })]));
  await post(payload([message({ document: { filename: 'contrato.pdf', id: 'C1', mime_type: 'application/pdf' }, id: 'wamid.PDF', text: undefined, type: 'document' })]));

  assert.deepEqual(sent().slice(3, 5).map(({ body }) => body.text.body), [
    'Não consegui abrir o arquivo que você mandou. Tente de novo ou escreva em texto.',
    'Não consegui abrir o arquivo que você mandou. Tente de novo ou escreva em texto.',
  ]);
  // O que o bot não lê chega só com o tipo, para ele responder o que mandar no lugar. O arquivo nem é baixado.
  assert.deepEqual(received.slice(3).map(({ mediaInfo }) => mediaInfo), [{ base64: null, fileKind: 'pdf', mediaUrl: null, mimeType: null, type: 'file-unsupported' }]);
  assert.ok(before > 0);
  assert.equal(downloads(), before, 'nenhum pedido novo do arquivo');
});

test('WhatsApp oficial: botão, lista e contato compartilhado viram o que o bot já entende', async (t) => {
  captureLogs(t);

  const { post, received } = await start(t);

  await post(payload([
    message({ id: 'wamid.B1', interactive: { button_reply: { id: 'sim', title: 'Sim' }, type: 'button_reply' }, text: undefined, type: 'interactive' }),
    message({ id: 'wamid.B2', interactive: { list_reply: { id: 'x', title: 'Resumo do mês' }, type: 'list_reply' }, text: undefined, type: 'interactive' }),
    message({ button: { payload: 'p', text: 'Não' }, id: 'wamid.B3', text: undefined, type: 'button' }),
    message({ contacts: [{ name: { formatted_name: 'Carlos Souza' }, phones: [{ phone: '+55 11 99999-0002', type: 'CELL', wa_id: '5511999990002' }] }, { name: { formatted_name: 'Sem número' }, phones: [] }], id: 'wamid.C', text: undefined, type: 'contacts' }),
  ]));

  assert.deepEqual(received.map(({ text }) => text), ['Sim', 'Resumo do mês', 'Não', '']);
  assert.deepEqual(received[3].mediaInfo, { base64: null, contacts: [{ name: 'Carlos Souza', phone: '5511999990002' }], mediaUrl: null, mimeType: null, type: 'contact' });
});

test('WhatsApp oficial: o botão tocado e a mensagem citada chegam ao bot com o id, para ele saber de que aviso se trata', async (t) => {
  captureLogs(t);

  const { post, received } = await start(t);

  await post(payload([
    message({ context: { from: '5511900000000', id: 'wamid.AVISO' }, id: 'wamid.B1', interactive: { button_reply: { id: 'amizade:111111:aceitar', title: 'Aceitar' }, type: 'button_reply' }, text: undefined, type: 'interactive' }),
    message({ context: { id: 'wamid.AVISO' }, id: 'wamid.C1', text: { body: 'aceito' } }),
    message({ context: { forwarded: true }, id: 'wamid.C2', text: { body: 'aceito' } }),
  ]));

  assert.deepEqual(received.map(({ options, text }) => [text, options.button, options.quotedId]), [
    ['Aceitar', 'amizade:111111:aceitar', 'wamid.AVISO'], ['aceito', undefined, 'wamid.AVISO'], ['aceito', undefined, undefined],
  ]);
  assert.deepEqual(Object.keys(received[2].options).sort(), ['botPhone', 'messageId'], 'sem citação, nada muda no pedido');
});

test('WhatsApp oficial: um aviso com respostas possíveis sai com botões; se não couber ou for recusado, sai em texto', async (t) => {
  captureLogs(t);

  const extra = { buttons: [{ id: 'amizade:111111:aceitar', title: 'Aceitar' }, { id: 'amizade:111111:recusar', title: 'Recusar' }], text: 'Ana quer adicionar você.' };
  const full = 'Ana quer adicionar você.\n\n1. Aceitar\n2. Recusar';
  const ok = await start(t);

  assert.deepEqual(await ok.client.sendMessage.tracked('5511999990001', full, extra), { id: 'wamid.RESPOSTA', ok: true });
  assert.deepEqual(ok.sent().map(({ body }) => body), [{
    interactive: {
      action: { buttons: [{ reply: { id: 'amizade:111111:aceitar', title: 'Aceitar' }, type: 'reply' }, { reply: { id: 'amizade:111111:recusar', title: 'Recusar' }, type: 'reply' }] },
      body: { text: 'Ana quer adicionar você.' },
      type: 'button',
    },
    messaging_product: 'whatsapp', recipient_type: 'individual', to: '5511999990001', type: 'interactive',
  }]);

  // Mais de três opções viram uma lista. Elas ficam escondidas até a pessoa abrir, então o texto vai completo.
  const options = (count) => Array.from({ length: count }, (_, index) => ({ id: `x:${index + 1}:y`, title: `Opção ${index + 1}` }));

  assert.deepEqual(await ok.client.sendMessage.tracked('5511999990001', full, { ...extra, buttons: options(4) }), { id: 'wamid.RESPOSTA', ok: true });
  assert.deepEqual(ok.sent().at(-1).body, {
    interactive: { action: { button: 'Ver opções', sections: [{ rows: options(4) }] }, body: { text: full }, type: 'list' },
    messaging_product: 'whatsapp', recipient_type: 'individual', to: '5511999990001', type: 'interactive',
  });

  // Opções demais, título comprido ou texto acima do limite da Meta: vai o texto, que já traz as opções.
  const many = { ...extra, buttons: options(11) };
  const wide = { ...extra, buttons: [{ id: 'a:1:b', title: 'Um título que não cabe no botão' }] };
  const long = { ...extra, text: 'a'.repeat(1100) };

  for (const unfit of [many, wide, long, null, undefined, 'id-de-mensagem']) {
    await ok.client.sendMessage.tracked('5511999990001', full, unfit);
    assert.deepEqual([ok.sent().at(-1).body.type, ok.sent().at(-1).body.text?.body], ['text', full]);
  }

  const refused = await start(t, { graph: { refuseButtons: true } });

  assert.equal((await refused.client.sendMessage.tracked('5511999990001', full, extra)).ok, true);
  assert.deepEqual(refused.sent().map(({ body }) => body.type), ['interactive', 'text']);

  const down = await start(t, { graph: { sendStatus: 500 } });

  assert.deepEqual(await down.client.sendMessage.tracked('5511999990001', full, extra), { id: null, ok: false });
});

test('WhatsApp oficial: resposta longa sai em partes, e envio recusado não vaza nada no log', async (t) => {
  const logs = captureLogs(t);
  const long = Array.from({ length: 120 }, (_, index) => `${index + 1}. mercado - R$ 45,90 - 10/09 - uma descrição comprida para ocupar espaço na linha`).join('\n');
  const { client, sent } = await start(t);

  assert.equal(await client.sendMessage('+55 (11) 99999-0001', long), true);

  const parts = sent().map(({ body }) => body.text.body);

  assert.ok(parts.length > 1 && parts.every((part) => part.length <= MAX_TEXT));
  assert.equal(parts.join('\n'), long, 'nada se perde na divisão');
  assert.ok(sent().every(({ body }) => body.to === '5511999990001'));
  assert.equal(await client.sendMessage('5511999990001', ''), false);
  assert.deepEqual(splitText('curto'), ['curto']);
  assert.deepEqual(splitText('a'.repeat(9000)).map((part) => part.length), [4000, 4000, 1000]);

  const refused = await start(t, { graph: { sendStatus: 400 } });

  assert.equal(await refused.client.sendMessage('5511999990001', 'oi'), false);
  assert.ok(logs.some((line) => /WhatsApp recusou envio: 400 131047/.test(line)), 'o status e o código do erro aparecem');
  assert.ok(!logs.join('\n').includes(CLOUD.accessToken) && !logs.join('\n').includes(CLOUD.appSecret), 'chave e segredo nunca vão para o log');
  assert.ok(!logs.join('\n').includes('texto que não pode ir para o log'));
  assert.ok(!logs.join('\n').includes('5511999990001'), 'o telefone completo não aparece');
});

test('WhatsApp: só "cloud" troca o provedor; qualquer outro valor continua na Evolution', () => {
  const { resolveWhatsAppProvider } = require('../src/config');

  assert.equal(resolveWhatsAppProvider({}), 'evolution');
  assert.equal(resolveWhatsAppProvider({ WHATSAPP_PROVIDER: 'evolution' }), 'evolution');
  assert.equal(resolveWhatsAppProvider({ WHATSAPP_PROVIDER: ' Cloud ' }), 'cloud');
  // Uma variável antiga, com um nome que o bot nunca leu, não pode impedir o bot de subir.
  ['baileys', 'evolution-api', 'meta', 'oficial', '1', 'true'].forEach((value) => assert.equal(resolveWhatsAppProvider({ WHATSAPP_PROVIDER: value }), 'evolution', value));
});

test('WhatsApp: o canal escolhido expõe o mesmo contrato nos dois provedores', () => {
  const { createWhatsAppChannel } = require('../src/channels/whatsapp');
  const safeLog = createSafeLog(false);
  const evolution = createWhatsAppChannel({ config: { evolutionApiKey: 'k', evolutionApiUrl: 'http://127.0.0.1:9', evolutionInstance: 'i', whatsapp: { provider: 'evolution' } }, safeLog });
  const cloud = createWhatsAppChannel({ config: { whatsapp: { cloud: CLOUD, provider: 'cloud' } }, safeLog });
  const routes = [];

  assert.deepEqual([evolution.name, cloud.name], ['evolution', 'cloud']);
  assert.ok([evolution, cloud].every(({ registerWebhook, sendMessage }) => typeof sendMessage === 'function' && typeof registerWebhook === 'function'));

  // A Evolution continua no /webhook de sempre; a API oficial ganha o endereço dela.
  evolution.registerWebhook({ app: { get: (path) => routes.push(`GET ${path}`), post: (path) => routes.push(`POST ${path}`) }, handleInbound() {} });
  assert.deepEqual(routes, []);
  cloud.registerWebhook({ app: { get: (path) => routes.push(`GET ${path}`), post: (path) => routes.push(`POST ${path}`) }, handleInbound() {} });
  assert.deepEqual(routes, ['GET /webhook/whatsapp', 'POST /webhook/whatsapp']);
});
