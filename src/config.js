'use strict';

const { resolveBankProvider } = require('./bank/providers/select');
const { checkCloudConfig, describeInvalid } = require('./channels/cloud-check');
const { appWebUrl } = require('./platform/app-links');
const { DEFAULT_PLAN, resolvePlans } = require('./platform/plans');

const nodeEnv = process.env.NODE_ENV || 'production';
const MIN_ADMIN_TOKEN = 32;

const FEATURE_FLAG_ENV = {
  conversationalAi: 'FEATURE_CONVERSATIONAL_AI',
  personalities: 'FEATURE_PERSONALITIES',
  friends: 'FEATURE_FRIENDS',
  splits: 'FEATURE_SPLITS',
  cards: 'FEATURE_CARDS',
  advisor: 'FEATURE_FINANCIAL_ADVISOR',
  investmentResearch: 'FEATURE_INVESTMENT_RESEARCH',
  proactive: 'FEATURE_PROACTIVE_MESSAGES',
  // Meta alcançada, limite passado e fatura vencendo, no WhatsApp. Só para quem manda *ativar avisos*.
  accountNotices: 'FEATURE_ACCOUNT_NOTICES',
  sharedGoals: 'FEATURE_SHARED_GOALS',
  webPanel: 'FEATURE_WEB_PANEL',
  insights: 'FEATURE_SPENDING_INSIGHTS',
  education: 'FEATURE_FINANCIAL_EDUCATION',
  personalization: 'FEATURE_PERSONALIZATION',
  bankLink: 'FEATURE_BANK_SYNC',
  // A API do aplicativo e do navegador (/api/v1). Desligada, ninguém consegue parear um aparelho.
  appApi: 'FEATURE_APP_API',
  // A API de leitura para outros programas (/api/public/v1) e o servidor MCP (/mcp), com chaves de
  // acesso criadas pela pessoa. Desligada, as rotas não existem e ninguém cria chave.
  publicApi: 'FEATURE_PUBLIC_API',
};

// O que funciona sozinho já vem ligado: amigos, divisões, cartões e o que personaliza a conversa.
// O que depende de um serviço de fora (IA, pesquisa, painel, banco) ou manda mensagem por conta
// própria continua pedindo "true". Os avisos da conta já vêm ligados porque só saem para quem pediu.
const ON_BY_DEFAULT = new Set(['accountNotices', 'personalities', 'friends', 'splits', 'cards', 'advisor', 'sharedGoals', 'insights', 'education', 'personalization']);
const OFF_WORDS = new Set(['false', '0', 'off', 'no', 'nao', 'não', 'desligado', 'desligada']);

// Sem a variável, vale o padrão do recurso (em desenvolvimento, tudo ligado). Um recurso que já vem
// ligado só desliga com "false"; um que vem desligado só liga com "true".
function envFlag(name, env = process.env, currentNodeEnv = nodeEnv, onByDefault = false) {
  const raw = env[name];

  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return onByDefault || currentNodeEnv === 'development';
  }

  const value = String(raw).trim().toLowerCase();

  return onByDefault ? !OFF_WORDS.has(value) : value === 'true';
}

function envNumber(name, fallback, env = process.env) {
  const raw = env[name];

  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }

  const value = Number(String(raw).replace(',', '.'));

  return Number.isFinite(value) ? value : fallback;
}

// Tarifas não têm valor padrão: sem configuração explícita o custo é desconhecido.
function envOptionalNumber(name, env = process.env) {
  const value = envNumber(name, null, env);

  return value !== null && value >= 0 ? value : null;
}

function resolveFeatureFlags(env = process.env, currentNodeEnv = nodeEnv) {
  return Object.fromEntries(
    Object.entries(FEATURE_FLAG_ENV).map(([key, envName]) => [key, envFlag(envName, env, currentNodeEnv, ON_BY_DEFAULT.has(key))])
  );
}

// Modelos que a Groq desligou (https://console.groq.com/docs/deprecations). Quem ainda tem o nome
// antigo nas variáveis usa o substituto, com um aviso no log.
const RETIRED_GROQ_MODELS = {
  'llama-3.1-8b-instant': 'openai/gpt-oss-20b',
  'meta-llama/llama-4-scout-17b-16e-instruct': 'qwen/qwen3.8-27b',
};
const GROQ_MODEL_ENV = ['GROQ_MODEL', 'GROQ_TEXT_MODEL', 'GROQ_FALLBACK_MODEL', 'GROQ_VISION_MODEL'];

function resolveGroqModel(name, fallback, env = process.env) {
  const chosen = String(env[name] || '').trim() || fallback;

  return RETIRED_GROQ_MODELS[chosen] || chosen;
}

function retiredModelWarnings(env = process.env) {
  return GROQ_MODEL_ENV
    .filter((name) => RETIRED_GROQ_MODELS[String(env[name] || '').trim()])
    .map((name) => `⚠️ ${name} tem um modelo que a Groq desligou. Usando ${resolveGroqModel(name, '', env)}.`);
}

