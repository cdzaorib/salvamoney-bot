#!/usr/bin/env node
'use strict';

// Avaliação da conversa com IA.
//
//   npm run eval:ia -- --simulado          testa a própria avaliação, sem chamar provedor (custo zero)
//   npm run eval:ia -- --confirmo-gasto    roda com o modelo configurado em AI_MODELS (gasta de verdade)
//
// Opções: --juiz (um modelo dá nota de 1 a 5 a cada resposta; mais chamadas), --so id1,id2,
// --saida arquivo.json. O banco de dados usado é de mentira e fica só na memória: nada da produção
// é lido nem gravado. No modo real, o que sai para o provedor são as conversas fictícias dos cenários.
const fs = require('node:fs');

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);

async function main() {
  const simulated = has('--simulado');

  if (!simulated && !has('--confirmo-gasto')) {
    console.log([
      'Esta avaliação chama o provedor de IA configurado e GASTA de verdade.',
      'São 12 cenários, cerca de 30 chamadas (o dobro com --juiz), cada uma com uns 3.500 tokens de entrada e 300 de saída.',
      '',
      'Para rodar com o modelo real:   npm run eval:ia -- --confirmo-gasto',
      'Para testar sem gastar nada:    npm run eval:ia -- --simulado',
    ].join('\n'));
    process.exitCode = 2;

    return;
  }

  const { SCENARIOS } = require('./eval/scenarios');
  const { report, runEvaluation } = require('./eval/run');
  let gateway = null;
  let scenarios = SCENARIOS;

  if (!simulated) {
    const config = require('../src/config');
    const { createAiGateway } = require('../src/ai/ai-gateway');
    const { createDeepseekClient } = require('../src/ai/deepseek-client');
    const { createGroqClient } = require('../src/providers/groq');
    const { CONSENT } = require('../test/helpers/agent-harness');
    // A fila de modelos, as chaves e os preços vêm do ambiente; o resto é o mesmo dos testes.
    const real = {
      ai: { ...config.ai, agent: true, consentVersion: CONSENT, narrate: false, userLimits: { dailyCalls: 0, dailyTokens: 0, monthlyBrl: 0 } },
      anthropic: config.anthropic, deepseek: config.deepseek, gemini: config.gemini, groqApiKey: config.groqApiKey, ollama: config.ollama,
      openai: config.openai, openaiCompatible: config.openaiCompatible, pricing: config.pricing,
    };

    gateway = (parts) => createAiGateway({
      ...parts,
      config: { ...parts.config, ...real, ai: { ...parts.config.ai, ...real.ai } },
      deepseekClient: createDeepseekClient({ config }),
      groqClient: createGroqClient(config),
    });
    scenarios = SCENARIOS.map((scenario) => ({ ...scenario, config: real }));
    console.log(`Fila de modelos da conversa: ${config.ai.models.chat || '(padrão)'}\n`);
  }

  const only = valueOf('--so')?.split(',').map((id) => id.trim()).filter(Boolean) || null;
  const outcome = await runEvaluation({ gateway, judge: has('--juiz') && !simulated ? true : null, only, scenarios, simulated });

  console.log(report(outcome));

  if (valueOf('--saida')) {
    fs.writeFileSync(valueOf('--saida'), `${JSON.stringify(outcome, null, 2)}\n`);
    console.log(`\nRelatório completo em ${valueOf('--saida')}`);
  }

  if (!simulated && outcome.totals.chamadasAoModelo === 0) {
    console.log('\nNenhuma chamada chegou a um provedor. Confira AI_MODELS e a chave do provedor no ambiente (docs/provedores-de-ia.md).');
    process.exitCode = 2;

    return;
  }

  process.exitCode = outcome.totals.cenariosAprovados === outcome.totals.cenarios ? 0 : 1;
}

main().catch((error) => {
  console.error('A avaliação parou com um erro:', error?.message || error);
  process.exitCode = 3;
});
