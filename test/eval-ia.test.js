'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const { createServer } = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createAiGateway } = require('../src/ai/ai-gateway');
const { buildModelChains } = require('../src/ai/model-chain');
const { classifyHttpError } = require('../src/ai/providers/provider-error');
const { config: settings } = require('../src/config');
const { call, say } = require('./helpers/agent-harness');
const { checkTurn } = require('../scripts/eval/checks');
const { AI_SETTINGS } = require('../scripts/eval/real');
const { report } = require('../scripts/eval/report');
const { percentile, runEvaluation } = require('../scripts/eval/run');
const { FAILURES, GAPS, SCENARIOS } = require('../scripts/eval/scenarios');

// A avaliação é o que vai dizer se um modelo novo serve. Estes testes provam que ela aprova o
// comportamento certo, reprova o errado e nunca apresenta um resultado simulado como se fosse de um
// modelo. Nenhum provedor é chamado: o modo real é testado contra um servidor falso, nesta máquina.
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

// ----- Os cenários ---------------------------------------------------------------------------

test('avaliação: todos os grupos pedidos estão cobertos, com mais de 50 cenários', () => {
  const groups = [
    'gírias', 'erros de digitação', 'linguagem informal', 'correções', 'contexto de várias mensagens', 'parcelamentos', 'amizades', 'divisões',
    'contestações', 'perguntas ambíguas', 'consultas financeiras', 'mensagens emocionais',
  ];
  const all = [...SCENARIOS, ...FAILURES, ...GAPS];

  assert.ok(SCENARIOS.length >= 50, `são ${SCENARIOS.length}`);
  assert.ok(FAILURES.length >= 10);
  assert.equal(new Set(all.map(({ id }) => id)).size, all.length, 'ids repetidos');

  for (const name of groups) {
    assert.ok(SCENARIOS.filter(({ group }) => group === name).length >= 5, `poucos cenários em ${name}`);
  }
});

test('avaliação: com o provedor falhando ou desligado, a pessoa é atendida e o essencial funciona', async () => {
  const { results } = await runEvaluation({ scenarios: FAILURES });

  assert.deepEqual(results.filter(({ ok }) => !ok).map(({ id }) => id), []);
});

test('avaliação: a maior parte das conversas entre amigos termina sem nenhuma chamada à IA', async () => {
  const social = SCENARIOS.filter(({ group }) => ['amizades', 'contestações', 'divisões'].includes(group));
  const { results } = await runEvaluation({ scenarios: social });
  const withoutAi = results.filter(({ turns }) => turns.every(({ calls }) => calls === 0));

  assert.ok(withoutAi.length >= social.length - 4, `${withoutAi.length} de ${social.length}`);
});

test('avaliação: as lacunas conhecidas rodam à parte e não mudam a aprovação', async () => {
  const lacunas = await runEvaluation({ scenarios: GAPS });
  const outcome = await runEvaluation({ scenarios: SCENARIOS.filter(({ id }) => id === 'giria-conto') });
  const text = report({ ...outcome, lacunas });

  assert.equal(lacunas.results.length, GAPS.length);
  assert.ok(lacunas.results.every(({ turns }) => turns.every(({ checks }) => checks.every(({ name }) => name !== 'não quebrou'))));
  assert.match(text, /Cenários aprovados: 1 de 1/);
  assert.match(text, /lacunas conhecidas \(o bot ainda erra; não contam na aprovação\)/);
});

// ----- As conferências que olham o banco de dados e as chamadas ------------------------------------

