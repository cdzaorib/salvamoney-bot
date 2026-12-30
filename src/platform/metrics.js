'use strict';

const { createHmac } = require('node:crypto');

// Números do sistema para quem opera o produto: quantas contas usaram, quantas mensagens, quantas
// importações. SÓ CONTAGENS. Aqui não entra valor de gasto, descrição, telefone nem o código da
// conta: uma conta ativa vira um resumo irreversível, que serve para não contar a mesma duas vezes.
const ROOT = 'sistema/metricas';
const COUNTERS = ['contasNovas', 'exportacoes', 'importacoes', 'mensagens', 'respostasIa'];
const KEEP_DAYS = 90;
const MAX_DAYS = 90;

function createMetrics({ db, firebaseOps, logger = console, now = () => new Date(), pepper = '', timeZone = 'America/Sao_Paulo' }) {
  const { get, ref, transaction, update } = firebaseOps;
  const pending = new Map();
  const seenToday = new Set();
  const dayOf = (date = now()) => new Intl.DateTimeFormat('sv-SE', { timeZone }).format(date);
  // Com um segredo do servidor, o resumo não pode ser refeito por quem só tem o banco de dados.
  const digest = (tag) => createHmac('sha256', `metricas:${pepper}`).update(String(tag)).digest('hex').slice(0, 24);
  let prunedOn = '';

  // Conta na memória e grava em lote: uma gravação por mensagem dobraria o trabalho do banco de dados.
  function bump(name, by = 1) {
    if (COUNTERS.includes(name) && Number.isSafeInteger(by) && by > 0) {
      const key = `${dayOf()}/${name}`;

      pending.set(key, (pending.get(key) || 0) + by);
    }
  }

  // Marca que a conta usou o produto hoje. Uma vez por dia por conta.
  function seen(tag) {
    if (!tag) {
      return;
    }

    const key = `${dayOf()}/${digest(tag)}`;

    if (!seenToday.has(key)) {
      // A memória guarda só o dia corrente.
      [...seenToday].filter((item) => !item.startsWith(`${dayOf()}/`)).forEach((item) => seenToday.delete(item));
      seenToday.add(key);
      pending.set(`ativos:${key}`, 1);
    }
  }

  async function flush() {
    if (!pending.size) {
      return;
    }

    const batch = [...pending.entries()];

    pending.clear();

    try {
      const actives = Object.fromEntries(batch.filter(([key]) => key.startsWith('ativos:')).map(([key]) => [`${ROOT}/ativos/${key.slice(7)}`, 1]));

      if (Object.keys(actives).length) {
        await update(ref(db), actives);
      }

      for (const [key, by] of batch.filter(([name]) => !name.startsWith('ativos:'))) {
        await transaction(ref(db, `${ROOT}/dias/${key}`), (current) => Number(current || 0) + by);
      }

      const today = dayOf();

      if (prunedOn !== today) {
        prunedOn = today;
        await prune(today);
      }
    } catch {
      // Métrica perdida não derruba nada, e o que não foi gravado volta para a próxima tentativa.
      batch.forEach(([key, by]) => pending.set(key, key.startsWith('ativos:') ? 1 : (pending.get(key) || 0) + by));
      logger.warn?.('[metricas] falha ao gravar as contagens.');
    }
  }

  async function prune(today) {
    const limit = dayOf(new Date(Date.parse(`${today}T12:00:00Z`) - KEEP_DAYS * 86400000));
    const saved = (await get(ref(db, ROOT))).val() || {};
    const stale = ['dias', 'ativos'].flatMap((node) => Object.keys(saved[node] || {}).filter((day) => day < limit).map((day) => [`${ROOT}/${node}/${day}`, null]));

    if (stale.length) {
      await update(ref(db), Object.fromEntries(stale));
    }
  }

  // Contagens por dia e o total do período. Nunca uma linha por pessoa.
  async function summary({ days = 30 } = {}) {
    await flush();

    const span = Math.min(Math.max(Math.trunc(Number(days)) || 30, 1), MAX_DAYS);
    const saved = (await get(ref(db, ROOT))).val() || {};
    const from = dayOf(new Date(Date.parse(`${dayOf()}T12:00:00Z`) - (span - 1) * 86400000));
    const names = [...new Set([...Object.keys(saved.dias || {}), ...Object.keys(saved.ativos || {})])].filter((day) => day >= from).sort();
    const rows = names.map((dia) => ({
      contasAtivas: Object.keys(saved.ativos?.[dia] || {}).length,
      dia,
      ...Object.fromEntries(COUNTERS.map((name) => [name, Number(saved.dias?.[dia]?.[name] || 0)])),
    }));
    const everyone = new Set(names.flatMap((dia) => Object.keys(saved.ativos?.[dia] || {})));

    return {
      dias: rows,
      periodo: { ate: dayOf(), de: from, dias: span },
      totais: { contasAtivas: everyone.size, ...Object.fromEntries(COUNTERS.map((name) => [name, rows.reduce((total, row) => total + row[name], 0)])) },
    };
  }

  return { bump, flush, seen, summary };
}

module.exports = { COUNTERS, createMetrics };
