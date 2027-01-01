'use strict';

const { createCategorizer } = require('../bank/category-map');
const { TIPOS, classifyMovements, isSameBillPayment } = require('../bank/classify');
const { findConnection, parseConnections } = require('../bank/connections');
const { createBankProviders } = require('../bank/providers');
const { buildSyncPlan } = require('../bank/sync-plan');
const { addDaysIso, addMonthsIso } = require('./card-cycle');
const { formatCents, formatDateBr, formatMoney, formatShort, normalizedCommand, toCents } = require('./finance-utils');
const { sessionTag } = require('./user-data');

const CACHE_MS = 10 * 60 * 1000;
const MAX_DAYS = 120;
const LIST_LIMIT = 6;
const UNDO_PATH = 'banco/ultimoLote';
const NOT_CONNECTED = 'Nenhuma conexão bancária habilitada para este número e esta conta do SalvaMoney.';
const UNAVAILABLE = 'O Meu Pluggy não respondeu a tempo ou a configuração precisa de atenção. Confira no aplicativo e tente novamente.';
const LINK_UNAVAILABLE = 'O banco não respondeu a tempo. Tente de novo em alguns minutos.';
const PROBLEMS = {
  autorizacao: '⚠️ Uma conexão precisa ser renovada no Meu Pluggy.',
  indisponivel: '⚠️ Um dos bancos não respondeu agora.',
  sem_contas: '⚠️ Uma conexão ainda não mostrou contas nem cartões.',
};
// Quem ligou o banco pelo link renova por aqui mesmo, sem o aplicativo do Meu Pluggy.
const LINK_PROBLEMS = { ...PROBLEMS, autorizacao: '⚠️ Um banco pediu uma nova autorização. Para renovar: *reconectar banco*.' };

const problemText = (viaLink, problem) => (viaLink ? LINK_PROBLEMS : PROBLEMS)[problem];

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

function shortDate(iso) {
  return formatDateBr(iso).slice(0, 5);
}

function bankWarnings({ missingValue, partial, problems, simulated, viaLink }) {
  return [
    // Números de um banco de mentira nunca aparecem sem este aviso.
    simulated ? '🧪 *Dados de demonstração.* Este banco não existe: os valores abaixo são inventados para teste.' : '',
    ...new Set(problems.map((problem) => `${problemText(viaLink, problem)} Os números não incluem esse banco.`)),
    missingValue ? `⚠️ ${plural(missingValue, 'compra em outra moeda veio', 'compras em outra moeda vieram')} sem o valor em reais e não entrou na conta.` : '',
    partial && !problems.length ? '⚠️ O banco ainda está atualizando e pode faltar alguma movimentação.' : '',
  ].filter(Boolean);
}

const OWN = '(?:(?:com |d[oa]s? |n[oa]s? |de )?(?:[oa]s? )?(?:meus? |minhas? )?)';
const BANK = '(?:bancos?|contas?(?: do banco)?|cart(?:ao|oes)|pluggy|banco do brasil|bradesco|c6|caixa|inter|itau|mercado pago|neon|nubank|picpay|santander|sicoob|sicredi)';
// "conciliar banco", "sincroniza com meu banco", "puxa minhas compras do nubank".
const SYNC = new RegExp(`^(?:me )?(?:(?:concili|sincroniz|atualiz|import|pux|busc)a[r]?|revisar) (?:${OWN}(?:gastos?|compras?|extratos?|transacoes|movimentacoes|lancamentos) )?${OWN}${BANK}(?: ${BANK})?(?: (?:dos |de )?(?:ultimos )?(\\d{1,3}) dias)?$`);

function parseSyncCommand(text) {
  const command = normalizedCommand(text);
  const sync = command.match(SYNC) || command.match(/^(?:conciliar|conciliacao|conciliacao bancaria)$/);

  if (sync) {
    return { action: 'sync', days: sync[1] ? Math.min(Math.max(Number(sync[1]), 7), MAX_DAYS) : null };
  }

  const auto = command.match(/^(ativar|ligar|desativar|desligar|parar) conciliacao(?: automatica)?$/);

  if (auto) {
    return { action: /^(?:ativar|ligar)$/.test(auto[1]) ? 'auto_on' : 'auto_off' };
  }

  if (/^desfazer (?:a )?(?:ultima )?conciliacao$/.test(command)) {
    return { action: 'undo' };
  }

  return /^(?:meus )?gastos do banco$|^meu mes no banco$/.test(command) ? { action: 'summary' } : null;
}

