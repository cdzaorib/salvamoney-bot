#!/usr/bin/env node
'use strict';

// Avaliação da conversa com IA (docs/avaliacao-conversa.md).
//
//   npm run eval:ia                        explica e estima o gasto, sem gastar nada
//   npm run eval:ia -- --simulado          testa o bot e a própria avaliação, sem chamar provedor (custo zero)
//   npm run eval:ia -- --confirmo-gasto    roda com os modelos configurados em AI_MODELS (gasta de verdade)
//
// O banco de dados usado é de mentira e fica só na memória: nada da produção é lido nem gravado. No
// modo real, o que sai para o provedor são as conversas fictícias dos cenários.
const fs = require('node:fs');
const { parseArgs } = require('node:util');

const OPTIONS = {
  'confirmo-gasto': { type: 'boolean' },
  detalhes: { type: 'boolean' },
  grupo: { type: 'string' },
  juiz: { type: 'boolean' },
  pausa: { type: 'string' },
  saida: { type: 'string' },
  simulado: { type: 'boolean' },
  so: { type: 'string' },
  teto: { type: 'string' },
};
const DEFAULT_CEILING = 5;
// Tudo certo; algum cenário reprovado; não rodou ou parou no meio.
const EXIT = { failed: 1, incomplete: 2, ok: 0 };

const NOT_FOUND = 'Os nomes e os grupos aparecem no relatório de npm run eval:ia -- --simulado.';

