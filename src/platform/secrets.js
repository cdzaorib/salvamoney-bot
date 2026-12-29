'use strict';

const { createHash, randomBytes, randomInt, timingSafeEqual } = require('node:crypto');

// Segredos da plataforma (sessão de aparelho, pareamento) são sorteados aqui e nunca ficam
// guardados como vieram: o banco só tem o resumo (SHA-256) deles.
const TOKEN = /^[\w-]{43}$/;

function newToken() {
  return randomBytes(32).toString('base64url');
}

function newId() {
  return randomBytes(12).toString('hex');
}

// Seis dígitos, sorteados sem viés. Serve para a pessoa digitar; não é segredo suficiente sozinho.
function newCode() {
  return String(randomInt(0, 1000000)).padStart(6, '0');
}

function hashOf(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function sameHash(expected, value) {
  const a = Buffer.from(String(expected || ''), 'hex');
  const b = Buffer.from(hashOf(value), 'hex');

  return a.length === b.length && timingSafeEqual(a, b);
}

module.exports = { TOKEN, hashOf, newCode, newId, newToken, sameHash };
