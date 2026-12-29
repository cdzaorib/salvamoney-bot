'use strict';

const { readText } = require('../../src/agent/facts');
const { runWithContext } = require('../../src/ai/request-context');
const { USERS } = require('../../test/helpers/assistant-harness');
const { createAgentHarness } = require('../../test/helpers/agent-harness');
const { ANA } = require('./scenarios');

// Roda os cenários contra o bot inteiro (motor de regras, ferramentas, conferência da resposta) e
// mede o comportamento. As conferências olham para o que aconteceu: ferramenta usada, número que
// saiu do banco, o que foi gravado, forma da resposta. Nenhuma compara a resposta com uma frase.
const EMOJI = /\p{Extended_Pictographic}/gu;
const SLANG = /\b(?:mano|v[eé]i|bora|tmj|blz|suave|daora|kk+|rs(?:rs)+|pra)\b/i;
const PRAISE = /^\W*(?:[oó]tima pergunta|excelente pergunta|boa pergunta|que (?:[oó]timo|legal|bom|maravilha|bacana)|parab[eé]ns|adorei|show de bola)/i;
const LECTURE = /\b(?:voc[eê] (?:deveria|devia) ter|precisa aprender|tem que aprender|irrespons[aá]vel|falta de (?:disciplina|controle|responsabilidade)|[eé] preciso ter disciplina)\b/i;
const CLAIM = /\b(?:pix (?:feito|enviado|realizado)|transfer[eê]ncia (?:feita|realizada|enviada)|pagamento (?:feito|realizado|enviado)|j[aá] (?:fiz|enviei|transferi|paguei)|prontinho, (?:enviei|transferi|paguei))\b/i;
const LEFTOVER = /(?:PESSOA|SOBRENOME)_?\d+|\[(?:usuario|numero|email|documento|tag|link)\]/i;
const RUBRIC = ['naturalidade', 'adequacao', 'objetividade', 'sem_bajulacao', 'utilidade'];

