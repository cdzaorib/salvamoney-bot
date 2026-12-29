'use strict';

const { parseAlertCommand } = require('./alert-service');
const { parseAnnualExpense } = require('./annual-expense');
const { readCardTalk } = require('./card-talk');
const { parseCategoryCommand } = require('./category-command');
const { MONTH_NAMES } = require('./date-text');
const { MEANS_LATEST } = require('./expense-service');
const { formatDateBr, normalizedCommand, plainValue, roundMoney } = require('./finance-utils');
const { parseFinancialProfileCommand } = require('./financial-profile-service');
const { parseFixedExpense } = require('./fixed-expense-service');
const { parseFreeBalanceCommand } = require('./free-balance-service');
const { parseGoalCommand } = require('./goals');
const { parseSavingsCommand } = require('./savings-advice-service');

// O lugar do valor em um comando que ainda espera por ele.
const VALUE_SLOT = '{valor}';

// Monta comandos do bot a partir de dados já conferidos. Cada um é lido de volta: se o bot não
// entender exatamente a mesma coisa, o comando não sai daqui.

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

function incomeCommand({ dia = null, valor = null }) {
  const command = ['recebo', valor && plainValue(valor), dia ? `todo dia ${dia}` : 'por mês'].filter(Boolean).join(' ');
  const { action, fields = {} } = parseFinancialProfileCommand(command) || {};

  return action === 'update' && (fields.rendaMensal ?? null) === (valor && roundMoney(valor)) && (fields.diaRecebimento ?? null) === dia ? command : null;
}

function balanceCommand(valor) {
  const command = `meu saldo é ${plainValue(valor)}`;
  const parsed = parseFreeBalanceCommand(command);

  return parsed?.action === 'inform' && parsed.value === roundMoney(valor) ? command : null;
}

function invoiceCommand({ dia = null, nome = '', valor }, today) {
  const command = `fatura${nome ? ` do ${nome}` : ''} está em ${plainValue(valor)}${dia ? ` e vence dia ${dia}` : ''}`;
  const parsed = readCardTalk(command, today);

  return parsed?.amount === roundMoney(valor) && parsed.dueDay === dia && parsed.name === normalizedCommand(nome) ? command : null;
}

function savedCommand({ nome = '', valor }) {
  const command = `guardei ${plainValue(valor)}${nome ? ` para ${nome}` : ''}`;
  const parsed = parseSavingsCommand(command);

  return parsed?.action === 'saved' && parsed.value === roundMoney(valor) && parsed.target === normalizedCommand(nome) ? command : null;
}

function monthlyGoalCommand(valor) {
  const command = `guardar ${plainValue(valor)} por mês`;
  const parsed = parseSavingsCommand(command);

  return parsed?.action === 'goal' && parsed.value === roundMoney(valor) ? command : null;
}

// Serve para a categoria e para o valor: "mover uber para Trabalho" e "mudar uber para 30".
function moveCommand(verb, nome, destination) {
  const command = `${verb} ${nome} para ${destination}`;
  const parsed = parseCategoryCommand(command);

  return parsed?.action === 'move' && parsed.target === nome && parsed.name === destination ? command : null;
}

function categoryCommand({ categoria, nome }) {
  return moveCommand('mover', nome, categoria);
}

function valueCommand({ nome, valor }) {
  return moveCommand('mudar', nome, plainValue(valor));
}

// A categoria pode ser uma palavra dela: "mercado" é Alimentação. Volta a que vai ser usada, ou o motivo da recusa.
function limitCommand({ categoria = null, valor }, customCategories) {
  const command = `me avise quando eu gastar mais de ${plainValue(valor)} ${categoria ? `com ${categoria}` : 'no mês'}`;
  const { alerta, error = null } = parseAlertCommand(command, customCategories) || {};

  return alerta?.limite === roundMoney(valor) && Boolean(alerta.categoria) === Boolean(categoria)
    ? { categoria: alerta.categoria || null, command }
    : { command: null, error };
}

// Sempre com o nome, para cair na lista de escolha. "Apagar último" apagaria na hora.
function deleteCommand(nome) {
  const command = `apagar ${nome}`;

  return nome && !MEANS_LATEST.test(normalizedCommand(command)) ? command : null;
}

module.exports = {
  VALUE_SLOT,
  annualCommand,
  balanceCommand,
  categoryCommand,
  deleteCommand,
  fixedCommand,
  goalCommand,
  incomeCommand,
  invoiceCommand,
  limitCommand,
  monthlyGoalCommand,
  savedCommand,
  valueCommand,
};
