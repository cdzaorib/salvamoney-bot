'use strict';

const { userPath } = require('../bot/user-data');
const { sameMerchant } = require('../bank/merchant');
const { shareByWeight } = require('../bot/charge-list');
const { toCents } = require('../bot/finance-utils');
const { isCountableExpense, isShared } = require('../services/transaction-store');
const { safeId } = require('./splits');

// Uma conta que se divide todo mês com as mesmas pessoas: o aluguel, a internet, uma assinatura.
//
//   usuarios/{tag}/divisoesRecorrentes/{id}   { id, ativa, criadaEm, dia, modelo, ultimoMes, avisadoEm }
//
// `modelo` é o rascunho da divisão, `ultimoMes` ('2026-09') o último mês já enviado ou pulado e `avisadoEm` o último
// mês em que o bot perguntou. Nada é cobrado
// sozinho: no dia, o bot pergunta a quem paga se já pode enviar, porque a conta de luz muda de valor e as pessoas mudam.
const MAX_RULES = 30;

function createRecurringSplits({ dateUtils, db, firebaseOps, now = () => new Date(), splits, todayIso, userData }) {
  const { ref, transaction, update } = firebaseOps;
  const pathOf = (tag, id) => `${userPath(tag)}/divisoesRecorrentes/${id}`;
  const monthOf = (iso) => iso.slice(0, 7);
  // O dia 31 cai no último dia dos meses mais curtos.
  const dateIn = (month, day) => `${month}-${String(Math.min(day, new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate())).padStart(2, '0')}`;
  const shiftMonth = (month, count) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + count, 1)).toISOString().slice(0, 7);

  function view(rule) {
    const month = shiftMonth(rule.ultimoMes, 1);
    const next = dateIn(month, rule.dia);

    return { ...rule, isAsked: rule.avisadoEm === month, isDue: rule.ativa !== false && next <= todayIso(), modelo: { ...rule.modelo, participants: Object.values(rule.modelo?.participants || {}) }, month, next };
  }

  const list = async (tag) => Object.values((await userData.readChild(tag, 'divisoesRecorrentes')) || {}).filter((rule) => rule?.id && rule.ativa !== false)
    .map(view).sort((a, b) => a.next.localeCompare(b.next) || a.id.localeCompare(b.id));

  async function get(tag, id) {
    const rule = await userData.readChild(tag, `divisoesRecorrentes/${id}`);

    return rule?.id && rule.ativa !== false ? view(rule) : null;
  }

  // As que chegaram no dia e esperam o "pode enviar" de quem paga.
  const waitingOn = async (tag) => (await list(tag)).filter(({ isDue }) => isDue);

  // A divisão mensal de onde veio esta conta, se ela ainda se repete. A primeira conta deu nome à regra; as outras levam o nome
  // dela e o mês. `id` é o da divisão ou o da cobrança, sem a pessoa.
  async function ruleOf(tag, id) {
    return await get(tag, id.startsWith('rec_') ? id.replace(/_\d{6}$/, '') : `rec_${id}`);
  }

  // Guarda a repetição de uma divisão que acabou de ser enviada (`draft.id`): a próxima é a do mês seguinte. Com `from`
  // ('2027-01'), nada foi enviado ainda, e esse é o mês da primeira.
  async function create(me, { day, draft, from = null }) {
    const id = `rec_${safeId(draft.id)}`;
    const known = await userData.readChild(me.tag, `divisoesRecorrentes/${id}`);

    if (known) {
      return { code: 'created_before', rule: view(known) };
    }

    if (!Number.isInteger(day) || day < 1 || day > 31) {
      return { code: 'invalid_day' };
    }

    if ((await list(me.tag)).length >= MAX_RULES) {
      return { code: 'limit' };
    }

    // O gasto que a primeira divisão aproveitou é só dela: as próximas não apontam para ele.
    const { date, expenseRef: _expenseRef, expenseRefs: _refs, id: _id, installmentMode: _mode, installments: _count, recurring: _recurring, ...modelo } = draft;
    const rule = { ativa: true, criadaEm: now().toISOString(), dia: day, id, modelo: JSON.parse(JSON.stringify(modelo)), ultimoMes: from ? shiftMonth(from, -1) : monthOf(date || todayIso()) };

    await update(ref(db), { [pathOf(me.tag, id)]: rule });

    return { code: 'created', rule: view(rule) };
  }

  // Fecha o mês de uma vez só: dois toques em "enviar" não abrem duas divisões.
  async function advance(tag, id, month) {
    const { committed } = await transaction(ref(db, `${pathOf(tag, id)}/ultimoMes`), (current) => (current === null ? current : current < month ? month : undefined));

    return committed;
  }

  // Envia a divisão deste mês. O id dela sai da regra e do mês, então repetir não cria outra.
  async function send(me, id, { totalCents = null } = {}) {
    const rule = await get(me.tag, id);

    if (!rule) {
      return { code: 'not_found' };
    }

    if (!rule.isDue) {
      return { code: 'not_due', rule };
    }

    const draft = totalCents === null ? rule.modelo : resized(rule.modelo, totalCents);

    if (!draft) {
      return { code: 'invalid_value', rule };
    }

    const noted = await alreadyNoted(me.tag, rule, draft);
    const result = await splits.create(me, {
      ...draft, date: rule.next, id: `${rule.id}_${rule.month.replace('-', '')}`, installmentMode: 'unica', installments: null, ...(noted ? { expenseRefs: [noted] } : {}),
    });

    if (['created', 'created_before'].includes(result.code)) {
      await advance(me.tag, id, rule.month);

      if (totalCents !== null) {
        await update(ref(db), { [`${pathOf(me.tag, id)}/modelo`]: draft });
      }
    }

    return { ...result, draft, reused: Boolean(noted), rule };
  }

  // A conta deste mês que quem paga já tinha anotado inteira ("paguei 1500 de aluguel"). É ela que passa a mostrar só a
  // parte da pessoa: sem isso, o mesmo aluguel entraria duas vezes nos gastos.
  async function alreadyNoted(tag, rule, draft) {
    if (draft.kind !== 'split') {
      return null;
    }

    const monthKey = dateUtils.monthKey(new Date(`${rule.next}T12:00:00.000Z`));
    const [found, another] = Object.entries((await userData.readChild(tag, `gastos/${monthKey}`)) || {}).filter(([, item]) => item && isCountableExpense(item) &&
      !isShared(item) && !item.parcelaId && toCents(item.value) === draft.totalCents && sameMerchant(item.desc, draft.description));

    return found && !another ? { id: found[0], monthKey } : null;
  }

  // O mesmo rateio com outro total: cada parte acompanha, e a soma continua exata.
  function resized(draft, totalCents) {
    const own = draft.kind === 'split' ? [draft.payerCents] : [];
    const parts = Number.isInteger(totalCents) && totalCents > 0 ? shareByWeight(totalCents, [...own, ...draft.participants.map(({ cents }) => cents)]) : [];
    const theirs = parts.slice(own.length);

    return !theirs.length || theirs.some((cents) => cents < 1) ? null : {
      ...draft,
      participants: draft.participants.map((person, index) => ({ ...person, cents: theirs[index] })),
      ...(own.length ? { payerCents: parts[0], totalCents } : {}),
      ...(draft.outsidersCents ? { outsidersCents: Math.round((draft.outsidersCents / Math.max(draft.payerCents, 1)) * parts[0]) } : {}),
    };
  }

  const preview = async (tag, id, totalCents) => {
    const rule = await get(tag, id);
    const draft = rule && resized(rule.modelo, totalCents);

    return { code: !rule ? 'not_found' : draft ? 'plan' : 'invalid_value', draft, rule };
  };

  // A pergunta do mês já foi feita: ela fica nas pendências, e não é repetida.
  const markAsked = async (tag, { id, month }) => await update(ref(db), { [`${pathOf(tag, id)}/avisadoEm`]: month });

  async function skip(me, id) {
    const rule = await get(me.tag, id);

    if (!rule?.isDue) {
      return { code: rule ? 'not_due' : 'not_found', rule };
    }

    // Pular o mesmo mês duas vezes, em dois aparelhos, pula um mês só.
    const changed = await advance(me.tag, id, rule.month);

    return { changed, code: 'skipped', rule: await get(me.tag, id) };
  }

  async function stop(me, id) {
    const rule = await get(me.tag, id);

    if (!rule) {
      return { code: 'not_found' };
    }

    await update(ref(db), { [`${pathOf(me.tag, id)}/ativa`]: false, [`${pathOf(me.tag, id)}/encerradaEm`]: now().toISOString() });

    return { code: 'stopped', rule };
  }

  // Muda o dia ou o total das próximas. O que já foi enviado não muda.
  async function change(me, id, { day = null, totalCents = null }) {
    const rule = await get(me.tag, id);
    const draft = rule && totalCents !== null ? resized(rule.modelo, totalCents) : null;

    if (!rule) {
      return { code: 'not_found' };
    }

    if ((totalCents !== null && !draft) || (day !== null && (!Number.isInteger(day) || day < 1 || day > 31))) {
      return { code: totalCents !== null && !draft ? 'invalid_value' : 'invalid_day', rule };
    }

    await update(ref(db), { ...(draft ? { [`${pathOf(me.tag, id)}/modelo`]: draft } : {}), ...(day === null ? {} : { [`${pathOf(me.tag, id)}/dia`]: day }) });

    return { code: 'changed', rule: await get(me.tag, id) };
  }

  // A data da próxima, para mostrar antes de gravar. Sem `from`, a de agora já é a primeira.
  const firstAfter = ({ day, from }, date) => dateIn(from || shiftMonth(monthOf(date), 1), day);

  return { change, create, firstAfter, get, list, markAsked, preview, ruleOf, send, skip, stop, waitingOn };
}

module.exports = { MAX_RULES, createRecurringSplits };
