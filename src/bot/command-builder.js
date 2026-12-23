'use strict';

const { parseAnnualExpense } = require('./annual-expense');
const { MONTH_NAMES } = require('./date-text');
const { formatDateBr, roundMoney } = require('./finance-utils');
const { parseFixedExpense } = require('./fixed-expense-service');
const { parseGoalCommand } = require('./goals');

// Monta comandos do bot a partir de dados já conferidos. Cada um é lido de volta: se o bot não
// entender exatamente a mesma coisa, o comando não sai daqui.

function plainValue(value) {
  return String(roundMoney(value)).replace('.', ',');
}

function goalCommand({ nome, prazo = null, valor }, today) {
  const command = `criar meta ${nome} ${plainValue(valor)}${prazo ? ` até ${formatDateBr(prazo)}` : ''}`;
  const parsed = parseGoalCommand(command, today);

  return parsed?.action === 'save' && parsed.nome === nome && parsed.valor === roundMoney(valor) && parsed.prazo === prazo && !parsed.person
    ? command
    : null;
}

function annualCommand({ dia = null, mes, nome, valor }) {
  const command = `despesa anual ${nome} ${plainValue(valor)} ${dia ? `dia ${dia}/${mes}` : `em ${MONTH_NAMES[mes - 1]}`}`;
  const parsed = parseAnnualExpense(command);

  return parsed?.nome === nome && parsed.valor === roundMoney(valor) && parsed.mes === mes && (!dia || parsed.dia === dia) ? command : null;
}

function fixedCommand({ dia, nome, valor }) {
  const command = `gasto fixo ${nome} ${plainValue(valor)} dia ${dia}`;
  const parsed = parseFixedExpense(command);

  return parsed?.desc === nome && parsed.value === roundMoney(valor) && parsed.dia === dia ? command : null;
}

module.exports = { annualCommand, fixedCommand, goalCommand, plainValue };
