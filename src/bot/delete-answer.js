'use strict';

const { MONEY_TEXT, normalizedCommand, parsePositiveMoney } = require('./finance-utils');

const CANCEL = /^(?:cancela|cancelar|desfaz|desfazer|nao|n|nao quero|deixa|deixa pra la|desisti|nenhum|nenhuma|nenhum deles|nenhuma delas)$/;
const YES = /^(?:sim|s|ok|isso|claro|confirmo|confirmar|pode|pode sim|pode apagar|sim pode|sim pode apagar|apaga)$/;
const ORDINALS = ['primeir', 'segund', 'terceir', 'quart', 'quint'];
const CHOICE = new RegExp(`^(?:(?:o|a|opcao|numero|n) )?(?:(\\d{1,3})|(${ORDINALS.join('|')})[oa])$`);
const BY_VALUE = new RegExp(`^(?:o |a )?de (${MONEY_TEXT})(?: reais)?$`, 'i');
// "O de ontem" e "todos" falam da lista, mas não dizem qual item.
const POINTING = /^(?:[oa] d[eoa] .{1,25}|[oa]s (?:dois|duas|tres|\d)|tod[oa]s?|ambos|ambas|ess[ea]s?|tudo)$/;

// Resposta à pergunta "qual eu apago?". Null quando a pessoa mudou de assunto: a exclusão não
// fica esperando, senão um "1" solto apagaria um gasto mais tarde.
function parseDeleteAnswer(text, candidates = []) {
  const command = normalizedCommand(text);

  if (CANCEL.test(command)) {
    return { cancel: true };
  }

  if (YES.test(command)) {
    return { option: candidates.length === 1 ? 1 : null, yes: true };
  }

  const [, number, ordinal] = command.match(CHOICE) || [];

  if (number || ordinal) {
    return { option: number ? Number(number) : ORDINALS.indexOf(ordinal) + 1 };
  }

  const value = parsePositiveMoney((command.match(BY_VALUE) || [])[1]);
  const sameValue = candidates.filter((candidate) => value && Math.abs(Number(candidate.value) - value) < 0.01);

  if (sameValue.length === 1) {
    return { option: candidates.indexOf(sameValue[0]) + 1 };
  }

  return POINTING.test(command) || value ? { option: null } : null;
}

module.exports = { parseDeleteAnswer };
