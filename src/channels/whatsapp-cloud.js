'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');
const axios = require('axios');
const { digitsOf } = require('../bot/phone');
const { errorSummary } = require('../error-summary');
const { tokenMatches } = require('../security');
const { MAX_TEXT, choicesContent, splitText, textContent } = require('./cloud-content');
const { createDeliveryLog } = require('./cloud-deliveries');
const { PROBLEM, REASON, classify, explain } = require('./cloud-errors');
const { FROM_PERSON, toInbound } = require('./cloud-inbound');
const { createTemplates } = require('./cloud-templates');

// A API oficial do WhatsApp (Cloud API, da Meta) como provedor. Os formatos foram conferidos em material oficial da
// Meta; a lista do que foi confirmado, onde e quando está em docs/canais-whatsapp.md:
// - conferência do webhook: GET com hub.mode=subscribe, hub.verify_token e hub.challenge;
// - cada POST vem assinado em X-Hub-Signature-256: "sha256=" + HMAC-SHA256 do corpo, com o segredo do app;
// - envio: POST {versão}/{id do número}/messages, com Authorization: Bearer.
// Não foi testado contra a Meta de verdade.
const GRAPH_URL = 'https://graph.facebook.com';
const WEBHOOK_PATH = '/webhook/whatsapp';
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
// A Meta reenvia por até 7 dias o que não foi confirmado. Mais velho do que isso não é reenvio.
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// Quem escreveu está esperando a resposta: vale insistir por alguns segundos. Um aviso não insiste aqui, porque quem o
// mandou já tenta de novo mais tarde, e as duas insistências juntas virariam uma enxurrada.
const REPLY_WAITS_MS = [1000, 4000];
// Sem conexão, a mensagem com certeza não saiu. Quando a resposta só demorou, ela pode ter saído: repetir enviaria duas.
const NOT_CONNECTED = ['EAI_AGAIN', 'ECONNREFUSED', 'ENOTFOUND'];
// Os problemas em que repetir a mesma mensagem não adianta. Os outros são passageiros ou da conta.
const REASON_OF = { [PROBLEM.CLOSED]: REASON.CLOSED, [PROBLEM.CONTENT]: REASON.REFUSED, [PROBLEM.PERSON]: REASON.REFUSED };
// Com estes, um modelo com certeza não saiu e ainda pode sair mais tarde.
const MAY_PASS = [PROBLEM.ACCOUNT, PROBLEM.PASSING];

const notSent = (reason) => ({ id: null, ok: false, ...(reason ? { reason } : {}) });
const isNotice = (extra) => Boolean(extra) && typeof extra === 'object';
// De que aviso é a mensagem: "cobranca:123", ou só "relatorio".
const subjectOf = (extra) => String(extra?.buttons?.[0]?.id || extra?.kind || '').split(':').slice(0, 2).join(':') || null;

function validSignature(appSecret, rawBody, header) {
  const given = /^sha256=([0-9a-f]{64})$/i.exec(String(header || ''))?.[1];

  if (!appSecret || !given || !Buffer.isBuffer(rawBody)) {
    return false;
  }

  return timingSafeEqual(Buffer.from(given.toLowerCase(), 'hex'), createHmac('sha256', appSecret).update(rawBody).digest());
}

