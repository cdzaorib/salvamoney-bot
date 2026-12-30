'use strict';

const { estimateTokens } = require('../../src/ai/ai-gateway');
const { createAgentHarness } = require('../../test/helpers/agent-harness');
const { USERS } = require('../../test/helpers/assistant-harness');
const { checkTurn } = require('./checks');
const { RUBRIC, createJudge } = require('./judge');

// Roda os cenários contra o bot inteiro (motor de regras, ferramentas, conferência da resposta) e
// mede o comportamento. Há dois modos, e um resultado nunca vale pelo outro:
//   simulado: um roteiro responde no lugar da IA. Prova o bot e a avaliação, não a qualidade de um modelo;
//   real:     quem responde é o modelo configurado, e cada chamada custa dinheiro.
const CALLED = new Set(['error', 'ok', 'timeout']);
// Motivos em que nenhum modelo chegou a responder: não dizem nada sobre a conversa dele.
const UNANSWERED = new Set([
  'circuit_open', 'controle_indisponivel', 'erro_provedor', 'limite_categoria', 'limite_mensal', 'prazo', 'sem_provedor', 'tarifa_nao_configurada', 'timeout',
]);
const CEILING = new Set(['limite_categoria', 'limite_mensal']);
// Depois de tantos cenários seguidos sem resposta de ninguém, insistir só gasta.
const MAX_UNANSWERED = 3;

const sum = (items, key) => items.reduce((total, item) => total + Number(item?.[key] || 0), 0);
const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const nameOf = (tag) => Object.keys(USERS).find((who) => USERS[who].tag === String(tag)) || String(tag);

// Uma cópia: o banco de mentira devolve os próprios objetos, que mudam quando um gasto é corrigido.
function expensesOf(harness, who) {
  return Object.values(harness.userValue(USERS[who], 'gastos') || {}).flatMap((month) => Object.values(month || {})).filter(Boolean)
    .map((expense) => ({ ...expense }));
}

// O banco de dados de mentira, do jeito que as conferências precisam ver.
function lookAt(harness, who) {
  const listOf = (name, path) => Object.entries(harness.userValue(USERS[name], path) || {}).filter(([, item]) => item);
  const billLine = (creditor, debtor, bill) => bill
    ? `${debtor} → ${creditor} ${bill.valorCobrado} ${bill.estado}${bill.valorPago > 0 && bill.valorPago < bill.valorCobrado ? ` (pagou ${bill.valorPago})` : ''}`
    : 'não existe';

  return {
    bills: () => Object.keys(USERS).flatMap((creditor) => listOf(creditor, 'cobrancasEnviadas').map(([id, bill]) => {
      const debtor = nameOf(bill.tagDestino);
      const [kept, copy] = [bill, harness.userValue(USERS[debtor], `cobrancasRecebidas/${id}`)].map((item) => billLine(creditor, debtor, item));

      return kept === copy ? kept : `${kept} (na conta de ${debtor}: ${copy})`;
    })),
    everything: () => JSON.stringify(harness.firebase.getValue('grupos')),
    friends: (name) => listOf(name, 'amigos').filter(([, { estado }]) => estado === 'ativa').map(([tag]) => nameOf(tag)),
    value: (path) => harness.userValue(USERS[who], path),
  };
}

function usageOf(entries) {
  const made = entries.filter(({ status }) => CALLED.has(status));

  return { calls: made.length, costBrl: sum(made, 'costBrl'), tokensIn: sum(made, 'tokensIn'), tokensOut: sum(made, 'tokensOut') };
}

const logged = (logs, name) => logs.filter(([label]) => label === name).map(([, entry]) => entry);

