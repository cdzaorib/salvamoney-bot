'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');

// Assinatura dos webhooks do Pluggy: cabeçalho "X-Pluggy-Signature: t=<segundos>,v1=<hex>",
// onde v1 = HMAC-SHA256(segredo, "<t>." + corpo bruto da requisição).

const SIGNATURE_HEADER = 'x-pluggy-signature';
const DEFAULT_TOLERANCE_SECONDS = 300;
const TIMESTAMP = /^[1-9][0-9]{0,11}$/;
const HEX_SIGNATURE = /^[0-9a-fA-F]{64}$/;

function parseHeader(header) {
  let timestamp;
  let signature;

  for (const part of String(header).split(',')) {
    const separator = part.indexOf('=');

    if (separator <= 0) {
      return null;
    }

    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();

    if (key === 't') {
      if (timestamp !== undefined) {
        return null;
      }

      timestamp = value;
    } else if (key === 'v1') {
      if (signature !== undefined) {
        return null;
      }

      signature = value;
    }
  }

  if (!TIMESTAMP.test(timestamp || '') || !HEX_SIGNATURE.test(signature || '')) {
    return null;
  }

  return { signature: Buffer.from(signature, 'hex'), timestamp };
}

// Nunca lança: devolve { valid, reason } para o chamador registrar o motivo sem dados sensíveis.
function verifyPluggySignature({ header, now = new Date(), rawBody, secrets, toleranceSeconds = DEFAULT_TOLERANCE_SECONDS }) {
  const secretList = (Array.isArray(secrets) ? secrets : [secrets]).filter((secret) => typeof secret === 'string' && secret);

  if (!secretList.length) {
    return { reason: 'no_secret', valid: false };
  }

  if (!Buffer.isBuffer(rawBody) && typeof rawBody !== 'string') {
    return { reason: 'invalid_payload', valid: false };
  }

  if (typeof header !== 'string' || !header.trim()) {
    return { reason: 'missing_header', valid: false };
  }

  const parsed = parseHeader(header);

  if (!parsed) {
    return { reason: 'malformed_header', valid: false };
  }

  if (Math.abs(Math.floor(now.getTime() / 1000) - Number(parsed.timestamp)) > toleranceSeconds) {
    return { reason: 'timestamp_out_of_tolerance', valid: false };
  }

  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  // Compara com todos os segredos (rotação) sem interromper no primeiro acerto.
  const matched = secretList
    .map((secret) => createHmac('sha256', Buffer.from(secret, 'utf8')).update(`${parsed.timestamp}.`, 'utf8').update(body).digest())
    .map((expected) => expected.length === parsed.signature.length && timingSafeEqual(expected, parsed.signature))
    .some(Boolean);

  return matched ? { valid: true } : { reason: 'signature_mismatch', valid: false };
}

function signPluggyPayload({ rawBody, secret, timestamp }) {
  const signature = createHmac('sha256', Buffer.from(secret, 'utf8')).update(`${timestamp}.`, 'utf8').update(rawBody).digest('hex');

  return `t=${timestamp},v1=${signature}`;
}

module.exports = {
  SIGNATURE_HEADER,
  signPluggyPayload,
  verifyPluggySignature,
};
