'use strict';

const { isCancelCommand, isDeleteCommand } = require('./commands');
const { meansLatest } = require('./expense-service');
const { recordOf } = require('./finance-data');
const { formatDateBr, formatShort, normalizedCommand, toCents } = require('./finance-utils');
const { debtLabel } = require('./financial-planner');

const THIS = '(?:isso|isto|ess[ea]|est[ea])';
const DID = '(?:que (?:eu )?(?:acabei de )?(?:anot|cadastr|fal|fi|faz|lanc|mand|registr)\\w+)';
const LAST = `(?:(?:[ao] )?ultim[ao](?: (?:acao|alteracao|anotacao|coisa|lancamento|mensagem|mudanca|registro|valor))?(?: ${DID})?)`;
const PLEASE = '(?:(?:eu )?(?:quero|queria|pode|preciso) )?';
const UNDO = new RegExp(`^${PLEASE}(?:desfaz(?:er)?|desfaca|volt(?:a|ar|e) atras|revert(?:er|e|a))(?: (?:${THIS}|${LAST}|o ${DID}))?(?: (?:ai|aqui))?$`);
const DELETE = new RegExp(`^${PLEASE}(?:apag(?:ar|a|ue)|cancel(?:ar|a|e)|delet(?:ar|a|e)|exclu(?:ir|i|a)|remov(?:er|e|a)|tir(?:ar|a|e)) (?:${THIS}|${LAST}|o ${DID})(?: (?:ai|aqui))?$`);
// "Apagar último gasto" já diz o que é. "Apagar último" vale para o que acabou de ser anotado.
const SAYS_EXPENSE = /\b(?:gast|compr|despesa|parcel)\w*/;

// Um pedido claro, que vale mesmo com uma pergunta em aberto. "Errado" e "duplicado" podem ser a resposta dela.
function asksUndo(text) {
  const command = normalizedCommand(text);

  return UNDO.test(command) || (DELETE.test(command) && !SAYS_EXPENSE.test(command));
}

// "desfazer" volta qualquer mudança, até a de quem apagou sem querer. "apagar" tira o que foi anotado.
function readUndo(text, today) {
  if (UNDO.test(normalizedCommand(text))) {
    return 'desfazer';
  }

  const isLatest = !isCancelCommand(text) && isDeleteCommand(text) && meansLatest(text, today) && !SAYS_EXPENSE.test(normalizedCommand(text));

  return asksUndo(text) || isLatest ? 'apagar' : null;
}

// Como chamar cada registro, e onde fica o valor dele.
const KINDS = {
  alertas: { field: 'limite', title: ({ categoria }) => (categoria ? `o limite de *${categoria}*` : 'o limite do mês') },
  cartoes: { title: ({ apelido }) => `o cartão *${apelido}*` },
  categorias: { title: ({ nome }) => `a categoria *${nome}*` },
  contasAvulsas: { field: 'valor', title: ({ desc }) => `a conta a pagar *${desc}*` },
  despesasAnuais: { field: 'valor', title: ({ nome }) => `a despesa anual *${nome}*` },
  economias: { field: 'valor', title: ({ valor }) => (valor < 0 ? 'a retirada' : 'o valor guardado') },
  faturasInformadas: { field: 'valor', title: ({ nome }) => `o valor da fatura${nome ? ` do ${nome}` : ''}` },
  fixos: { field: 'value', title: ({ desc }) => `o gasto fixo *${desc}*` },
  gastos: { field: 'value', title: ({ desc }) => `o gasto *${desc}*` },
  metasEconomia: { field: 'valorMeta', title: () => 'a meta deste mês' },
  pagamentosFatura: { field: 'valor', title: ({ desc }) => `o pagamento de *${desc}*` },
  'perfilFinanceiro/dividas': { field: 'saldo', title: ({ tipo }) => `a dívida *${debtLabel(tipo)}*` },
  'perfilFinanceiro/objetivos': { field: 'valor', title: ({ tipo }) => `o objetivo *${tipo}*` },
  regrasEstabelecimento: { title: ({ nome }) => `a regra de *${nome}*` },
  saldoInformado: { field: 'valor', title: () => 'o saldo da conta' },
};