// Quem conversa com a pessoa: Qwen na Groq, a não ser que a DeepSeek seja pedida pelo nome.
function resolveTextProvider(env = process.env) {
  return String(env.AI_TEXT_PROVIDER || '').trim().toLowerCase() === 'deepseek' ? 'deepseek' : 'groq';
}

// O agente (a IA que conversa e chama ferramentas) vem ligado. AI_AGENT=false volta ao classificador antigo.
function agentEnabled(env = process.env) {
  return String(env.AI_AGENT || '').trim().toLowerCase() !== 'false';
}

// Quem recebe dados quando a pessoa conversa com a IA: os provedores das filas de modelos e a Groq,
// que lê áudio e imagem. A lista entra no aviso de privacidade e na versão do consentimento.
function consentProviders(env = process.env) {
  const { parseChain } = require('./ai/model-chain');
  const chosen = ['AI_MODELS', 'AI_MODELS_FAST', 'AI_MODELS_SMART'].flatMap((name) => parseChain(env[name]).entries.map(({ provider }) => provider));
  const usual = env.OLLAMA_BASE_URL?.trim() ? ['ollama'] : [...(resolveTextProvider(env) === 'deepseek' ? ['deepseek'] : []), 'groq'];

  return [...new Set([...(String(env.AI_MODELS || '').trim() ? [] : usual), ...chosen, ...(String(env.GROQ_API_KEY || '').trim() ? ['groq'] : [])])].sort();
}

// Cada versão corresponde a um aviso de privacidade diferente: mudou o que é enviado ou quem recebe,
// pede novo aceite.
function defaultConsentVersion(env = process.env) {
  if (agentEnabled(env)) return `2026-12-agente-v1:${consentProviders(env).join('+')}`;

  if (env.OLLAMA_BASE_URL?.trim()) return '2026-12-ollama-v1';

  return resolveTextProvider(env) === 'deepseek' ? '2026-09-v1' : '2026-12-groq-v1';
}

// O Railway informa sozinho o endereço público do serviço, sem o "https://".
function resolvePanelUrl(env = process.env) {
  const railway = String(env.RAILWAY_PUBLIC_DOMAIN || '').trim();

  return (String(env.PANEL_URL || '').trim() || (railway && `https://${railway}`)).replace(/\/+$/, '');
}

// O provedor de WhatsApp. Só "cloud" troca o canal; qualquer outro valor (ou nenhum) é a Evolution,
// para que uma variável antiga com outro nome não impeça o bot de subir.
function resolveWhatsAppProvider(env = process.env) {
  return String(env.WHATSAPP_PROVIDER || '').trim().toLowerCase() === 'cloud' ? 'cloud' : 'evolution';
}

