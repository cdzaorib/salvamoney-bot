'use strict';

const { parsearGasto, parsearParcelamento, parsearVariosGastos } = require('../expense-parser');
const { isImported } = require('../services/transaction-store');
const { readLastFix } = require('./category-command');
const { VALUE_SLOT } = require('./command-builder');
const { LAST_NOTE } = require('./finance-data');
const { plainValue, roundMoney, toCents } = require('./finance-utils');
const { amountsOf, changedText, isEntry, money, nodeOf, readUndo, undoneText } = require('./last-record');
const { planName } = require('./review-service');
const { sessionTag } = require('./user-data');
const { changesDetail, readChange, readRetold, retoldAmount, saysItIsWrong, saysNeverMind } = require('./value-fix');

const JUST_NOW_MS = 2 * 60 * 60 * 1000;
const JUST_SAVED_MS = 3 * 24 * 60 * 60 * 1000;
const RESERVE = 'perfilFinanceiro/reservaAtual';
// O que entra em bloco já tem o próprio comando para voltar atrás.
const BATCHES = Object.entries({
  'banco/ultimoLote': 'desfazer conciliação', 'revisao/ultimaFatura': 'desfazer importação', 'revisao/ultimo': 'desfazer revisão',
});
const MOVES_MONEY = ({ c }) => !/\/cat$|^(?:acoesAcompanhadas|alertas|amigos|categorias|preferencias|regrasEstabelecimento)\//.test(c);
const ANSWER_MINUTES = 10;
const ALREADY_TOLD = 'Isso já foi avisado para outra pessoa, então não muda por aqui. Para desistir de uma conta que você dividiu: *cancelar a divisão*. Para uma cobrança só, veja o número em *cobranças* e envie *cancelar cobrança 1*.';

