'use strict';

const express = require('express');
const { createSendMessage } = require('../providers/whatsapp');
const { createDeliveryLog } = require('./cloud-deliveries');
const { createWindowTracker } = require('./cloud-window');
const { WEBHOOK_PATH, createCloudClient, registerCloudWebhook } = require('./whatsapp-cloud');

// O canal do WhatsApp, com o provedor escolhido em WHATSAPP_PROVIDER:
// - evolution (padrão): a Evolution API, como sempre foi;
// - cloud: a API oficial do WhatsApp, da Meta.
//
// Os dois cumprem o mesmo contrato, e o resto do bot não sabe qual está ligado:
//
//   sendMessage(telefone, texto, extra)           → true ou false: saiu?
//   sendMessage.tracked(telefone, texto, extra)   → { id, ok, reason? }
//   registerWebhook({ app, handleInbound, onStatus })
//   name, capabilities                            → só para o log e a conferência da configuração
//
// `texto` é a mensagem completa, sempre com as opções numeradas, para quem não vê botões. `extra` é opcional:
// - um texto: o id da mensagem que está sendo respondida;
// - um objeto, em um aviso do bot: { buttons: [{ id, title }], text, kind?, params? }. `text` é a mensagem sem as
//   opções; `kind` e `params` dizem o assunto e os dados (quem, valor, conta) para um modelo aprovado. O valor só vai
//   quando o aviso é mesmo uma conta nova, um lembrete ou um pagamento: um pedido para mudar o valor tem os mesmos botões.
// `reason` só aparece quando repetir a mesma mensagem não adianta: 'fora_da_janela' (pode sair assim que a pessoa escrever)
// ou 'recusada' (não vai sair). Sem ele, a falha é passageira ou da conta, e vale tentar mais tarde.
//
// Uma mensagem recebida segue para `handleInbound` (ver inbound.js). `onStatus` conta o que houve com cada mensagem que
// saiu, quando o provedor informa: { errorCode, id, phone, reason?, status, subject }.
const EVOLUTION = { buttons: false, deliveryStatus: false, lists: false, sessionWindow: false, templates: false };
// A Meta diz que um webhook chega a 3 MB. Os arquivos não vêm nele, só o id de cada um.
const CLOUD_BODY_LIMIT = '4mb';

function createWhatsAppChannel({ config, db = null, firebaseOps = null, http, now = () => Date.now(), safeLog }) {
  if (config.whatsapp.provider !== 'cloud') {
    return { capabilities: EVOLUTION, name: 'evolution', registerWebhook() {}, sendMessage: createSendMessage(config, safeLog) };
  }

  const { cloud } = config.whatsapp;
  const deliveries = createDeliveryLog();
  const windows = createWindowTracker({ db, firebaseOps, now });
  const client = createCloudClient({ cloud, deliveries, http, safeLog, windows });

  return {
    capabilities: { buttons: true, deliveryStatus: true, lists: true, sessionWindow: true, templates: client.templateKinds.length > 0 },
    name: 'cloud',
    registerWebhook: ({ app, handleInbound, onStatus }) => registerCloudWebhook({ app, client, cloud, deliveries, handleInbound, now, onStatus, windows }),
    sendMessage: client.sendMessage,
  };
}

// O Express atende o mesmo endereço com uma barra no fim ou em maiúsculas, e a comparação aqui precisa acompanhar: sem o
// corpo guardado, toda mensagem seria recusada por falta de assinatura.
const isCloudWebhook = ({ path }) => path.replace(/\/+$/, '').toLowerCase() === WEBHOOK_PATH;

// O corpo exato do pedido, que a assinatura da Meta cobre. Só é guardado para o webhook dela.
function keepRawBody(req, _res, buffer) {
  if (isCloudWebhook(req)) {
    req.rawBody = buffer;
  }
}

// Lê o corpo dos webhooks. O da Meta tem um limite próprio, menor, e um corpo com defeito ali só recebe o código do erro:
// ele ainda não teve a assinatura conferida, e nada dele deve ir para o log nem voltar na resposta.
function createWebhookJson({ limit }) {
  const common = express.json({ limit });
  const signed = express.json({ limit: CLOUD_BODY_LIMIT, verify: keepRawBody });

  return (req, res, next) => (isCloudWebhook(req)
    ? signed(req, res, (error) => (error ? res.sendStatus(error.status || 400) : next()))
    : common(req, res, next));
}

module.exports = { createWebhookJson, createWhatsAppChannel, keepRawBody };
