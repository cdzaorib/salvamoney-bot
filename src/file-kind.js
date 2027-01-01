'use strict';

// O que fazer com um documento recebido, pelo nome e pelo tipo que o WhatsApp informa. O conteúdo é conferido depois.
// CSV e OFX são lidos. Os outros chegam só com o nome do problema, sem o arquivo, para o bot dizer o que mandar no lugar.
const KINDS = [
  [/\.ofx$/i, /^application\/(?:x-)?ofx(?:;|$)/i, { mimeType: 'application/x-ofx', type: 'statement-ofx' }],
  [/\.(?:csv|txt)$/i, /^text\/(?:csv|comma-separated-values|plain)(?:;|$)/i, { mimeType: 'text/csv', type: 'invoice-csv' }],
  [/\.pdf$/i, /^application\/pdf(?:;|$)/i, { fileKind: 'pdf', type: 'file-unsupported' }],
  [/\.xls[xmb]?$/i, /^application\/vnd\.(?:ms-excel|openxmlformats-officedocument\.spreadsheetml)/i, { fileKind: 'excel', type: 'file-unsupported' }],
];

function fileKind(name, mimeType) {
  const [, , found] = KINDS.find(([extension]) => extension.test(name || '')) || KINDS.find(([, type]) => type.test(mimeType || '')) || [];

  return found || { fileKind: 'outro', type: 'file-unsupported' };
}

module.exports = { fileKind };
