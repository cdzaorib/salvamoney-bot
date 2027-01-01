'use strict';

const { replaceFolded } = require('../ai/privacy');
const { addMonthsIso } = require('../bot/card-cycle');
const { normalizeText } = require('../bot/text-utils');
const { isImported } = require('../services/transaction-store');

// O que a pessoa lê na conversa e a IA não pode ler. O aviso de consentimento promete que o extrato não é
// gravado e não vai para a IA: as listas de movimentações trazem nome de quem pagou e de quem recebeu.

const BANK_ITEM = '[compra do banco]';
const BANK_LIST = /🏦 \*Conferi seus bancos\*|🧾 \*Últimas movimentações\*|(?:^|\s)Prévia d[ao] (?:fatura|extrato) · /;
// A revisão mostra a compra e as opções numeradas. O que veio antes dela, na mesma resposta, continua.
const REVIEW = /❓ [\s\S]*?\*1\* - [\s\S]*/;
const NOT_KEPT = '🏦 Mostrei aqui as movimentações do seu banco. Essa lista não fica guardada na conversa.';
const HIDDEN_LIST = '[lista de movimentações do banco, que só a pessoa viu]';
const HIDDEN_REVIEW = '[pergunta sobre um gasto, que só a pessoa viu]';
const BANK_MONTHS = 3;
const MIN_LABEL = 3;

// O que fica guardado da conversa: no lugar da lista, só o aviso de que ela foi mostrada.
const toKeep = (text) => (BANK_LIST.test(text) ? NOT_KEPT : text);

// O que a IA relê de uma resposta ou de uma pergunta em aberto. Vale também para as listas guardadas antes desta regra existir.
function toReread(text) {
  const said = String(text || '');

  return BANK_LIST.test(said) ? HIDDEN_LIST : said.replace(REVIEW, HIDDEN_REVIEW);
}

// As descrições das compras que já entraram nos gastos e vieram do banco ou da fatura. Elas saem de qualquer
// texto que vá para a IA; a pessoa continua vendo o texto inteiro.
function createBankLabels({ financeData, todayIso }) {
  async function list(tag) {
    const today = todayIso();
    const expenses = await financeData.listExpenses(tag, { from: addMonthsIso(`${today.slice(0, 7)}-01`, -BANK_MONTHS), to: addMonthsIso(today, BANK_MONTHS) });

    return [...new Set(expenses.filter(isImported).map(({ desc }) => String(desc || '').trim()).filter((label) => label.length >= MIN_LABEL))]
      .sort((a, b) => b.length - a.length);
  }

  return { list };
}

function hideLabels(text, labels) {
  const hidden = labels.reduce((result, label) => replaceFolded(result, label, BANK_ITEM), String(text || ''));

  // "Para apagar: _apagar Zenaide_" traz só o começo da descrição.
  return hidden.replace(/apagar ([^_*\n]+)(?=[_*])/gi, (command, name) =>
    (labels.some((label) => normalizeText(label).includes(normalizeText(name).trim())) ? `apagar ${BANK_ITEM}` : command));
}

module.exports = { createBankLabels, hideLabels, toKeep, toReread };