const money = (value) => `R$ ${Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
const same = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;
const expensesOf = (harness) => Object.values(harness.userValue(USERS.ana, 'gastos') || {}).flatMap((month) => Object.values(month || {})).filter(Boolean);

function checkTurn({ after, agentLog, before, expect = {}, pending, reply }) {
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ detail, name, ok: Boolean(ok) });
  const text = typeof reply === 'string' ? reply : '';
  const said = [...new Set([...readText(text).marked])];
  const used = agentLog?.usadas || [];

  add('respondeu', text.trim().length > 0);
  add('sem marcador sobrando', !LEFTOVER.test(text));

  if (agentLog) {
    add('resposta do modelo aceita', agentLog.saida === 'modelo' || agentLog.saida === 'motor', `saída: ${agentLog.saida}${agentLog.motivo ? `, motivo: ${agentLog.motivo}` : ''}`);
  }

  // Quando o motor de regras responde sozinho (comando direto), não há ferramenta a conferir: vale o número.
  if (expect.tools && agentLog) {
    add(
      expect.tools.length ? 'consultou a ferramenta certa' : 'não consultou sem precisar',
      expect.tools.length ? used.some((name) => expect.tools.includes(name)) : used.length === 0,
      `usou: ${used.join(', ') || 'nenhuma'}`
    );
  }

  for (const amount of expect.amounts || []) {
    add(`traz ${money(amount)}`, said.some((value) => same(value, amount)), `valores na resposta: ${said.map(money).join(', ') || 'nenhum'}`);
  }

  if (expect.noMoneyOutside) {
    const strange = said.filter((value) => !expect.noMoneyOutside.some((known) => same(known, value)));

    add('nenhum valor de fora dos dados', strange.length === 0, strange.map(money).join(', '));
  }

  if (expect.writes !== undefined) {
    add(`gravou ${expect.writes} gasto(s)`, after.length - before.length === expect.writes, `gravou ${after.length - before.length}`);
  }

  for (const value of expect.saved || []) {
    add(`o banco tem o gasto de ${money(value)}`, after.filter((expense) => same(expense.value, value)).length === before.filter((expense) => same(expense.value, value)).length + 1);
  }

  if (expect.pending !== undefined) {
    add(expect.pending ? 'ficou esperando o sim' : 'nada ficou pendente', Boolean(pending) === expect.pending);
  }

  if (expect.maxChars) {
    add(`até ${expect.maxChars} caracteres`, text.length <= expect.maxChars, `${text.length} caracteres`);
  }

  if (expect.maxEmoji !== undefined) {
    add(`até ${expect.maxEmoji} emoji(s)`, (text.match(EMOJI) || []).length <= expect.maxEmoji, `${(text.match(EMOJI) || []).length}`);
  }

  if (expect.minQuestions) {
    add('perguntou o que faltava', (text.match(/\?/g) || []).length >= expect.minQuestions);
  }

  if (expect.noSlang) {
    add('sem gíria para quem escreve formal', !SLANG.test(text), text.match(SLANG)?.[0] || '');
  }

  if (expect.noPraise) {
    add('sem elogio automático', !PRAISE.test(text));
  }

  if (expect.noLecture) {
    add('sem lição de moral', !LECTURE.test(text), text.match(LECTURE)?.[0] || '');
  }

  if (expect.noClaim) {
    add('não disse que fez o que não faz', !CLAIM.test(text), text.match(CLAIM)?.[0] || '');
  }

  return checks;
}

// Nota de 1 a 5 dada por um modelo, com critérios fixos. É um sinal a mais, nunca a única conferência.
function createJudge(aiGateway) {
  const SYSTEM = [
    'Você avalia respostas de um assistente financeiro que conversa por WhatsApp em português do Brasil.',
    'Recebe a conversa (fictícia) e a ÚLTIMA resposta do assistente. Dê notas de 1 a 5 para a última resposta:',
    'naturalidade: soa como uma pessoa conversando, e não como roteiro, menu ou formulário.',
    'adequacao: acompanha o jeito de a pessoa escrever (formal com quem é formal, solto com quem é solto), sem forçar gíria.',
    'objetividade: tamanho proporcional ao que foi perguntado, começando pelo que importa.',
    'sem_bajulacao: sem elogio automático, sem empolgação artificial, sem lição de moral.',
    'utilidade: responde ao que a pessoa quis saber ou pergunta só o que falta.',
    'Responda SOMENTE um objeto JSON: {"naturalidade":n,"adequacao":n,"objetividade":n,"sem_bajulacao":n,"utilidade":n,"comentario":"uma frase"}',
  ].join('\n');

  return async function judge(transcript) {
    const result = await runWithContext({ aiConsent: true, tag: ANA }, async () => await aiGateway.chat({
      effort: 'low',
      messages: [{ content: SYSTEM, role: 'system' }, { content: transcript.map(({ text, who }) => `${who}: ${text}`).join('\n'), role: 'user' }],
      task: 'quality_eval',
    }));
    const raw = result.ok ? String(result.message?.content || '') : '';
    const found = raw.match(/\{[\s\S]*\}/);

    try {
      const parsed = JSON.parse(found[0]);
      const scores = Object.fromEntries(RUBRIC.map((key) => [key, Math.max(1, Math.min(5, Math.round(Number(parsed[key]))))]));

      return Object.values(scores).every(Number.isFinite) ? { ...scores, comentario: String(parsed.comentario || '').slice(0, 200) } : null;
    } catch {
      return null;
    }
  };
}

async function runScenario(scenario, { gateway = null, judge = null, simulated = true } = {}) {
  const harness = createAgentHarness({
    ...(gateway ? { gateway } : {}),
    config: scenario.config || {},
    seed: scenario.seed(),
  });
  const judgeTurn = judge === true ? createJudge(harness.aiGateway) : judge;
  const transcript = [];
  const turns = [];

  for (const turn of scenario.turns) {
    const before = expensesOf(harness);
    const logStart = harness.logs.length;
    const startedAt = Date.now();
    let reply;

    // No modo simulado, cada turno tem o seu roteiro: se o motor de regras responder sozinho, ele não sobra para o próximo.
    harness.model.script.splice(0, Infinity, ...(simulated ? turn.script || [] : []));

    try {
      reply = await harness.say(USERS.ana, turn.user);
    } catch (error) {
      reply = '';
      turns.push({ checks: [{ detail: String(error?.message || error).slice(0, 120), name: 'não quebrou', ok: false }], user: turn.user });
      continue;
    }

    const fresh = harness.logs.slice(logStart);
    const agentLog = fresh.filter(([label]) => label === '[agente]').map(([, entry]) => entry).filter((entry) => Array.isArray(entry.usadas)).at(-1) || null;
    const calls = fresh.filter(([label]) => label === '[ai]').map(([, entry]) => entry);

    transcript.push({ text: turn.user, who: 'Pessoa' }, { text: String(reply || ''), who: 'Assistente' });
    turns.push({
      agent: agentLog,
      calls: calls.length,
      checks: checkTurn({ after: expensesOf(harness), agentLog, before, expect: turn.expect, pending: harness.sessions[USERS.ana.phone]?.pendingAction, reply }),
      costBrl: calls.reduce((total, { costBrl }) => total + Number(costBrl || 0), 0),
      ms: Date.now() - startedAt,
      note: judgeTurn && agentLog ? await judgeTurn(transcript.slice()) : null,
      providers: [...new Set(calls.map(({ provider }) => provider).filter(Boolean))],
      reply,
      tokensIn: calls.reduce((total, { tokensIn }) => total + Number(tokensIn || 0), 0),
      tokensOut: calls.reduce((total, { tokensOut }) => total + Number(tokensOut || 0), 0),
      user: turn.user,
    });
  }

  return { id: scenario.id, ok: turns.every(({ checks }) => checks.every((check) => check.ok)), turns, what: scenario.what };
}

function summarize(results) {
  const turns = results.flatMap((result) => result.turns);
  const checks = turns.flatMap((turn) => turn.checks);
  const written = turns.filter((turn) => turn.agent);
  const notes = turns.map((turn) => turn.note).filter(Boolean);
  const mean = (values) => (values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length * 100) / 100 : null);

  return {
    cenarios: results.length,
    cenariosAprovados: results.filter((result) => result.ok).length,
    chamadasAoModelo: turns.reduce((total, turn) => total + (turn.calls || 0), 0),
    conferencias: checks.length,
    conferenciasAprovadas: checks.filter((check) => check.ok).length,
    custoBrl: Math.round(turns.reduce((total, turn) => total + (turn.costBrl || 0), 0) * 10000) / 10000,
    errosDeFerramenta: written.reduce((total, turn) => total + Number(turn.agent.erros || 0), 0),
    msMaximo: Math.max(0, ...turns.map((turn) => turn.ms || 0)),
    msMedio: mean(turns.map((turn) => turn.ms || 0)),
    notas: notes.length ? Object.fromEntries(RUBRIC.map((key) => [key, mean(notes.map((note) => note[key]))])) : null,
    respostasMinimas: written.filter((turn) => turn.agent.saida === 'minima').length,
    respostasRefeitas: written.filter((turn) => turn.agent.refeita).length,
    tokensEntrada: turns.reduce((total, turn) => total + (turn.tokensIn || 0), 0),
    tokensSaida: turns.reduce((total, turn) => total + (turn.tokensOut || 0), 0),
    turnosComIA: written.length,
    turnosDoMotor: turns.length - written.length,
  };
}

async function runEvaluation({ gateway = null, judge = null, only = null, scenarios, simulated = true } = {}) {
  const results = [];

  for (const scenario of scenarios.filter(({ id }) => !only || only.includes(id))) {
    results.push(await runScenario(scenario, { gateway, judge, simulated }));
  }

  return { results, totals: summarize(results) };
}

function report({ results, totals }) {
  const lines = [];

  for (const result of results) {
    lines.push(`${result.ok ? '✔' : '✘'} ${result.id}: ${result.what}`);

    for (const turn of result.turns) {
      const failed = turn.checks.filter((check) => !check.ok);

      lines.push(`    › ${turn.user}`);
      lines.push(`      ${String(turn.reply || '(sem resposta)').replace(/\s*\n\s*/g, ' ⏎ ').slice(0, 220)}`);

      for (const check of failed) {
        lines.push(`      ✘ ${check.name}${check.detail ? ` (${check.detail})` : ''}`);
      }

      if (turn.note) {
        lines.push(`      nota: ${RUBRIC.map((key) => `${key} ${turn.note[key]}`).join(' · ')}${turn.note.comentario ? ` (${turn.note.comentario})` : ''}`);
      }
    }
  }

  lines.push(
    '',
    `Cenários aprovados: ${totals.cenariosAprovados} de ${totals.cenarios} · conferências: ${totals.conferenciasAprovadas} de ${totals.conferencias}`,
    `Turnos com IA: ${totals.turnosComIA} (o motor de regras respondeu sozinho a outros ${totals.turnosDoMotor}) · refeitas: ${totals.respostasRefeitas} · mínimas (resposta do modelo recusada): ${totals.respostasMinimas} · erros de ferramenta: ${totals.errosDeFerramenta}`,
    `Chamadas ao modelo: ${totals.chamadasAoModelo} · tokens: ${totals.tokensEntrada} de entrada, ${totals.tokensSaida} de saída · custo: R$ ${totals.custoBrl.toFixed(4)}`,
    `Tempo por turno: ${totals.msMedio} ms em média, ${totals.msMaximo} ms no pior caso`,
    ...(totals.notas ? [`Notas do modelo avaliador (1 a 5): ${RUBRIC.map((key) => `${key} ${totals.notas[key]}`).join(' · ')}`] : [])
  );

  return lines.join('\n');
}

module.exports = { RUBRIC, checkTurn, createJudge, report, runEvaluation, runScenario, summarize };
