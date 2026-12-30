'use strict';

const { createHmac } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const { createInboundHandler } = require('../../src/channels/inbound');
const { createWebhookJson, createWhatsAppChannel } = require('../../src/channels/whatsapp');
const { createMessageDedupe } = require('../../src/message-dedupe');
const { createSafeLog } = require('../../src/safe-log');

// Uma Meta de mentira para os testes da API oficial. Nada aqui sai da máquina.
const CLOUD = {
  accessToken: 'chave-de-acesso-de-teste', apiVersion: 'v23.0', appSecret: 'segredo-do-app-de-teste', phoneNumberId: '100200300', verifyToken: 'token-de-conferencia',
};
const ANA = '5511911111111';
const NOW = Date.UTC(2026, 8, 25, 15);
const HOUR = 60 * 60 * 1000;

const signature = (raw, secret = CLOUD.appSecret) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
const refusal = (code, { status = 400, ...error } = {}) => ({ data: { error: { code, message: 'um texto da Meta que não pode ir para o log', ...error } }, status });

// O `http` do canal: guarda cada pedido. `answer(corpo)` devolve a resposta de um envio, um erro para lançar, ou nada
// (a Meta aceitou). `media` são os arquivos, por id.
function createFakeGraph({ answer = () => null, media = {} } = {}) {
  const requests = [];
  let count = 0;

  return {
    async get(url, { headers }) {
      requests.push({ authorization: headers.Authorization, method: 'GET', url });

      const [, id] = url.match(/([^/]+)$/);
      const file = media[id];

      if (!file) {
        return { data: { error: { code: 100 } }, status: 404 };
      }

      return url.startsWith('https://graph.facebook.com/')
        ? { data: { file_size: file.size ?? file.bytes.length, id, mime_type: file.mime, url: `https://arquivos.invalid/${id}` }, status: 200 }
        : { data: file.bytes, status: 200 };
    },
    async post(url, body, { headers }) {
      requests.push({ authorization: headers.Authorization, body, method: 'POST', url });

      const answered = answer(body);

      if (answered instanceof Error) {
        throw answered;
      }

      if (answered) {
        return answered;
      }

      count += 1;

      return { data: { messages: [{ id: `wamid.SAIU${count}` }], messaging_product: 'whatsapp' }, status: 200 };
    },
    requests,
    // O que saiu para as pessoas, sem as marcações de lida.
    sent: () => requests.filter(({ body }) => body?.to).map(({ body }) => body),
  };
}

const message = (fields = {}, at = NOW) => ({ from: ANA, id: 'wamid.CHEGOU1', text: { body: 'mercado 45,90' }, timestamp: String(at / 1000), type: 'text', ...fields });
const status = (fields = {}, at = NOW) => ({ id: 'wamid.SAIU1', recipient_id: ANA, status: 'delivered', timestamp: String(at / 1000), ...fields });
const payload = (value) => ({
  entry: [{ changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '55 11 90000-0000', phone_number_id: CLOUD.phoneNumberId }, ...value } }], id: '999' }],
  object: 'whatsapp_business_account',
});

// O canal da API oficial inteiro, atrás de um servidor de verdade. `bot` recebe o que o serviço do bot receberia.
async function startCloud(t, { answer, bot = () => 'Anotado ✅', cloud = {}, clock = { now: NOW }, db = {}, firebaseOps, media, onStatus } = {}) {
  const graph = createFakeGraph({ answer, media });
  const safeLog = createSafeLog(false);
  const channel = createWhatsAppChannel({
    config: { whatsapp: { cloud: { ...CLOUD, ...cloud }, provider: 'cloud' } }, db: firebaseOps ? db : null, firebaseOps, http: graph, now: () => clock.now, safeLog,
  });
  const received = [];
  const processarMensagem = async (phone, text, mediaInfo, options) => {
    received.push({ mediaInfo, options, phone, text });

    return await bot(phone, text, mediaInfo, options);
  };
  const app = express();
  const running = [];

  app.use(createWebhookJson({ limit: '25mb' }));
  channel.registerWebhook({
    // O bot confirma na hora e trabalha depois: o teste espera o trabalho terminar.
    app: { get: app.get.bind(app), post: (path, handler) => app.post(path, (req, res) => running.push(handler(req, res))) },
    handleInbound: createInboundHandler({ botService: { processarMensagem }, messageDedupe: createMessageDedupe(), safeLog, sendMessage: channel.sendMessage }),
    onStatus,
  });

  const server = app.listen(0, '127.0.0.1');

  await once(server, 'listening');
  t.after(() => server.close());

  const url = `http://127.0.0.1:${server.address().port}/webhook/whatsapp`;

  async function post(body, { headers = {}, path = '', raw = JSON.stringify(body), signed = signature(raw) } = {}) {
    const response = await fetch(`${url}${path}`, { body: raw, headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signed, ...headers }, method: 'POST' });

    await Promise.all(running.splice(0));

    return { body: await response.text(), status: response.status };
  }

  return { channel, clock, graph, post, received, url };
}

// Durante o teste, o log não é impresso: só conferido quando o teste pede.
function captureLogs(t) {
  const lines = [];
  const original = { error: console.error, log: console.log, warn: console.warn };

  Object.keys(original).forEach((level) => {
    console[level] = (...args) => lines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
  });
  t.after(() => Object.assign(console, original));

  return lines;
}

module.exports = { ANA, CLOUD, HOUR, NOW, captureLogs, createFakeGraph, message, payload, refusal, signature, startCloud, status };
