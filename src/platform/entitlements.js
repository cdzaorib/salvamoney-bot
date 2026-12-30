'use strict';

const { createHmac } = require('node:crypto');
const { DEFAULT_GROUP, normalizeAccessTag } = require('../services/user-service');
const { DEFAULT_PLAN, DEFAULT_PLANS } = require('./plans');

// O que cada conta pode fazer, decidido em um lugar só. Com os planos desligados (o padrão), este
// serviço responde "sem limite de plano" para tudo e o bot se comporta como sempre.
//
// Não há cobrança aqui. O plano de uma conta só muda por um pedido do operador, e a mudança fica
// registrada na atividade da própria conta, onde a pessoa pode ver.
const PLAN_NODE = 'plano';
const USAGE_NODE = 'usoPlano';
const METERS = { exportacoesPorMes: 'exportacoes' };
const KEEP_MONTHS = 3;
// Quantas contas têm cada plano atribuído, sem dizer quais: a chave é um resumo irreversível da conta.
const ASSIGNED = 'sistema/planos/atribuidos';

function createEntitlements({
  audit = null, db, defaultPlan = DEFAULT_PLAN, enabled = false, firebaseOps, now = () => new Date(), pepper = '', plans = DEFAULT_PLANS, timeZone = 'America/Sao_Paulo',
}) {
  const { get, ref, transaction, update } = firebaseOps;
  const fallback = plans[defaultPlan] ? defaultPlan : DEFAULT_PLAN;
  const userPath = (tag) => `grupos/${DEFAULT_GROUP}/usuarios/${normalizeAccessTag(tag)}`;
  const monthOf = (date = now()) => new Intl.DateTimeFormat('sv-SE', { month: '2-digit', timeZone, year: 'numeric' }).format(date);
  const publicPlan = (id) => ({ id, nome: plans[id].nome, precoCentavos: plans[id].precoCentavos });
  const digest = (tag) => createHmac('sha256', `planos:${pepper}`).update(String(tag)).digest('hex').slice(0, 24);

  // O plano da conta. `null` quer dizer "planos desligados": nenhum limite de plano vale.
  async function planOf(tag) {
    if (!enabled || !normalizeAccessTag(tag)) {
      return null;
    }

    const saved = (await get(ref(db, `${userPath(tag)}/${PLAN_NODE}`))).val();
    // Um plano que saiu do catálogo não vira plano sem limite: vale o padrão.
    const id = plans[saved?.id] ? saved.id : fallback;

    return { ...publicPlan(id), desde: plans[saved?.id] ? saved.desde || null : null, limites: plans[id].limites };
  }

  // Os tetos de IA da conta, no formato que o controle de uso entende. `null`: valem os da configuração.
  async function aiLimitsFor(tag) {
    return (await planOf(tag))?.limites.ia || null;
  }

  // Quantos bancos a conta pode conectar. `null`: vale o limite técnico de sempre.
  async function bankLimitFor(tag) {
    const plan = await planOf(tag);

    return plan ? { max: plan.limites.bancos, plano: plan.nome } : null;
  }

  // Gasta uma unidade de um medidor mensal, de forma atômica: dois pedidos ao mesmo tempo não passam do teto.
  async function consume(tag, meter) {
    const plan = await planOf(tag);
    const key = METERS[meter];

    if (!plan || !key) {
      return { allowed: true };
    }

    const limit = plan.limites[meter];
    const month = monthOf();
    const result = await transaction(ref(db, `${userPath(tag)}/${USAGE_NODE}/${month}/${key}`), (current) => {
      const used = Number(current || 0);

      return used >= limit ? undefined : used + 1;
    });

    if (!result?.committed) {
      return { allowed: false, limit, plano: plan.nome, used: limit };
    }

    // Contadores antigos não servem para nada: o de alguns meses atrás sai junto.
    const old = new Date(now());

    old.setUTCMonth(old.getUTCMonth() - KEEP_MONTHS - 1);
    await update(ref(db, `${userPath(tag)}/${USAGE_NODE}`), { [monthOf(old)]: null }).catch(() => null);

    return { allowed: true, limit, used: Number(result.snapshot?.val() || 0) };
  }

  // O que o aplicativo mostra: o plano, os limites e o que já foi usado neste mês.
  async function view(tag) {
    const plan = await planOf(tag);

    if (!plan) {
      return { enabled: false, limits: null, plan: null, usage: null };
    }

    const used = (await get(ref(db, `${userPath(tag)}/${USAGE_NODE}/${monthOf()}`))).val() || {};

    return {
      enabled: true,
      limits: { aiCallsPerDay: plan.limites.ia.dailyCalls, banks: plan.limites.bancos, exportsPerMonth: plan.limites.exportacoesPorMes },
      plan: { id: plan.id, name: plan.nome, priceCents: plan.precoCentavos, since: plan.desde },
      usage: { exportsThisMonth: Number(used.exportacoes || 0), month: monthOf() },
    };
  }

  // Troca o plano de uma conta que existe. Quem chama é o operador; não há pagamento envolvido.
  async function setPlan(tag, id, { origem = 'operador' } = {}) {
    const clean = normalizeAccessTag(tag);

    if (!plans[id]) {
      return { error: 'plano_desconhecido' };
    }

    if (!clean || !(await get(ref(db, `${userPath(clean)}/tag`))).val()) {
      return { error: 'conta_desconhecida' };
    }

    await update(ref(db), {
      [`${userPath(clean)}/${PLAN_NODE}`]: { desde: now().toISOString(), id, origem: String(origem).slice(0, 20) },
      [`${ASSIGNED}/${digest(clean)}`]: id,
    });
    await audit?.record(clean, 'plano_alterado', { canal: 'operador', detalhe: plans[id].nome });

    return { plan: publicPlan(id) };
  }

  // Para o operador: o catálogo e quantas contas receberam cada plano. Nenhuma conta é identificada.
  async function overview() {
    const assigned = Object.values((await get(ref(db, ASSIGNED))).val() || {});

    return {
      atribuidos: Object.fromEntries(Object.keys(plans).map((id) => [id, assigned.filter((plan) => plan === id).length])),
      catalogo: Object.keys(plans).map((id) => ({ ...publicPlan(id), limites: plans[id].limites })),
      ligado: enabled,
      padrao: fallback,
    };
  }

  // O que apagar fora do registro da pessoa quando ela exclui a conta.
  const deletionPaths = (tag) => ({ [`${ASSIGNED}/${digest(normalizeAccessTag(tag))}`]: null });

  return { aiLimitsFor, bankLimitFor, consume, deletionPaths, enabled, overview, planOf, setPlan, view };
}

module.exports = { createEntitlements };