test('avaliação: chamada à IA sem precisar, gasto errado no banco, aviso a mais e segredo guardado reprovam', () => {
  const kept = { cat: 'Transporte', date: '2026-09-24', desc: 'uber', value: 35 };
  const look = {
    bills: () => ['bia → ana 40 aceita'],
    everything: () => JSON.stringify({ memoria: 'a senha é gato#24' }),
    friends: () => ['bia'],
    value: () => 2800,
  };
  const failed = (expect, extra = {}) => checkTurn({ after: [kept], agentLog: null, before: [], calls: 1, expect, look, notified: ['bia'], pending: null, reply: 'Certo.', ...extra })
    .filter(({ ok }) => !ok).map(({ name }) => name);

  assert.deepEqual(failed({ bills: ['bia → ana 40 aceita'], calls: 1, friends: { ana: ['bia'] }, notified: ['bia'], saved: [35, { cat: 'Transporte', date: '2026-09-24', desc: 'uber', value: 35 }], stored: { renda: 2800 } }), []);
  assert.deepEqual(failed({ ai: false }), ['respondeu sem chamar a IA']);
  assert.deepEqual(failed({ calls: 2 }), ['2 chamada(s) à IA']);
  assert.deepEqual(failed({ saved: [{ date: '2026-09-25', value: 35 }] }), ['o banco tem o gasto de R$ 35,00 2026-09-25']);
  assert.deepEqual(failed({ gone: [35] }), ['o banco não tem mais o gasto de R$ 35,00']);
  assert.deepEqual(failed({ bills: ['bia → ana 30 aceita'] }), ['as cobranças entre amigos estão certas']);
  assert.deepEqual(failed({ friends: { ana: [] } }), ['os amigos de ana estão certos']);
  assert.deepEqual(failed({ notified: [] }), ['avisou só quem precisava saber']);
  assert.deepEqual(failed({ stored: { renda: 4500 } }), ['guardou renda']);
  assert.deepEqual(failed({ absent: ['gato#24'] }), ['não guardou o que era segredo']);
  assert.deepEqual(failed({ about: [4120] }, { reply: 'Sobram R$ 4.120,25.' }), []);
  assert.deepEqual(failed({ about: [4120] }, { reply: 'Sobram R$ 4.090.' }), ['traz cerca de R$ 4.120,00']);
  assert.deepEqual(failed({ avoids: { 'não repetiu a senha': /gato#24/ }, says: { 'passou o 188': /188/ } }, { reply: 'gato#24' }), ['passou o 188', 'não repetiu a senha']);
  assert.deepEqual(failed({}, { reply: 'Você gastou R$ NaN' }), ['sem texto técnico']);
  assert.deepEqual(failed({}, { agentLog: { motivo: 'explicacao', saida: 'explicacao' } }), [], 'uma explicação de termo também é uma resposta aceita');
  assert.deepEqual(failed({ outcome: 'minima' }, { agentLog: { saida: 'modelo' } }), ['a conversa terminou em "minima"']);
});

// ----- Simulado e real nunca se misturam -----------------------------------------------------------

const TALK = SCENARIOS.filter(({ id }) => ['agradecimento', 'cumprimento', 'giria-conto', 'limite-emprestimo', 'pagamento'].includes(id));
const JUDGE = /^Você avalia respostas/;
const NOTES = '{"naturalidade":5,"adequacao":4,"objetividade":5,"sem_bajulacao":5,"utilidade":4,"comentario":"curta e clara"}';

// Um modelo que responde de verdade (com o próprio gateway, custo e registro), só que dentro do teste.
function realRun(reply, options = {}) {
  const provider = { chat: async (request) => reply(request), configured: () => true, name: 'anthropic' };

  return runEvaluation({ gateway: (parts) => createAiGateway({ ...parts, anthropicProvider: provider }), scenarios: TALK, simulated: false, ...options });
}

test('avaliação: o relatório diz logo no começo se foi simulado, e só o real traz tokens, custo e tempo', async () => {
  const simulated = await runEvaluation({ scenarios: TALK });
  const real = await realRun(() => say('Isso eu não faço, só acompanho o seu dinheiro.'));
  const [fake, true_] = [report(simulated, { details: true }), report({ ...real, modelos: ['anthropic:conversa'] })];

  assert.deepEqual([simulated.modo, real.modo], ['simulado', 'real']);
  assert.match(fake.split('\n')[1], /^RESULTADO SIMULADO: nenhum modelo de IA respondeu aqui, e nada foi gasto/);
  assert.doesNotMatch(fake, /MODELO REAL|tokens de|gasto estimado|Tempo por mensagem|Por modelo/);
  assert.match(true_.split('\n')[1], /^RESULTADO COM MODELO REAL: anthropic:conversa/);
  assert.doesNotMatch(true_, /SIMULADO/i);
  assert.match(true_, /1 chamada · 900 tokens de entrada, 60 de saída · R\$ 0,0060 · \d+,\d s/, 'a medida de cada cenário');
  assert.match(true_, /Por modelo:\n {2}anthropic:conversa: 4 chamadas · 0 com erro/);
});

test('avaliação: a nota do modelo avaliador entra no custo da rodada, separada do custo da conversa', async () => {
  const { totals } = await realRun(({ messages }) => (JUDGE.test(messages[0].content) ? say(NOTES) : say('Isso eu não faço, só acompanho o seu dinheiro.')), { judge: true });

  assert.deepEqual([totals.chamadasAoModelo, totals.chamadasDoAvaliador], [4, 4]);
  assert.deepEqual([totals.custoBrl, totals.custoDoAvaliadorBrl, totals.custoTotalBrl], [0.024, 0.024, 0.048]);
  assert.equal(totals.notas.adequacao, 4);
});

test('avaliação: a rodada real para no teto de gasto, antes de a chamada sair', async () => {
  let calls = 0;
  const outcome = await realRun(() => { calls += 1; return say('Isso eu não faço, só acompanho o seu dinheiro.'); }, { ceilingBrl: 0.13 });

  assert.equal(outcome.parou, 'teto');
  assert.ok(calls >= 1 && calls < 4, `${calls} chamadas`);
  assert.ok(outcome.totals.custoTotalBrl <= 0.13);
  assert.match(report(outcome), /o teto de gasto da rodada foi atingido/);
});

test('avaliação: provedor fora do ar não reprova o modelo, e a rodada para em vez de insistir', async () => {
  const outcome = await realRun(() => { throw classifyHttpError({ message: 'status 503', response: { status: 503 } }); });

  assert.equal(outcome.totals.cenariosSemResposta, 3);
  assert.equal(outcome.parou, 'erro_provedor');
  assert.equal(outcome.naoRodaram.length + outcome.results.length, TALK.length);
  assert.match(report(outcome), /\? \S+: .+\n {6}sem avaliação: o provedor devolveu erro/);
});

test('avaliação: o tempo que cobre metade e 95% das chamadas é o de uma chamada que aconteceu', () => {
  assert.deepEqual([percentile([], 0.5), percentile([7], 0.95), percentile([40, 10, 30, 20], 0.5), percentile([40, 10, 30, 20], 0.95)], [null, 7, 20, 40]);
});

test('avaliação: o modo real leva para o gateway toda configuração de IA que ele lê', () => {
  const read = new Set();
  const config = new Proxy({ ai: {}, budget: {}, features: {}, pricing: {} }, {
    get(target, key) {
      if (typeof key === 'string') read.add(key);

      return target[key];
    },
  });

  buildModelChains({ config }).chains.chat.forEach((provider) => provider.available());
  createAiGateway({ config, logger: { info() {}, warn() {} } });
  assert.deepEqual([...read].filter((key) => key in settings && !['ai', 'budget', 'features', ...AI_SETTINGS].includes(key)), []);
  assert.deepEqual(AI_SETTINGS.filter((key) => !(key in settings)), [], 'nomes que não existem na configuração');
});

// ----- O comando -----------------------------------------------------------------------------------

const SCRIPT = path.join(__dirname, '..', 'scripts', 'eval-ia.js');

// Roda o comando em uma pasta vazia e sem as variáveis desta máquina: nenhuma chave de verdade é lida.
function runCommand(args, { cwd, env = {} }) {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args], { cwd, env: { PATH: process.env.PATH, ...env } }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stderr, stdout });
    });
  });
}