// "Desfazer", "apagar último" e "errei, foi 700" falam do que acabou de ser anotado: gasto, conta, fatura,
// dinheiro guardado, saldo ou salário. Quando foi um gasto, quem responde é o `expense-service`.
function createLastRecordService({ balanceLine = async () => '', dateUtils, financeData, isLastQuestion = () => true, now = () => new Date(), runCommand }) {
  const isJustNow = (at) => now().getTime() - Date.parse(at) <= JUST_NOW_MS;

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
      .map(([, expense]) => ({ at: String(expense.createdAt || ''), expense })));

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

  // Com `wrong`, só vale para o registro que tem aquele valor: null deixa a correção para o gasto que o tem.
  async function fix(session, phone, note, { value, wrong }) {
    const tag = sessionTag(session);
    const isRecent = isJustNow(note.criadoEm);
    const all = isRecent ? amountsOf(await withNames(tag, note.trocas)) : [];
    const noted = all.filter(({ value: old }) => !wrong || toCents(Math.abs(old)) === toCents(wrong));

    if (wrong && !noted.length && !note.avisado) {
      return null;
    }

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
        changedText(title, fixed, old),
        isBillPayment ? '' : await balanceLine(session, phone),
      ].filter(Boolean).join('\n'),
      // Falta saber se esse valor já tinha saído do saldo que a pessoa contou.
      ...(isBillPayment ? { paid: true } : {}),
    };
  }

  // "Errei", sem dizer o quê: mostra o que foi anotado e espera só o valor certo.
  async function askWhat(session, { expense, note }) {
    if (expense?.parcelaId) {
      const name = planName(expense);

      return `Anotei *${name}* em ${expense.parcelaTotal}x. Para corrigir, envie *desfazer* e conte de novo, assim: *${name} 300 em ${expense.parcelaTotal}x*.`;
    }

    const changes = note ? await withNames(sessionTag(session), note.trocas) : [{ c: 'gastos/mes/id', de: expense, para: null }];
    const [amount, ...others] = amountsOf(changes);

    return {
      message: [
        `${amount && !others.length ? `Anotei ${amount.title}, ${money(amount.value)}. ` : ''}O que mudou?`,
        'Se foi o valor, responda só o certo, como *45*. Para tirar o que foi anotado, responda *apagar último*.',
      ].join('\n'),
      pending: { acao: 'valor', anotou: true, comando: `errei, foi ${VALUE_SLOT}`, validadeMin: ANSWER_MINUTES },
    };
  }

  // O que foi anotado há pouco, para citar na resposta: "o gasto *mercado*, R$ 50".
  async function justNoted(session) {
    const { at, command, expense, note } = await latest(sessionTag(session));

    if (!isJustNow(at) || command || note?.avisado) {
      return null;
    }

    const [amount, ...others] = expense?.parcelaId ? [] : amountsOf(note ? await withNames(sessionTag(session), note.trocas) : [{ c: 'gastos/mes/id', de: expense, para: null }]);

    return { isExpense: Boolean(expense), note, title: amount && !others.length ? `${amount.title}, ${money(amount.value)}` : 'o que você acabou de anotar' };
  }

  // "Na verdade tenho 2500 na conta" é a frase de sempre, contada de novo. Só o que soma pede cuidado:
  // "na verdade guardei 350" e "errei, farmácia 50" podem estar no lugar do último registro.
  async function tellAgain(session, phone, sentence) {
    const today = dateUtils.todayIso(now());
    const amount = retoldAmount(sentence);
    // "Na verdade é farmácia 50": o gasto se chama "farmácia".
    const purchase = sentence.replace(/^(?:é|eh|era|foi|foram|são) (?=\p{L})/iu, '');
    const isExpense = Boolean(parsearGasto(purchase, today) || parsearVariosGastos(purchase, today) || parsearParcelamento(purchase, today));
    const last = amount || isExpense ? await justNoted(session) : null;

    if (amount && last?.note?.trocas.some(({ c }) => nodeOf(c) === amount.node)) {
      return await fix(session, phone, last.note, amount);
    }

    return last && isExpense
      ? `O último registro é ${last.title}. Para trocar por esse, envie *desfazer* e depois *${purchase}*.\nSe for outro gasto, envie só *${purchase}*.`
      : { again: isExpense ? purchase : sentence, isTyped: true };
  }

  // "Foi ontem" e "não era mercado, era farmácia": o bot não muda o dia, o cartão nem o nome sozinho.
  async function explain(session, text) {
    const last = changesDetail(text) ? await justNoted(session) : null;

    return last ? `Isso eu ainda não sei mudar sozinho. Envie *desfazer* para tirar ${last.title}, e conte de novo do jeito certo.` : null;
  }

  // Pedidos sem nome nem valor: "errei", "ignora isso", "desfazer" e "apagar último".
  async function process(session, phone, text) {
    const today = dateUtils.todayIso(now());
    const action = readUndo(text, today) || (saysNeverMind(text) ? 'esquecer' : saysItIsWrong(text) ? 'errei' : null);
    const change = action ? null : readLastFix(text, today);

    if (!action && !change) {
      const sentence = readChange(text) ? null : readRetold(text);

      return sentence ? await tellAgain(session, phone, sentence) : null;
    }

    const question = session.pendingAction;

    // Nada foi gravado antes desta pergunta: a pessoa só não quer mais responder.
    if (action && Date.parse(question?.expiresAt) > now().getTime() && !question.anotou && isLastQuestion(phone, question)) {
      return { clear: true, message: `Tudo bem, deixei essa pergunta para lá.${action === 'errei' ? ' Conte de novo do jeito certo.' : ''}` };
    }

    const last = await latest(sessionTag(session));
    const { at, command, note } = last;

    if (['errei', 'esquecer'].includes(action) && (command || !isJustNow(at))) {
      return command && isJustNow(at)
        ? `Para voltar atrás, envie *${command}*.`
        : action === 'errei' ? 'O que você quer corrigir? Conte com o nome, assim: *mudar mercado para 45*.' : 'Tudo bem. Não anotei nada agora há pouco.\nPara tirar um gasto, diga o nome: *apagar mercado*.';
    }

    if (action === 'errei') {
      return note?.avisado ? ALREADY_TOLD : await askWhat(session, last);
    }

    if (command) {
      return action === 'desfazer' ? await runCommand(phone, session, command) : null;
    }

    // Uma correção em um gasto não é um registro novo: o último continua sendo o gasto.
    const isExpense = !note || (note.trocas.length > 0 && note.trocas.every(({ c, dono }) => dono && nodeOf(c) === 'gastos'));

    if (change) {
      return isExpense ? null : await fix(session, phone, note, change);
    }

    if (note && (action !== 'apagar' || !note.trocas.length || note.trocas.some(isEntry))) {
      return await undo(session, phone, note);
    }

    if (!at && action === 'desfazer') {
      return 'Não encontrei nada recente para desfazer.\nPara tirar um gasto, diga o nome, como *apagar mercado*, ou envie *apagar último*.';
    }

    // Quem apaga o gasto é o `expense-service`. A pergunta sobre ele sai junto.
    return at && (action === 'esquecer' || question?.anotou) ? { again: 'apagar último', clear: true } : null;
  }

  return { explain, justNoted, process };
}

module.exports = { createLastRecordService };