const config = {
  nodeEnv,
  jsonLimit: process.env.JSON_LIMIT || '25mb',
  siteUrl: process.env.SITE_URL || 'https://cdzaorib.github.io/Salvamoney-site/',
  webhookToken: String(process.env.WEBHOOK_TOKEN || ''),
  dashboardToken: String(process.env.DASHBOARD_TOKEN || ''),
  panelUrl: resolvePanelUrl(),
  // O painel web publicado, para onde o bot manda a pessoa. Vazio ou inválido: o bot não fala dele.
  appWebUrl: appWebUrl(process.env.APP_WEB_URL),
  // O número de WhatsApp do próprio bot, só com dígitos. Vazio: o bot aprende com a primeira mensagem recebida.
  botPhone: String(process.env.BOT_WHATSAPP_NUMBER || '').replace(/\D/g, ''),
  logSensitiveData: process.env.LOG_SENSITIVE_DATA === 'true',
  groqApiKey: process.env.GROQ_API_KEY,
  groqChatUrl: 'https://api.groq.com/openai/v1/chat/completions',
  groqAudioUrl: 'https://api.groq.com/openai/v1/audio/transcriptions',
  groqModel: resolveGroqModel('GROQ_MODEL', 'openai/gpt-oss-20b'),
  groqTextModel: resolveGroqModel('GROQ_TEXT_MODEL', 'qwen/qwen3.8-27b'),
  // Tempo de uma chamada de texto. Sem a variável, vale o tempo de cada tarefa (src/ai/tasks.js); com ela,
  // o valor vale para todas as tarefas desse provedor. O mesmo para os outros provedores, abaixo.
  groqTextTimeoutMs: envNumber('GROQ_TEXT_TIMEOUT_MS', null),
  groqVisionModel: resolveGroqModel('GROQ_VISION_MODEL', 'qwen/qwen3.8-27b'),
  groqAudioModel: process.env.GROQ_AUDIO_MODEL || 'whisper-large-v3-turbo',
  groqFallbackModel: resolveGroqModel('GROQ_FALLBACK_MODEL', 'openai/gpt-oss-20b'),
  groqFallbackTimeoutMs: envNumber('GROQ_FALLBACK_TIMEOUT_MS', null),
  groqMaxRetries: envNumber('GROQ_MAX_RETRIES', 1),
  // Download + transcrição/leitura cabem na meta de 20 segundos para áudio e imagem.
  groqAudioTimeoutMs: envNumber('GROQ_AUDIO_TIMEOUT_MS', 14000),
  groqVisionTimeoutMs: envNumber('GROQ_VISION_TIMEOUT_MS', 14000),
  mediaDownloadTimeoutMs: envNumber('MEDIA_DOWNLOAD_TIMEOUT_MS', 5000),
  aiLegacyTimeoutMs: envNumber('AI_LEGACY_TIMEOUT_MS', 3000),
  evolutionApiUrl: process.env.EVOLUTION_API_URL,
  evolutionApiKey: process.env.EVOLUTION_API_KEY,
  evolutionInstance: process.env.EVOLUTION_INSTANCE || 'salvamoney',
  whatsapp: {
    provider: resolveWhatsAppProvider(),
    // API oficial do WhatsApp (Cloud API). Tudo vem do painel do app na Meta. Ver docs/canais-whatsapp.md.
    cloud: {
      accessToken: String(process.env.WHATSAPP_CLOUD_ACCESS_TOKEN || '').trim(),
      // A versão da Graph API mostrada no painel do app, como "v23.0". Sem padrão: não se adivinha.
      apiVersion: String(process.env.WHATSAPP_CLOUD_API_VERSION || '').trim(),
      appSecret: String(process.env.WHATSAPP_CLOUD_APP_SECRET || '').trim(),
      // Mostra à pessoa que a mensagem dela foi lida (os dois risquinhos azuis).
      markRead: process.env.WHATSAPP_CLOUD_MARK_READ === 'true',
      phoneNumberId: String(process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID || '').trim(),
      // Os modelos aprovados pela Meta, em JSON. Ver src/channels/cloud-templates.js.
      templates: String(process.env.WHATSAPP_CLOUD_TEMPLATES || '').trim(),
      verifyToken: String(process.env.WHATSAPP_CLOUD_VERIFY_TOKEN || '').trim(),
    },
  },
  timeZone: process.env.TZ || 'America/Sao_Paulo',
  monthIndexMode: process.env.MONTH_INDEX_MODE === 'one' ? 'one' : 'zero',
  weeklyReportSchedulerEnabled: process.env.WEEKLY_REPORT_SCHEDULER_ENABLED !== 'false',
  requireRouteTokens: !['development', 'test'].includes(nodeEnv),
  port: process.env.PORT || 3000,
  storageBackend: String(process.env.STORAGE_BACKEND || 'firebase').trim(),
  databaseUrl: String(process.env.DATABASE_URL || '').trim(),
  features: resolveFeatureFlags(),
  http: {
    // Sites que podem chamar a API a partir do navegador, separados por vírgula (endereço completo, sem barra no fim).
    // O aplicativo de celular não precisa estar aqui.
    allowedOrigins: String(process.env.API_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim().replace(/\/+$/, '')).filter(Boolean),
    // Quantos servidores intermediários ficam na frente (no Railway, um). É de onde sai o endereço de quem chama,
    // usado só para limitar tentativas. Errar para mais deixaria quem chama forjar o próprio endereço.
    trustProxyHops: envNumber('TRUST_PROXY_HOPS', process.env.RAILWAY_PUBLIC_DOMAIN ? 1 : 0),
  },
  // Conexão do banco pelo link do WhatsApp: uma aplicação do Pluggy para todas as pessoas.
  // Qual provedor de dados bancários atende às novas conexões: pluggy (padrão) ou simulado (só fora de produção).
  bank: { provider: String(process.env.BANK_PROVIDER || '').trim().toLowerCase() || 'pluggy' },
  // Planos (hipóteses de produto, sem cobrança). Só valem com PLANS_ENABLED=true, em qualquer
  // ambiente: ligar os planos RESTRINGE o uso, então nunca acontece por padrão.
  plans: {
    defaultPlan: String(process.env.PLANS_DEFAULT || '').trim().toLowerCase() || DEFAULT_PLAN,
    enabled: String(process.env.PLANS_ENABLED || '').trim().toLowerCase() === 'true',
    json: String(process.env.PLANS_JSON || ''),
  },
  // Senha das rotas do operador (/api/admin). Vazia, as rotas não existem.
  adminToken: String(process.env.ADMIN_TOKEN || '').trim(),
  pluggy: {
    clientId: String(process.env.PLUGGY_CLIENT_ID || '').trim(),
    clientSecret: String(process.env.PLUGGY_CLIENT_SECRET || '').trim(),
    connectScriptUrl: process.env.PLUGGY_CONNECT_SCRIPT_URL || 'https://cdn.pluggy.ai/pluggy-connect/latest/pluggy-connect.js',
    includeSandbox: process.env.PLUGGY_INCLUDE_SANDBOX === 'true',
  },
  ollama: {
    apiKey: String(process.env.OLLAMA_API_KEY || ''),
    baseUrl: String(process.env.OLLAMA_BASE_URL || '').trim(),
    model: String(process.env.OLLAMA_MODEL || 'qwen3.5:9b').trim(),
    timeoutMs: envNumber('OLLAMA_TIMEOUT_MS', 10000),
  },
  deepseek: {
    apiKey: String(process.env.DEEPSEEK_API_KEY || ''),
    baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
    model: process.env.DEEPSEEK_MODEL || 'deepseek-flash',
    timeoutMs: envNumber('DEEPSEEK_TIMEOUT_MS', null),
    maxTokens: envNumber('DEEPSEEK_MAX_TOKENS', 600),
  },
  // Outros provedores de IA. Só são usados quando aparecem em AI_MODELS (ver docs/provedores-de-ia.md).
  openai: {
    apiKey: String(process.env.OPENAI_API_KEY || ''),
    baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    sendTemperature: process.env.OPENAI_SEND_TEMPERATURE === 'true',
    timeoutMs: envNumber('OPENAI_TIMEOUT_MS', null),
  },
  gemini: {
    apiKey: String(process.env.GEMINI_API_KEY || ''),
    baseUrl: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai',
    timeoutMs: envNumber('GEMINI_TIMEOUT_MS', null),
  },
  anthropic: {
    apiKey: String(process.env.ANTHROPIC_API_KEY || ''),
    effort: String(process.env.ANTHROPIC_EFFORT || '').trim().toLowerCase(),
    maxTokens: envNumber('ANTHROPIC_MAX_TOKENS', 4096),
    refusalFallback: process.env.ANTHROPIC_REFUSAL_FALLBACK !== 'false',
    timeoutMs: envNumber('ANTHROPIC_TIMEOUT_MS', null),
  },
  // Qualquer outro serviço que fale a API de "chat completions" (um servidor próprio, por exemplo).
  compat: {
    apiKey: String(process.env.AI_COMPAT_API_KEY || ''),
    baseUrl: String(process.env.AI_COMPAT_BASE_URL || '').trim(),
    timeoutMs: envNumber('AI_COMPAT_TIMEOUT_MS', null),
  },
  brave: {
    apiKey: String(process.env.BRAVE_API_KEY || ''),
    url: process.env.BRAVE_SEARCH_URL || 'https://api.search.brave.com/res/v1/web/search',
    timeoutMs: envNumber('BRAVE_TIMEOUT_MS', 5000),
    country: process.env.RESEARCH_COUNTRY || 'BR',
    searchLang: process.env.RESEARCH_SEARCH_LANG || 'pt-br',
    resultsPerQuery: envNumber('RESEARCH_RESULTS_PER_QUERY', 8),
  },
  ai: {
    textProvider: resolveTextProvider(),
    textDeadlineMs: envNumber('AI_TEXT_DEADLINE_MS', 3000),
    researchDeadlineMs: envNumber('AI_RESEARCH_DEADLINE_MS', 12000),
    maxRetries: envNumber('AI_MAX_RETRIES', 1),
    circuitFailureThreshold: envNumber('AI_CIRCUIT_FAILURE_THRESHOLD', 3),
    circuitCooldownMs: envNumber('AI_CIRCUIT_COOLDOWN_MS', 60000),
    contextMaxMessages: envNumber('AI_CONTEXT_MAX_MESSAGES', 6),
    contextTtlMs: envNumber('AI_CONTEXT_TTL_MS', 24 * 60 * 60 * 1000),
    consentVersion: process.env.AI_CONSENT_VERSION || defaultConsentVersion(),
    consentProviders: consentProviders(),
    // A IA que conversa: lê a mensagem, chama as ferramentas do bot e escreve a resposta.
    agent: agentEnabled(),
    // Respostas curtas do motor de regras passam pelo modelo rápido antes de ir para a pessoa.
    narrate: String(process.env.AI_NARRATE || '').trim().toLowerCase() !== 'false',
    // Tempo máximo de cada chamada ao modelo e da resposta inteira (várias chamadas e ferramentas).
    chatDeadlineMs: envNumber('AI_CHAT_DEADLINE_MS', 15000),
    agentDeadlineMs: envNumber('AI_AGENT_DEADLINE_MS', 45000),
    // Conversa guardada por pessoa: quantas mensagens e por quantos dias.
    memory: {
      maxMessages: envNumber('AI_MEMORY_MAX_MESSAGES', 24),
      retentionDays: envNumber('AI_MEMORY_RETENTION_DAYS', 30),
    },
    // Fila de modelos por papel, na ordem de tentativa: "provedor:modelo@entrada/saida, ...".
    // Vazio: vale a fila de sempre (Groq ou DeepSeek, depois a reserva da Groq; ou só o Ollama).
    models: {
      chat: String(process.env.AI_MODELS || '').trim(),
      fast: String(process.env.AI_MODELS_FAST || '').trim(),
      smart: String(process.env.AI_MODELS_SMART || '').trim(),
    },
    // Troca o papel, o limite de saída ou o tempo de uma tarefa: "tarefa:valor, tarefa:valor" (src/ai/tasks.js).
    tasks: {
      maxTokens: String(process.env.AI_TASK_MAX_TOKENS || '').trim(),
      roles: String(process.env.AI_TASK_ROLES || '').trim(),
      timeoutMs: String(process.env.AI_TASK_TIMEOUT_MS || '').trim(),
    },
    // Explicações de termos que servem para qualquer pessoa, guardadas na memória do servidor (0 em
    // qualquer um dos dois desliga). Nada com dado de alguém entra aqui (src/ai/answer-cache.js).
    cache: {
      maxEntries: envNumber('AI_CACHE_MAX_ENTRIES', 200),
      ttlMs: envNumber('AI_CACHE_TTL_MS', 24 * 60 * 60 * 1000),
    },
    // Teto de uso por pessoa (0 desliga aquele teto). O teto do sistema inteiro é AI_MONTHLY_BUDGET_BRL.
    userLimits: {
      dailyCalls: envNumber('AI_USER_DAILY_CALLS', 300),
      dailyTokens: envNumber('AI_USER_DAILY_TOKENS', 400000),
      monthlyBrl: envNumber('AI_USER_MONTHLY_BRL', 6),
    },
  },
  budget: {
    monthlyBrl: envNumber('AI_MONTHLY_BUDGET_BRL', 60),
    textBrl: envNumber('AI_BUDGET_TEXT_BRL', 35),
    deepseekBrl: envNumber('AI_BUDGET_DEEPSEEK_BRL', 35),
    searchBrl: envNumber('AI_BUDGET_SEARCH_BRL', 10),
    reserveBrl: envNumber('AI_BUDGET_RESERVE_BRL', 15),
    alertPercent: envNumber('AI_BUDGET_ALERT_PERCENT', 80),
    adminPhone: String(process.env.ADMIN_PHONE || '').replace(/\D/g, ''),
  },
  pricing: {
    usdBrlRate: envOptionalNumber('USD_BRL_RATE'),
    deepseekCachedInputUsdPerMTok: envOptionalNumber('DEEPSEEK_PRICE_CACHED_INPUT_USD_PER_MTOK'),
    deepseekInputUsdPerMTok: envOptionalNumber('DEEPSEEK_PRICE_INPUT_USD_PER_MTOK'),
    deepseekOutputUsdPerMTok: envOptionalNumber('DEEPSEEK_PRICE_OUTPUT_USD_PER_MTOK'),
    groqTextInputUsdPerMTok: envOptionalNumber('GROQ_TEXT_PRICE_INPUT_USD_PER_MTOK'),
    groqTextOutputUsdPerMTok: envOptionalNumber('GROQ_TEXT_PRICE_OUTPUT_USD_PER_MTOK'),
    groqFallbackInputUsdPerMTok: envOptionalNumber('GROQ_FALLBACK_PRICE_INPUT_USD_PER_MTOK'),
    groqFallbackOutputUsdPerMTok: envOptionalNumber('GROQ_FALLBACK_PRICE_OUTPUT_USD_PER_MTOK'),
    groqLegacyInputUsdPerMTok: envOptionalNumber('GROQ_LEGACY_PRICE_INPUT_USD_PER_MTOK'),
    groqLegacyOutputUsdPerMTok: envOptionalNumber('GROQ_LEGACY_PRICE_OUTPUT_USD_PER_MTOK'),
    groqAudioUsdPerHour: envOptionalNumber('GROQ_AUDIO_PRICE_USD_PER_HOUR'),
    groqVisionUsdPerRequest: envOptionalNumber('GROQ_VISION_PRICE_USD_PER_REQUEST'),
    braveUsdPer1000Requests: envOptionalNumber('BRAVE_PRICE_USD_PER_1000_REQUESTS'),
  },
  schedulers: {
    proactiveIntervalMs: envNumber('PROACTIVE_SCHEDULER_INTERVAL_MS', 15 * 60 * 1000),
    reminderHour: envNumber('PROACTIVE_REMINDER_HOUR', 9),
    quietHourStart: envNumber('PROACTIVE_QUIET_HOUR_START', 21),
  },
  firebase: {
    databaseURL: process.env.FIREBASE_DB_URL,
    projectId: process.env.FIREBASE_PROJECT_ID,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    privateKey: process.env.FIREBASE_PRIVATE_KEY,
    serviceAccountBase64: process.env.FIREBASE_SERVICE_ACCOUNT_BASE64,
    serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
  },
};

