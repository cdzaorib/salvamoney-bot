'use strict';

const { TIPOS } = require('../bank/classify');
const { createImporter, record } = require('../bank/importer');
const { isImported, isShared } = require('../services/transaction-store');
const { addMonthsIso } = require('./card-cycle');
const { findDuplicates, plansOf } = require('./duplicate-finder');
const { formatDateBr, formatMoney, fromCents, normalizedCommand, toCents } = require('./finance-utils');
const { sessionTag } = require('./user-data');

const UNDO_PATH = 'revisao/ultimo';
const MAX_PLAN_MONTHS = 60;
const STOP = /^(?:parar|para|sair|chega|encerrar)$/;
const LATER = { acao: 'depois', texto: 'Deixar para depois' };

const THINGS = '(?:compras?|gastos?|parcelas?|parcelamentos?|cobrancas?|lancamentos?|transacoes|pendencias)';
const REPEATED = '(?:duplicad[ao]s?|repetid[ao]s?|em dobro|duas vezes|em duplicidade)';
const REVIEW_COMMANDS = [
  new RegExp(`^(?:quero |vamos |bora )?(?:revisar|revisao)(?: (?:as |os |minhas |meus )?(?:${THINGS}(?: (?:possivelmente )?${REPEATED})?|${REPEATED}|duplicidades?))?$`),
  new RegExp(`^${THINGS} ${REPEATED}$`),
  new RegExp(`^(?:.* )?(?:tem|tenho|ha|existe|existem|verific\\w*|procur\\w*|ache|achar|checar|conferir|veja|ver)\\b.*\\b${THINGS} ${REPEATED}$`),
];

function isReviewCommand(text) {
  const command = normalizedCommand(text);

  return REVIEW_COMMANDS.some((pattern) => pattern.test(command));
}

function isUndoReviewCommand(text) {
  return /^desfazer (?:a )?(?:ultima )?revisao$/.test(normalizedCommand(text));
}

function shortDate(iso) {
  return formatDateBr(iso).slice(0, 5);
}

function sourceLabel(expense) {
  if (expense.origem === 'banco') {
    return 'veio do banco';
  }

  return expense.origem === 'fatura_csv' ? 'veio da fatura' : 'anotado por você';
}

function priceText({ value, valorBruto }) {
  return `${formatMoney(value)}${valorBruto ? ` (sua parte de ${formatMoney(valorBruto)})` : ''}`;
}

function expenseLine(expense) {
  return `${shortDate(expense.date)} · ${expense.desc || 'Gasto'} · ${priceText(expense)}`;
}

// Uma parcela do banco, contada só pela parte da pessoa na compra dividida.
function asShare({ id: _id, monthKey: _month, path: _path, ...expense }, { divisaoId, valorBruto, value }) {
  return {
    ...expense, compartilhado: true, divisaoId, origem: 'divisao', valorBruto: expense.value,
    value: fromCents(Math.round(toCents(expense.value) * value / valorBruto)),
  };
}

// A conta anotada inteira e depois dividida: só um dos lados tem a parte da pessoa.
function isSplitPair([first, second]) {
  return Boolean(first?.valorBruto) !== Boolean(second?.valorBruto);
}

function planName(expense) {
  return String(expense.desc || 'Compra').replace(/\s*\(\d+\/\d+x?\)$/i, '');
}

function planLine(expense) {
  return `${planName(expense)} · ${expense.parcelaTotal}x de ${priceText(expense)} · ${sourceLabel(expense)}`;
}

function bankLine(item) {
  const installment = item.parcela ? ` · parcela ${item.parcela.num}/${item.parcela.total}` : '';

  return `${shortDate(item.data)} · ${item.desc}${installment} · ${formatMoney(item.valor)} (${item.conta === 'conta' ? 'conta' : 'cartão'})`;
}

