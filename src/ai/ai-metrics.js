'use strict';

const { modelKey } = require('./cost-tracker');
const { errorKind } = require('./providers/provider-error');

// Como a IA está indo, por modelo e por tarefa: tempo de resposta, erros, trocas de modelo, respostas
// reprovadas, tokens e custo. SÓ CONTAGENS por dia: nenhum texto, nome, telefone ou código de conta.
//
//   sistema/metricasIA/dias/{AAAA-MM-DD}/modelos/{modelo}
//     chamadas, ok, erros/{tipo}, descartadas/{motivo}, bloqueadas/{motivo}
//     entrada, saida, cache (tokens), custo (reais), tempos/{faixa}
//   sistema/metricasIA/dias/{AAAA-MM-DD}/tarefas/{tarefa}
//     pedidos, respondidos, reserva (respondeu um modelo que não era o primeiro), repeticoes
//     semResposta/{motivo}, qualidade/{resultado da conferência}, guardadas/{acertos|faltas}, tempos/{faixa}
//
// Tudo fica na memória e vai para o banco em lote, uma gravação por dia de cada vez.
const ROOT = 'sistema/metricasIA/dias';
const KEEP_DAYS = 35;
const MAX_DAYS = 30;

// Limites das faixas de tempo, em milissegundos. Contar quantas chamadas caíram em cada faixa ocupa
// sempre o mesmo espaço e basta para estimar a mediana (p50) e o pior caso (p95).
const BOUNDS = [250, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 8000, 12000, 20000, 60000];
const slotOf = (ms) => `ate${BOUNDS.find((bound) => ms <= bound) || BOUNDS[BOUNDS.length - 1]}`;

// Quem lê é quem cuida do bot: os motivos que o código chama em inglês aparecem em português.
const reasonKey = (reason) => modelKey({ circuit_open: 'pausado_por_falhas', timeout: 'tempo_esgotado' }[reason] || reason || 'outro');

// Para quando não há onde guardar (testes, scripts): as mesmas funções, sem efeito.
const NO_METRICS = { attempt() {}, flush: async () => {}, quality() {}, request() {}, saved() {}, unusable() {} };

function percentile(slots = {}, fraction) {
  const counts = BOUNDS.map((bound) => Number(slots[`ate${bound}`] || 0));
  const total = counts.reduce((sum, count) => sum + count, 0);
  let before = 0;

  if (!total) {
    return null;
  }

  for (let index = 0; index < BOUNDS.length; index += 1) {
    if (counts[index] && before + counts[index] >= total * fraction) {
      const from = index ? BOUNDS[index - 1] : 0;

      return Math.round(from + ((total * fraction - before) / counts[index]) * (BOUNDS[index] - from));
    }

    before += counts[index];
  }

  return BOUNDS[BOUNDS.length - 1];
}

// Soma dois blocos de contadores com a mesma forma.
function addInto(target, delta) {
  Object.entries(delta || {}).forEach(([key, value]) => {
    if (value && typeof value === 'object') {
      target[key] = addInto(target[key] && typeof target[key] === 'object' ? target[key] : {}, value);
    } else if (value || key in target) {
      // Seis casas bastam para o custo, e evitam sobras como 0.30000000000000004.
      target[key] = Math.round((Number(target[key] || 0) + Number(value || 0)) * 1e6) / 1e6;
    }
  });

  return target;
}

