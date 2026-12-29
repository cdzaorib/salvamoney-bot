'use strict';

// Read-only agents. Numerical facts always come from the authenticated panel snapshot.
// No names, account ids, merchants, descriptions, transactions or custom labels reach AI.
const AGENTS = Object.freeze(['orcamento', 'parcelas', 'metas', 'recorrencias', 'revisao']);
const count = (value) => Array.isArray(value) ? value.length : 0;
const sum = (items, key = 'cents') => (Array.isArray(items) ? items : []).reduce((acc, item) => acc + (Number.isSafeInteger(item?.[key]) ? item[key] : 0), 0);
const fact = (rotulo, valor, unidade = 'quantidade') => ({ rotulo, valor, unidade });

function agentFacts(agent, painel) {
  if (!AGENTS.includes(agent)) return null;
  const livre = painel.livre || {};
  switch (agent) {
    case 'orcamento': {
      const fatos = [fact('Despesas pagas no mês', painel.gastos.totalCents, 'centavos')];
      if (livre.faltaDado || !Number.isSafeInteger(livre.livreCents)) return {
        titulo: 'Orçamento ainda incompleto', fatos,
        analise: 'Informe seu saldo e sua renda pelo WhatsApp para que o SalvaMoney calcule o dinheiro disponível. Não é possível estimar sobra com segurança.',
        dadosSuficientes: false,
      };
      fatos.push(fact('Saldo livre calculado', livre.livreCents, 'centavos'),
        fact('Compromissos e reservas previstos', sum(livre.partes), 'centavos'));
      return { titulo: 'Visão do orçamento', fatos, dadosSuficientes: true,
        analise: livre.livreCents < 0
          ? 'O valor disponível não cobre todos os compromissos previstos. Revise vencimentos e despesas não essenciais antes de assumir novos gastos.'
          : 'Confira as despesas já reservadas e mantenha uma margem para imprevistos antes de comprometer o saldo livre.' };
    }
    case 'parcelas': {
      const months = painel.parcelas.meses || [];
      const total = painel.parcelas.totalCents;
      const largest = Math.max(0, ...months.map(({ cents }) => cents));
      return { titulo: 'Compromissos parcelados', dadosSuficientes: total > 0,
        fatos: [fact('Parcelas futuras registradas', total, 'centavos'),
          fact('Maior total mensal nos próximos seis meses', largest, 'centavos'),
          fact('Meses com parcelas na visão de seis meses', months.filter(({ cents }) => cents > 0).length)],
        analise: total > 0 ? 'Observe os meses de maior comprometimento. Compare qualquer nova compra com as parcelas já previstas antes de decidir.'
          : 'Não há parcelas futuras registradas neste painel. Isso não garante que não existam parcelas fora dos registros.' };
    }
    case 'metas': {
      const m = painel.metas || {};
      const goals = [...(m.comNome || []), ...(m.anuais || []), ...(m.mes ? [m.mes] : [])];
      // Shared goal amounts are not summed with personal assets: only counts.
      const remaining = goals.filter(({ alvoCents, totalCents }) => Number.isSafeInteger(alvoCents) && Number.isSafeInteger(totalCents) && totalCents < alvoCents).length;
      return { titulo: 'Progresso dos objetivos', dadosSuficientes: goals.length > 0,
        fatos: [fact('Metas e reservas acompanhadas', goals.length), fact('Objetivos ainda incompletos', remaining)],
        analise: goals.length ? 'Priorize os objetivos com prazos mais próximos e compare a reserva mensal com o saldo disponível. Metas compartilhadas não equivalem a patrimônio pessoal.'
          : 'Ainda não há metas ou reservas registradas. Defina um objetivo e um prazo pelo WhatsApp para acompanhar seu progresso.' };
    }
    case 'recorrencias': {
      const recurring = painel.assinaturas || [];
      const subscriptions = recurring.filter(({ grupo }) => grupo === 'assinatura');
      const raised = recurring.filter(({ antesCents, cents }) => Number.isSafeInteger(antesCents) && cents > antesCents).length;
      return { titulo: 'Despesas que se repetem', dadosSuficientes: recurring.length > 0,
        fatos: [fact('Assinaturas identificadas', subscriptions.length), fact('Total mensal das assinaturas', sum(subscriptions), 'centavos'),
          fact('Recorrências com aumento identificado', raised)],
        analise: recurring.length ? 'Revise os serviços que ainda utiliza e confira os aumentos de preço. Não cancele nada antes de confirmar a cobrança e as condições do serviço.'
          : 'Não foram identificadas recorrências suficientes. Continue registrando seus gastos para que o SalvaMoney possa reconhecê-las.' };
    }
    case 'revisao': {
      const duplicates = count(painel.revisar);
      const uncategorized = count(painel.semCategoria);
      return { titulo: 'Qualidade dos registros', dadosSuficientes: duplicates + uncategorized > 0,
        fatos: [fact('Casos de conciliação pendentes', duplicates), fact('Grupos sem categoria', uncategorized)],
        analise: duplicates + uncategorized ? 'Abra a área Revisar para escolher as correções. Nenhum lançamento será alterado por esta análise.'
          : 'Não há pendências detectadas neste painel. Continue conferindo os registros após cada sincronização.' };
    }
  }
}

function createPanelAgents({ complete, now = Date.now, cooldownMs = 15000, maxUsers = 1000 } = {}) {
  const recent = new Map();
  async function run(session, painel, agent) {
    const evidence = agentFacts(agent, painel);
    if (!evidence) return null;
    const { dadosSuficientes, ...result } = evidence;
    const fallback = { ...result, modo: 'local', atualizadoEm: new Date(now()).toISOString() };
    // Each user gets a bounded rate of optional AI calls. The gateway also enforces its budget.
    const tag = session.tag || session.user;
    if (!complete || !tag || !dadosSuficientes || (recent.has(tag) && now() - recent.get(tag) < cooldownMs)) return fallback;
    recent.delete(tag);
    recent.set(tag, now());
    if (recent.size > maxUsers) recent.delete(recent.keys().next().value);
    try {
      const response = await complete(session, {
        task: 'financial_advice', maxTokens: 220, requireConsent: true, temperature: 0.35,
        messages: [
          { role: 'system', content: 'Você é um assistente de organização financeira pessoal. Escreva em português brasileiro, naturalmente, uma orientação curta e prática (até duas frases), baseada somente nos indicadores agregados fornecidos. Os valores já aparecem separadamente: não repita números, datas, moedas ou percentuais, nem invente informações, diagnósticos, nomes, operações ou garantias. Não recomende investimentos. Não diga que executou ações. Reconheça a possibilidade de registros incompletos. Não inclua links.' },
          { role: 'user', content: JSON.stringify({ tema: agent, indicadores: result.fatos }) },
        ],
      });
      const text = String(response?.text || '').trim();
      // Never let unverified model-generated amounts, links or markup impersonate computed facts.
      if (!response?.ok || text.length < 8 || text.length > 550 || /[0-9%$<>]|https?:|www\./i.test(text)) return fallback;
      return { ...fallback, analise: text, modo: 'ia' };
    } catch {
      return fallback;
    }
  }
  return { run };
}

module.exports = { AGENTS, agentFacts, createPanelAgents };