// O que impede de subir com planos ou senha de operador mal configurados. Devolve o texto do erro ou ''.
function planSettingsProblem({ adminToken, plans }) {
  const catalog = resolvePlans(plans.json);

  if (catalog.error) {
    return catalog.error;
  }

  if (!catalog.plans[plans.defaultPlan]) {
    return `PLANS_DEFAULT deve ser um destes: ${Object.keys(catalog.plans).join(', ')}.`;
  }

  // Uma senha curta nas rotas do operador é pior do que rota nenhuma.
  if (adminToken && adminToken.length < MIN_ADMIN_TOKEN) {
    return `ADMIN_TOKEN deve ter pelo menos ${MIN_ADMIN_TOKEN} caracteres. Sem a variável, as rotas do operador ficam desligadas.`;
  }

  return '';
}

function validateEnv() {
  const isCloud = config.whatsapp.provider === 'cloud';
  const cloudCheck = checkCloudConfig();
  const requiredEnv = isCloud ? [] : ['EVOLUTION_API_URL', 'EVOLUTION_API_KEY', 'EVOLUTION_INSTANCE'];

  const provider = String(process.env.WHATSAPP_PROVIDER || '').trim().toLowerCase();

  if (provider && !['cloud', 'evolution'].includes(provider)) {
    console.warn('⚠️ WHATSAPP_PROVIDER tem um valor desconhecido. O bot segue com a Evolution. Valores aceitos: evolution, cloud.');
  }

  if (!['firebase', 'postgres'].includes(config.storageBackend)) {
    console.error('❌ STORAGE_BACKEND deve ser firebase ou postgres.');
    process.exit(1);
  }
  requiredEnv.push(config.storageBackend === 'postgres' ? 'DATABASE_URL' : 'FIREBASE_DB_URL');

  const missingEnv = [...(isCloud ? cloudCheck.missing : []), ...requiredEnv.filter((key) => !process.env[key])];

  if (missingEnv.length) {
    console.error(`❌ Variáveis ausentes: ${missingEnv.join(', ')}`);
    process.exit(1);
  }

  const bankProvider = resolveBankProvider(config.bank.provider, { nodeEnv: config.nodeEnv });

  if (bankProvider.error) {
    console.error(`❌ ${bankProvider.error}`);
    process.exit(1);
  }

  const planProblem = planSettingsProblem(config);

  if (planProblem) {
    console.error(`❌ ${planProblem}`);
    process.exit(1);
  }

  if (isCloud && cloudCheck.invalid.length) {
    console.error(`❌ ${cloudCheck.invalid.map(describeInvalid).join('; ')}.`);
    process.exit(1);
  }

  const hasServiceAccount =
    Boolean(config.firebase.serviceAccountBase64) ||
    Boolean(config.firebase.serviceAccountJson) ||
    Boolean(process.env.GOOGLE_APPLICATION_CREDENTIALS) ||
    Boolean(config.firebase.projectId && config.firebase.clientEmail && config.firebase.privateKey);

  if (config.storageBackend === 'firebase' && !hasServiceAccount) {
    console.error(
      '❌ Configure credenciais do Firebase Admin: FIREBASE_SERVICE_ACCOUNT_BASE64, ' +
      'FIREBASE_SERVICE_ACCOUNT_JSON, GOOGLE_APPLICATION_CREDENTIALS ou ' +
      'FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY.'
    );
    process.exit(1);
  }

  if (!config.groqApiKey) {
    console.warn('⚠️ GROQ_API_KEY ausente. Áudio e imagem do WhatsApp ficam indisponíveis.');
  }

  if (!config.webhookToken && !isCloud) {
    console.warn(
      config.requireRouteTokens
        ? '⚠️ WEBHOOK_TOKEN ausente. O webhook recusará chamadas enquanto o token não for configurado.'
        : '⚠️ WEBHOOK_TOKEN ausente. Webhook aberto somente fora de production.'
    );
  }

  if (!config.dashboardToken) {
    console.warn(
      config.requireRouteTokens
        ? '⚠️ DASHBOARD_TOKEN ausente. A API do dashboard recusará chamadas enquanto o token não for configurado.'
        : '⚠️ DASHBOARD_TOKEN ausente. Dashboard aberto somente fora de production.'
    );
  }

  for (const warning of [...retiredModelWarnings(), ...featureWarnings(config)]) {
    console.warn(warning);
  }
}