// Cada caso vira título, linhas e opções. A conversa e o painel mostram a mesma coisa.
function describeIssue(issue) {
  const { itens, item, tipo } = issue;
  const [first, second] = itens;
  const source = item?.origem === 'fatura_csv' ? 'Fatura' : 'Banco';

  switch (tipo) {
    case 'duplicada':
      return {
        linhas: [`🏦 ${source}: ${bankLine(item)}`, ...(itens.length === 1 ? [`📝 Você anotou: ${expenseLine(first)}`] : ['📝 Você anotou:'])],
        opcoes: [
          ...(itens.length === 1
            ? [{ acao: 'mesma', alvo: first.id, texto: 'É a mesma compra' }]
            : itens.map((expense) => ({ acao: 'mesma', alvo: expense.id, texto: `É esta: ${expenseLine(expense)}` }))),
          { acao: 'diferente', texto: itens.length === 1 ? 'São duas compras diferentes' : 'Nenhuma: é outra compra' },
        ],
        titulo: 'É a mesma compra?',
      };
    case 'compra_inteira':
      return {
        linhas: [`🏦 ${source}: ${bankLine(item)}`, `📝 Você anotou o valor cheio: ${expenseLine(first)}`],
        opcoes: [
          { acao: 'mesma', alvo: first.id, texto: 'É a mesma: troque o valor cheio pelas parcelas' },
          { acao: 'diferente', texto: 'São compras diferentes' },
        ],
        titulo: 'Essa compra foi parcelada?',
      };
    case 'estorno':
      return {
        linhas: [`↩️ Devolução: ${bankLine(item)}`, `📝 Compra: ${expenseLine(first)}`],
        opcoes: [
          { acao: 'remover', alvo: first.id, texto: 'Tirar a compra dos gastos' },
          { acao: 'manter', texto: 'Manter nos gastos' },
        ],
        titulo: 'O banco devolveu esta compra?',
      };
    case 'fatura':
      return {
        linhas: [`🏦 ${bankLine(item)}`],
        opcoes: [
          { acao: 'fatura', texto: 'É a fatura do cartão (não soma de novo)' },
          { acao: 'gasto', texto: 'É um gasto normal' },
        ],
        titulo: 'Esse boleto é a fatura do cartão?',
      };
    case 'sumiu':
      return {
        linhas: [`🏦 ${expenseLine(first)}`, 'Ela não aparece mais no banco. Costuma ser uma reserva de valor que foi cancelada.'],
        opcoes: [
          { acao: 'remover', alvo: first.id, texto: 'Tirar dos gastos' },
          { acao: 'manter', texto: 'Manter nos gastos' },
        ],
        titulo: 'Essa compra foi cancelada?',
      };
    case 'parcela_sumiu':
      return {
        linhas: [`🏦 ${expenseLine(first)}`, 'Ela estava prevista, mas o banco não cobrou.'],
        opcoes: [
          { acao: 'remover', alvo: first.id, texto: 'Tirar esta parcela e as próximas' },
          { acao: 'manter', texto: 'Manter nos gastos' },
        ],
        titulo: 'Essa parcela foi cancelada ou antecipada?',
      };
    case 'parcelamento_repetido':
      return {
        linhas: [`A) ${planLine(first)}`, `B) ${planLine(second)}`],
        opcoes: [
          { acao: 'mesma', texto: `É a mesma compra: deixe só ${isSplitPair(itens) ? 'a sua parte' : 'um'}` },
          { acao: 'diferente', texto: 'São compras diferentes' },
        ],
        titulo: 'Esse parcelamento está duas vezes?',
      };
    case 'compra_e_parcelas':
      return {
        linhas: [`A) Valor cheio: ${expenseLine(first)}`, `B) Parcelado: ${planLine(second)}`],
        opcoes: [
          { acao: 'mesma', texto: 'É a mesma: deixe só as parcelas' },
          { acao: 'diferente', texto: 'São compras diferentes' },
        ],
        titulo: 'A compra entrou inteira e também parcelada?',
      };
    case 'cobranca_repetida':
      return {
        linhas: [`🏦 ${expenseLine(first)}`, `🏦 ${expenseLine(second)}`, 'O banco mostra as duas cobranças. Vale conferir com a loja.'],
        opcoes: [
          { acao: 'diferente', texto: 'Foram duas compras mesmo' },
          { acao: 'mesma', texto: 'Cobraram duas vezes: conte só uma' },
        ],
        titulo: 'A loja cobrou duas vezes?',
      };
    case 'fatura_como_gasto':
      return {
        linhas: [`📝 ${expenseLine(first)}`, 'As compras do cartão já estão nos seus gastos. Somar a fatura conta tudo de novo.'],
        opcoes: [
          { acao: 'mesma', texto: 'É a fatura: não some nos gastos' },
          { acao: 'diferente', texto: 'Continue contando como gasto' },
        ],
        titulo: 'Isso é o pagamento da fatura?',
      };
    default:
      return {
        linhas: [`A) ${expenseLine(first)} · ${sourceLabel(first)}`, `B) ${expenseLine(second)} · ${sourceLabel(second)}`],
        opcoes: [
          { acao: 'mesma', texto: `É a mesma: deixe só ${isSplitPair(itens) ? 'a sua parte' : 'um'}` },
          { acao: 'diferente', texto: 'São gastos diferentes' },
        ],
        titulo: tipo === 'parcela_repetida' ? 'Essa parcela está duas vezes?' : 'Esse gasto está duas vezes?',
      };
  }
}