// `windows` é quem sabe se a pessoa está dentro das 24 horas (cloud-window.js). Sem ele, isso não é conferido antes do envio.
function createCloudClient({
  cloud, deliveries = createDeliveryLog(), graphUrl = GRAPH_URL, http = axios,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), safeLog, windows = null,
}) {
  const base = `${graphUrl}/${cloud.apiVersion}`;
  const headers = { Authorization: `Bearer ${cloud.accessToken}` };
  const templates = createTemplates(cloud.templates);
  const isOpen = async (phone) => !windows || await windows.isOpen(phone);

  const request = (content) => http.post(`${base}/${cloud.phoneNumberId}/messages`, { messaging_product: 'whatsapp', ...content }, {
    headers: { ...headers, 'Content-Type': 'application/json' }, timeout: 15000, validateStatus: () => true,
  });

  // Uma mensagem. Devolve { id, ok } e, quando ela não saiu, que tipo de `problem` houve.
  async function post(phone, content, subject = null) {
    let response;

    try {
      response = await request({ recipient_type: 'individual', to: digitsOf(phone), ...content });
    } catch (error) {
      console.error('Erro ao enviar msg:', error.code || 'sem status');
      return { id: null, ok: false, problem: NOT_CONNECTED.includes(error.code) ? PROBLEM.PASSING : PROBLEM.UNKNOWN };
    }

    if (response.status < 400) {
      const id = response.data?.messages?.[0]?.id || null;

      if (id) {
        deliveries.sent(id, subject);
      }

      return { id, ok: true };
    }

    const { is_transient: isTransient, type, ...error } = response.data?.error || {};
    const code = Number(error.code) || 0;
    const problem = classify({ code, status: response.status, transient: isTransient === true, type });

    // O corpo da resposta pode repetir telefone e texto: só o status e o código do erro vão para o log.
    console.error('❌ WhatsApp recusou envio:', response.status, code || '', explain(code, type));

    if (problem === PROBLEM.CLOSED) {
      await windows?.close(phone);
    }

    return { id: null, ok: false, problem };
  }

  // Repete só o que é passageiro, poucas vezes e com espera crescente.
  async function insist(attempt) {
    let result = await attempt();

    for (const wait of REPLY_WAITS_MS) {
      if (result.problem !== PROBLEM.PASSING) {
        return result;
      }

      await pause(wait);
      result = await attempt();
    }

    return result;
  }

  // Dentro da janela, texto livre, com botões ou uma lista quando há respostas possíveis.
  async function sendFree(phone, message, extra) {
    const isReply = typeof extra === 'string' && extra !== '';
    const send = (content) => (isReply ? insist(() => post(phone, content)) : post(phone, content, subjectOf(extra)));
    const choices = isNotice(extra) ? choicesContent(message, extra) : null;
    let sent = choices ? await send(choices) : null;

    // O texto já traz as opções por escrito: vai quando não há o que tocar, ou quando a Meta não aceitou esse formato.
    if (!sent || sent.problem === PROBLEM.CONTENT || (sent.problem === PROBLEM.CLOSED && await isOpen(phone))) {
      // Quem mandou outra mensagem antes de ler esta resposta precisa saber a qual delas ela responde.
      const quote = isReply && windows?.hasNewer(phone, extra) ? { context: { message_id: extra } } : {};

      for (const [index, part] of splitText(message).entries()) {
        sent = await send({ ...textContent(part), ...(index ? {} : quote) });

        if (!sent.ok) {
          break;
        }
      }
    }

    return sent.ok ? { id: sent.id, ok: true } : notSent(REASON_OF[sent.problem]);
  }

  // Fora da janela, só um modelo aprovado. O que apenas chama a pessoa para a conversa não conta como aviso entregue: o
  // aviso continua esperando ela escrever.
  async function sendTemplate(phone, extra) {
    const template = isNotice(extra) ? templates.contentFor(extra) : null;

    if (!template || windows.isHeld(phone)) {
      console.log(`ℹ️ Fora das 24 horas${template ? ', e o último modelo para esta pessoa não saiu' : ' e sem modelo aprovado para isto'}: a mensagem não foi enviada.`);
      return notSent(REASON.CLOSED);
    }

    const sent = template.isWhole
      ? await post(phone, template.content, subjectOf(extra))
      : await windows.callOnce(phone, () => post(phone, template.content, 'chamado'));

    if (sent?.ok && template.isWhole) {
      return { id: sent.id, ok: true };
    }

    if (MAY_PASS.includes(sent?.problem)) {
      return notSent();
    }

    if (sent?.ok === false) {
      windows.hold(phone, sent.problem === PROBLEM.PERSON);
    }

    return notSent(REASON.CLOSED);
  }

  async function tracked(phone, message, extra) {
    if (!message) {
      console.log('⚠️ sendMessage chamado sem mensagem.');
      return notSent();
    }

    try {
      console.log(`📤 Tentando enviar para ${safeLog.maskPhone(phone)}: ${safeLog.logText(message)}`);

      return await isOpen(phone) ? await sendFree(phone, message, extra) : await sendTemplate(phone, extra);
    } catch (error) {
      console.error('Erro ao enviar msg:', errorSummary(error));
      return notSent();
    }
  }

  const sendMessage = Object.assign(async (phone, message, extra) => (await tracked(phone, message, extra)).ok, { tracked });

  // Os dois risquinhos azuis na mensagem da pessoa. É só um detalhe: se falhar, nada muda.
  async function markRead(messageId) {
    await request({ message_id: messageId, status: 'read' }).catch(() => null);
  }

  // Primeiro o endereço do arquivo (vale 5 minutos), depois o conteúdo, os dois com a chave.
  async function download(id) {
    const get = (url, options) => http.get(url, { headers, validateStatus: () => true, ...options });
    const failed = (status, problem = classify({ status })) => {
      console.error('❌ WhatsApp não entregou o arquivo:', status);
      return { ok: false, problem };
    };

    try {
      const info = await get(`${base}/${encodeURIComponent(id)}`, { timeout: 10000 });

      if (info.status !== 200) {
        return failed(info.status);
      }

      if (!/^https:\/\//i.test(info.data?.url || '') || Number(info.data.file_size) > MAX_MEDIA_BYTES) {
        return failed('grande demais ou sem endereço', PROBLEM.CONTENT);
      }

      const file = await get(info.data.url, { maxContentLength: MAX_MEDIA_BYTES, responseType: 'arraybuffer', timeout: 20000 });

      return file.status === 200
        ? { base64: Buffer.from(file.data).toString('base64'), mimeType: String(info.data.mime_type || ''), ok: true }
        : failed(file.status);
    } catch (error) {
      return failed(error.code || 'sem status', NOT_CONNECTED.includes(error.code) ? PROBLEM.PASSING : PROBLEM.UNKNOWN);
    }
  }

  async function fetchMedia(id) {
    const { base64, mimeType, ok } = await insist(() => download(id));

    return ok ? { base64, mimeType } : null;
  }

  return { fetchMedia, markRead, sendMessage, templateKinds: templates.kinds };
}

