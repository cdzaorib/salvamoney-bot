'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');

// Verificação de webhook assinado, no esquema "t=<instante>,v1=<hex>": a assinatura é o
// HMAC-SHA256 da string `${t}.${corpo}`, com o segredo combinado, calculado sobre os bytes do corpo
// EXATAMENTE como chegaram (montar o JSON de novo muda os bytes e a assinatura deixa de bater).
// É o esquema que o guia do Banco MCP descreve para o cabeçalho X-MCP-Signature.
const TOLERANCE_MS = 5 * 60 * 1000;
const MAX_SIGNATURES = 5;

function parseSignatureHeader(header) {
  if (typeof header !== 'string' || header.length > 600) {
    return null;
  }

  const pairs = header.split(',').map((part) => {
    const index = part.indexOf('=');

    return index > 0 ? [part.slice(0, index).trim(), part.slice(index + 1).trim()] : null;
  }).filter(Boolean);
  const times = pairs.filter(([key]) => key === 't').map(([, value]) => value);
  const signatures = pairs.filter(([key]) => key === 'v1').map(([, value]) => value.toLowerCase());

  // Um instante só, e ao menos uma assinatura com cara de SHA-256 em hexadecimal.
  if (times.length !== 1 || !/^\d{10,16}$/.test(times[0]) || !signatures.length || signatures.length > MAX_SIGNATURES ||
      !signatures.every((value) => /^[0-9a-f]{64}$/.test(value))) {
    return null;
  }

  return { signatures, t: times[0] };
}

// O exemplo do guia usa milissegundos, mas a unidade não é dita em lugar nenhum. Um instante com
// até 11 dígitos só faz sentido em segundos; a assinatura cobre o texto de `t` do jeito que veio.
function instantOf(t) {
  return t.length <= 11 ? Number(t) * 1000 : Number(t);
}

// { ok: true, id, at } ou { ok: false, reason }. `id` identifica a entrega: a mesma entrega
// repetida tem a mesma assinatura, e quem não tem o segredo não consegue fabricar outra.
function verifySignedWebhook({ header, now = new Date(), rawBody, secret, toleranceMs = TOLERANCE_MS }) {
  // Sem segredo combinado não há como saber quem mandou: nada é aceito.
  if (typeof secret !== 'string' || secret.length < 16) {
    return { ok: false, reason: 'sem_segredo' };
  }

  if (!Buffer.isBuffer(rawBody) || !rawBody.length) {
    return { ok: false, reason: 'sem_corpo' };
  }

  const parsed = parseSignatureHeader(header);

  if (!parsed) {
    return { ok: false, reason: 'assinatura_ausente' };
  }

  const expected = createHmac('sha256', secret).update(`${parsed.t}.`).update(rawBody).digest();
  const match = parsed.signatures.find((signature) => timingSafeEqual(Buffer.from(signature, 'hex'), expected));

  if (!match) {
    return { ok: false, reason: 'assinatura_invalida' };
  }

  // Só depois de saber que a assinatura é boa: uma entrega velha demais é uma repetição.
  const at = instantOf(parsed.t);

  if (!Number.isFinite(at) || Math.abs(now.getTime() - at) > toleranceMs) {
    return { ok: false, reason: 'fora_da_janela' };
  }

  return { at: new Date(at).toISOString(), id: match, ok: true };
}

// Para os testes e para quem precisar assinar uma entrega de mentira.
function signWebhook({ at = Date.now(), rawBody, secret }) {
  const t = String(at);

  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex')}`;
}

module.exports = { TOLERANCE_MS, parseSignatureHeader, signWebhook, verifySignedWebhook };
