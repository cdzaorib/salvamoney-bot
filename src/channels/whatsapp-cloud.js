'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');
const axios = require('axios');
const { errorSummary } = require('../error-summary');
const { tokenMatches } = require('../security');

// A API oficial do WhatsApp (Cloud API, da Meta) como provedor. Formatos conferidos no código
// oficial da Meta (repositório WhatsApp/WhatsApp-Nodejs-SDK) e na documentação pública:
// - conferência do webhook: GET com hub.mode=subscribe, hub.verify_token e hub.challenge;
// - cada POST vem assinado em X-Hub-Signature-256: "sha256=" + HMAC-SHA256 do corpo, com o segredo do app;
// - envio: POST {versão}/{id do número}/messages, com Authorization: Bearer.
// Não foi testado contra a Meta de verdade: ver docs/canais-whatsapp.md.
const GRAPH_URL = 'https://graph.facebook.com';
const WEBHOOK_PATH = '/webhook/whatsapp';
// Folga abaixo do limite de texto de uma mensagem.
const MAX_TEXT = 4000;
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
// Uma mensagem com botões aceita até 3, com títulos curtos, e um texto menor do que o de uma mensagem comum.
const MAX_BUTTONS = 3;
const MAX_BUTTON_TITLE = 20;
const MAX_BUTTON_TEXT = 1024;
// A Meta reenvia por até 7 dias o que não foi confirmado. Mais velho do que isso não é reenvio.
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MEDIA_FAILED = 'Não consegui abrir o arquivo que você mandou. Tente de novo ou escreva em texto.';
const digits = (value) => String(value || '').replace(/\D/g, '');

// Quebra um texto longo em partes, de preferência entre parágrafos.
function splitText(text, max = MAX_TEXT) {
  const parts = [];
  let rest = String(text);

  while (rest.length > max) {
    const window = rest.slice(0, max);
    const cut = [window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf(' ')].find((index) => index > max / 2) || max;

    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }

  return rest ? [...parts, rest] : parts;
}

function validSignature(appSecret, rawBody, header) {
  const given = /^sha256=([0-9a-f]{64})$/i.exec(String(header || ''))?.[1];

  if (!appSecret || !given || !Buffer.isBuffer(rawBody)) {
    return false;
  }

  return timingSafeEqual(Buffer.from(given.toLowerCase(), 'hex'), createHmac('sha256', appSecret).update(rawBody).digest());
}