const listOf = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : []);

// `onStatus` recebe o que aconteceu com cada mensagem que saiu: { errorCode, id, phone, reason?, status, subject }. Uma
// falha nunca é repetida aqui: quem mandou o aviso é que sabe se ele ainda faz sentido.
function registerCloudWebhook({ app, client, cloud, deliveries = createDeliveryLog(), handleInbound, now = () => Date.now(), onStatus = () => null, windows = null }) {
  // Um item com defeito não leva os outros junto.
  async function eachAlone(items, handle) {
    for (const item of items) {
      try {
        await handle(item);
      } catch (error) {
        console.error('Erro no webhook do WhatsApp:', errorSummary(error));
      }
    }
  }

  async function takeStatus(status) {
    const news = deliveries.heard(status);

    if (!news) {
      return;
    }

    const phone = digitsOf(status.recipient_id);
    const problem = news.status === 'failed' ? classify({ code: news.errorCode }) : null;

    if (problem) {
      console.error('❌ O WhatsApp não entregou uma mensagem:', news.errorCode || 'sem código', explain(news.errorCode), String(news.subject || '').split(':')[0]);
    }

    if (problem === PROBLEM.CLOSED && phone) {
      await windows?.close(phone, Number(status.timestamp) * 1000);
    }

    // Só os modelos param. Quem está conversando com o bot continua recebendo as respostas.
    if (problem === PROBLEM.PERSON && phone) {
      windows?.hold(phone, true);
    }

    await onStatus({ ...news, phone, ...(REASON_OF[problem] ? { reason: REASON_OF[problem] } : {}) });
  }

  // Por que uma mensagem não é atendida. Vazio: ela segue para o bot.
  function problemOf(message) {
    if (!message.id || typeof message.id !== 'string') {
      return 'sem identificação';
    }

    if (message.group_id) {
      return 'de grupo';
    }

    // Quem usa um nome de usuário pode chegar sem o telefone, e é pelo telefone que o bot conhece cada pessoa.
    if (!digitsOf(message.from)) {
      return 'sem o telefone de quem mandou';
    }

    // A assinatura prova quem mandou, não quando: mensagem velha demais é cópia de um envio antigo.
    return now() - Number(message.timestamp) * 1000 < MAX_AGE_MS ? '' : 'antiga';
  }

  async function takeValue(value) {
    // Um app pode ter vários números: só o deste bot interessa.
    if (String(value.metadata?.phone_number_id || '') !== String(cloud.phoneNumberId)) {
      console.log('ℹ️ Evento de outro número ignorado.');
      return;
    }

    listOf(value.errors).forEach(({ code }) => console.error('❌ A Meta informou um problema na conta:', Number(code) || 'sem código', explain(Number(code))));
    await eachAlone(listOf(value.statuses), takeStatus);

    const messages = listOf(value.messages).filter((message) => {
      const problem = problemOf(message);

      if (problem) {
        console.log(`ℹ️ Mensagem ignorada: ${problem}.`);
      }

      return !problem;
    });

    // Todas contam antes de a primeira ser atendida, para a resposta de cada uma saber se já veio outra depois.
    messages.filter(({ type }) => FROM_PERSON.has(type)).forEach(({ from, id, timestamp }) => windows?.heard(from, Number(timestamp) * 1000, id));

    await eachAlone(messages, async (message) => {
      const inbound = toInbound(message, { botPhone: digitsOf(value.metadata.display_phone_number), fetchMedia: client.fetchMedia });

      if (!inbound) {
        console.log('ℹ️ Tipo de mensagem ignorado:', String(message.type || '').slice(0, 20));
        return;
      }

      if (cloud.markRead) {
        void client.markRead(message.id);
      }

      await handleInbound(inbound);
    });
  }

  app.get(WEBHOOK_PATH, (req, res) => {
    const matches = req.query['hub.mode'] === 'subscribe' && tokenMatches(cloud.verifyToken, String(req.query['hub.verify_token'] || ''));

    console.log(matches ? '✅ A Meta conferiu o endereço do webhook.' : '⚠️ Conferência do webhook recusada: o token não é o de WHATSAPP_CLOUD_VERIFY_TOKEN.');

    return matches ? res.status(200).type('text/plain').send(String(req.query['hub.challenge'] || '')) : res.sendStatus(403);
  });

  app.post(WEBHOOK_PATH, async (req, res) => {
    if (!validSignature(cloud.appSecret, req.rawBody, req.get('x-hub-signature-256'))) {
      console.warn('⚠️ Webhook do WhatsApp recusado: assinatura ausente ou inválida.');
      return res.sendStatus(401);
    }

    // A Meta espera a confirmação em poucos segundos; o trabalho segue depois dela.
    res.sendStatus(200);

    const changes = req.body?.object === 'whatsapp_business_account' ? listOf(req.body.entry).flatMap((entry) => listOf(entry.changes)) : [];

    await eachAlone(changes.filter(({ field, value }) => field === 'messages' && value && typeof value === 'object').map(({ value }) => value), takeValue);
  });
}

module.exports = { MAX_AGE_MS, MAX_TEXT, WEBHOOK_PATH, createCloudClient, registerCloudWebhook, splitText, validSignature };
