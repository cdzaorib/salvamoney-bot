'use strict';

// O que abre alguma coisa nunca segue para um modelo de IA nem fica na conversa guardada: PIN de acesso,
// PIN de amizade, senha, código de aparelho, chave de acesso, token e link que leva um token.
//
// O normal é nenhum deles chegar aqui: o servidor responde essas mensagens sozinho e não as guarda. Esta é
// a última barreira, para quando a pessoa cola um segredo no meio de outra conversa.
//
// Um código de 6 dígitos solto, sem a palavra "código", "tag" ou "APP" por perto, é igual a um valor
// ("150000") e por isso passa.

const EDGE = '[\\p{L}\\p{N}]';
// As letras e os números de um PIN de amizade (src/social/friend-pin.js): sem vogais, 0, 1 nem L.
const FRIEND_CODE = `(?=${EDGE}{0,5}\\d)(?=${EDGE}{0,5}\\p{L})[2-9b-df-hjkmnp-tv-z]{6}`;

// Rodam primeiro: um pedaço de token pode parecer telefone ou documento para as outras regras.
const TOKENS = [
  // O token do link do painel e da conexão com o banco vem depois do "#".
  [/(https?:\/\/[^\s#]+)#[^\s]{16,}/gi, '$1#[oculto]'],
  [/([?&#](?:access_token|api_?key|code|key|password|secret|senha|sig|signature|token)=)[^\s&#]+/gi, '$1[oculto]'],
  [/(?<![\w-])(?:smk_|sk-|gsk_|AIza|EAA|whsec_|bearer\s+)[\w.-]{16,}/gi, '[chave]'],
  [/(?<![\w-])eyJ[\w-]+\.[\w-]+(?:\.[\w-]+)?/g, '[chave]'],
  // Uma chave Pix aleatória.
  [/(?<![\w-])[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}(?![\w-])/gi, '[chave]'],
  // Qualquer outra sequência longa que nenhuma palavra ou valor tem: maiúsculas, minúsculas e números juntos.
  [/(?<![\w-])(?=[\w-]*[a-z])(?=[\w-]*[A-Z])(?:(?=[\w-]*\d)[\w-]{20,}|[\w-]{32,})(?![\w-])/g, '[chave]'],
  [/(?<![\w-])(?=[\da-f]*\d)(?=[\da-f]*[a-f])[\da-f]{24,}(?![\w-])/gi, '[chave]'],
];

const CODES = [
  // APP-123456, o código que liga um aparelho à conta (src/platform/device-pairing.js).
  [/(?<!\p{L})(?:app|aplicativo)[\s:–—-]*\d{3}[\s–—-]?\d{3}(?!\d|\p{L})/giu, '[codigo]'],
  [/(?<!\p{L})(tag|c[oó]digo)((?:\s*[:#=]|\s+(?:é|eh|e))?\s*#?)\d{3}[\s-]?\d{3}(?!\d|\p{L}|[.,]\d)/giu, '$1$2[tag]'],
  [new RegExp(`(?<!${EDGE})SM[\\s–—-]*(?=${EDGE}*\\d)${EDGE}{6}(?!${EDGE})`, 'giu'), '[pin de amizade]'],
  [new RegExp(`(?<!\\p{L})(pin)(?!\\p{L})([^\\n]{0,30}?)(?<!${EDGE})${FRIEND_CODE}(?!${EDGE})`, 'giu'), '$1$2[pin de amizade]'],
  // Só o PIN de amizade na mensagem, sem o "SM".
  [new RegExp(`^([^\\p{L}\\p{N}]*)${FRIEND_CODE}([^\\p{L}\\p{N}]*)$`, 'iu'), '$1[pin de amizade]$2'],
  // "Troquei a senha e gastei 1500": o número depois de um verbo de dinheiro é um valor.
  [/(?<!\p{L})(pin|senha)(?!\p{L})((?:(?!gast|pag|compr|receb|ganh|cust)[^\d\n]){0,20})\d[\d\s.-]{2,10}\d(?!\d|\p{L})/giu, '$1$2[numero]'],
  // CVV também é o Centro de Valorização da Vida, que atende no 188: esse número precisa continuar legível.
  [/(?<!\p{L})(?!cvv(?:(?!cart)[^\d\n]){0,20}188(?!\d))(cvv|cvc|c[oó]digo de seguran[cç]a)(?!\p{L})([^\d\n]{0,20})\d{3,4}(?!\d|\p{L})/giu, '$1$2[numero]'],
  [/(?<!\p{L})(senha|password)(?!\p{L})([^\n]{0,30}?(?:\s(?:é|eh)\s+|[:=]\s*))(?!\[)\S{4,}/giu, '$1$2[senha]'],
  // O PIN de acesso tem 8 dígitos e pode vir em dois grupos, na linha de baixo da palavra "PIN".
  [/(?<!\p{L})(pin|senha|c[oó]digo|acesso)(?!\p{L})(\D{0,80})\d{4}[\s-]?\d{4}(?!\d|[.,]\d)/giu, '$1$2[numero]'],
  // Oito dígitos seguidos, sem nada que diga que é dinheiro.
  [/(?<!\d|\d[.,]|R\$\s?)\d{8}(?!\d|[.,]\d|\s*(?:reais|mil|conto|pila)\b)/gi, '[numero]'],
  [/(?<!\d[\s.-]?)\d(?:[\s.-]\d){7}(?![\s.-]?\d)/g, '[numero]'],
  // Só dois grupos de quatro na mensagem. Dois anos ("2025 2026") são um período.
  [/^(\D*)(?!20\d\d[\s-]20\d\d)\d{4}[\s-]\d{4}(\D*)$/, (match, before, after) => (/\p{L}/u.test(before + after) ? match : `${before}[numero]${after}`)],
];

const apply = (rules, text) => rules.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), String(text || ''));
const hideTokens = (text) => apply(TOKENS, text);
const hideCodes = (text) => apply(CODES, text);
const redactSecrets = (text) => hideCodes(hideTokens(text));

module.exports = { hideCodes, hideTokens, redactSecrets };