// De qual lançamento depende cada movimentação conferida. Quem apagou ou juntou o gasto depois
// não o vê voltar ao desfazer, e pergunta já respondida não é refeita.
function ownersOf(changes) {
  const owners = new Map();

  Object.entries(changes).forEach(([path, value]) => {
    const key = path.endsWith('/bancoId') ? value : path.startsWith('gastos/') && value?.bancoId;

    if (key) {
      owners.set(`banco/movimentos/${key}`, path.replace(/\/bancoId$/, ''));
    }
  });

  return (path) => (path.startsWith('revisao/pendentes/') ? path : owners.get(path) || null);
}

// O que a pessoa anotou sem os centavos e agora tem o valor certo.
function exactValues(adjusted, source) {
  const shown = adjusted.slice(0, 3).map(({ antes, desc, valor }) => `${desc} ${formatShort(toCents(antes))} → ${formatMoney(valor)}`);
  const more = adjusted.length - shown.length;

  return shown.length ? [`✏️ Valor exato ${source}: ${shown.join(', ')}${more ? ` e mais ${more}` : ''}.`] : [];
}

function createBankSyncService({
  dateUtils, env = process.env, fetchImpl = fetch, financeData, linkedConnection = async () => null, logger = console,
  notConnected = NOT_CONNECTED, now = () => new Date(), providers = createBankProviders({ fetchImpl, now }), rules,
}) {
  const connections = parseConnections(env.PLUGGY_PERSONAL_CONNECTIONS);
  // Cada conexão é lida pelo provedor em que nasceu. As antigas, sem essa marca, são do Pluggy.
  const readerOf = (connection) => providers.byName(connection.provider) || providers.byName();
  const cache = new Map();
  const running = new Map();
  const today = () => dateUtils.todayIso(now());

  // Cadastrada no servidor (Meu Pluggy), de quem cuida do bot.
  function hasOwnerSetup(session, phone) {
    return Boolean(findConnection(connections, phone, session));
  }

  async function connectionOf(session, phone) {
    return findConnection(connections, phone, session) || await linkedConnection(session, phone);
  }

  async function isConnected(session, phone) {
    return Boolean(await connectionOf(session, phone));
  }

  function defaultStart(days) {
    // Mês passado inteiro: cobre a fatura que fechou e compras lançadas com atraso.
    return days
      ? addDaysIso(today(), 1 - days)
      : `${addMonthsIso(today(), -1).slice(0, 7)}-01`;
  }

  // Guarda por poucos minutos, só em memória, para o SIM não consultar tudo de novo.
  async function getSnapshot(session, phone, { days = null, fresh = false } = {}) {
    const connection = await connectionOf(session, phone);

    if (!connection) {
      return null;
    }

    const tag = sessionTag(session);
    const from = defaultStart(days);
    // Banco ligado ou desligado há pouco: o que estava guardado já não vale.
    const items = `${connection.provider || ''}:${connection.itemIds.join()}`;
    const saved = cache.get(tag);

    if (!fresh && saved && saved.items === items && saved.expiresAt > now().getTime() && saved.snapshot.from <= from && saved.snapshot.to === today()) {
      return saved.snapshot;
    }

    const query = `${tag}:${from}:${items}`;

    if (!running.has(query)) {
      running.set(query, readerOf(connection).fetchSnapshot(connection, { from, to: today() }).finally(() => running.delete(query)));
    }

    const snapshot = { ...await running.get(query), viaLink: Boolean(connection.viaLink) };

    if (snapshot.available) {
      cache.set(tag, { expiresAt: now().getTime() + CACHE_MS, items, snapshot });
    }

    return snapshot;
  }

  async function planFor(tag, snapshot) {
    const period = { from: addMonthsIso(snapshot.from, -2), to: addMonthsIso(snapshot.to, 2) };
    const [expenses, [bank, pending, customCategories], userRules] = await Promise.all([
      financeData.listExpenses(tag, period),
      financeData.readAll(tag, ['banco', 'revisao/pendentes', 'categorias']),
      rules.load(tag),
    ]);

    return {
      ...buildSyncPlan({
        bank: bank || {},
        categoryOf: createCategorizer({ customCategories: customCategories || {}, ruleFor: userRules.categoryFor }),
        expenses,
        monthKeyOf: financeData.monthKeyOf,
        natureOf: (row) => userRules.natureFor(row.description),
        now: now(),
        pending: pending || {},
        snapshot,
        tag,
        today: today(),
      }),
      state: bank?.estado || {},
    };
  }

  async function apply(tag, snapshot, plan) {
    // Conferência sem novidade não apaga a possibilidade de desfazer a anterior.
    const changed = plan.importadas.length > 0 || plan.ligadas > 0;

    await financeData.commit(tag, {
      ...plan.changes,
      'banco/estado/ate': snapshot.to,
      'banco/estado/iniciadoEm': plan.state.iniciadoEm || now().toISOString(),
      'banco/estado/sincronizadoEm': now().toISOString(),
      // Com a autorização renovada, o histórico anterior aponta para ids que não existem mais.
      ...(plan.renovadas && !changed ? { [UNDO_PATH]: null } : {}),
    }, changed ? {
      ownerOf: ownersOf(plan.changes), undoInfo: { importadas: plan.importadas.map(({ id }) => id), ligadas: plan.ligadas }, undoPath: UNDO_PATH,
    } : {});
  }

  function unavailableMessage(snapshot) {
    return [
      ...new Set(snapshot.problems.map((problem) => problemText(snapshot.viaLink, problem))),
      snapshot.viaLink ? 'Se conectou agora, espere alguns minutos e tente de novo.' : 'Abra o Meu Pluggy, confira a autorização e tente de novo.',
    ].join('\n');
  }

  function sumCents(expenses) {
    return expenses.reduce((total, expense) => total + toCents(expense.value), 0);
  }

  function outsideLines(plan) {
    const rows = [
      ...plan.faturas.map((row) => [row, 'fatura do cartão']),
      ...plan.transferencias.map((row) => [row, 'entre suas contas']),
      ...plan.investimentos.map((row) => [row, row.flow === 'saida' ? 'guardado/investido' : 'resgate']),
      ...plan.inteiras.map((row) => [row, 'já entra pelas parcelas']),
      ...plan.faturasParceladas.map((row) => [row, 'fatura parcelada']),
    ].sort(([a], [b]) => b.date.localeCompare(a.date));

    return rows.length ? [
      '',
      `🚫 *Fora da conta* (${plural(rows.length, 'movimentação', 'movimentações')}, não é gasto novo):`,
      ...rows.slice(0, 4).map(([row, reason]) => `• ${shortDate(row.date)} · ${formatCents(row.cents)} · ${reason}`),
      ...(rows.length > 4 ? [`• e mais ${rows.length - 4}`] : []),
    ] : [];
  }

  function newLines(plan) {
    const biggest = [...plan.importadas].sort((a, b) => b.value - a.value);

    return biggest.length ? [
      '',
      `🆕 *${plural(biggest.length, 'compra nova', 'compras novas')}*: ${formatCents(sumCents(biggest))}`,
      ...biggest.slice(0, LIST_LIMIT).map((expense) =>
        `• ${shortDate(expense.date)} · ${expense.desc} · ${formatMoney(expense.value)} · ${expense.cat}`),
      ...(biggest.length > LIST_LIMIT ? [`• e mais ${biggest.length - LIST_LIMIT}`] : []),
    ] : [];
  }

  function installmentLine(plan) {
    const ongoing = plan.parcelamentos.filter(({ last, total }) => last.parcela.num < total);
    const monthly = ongoing.reduce((total, { last }) => total + toCents(last.valor), 0);

    return ongoing.length
      ? [`🔁 ${plural(ongoing.length, 'parcelamento em andamento', 'parcelamentos em andamento')}: ${formatCents(monthly)} por mês já reservados nos próximos meses.`]
      : [];
  }

  function uncategorizedLine(plan) {
    const count = plan.importadas.filter(({ cat }) => cat === 'Outros').length;

    return count ? [`📂 ${plural(count, 'compra ficou', 'compras ficaram')} sem categoria. Para organizar: *organizar categorias*.`] : [];
  }

  function refundLine(plan) {
    const loose = plan.estornos.filter(({ compra, lancamento }) => !compra && !lancamento);
    const total = loose.reduce((sum, { row }) => sum + row.cents, 0);

    return loose.length ? [`↩️ ${plural(loose.length, 'estorno', 'estornos')} de ${formatCents(total)} sem a compra correspondente no período.`] : [];
  }

  function previewMessage(snapshot, plan) {
    const doubts = plan.duvidas.length;

    return [
      `🏦 *Conferi seus bancos* de ${shortDate(snapshot.from)} a ${shortDate(snapshot.to)}`,
      ...bankWarnings(snapshot),
      '',
      ...(plan.conhecidas ? [`✅ ${plural(plan.conhecidas, 'compra já estava', 'compras já estavam')} no SalvaMoney.`] : []),
      ...exactValues(plan.acertadas, 'pelo banco'),
      ...installmentLine(plan),
      ...refundLine(plan),
      ...newLines(plan),
      ...outsideLines(plan),
      ...(doubts ? ['', `❓ ${plural(doubts, 'caso precisa', 'casos precisam')} da sua resposta.${plan.importadas.length ? ' Pergunto um por um depois.' : ''}`] : []),
    ].filter((line, index, lines) => line || lines[index - 1]).join('\n');
  }

  // Nenhum gasto novo entra no orçamento antes do SIM, a não ser no modo automático.
  async function preview(session, phone, days) {
    const snapshot = await getSnapshot(session, phone, { days, fresh: true });

    if (!snapshot.available) {
      return unavailableMessage(snapshot);
    }

    const tag = sessionTag(session);
    const plan = await planFor(tag, snapshot);
    const text = previewMessage(snapshot, plan);
    const review = plan.duvidas.length > 0;

    if (!plan.importadas.length || plan.state.automatica) {
      await apply(tag, snapshot, plan);

      const ending = plan.importadas.length
        ? '✅ Lancei as compras novas. Para voltar atrás: *desfazer conciliação*.'
        : 'Tudo certo: nada novo para lançar.';

      return { message: [text, ...(review && !plan.importadas.length ? [] : ['', ending])].join('\n'), review };
    }

    return {
      message: `${text}\n\nResponda *SIM* para lançar as novas ou *NÃO* para deixar como está.`,
      // A pergunta guardada não leva a lista: o extrato não é gravado.
      pending: {
        acao: 'conciliar',
        dias: days,
        resumo: `🏦 Lanço nos seus gastos ${plan.importadas.length === 1 ? 'a *compra nova*' : `as *${plan.importadas.length} compras novas*`} do banco (${formatCents(sumCents(plan.importadas))})? Responda *SIM* para lançar ou *NÃO* para deixar como está.`,
      },
    };
  }

  async function confirm(session, phone, pending) {
    const tag = sessionTag(session);
    const snapshot = await getSnapshot(session, phone, { days: pending.dias || null });

    if (!snapshot?.available) {
      return hasOwnerSetup(session, phone) ? UNAVAILABLE : LINK_UNAVAILABLE;
    }

    // Refaz a conta com o que está gravado agora: algo pode ter sido lançado desde a prévia.
    const plan = await planFor(tag, snapshot);

    await apply(tag, snapshot, plan);

    return {
      message: [
        `✅ Pronto! Lancei ${plural(plan.importadas.length, 'compra', 'compras')} (${formatCents(sumCents(plan.importadas))}) e liguei ${plan.ligadas} que você já tinha anotado.`,
        ...installmentLine(plan),
        ...uncategorizedLine(plan),
        'Para voltar atrás: *desfazer conciliação*.',
        ...(plan.state.automatica ? [] : ['Quer que eu faça isso sozinho antes do fechamento? Envie *ativar conciliação automática*.']),
      ].join('\n'),
      review: plan.duvidas.length > 0,
    };
  }

  // Usado pelo fechamento e pelo saldo livre: só lança para quem ligou o modo automático.
  async function refresh(session, phone) {
    if (!await isConnected(session, phone)) {
      return null;
    }

    try {
      const tag = sessionTag(session);
      const snapshot = await getSnapshot(session, phone);

      if (!snapshot.available) {
        return { snapshot };
      }

      const plan = await planFor(tag, snapshot);

      if (plan.state.automatica) {
        await apply(tag, snapshot, plan);
      } else {
        // Nada é lançado, mas as dúvidas já podem ser respondidas na revisão.
        await financeData.commit(tag, Object.fromEntries(
          Object.entries(plan.changes).filter(([path]) => path.startsWith('revisao/pendentes/'))));
      }

      return { applied: Boolean(plan.state.automatica), plan, snapshot };
    } catch {
      logger.error?.('[banco] falha ao atualizar movimentações.');
      return { failed: true };
    }
  }

  // Pagamento de fatura que o banco já mostrou. Só consulta: não lança nada.
  async function findBillPayment(session, phone, payment) {
    const snapshot = await getSnapshot(session, phone).catch(() => null);

    if (!snapshot?.available) {
      return null;
    }

    const { natureFor } = await rules.load(sessionTag(session));

    return classifyMovements(snapshot.rows, snapshot.bills, (row) => natureFor(row.description))
      .find((row) => isSameBillPayment(row, payment)) || null;
  }

  function sumRows(rows) {
    return rows.reduce((total, row) => total + row.cents, 0);
  }

  // Total do mês sem contar duas vezes: fatura paga e transferência própria ficam de fora.
  async function summary(session, phone) {
    const snapshot = await getSnapshot(session, phone);

    if (!snapshot.available) {
      return unavailableMessage(snapshot);
    }

    const { natureFor } = await rules.load(sessionTag(session));
    const start = `${today().slice(0, 7)}-01`;
    const rows = classifyMovements(snapshot.rows, snapshot.bills, (row) => natureFor(row.description))
      .filter((row) => row.date >= start && row.flow === 'saida');
    const spending = rows.filter((row) => row.tipo === TIPOS.GASTO);
    const outside = [
      ['fatura do cartão', TIPOS.FATURA], ['entre suas contas', TIPOS.PROPRIA],
      ['guardado ou investido', TIPOS.INVESTIMENTO], ['fatura parcelada', TIPOS.FATURA_PARCELADA],
    ].map(([label, tipo]) => [label, sumRows(rows.filter((row) => row.tipo === tipo))]).filter(([, cents]) => cents);

    return [
      `🏦 *Seu mês no banco* até ${shortDate(snapshot.to)}`,
      ...bankWarnings(snapshot),
      '',
      ...snapshot.accounts.map((account) => {
        const mine = spending.filter((row) => row.account === account.key);

        return `${account.kind === 'CREDIT' ? '💳' : '🏦'} ${account.name}: ${formatCents(sumRows(mine))} em ${plural(mine.length, 'gasto', 'gastos')}`;
      }),
      `*Total gasto: ${formatCents(sumRows(spending))}*`,
      ...(outside.length ? ['', `🚫 Fora da conta: ${outside.map(([label, cents]) => `${label} ${formatCents(cents)}`).join(', ')}.`] : []),
      '',
      'Para lançar no SalvaMoney o que ainda falta, envie *conciliar banco*.',
    ].join('\n');
  }

  async function setAuto(session, enabled) {
    await financeData.note(sessionTag(session), { 'banco/estado/automatica': enabled });

    return enabled
      ? [
        '🔄 Conciliação automática ligada.',
        'Antes de cada fechamento eu confiro o banco, lanço as compras novas e separo o que for duvidoso para você decidir.',
        'Para desligar: *desativar conciliação automática*.',
      ].join('\n')
      : 'Conciliação automática desligada. Quando quiser conferir, envie *conciliar banco*.';
  }

  async function undo(session) {
    const tag = sessionTag(session);
    const record = await financeData.undo(tag, UNDO_PATH);

    if (!record) {
      return 'Não há conciliação recente para desfazer.';
    }

    const removed = Object.values(record.importadas || {}).filter((id) => record.apagados.includes(id)).length;
    const { automatica } = (await financeData.read(tag, 'banco/estado')) || {};

    if (automatica) {
      await financeData.commit(tag, { 'banco/estado/automatica': false });
    }

    return [
      removed
        ? `↩️ Desfiz a última conciliação: ${plural(removed, 'compra saiu', 'compras saíram')} do SalvaMoney. O que você anotou à mão continua lá.`
        : '↩️ Desfiz a última conciliação. O que você anotou voltou a ficar como antes.',
      ...(automatica ? ['Desliguei também a conciliação automática para ela não lançar tudo de novo.'] : []),
    ].join('\n');
  }

  async function process(session, phone, text) {
    const command = parseSyncCommand(text);

    if (!command) {
      return null;
    }

    if (!await isConnected(session, phone)) {
      return notConnected;
    }

    try {
      if (command.action === 'undo') {
        return await undo(session);
      }

      if (command.action === 'summary') {
        return await summary(session, phone);
      }

      if (command.action !== 'sync') {
        return await setAuto(session, command.action === 'auto_on');
      }

      return await preview(session, phone, command.days);
    } catch {
      logger.error?.('[banco] falha na conciliação.');
      return hasOwnerSetup(session, phone) ? UNAVAILABLE : LINK_UNAVAILABLE;
    }
  }

  return { confirm, findBillPayment, getSnapshot, hasOwnerSetup, process, refresh };
}

module.exports = {
  bankWarnings,
  createBankSyncService,
  exactValues,
  parseSyncCommand,
};