// Conta dividida e cobrança têm acertos ligados a elas; nunca são as descartadas. Depois vale o que
// a pessoa anotou, com o nome e a categoria que ela escolheu: do banco vêm o vínculo e o valor.
function keepScore(expense) {
  return (isShared(expense) ? 100 : 0) + (expense.parcelaId ? 20 : 0) + (isImported(expense) ? 0 : 15) +
    (expense.bancoId ? 10 : 0) + (expense.previsto ? -5 : 0);
}

// `whyKeep` diz por que um gasto não pode sair: ele é parte de uma conta dividida que ainda está em aberto.
function createReviewService({ dateUtils, financeData, now = () => new Date(), rules, whyKeep = async () => null }) {
  const today = () => dateUtils.todayIso(now());

  async function loadContext(tag) {
    const period = { from: `${addMonthsIso(today(), -2).slice(0, 7)}-01`, to: addMonthsIso(today(), 2) };
    const [expenses, [pending, ignored, preferences]] = await Promise.all([
      financeData.listExpenses(tag, period),
      financeData.readAll(tag, ['revisao/pendentes', 'revisao/ignorados', 'preferencias']),
    ]);

    return { expenses, ignored: ignored || {}, pending: pending || {}, preferences: preferences || {} };
  }

  function issuesFrom({ expenses, ignored, pending, preferences }) {
    const byPath = new Map(expenses.map((expense) => [expense.path, expense]));
    const fromBank = Object.entries(pending).flatMap(([key, item]) => {
      const link = item?.origem === 'fatura_csv' ? 'faturaId' : 'bancoId';
      const free = (expense) => expense && (!expense[link] || ['estorno', 'sumiu'].includes(item.tipo));
      const itens = Object.values(item?.candidatos || {}).map((path) => byPath.get(path)).filter(free);

      return item?.data ? [{ cents: toCents(item.valor), id: key, item: { ...item, key }, itens, tipo: item.tipo }] : [];
    });
    const local = findDuplicates(expenses, { ignored })
      .filter(({ tipo }) => tipo !== 'fatura_como_gasto' || preferences.faturaComoGasto !== true);

    return [
      // Sem candidato não há o que comparar: a compra é nova e entra na próxima conferência.
      ...fromBank.filter(({ itens, tipo }) => tipo === 'fatura' || itens.length),
      ...local,
    ].map((issue) => {
      const { opcoes, ...view } = describeIssue(issue);

      return { ...issue, ...view, opcoes: [...opcoes, LATER] };
    });
  }

  async function list(tag) {
    return issuesFrom(await loadContext(tag));
  }

  // Tira `drop` e aproveita dele o vínculo com o banco e a categoria, se faltarem em `keep`.
  function mergeInto(changes, keep, drop) {
    changes[drop.path] = null;

    if (drop.bancoId && !keep.bancoId) {
      changes[`${keep.path}/bancoId`] = drop.bancoId;
      changes[`${keep.path}/conta`] = drop.conta || null;
      changes[`${keep.path}/contaId`] = drop.contaId || null;
      changes[`${keep.path}/previsto`] = null;
    } else if (drop.bancoId) {
      changes[`banco/movimentos/${drop.bancoId}`] = record({ data: drop.date }, 'fora');
    }

    if (drop.faturaId && !keep.faturaId) {
      changes[`${keep.path}/faturaId`] = drop.faturaId;
    }

    // O valor exato é o do banco ou da fatura.
    if (isImported(drop) && !isImported(keep) && !isShared(keep) && toCents(drop.value) !== toCents(keep.value)) {
      changes[`${keep.path}/value`] = Number(drop.value);
    }

    if ((!keep.cat || keep.cat === 'Outros') && drop.cat && drop.cat !== 'Outros') {
      changes[`${keep.path}/cat`] = drop.cat;
    }

    return drop;
  }

  function mergeExpenses(changes, a, b) {
    return keepScore(b) > keepScore(a) ? mergeInto(changes, b, a) : mergeInto(changes, a, b);
  }

  // Um parcelamento pode ir muito além dos meses já carregados.
  async function loadPlans(tag, ids, dates) {
    const plans = plansOf(await financeData.listExpenses(tag, {
      from: addMonthsIso([...dates].sort()[0], -MAX_PLAN_MONTHS), to: addMonthsIso(today(), MAX_PLAN_MONTHS),
    }));

    return ids.map((id) => plans.find((plan) => plan.id === id));
  }

  async function mergePlans(tag, changes, issue) {
    const [a, b] = await loadPlans(tag, issue.planos, issue.itens.map(({ date }) => date));

    if (!a || !b) {
      return 0;
    }

    const confirmed = ({ itens }) => itens.filter(({ bancoId }) => bancoId).length;
    // Mesma ordem de `keepScore`; entre dois iguais, fica o que o banco mais confirmou.
    const [keep, drop] = (isShared(b.itens[0]) - isShared(a.itens[0]) || isImported(a.itens[0]) - isImported(b.itens[0]) ||
      confirmed(b) - confirmed(a)) > 0 ? [b, a] : [a, b];
    let removed = 0;

    drop.itens.forEach((expense) => {
      const twin = keep.itens.find(({ parcelaNum }) => Number(parcelaNum) === Number(expense.parcelaNum));

      if (twin) {
        removed += toCents(mergeInto(changes, twin, expense).value);
      } else {
        changes[`${expense.path}/parcelaId`] = keep.id;
      }
    });

    return removed;
  }

  function importerFor(tag, item, expenses) {
    return createImporter({
      expenses, monthKeyOf: financeData.monthKeyOf, now: now(), source: item.origem === 'fatura_csv' ? 'fatura_csv' : 'banco', tag,
    });
  }

  function importChanges(tag, item, expenses) {
    const importer = importerFor(tag, item, expenses);

    importer.add({ ...item, parcela: item.parcela || null });

    return importer.finish().changes;
  }

  async function dropForecasts(tag, changes, installment) {
    const [plan] = await loadPlans(tag, [installment.parcelaId], [installment.date]);

    return (plan?.itens || []).filter(({ parcelaNum, previsto }) => previsto && Number(parcelaNum) >= Number(installment.parcelaNum))
      .map(({ path }) => {
        changes[path] = null;
        return path;
      }).length;
  }

  // Quem respondeu que são compras diferentes não ouve a mesma pergunta quando elas estiverem lado a lado.
  function ignoreAnswered(changes, asked, expenses) {
    const added = Object.entries(changes).filter(([path, value]) => value && path.startsWith('gastos/'))
      .map(([path, value]) => ({ ...value, id: path.split('/').pop(), path }));

    asked.forEach((expense) => {
      const known = expense.parcelaId ? expenses.filter(({ parcelaId }) => parcelaId === expense.parcelaId) : [expense];

      findDuplicates([...known, ...added]).forEach(({ id }) => {
        changes[`revisao/ignorados/${id}`] = today();
      });
    });
  }

  async function resolvePending(tag, issue, action, target, expenses) {
    const { item, itens, tipo } = issue;
    const fromBank = item.origem !== 'fatura_csv';
    const changes = { [`revisao/pendentes/${item.key}`]: null };
    const chosen = itens.find(({ id }) => id === target) || itens[0];
    const leaveOut = () => {
      if (!fromBank) {
        return;
      }

      changes[`banco/movimentos/${item.key}`] = record(item, 'fora');

      // A compra devolvida sai junto com o estorno, menos quando ela é a anotação que fica.
      if (item.compra && (action === 'remover' || !item.compra.ligada)) {
        changes[`banco/movimentos/${item.compra.key}`] = record(item.compra, 'fora');
      }
    };

    if (action === 'diferente' || action === 'gasto') {
      Object.assign(changes, importChanges(tag, item, expenses));
      ignoreAnswered(changes, itens, expenses);

      if (action === 'gasto') {
        Object.assign(changes, rules.changesFor(item.desc, { natureza: TIPOS.GASTO }));
      }

      return { changes, message: `Certo, lancei *${item.desc}* (${formatMoney(item.valor)}) como compra separada.` };
    }

    if (action === 'fatura') {
      leaveOut();
      Object.assign(changes, rules.changesFor(item.desc, { natureza: TIPOS.FATURA }));

      return { changes, message: `Anotado: boletos de *${item.desc}* são fatura do cartão e não somam nos gastos.` };
    }

    if (tipo === 'compra_inteira') {
      const split = chosen.valorBruto ? chosen : null;

      changes[chosen.path] = null;
      Object.entries(importChanges(tag, { ...item, cat: chosen.cat || item.cat, desc: chosen.desc || item.desc }, expenses))
        .forEach(([path, value]) => {
          changes[path] = split && path.startsWith('gastos/') ? asShare(value, split) : value;
        });

      return {
        changes,
        message: `Troquei *${chosen.desc}* de ${formatMoney(chosen.value)} por ${item.parcela.total}x de ${priceText(split ? asShare({ value: item.valor }, split) : { value: item.valor })}.`,
        removed: toCents(chosen.value),
      };
    }

    if (tipo === 'parcela_sumiu') {
      if (action === 'manter') {
        changes[`${chosen.path}/previsto`] = null;

        return { changes, message: `Mantive *${chosen.desc}* nos gastos.` };
      }

      const count = await dropForecasts(tag, changes, chosen);

      return { changes, message: `Tirei ${count} ${count === 1 ? 'parcela prevista' : 'parcelas previstas'} de *${planName(chosen)}*.` };
    }

    if (action === 'remover') {
      changes[chosen.path] = null;

      if (tipo === 'sumiu') {
        changes[`banco/movimentos/${item.key}`] = null;
      } else {
        leaveOut();
      }

      return { changes, message: `Tirei *${chosen.desc}* (${formatMoney(chosen.value)}) dos gastos.`, removed: toCents(chosen.value) };
    }

    if (action === 'manter') {
      if (tipo === 'sumiu') {
        changes[`banco/movimentos/${item.key}`] = null;
        changes[`${chosen.path}/bancoId`] = null;
      } else {
        leaveOut();
      }

      return { changes, message: `Mantive *${chosen.desc}* nos gastos.` };
    }

    const importer = importerFor(tag, item, expenses);

    importer.connect(chosen, item);

    const { adjusted, changes: linked } = importer.finish();

    return {
      changes: { ...changes, ...linked },
      message: `Certo, *${chosen.desc}* fica uma vez só${adjusted.length ? `, com o valor exato: ${formatMoney(item.valor)}` : ''}.`,
      removed: toCents(item.valor),
    };
  }

  async function resolveLocal(tag, issue, action) {
    const [first, second] = issue.itens;
    const changes = {};

    if (action === 'diferente') {
      if (issue.tipo === 'fatura_como_gasto') {
        changes[`${first.path}/contarComoGasto`] = true;
      } else {
        changes[`revisao/ignorados/${issue.id}`] = today();
      }

      return { changes, message: 'Certo, mantive como está e não pergunto de novo sobre isso.' };
    }

    if (issue.tipo === 'fatura_como_gasto') {
      changes[first.path] = null;
      changes[`pagamentosFatura/${first.id}`] = { data: first.date, desc: first.desc, valor: Number(first.value) };

      return { changes, message: `Tirei *${first.desc}* dos gastos e guardei como pagamento de fatura.`, removed: toCents(first.value) };
    }

    if (issue.tipo === 'parcelamento_repetido') {
      const removed = await mergePlans(tag, changes, issue);

      return { changes, message: 'Juntei os dois parcelamentos em um só.', removed };
    }

    if (issue.tipo === 'compra_e_parcelas') {
      changes[first.path] = null;

      if (first.bancoId) {
        changes[`banco/movimentos/${first.bancoId}`] = record({ data: first.date }, 'fora');
      }

      const split = isSplitPair(issue.itens) && first.valorBruto ? first : null;

      if (split) {
        const [plan] = await loadPlans(tag, issue.planos, [second.date]);

        plan?.itens.forEach((expense) => {
          changes[expense.path] = asShare(expense, split);
        });
      }

      return {
        changes,
        message: `Tirei o valor cheio de *${first.desc}* e deixei as parcelas${split ? ', só com a sua parte' : ''}.`,
        removed: toCents(first.value),
      };
    }

    const dropped = mergeExpenses(changes, first, second);

    return {
      changes,
      message: issue.tipo === 'cobranca_repetida'
        ? 'Contei só uma. Guarde o comprovante e peça o estorno para a loja.'
        : `Deixei só ${isSplitPair(issue.itens) ? 'a sua parte' : 'um'} e tirei ${formatMoney(dropped.value)} repetidos.`,
      removed: toCents(dropped.value),
    };
  }

  // Ponto único de decisão, usado pelo WhatsApp e pelo painel.
  async function resolve(tag, id, action, target) {
    const context = await loadContext(tag);
    const issue = issuesFrom(context).find((candidate) => candidate.id === id);

    if (!issue || !issue.opcoes.some(({ acao }) => acao === action) || action === LATER.acao) {
      return null;
    }

    const { changes, message, removed = 0 } = issue.item
      ? await resolvePending(tag, issue, action, target, context.expenses)
      : await resolveLocal(tag, issue, action);
    // A parte de uma conta dividida pode ser trocada pelas parcelas do banco, com a mesma divisão. Sumir, não.
    const written = Object.values(changes).filter(Boolean);
    const isReplaced = ({ divisaoId }) => divisaoId && written.some((value) => value.divisaoId === divisaoId);
    const reason = await whyKeep(tag, context.expenses.filter((expense) => changes[expense.path] === null && !isReplaced(expense)));

    if (reason) {
      return { kept: true, message: reason, removed: 0 };
    }

    await financeData.commit(tag, changes, { undoInfo: { resumo: issue.titulo }, undoPath: UNDO_PATH });

    return { message, removed };
  }

  function questionText(issue, position) {
    return [
      `❓ ${position ? `*${position}* · ` : ''}${issue.titulo}`,
      ...issue.linhas,
      '',
      ...issue.opcoes.map(({ texto }, index) => `*${index + 1}* - ${texto}`),
    ].join('\n');
  }

  function ask(issues, { done = 0, removed = 0, skipped = [] } = {}) {
    const waiting = issues.filter(({ id }) => !skipped.includes(id));

    if (!waiting.length) {
      return null;
    }

    const seen = done + skipped.length;

    return {
      message: questionText(waiting[0], `${seen + 1} de ${seen + waiting.length}`),
      pending: { acao: 'revisar', atual: waiting[0].id, feitos: done, pulados: skipped, retirado: removed },
    };
  }

  function closingMessage({ done, removed, skipped }) {
    return [
      '✅ *Revisão concluída!*',
      removed > 0 ? `${formatMoney(removed / 100)} deixaram de ser contados duas vezes.` : 'Nenhum valor foi alterado.',
      ...(skipped.length ? [`${skipped.length} ${skipped.length === 1 ? 'caso ficou' : 'casos ficaram'} para depois. Envie *revisar* quando quiser.`] : []),
      ...(done > 0 ? ['Se mudar de ideia sobre a última resposta: *desfazer revisão*.'] : []),
    ].join('\n');
  }

  async function start(session) {
    return ask(await list(sessionTag(session))) || {
      message: '✅ Não encontrei compra repetida, parcela duplicada nem fatura contada como gasto. Seus números estão limpos.',
    };
  }

  // Uma pergunta só, logo depois de dividir: a conta já estava nos gastos, anotada ou trazida pelo banco?
  async function askAboutSplit(session, splitId) {
    const issue = (await list(sessionTag(session))).find(({ itens }) => itens.some(({ divisaoId }) => divisaoId === splitId));

    return issue ? { message: questionText(issue), pending: { acao: 'revisar', atual: issue.id, avulsa: true } } : null;
  }

  // Toda pergunta da revisão é feita para o "sim" tirar o que sobra e o "não" manter como está.
  function chosenOption(issue, { later, no, sure, text }) {
    const command = normalizedCommand(text);
    const number = command.match(/^(?:opcao )?(\d)$/);

    if (number) {
      return issue.opcoes[Number(number[1]) - 1] || null;
    }

    const [, wanted] = [
      [later || /^(?:pular|proxim[ao])$/.test(command), ['depois']],
      [sure || /^(?:e a mesma|a mesma|mesma|mesma compra|repetid[ao]|duplicad[ao])$/.test(command), ['mesma', 'fatura', 'remover']],
      [no || /^(?:diferentes?|sao diferentes|outra|outra compra)$/.test(command), ['diferente', 'gasto', 'manter']],
    ].find(([matched]) => matched) || [];
    const matches = wanted ? issue.opcoes.filter(({ acao }) => wanted.includes(acao)) : [];

    return matches.length === 1 ? matches[0] : null;
  }

  async function replySingle(tag, pending, answer) {
    const issue = (await list(tag)).find(({ id }) => id === pending.atual);
    const option = issue ? chosenOption(issue, answer) : null;

    if (issue && !option && !answer.leave) {
      return null;
    }

    if (!issue || !option || option.acao === LATER.acao) {
      return { clear: true, message: issue ? 'Ok, deixei para depois. Envie *revisar* quando quiser.' : 'Esse caso já tinha sido resolvido.' };
    }

    const { kept, message } = await resolve(tag, issue.id, option.acao, option.alvo);

    return { clear: true, message: kept ? message : `${message}\nSe mudar de ideia: *desfazer revisão*.` };
  }

  async function reply(session, pending, answer) {
    if (pending.avulsa) {
      return await replySingle(sessionTag(session), pending, answer);
    }

    const { later, leave, text } = answer;
    const command = normalizedCommand(text);
    const tag = sessionTag(session);
    const state = { done: pending.feitos || 0, removed: pending.retirado || 0, skipped: Object.values(pending.pulados || {}) };

    // "Depois" pula só esta pergunta. "Agora não" para a revisão.
    if (leave || STOP.test(command) || (later && command !== 'depois')) {
      return { clear: true, message: 'Parei por aqui. O que você já respondeu ficou salvo. Para continuar: *revisar*.' };
    }

    const issue = (await list(tag)).find(({ id }) => id === pending.atual);

    if (!issue) {
      return /^\d$/.test(command) || answer.sure || answer.no ? ask(await list(tag), state) || { clear: true, message: closingMessage(state) } : null;
    }

    const option = chosenOption(issue, answer);

    if (!option) {
      return /^\d+$/.test(command) ? { message: `Responda com um número de 1 a ${issue.opcoes.length} ou *parar*.` } : null;
    }

    let message = 'Ok, deixei para depois.';

    if (option.acao === LATER.acao) {
      state.skipped.push(issue.id);
    } else {
      const result = await resolve(tag, issue.id, option.acao, option.alvo);

      message = result?.message || 'Esse caso já tinha sido resolvido.';

      if (result?.kept) {
        state.skipped.push(issue.id);
      } else {
        state.done += 1;
        state.removed += result?.removed || 0;
      }
    }

    const next = ask(await list(tag), state);

    return next
      ? { ...next, message: `${message}\n\n${next.message}` }
      : { clear: true, message: `${message}\n\n${closingMessage(state)}` };
  }

  async function undo(session) {
    const undone = await financeData.undo(sessionTag(session), UNDO_PATH);

    return undone
      ? '↩️ Desfiz a última resposta da revisão. Está como antes.'
      : 'Não há revisão recente para desfazer.';
  }

  return { askAboutSplit, list, reply, resolve, start, undo };
}

module.exports = {
  expenseLine,
  createReviewService,
  isReviewCommand,
  isUndoReviewCommand,
  planName,
};
