'use strict';

const { isAccountName } = require('../bank/classify');
const { VALUE_SLOT } = require('./command-builder');
const { MONEY_TEXT, normalizedCommand } = require('./finance-utils');

// O dinheiro que só muda de conta continua sendo da pessoa. Anotado como gasto, ele sairia do saldo duas vezes.
const MOVED = new RegExp(`^(?:(?:eu|hoje|ontem|ja) )*(transferi|passei|mandei|enviei|movi|coloquei|botei|depositei) (?:uns )?${MONEY_TEXT}(?: reais)?(?: (.+))?$`);
const OWN_ACCOUNT = /^(?:para|pra|pro|n[oa]|em) (?:a )?(?:(?:minha|outra) )+conta\b|^entre (?:as )?(?:minhas )?contas$|^de uma conta (?:para|pra) (?:a )?outra$/;
const FROM_TO = /^d[oae] (.{2,20}) (?:para|pra|pro) (?:o |a )?(.{2,20})$/;
const IN_THE_BANK = /^n[oa] (?:(?:minha )?conta(?: corrente)?|banco|caixa)$/;

function ownTransferReply(text) {
  const [, verb, where = ''] = normalizedCommand(text).match(MOVED) || [];
  const [, from, to] = where.match(FROM_TO) || [];

  if (IN_THE_BANK.test(where) || (verb === 'depositei' && !where)) {
    return {
      message: 'Depósito na sua conta não é gasto. 👍 Quanto você tem nela agora? Responda só o valor.',
      pending: { acao: 'valor', comando: `tenho ${VALUE_SLOT} na conta` },
    };
  }

  return OWN_ACCOUNT.test(where) || (from && isAccountName(from) && isAccountName(to))
    ? 'Esse dinheiro só mudou de conta, então não anotei como gasto. 👍'
    : null;
}

module.exports = { ownTransferReply };
