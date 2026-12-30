'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWebhookParser } = require('../src/webhook-parser');

const evolution = createWebhookParser();

function evolutionText(event = 'messages.upsert') {
  return {
    event,
    data: {
      key: {
        id: 'message-1',
        remoteJid: '5511987654321@s.whatsapp.net',
      },
      message: {
        conversation: 'almoco 35',
      },
    },
  };
}

test('Evolution messages.upsert payload is accepted and parsed', () => {
  const payload = evolutionText('messages.upsert');

  assert.equal(evolution.isSupportedMessageEvent(payload), true);
  assert.equal(evolution.getTextFromWebhook(payload), 'almoco 35');
  assert.equal(evolution.getMessageId(payload), 'message-1');
});

test('Evolution MESSAGES_UPSERT payload keeps the accepted event behavior', () => {
  const payload = evolutionText('MESSAGES_UPSERT');

  assert.equal(evolution.isSupportedMessageEvent(payload), true);
  assert.equal(evolution.getTextFromWebhook(payload), 'almoco 35');
});

test('audio payload extracts media info', () => {
  const payload = {
    data: {
      message: {
        audioMessage: {
          mediaBase64: 'audio-base64',
          mimetype: 'audio/ogg; codecs=opus',
          url: 'https://media.example/audio',
        },
      },
    },
  };

  assert.deepEqual(evolution.getMediaInfo(payload), {
    type: 'audio',
    base64: 'audio-base64',
    mediaUrl: 'https://media.example/audio',
    mimeType: 'audio/ogg; codecs=opus',
  });
});

test('image payload extracts media info and caption', () => {
  const payload = {
    data: {
      message: {
        imageMessage: {
          caption: 'mercado 45',
          base64: 'image-base64',
          mimetype: 'image/jpeg',
          mediaUrl: 'https://media.example/image',
        },
      },
    },
  };

  assert.equal(evolution.getTextFromWebhook(payload), 'mercado 45');
  assert.deepEqual(evolution.getMediaInfo(payload), {
    type: 'image',
    base64: 'image-base64',
    mediaUrl: 'https://media.example/image',
    mimeType: 'image/jpeg',
  });
});

test('fromMe payload is marked to be ignored', () => {
  assert.equal(evolution.isFromMeWebhook({
    data: {
      key: {
        fromMe: true,
      },
    },
  }), true);
});

test('group payload is marked to be ignored', () => {
  assert.equal(evolution.isGroupWebhook({
    data: {
      key: {
        remoteJid: '120363000000000000@g.us',
      },
    },
  }), true);
});

test('Evolution extracts contact from key.remoteJid before instance numbers', () => {
  const payload = {
    data: {
      key: {
        remoteJid: '5511987654321@s.whatsapp.net',
      },
      sender: '5511900000000@s.whatsapp.net',
    },
    phone: '5511900000000',
    sender: '5511900000000',
  };

  assert.equal(evolution.getPhoneFromWebhook(payload), '5511987654321');
});

test('Evolution group phone uses key.participant for the sender candidate', () => {
  const payload = {
    data: {
      key: {
        remoteJid: '120363000000000000@g.us',
        participant: '5511977777777@s.whatsapp.net',
      },
    },
  };

  assert.equal(evolution.getPhoneCandidatesFromWebhook(payload).keyParticipant, '5511977777777');
  assert.equal(evolution.getPhoneFromWebhook(payload), '5511977777777');
});

test('quando o WhatsApp manda um identificador interno, vale o número que vem junto', () => {
  const lid = (key, data = {}) => ({ data: { key: { id: 'A1', remoteJid: '123456789012345@lid', ...key }, message: { conversation: 'oi' }, ...data } });

  assert.equal(evolution.getPhoneFromWebhook(lid({ remoteJidAlt: '5511987654321@s.whatsapp.net' })), '5511987654321');
  assert.equal(evolution.getPhoneFromWebhook(lid({ senderPn: '5511987654321@s.whatsapp.net' })), '5511987654321');
  assert.equal(evolution.getPhoneFromWebhook(lid({}, { senderPn: '5511987654321@s.whatsapp.net' })), '5511987654321');
  // Sem o número, sobra o identificador: a conversa continua, com a conta ligada a ele.
  assert.equal(evolution.getPhoneFromWebhook(lid({})), '123456789012345');
  assert.equal(evolution.getPhoneFromWebhook(lid({ remoteJidAlt: '999@lid' })), '123456789012345');
});