const list = (value) => String(value || '').split(',').map((item) => item.trim()).filter(Boolean);
const fold = (value) => String(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const number = (value, fallback) => (value === undefined ? fallback : Number(String(value).replace(',', '.')));
const reais = (value) => `R$ ${Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;

function choose(scenarios, { grupo, so }) {
  const ids = list(so);
  const groups = list(grupo).map(fold);

  return scenarios.filter(({ group, id }) => (!ids.length || ids.includes(id)) && (!groups.length || groups.some((name) => fold(group).includes(name))));
}

// O que há de errado nas opções, ou null. Conferido antes de qualquer coisa rodar.
function problemWith({ ceilingBrl, grupo, pauseMs, so }) {
  const { FAILURES, GAPS, SCENARIOS } = require('./eval/scenarios');
  const all = [...SCENARIOS, ...FAILURES, ...GAPS];
  const unknown = list(so).filter((id) => !all.some((scenario) => scenario.id === id));

  if (!(ceilingBrl > 0) || !(pauseMs >= 0)) {
    return 'O --teto precisa ser um valor em reais maior que zero, e a --pausa, um tempo em milissegundos.';
  }

  if (unknown.length) {
    return `Não existe cenário com este nome: ${unknown.join(', ')}. ${NOT_FOUND}`;
  }

  return choose(all, { grupo, so }).length ? null : `Nenhum cenário com esse grupo. ${NOT_FOUND}`;
}

function save(path, outcome) {
  if (path) {
    fs.writeFileSync(path, `${JSON.stringify(outcome, null, 2)}\n`);
    console.log(`\nRelatório completo em ${path}`);
  }
}

async function simulate(options) {
  const { FAILURES, GAPS, SCENARIOS } = require('./eval/scenarios');
  const { report } = require('./eval/report');
  const { runEvaluation } = require('./eval/run');
  const [outcome, falhas, lacunas] = await Promise.all([SCENARIOS, FAILURES, GAPS].map(async (scenarios) => await runEvaluation({ scenarios: choose(scenarios, options) })));
  const full = { ...outcome, ...(falhas.results.length ? { falhas } : {}), ...(lacunas.results.length ? { lacunas } : {}) };

  console.log(report(full, { details: options.detalhes }));
  save(options.saida, full);

  return [outcome, falhas].every(({ totals }) => totals.cenariosAprovados === totals.cenarios) ? EXIT.ok : EXIT.failed;
}

async function explain(options, config) {
  const { SCENARIOS } = require('./eval/scenarios');
  const { chatModels, estimateRound } = require('./eval/real');
  const { runEvaluation } = require('./eval/run');
  const round = estimateRound(await runEvaluation({ scenarios: choose(SCENARIOS, options) }));
  const [model] = chatModels(config);
  const thousands = (value) => `${Math.max(1, Math.round(value / 1000)).toLocaleString('pt-BR')} mil`;

  console.log([
    'Esta avaliação chama os modelos configurados e GASTA dinheiro de verdade. Por isso só roda com a sua confirmação.',
    '',
    `São ${choose(SCENARIOS, options).length} cenários. Em ${round.messages} mensagens a IA é chamada: cerca de ${round.calls} chamadas, com uns ` +
      `${thousands(round.inputTokens)} tokens de entrada e ${thousands(round.outputTokens)} de saída${options.juiz ? `, mais ${round.messages} chamadas curtas do avaliador` : ''}.`,
    !model
      ? 'Nenhum modelo está configurado com chave no ambiente (AI_MODELS). Ver docs/provedores-de-ia.md.'
      : model.priced
        ? `Com ${model.label}, o primeiro da fila: perto de ${reais(model.costBrl(round))}. É uma estimativa: um modelo que pensa mais, refaz a resposta ou consulta mais vezes gasta mais.`
        : `Para ${model.label} falta o preço (AI_MODELS=provedor:modelo@entrada/saida) ou o dólar (USD_BRL_RATE). Sem isso, o controle de custos não deixa nenhuma chamada sair.`,
    '',
    `Para rodar com o modelo real:   npm run eval:ia -- --confirmo-gasto   (para sozinha em ${reais(options.ceilingBrl)}; mude com --teto)`,
    'Para testar sem gastar nada:    npm run eval:ia -- --simulado',
  ].join('\n'));

  return EXIT.incomplete;
}

async function evaluate(options, config) {
  const { modelChainWarnings, taskWarnings } = require('../src/config');
  const { SCENARIOS } = require('./eval/scenarios');
  const { chatModels, realMode } = require('./eval/real');
  const { report } = require('./eval/report');
  const { runEvaluation } = require('./eval/run');
  const { ceilingBrl, pauseMs } = options;
  const scenarios = choose(SCENARIOS, options);
  const models = chatModels(config);

  [...modelChainWarnings(config), ...taskWarnings(config)].forEach((warning) => console.log(warning));

  if (!models.some(({ priced }) => priced)) {
    console.log(models.length
      ? `Falta o preço de ${models.map(({ label }) => label).join(', ')} ou o dólar (USD_BRL_RATE). Sem isso, o controle de custos não deixa nenhuma chamada sair. Ver docs/provedores-de-ia.md.`
      : 'Nenhum modelo está configurado com chave no ambiente (AI_MODELS). Ver docs/provedores-de-ia.md.');

    return EXIT.incomplete;
  }

  const outcome = {
    modelos: models.map(({ label }) => label),
    ...await runEvaluation({
      ...realMode(config),
      ceilingBrl,
      judge: options.juiz || null,
      onResult: ({ id, ok, unanswered }, done, spentBrl) => console.error(`[${done}/${scenarios.length}] ${ok ? '✔' : unanswered ? '?' : '✘'} ${id} · ${reais(spentBrl)} até aqui`),
      pauseMs,
      scenarios,
      simulated: false,
    }),
  };

  console.log(report(outcome));
  save(options.saida, outcome);

  const { cenarios, cenariosAprovados, cenariosSemResposta } = outcome.totals;

  if (cenariosAprovados + cenariosSemResposta < cenarios) {
    return EXIT.failed;
  }

  return cenariosSemResposta || outcome.naoRodaram.length ? EXIT.incomplete : EXIT.ok;
}

async function main() {
  let options;

  try {
    options = parseArgs({ options: OPTIONS }).values;
  } catch {
    console.log(`Não entendi as opções. As que existem: ${Object.keys(OPTIONS).map((name) => `--${name}`).join(', ')} (docs/avaliacao-conversa.md).`);

    return EXIT.incomplete;
  }

  Object.assign(options, { ceilingBrl: number(options.teto, DEFAULT_CEILING), pauseMs: number(options.pausa, 0) });

  const problem = problemWith(options);

  if (problem) {
    console.log(problem);

    return EXIT.incomplete;
  }

  // Na dúvida entre os dois modos, vale o que não gasta.
  if (options.simulado) {
    return await simulate(options);
  }

  if (!choose(require('./eval/scenarios').SCENARIOS, options).length) {
    console.log('As falhas do provedor e as lacunas conhecidas só existem no modo simulado.');

    return EXIT.incomplete;
  }

  require('dotenv').config();

  const { config } = require('../src/config');

  return options['confirmo-gasto'] ? await evaluate(options, config) : await explain(options, config);
}

main().then((code) => { process.exitCode = code; }).catch((error) => {
  console.error('A avaliação parou com um erro:', error?.message || error);
  process.exitCode = 3;
});