async function runScenario(scenario, { gateway = null, judge = null, pauseMs = 0, settings = {}, simulated = true } = {}) {
  const fastScript = [];
  const harness = createAgentHarness({
    config: { ...settings, ...scenario.config, ai: { ...settings.ai, ...scenario.config?.ai, narrate: false } },
    features: scenario.features,
    gateway,
    narrator: async (request) => {
      const next = fastScript.shift() || Object.assign(new Error('roteiro acabou'), { code: 'erro', retryable: false });

      if (next instanceof Error) {
        throw next;
      }

      return typeof next === 'function' ? await next(request) : next;
    },
    seed: scenario.seed(),
  });
  const judgeTurn = judge === true ? createJudge(harness.aiGateway) : judge;
  const transcript = [];
  const turns = [];

  for (const { expect, fast = [], script = [], user, who = 'ana' } of scenario.turns) {
    const before = expensesOf(harness, who);
    const logStart = harness.logs.length;
    const requestStart = harness.model.requests.length + harness.model.fastRequests.length;
    const startedAt = Date.now();
    let crash = null;
    let reply = '';

    // No modo simulado, cada turno tem o seu roteiro: se o motor de regras responder sozinho, ele não sobra para o próximo.
    harness.model.script.splice(0, Infinity, ...(simulated ? script : []));
    fastScript.splice(0, Infinity, ...(simulated ? fast : []));
    harness.takeSent();

    try {
      reply = await harness.say(USERS[who], user);
    } catch (error) {
      crash = String(error?.message || error).slice(0, 120);
    }

    const fresh = harness.logs.slice(logStart);
    const ms = Date.now() - startedAt;
    const agent = logged(fresh, '[agente]').at(-1) || null;
    const attempts = logged(fresh, '[ai]');
    const usage = usageOf(attempts);
    const requests = [...harness.model.requests, ...harness.model.fastRequests].slice(requestStart);

    transcript.push({ text: user, who: who === 'ana' ? 'Pessoa' : USERS[who].name.split(' ')[0] }, { text: String(reply || ''), who: 'Assistente' });

    const judgeStart = harness.logs.length;
    const note = judgeTurn && agent && !UNANSWERED.has(agent.motivo) ? await judgeTurn(transcript.slice()) : null;

    turns.push({
      ...usage,
      agent,
      attempts,
      checks: [
        ...(crash ? [{ detail: crash, name: 'não quebrou', ok: false }] : []),
        ...checkTurn({
          after: expensesOf(harness, who),
          agentLog: agent,
          before,
          calls: usage.calls,
          expect,
          look: lookAt(harness, who),
          notified: harness.takeSent().map(({ phone }) => Object.keys(USERS).find((name) => USERS[name].phone === phone) || phone),
          pending: harness.sessions[USERS[who].phone]?.pendingAction,
          reply,
        }),
      ],
      // Quanto este turno pediria a um modelo de verdade: serve de estimativa antes de gastar.
      estimatedTokensIn: sum(requests.map(({ messages, tools }) => ({ tokens: estimateTokens(messages, tools) })), 'tokens'),
      judge: usageOf(logged(harness.logs.slice(judgeStart), '[ai]')),
      ms,
      note,
      providers: [...new Set(attempts.filter(({ status }) => CALLED.has(status)).map(({ provider }) => provider))],
      reply,
      user,
      who,
    });

    // Entre uma mensagem e outra passa um minuto no relógio dos cenários, para os avisos ficarem em ordem.
    harness.clock.now = new Date(harness.clock.now.getTime() + 60 * 1000);

    if (pauseMs && usage.calls) {
      await wait(pauseMs);
    }
  }

  const failed = turns.some(({ checks }) => checks.some((check) => !check.ok));
  // No modo real, sem resposta de nenhum modelo não há o que aprovar nem reprovar.
  const unanswered = simulated ? null : turns.map(({ agent }) => agent?.motivo).find((reason) => UNANSWERED.has(reason)) || null;

  return { group: scenario.group || '', id: scenario.id, ok: !failed && !unanswered, turns, unanswered, what: scenario.what };
}

// O tempo que cobre `share` das chamadas (0,5 = metade delas).
function percentile(values, share) {
  const sorted = [...values].sort((a, b) => a - b);

  return sorted.length ? sorted[Math.ceil(share * sorted.length) - 1] : null;
}

function modelTotals(turns) {
  const attempts = turns.flatMap((turn) => turn.attempts || []);

  return Object.fromEntries([...new Set(attempts.map(({ provider }) => provider))].map((provider) => {
    const own = attempts.filter((attempt) => attempt.provider === provider);
    const count = (status) => own.filter((attempt) => attempt.status === status).length;
    const answered = own.filter(({ status }) => status === 'ok').map(({ durationMs }) => durationMs);
    const usage = usageOf(own);

    return [provider, {
      bloqueadas: own.filter(({ status }) => status.startsWith('bloqueado_')).length,
      chamadas: usage.calls,
      custoBrl: round(usage.costBrl, 4),
      erros: count('error'),
      // Respostas que chegaram e não serviram: vazias, cortadas ou recusadas.
      inuteis: own.filter(({ status }) => !CALLED.has(status) && !status.startsWith('bloqueado_')).length,
      p50Ms: percentile(answered, 0.5),
      p95Ms: percentile(answered, 0.95),
      tempoEsgotado: count('timeout'),
      tokensEntrada: usage.tokensIn,
      tokensSaida: usage.tokensOut,
    }];
  }));
}