// Avisos de configuração sem valores secretos: apenas nomes de variáveis.
function featureWarnings(currentConfig = config, env = process.env) {
  const warnings = [];
  const { ai = {}, features = {}, deepseek = {}, brave = {}, ollama = {}, pluggy = {}, pricing = {} } = currentConfig;
  // Com AI_MODELS preenchida, quem responde é a fila de modelos: a Groq e a DeepSeek só entram se
  // estiverem nela, e os avisos sobre a fila ficam em modelChainWarnings.
  const chainChosen = Boolean(String(ai.models?.chat || '').trim());
  const chatsOnGroq = Boolean(features.conversationalAi && !ollama.baseUrl && !chainChosen && ai.textProvider === 'groq');
  const chatsOnDeepseek = Boolean(features.conversationalAi && !ollama.baseUrl && !chainChosen && !chatsOnGroq);

  if (ollama.baseUrl && !features.conversationalAi) {
    warnings.push('⚠️ Configure FEATURE_CONVERSATIONAL_AI=true para ativar o Ollama.');
  }

  if (features.webPanel && !currentConfig.panelUrl) {
    warnings.push('⚠️ FEATURE_WEB_PANEL ativa sem PANEL_URL. O bot não consegue enviar o link do painel.');
  }

  if (String(env.APP_WEB_URL || '').trim() && !currentConfig.appWebUrl) {
    warnings.push('⚠️ APP_WEB_URL não é um endereço https completo. O bot não vai mandar o link do painel web.');
  }

  if (currentConfig.appWebUrl && !features.appApi) {
    warnings.push('⚠️ APP_WEB_URL configurada sem FEATURE_APP_API=true. O painel web abre, mas ninguém consegue entrar.');
  }

  if (currentConfig.appWebUrl && features.appApi && !(currentConfig.http?.allowedOrigins || []).includes(new URL(currentConfig.appWebUrl).origin)) {
    warnings.push('⚠️ O endereço de APP_WEB_URL não está em API_ALLOWED_ORIGINS. O navegador vai bloquear o painel web.');
  }

  if (features.bankLink && !(pluggy.clientId && pluggy.clientSecret)) {
    warnings.push('⚠️ FEATURE_BANK_SYNC ativa sem PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET. Ninguém consegue conectar o banco pelo link.');
  }

  if (features.bankLink && !currentConfig.panelUrl) {
    warnings.push('⚠️ FEATURE_BANK_SYNC ativa sem PANEL_URL. O bot não consegue enviar o link para conectar o banco.');
  }

  if (chatsOnGroq && !currentConfig.groqApiKey) {
    warnings.push('⚠️ FEATURE_CONVERSATIONAL_AI ativa sem GROQ_API_KEY. A IA conversacional usará somente regras locais.');
  }

  if (chatsOnDeepseek && !deepseek.apiKey) {
    warnings.push('⚠️ FEATURE_CONVERSATIONAL_AI ativa sem DEEPSEEK_API_KEY. A IA conversacional usará somente regras locais.');
  }

  if (chatsOnDeepseek && (
    pricing.deepseekInputUsdPerMTok === null ||
    pricing.deepseekOutputUsdPerMTok === null ||
    pricing.usdBrlRate === null
  )) {
    warnings.push('⚠️ Tarifas da DeepSeek ou USD_BRL_RATE não configuradas. Chamadas à DeepSeek ficam bloqueadas até configurar.');
  }

  if (features.investmentResearch && !brave.apiKey) {
    warnings.push('⚠️ FEATURE_INVESTMENT_RESEARCH ativa sem BRAVE_API_KEY. Pesquisas usarão somente conhecimento interno com aviso.');
  }

  if (features.investmentResearch && (pricing.braveUsdPer1000Requests === null || pricing.usdBrlRate === null)) {
    warnings.push('⚠️ Tarifa da Brave ou USD_BRL_RATE não configurada. Pesquisas ao vivo ficam bloqueadas até configurar.');
  }

  const groqPrices = [
    ...(chatsOnGroq ? ['groqTextInputUsdPerMTok', 'groqTextOutputUsdPerMTok'] : []),
    'groqLegacyInputUsdPerMTok',
    'groqLegacyOutputUsdPerMTok',
    'groqFallbackInputUsdPerMTok',
    'groqFallbackOutputUsdPerMTok',
    'groqAudioUsdPerHour',
    'groqVisionUsdPerRequest',
  ];

  if (currentConfig.groqApiKey && (pricing.usdBrlRate === null || groqPrices.some((key) => pricing[key] === null || pricing[key] === undefined))) {
    warnings.push('⚠️ Tarifas da Groq incompletas. Chamadas sem tarifa (texto, áudio ou imagem) ficam bloqueadas pelo controle de custos.');
  }

  if (features.splits && !features.friends) {
    warnings.push('⚠️ FEATURE_SPLITS depende de FEATURE_FRIENDS para usar apelidos.');
  }

  warnings.push(...modelChainWarnings(currentConfig), ...taskWarnings(currentConfig));

  return warnings;
}

