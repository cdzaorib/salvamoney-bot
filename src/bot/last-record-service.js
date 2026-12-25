'use strict';

const { isImported } = require('../services/transaction-store');
const { readLastFix } = require('./category-command');
const { VALUE_SLOT } = require('./command-builder');
const { LAST_NOTE } = require('./finance-data');
const { plainValue, roundMoney } = require('./finance-utils');
const { amountsOf, capitalized, isEntry, money, nodeOf, readUndo, undoneText } = require('./last-record');
const { sessionTag } = require('./user-data');

const JUST_NOW_MS = 2 * 60 * 60 * 1000;
const JUST_SAVED_MS = 3 * 24 * 60 * 60 * 1000;
const RESERVE = 'perfilFinanceiro/reservaAtual';
// O que entra em bloco já tem o próprio comando para voltar atrás.
const BATCHES = Object.entries({
  'banco/ultimoLote': 'desfazer conciliação', 'revisao/ultimaFatura': 'desfazer importação', 'revisao/ultimo': 'desfazer revisão',
});
const MOVES_MONEY = ({ c }) => !/\/cat$|^(?:acoesAcompanhadas|alertas|amigos|categorias|preferencias|regrasEstabelecimento)\//.test(c);
const ALREADY_TOLD = 'Isso já foi avisado para outra pessoa, então não muda por aqui. Para cancelar uma cobrança, veja o número em *cobranças* e envie *cancelar cobrança 1*.';

