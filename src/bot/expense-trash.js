'use strict';

const { randomBytes } = require('node:crypto');
const { isCountableExpense, withPlainName } = require('../services/transaction-store');

// Os gastos apagados ficam guardados por um tempo, para a pessoa poder recuperar, venha o pedido de apagar do WhatsApp ou
// do painel. Eles não entram em nenhuma conta. "Desfazer" continua valendo para a última mudança da conversa.
const NODE = 'gastosApagados';
const KEEP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const until = (at) => new Date(Date.parse(at) + KEEP_DAYS * DAY_MS).toISOString();

function createExpenseTrash({ financeData, listTags = async () => [], now = () => new Date() }) {
  const isKept = ({ apagadoEm }) => Date.parse(apagadoEm) > now().getTime() - KEEP_DAYS * DAY_MS;

  const read = async (tag) => Object.entries((await financeData.read(tag, NODE)) || {}).filter(([, item]) => item);

  // As mudanças que tiram estes gastos e os guardam como estão agora. O que sai junto volta junto.
  async function takeOut(tag, expenses) {
    const saved = await financeData.readAll(tag, expenses.map(({ id, monthKey }) => `gastos/${monthKey}/${id}`));
    const apagadoEm = now().toISOString();
    const lote = `${now().getTime().toString(36)}${randomBytes(4).toString('hex')}`;

    return Object.fromEntries(expenses.flatMap(({ id, monthKey: mes }, index) => (saved[index]
      ? [[`${NODE}/${id}`, { apagadoEm, gasto: saved[index], lote, mes }], [`gastos/${mes}/${id}`, null]] : [])));
  }

  // Para quem apaga por conta própria: chame antes.
  async function keep(tag, expenses) {
    const changes = Object.entries(await takeOut(tag, expenses)).filter(([, value]) => value !== null);

    await financeData.commit(tag, Object.fromEntries(changes));
  }

  // O que dá para recuperar, do apagado por último para o mais antigo. O que já voltou não aparece, tenha voltado por aqui
  // ou por "desfazer", e mesmo que depois tenha mudado de mês: recuperar de novo criaria o gasto duas vezes.
  async function list(tag) {
    const kept = (await read(tag)).filter(([, item]) => isKept(item) && isCountableExpense(item.gasto));
    const months = kept.length ? Object.values((await financeData.read(tag, 'gastos')) || {}) : [];
    const batches = new Map();

    kept.filter(([id]) => !months.some((month) => month?.[id])).forEach(([id, { apagadoEm, gasto, lote, mes }]) => {
      const batch = batches.get(lote) || { at: apagadoEm, expenses: [], id: lote, until: until(apagadoEm) };

      batch.expenses.push({ ...withPlainName(gasto), id, monthKey: mes, path: `gastos/${mes}/${id}` });
      batches.set(lote, batch);
    });
    batches.forEach(({ expenses }) => expenses.sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id.localeCompare(b.id)));

    return [...batches.values()].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  }

  // As mudanças que trazem os gastos de volta, do jeito que estavam.
  async function bringBack(tag, { expenses }) {
    const kept = Object.fromEntries(await read(tag));

    return Object.fromEntries(expenses.filter(({ id }) => kept[id]).flatMap(({ id, path }) => [[path, kept[id].gasto], [`${NODE}/${id}`, null]]));
  }

  // Apaga de verdade o que passou do prazo, também de quem não voltou a usar. Roda uma vez por dia.
  async function purgeExpired() {
    let purged = 0;

    for (const tag of await listTags()) {
      const expired = (await read(tag)).filter(([, item]) => !isKept(item));

      await financeData.commit(tag, Object.fromEntries(expired.map(([id]) => [`${NODE}/${id}`, null])));
      purged += expired.length;
    }

    return purged;
  }

  return { bringBack, keep, list, purgeExpired, takeOut };
}

module.exports = { KEEP_DAYS, NODE, createExpenseTrash };