// A chave de cada provedor que pode aparecer em AI_MODELS (o Ollama e o servidor próprio usam endereço).
const PROVIDER_KEY_ENV = {
  anthropic: ['ANTHROPIC_API_KEY', (c) => c.anthropic?.apiKey],
  compat: ['AI_COMPAT_BASE_URL', (c) => c.compat?.baseUrl],
  deepseek: ['DEEPSEEK_API_KEY', (c) => c.deepseek?.apiKey],
  gemini: ['GEMINI_API_KEY', (c) => c.gemini?.apiKey],
  groq: ['GROQ_API_KEY', (c) => c.groqApiKey],
  ollama: ['OLLAMA_BASE_URL', (c) => c.ollama?.baseUrl],
  openai: ['OPENAI_API_KEY', (c) => c.openai?.apiKey],
};
const MODEL_CHAIN_ENV = { chat: 'AI_MODELS', fast: 'AI_MODELS_FAST', smart: 'AI_MODELS_SMART' };

// Acima deste custo (em dólares, a cada mil respostas curtas) um modelo já não é barato para tarefa simples.
const CHEAP_USD_PER_THOUSAND = 1;

// Sem AI_MODELS_FAST, as tarefas simples usam o que houver de mais barato em AI_MODELS. Se nem esse é
// barato, quem opera o bot fica sabendo na hora de subir, e não na fatura.
function expensiveSimpleTasks(currentConfig) {
  const { cheapModels, parseChain, simpleReplyCost } = require('./ai/model-chain');
  const models = currentConfig.ai?.models || {};
  const usable = parseChain(models.chat).entries.filter(({ provider }) => PROVIDER_KEY_ENV[provider][1](currentConfig));

  if (parseChain(models.fast).entries.length || !usable.length) {
    return [];
  }

  const [cheapest] = cheapModels(usable, currentConfig);
  const cost = simpleReplyCost(cheapest, currentConfig);

  return Number.isFinite(cost) && cost > CHEAP_USD_PER_THOUSAND
    ? [`⚠️ AI_MODELS_FAST vazia: as tarefas simples usam ${cheapest.provider}:${cheapest.model}, o mais barato de AI_MODELS, a cerca de US$ ${cost.toFixed(2).replace('.', ',')} por mil respostas curtas. Um modelo barato em AI_MODELS_FAST reduz esse gasto.`]
    : [];
}

