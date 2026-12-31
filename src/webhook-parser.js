'use strict';

function createWebhookParser() {

  function normalizeEvent(body) {
    const raw = String(body?.event || '').toLowerCase();

    if (!raw) return 'messages.upsert';

    const map = {
      'messages_upsert': 'messages.upsert',
      'messages-upsert': 'messages.upsert',
      'messages.upsert': 'messages.upsert',
      'message': 'messages.upsert',
      'messages': 'messages.upsert',

      'chats.upsert': 'chats.upsert',
      'chat.upsert': 'chats.upsert',
      'chats': 'chats.upsert',
    };

    return map[raw] || raw;
  }

  function isSupportedMessageEvent(body) {
    const event = normalizeEvent(body);

    return [
      'messages.upsert',
      'chats.upsert',
    ].includes(event);
  }

  function getEvent(body) {
    return normalizeEvent(body);
  }

  function getEvolutionMsg(body) {
    return (body?.data || body)?.message || {};
  }

  // Fatura em CSV ou extrato em OFX: os dois documentos que o bot sabe abrir.
  function invoiceDocument(message) {
    const doc = message?.documentMessage || message?.documentWithCaptionMessage?.message?.documentMessage;
    const isOfx = doc && (/\.ofx$/i.test(doc.fileName || '') || /^application\/(?:x-)?ofx(?:;|$)/i.test(doc.mimetype || ''));
    const isCsv = doc && (/\.csv$/i.test(doc.fileName || '') || /^text\/csv(?:;|$)/i.test(doc.mimetype || ''));

    return isOfx || isCsv ? Object.assign(doc, { importType: isOfx ? 'statement-ofx' : 'invoice-csv' }) : null;
  }

  function getTextFromWebhook(body) {
    const msg = getEvolutionMsg(body);

    return (
      msg?.conversation ||
      msg?.extendedTextMessage?.text ||
      msg?.imageMessage?.caption ||
      msg?.videoMessage?.caption ||
      invoiceDocument(msg)?.caption ||
      ''
    );
  }

  function cleanPhoneNumber(value) {
    return String(value || '')
      .replace('@s.whatsapp.net', '')
      .replace('@lid', '')
      .replace(/\D/g, '');
  }

  // O WhatsApp às vezes manda um identificador interno (@lid) no lugar do número. Quando o número
  // vem junto, é ele que vale: a conta de cada pessoa é o número dela.
  function senderJid(key, data) {
    const jid = String(key?.remoteJid || '');

    if (!jid.endsWith('@lid')) {
      return jid;
    }

    return [key?.remoteJidAlt, key?.senderPn, data?.senderPn, key?.participantPn]
      .map((alt) => String(alt || ''))
      .find((alt) => alt.endsWith('@s.whatsapp.net')) || jid;
  }

  function getPhoneCandidatesFromWebhook(body) {
    const data = body?.data || body;
    const key = data?.key || body?.key || {};

    return {
      keyRemoteJid: cleanPhoneNumber(senderJid(key, data)),
      keyParticipant: cleanPhoneNumber(key?.participant),
      dataRemoteJid: cleanPhoneNumber(data?.remoteJid),
      dataSender: cleanPhoneNumber(data?.sender),
      bodyRemoteJid: cleanPhoneNumber(body?.remoteJid),
      bodySender: cleanPhoneNumber(body?.sender),
    };
  }

  function getPhoneFromWebhook(body) {
    const data = body?.data || body;
    const key = data?.key || body?.key || {};
    const candidates = getPhoneCandidatesFromWebhook(body);

    if (String(key?.remoteJid || '').includes('@g.us')) {
      return candidates.keyParticipant || candidates.dataSender || candidates.bodySender || '';
    }

    return (
      candidates.keyRemoteJid ||
      candidates.dataRemoteJid ||
      candidates.dataSender ||
      candidates.bodyRemoteJid ||
      candidates.bodySender ||
      ''
    );
  }

  // O número do próprio bot: a Evolution informa, em `sender`, a conta que recebeu a mensagem.
  function getBotPhoneFromWebhook(body) {
    const own = String(body?.data ? body?.sender || '' : '');
    const phone = own.endsWith('@s.whatsapp.net') ? cleanPhoneNumber(own.split(':')[0]) : '';

    return phone && phone !== getPhoneFromWebhook(body) ? phone : '';
  }

  function isFromMeWebhook(body) {
    return Boolean(body?.fromMe || (body?.data || body)?.key?.fromMe);
  }

  function isGroupWebhook(body) {
    if (body?.isGroup) return true;

    const jid = (body?.data || body)?.key?.remoteJid || (body?.data || body)?.remoteJid || '';
    return String(jid).includes('@g.us');
  }

  function getMessageId(body) {
    return body?.messageId || body?.id || body?.data?.key?.id || body?.key?.id;
  }

  // O id da mensagem que a pessoa citou ao responder. Vem junto do texto ou na raiz do evento.
  function getQuotedId(body) {
    const data = body?.data || body;
    const id = getEvolutionMsg(body)?.extendedTextMessage?.contextInfo?.stanzaId || data?.contextInfo?.stanzaId;

    return typeof id === 'string' ? id : '';
  }

  // Um contato compartilhado na conversa: o nome e o número de WhatsApp que vêm no cartão.
  function sharedContacts(message) {
    const cards = [message?.contactMessage, ...(message?.contactsArrayMessage?.contacts || [])].filter(Boolean);

    return cards.map((card) => {
      const vcard = String(card.vcard || '');
      const number = vcard.match(/waid=(\d{8,15})/i)?.[1] || cleanPhoneNumber(vcard.match(/^(?:item\d+\.)?TEL[^:\n]*:(.+)$/im)?.[1]);

      return { name: String(card.displayName || '').trim().slice(0, 60), phone: number };
    }).filter(({ phone }) => phone.length >= 8 && phone.length <= 15).slice(0, 5);
  }

  function getMediaInfo(body) {
    const data = body?.data || body;
    const msg = getEvolutionMsg(body);
    const contacts = sharedContacts(msg);

    if (contacts.length) {
      return { type: 'contact', base64: null, contacts, mediaUrl: null, mimeType: null };
    }

    const invoice = invoiceDocument(msg);
    if (invoice) {
      return {
        type: invoice.importType,
        base64: invoice.base64 || msg.base64 || data.base64 || body?.base64 || null,
        mediaUrl: null,
        mimeType: invoice.importType === 'statement-ofx' ? 'application/x-ofx' : 'text/csv',
      };
    }

    const audioMsg =
      msg?.audioMessage ||
      msg?.audio ||
      data?.audioMessage ||
      null;

    const imageMsg =
      msg?.imageMessage ||
      msg?.image ||
      data?.imageMessage ||
      null;

    const base64 =
      body?.base64 ||
      data?.base64 ||
      msg?.base64 ||
      msg?.mediaBase64 ||
      msg?.media ||
      audioMsg?.base64 ||
      audioMsg?.mediaBase64 ||
      audioMsg?.media ||
      imageMsg?.base64 ||
      imageMsg?.mediaBase64 ||
      imageMsg?.media ||
      null;

    const mediaUrl =
      body?.mediaUrl ||
      data?.mediaUrl ||
      msg?.mediaUrl ||
      msg?.url ||
      audioMsg?.url ||
      audioMsg?.mediaUrl ||
      imageMsg?.url ||
      imageMsg?.mediaUrl ||
      null;

    if (audioMsg) {
      return {
        type: 'audio',
        base64,
        mediaUrl,
        mimeType:
          audioMsg?.mimetype ||
          audioMsg?.mimeType ||
          msg?.mimetype ||
          data?.mimetype ||
          'audio/ogg',
      };
    }

    if (imageMsg) {
      return {
        type: 'image',
        base64,
        mediaUrl,
        mimeType:
          imageMsg?.mimetype ||
          imageMsg?.mimeType ||
          msg?.mimetype ||
          data?.mimetype ||
          'image/jpeg',
      };
    }

    return {
      type: null,
      base64: null,
      mediaUrl: null,
      mimeType: null,
    };
  }

  return {
    normalizeEvent,
    getBotPhoneFromWebhook,
    getEvent,
    getMediaInfo,
    getMessageId,
    getPhoneCandidatesFromWebhook,
    getPhoneFromWebhook,
    getQuotedId,
    getTextFromWebhook,
    isFromMeWebhook,
    isGroupWebhook,
    isSupportedMessageEvent,
  };
}

module.exports = {
  createWebhookParser,
};