function createCloudClient({ cloud, graphUrl = GRAPH_URL, http = axios, safeLog }) {
  const base = `${graphUrl}/${cloud.apiVersion}`;
  const headers = { Authorization: `Bearer ${cloud.accessToken}` };

  async function post(phone, content) {
    const response = await http.post(`${base}/${cloud.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp', recipient_type: 'individual', to: digits(phone), ...content,
    }, { headers: { ...headers, 'Content-Type': 'application/json' }, timeout: 15000, validateStatus: () => true });

    // O corpo da resposta pode repetir telefone e texto: só o status e o código do erro vão para o log.
    if (response.status >= 400) {
      console.error('❌ WhatsApp recusou envio:', response.status, Number(response.data?.error?.code) || '');
      return { id: null, ok: false };
    }

    return { id: response.data?.messages?.[0]?.id || null, ok: true };
  }

  // As respostas possíveis viram botões quando cabem nos limites da Meta. `text` é o texto sem as opções.
  function buttonsContent({ buttons = [], text = '' } = {}) {
    const fits = buttons.length && buttons.length <= MAX_BUTTONS && text && text.length <= MAX_BUTTON_TEXT &&
      buttons.every(({ id, title }) => id && title && title.length <= MAX_BUTTON_TITLE);

    return fits ? {
      interactive: {
        action: { buttons: buttons.map(({ id, title }) => ({ reply: { id, title }, type: 'reply' })) },
        body: { text },
        type: 'button',
      },
      type: 'interactive',
    } : null;
  }

  async function tracked(phone, message, extra) {
    if (!message) {
      console.log('⚠️ sendMessage chamado sem mensagem.');
      return { id: null, ok: false };
    }

    try {
      console.log(`📤 Tentando enviar para ${safeLog.maskPhone(phone)}: ${safeLog.logText(message)}`);

      const withButtons = extra && typeof extra === 'object' ? buttonsContent(extra) : null;
      const sent = withButtons ? await post(phone, withButtons) : null;

      if (sent?.ok) {
        return sent;
      }

      let last = { id: null, ok: false };

      // Sem botões, ou se eles não saíram, vai o texto, que já traz as opções por escrito.
      for (const body of splitText(message)) {
        last = await post(phone, { text: { body, preview_url: false }, type: 'text' });

        if (!last.ok) {
          return last;
        }
      }

      return last;
    } catch (error) {
      console.error('Erro ao enviar msg:', error.response?.status || error.code || 'sem status');
      return { id: null, ok: false };
    }
  }

  const sendMessage = Object.assign(async (phone, message) => (await tracked(phone, message)).ok, { tracked });

  // O arquivo de uma mensagem: primeiro o endereço (vale 5 minutos), depois o conteúdo, os dois com a chave.
  async function fetchMedia(id) {
    const info = await http.get(`${base}/${encodeURIComponent(id)}`, { headers, timeout: 10000, validateStatus: () => true });

    if (info.status !== 200 || !/^https:\/\//i.test(info.data?.url || '') || Number(info.data.file_size) > MAX_MEDIA_BYTES) {
      return null;
    }

    const file = await http.get(info.data.url, { headers, maxContentLength: MAX_MEDIA_BYTES, responseType: 'arraybuffer', timeout: 20000, validateStatus: () => true });

    return file.status === 200 ? { base64: Buffer.from(file.data).toString('base64'), mimeType: String(info.data.mime_type || '') } : null;
  }

  return { fetchMedia, sendMessage };
}

// Uma mensagem da Meta no formato que o bot entende. Devolve null para o que o bot não trata.
async function toInbound(message, { botPhone, fetchMedia }) {
  const base = {
    botPhone, mediaInfo: null, messageId: message.id, phone: digits(message.from), text: '',
    // A mensagem que a pessoa citou ao responder, ou aquela em que ela tocou no botão.
    ...(typeof message.context?.id === 'string' ? { quotedId: message.context.id } : {}),
  };
  const media = async (type, item, mimeType) => {
    const file = item?.id ? await fetchMedia(item.id).catch(() => null) : null;

    return file
      ? { ...base, mediaInfo: { base64: file.base64, mediaUrl: null, mimeType: mimeType || file.mimeType || item.mime_type, type }, text: String(item.caption || '') }
      : { ...base, failed: true };
  };

  if (message.type === 'text') {
    return { ...base, text: String(message.text?.body || '') };
  }

  if (message.type === 'audio') {
    return await media('audio', message.audio);
  }

  if (message.type === 'image') {
    return await media('image', message.image);
  }

  if (message.type === 'document' && (/\.csv$/i.test(message.document?.filename || '') || /^text\/csv(?:;|$)/i.test(message.document?.mime_type || ''))) {
    return await media('invoice-csv', message.document, 'text/csv');
  }

  if (message.type === 'document' && (/\.ofx$/i.test(message.document?.filename || '') || /^application\/(?:x-)?ofx(?:;|$)/i.test(message.document?.mime_type || ''))) {
    return await media('statement-ofx', message.document, 'application/x-ofx');
  }

  if (message.type === 'interactive' || message.type === 'button') {
    const reply = message.interactive?.button_reply || message.interactive?.list_reply;

    return { ...base, ...(reply?.id ? { button: String(reply.id) } : {}), text: String(reply?.title || message.button?.text || '') };
  }

  if (message.type === 'contacts') {
    const contacts = (Array.isArray(message.contacts) ? message.contacts : []).map((card) => ({
      name: String(card?.name?.formatted_name || '').trim().slice(0, 60),
      phone: digits(card?.phones?.[0]?.wa_id || card?.phones?.[0]?.phone),
    })).filter(({ phone }) => phone.length >= 8 && phone.length <= 15).slice(0, 5);

    return contacts.length ? { ...base, mediaInfo: { base64: null, contacts, mediaUrl: null, mimeType: null, type: 'contact' } } : null;
  }

  // Figurinha, vídeo, localização, reação: o bot não responde, como já acontece hoje.
  return null;
}

function registerCloudWebhook({ app, client, cloud, handleInbound, now = () => Date.now() }) {
  app.get(WEBHOOK_PATH, (req, res) => {
    const matches = req.query['hub.mode'] === 'subscribe' && tokenMatches(cloud.verifyToken, String(req.query['hub.verify_token'] || ''));

    return matches ? res.status(200).type('text/plain').send(String(req.query['hub.challenge'] || '')) : res.sendStatus(403);
  });

  app.post(WEBHOOK_PATH, async (req, res) => {
    if (!validSignature(cloud.appSecret, req.rawBody, req.get('x-hub-signature-256'))) {
      console.warn('⚠️ Webhook do WhatsApp recusado: assinatura ausente ou inválida.');
      return res.sendStatus(401);
    }

    // A Meta espera a confirmação em poucos segundos; o trabalho segue depois dela.
    res.sendStatus(200);

    try {
      const changes = req.body?.object === 'whatsapp_business_account'
        ? (req.body.entry || []).flatMap((entry) => entry?.changes || []).filter((change) => change?.field === 'messages')
        : [];

      for (const { value } of changes) {
        // Um app pode ter vários números: só o deste bot interessa.
        if (String(value?.metadata?.phone_number_id || '') !== String(cloud.phoneNumberId)) {
          console.log('ℹ️ Evento de outro número ignorado.');
          continue;
        }

        for (const message of Array.isArray(value.messages) ? value.messages : []) {
          // A assinatura prova quem mandou, não quando: mensagem velha demais é cópia de um envio antigo.
          if (!(now() - Number(message?.timestamp) * 1000 < MAX_AGE_MS)) {
            console.log('ℹ️ Mensagem antiga ignorada.');
            continue;
          }

          const inbound = await toInbound(message, { botPhone: digits(value.metadata.display_phone_number), fetchMedia: client.fetchMedia });

          if (inbound?.failed) {
            await client.sendMessage(inbound.phone, MEDIA_FAILED);
          } else if (inbound) {
            await handleInbound(inbound);
          } else {
            console.log('ℹ️ Tipo de mensagem ignorado:', String(message?.type || '').slice(0, 20));
          }
        }
      }
    } catch (error) {
      console.error('Erro no webhook do WhatsApp:', errorSummary(error));
    }
  });
}

module.exports = { MAX_AGE_MS, MAX_TEXT, WEBHOOK_PATH, createCloudClient, registerCloudWebhook, splitText, validSignature };