// Os dois provedores que já vieram com um tempo preenchido no .env.example. Um tempo curto servia para
// uma frase; na conversa com ferramentas ele corta a resposta no meio.
const SHORT_TIMEOUT_MS = 5000;
const CHAT_TIMEOUT_ENV = {
  deepseek: ['DEEPSEEK_TIMEOUT_MS', (c) => c.deepseek?.timeoutMs],
  groq: ['GROQ_TEXT_TIMEOUT_MS', (c) => c.groqTextTimeoutMs],
};

function taskWarnings(currentConfig = config) {
  const { parseChain } = require('./ai/model-chain');
  const { resolveTasks } = require('./ai/tasks');
  const { ai = {}, features = {}, ollama = {} } = currentConfig;
  const { invalid } = resolveTasks(ai.tasks);
  const chosen = parseChain(ai.models?.chat).entries.map(({ provider }) => provider);
  const chatting = features.conversationalAi && ai.agent !== false ? (chosen.length ? chosen : ollama.baseUrl ? [] : [ai.textProvider]) : [];

  return [
    ...[...new Set(invalid.map(({ env }) => env))].map((env) =>
      `⚠️ ${env} tem ${invalid.filter((item) => item.env === env).length} item(ns) fora do formato tarefa:valor ou com um valor não aceito. Eles foram ignorados.`),
    ...Object.entries(CHAT_TIMEOUT_ENV)
      .filter(([provider, [, read]]) => chatting.includes(provider) && Number(read(currentConfig)) > 0 && read(currentConfig) < SHORT_TIMEOUT_MS)
      .map(([, [env, read]]) => `⚠️ ${env}=${read(currentConfig)} limita também a conversa com ferramentas e as análises. Vazia, cada tarefa usa o tempo dela.`),
  ];
}

