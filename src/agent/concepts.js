'use strict';

const { foldText } = require('../ai/privacy');

// "O que é amortização?": uma pergunta sobre um termo tem a mesma resposta para qualquer pessoa. Por isso
// ela pode ir para o modelo barato, sem a conversa e sem dado nenhum, e a explicação pode ser guardada e
// servir para a próxima pessoa que perguntar (src/ai/answer-cache.js). Os termos que o sistema já explica
// sozinho (src/bot/education-topics.js) nem chegam aqui.
//
// Só vale quando a mensagem inteira é a pergunta e nada nela aponta para alguém ou para a conversa.
const QUESTION = /^\s*(?:e\s+)?(?:o que|oq|o q|que)\s+(?:e|eh|sao|significa|quer dizer)\s+(?:(?:o|a|os|as|um|uma)\s+)?([a-z][a-z-]*(?:\s+[a-z][a-z-]*){0,5})\s*[?!.]*\s*$/d;
const MAX_TERM = 50;
// Palavras que fazem a resposta depender de quem pergunta, do momento ou do próprio aplicativo.
const NOT_A_TERM = new Set((
  'eu mim me voce vc voces vcs ele ela eles elas gente nos nosso nossa meu minha meus minhas seu sua seus suas teu tua dele dela ' +
  'isso isto aquilo esse essa esses essas este esta aquele aquela aqui ai la hoje ontem amanha agora mes semana ano ' +
  'melhor pior mais menos certo errado preciso devo posso quero tenho vou faz fazer que quem qual quando quanto como onde porque ' +
  'salvamoney bot app aplicativo painel comando memoria pin tag codigo plano'
).split(' '));

// O termo perguntado, com os acentos que a pessoa usou, ou null.
function conceptIn(text) {
  const typed = String(text || '');
  const match = foldText(typed).match(QUESTION);

  if (!match || match[1].length > MAX_TERM || match[1].split(/[\s-]+/).some((word) => NOT_A_TERM.has(word))) {
    return null;
  }

  const [start, end] = match.indices[1];

  return Array.from(typed).slice(start, end).join('').replace(/\s+/g, ' ').toLowerCase();
}

module.exports = { conceptIn };
