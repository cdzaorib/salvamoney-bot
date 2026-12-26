'use strict';

const { normalizeText } = require('./text-utils');

const DELETE_VERB = /^(?:apag(?:ar|a|ue)|delet(?:ar|a|e)|exclu(?:ir|i|a)|remov(?:er|e|a)|desfaz(?:er)?|cancelar)\b/;
// Só a frase que fala do que acabou de ser lançado: "tem algo errado nos meus gastos?" é uma pergunta.
const WRONG_ENTRY = new RegExp('^(?:' + [
  '(?:eu )?(?:lancei|anotei|registrei|coloquei|marquei)(?: (?:isso|esse|este|o gasto|o valor|a compra))? (?:errado|duplicado|repetido|duas vezes)',
  '(?:(?:o |esse |este )?(?:valor|gasto|lancamento)|iss?o|esse|este)?(?: ?(?:esta|ta|foi|e|era|saiu|ficou))? ?(?:errado|duplicado|repetido)',
  '(?:(?:isso|esse|este|essa|esta) )?(?:eu )?ja tinha pago(?: .{1,40})?',
].join('|') + ')(?: (?:r\\$ ?)?\\d[\\d.,]*)?$');

function isCreateCodeCommand(message = '') {
  return /^(criar|gerar|novo)\s+(codigo|código)\b/i.test(message);
}

function isSwitchAccountCommand(message = '') {
  return /^(trocar|mudar)(\s+de)?\s+conta\b/i.test(message);
}

function extrairNomeDoCriarCodigo(message = '') {
  return message
    .replace(/^(criar|gerar|novo)\s+(codigo|código)\s*/i, '')
    .trim();
}

function isSummaryCommand(message) {
  return ['resumo', 'extrato', 'total'].includes(message) ||
    /quanto\s+(eu\s+)?gastei|gastos?\s+do\s+m[eê]s/i.test(message);
}

function isTodayCommand(message) {
  return ['hoje', 'resumo hoje', 'gastos hoje', 'gastei hoje'].includes(message) ||
    /quanto\s+(eu\s+)?gastei\s+hoje/i.test(message);
}

function isListCommand(message) {
  return ['lista', 'listar', 'ultimos gastos', 'últimos gastos'].includes(message) ||
    /^(listar|mostrar|ver)\s+(meus\s+)?gastos\b/i.test(message);
}

// "CANCELAR" responde às perguntas do bot. Sem nenhuma em aberto, não é um pedido para apagar.
function isCancelCommand(message) {
  return /^cancela(?:r|do)?[.!]*$/.test(normalizeText(message).trim());
}

function isDeleteCommand(message) {
  const command = normalizeText(message).trim().replace(/[.!]+$/, '');

  return DELETE_VERB.test(command) || WRONG_ENTRY.test(command);
}

function isParcelamento(message) {
  // "2x pizza 40" são duas pizzas. "Geladeira 2500 10x" e "seguro 12x 150" são parcelas.
  return /parcelei|parcelad[oa]|\bem\s+\d+\s*(?:x|vezes|parcelas)\b|\b\d+\s*(?:x|vezes|parcelas)\s+de\s+(?:r\$\s*)?\d|\b\d+\s*x\s+(?:de\b|sem juros|(?:r\$\s*)?\d)|\d(?:\s+reais)?\s+\d+\s*x$/i.test(message);
}

// "Parcelei em 3x" sem o valor: vale perguntar. "Dá pra comprar em 10x?" é outra conversa.
function isInstallmentAttempt(message) {
  return /^(?:(?:eu|ontem|hoje|ja) )*(?:parcelei|comprei|paguei|gastei)\b[^?]*$/.test(normalizeText(message).trim());
}

module.exports = {
  extrairNomeDoCriarCodigo,
  isCancelCommand,
  isCreateCodeCommand,
  isDeleteCommand,
  isInstallmentAttempt,
  isListCommand,
  isParcelamento,
  isSummaryCommand,
  isSwitchAccountCommand,
  isTodayCommand,
};
