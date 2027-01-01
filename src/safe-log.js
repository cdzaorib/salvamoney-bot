'use strict';

const { hasAmount, plainAmounts } = require('./bot/amount-text');

const FRIEND_PIN = /(?<![\p{L}\p{N}])SM[\s–—-]*(?=[\p{L}\p{N}]*\d)[\p{L}\p{N}]{6}(?![\p{L}\p{N}])/giu;
// Oito algarismos, juntos ou em dois grupos de quatro.
const ACCESS_PIN = /(?<![\d.,])\d{4}[ -]?\d{4}(?![\d.,]*\d)/g;

// Nem o log detalhado mostra valor, saldo, fatura, tag ou código. Uma frase curta fica com "•" no lugar dos
// algarismos, o que ainda explica por que o bot entendeu ou não. Resposta com dinheiro e lista somem inteiras.
function withoutNumbers(text) {
  if (!hasAmount(text)) {
    return text;
  }

  const masked = plainAmounts(text).replace(/\d/g, '•');

  return /R\$|\n/.test(text) || hasAmount(masked) ? '[dados financeiros]' : masked;
}

function createSafeLog(logSensitiveData) {
  function maskPhone(value) {
    const phone = String(value || '');

    if (logSensitiveData || !phone) {
      return phone;
    }

    const visible = phone.slice(-4);

    return `${'*'.repeat(Math.max(phone.length - visible.length, 0))}${visible}`;
  }

  function logText(value, limit = 120) {
    // O segredo do link do painel, o PIN de acesso e o de amizade não vão para o log nem com o log detalhado ligado.
    const text = String(value || '').replace(/(\/painel)#[\w-]+/g, '$1#[oculto]').replace(FRIEND_PIN, 'SM-••••••').replace(ACCESS_PIN, '••••••••');

    if (!text) {
      return '';
    }

    if (!logSensitiveData) {
      return `[${text.length} chars]`;
    }

    return withoutNumbers(text).slice(0, limit);
  }

  function logMediaUrl(value) {
    if (!value) {
      return '';
    }

    return logSensitiveData ? String(value) : '[media-url]';
  }

  function logPhoneCandidates(candidates) {
    return Object.fromEntries(
      Object.entries(candidates || {}).map(([key, value]) => [key, maskPhone(value)])
    );
  }

  return {
    logMediaUrl,
    logPhoneCandidates,
    logText,
    maskPhone,
  };
}

module.exports = {
  createSafeLog,
};
