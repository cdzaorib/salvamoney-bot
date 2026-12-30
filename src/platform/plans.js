'use strict';

// Catálogo de planos. São HIPÓTESES de produto, reunidas em um lugar só para serem testadas e
// trocadas. Nada aqui cobra ninguém: `precoCentavos` é só a informação mostrada à pessoa.
//
// Regra do catálogo: um limite só entra aqui se o servidor de fato o aplica (ver ENFORCED).
// Prometer na tabela o que o código não cumpre seria vender o que não existe.
//
// limites.bancos            quantos bancos a pessoa pode conectar (0 = conexão não incluída)
// limites.exportacoesPorMes quantas exportações em CSV por mês
// limites.ia.dailyCalls     chamadas ao modelo por dia
// limites.ia.dailyTokens    tokens por dia
// limites.ia.monthlyBrl     teto de custo estimado de IA por mês, em reais
const DEFAULT_PLANS = {
  gratis: { limites: { bancos: 0, exportacoesPorMes: 2, ia: { dailyCalls: 40, dailyTokens: 60000, monthlyBrl: 1 } }, nome: 'Grátis', precoCentavos: 0 },
  plus: { limites: { bancos: 0, exportacoesPorMes: 30, ia: { dailyCalls: 300, dailyTokens: 400000, monthlyBrl: 6 } }, nome: 'Plus', precoCentavos: 1990 },
  premium: { limites: { bancos: 1, exportacoesPorMes: 100, ia: { dailyCalls: 600, dailyTokens: 800000, monthlyBrl: 12 } }, nome: 'Premium', precoCentavos: 3990 },
};
const DEFAULT_PLAN = 'gratis';
const ENFORCED = ['bancos', 'exportacoesPorMes', 'ia'];
const AI_KEYS = ['dailyCalls', 'dailyTokens', 'monthlyBrl'];
const MAX_BANKS = 5;

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

// Aplica os ajustes de PLANS_JSON sobre o catálogo padrão. Só muda preço e limites de planos que
// existem: um nome ou campo desconhecido é erro, para um erro de digitação não virar plano sem limite.
function resolvePlans(json = '') {
  let overrides = {};

  if (String(json || '').trim()) {
    try {
      overrides = JSON.parse(json);
    } catch {
      return { error: 'PLANS_JSON não é um JSON válido.' };
    }
  }

  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    return { error: 'PLANS_JSON deve ser um objeto com os planos a ajustar.' };
  }

  const plans = structuredClone(DEFAULT_PLANS);

  for (const [id, change] of Object.entries(overrides)) {
    if (!plans[id] || !change || typeof change !== 'object') {
      return { error: `PLANS_JSON: plano desconhecido "${id}". Planos: ${Object.keys(plans).join(', ')}.` };
    }

    const { limites = {}, precoCentavos, ...unknown } = change;
    const { ia = {}, ...counts } = limites;
    const strange = [...Object.keys(unknown), ...Object.keys(counts).filter((key) => !ENFORCED.includes(key)), ...Object.keys(ia).filter((key) => !AI_KEYS.includes(key))];

    if (strange.length) {
      return { error: `PLANS_JSON: campo desconhecido em "${id}": ${strange.join(', ')}.` };
    }

    if (precoCentavos !== undefined) {
      plans[id].precoCentavos = precoCentavos;
    }

    Object.assign(plans[id].limites, counts);
    Object.assign(plans[id].limites.ia, ia);
  }

  for (const [id, { limites, precoCentavos }] of Object.entries(plans)) {
    const valid = isCount(precoCentavos) && isCount(limites.bancos) && limites.bancos <= MAX_BANKS && isCount(limites.exportacoesPorMes) &&
      isCount(limites.ia.dailyCalls) && isCount(limites.ia.dailyTokens) && Number.isFinite(limites.ia.monthlyBrl) && limites.ia.monthlyBrl >= 0;

    if (!valid) {
      return { error: `PLANS_JSON: valores inválidos em "${id}". Use números inteiros a partir de zero (até ${MAX_BANKS} bancos).` };
    }
  }

  return { plans };
}

module.exports = { AI_KEYS, DEFAULT_PLAN, DEFAULT_PLANS, ENFORCED, MAX_BANKS, resolvePlans };
