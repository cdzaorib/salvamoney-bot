'use strict';

const { DEFAULT_GROUP, normalizeAccessTag } = require('../services/user-service');

// Limite de uso de IA por pessoa, para que uma conta não consuma o orçamento de todas.
// Guarda só contadores (chamadas, tokens e custo estimado) por mês e por dia, nunca conteúdo.
// O teto mensal do sistema inteiro continua no controle de custos; este é o teto individual.

const NODE = 'usoIA';

function normalizeMonth(value) {
  const current = value && typeof value === 'object' ? value : {};
  const dias = {};

  Object.entries(current.dias || {}).forEach(([day, item]) => {
    dias[day] = { chamadas: Number(item?.chamadas || 0), tokens: Number(item?.tokens || 0) };
  });

  return {
    chamadas: Number(current.chamadas || 0),
    custo: Math.round(Number(current.custo || 0) * 1e6) / 1e6,
    dias,
    tokens: Number(current.tokens || 0),
  };
}

function positive(value) {
  const number = Number(value);

  return Number.isFinite(number) && number > 0 ? number : null;
}

function createUsageLimits({
  config,
  db,
  firebaseOps,
  // No futuro o plano da pessoa muda os limites dela; por enquanto valem os da configuração.
  limitsFor = async () => null,
  logger = console,
  now = () => new Date(),
}) {
  const { get, ref, transaction, update } = firebaseOps;
  const defaults = config?.ai?.userLimits || {};
  const timeZone = config?.timeZone || 'America/Sao_Paulo';
  const pruned = new Set();

  function dateParts(date = now()) {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', { day: '2-digit', month: '2-digit', timeZone, year: 'numeric' })
        .formatToParts(date)
        .filter((part) => part.type !== 'literal')
        .map((part) => [part.type, part.value])
    );

    return { day: parts.day, month: `${parts.year}-${parts.month}` };
  }

  function monthPath(tag, month) {
    return `grupos/${DEFAULT_GROUP}/usuarios/${normalizeAccessTag(tag)}/${NODE}/${month}`;
  }

  async function limits(tag) {
    let own = null;

    try {
      own = await limitsFor(tag);
    } catch (_) {
      own = null;
    }

    return {
      dailyCalls: positive(own?.dailyCalls ?? defaults.dailyCalls),
      dailyTokens: positive(own?.dailyTokens ?? defaults.dailyTokens),
      monthlyBrl: positive(own?.monthlyBrl ?? defaults.monthlyBrl),
    };
  }

  async function read(tag) {
    const { day, month } = dateParts();
    const snap = await get(ref(db, monthPath(tag, month)));
    const data = normalizeMonth(snap.val());

    return { data, day, month, today: data.dias[day] || { chamadas: 0, tokens: 0 } };
  }

  // Pode chamar a IA agora? Sem conta identificada (tarefas do sistema) não há limite individual.
  async function check(tag) {
    if (!normalizeAccessTag(tag)) {
      return { allowed: true };
    }

    try {
      const [{ data, today }, limit] = await Promise.all([read(tag), limits(tag)]);

      if (limit.monthlyBrl && data.custo >= limit.monthlyBrl) {
        return { allowed: false, reason: 'limite_mensal_usuario' };
      }

      if ((limit.dailyCalls && today.chamadas >= limit.dailyCalls) || (limit.dailyTokens && today.tokens >= limit.dailyTokens)) {
        return { allowed: false, reason: 'limite_diario_usuario' };
      }

      return { allowed: true };
    } catch (_) {
      // Sem conseguir ler o contador, a política é a mesma do controle de custos: não gastar.
      return { allowed: false, reason: 'controle_indisponivel' };
    }
  }

  async function record(tag, { calls = 1, costBrl = 0, tokens = 0 } = {}) {
    if (!normalizeAccessTag(tag)) {
      return;
    }

    const { day, month } = dateParts();

    try {
      await transaction(ref(db, monthPath(tag, month)), (current) => {
        const next = normalizeMonth(current);
        const today = next.dias[day] || { chamadas: 0, tokens: 0 };

        next.chamadas += calls;
        next.tokens += tokens;
        next.custo = Math.round((next.custo + Number(costBrl || 0)) * 1e6) / 1e6;
        next.dias[day] = { chamadas: today.chamadas + calls, tokens: today.tokens + tokens };

        return next;
      });

      // Contadores de mais de três meses não servem para nada: saem na primeira gravação do mês.
      if (!pruned.has(`${tag}:${month}`)) {
        const old = new Date(now());

        pruned.add(`${tag}:${month}`);
        old.setUTCMonth(old.getUTCMonth() - 4);
        await update(ref(db, `grupos/${DEFAULT_GROUP}/usuarios/${normalizeAccessTag(tag)}/${NODE}`), { [dateParts(old).month]: null });
      }
    } catch (_) {
      logger.warn?.('[ai] falha ao registrar o uso por pessoa.');
    }
  }

  async function summary(tag) {
    const [{ data, month, today }, limit] = await Promise.all([read(tag), limits(tag)]);

    return { hoje: today, limites: limit, mes: month, total: { chamadas: data.chamadas, custo: data.custo, tokens: data.tokens } };
  }

  return {
    check,
    record,
    summary,
  };
}

module.exports = {
  createUsageLimits,
  normalizeMonth,
};
