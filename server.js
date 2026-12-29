'use strict';

const express = require('express');
require('dotenv').config();

const { createAiGateway } = require('./src/ai/ai-gateway');
const { createCircuitBreaker } = require('./src/ai/circuit-breaker');
const { createCostTracker } = require('./src/ai/cost-tracker');
const { createDeepseekClient } = require('./src/ai/deepseek-client');
const { createMeteredGroq } = require('./src/ai/metered-groq');
const { createBotService } = require('./src/bot-service');
const { createProactiveScheduler } = require('./src/bot/proactive-scheduler');
const { createWeeklyReportScheduler } = require('./src/bot/weekly-report-scheduler');
const { config, validateEnv } = require('./src/config');
const { createFirebaseDb, getFirebaseOps } = require('./src/firebase-db');
const { createMessageDedupe } = require('./src/message-dedupe');
const { registerPanelRoutes } = require('./src/panel/panel-routes');
const { createPanelAgents } = require('./src/panel/panel-agents');
const { runWithContext } = require('./src/ai/request-context');
const { aiConsentState } = require('./src/bot/consent-service');
const { createUserDataStore, sessionTag } = require('./src/bot/user-data');
const { createPool, createPostgresDb } = require('./src/postgres-db');
const { createGroqClient } = require('./src/providers/groq');
const { createSendMessage } = require('./src/providers/whatsapp');
const { createBraveClient } = require('./src/research/brave-client');
const { registerBankRoutes } = require('./src/bank-routes');
const { registerRoutes } = require('./src/routes');
const { createSafeLog } = require('./src/safe-log');
const { createSessionStore } = require('./src/session-store');
const { createWebhookParser } = require('./src/webhook-parser');

validateEnv();

const app = express();
app.use(express.json({ limit: config.jsonLimit }));

const pool = config.storageBackend === 'postgres' ? createPool(config.databaseUrl) : null;
const db = pool ? createPostgresDb(pool) : createFirebaseDb(config.firebase);
const firebaseOps = getFirebaseOps();
const safeLog = createSafeLog(config.logSensitiveData);
const sessionStore = createSessionStore(db);
const sendMessage = createSendMessage(config, safeLog);
const circuitBreaker = createCircuitBreaker({
  cooldownMs: config.ai.circuitCooldownMs,
  failureThreshold: config.ai.circuitFailureThreshold,
});
const costTracker = createCostTracker({
  config,
  db,
  firebaseOps,
  notificationSender: sendMessage,
});
const rawGroq = createGroqClient(config);
// Áudio e imagem passam pelo orçamento mensal e pelo circuit breaker.
const groq = createMeteredGroq({ circuitBreaker, costTracker, groq: rawGroq });
const aiGateway = config.features.conversationalAi
  ? createAiGateway({
    circuitBreaker,
    config,
    costTracker,
    deepseekClient: createDeepseekClient({ config }),
    groqClient: rawGroq,
  })
  : null;
const braveClient = config.features.investmentResearch ? createBraveClient({ config }) : null;
const botService = createBotService({
  aiGateway,
  braveClient,
  circuitBreaker,
  config,
  costTracker,
  db,
  groq,
  notificationSender: sendMessage,
  safeLog,
  sessionStore,
});
const messageDedupe = createMessageDedupe();
const webhookParser = createWebhookParser();
const weeklyReportScheduler = createWeeklyReportScheduler({
  db,
  enabled: config.weeklyReportSchedulerEnabled,
  firebaseOps,
  notificationSender: sendMessage,
  timeZone: config.timeZone,
  weeklyReportService: {
    gerarRelatorioSemanal: botService.gerarFechamentoSemanal,
  },
});
const proactiveScheduler = createProactiveScheduler({
  db,
  enabled: config.features.proactive && config.features.splits,
  firebaseOps,
  intervalMs: config.schedulers.proactiveIntervalMs,
  obligationService: botService.obligationService,
  quietHourStart: config.schedulers.quietHourStart,
  reminderHour: config.schedulers.reminderHour,
  timeZone: config.timeZone,
});

registerRoutes({
  app,
  botService,
  config,
  messageDedupe,
  safeLog,
  sendMessage,
  sessionStore,
  webhookParser,
});

if (config.features.webPanel) {
  const userData = createUserDataStore({ db, firebaseOps });
  const agents = createPanelAgents({
    // Use the existing AI gateway, budget and current consent, never a new API key.
    complete: aiGateway ? async (session, request) => {
      const tag = sessionTag(session);
      if (!tag || aiConsentState(await userData.readChild(tag, 'privacidade'), config.ai.consentVersion) !== 'aceito') {
        return { ok: false };
      }
      return await runWithContext({ tag, aiConsent: true, aiDisabled: false }, () => aiGateway.complete(request));
    } : undefined,
  });
  registerPanelRoutes({ app, panel: botService.panel, agents });
}

let bankTimer = null;

if (config.features.bankLink) {
  registerBankRoutes({ app, bankLink: botService.bankLink, scriptUrl: config.pluggy.connectScriptUrl });
}

// Conexões que o Pluggy não encerrou na hora em que a pessoa pediu.
function retryBankDeletes() {
  botService.bankLink.retryDeletes().catch(() => console.error('[banco] falha ao repetir o encerramento de conexões.'));
}

// ─── GRACEFUL SHUTDOWN ────────────────────────────────────
async function shutdown() {
  console.log('🛑 Encerrando...');
  weeklyReportScheduler.stop();
  proactiveScheduler.stop();
  clearInterval(bankTimer);
  await pool?.end();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// ─── START ────────────────────────────────────────────────
async function start() {
  await db.verifyImported?.();
  app.listen(config.port, () => {
  console.log(`🚀 SalvaMoney v5.5 · porta ${config.port} · provider: evolution`);
  console.log(`🌐 Site: ${config.siteUrl}`);

  if (config.groqApiKey) {
    console.log('✅ Groq AI ativado (texto + áudio + imagem)');
  } else {
    console.log('⚠️ Groq AI desativado (só parser simples)');
  }

  // Somente o estado das flags (sem valores de configuração ou segredos).
  console.log('🚩 Feature flags:', JSON.stringify(config.features));

  weeklyReportScheduler.start();
  proactiveScheduler.start();

  if (config.features.bankLink) {
    retryBankDeletes();
    bankTimer = setInterval(retryBankDeletes, 60 * 60 * 1000);
  }

  console.log(
    config.weeklyReportSchedulerEnabled
      ? '✅ Relatório semanal automático ativado para contas opt-in'
      : '⚠️ Scheduler de relatório semanal desativado por configuração'
  );
  });
}

start().catch(async () => {
  console.error('❌ Não foi possível iniciar o armazenamento. Verifique a conexão e a importação de dados.');
  await pool?.end();
  process.exitCode = 1;
});