// "Desfazer", "apagar último" e "errei, foi 700" falam do que acabou de ser anotado: gasto, conta, fatura,
// dinheiro guardado, saldo ou salário. Quando foi um gasto, quem responde é o `expense-service`.
function createLastRecordService({ balanceLine = async () => '', dateUtils, financeData, isLastQuestion = () => true, now = () => new Date(), runCommand }) {
  // O que foi anotado por último. O que passou de três dias já não é "o último" de ninguém.
  async function latest(tag) {
    const [note, months, isAutomatic, ...batches] = await Promise.all([
      financeData.lastNote(tag), financeData.read(tag, 'gastos'), financeData.read(tag, 'banco/estado/automatica'),
      ...BATCHES.map(([path]) => financeData.read(tag, path)),
    ]);
    const since = new Date(now().getTime() - JUST_SAVED_MS).toISOString();
    const isNoted = (path) => (note?.trocas || []).some(({ c, donoEm }) => c === path || donoEm === path);
    const expenses = Object.entries(months || {}).flatMap(([month, items]) => Object.entries(items || {})
      .filter(([id, expense]) => expense && !isImported(expense) && !isNoted(`gastos/${month}/${id}`))
      .map(([, { createdAt }]) => ({ at: String(createdAt || '') })));

    return [
      ...expenses, { at: note?.criadoEm, note },
      // O que o banco traz sozinho não foi a pessoa que fez.
      ...batches.map((batch, index) => ({ at: isAutomatic && index === 0 ? '' : batch?.criadoEm, command: BATCHES[index][1] })),
    ].filter(({ at }) => at >= since)
      // Na divisão, o gasto e o aviso saem juntos: quem responde é o aviso.
      .reduce((last, item) => (item.at > last.at || (item.at === last.at && item.note?.avisado) ? item : last), { at: '' });
  }

  // A fatura de um cartão cadastrado guarda só o número dele.
  async function withNames(tag, changes) {
    const cards = changes.some(({ c }) => nodeOf(c) === 'faturasInformadas') ? await financeData.read(tag, 'cartoes') : null;
    const named = (record, id) => record && cards?.[id] ? { ...record, nome: cards[id].apelido } : record;

    return changes.map((change) => {
      const [node, id] = change.c.split('/');

      return node === 'faturasInformadas' ? { ...change, de: named(change.de, id), para: named(change.para, id) } : change;
    });
  }

  async function undo(session, phone, note) {
    if (note.comando) {
      return await runCommand(phone, session, note.comando);
    }

    if (!note.trocas.length) {
      return `${note.avisado ? ALREADY_TOLD : 'Essa última mudança não dá para desfazer por aqui.'}\nPara tirar um gasto, diga o nome: *apagar mercado*.`;
    }

    const tag = sessionTag(session);
    const changes = await withNames(tag, note.trocas);

    await financeData.undoNote(tag, note);

    return {
      clear: true,
      message: [
        undoneText(changes),
        changes.some(MOVES_MONEY) ? await balanceLine(session, phone) : '',
        note.desfeito ? '' : 'Se foi engano, envie *desfazer*.',
      ].filter(Boolean).join('\n'),
    };
  }

  // Saldo, salário e meta contam de novo, porque a resposta inteira muda com o valor.
  function sameCommand(changes, value) {
    const noted = (path) => changes.find(({ c, de }) => c === path && de !== null)?.de;
    const day = noted('perfilFinanceiro/diaRecebimento');
    const typed = plainValue(value);

    if (noted('saldoInformado')) {
      return `tenho ${typed} na conta`;
    }

    if (noted('perfilFinanceiro/metaMensal')) {
      return `quero guardar ${typed} por mês`;
    }

    return noted('perfilFinanceiro/rendaMensal') ? `recebo ${typed}${day ? ` todo dia ${day}` : ''}` : null;
  }

  async function fix(session, phone, note, value) {
    const tag = sessionTag(session);
    const isRecent = now().getTime() - Date.parse(note.criadoEm) <= JUST_NOW_MS;
    const noted = isRecent ? amountsOf(await withNames(tag, note.trocas)) : [];
    const command = isRecent && sameCommand(note.trocas, value);

    if (command) {
      await financeData.undoNote(tag, note);

      return await runCommand(phone, session, command);
    }

    if (isRecent && note.correcao) {
      return await runCommand(phone, session, note.correcao.replace(VALUE_SLOT, plainValue(value)));
    }

    if (note.avisado) {
      return ALREADY_TOLD;
    }

    if (noted.length !== 1) {
      return `${noted.length ? 'Anotei mais de um valor nessa mensagem. Qual deles mudou?' : 'Qual valor você quer corrigir?'} Conte de novo com o nome. Se for um gasto: *mudar uber para ${plainValue(value)}*.`;
    }

    const [{ path, title, value: old }] = noted;
    const isBillPayment = nodeOf(path) === 'pagamentosFatura';
    const fixed = old < 0 ? -value : value;
    const reserve = nodeOf(path) === 'economias' && note.trocas.find(({ c }) => c === RESERVE);

    // O registro continua sendo o último, com o que havia antes dele.
    await financeData.commit(tag, {
      [path]: fixed,
      ...(reserve ? { [RESERVE]: Math.max(roundMoney(Number(reserve.para || 0) + fixed), 0) } : {}),
      [`${LAST_NOTE}/criadoEm`]: now().toISOString(),
    });

    return {
      clear: true,
      message: [
        `Pronto ✅ ${capitalized(title)} agora é *${money(fixed)}* (antes, ${money(old)}).`,
        isBillPayment ? '' : await balanceLine(session, phone),
      ].filter(Boolean).join('\n'),
      // Falta saber se esse valor já tinha saído do saldo que a pessoa contou.
      ...(isBillPayment ? { paid: true } : {}),
    };
  }

  async function process(session, phone, text) {
    const today = dateUtils.todayIso(now());
    const action = readUndo(text, today);
    const value = action ? null : readLastFix(text, today);

    if (!action && !value) {
      return null;
    }

    const question = session.pendingAction;

    // Nada foi gravado antes desta pergunta: a pessoa só não quer mais responder.
    if (action && Date.parse(question?.expiresAt) > now().getTime() && !question.anotou && isLastQuestion(phone, question)) {
      return { clear: true, message: 'Tudo bem, deixei essa pergunta para lá.' };
    }

    const { command, note } = await latest(sessionTag(session));

    if (command) {
      return action === 'desfazer' ? await runCommand(phone, session, command) : null;
    }

    if (!note) {
      return null;
    }

    // Uma correção em um gasto não é um registro novo: o último continua sendo o gasto.
    const isExpense = note.trocas.length > 0 && note.trocas.every(({ c, dono }) => dono && nodeOf(c) === 'gastos');

    if (value) {
      return isExpense ? null : await fix(session, phone, note, value);
    }

    return action === 'desfazer' || !note.trocas.length || note.trocas.some(isEntry) ? await undo(session, phone, note) : null;
  }

  return { process };
}

module.exports = { createLastRecordService };