// Problemas nas filas de modelos, sem mostrar chaves: só nomes de variáveis e de provedores.
function modelChainWarnings(currentConfig = config) {
  const { parseChain } = require('./ai/model-chain');
  const warnings = [];
  const models = currentConfig.ai?.models || {};
  const pricing = currentConfig.pricing || {};
  const alreadyPriced = (entry) =>
    entry.provider === 'ollama' ||
    (entry.provider === 'groq' && [currentConfig.groqTextModel, currentConfig.groqFallbackModel].includes(entry.model)) ||
    (entry.provider === 'deepseek' && entry.model === currentConfig.deepseek?.model);

  Object.entries(MODEL_CHAIN_ENV).forEach(([role, envName]) => {
    const { entries, invalid } = parseChain(models[role]);

    if (invalid.length) {
      warnings.push(`⚠️ ${envName} tem ${invalid.length} entrada(s) fora do formato provedor:modelo@entrada/saida. Elas foram ignoradas.`);
    }

    [...new Set(entries.map((entry) => entry.provider))].forEach((provider) => {
      const [keyName, read] = PROVIDER_KEY_ENV[provider];

      if (!read(currentConfig)) {
        warnings.push(`⚠️ ${envName} usa ${provider} sem ${keyName}. Os modelos desse provedor serão pulados.`);
      }
    });

    if (entries.some((entry) => !entry.price && !alreadyPriced(entry))) {
      warnings.push(`⚠️ ${envName} tem modelo sem preço (@entrada/saida). Sem preço, o controle de custos bloqueia as chamadas dele.`);
    }

    if (entries.some((entry) => entry.price) && (pricing.usdBrlRate === null || pricing.usdBrlRate === undefined)) {
      warnings.push(`⚠️ ${envName} tem preços em dólar, mas falta USD_BRL_RATE. As chamadas ficam bloqueadas até configurar.`);
    }
  });

  if (Object.values(models).some(Boolean) && !currentConfig.features?.conversationalAi) {
    warnings.push('⚠️ Configure FEATURE_CONVERSATIONAL_AI=true para a fila de modelos (AI_MODELS) ser usada.');
  }

  return [...warnings, ...expensiveSimpleTasks(currentConfig)];
}

module.exports = {
  FEATURE_FLAG_ENV,
  ON_BY_DEFAULT,
  agentEnabled,
  config,
  consentProviders,
  defaultConsentVersion,
  envFlag,
  featureWarnings,
  modelChainWarnings,
  planSettingsProblem,
  resolveFeatureFlags,
  resolveGroqModel,
  resolveTextProvider,
  resolvePanelUrl,
  resolveWhatsAppProvider,
  retiredModelWarnings,
  taskWarnings,
  validateEnv,
};
