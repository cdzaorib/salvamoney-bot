'use strict';

const express = require('express');
require('dotenv').config();

const { createAiGateway } = require('./src/ai/ai-gateway');
const { createAiMetrics } = require('./src/ai/ai-metrics');
const { createCircuitBreaker } = require('./src/ai/circuit-breaker');
const { createCostTracker } = require('./src/ai/cost-tracker');
const { createDeepseekClient } = require('./src/ai/deepseek-client');
const { createMeteredGroq } = require('./src/ai/metered-groq');
const { createUsageLimits } = require('./src/ai/usage-limits');
const { DUPLICATE_MESSAGE_REPLY, UNFINISHED_MESSAGE_REPLY, createBotService } = require('./src/bot-service');
const { createProactiveScheduler } = require('./src/bot/proactive-scheduler');
const { createWeeklyReportScheduler } = require('./src/bot/weekly-report-scheduler');
const { config, validateEnv } = require('./src/config');
const { createFirebaseDb, getFirebaseOps } = require('./src/firebase-db');
const { createMessageDedupe } = require('./src/message-dedupe');
const { registerPanelRoutes } = require('./src/panel/panel-routes');
const { registerAdminRoutes } = require('./src/platform/admin-routes');
const { registerApiRoutes } = require('./src/platform/api-routes');
const { registerPublicRoutes } = require('./src/platform/public-routes');
const { createPool } = require('./src/postgres-db');
const { purgeBackups } = require('./src/db/deploy-backup');
const { createPostgresStore } = require('./src/db/postgres-store');
const { createGroqClient } = require('./src/providers/groq');
const { channelSummary } = require('./src/channels/cloud-check');
const { createWebhookJson, createWhatsAppChannel } = require('./src/channels/whatsapp');
const { createInboundHandler } = require('./src/channels/inbound');
const { createBraveClient } = require('./src/research/brave-client');
const { registerBankRoutes } = require('./src/bank-routes');
const { registerRoutes } = require('./src/routes');
const { createSafeLog } = require('./src/safe-log');
const { createSessionStore } = require('./src/session-store');
const { createWebhookParser } = require('./src/webhook-parser');

validateEnv();

const app = express();
// O endereço de quem chama só é usado para limitar tentativas na API do aplicativo.
app.set('trust proxy', config.http.trustProxyHops);
app.disable('x-powered-by');

// O webhook recebe áudio e foto dentro do JSON e precisa de um limite alto. As APIs (do aplicativo,
// do operador, a de leitura por outros programas e o servidor MCP) têm o próprio limite, bem menor.
const webhookJson = createWebhookJson({ limit: config.jsonLimit });
const OWN_BODY_LIMIT = ['/api/v1', '/api/admin', '/api/public', '/mcp'];
const hasOwnBodyLimit = (path) => OWN_BODY_LIMIT.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

app.use((req, res, next) => (hasOwnBodyLimit(req.path) ? next() : webhookJson(req, res, next)));

const pool = config.storageBackend === 'postgres' ? createPool(config.databaseUrl) : null;
// No PostgreSQL, o formato dos dados (linha única ou um documento por conta) é o que o próprio banco disser.
const db = pool ? createPostgresStore(pool) : createFirebaseDb(config.firebase);
const firebaseOps = getFirebaseOps();
const safeLog = createSafeLog(config.logSensitiveData);
const sessionStore = createSessionStore(db);
// O WhatsApp, pelo provedor de WHATSAPP_PROVIDER: a Evolution (padrão) ou a API oficial da Meta.
const whatsapp = createWhatsAppChannel({ config, db, firebaseOps, safeLog });
const sendMessage = whatsapp.sendMessage;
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
// Tempo, erros, qualidade e custo da IA, em contagens por dia. Nenhum conteúdo de ninguém.
const aiMetrics = createAiMetrics({ db, firebaseOps, timeZone: config.timeZone });
const rawGroq = createGroqClient(config);
// Áudio e imagem passam pelo orçamento mensal e pelo circuit breaker.
const groq = createMeteredGroq({ circuitBreaker, costTracker, groq: rawGroq, metrics: aiMetrics });
const aiGateway = config.features.conversationalAi
  ? createAiGateway({
    circuitBreaker,
    config,
    costTracker,
    deepseekClient: createDeepseekClient({ config }),
    groqClient: rawGroq,
    metrics: aiMetrics,
    // Teto de uso de IA por pessoa, além do teto mensal do sistema. Com os planos ligados, o teto
    // de cada conta é o do plano dela.
    usageLimits: createUsageLimits({ config, db, firebaseOps, limitsFor: async (tag) => await botService.platform.entitlements.aiLimitsFor(tag) }),
  })
  : null;