function createAiMetrics({ db, firebaseOps, logger = console, now = () => new Date(), timeZone = 'America/Sao_Paulo' }) {
  const { get, ref, transaction, update } = firebaseOps;
  const dayOf = (date = now()) => new Intl.DateTimeFormat('sv-SE', { timeZone }).format(date);
  let pending = {};
  let prunedOn = '';

  function add(group, name, counters) {
    addInto(pending, { [dayOf()]: { [group]: { [modelKey(name)]: counters } } });
  }

  // Uma tentativa em um modelo. `blocked` é o motivo de ela nem ter saído (teto, tarifa, disjuntor).
  function attempt({ blocked = null, costBrl = 0, durationMs = 0, error = null, model, usage = null }) {
    if (blocked) {
      add('modelos', model, { bloqueadas: { [reasonKey(blocked)]: 1 } });
      return;
    }

    const kind = error ? errorKind(error) : null;

    add('modelos', model, {
      chamadas: 1,
      ...(kind ? { erros: { [kind]: 1 } } : { ok: 1 }),
      ...(usage ? { cache: Number(usage.cachedTokens || 0), custo: Number(costBrl || 0), entrada: Number(usage.inputTokens || 0), saida: Number(usage.outputTokens || 0) } : {}),
      // Um erro devolvido na hora faria o modelo parecer rápido; o tempo esgotado conta, porque a pessoa esperou.
      ...(!kind || kind === 'tempo_esgotado' ? { tempos: { [slotOf(durationMs)]: 1 } } : {}),
    });
  }

  // O modelo respondeu, mas a resposta não serve: cortada, recusada, vazia ou fora do formato.
  function unusable(model, problem) {
    add('modelos', model, { descartadas: { [reasonKey(problem)]: 1 } });
  }

  // O desfecho de um pedido, somando tentativas e trocas de modelo. Sem `durationMs`, nenhum modelo foi chamado.
  function request({ durationMs = null, ok, reason = null, retries = 0, reserve = false, task }) {
    add('tarefas', task, {
      pedidos: 1,
      ...(ok ? { respondidos: 1 } : { semResposta: { [reasonKey(reason)]: 1 } }),
      ...(ok && reserve ? { reserva: 1 } : {}),
      ...(retries ? { repeticoes: retries } : {}),
      ...(durationMs === null ? {} : { tempos: { [slotOf(durationMs)]: 1 } }),
    });
  }

  // O que a conferência do servidor disse da resposta do modelo (src/agent/reply-guard.js).
  function quality(task, results = []) {
    if (results.length) {
      add('tarefas', task, { qualidade: Object.fromEntries([...new Set(results)].map((name) => [modelKey(name), 1])) });
    }
  }

  // Uma pergunta que podia ser respondida com uma resposta guardada: estava lá ou não?
  function saved(task, hit) {
    add('tarefas', task, { guardadas: { [hit ? 'acertos' : 'faltas']: 1 } });
  }

  async function flush() {
    const batch = pending;

    pending = {};

    for (const [day, counters] of Object.entries(batch)) {
      try {
        await transaction(ref(db, `${ROOT}/${day}`), (current) => addInto(current && typeof current === 'object' ? structuredClone(current) : {}, counters));
      } catch {
        // Métrica perdida não derruba nada, e o que não foi gravado volta para a próxima tentativa.
        addInto(pending, { [day]: counters });
        logger.warn?.('[metricas] falha ao gravar as contagens da IA.');
      }
    }

    if (Object.keys(batch).length && prunedOn !== dayOf()) {
      await prune();
    }
  }

  async function prune() {
    const today = dayOf();
    const limit = dayOf(new Date(Date.parse(`${today}T12:00:00Z`) - KEEP_DAYS * 86400000));

    try {
      const stale = Object.keys((await get(ref(db, ROOT))).val() || {}).filter((day) => day < limit);

      if (stale.length) {
        await update(ref(db), Object.fromEntries(stale.map((day) => [`${ROOT}/${day}`, null])));
      }

      prunedOn = today;
    } catch {
      logger.warn?.('[metricas] falha ao apagar as contagens antigas da IA.');
    }
  }

  // O período somado, por modelo e por tarefa, do mais usado para o menos usado.
  async function summary({ days = 30 } = {}) {
    await flush();

    const span = Math.min(Math.max(Math.trunc(Number(days)) || MAX_DAYS, 1), MAX_DAYS);
    const today = dayOf();
    const from = dayOf(new Date(Date.parse(`${today}T12:00:00Z`) - (span - 1) * 86400000));
    const saved = (await get(ref(db, ROOT))).val() || {};
    const total = Object.entries(saved).filter(([day]) => day >= from).reduce((sum, [, counters]) => addInto(sum, counters), {});
    const count = (item, field) => Number(item[field] || 0);
    const rows = (group, shape) => Object.entries(total[group] || {}).map(([name, item]) => ({ ...shape(name, item), p50Ms: percentile(item.tempos, 0.5), p95Ms: percentile(item.tempos, 0.95) }));

    return {
      modelos: rows('modelos', (modelo, item) => ({
        bloqueadas: item.bloqueadas || {},
        chamadas: count(item, 'chamadas'),
        custo: count(item, 'custo'),
        descartadas: item.descartadas || {},
        erros: item.erros || {},
        modelo,
        ok: count(item, 'ok'),
        tokens: { cache: count(item, 'cache'), entrada: count(item, 'entrada'), saida: count(item, 'saida') },
      })).sort((a, b) => b.chamadas - a.chamadas),
      periodo: { ate: today, de: from, dias: span },
      tarefas: rows('tarefas', (tarefa, item) => ({
        guardadas: { acertos: Number(item.guardadas?.acertos || 0), faltas: Number(item.guardadas?.faltas || 0) },
        pedidos: count(item, 'pedidos'),
        qualidade: item.qualidade || {},
        repeticoes: count(item, 'repeticoes'),
        reserva: count(item, 'reserva'),
        respondidos: count(item, 'respondidos'),
        semResposta: item.semResposta || {},
        tarefa,
      })).sort((a, b) => b.pedidos - a.pedidos),
    };
  }

  return { attempt, flush, quality, request, saved, summary, unusable };
}

module.exports = { NO_METRICS, createAiMetrics, percentile };
