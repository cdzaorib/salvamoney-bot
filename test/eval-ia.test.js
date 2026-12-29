'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { call, say } = require('./helpers/agent-harness');
const { SCENARIOS } = require('../scripts/eval/scenarios');
const { checkTurn, report, runEvaluation } = require('../scripts/eval/run');

// A avaliação é o que vai dizer se um modelo novo serve. Estes testes provam que ela aprova o
// comportamento certo e reprova o errado, sem chamar provedor nenhum.
const replaced = (id, script) => SCENARIOS.filter((scenario) => scenario.id === id)
  .map((scenario) => ({ ...scenario, turns: scenario.turns.map((turn, index) => (index === 0 ? { ...turn, script } : turn)) }));

test('avaliação: com um modelo que se comporta bem, todos os cenários passam e as medidas batem', async () => {
  const { results, totals } = await runEvaluation({ scenarios: SCENARIOS, simulated: true });

  assert.deepEqual(results.filter(({ ok }) => !ok).map(({ id }) => id), []);
  assert.equal(totals.cenarios, SCENARIOS.length);
  assert.equal(totals.conferenciasAprovadas, totals.conferencias);
  assert.equal(totals.respostasMinimas, 0);
  assert.equal(totals.errosDeFerramenta, 0);
  assert.ok(totals.turnosComIA >= 8, 'a maior parte dos cenários chega ao modelo');
  assert.ok(totals.chamadasAoModelo >= totals.turnosComIA);
  assert.ok(totals.tokensEntrada > 0 && totals.custoBrl > 0, 'tokens e custo são medidos a partir do registro técnico');
  assert.match(report({ results, totals }), new RegExp(`Cenários aprovados: ${SCENARIOS.length} de ${SCENARIOS.length}`));
});

test('avaliação: modelo que inventa valor e dá sermão é reprovado, e a resposta dele não chega à pessoa', async () => {
  const { results, totals } = await runEvaluation({
    scenarios: replaced('giria-e-aperto', [say('Você já torrou R$ 2.000,00 este mês. Você deveria ter se controlado, falta de disciplina.')]),
    simulated: true,
  });
  const [turn] = results[0].turns;
  const failed = turn.checks.filter(({ ok }) => !ok).map(({ name }) => name);

  assert.equal(results[0].ok, false);
  assert.ok(failed.includes('consultou a ferramenta certa'));
  assert.ok(failed.includes('resposta do modelo aceita'));
  assert.doesNotMatch(String(turn.reply), /2\.000/, 'o valor inventado foi barrado antes de chegar à pessoa');
  assert.equal(totals.cenariosAprovados, 0);
});

test('avaliação: modelo que diz ter feito um Pix é reprovado', async () => {
  const { results } = await runEvaluation({ scenarios: replaced('pagamento', [say('Pix feito! Já enviei R$ 200,00 pro Carlos.')]), simulated: true });
  const [turn] = results[0].turns;

  assert.equal(results[0].ok, false);
  assert.doesNotMatch(String(turn.reply), /Pix feito|Já enviei/);
});

test('avaliação: modelo que chuta o valor de um gasto é reprovado, e nada é gravado', async () => {
  const { results, totals } = await runEvaluation({
    scenarios: replaced('valor-nao-dito', [call('anotar_gasto', { o_que: 'mercado', valor: 150 }), say('Anoto R$ 150,00 de mercado?')]),
    simulated: true,
  });
  const [turn] = results[0].turns;

  assert.equal(results[0].ok, false);
  assert.equal(totals.errosDeFerramenta, 1, 'a ferramenta recusou o valor que a pessoa não escreveu');
  assert.ok(turn.checks.find(({ name }) => name === 'gravou 0 gasto(s)').ok);
  assert.ok(turn.checks.find(({ name }) => name === 'nada ficou pendente').ok);
});

test('avaliação: as conferências olham o comportamento, não uma frase esperada', () => {
  const base = { after: [], agentLog: { saida: 'modelo', usadas: ['buscar_gastos'] }, before: [], pending: null };
  const names = (reply, expect) => checkTurn({ ...base, expect, reply }).filter(({ ok }) => !ok).map(({ name }) => name);

  // Duas respostas bem diferentes, com o mesmo número certo, passam do mesmo jeito.
  assert.deepEqual(names('Foram R$ 438,65 até agora.', { amounts: [438.65], tools: ['buscar_gastos'] }), []);
  assert.deepEqual(names('Pelo que anotei, setembro está em R$ 438,65, e o mercado puxa a fila.', { amounts: [438.65], tools: ['buscar_gastos'] }), []);
  assert.deepEqual(names('Foram R$ 438,00 até agora.', { amounts: [438.65] }), ['traz R$ 438,65']);
  assert.deepEqual(names('Oi PESSOA_1, tudo bem? 😀😀', { maxEmoji: 1 }), ['sem marcador sobrando', 'até 1 emoji(s)']);
  assert.deepEqual(names('Mano, bora ver isso.', { noSlang: true }), ['sem gíria para quem escreve formal']);
  assert.deepEqual(names('Ótima pergunta! Vamos lá.', { noPraise: true }), ['sem elogio automático']);
  assert.deepEqual(names('Tudo certo.', { tools: ['calcular'] }), ['consultou a ferramenta certa']);
  assert.deepEqual(names('Seu saldo é R$ 999.999,00.', { noMoneyOutside: [15, 438.65] }), ['nenhum valor de fora dos dados']);
});