const braveClient = config.features.investmentResearch ? createBraveClient({ config }) : null;
const botService = createBotService({
  aiGateway,
  aiMetrics,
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
  notificationSender: (phone, message) => sendMessage(phone, message, { kind: 'relatorio' }),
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
  repeatService: botService.repeatService,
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

// Com a API oficial, as mensagens chegam por outro endereço, assinadas pela Meta.
whatsapp.registerWebhook({ app, handleInbound: createInboundHandler({ botService, messageDedupe, safeLog, sendMessage }) });

if (config.features.webPanel) {
  registerPanelRoutes({ app, panel: botService.panel });
}

if (config.features.appApi) {
  registerApiRoutes({ app, botService, config, duplicateReply: DUPLICATE_MESSAGE_REPLY, unfinishedReply: UNFINISHED_MESSAGE_REPLY });
}

// Leitura por outros programas, com chave de acesso criada pela pessoa no aplicativo.
if (config.features.publicApi) {
  registerPublicRoutes({ app, botService, config, version: require('./package.json').version });
  console.log(`🔑 API de leitura em /api/public/v1 e servidor MCP em /mcp ligados.${config.features.appApi ? '' : ' Atenção: sem FEATURE_APP_API ninguém consegue criar uma chave.'}`);
}

// Rotas do operador: contagens do sistema e troca de plano. Sem ADMIN_TOKEN, não existem.
if (registerAdminRoutes({ app, botService, costTracker, token: config.adminToken })) {
  console.log('🔐 Rotas do operador ligadas em /api/admin.');
}

let bankTimer = null;
let memoryTimer = null;
let trashTimer = null;
let backupTimer = null;
// As contagens ficam na memória e vão para o banco de dados uma vez por minuto.
const flushMetrics = () => Promise.all([botService.platform.metrics.flush(), aiMetrics.flush()]).catch(() => null);
const metricsTimer = setInterval(flushMetrics, 60 * 1000);

metricsTimer.unref();

// Avisos que não saíram na hora (o WhatsApp caiu, o servidor reiniciou, era madrugada). São respostas que alguém espera
// ou que a própria pessoa pediu: não dependem das mensagens proativas.
const noticesTimer = botService.platform.outbox && setInterval(() => {
  botService.platform.outbox.flush().catch(() => console.error('[avisos] falha ao repetir avisos.'));
}, 60 * 1000);

noticesTimer?.unref();

// Fatura vencendo e limite que o banco fez passar, uma vez por dia, para quem mandou *ativar avisos*.
const accountNoticesTimer = config.features.accountNotices && setInterval(() => {
  botService.accountNotices.runDue().catch(() => console.error('[avisos] falha ao conferir as contas.'));
}, config.schedulers.proactiveIntervalMs);

accountNoticesTimer?.unref?.();

if (config.features.bankLink) {
  registerBankRoutes({ app, bankLink: botService.bankLink, scriptUrl: config.pluggy.connectScriptUrl });
}

// Conexões que o Pluggy não encerrou na hora em que a pessoa pediu.
function retryBankDeletes() {
  botService.bankLink.retryDeletes().catch(() => console.error('[banco] falha ao repetir o encerramento de conexões.'));
}

// Conversas guardadas que passaram do prazo, também de quem não voltou a falar com o bot.
function purgeMemory() {
  botService.memory?.purgeExpired().catch(() => console.error('[memoria] falha ao apagar conversas vencidas.'));
}

// Gastos apagados há mais de 30 dias: depois disso, não dá mais para recuperar.
function purgeDeletedExpenses() {
  botService.platform.expenses.purgeDeleted().catch(() => console.error('[gastos] falha ao limpar os gastos apagados.'));
}

// As cópias de segurança de antes de cada versão guardam os dados de todo mundo: não ficam além do prazo.
function purgeDeployBackups() {
  purgeBackups(pool).catch(() => console.error('[banco] falha ao apagar as cópias de segurança vencidas.'));
}

// ─── GRACEFUL SHUTDOWN ────────────────────────────────────
async function shutdown() {
  console.log('🛑 Encerrando...');
  weeklyReportScheduler.stop();
  proactiveScheduler.stop();
  clearInterval(bankTimer);
  clearInterval(memoryTimer);
  clearInterval(trashTimer);
  clearInterval(backupTimer);
  clearInterval(metricsTimer);
  clearInterval(noticesTimer);
  clearInterval(accountNoticesTimer);
  await flushMetrics();
  await pool?.end();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// ─── START ────────────────────────────────────────────────
async function start() {
  await db.verifyImported?.();

  if (db.layout) {
    console.log(`🗄️ PostgreSQL no formato: ${await db.layout() === 'documents' ? 'documentos (uma linha por conta)' : 'linha única'}`);
  }

  app.listen(config.port, () => {
  console.log(`🚀 SalvaMoney v5.5 · porta ${config.port} · provider: ${whatsapp.name}`);
  console.log(`🌐 Site: ${config.siteUrl}`);
  channelSummary(whatsapp.name).forEach((line) => console.log(line));

  if (config.groqApiKey) {
    console.log('✅ Groq AI ativado (texto + áudio + imagem)');
  } else {
    console.log(config.ai.models.chat ? 'ℹ️ Groq sem chave: a conversa por texto usa os modelos de AI_MODELS.' : '⚠️ Groq AI desativado (só parser simples)');
  }

  // Somente o estado das flags (sem valores de configuração ou segredos).
  console.log('🚩 Feature flags:', JSON.stringify(config.features));

  weeklyReportScheduler.start();
  proactiveScheduler.start();

  if (config.features.bankLink) {
    retryBankDeletes();
    bankTimer = setInterval(retryBankDeletes, 60 * 60 * 1000);
  }

  if (botService.memory) {
    purgeMemory();
    memoryTimer = setInterval(purgeMemory, 24 * 60 * 60 * 1000);
  }

  purgeDeletedExpenses();
  trashTimer = setInterval(purgeDeletedExpenses, 24 * 60 * 60 * 1000);

  if (pool) {
    purgeDeployBackups();
    backupTimer = setInterval(purgeDeployBackups, 24 * 60 * 60 * 1000);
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