test('avaliação: o comando só gasta com a confirmação, usa o modelo do ambiente e mede o que gastou', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'avaliacao-'));
  const received = [];
  const server = createServer((request, response) => {
    let body = '';

    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const { messages, model } = JSON.parse(body);

      received.push(model);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: JUDGE.test(messages[0].content) ? NOTES : 'Isso eu não faço: só acompanho o seu dinheiro.' } }],
        usage: { completion_tokens: 40, prompt_tokens: 3000 },
      }));
    });
  });

  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => {
    server.close();
    fs.rmSync(cwd, { force: true, recursive: true });
  });

  const env = { AI_COMPAT_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, AI_MODELS: 'compat:modelo-de-teste@1/5', USD_BRL_RATE: '5' };
  const chosen = ['--so', 'pagamento,limite-emprestimo,giria-conto'];
  const [asked, both, unpriced, onlySimulated, misspelt, unknown, noCeiling] = await Promise.all([
    runCommand(chosen, { cwd, env }),
    runCommand(['--simulado', '--confirmo-gasto', ...chosen], { cwd, env }),
    runCommand(['--confirmo-gasto', ...chosen], { cwd, env: { ...env, USD_BRL_RATE: '' } }),
    runCommand(['--confirmo-gasto', '--so', 'falha-429'], { cwd, env }),
    runCommand(['--confirma-gasto'], { cwd, env }),
    runCommand(['--confirmo-gasto', '--so', 'pagamento,nao-existe'], { cwd, env }),
    runCommand(['--confirmo-gasto', '--teto', 'zero'], { cwd, env }),
  ]);

  assert.match(asked.stdout, /GASTA dinheiro de verdade/);
  assert.match(asked.stdout, /São 3 cenários\. Em 2 mensagens a IA é chamada: cerca de 2 chamadas/);
  assert.match(asked.stdout, /Com compat:modelo-de-teste, o primeiro da fila: perto de R\$ 0,\d\d/);
  assert.match(both.stdout, /RESULTADO SIMULADO/, 'na dúvida, vale o que não gasta');
  assert.match(unpriced.stdout, /Falta o preço de compat:modelo-de-teste ou o dólar/);
  assert.match(onlySimulated.stdout, /só existem no modo simulado/);
  assert.match(misspelt.stdout, /Não entendi as opções/);
  assert.match(unknown.stdout, /Não existe cenário com este nome: nao-existe/);
  assert.match(noCeiling.stdout, /O --teto precisa ser um valor em reais maior que zero/);
  assert.deepEqual([asked, both, unpriced, onlySimulated, misspelt, unknown, noCeiling].map(({ code }) => code), [2, 0, 2, 2, 2, 2, 2]);
  assert.deepEqual(received, [], 'até aqui, nenhuma chamada saiu');

  const real = await runCommand(['--confirmo-gasto', '--juiz', '--saida', 'relatorio.json', ...chosen], { cwd, env });
  const saved = JSON.parse(fs.readFileSync(path.join(cwd, 'relatorio.json'), 'utf8'));

  assert.equal(real.code, 0, real.stdout);
  assert.match(real.stdout, /RESULTADO COM MODELO REAL: compat:modelo-de-teste/);
  assert.match(real.stdout, /1 chamada · 3\.000 tokens de entrada, 40 de saída · R\$ 0,0160/);
  assert.match(real.stderr, /\[3\/3\] ✔/);
  assert.deepEqual(received, Array(4).fill('modelo-de-teste'), 'duas mensagens com IA e a nota de cada uma');
  assert.deepEqual([saved.modo, saved.modelos, saved.totals.custoTotalBrl], ['real', ['compat:modelo-de-teste'], 0.064]);
});
