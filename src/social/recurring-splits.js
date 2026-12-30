'use strict';

const { randomBytes } = require('node:crypto');
const { userPath } = require('../bot/user-data');
const { shareByWeight } = require('../bot/charge-list');

// Uma conta que se divide todo mês com as mesmas pessoas: o aluguel, a internet, uma assinatura.
//
//   usuarios/{tag}/divisoesRecorrentes/{id}   { id, ativa, criadaEm, dia, modelo, ultimoMes }
//
// `modelo` é o rascunho da divisão, e `ultimoMes` ('2026-09') o último mês já enviado ou pulado. Nada é cobrado
// sozinho: no dia, o bot pergunta a quem paga se já pode enviar, porque a conta de luz muda de valor e as pessoas mudam.
const MAX_RULES = 30;

function createRecurringSplits({ db, firebaseOps, now = () => new Date(), splits, todayIso, userData }) {
  const { ref, transaction, update } = firebaseOps;
  const pathOf = (tag, id) => `${userPath(tag)}/divisoesRecorrentes/${id}`;
  const monthOf = (iso) => iso.slice(0, 7);
  // O dia 31 cai no último dia dos meses mais curtos.
  const dateIn = (month, day) => `${month}-${String(Math.min(day, new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate())).padStart(2, '0')}`;
  const nextMonth = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 7);

  function view(rule) {
    const month = nextMonth(rule.ultimoMes);
    const next = dateIn(month, rule.dia);

    return { ...rule, isDue: rule.ativa !== false && next <= todayIso(), modelo: { ...rule.modelo, participants: Object.values(rule.modelo?.participants || {}) }, month, next };
  }

  const list = async (tag) => Object.values((await userData.readChild(tag, 'divisoesRecorrentes')) || {}).filter((rule) => rule?.id && rule.ativa !== false)
    .map(view).sort((a, b) => a.next.localeCompare(b.next) || a.id.localeCompare(b.id));

  async function get(tag, id) {
    const rule = await userData.readChild(tag, `divisoesRecorrentes/${id}`);

    return rule?.id && rule.ativa !== false ? view(rule) : null;
  }

  // As que chegaram no dia e esperam o "pode enviar" de quem paga.
  const waitingOn = async (tag) => (await list(tag)).filter(({ isDue }) => isDue);

  // Guarda a repetição. O mês da primeira divisão já foi enviado por quem chamou.
  async function create(me, { day, draft }) {
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      return { code: 'invalid_day' };
    }

    if ((await list(me.tag)).length >= MAX_RULES) {
      return { code: 'limit' };
    }

    const { date, expenseRef: _expenseRef, id: _id, installmentMode: _mode, installments: _count, recurring: _recurring, ...modelo } = draft;
    const id = `rec_${now().getTime().toString(36)}${randomBytes(3).toString('hex')}`;
    const rule = { ativa: true, criadaEm: now().toISOString(), dia: day, id, modelo: JSON.parse(JSON.stringify(modelo)), ultimoMes: monthOf(date || todayIso()) };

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

    const result = await splits.create(me, { ...draft, date: rule.next, id: `${rule.id}_${rule.month.replace('-', '')}`, installmentMode: 'unica', installments: null });

    if (['created', 'created_before'].includes(result.code)) {
      await advance(me.tag, id, rule.month);

      if (totalCents !== null) {
        await update(ref(db), { [`${pathOf(me.tag, id)}/modelo`]: draft });
      }
    }

    return { ...result, draft, rule };
  }

  // O mesmo rateio com outro total: cada parte acompanha, e a soma continua exata.
  function resized(draft, totalCents) {
    const parts = shareByWeight(totalCents, [draft.payerCents, ...draft.participants.map(({ cents }) => cents)]);

    return !Number.isInteger(totalCents) || totalCents < parts.length || parts.slice(1).some((cents) => cents < 1) ? null : {
      ...draft,
      ...(draft.outsidersCents ? { outsidersCents: Math.round((draft.outsidersCents / Math.max(draft.payerCents, 1)) * parts[0]) } : {}),
      participants: draft.participants.map((person, index) => ({ ...person, cents: parts[index + 1] })),
      payerCents: parts[0],
      totalCents,
    };
  }

  async function skip(me, id) {
    const rule = await get(me.tag, id);

    if (!rule?.isDue) {
      return { code: rule ? 'not_due' : 'not_found', rule };
    }

    await advance(me.tag, id, rule.month);

    return { code: 'skipped', rule: await get(me.tag, id) };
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

  return { change, create, get, list, send, skip, stop, waitingOn };
}

module.exports = { MAX_RULES, createRecurringSplits };