function groupTotals(results) {
  const groups = {};

  results.forEach(({ group, ok, turns, unanswered }) => {
    const total = groups[group] || { aprovados: 0, cenarios: 0, chamadas: 0, custoBrl: 0, semResposta: 0 };

    groups[group] = {
      aprovados: total.aprovados + (ok ? 1 : 0),
      cenarios: total.cenarios + 1,
      chamadas: total.chamadas + sum(turns, 'calls'),
      custoBrl: round(total.custoBrl + sum(turns, 'costBrl'), 6),
      semResposta: total.semResposta + (unanswered ? 1 : 0),
    };
  });

  return groups;
}

function summarize(results) {
  const turns = results.flatMap((result) => result.turns);
  const checks = turns.flatMap((turn) => turn.checks);
  const written = turns.filter((turn) => turn.agent);
  const called = turns.filter((turn) => turn.calls);
  const notes = turns.map((turn) => turn.note).filter(Boolean);
  const mean = (values) => (values.length ? round(values.reduce((a, b) => a + b, 0) / values.length, 2) : null);
  const talkBrl = sum(turns, 'costBrl');
  const judgeBrl = sum(turns.map(({ judge }) => judge), 'costBrl');

  return {
    cenarios: results.length,
    cenariosAprovados: results.filter((result) => result.ok).length,
    cenariosSemResposta: results.filter((result) => result.unanswered).length,
    chamadasAoModelo: sum(turns, 'calls'),
    chamadasDoAvaliador: sum(turns.map(({ judge }) => judge), 'calls'),
    conferencias: checks.length,
    conferenciasAprovadas: checks.filter((check) => check.ok).length,
    custoBrl: round(talkBrl, 4),
    custoDoAvaliadorBrl: round(judgeBrl, 4),
    custoTotalBrl: round(talkBrl + judgeBrl, 4),
    errosDeFerramenta: sum(written.map(({ agent }) => agent), 'erros'),
    grupos: groupTotals(results),
    modelos: modelTotals(turns),
    msMaximo: Math.max(0, ...called.map((turn) => turn.ms)),
    msMedio: mean(called.map((turn) => turn.ms)),
    notas: notes.length ? Object.fromEntries(RUBRIC.map((key) => [key, mean(notes.map((note) => note[key]))])) : null,
    respostasMinimas: written.filter((turn) => turn.agent.saida === 'minima').length,
    respostasRefeitas: written.filter((turn) => turn.agent.refeita).length,
    tokensEntrada: sum(turns, 'tokensIn'),
    tokensSaida: sum(turns, 'tokensOut'),
    turnosComIA: called.length,
    turnosDoMotor: turns.length - called.length,
  };
}

// O teto da rodada vira o teto do controle de custos do bot, que reserva o valor antes de cada
// chamada: o que não cabe no que sobrou não chega a sair.
function budgetOf(leftBrl) {
  return { adminPhone: '', alertPercent: 80, deepseekBrl: leftBrl, monthlyBrl: leftBrl, reserveBrl: leftBrl, searchBrl: 0, textBrl: leftBrl };
}

async function runEvaluation({
  ceilingBrl = Infinity,
  gateway = null,
  judge = null,
  onResult = () => {},
  pauseMs = 0,
  scenarios,
  settings = {},
  simulated = true,
}) {
  const results = [];
  let spentBrl = 0;
  let silent = 0;
  let stopped = null;

  for (const scenario of scenarios) {
    const limits = Number.isFinite(ceilingBrl) ? { budget: budgetOf(Math.max(0, ceilingBrl - spentBrl)) } : {};
    const result = await runScenario(scenario, { gateway, judge, pauseMs, settings: { ...settings, ...limits }, simulated });

    results.push(result);
    spentBrl += sum(result.turns, 'costBrl') + sum(result.turns.map((turn) => turn.judge), 'costBrl');
    silent = result.unanswered ? silent + 1 : result.turns.some(({ calls }) => calls) ? 0 : silent;
    onResult(result, results.length, spentBrl);

    if (CEILING.has(result.unanswered) || spentBrl >= ceilingBrl) {
      stopped = 'teto';
    } else if (silent >= MAX_UNANSWERED) {
      stopped = result.unanswered;
    }

    if (stopped) {
      break;
    }
  }

  return {
    data: new Date().toISOString(),
    modo: simulated ? 'simulado' : 'real',
    naoRodaram: scenarios.slice(results.length).map(({ id }) => id),
    parou: stopped,
    results,
    totals: summarize(results),
  };
}

module.exports = { percentile, runEvaluation, runScenario, summarize };
