'use strict';

// Um lugar só decide o que cada tarefa de IA usa: a fila de modelos, o limite de saída e o tempo.
//
//   role: 'fast'   frase curta, classificação e resumo: um modelo barato dá conta
//   role: 'chat'   conversa com a pessoa e escolhe as ferramentas
//   role: 'smart'  texto mais longo sobre números que o servidor já calculou
//   maxTokens      limite de saída de uma resposta
//   timeoutMs      tempo de uma chamada a um modelo
//   deadline       qual ajuste limita a resposta inteira, com a troca de modelo dentro. Sem ele vale o
//                  timeoutMs: nessas tarefas o texto do servidor já está pronto, e esperar mais não compensa
//   effort         quanto o modelo pode raciocinar, nos provedores que têm esse ajuste
//   chat: false    não entra nestas filas: são descrições de gastos (regra de privacidade)
//
// AI_TASK_ROLES, AI_TASK_MAX_TOKENS e AI_TASK_TIMEOUT_MS trocam um valor sem mexer aqui.
const TASK_POLICIES = {
  agent_chat: { chat: true, deadline: 'chatDeadlineMs', effort: 'medium', maxTokens: 700, role: 'chat', timeoutMs: 12000 },
  agent_concept: { chat: true, effort: 'low', maxTokens: 300, role: 'fast', timeoutMs: 6000 },
  agent_narrate: { chat: true, effort: 'low', maxTokens: 350, role: 'fast', timeoutMs: 6000 },
  // Roda depois da resposta, em segundo plano.
  agent_summary: { chat: true, effort: 'low', maxTokens: 400, role: 'fast', timeoutMs: 12000 },
  // As duas do modo antigo (AI_AGENT=false).
  conversation_interpret: { chat: true, deadline: 'textDeadlineMs', effort: 'low', json: true, maxTokens: 400, role: 'fast', timeoutMs: 2500 },
  conversation_reply: { chat: true, deadline: 'textDeadlineMs', effort: 'low', maxTokens: 400, role: 'chat', timeoutMs: 2500 },
  expense_category_classifier: { chat: false },
  financial_advice: { chat: true, effort: 'medium', maxTokens: 500, role: 'smart', timeoutMs: 8000 },
  intent_router: { chat: true, deadline: 'textDeadlineMs', effort: 'low', json: true, maxTokens: 200, role: 'fast', timeoutMs: 2500 },
  legacy_financial_text_parser: { chat: false },
  monthly_summary: { chat: true, effort: 'medium', maxTokens: 500, role: 'smart', timeoutMs: 8000 },
  // Só o roteiro de avaliação usa (scripts/eval-ia.js): um modelo dá nota a respostas de conversas fictícias.
  quality_eval: { chat: true, effort: 'low', maxTokens: 400, role: 'chat', timeoutMs: 15000 },
  savings_goal_tip: { chat: true, deadline: 'textDeadlineMs', effort: 'low', maxTokens: 200, role: 'fast', timeoutMs: 2500 },
  weekly_financial_plan: { chat: true, effort: 'medium', maxTokens: 500, role: 'smart', timeoutMs: 8000 },
  weekly_financial_report: { chat: true, effort: 'medium', maxTokens: 500, role: 'smart', timeoutMs: 8000 },
};

const ROLES = ['chat', 'fast', 'smart'];
const DEFAULT_DEADLINES = { chatDeadlineMs: 15000, textDeadlineMs: 3000 };

const between = (min, max) => (raw) => {
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;

  return value >= min && value <= max ? value : null;
};

// Os limites pegam o engano mais comum: escrever segundos onde vão milissegundos.
const OVERRIDES = {
  maxTokens: { env: 'AI_TASK_MAX_TOKENS', read: between(50, 20000) },
  roles: { env: 'AI_TASK_ROLES', field: 'role', read: (raw) => (ROLES.includes(raw.toLowerCase()) ? raw.toLowerCase() : null) },
  timeoutMs: { env: 'AI_TASK_TIMEOUT_MS', read: between(500, 60000) },
};

// Aplica as trocas escritas como "tarefa:valor, tarefa:valor". O que não dá para entender fica em
// `invalid`, e a tarefa segue com o valor padrão. `chosen` guarda o que foi trocado de propósito.
function resolveTasks(settings = {}) {
  const tasks = Object.fromEntries(Object.entries(TASK_POLICIES).map(([name, policy]) => [name, { ...policy, chosen: {} }]));
  const invalid = [];

  Object.entries(OVERRIDES).forEach(([setting, { env, field = setting, read }]) => {
    String(settings?.[setting] || '').split(',').map((part) => part.trim()).filter(Boolean).forEach((entry) => {
      const [name, raw = '', ...rest] = entry.split(':').map((part) => part.trim());
      const value = rest.length ? null : read(raw);
      // Uma tarefa que não vai para estas filas não pode ser liberada por configuração.
      const allowed = Object.hasOwn(tasks, name) && tasks[name].chat;

      if (!allowed || value === null) {
        invalid.push({ entry, env });
        return;
      }

      tasks[name][field] = value;
      tasks[name].chosen[field] = true;
    });
  });

  return { invalid, tasks };
}

module.exports = {
  DEFAULT_DEADLINES,
  TASK_POLICIES,
  resolveTasks,
};
