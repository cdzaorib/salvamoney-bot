'use strict';

const { balancesOf } = require('../social/charge-view');
const { addMonthsIso } = require('./card-cycle');
const { chargesIn } = require('./charge-list');
const { MONTH_NAMES } = require('./date-text');
const { formatCents, normalizedCommand, toCents } = require('./finance-utils');
const { debtLabel, normalizeDebts } = require('./financial-planner');
const { sessionTag } = require('./user-data');

const MONTHS_AHEAD = 24;
const COMMAND = /^(?:quanto (?:eu )?devo|(?:ver )?(?:as )?minhas dividas)$/;

function capitalized(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function rateText({ jurosMensal }) {
  return jurosMensal ? ` · ${String(jurosMensal).replace('.', ',')}% ao mês` : '';
}

// Junta o que a pessoa ainda deve: dívidas que ela contou, parcelas que vão vencer e cobranças de amigos.
function createDebtsView({ canRegister = false, dateUtils, financeData, now = () => new Date() }) {
  async function process(session, text) {
    if (!COMMAND.test(normalizedCommand(text))) {
      return null;
    }

    const tag = sessionTag(session);
    const today = dateUtils.todayIso(now());
    const [profile, received, expenses] = await Promise.all([
      financeData.read(tag, 'perfilFinanceiro'),
      financeData.read(tag, 'cobrancasRecebidas'),
      financeData.listExpenses(tag, { from: today, to: addMonthsIso(today, MONTHS_AHEAD) }),
    ]);
    const debts = normalizeDebts(profile);
    const installments = expenses.filter(({ date, parcelaId }) => parcelaId && date > today);
    // Só é dívida o que a pessoa aceitou. O pedido sem resposta aparece separado, fora da soma.
    const { answer, laterToPay, toPay } = balancesOf({ received: chargesIn(received) }, today);
    const installmentsCents = installments.reduce((total, { value }) => total + toCents(value), 0);
    const chargesCents = toPay.cents + laterToPay.cents;
    const unanswered = answer.mine.count ? `Ainda sem a sua resposta: ${formatCents(answer.mine.cents)} em pedidos de amigos. Para aceitar ou recusar: *pendências*` : '';
    const totalCents = debts.reduce((total, { saldo }) => total + toCents(saldo), installmentsCents + chargesCents);
    const tell = canRegister ? 'Se você tem cartão atrasado ou empréstimo, me conte: *dívida cartão 2000 juros 12% ao mês*.' : '';

    if (!totalCents) {
      return [`🎉 Não achei dívida, parcela nem cobrança ${unanswered ? 'aceita ' : ''}em aberto.`, unanswered, 'As contas do mês ficam em *contas a pagar*.', tell].filter(Boolean).join('\n');
    }

    const last = installments.map(({ date }) => date).sort().pop();
    const [worst] = debts.filter(({ cara }) => cara);

    return [
      '🧾 *O que você ainda deve*',
      ...debts.map((debt) => `• ${capitalized(debtLabel(debt.tipo))} · ${formatCents(toCents(debt.saldo))}${rateText(debt)}`),
      ...(installments.length ? [`• Parcelas que faltam · ${formatCents(installmentsCents)} (até ${MONTH_NAMES[Number(last.slice(5, 7)) - 1]} de ${last.slice(0, 4)})`] : []),
      ...(chargesCents ? [`• Contas com amigos · ${formatCents(chargesCents)}${laterToPay.cents ? ` (${formatCents(laterToPay.cents)} só quando a fatura fechar)` : ''}. Veja com quem: *cobranças*`] : []),
      '',
      `Total: *${formatCents(totalCents)}*. A fatura deste mês e as contas da casa não entram: veja *minha fatura* e *contas a pagar*.`,
      ...(unanswered ? [unanswered] : []),
      ...(worst ? [`⚠️ Comece por *${debtLabel(worst.tipo)}*, que cobra mais juros. Dicas: *como sair das dívidas?*`] : []),
      ...(!debts.length && tell ? [tell] : []),
    ].join('\n');
  }

  return { process };
}

module.exports = { createDebtsView };
