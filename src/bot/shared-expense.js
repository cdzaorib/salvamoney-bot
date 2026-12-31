'use strict';

const { requestIdOf, sum } = require('../social/charge-ledger');
const { isOpen, saldoCents, valorPagoCents } = require('./charge-state');
const { firstName, formatCents, joinNames } = require('./finance-utils');

// O gasto de uma conta dividida acompanha as cobranças dela. Enquanto alguma está em aberto, mudar o valor ou apagar só o gasto deixaria
// as duas pessoas com contas diferentes: uma continuaria devendo, e a outra ficaria sem a compra.
//   origem 'divisao'    a parte de quem pagou: depende das cobranças que ela enviou (`divisaoId`)
//   origem 'cobranca'   a parte de quem deve: depende da cobrança que ela recebeu (`cobrancaId`)
const isDebt = (expense) => expense?.origem === 'cobranca' && Boolean(expense.cobrancaId);
const dependsOnOthers = (expense) => isDebt(expense) || Boolean(expense?.divisaoId);

// As cobranças de que estes gastos dependem, entre as da pessoa. Null quando eles não são de uma conta dividida.
//   isKept      ainda há cobrança em aberto: o gasto não sai sozinho
//   isPlanKept  ainda há cobrança em aberto em alguma parcela da mesma compra
//   isFixed     quem manda no valor é a cobrança. Não vale quando a divisão acabou sem ninguém pagar nada: a compra voltou a ser
//               só de quem pagou
function billIn({ received, sent }, expenses) {
  const debts = new Set(expenses.filter(isDebt).map(({ cobrancaId }) => cobrancaId));
  const splits = new Set(expenses.map(({ divisaoId }) => divisaoId).filter(Boolean));
  const charges = debts.size ? received.filter(({ id }) => debts.has(id)) : splits.size ? sent.filter(({ divisaoId }) => splits.has(divisaoId)) : [];
  const open = charges.filter((charge) => isOpen(charge));
  const requests = new Set(charges.map(requestIdOf));

  return charges.length ? {
    charges, isDebt: debts.size > 0, isFixed: debts.size > 0 || open.length > 0 || sum(charges, valorPagoCents) > 0, isKept: open.length > 0,
    isPlanKept: open.length > 0 || received.some((charge) => debts.size > 0 && requests.has(requestIdOf(charge)) && isOpen(charge)), open,
  } : null;
}

function createSharedExpense({ listOf, nicknamesOf }) {
  // O mesmo, com o nome da conta e de quem está do outro lado.
  async function billOf(tag, expenses) {
    if (!expenses.some(dependsOnOthers)) {
      return null;
    }

    const [lists, names] = await Promise.all([listOf(tag), nicknamesOf(tag)]);
    const bill = billIn(lists, expenses);
    const nameOf = (charge) => (bill.isDebt ? names.get(charge.tagOrigem) || firstName(charge.nomeOrigem) : names.get(charge.tagDestino) || firstName(charge.nomeDestino)) || 'outra pessoa';

    return bill && { ...bill, title: bill.charges[0].descricao || 'essa conta', who: joinNames([...new Set((bill.isKept ? bill.open : bill.charges).map(nameOf))]) };
  }

  // Para quem olha muitos gastos de uma vez, como o painel: lê as contas uma vez só.
  async function billsOf(tag) {
    const lists = await listOf(tag);

    return (expense) => billIn(lists, [expense]);
  }

  // Por que estes gastos não saem agora. Null quando podem sair: não são de uma conta dividida, ou ela já está encerrada.
  async function whyKeep(tag, expenses) {
    const bill = await billOf(tag, [].concat(expenses));

    if (!bill?.isKept) {
      return null;
    }

    const { isDebt: owes, open, title, who } = bill;

    return owes
      ? [
        `*${title}* é a sua parte de uma conta com ${who}, e ainda faltam ${formatCents(sum(open, saldoCents))}. Esse gasto acompanha a cobrança, então não sai sozinho.`,
        `Se o valor está errado: *contestar ${title}*. Se já pagou: *paguei ${title}*.`,
      ].join('\n')
      : [
        `*${title}* é a sua parte de uma conta que você dividiu com ${who}, e ela ainda está em aberto. Se eu apagasse só o gasto, a cobrança continuaria valendo.`,
        `Para desistir da divisão: *cancelar a divisão de ${title}*. Depois disso, dá para apagar o gasto.`,
      ].join('\n');
  }

  // Por que o valor deste gasto não muda por aqui: quem manda nele é a cobrança. Null quando ele pode mudar.
  async function whyFixed(tag, expense) {
    const bill = await billOf(tag, [expense]);

    if (!bill?.isFixed) {
      return null;
    }

    const { isDebt: owes, open, title, who } = bill;

    if (owes) {
      return open.length
        ? `*${title}* é a sua parte de uma conta com ${who}, então o valor não muda só por aqui. Se ele está errado, envie *contestar ${title}*: ${who} recebe o seu pedido e responde.`
        : `*${title}* já foi acertado com ${who}, então o valor não muda mais por aqui.`;
    }

    return open.length
      ? `*${title}* veio de uma divisão com ${who}, então o valor não muda só por aqui. Se o total está errado, envie *cancelar a divisão de ${title}* e divida de novo com o valor certo.`
      : `*${title}* veio de uma divisão com ${who} que já foi encerrada, então o valor não muda por aqui. Se esse gasto não existe, envie *apagar ${title}*.`;
  }

  return { billsOf, whyFixed, whyKeep };
}

module.exports = { createSharedExpense, dependsOnOthers };
