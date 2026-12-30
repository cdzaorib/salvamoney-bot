'use strict';

const { runWithContext } = require('../../src/ai/request-context');
const { USERS } = require('../../test/helpers/assistant-harness');

// Nota de 1 a 5 dada por um modelo, com critérios fixos. É um sinal a mais, nunca a única conferência.
const RUBRIC = ['naturalidade', 'adequacao', 'objetividade', 'sem_bajulacao', 'utilidade'];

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

function createJudge(aiGateway) {
  return async function judge(transcript) {
    const result = await runWithContext({ aiConsent: true, tag: USERS.ana.tag }, async () => await aiGateway.chat({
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

module.exports = { RUBRIC, createJudge };
