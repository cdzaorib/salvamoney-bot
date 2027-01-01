'use strict';

const { digitsOf } = require('../bot/phone');
const { fileKind } = require('../file-kind');

// Uma mensagem da Meta no formato que o bot entende, o mesmo da Evolution (ver inbound.js).
//
// Os tipos que são mesmo uma mensagem da pessoa, e por isso abrem a janela de 24 horas. Uma reação ou uma troca de
// número também chegam como "mensagem", mas a documentação não diz que valem: contam como se não valessem.
const FROM_PERSON = new Set(['audio', 'button', 'contacts', 'document', 'image', 'interactive', 'location', 'order', 'sticker', 'text', 'video']);

// Devolve null para o que o bot não trata: figurinha, vídeo, localização, reação.
function toInbound(message, { botPhone, fetchMedia }) {
  const base = {
    botPhone, messageId: message.id, phone: digitsOf(message.from), text: '',
    // A mensagem que a pessoa citou ao responder, ou aquela em que ela tocou no botão.
    ...(typeof message.context?.id === 'string' ? { quotedId: message.context.id } : {}),
  };
  // O arquivo não vem na mensagem. Ele é baixado só depois que uma entrega repetida foi descartada.
  const media = (type, item, mimeType) => ({
    ...base,
    loadMedia: async () => {
      const file = item?.id ? await fetchMedia(item.id) : null;

      return file && { base64: file.base64, mediaUrl: null, mimeType: mimeType || file.mimeType || item.mime_type, type };
    },
    text: String(item?.caption || ''),
  });

  if (message.type === 'text') {
    return { ...base, text: String(message.text?.body || '') };
  }

  if (message.type === 'audio' || message.type === 'image') {
    return media(message.type, message[message.type]);
  }

  if (message.type === 'document' && message.document?.id) {
    const kind = fileKind(message.document.filename, message.document.mime_type);

    // O que o bot não abre nem é baixado: ele só diz o que mandar no lugar.
    return kind.mimeType ? media(kind.type, message.document, kind.mimeType)
      : { ...base, mediaInfo: { base64: null, mediaUrl: null, mimeType: null, ...kind }, text: String(message.document.caption || '') };
  }

  // `interactive` é a resposta aos botões e às listas do bot; `button`, a dos botões de um modelo aprovado.
  if (message.type === 'interactive' || message.type === 'button') {
    const reply = message.interactive?.button_reply || message.interactive?.list_reply ||
      { id: message.button?.payload, title: message.button?.text };

    return { ...base, ...(reply.id ? { button: String(reply.id) } : {}), text: String(reply.title || '') };
  }

  if (message.type === 'contacts') {
    const contacts = (Array.isArray(message.contacts) ? message.contacts : []).map((card) => ({
      name: String(card?.name?.formatted_name || '').trim().slice(0, 60),
      phone: digitsOf(card?.phones?.[0]?.wa_id || card?.phones?.[0]?.phone),
    })).filter(({ phone }) => phone.length >= 8 && phone.length <= 15).slice(0, 5);

    return contacts.length ? { ...base, mediaInfo: { base64: null, contacts, mediaUrl: null, mimeType: null, type: 'contact' } } : null;
  }

  return null;
}

module.exports = { FROM_PERSON, toInbound };