const money = (value) => formatShort(toCents(Math.abs(value)));
const day = (value) => `dia ${value}`;
const PROFILE = {
  diaRecebimento: ['o dia do salário', day],
  metaMensal: ['a meta de guardar por mês', money],
  orcamentoMensal: ['o orçamento do mês', money],
  rendaMensal: ['a renda por mês', money],
  reservaAtual: ['a reserva de emergência', money],
  vencimentoCartao: ['o vencimento do cartão', day],
};

const nodeOf = (path) => path.split('/')[0];
const fieldOf = (path) => path.split('/').pop();
const kindOf = (path) => KINDS[path.split('/').slice(0, 2).join('/')] || KINDS[nodeOf(path)];
const profileOf = (path) => (path.startsWith('perfilFinanceiro/') && PROFILE[fieldOf(path)]) || [];
// "Apagar último" fala do que a pessoa anotou. Regra e categoria só voltam com "desfazer", e gasto é com o `expense-service`.
const NOT_ENTRIES = new Set(['categorias', 'gastos', 'regrasEstabelecimento']);
const isEntry = ({ c, de, dono }) => de !== null && !dono && !NOT_ENTRIES.has(nodeOf(c)) && Boolean(kindOf(c) || profileOf(c).length);

// Os valores que "errei, foi 700" pode corrigir. A reserva muda junto com o valor guardado, então não conta como outro.
function amountsOf(changes) {
  const amounts = changes.filter(({ c, de, dono }) => de !== null && !dono && !recordOf(c)).map(({ c, de }) => {
    const { field, title } = kindOf(c) || {};
    const [name, show] = profileOf(c);

    return field ? { path: `${c}/${field}`, title: title(de), value: de[field] } : show === money && { isProfile: true, path: c, title: name, value: de };
  }).filter(Boolean);
  const records = amounts.filter(({ isProfile }) => !isProfile);

  return records.length ? records : amounts;
}

const capitalized = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const changedText = (title, value, old) => (money(value) === money(old)
  ? `${capitalized(title)} já está em *${money(value)}*.`
  : `Pronto ✅ ${capitalized(title)} agora é *${money(value)}* (antes, ${money(old)}).`);
const listed = (value) => (value ? `, ${value}` : '');

function phrase(title, { de, para }, show) {
  if (de === null || para === null) {
    return de === null ? `↩️ Trouxe de volta ${title}${listed(show(para))}.` : `🗑️ Tirei ${title}${listed(show(de))}.`;
  }

  return `↩️ ${capitalized(title)} voltou ${show(de) === show(para) ? 'a ser como antes' : `para ${show(para)}`}.`;
}

// Conta uma mudança do jeito que a pessoa conhece. Vazio para o que é só detalhe de outra.
function changeText(change) {
  const { c, de, dono, para } = change;
  const [title, show] = profileOf(c);
  const kind = kindOf(c);

  if (title) {
    return phrase(title, change, show);
  }

  if (!kind) {
    return '';
  }

  if (dono) {
    return fieldOf(c) === 'cat' ? `↩️ *${dono.desc || dono.nome}* voltou para *${para || 'Outros'}*.` : fieldOf(c) === kind.field ? phrase(kind.title(dono), change, money) : '';
  }

  // De um registro criado campo a campo, só o nome aparece.
  if (recordOf(c)) {
    return fieldOf(c) === 'nome' ? phrase(kind.title({ nome: de || para }), change, () => '') : '';
  }

  return phrase(kind.title(de || para), change, (record) => (kind.field ? money(record[kind.field]) : ''));
}

const MAX_LINES = 4;
const EXPENSE = /^gastos\/[^/]+\/([^/]+)$/;

// Um gasto que tinha mudado de mês sai de um lugar e volta para outro: para a pessoa, só o dia mudou.
function movedText(changes) {
  const idOf = ({ c }) => c.match(EXPENSE)?.[1];
  const back = changes.find((change) => change.de === null && changes.some((other) => other !== change && other.para === null && idOf(change) && idOf(other) === idOf(change)));

  return back && `↩️ O gasto *${back.para.desc}* voltou para o dia ${formatDateBr(back.para.date)}.`;
}

function undoneText(changes) {
  const lines = [...new Set([movedText(changes) || changes.map(changeText)].flat().filter(Boolean))];
  const shown = lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES - 1), `…e mais ${lines.length - MAX_LINES + 1}.`] : lines;

  return shown.join('\n') || '↩️ Pronto, voltei ao que era antes.';
}

module.exports = { amountsOf, asksUndo, capitalized, changedText, isEntry, money, nodeOf, readUndo, undoneText };
