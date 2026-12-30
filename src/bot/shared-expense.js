'use strict';

const { sum } = require('../social/charge-ledger');
const { isOpen, saldoCents, valorPagoCents } = require('./charge-state');
const { firstName, formatCents, joinNames } = require('./finance-utils');

// O gasto de uma conta dividida acompanha as cobranças dela. Enquanto alguma está em aberto, mudar o valor ou apagar só o gasto deixaria
// as duas pessoas com contas diferentes: uma continuaria devendo, e a outra ficaria sem a compra.
//   origem 'divisao'    a parte de quem pagou: depende das cobranças que ela enviou (`divisaoId`)
//   origem 'cobranca'   a parte de quem deve: depende da cobrança que ela recebeu (`cobrancaId`)
const isDebt = (expense) => expense?.origem === 'cobranca' && Boolean(expense.cobrancaId);
const dependsOnOthers = (expense) => isDebt(expense) || Boolean(expense?.divisaoId);

function createSharedExpense({ listOf, nicknamesOf }) {
  // As cobranças de que estes gastos dependem, com o nome de quem está do outro lado.
  async function billOf(tag, expenses) {
    const debts = new Set(expenses.filter(isDebt).map(({ cobrancaId }) => cobrancaId));
    const splits = new Set(expenses.map(({ divisaoId }) => divisaoId).filter(Boolean));

    if (!debts.size && !splits.size) {
      return null;
    }

    const [{ received, sent }, names] = await Promise.all([listOf(tag), nicknamesOf(tag)]);
    const charges = debts.size ? received.filter(({ id }) => debts.has(id)) : sent.filter(({ divisaoId }) => splits.has(divisaoId));
    const nameOf = (charge) => (debts.size ? names.get(charge.tagOrigem) || firstName(charge.nomeOrigem) : names.get(charge.tagDestino) || firstName(charge.nomeDestino)) || 'outra pessoa';
    const open = charges.filter((charge) => isOpen(charge));

    return charges.length ? {
      isDebt: debts.size > 0, open, paidCents: sum(charges, valorPagoCents), title: charges[0].descricao || 'essa conta', who: joinNames([...new Set((open.length ? open : charges).map(nameOf))]),
    } : null;
  }

  // Por que estes gastos não saem agora. Null quando podem sair: não são de uma conta dividida, ou ela já está encerrada.
  async function whyKeep(tag, expenses) {
    const bill = await billOf(tag, [].concat(expenses));

    if (!bill?.open.length) {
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

  // Por que o valor deste gasto não muda por aqui: quem manda nele é a cobrança. Null quando o gasto não é de uma conta dividida, ou
  // quando a divisão acabou sem ninguém pagar nada e a compra voltou a ser só de quem pagou.
  async function whyFixed(tag, expense) {
    const bill = dependsOnOthers(expense) ? await billOf(tag, [expense]) : null;

    if (!bill || (!bill.isDebt && !bill.open.length && !bill.paidCents)) {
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

  return { whyFixed, whyKeep };
}

module.exports = { createSharedExpense, dependsOnOthers };