test('o número do próprio bot vem da instância que recebeu a mensagem', () => {
  const from = (sender, remoteJid = '5511987654321@s.whatsapp.net') => ({ data: { key: { id: 'A1', remoteJid }, message: { conversation: 'oi' } }, event: 'messages.upsert', sender });

  assert.equal(evolution.getBotPhoneFromWebhook(from('5511900001234@s.whatsapp.net')), '5511900001234');
  assert.equal(evolution.getBotPhoneFromWebhook(from('5511900001234:12@s.whatsapp.net')), '5511900001234');
  assert.equal(evolution.getPhoneFromWebhook(from('5511900001234@s.whatsapp.net')), '5511987654321', 'quem escreveu continua sendo a pessoa');
  // Nada de adivinhar: sem o número, igual ao de quem escreveu ou fora do formato, fica vazio.
  assert.equal(evolution.getBotPhoneFromWebhook(from(undefined)), '');
  assert.equal(evolution.getBotPhoneFromWebhook(from('5511987654321@s.whatsapp.net')), '');
  assert.equal(evolution.getBotPhoneFromWebhook(from('123456789@lid')), '');
  assert.equal(evolution.getBotPhoneFromWebhook({ key: { remoteJid: '5511987654321@s.whatsapp.net' }, sender: '5511900001234@s.whatsapp.net' }), '');
});

test('um contato compartilhado chega com o nome e o número de WhatsApp do cartão', () => {
  const vcard = (lines) => ['BEGIN:VCARD', 'VERSION:3.0', ...lines, 'END:VCARD'].join('\n');
  const one = { data: { key: { id: 'A1', remoteJid: '5511987654321@s.whatsapp.net' }, message: {
    contactMessage: { displayName: 'Carlos Lima', vcard: vcard(['FN:Carlos Lima', 'TEL;type=CELL;type=VOICE;waid=5511922222222:+55 11 92222-2222']) },
  } } };

  assert.deepEqual(evolution.getMediaInfo(one), { base64: null, contacts: [{ name: 'Carlos Lima', phone: '5511922222222' }], mediaUrl: null, mimeType: null, type: 'contact' });

  const many = { data: { message: { contactsArrayMessage: { contacts: [
    { displayName: 'Bia', vcard: vcard(['item1.TEL:+55 (11) 93333-3333']) },
    { displayName: 'Sem número', vcard: vcard(['FN:Sem número']) },
  ] } } } };

  assert.deepEqual(evolution.getMediaInfo(many).contacts, [{ name: 'Bia', phone: '5511933333333' }]);
  assert.equal(evolution.getMediaInfo({ data: { message: { contactMessage: { displayName: 'Vazio', vcard: '' } } } }).type, null);
});

test('a mensagem citada na resposta é reconhecida nos dois formatos da Evolution', () => {
  const data = { key: { id: 'm2', remoteJid: '5511987654321@s.whatsapp.net' } };
  const quoted = { stanzaId: 'AVISO-1' };

  assert.equal(evolution.getQuotedId({ data: { ...data, message: { extendedTextMessage: { contextInfo: quoted, text: 'aceito' } } }, event: 'messages.upsert' }), 'AVISO-1');
  assert.equal(evolution.getQuotedId({ data: { ...data, contextInfo: quoted, message: { conversation: 'aceito' } }, event: 'messages.upsert' }), 'AVISO-1');
  assert.equal(evolution.getQuotedId(evolutionText()), '');
  assert.equal(evolution.getQuotedId({ data: { ...data, contextInfo: { stanzaId: { a: 1 } }, message: { conversation: 'oi' } } }), '', 'só um texto vale como id');
  assert.equal(evolution.getQuotedId({}), '');
});
