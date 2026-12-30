'use strict';

const express = require('express');
const { errorSummary } = require('../error-summary');
const { bearerToken } = require('../security');
const { STALE_PROCESSING_MS } = require('../services/idempotency-store');
const { DEFAULTS: KEY_DEFAULTS, SCOPES } = require('./access-keys');
const { registerSharedRoutes } = require('./api');
const { ApiError, PAGE, is, readQuery } = require('./api/kit');
const { expensesCsv } = require('./csv-export');
const { MONTH, createExpenseReader } = require('./expense-view');
const { createRateLimiter } = require('./rate-limit');

// A API do aplicativo e do navegador. Ela não tem regra de negócio própria: cada rota chama o mesmo
// serviço que atende o WhatsApp, com a mesma conta. O que é de cada pessoa só sai com a sessão do
// aparelho dela: nenhuma rota recebe o código de uma conta, e de outra pessoa só aparece o que ela
// divide com quem pediu (src/platform/api). A única que aceita um telefone é a de adicionar um amigo,
// com limite diário.
const BODY_LIMIT = '64kb';
const MAX_TEXT = 2000;
const CLIENT_ID = /^[\w-]{8,64}$/;
const REPLY_TTL_MS = 10 * 60 * 1000;
const MAX_REPLIES = 1000;
const MINUTE = 60 * 1000;
// Quanto um pedido de /sync espera por uma mudança: menos do que os 30 segundos em que muitos proxies cortam a conexão.
const MAX_WAIT_SECONDS = 25;
// De quanto em quanto tempo perguntar quando o servidor não segura o pedido.
const POLL_SECONDS = 15;
// Quanto esperar antes de repetir uma mensagem cuja tentativa anterior não terminou: o tempo em
// que o registro de "em andamento" vence.
const UNFINISHED_RETRY_SECONDS = Math.ceil(STALE_PROCESSING_MS / 1000);
const LIMITS = {
  authFailures: { max: 30, windowMs: 10 * MINUTE },
  chat: { max: 30, windowMs: MINUTE },
  claim: { max: 300, windowMs: 10 * MINUTE },
  // Criar algo que chega em outra pessoa: divisões, cobranças, pagamentos e convites.
  create: { max: 40, windowMs: 10 * MINUTE },
  export: { max: 10, windowMs: 10 * MINUTE },
  keys: { max: 10, windowMs: 10 * MINUTE },
  pairing: { max: 10, windowMs: 10 * MINUTE },
  session: { max: 240, windowMs: MINUTE },
  sync: { max: 120, windowMs: MINUTE },
};
const MESSAGES = {
  bad_request: 'Pedido inválido.',
  busy: 'Muitos pedidos ao mesmo tempo. Tente de novo em alguns minutos.',
  duplicate: 'Essa mensagem já foi processada.',
  in_progress: 'A tentativa anterior dessa mensagem ainda não terminou. Tente de novo em alguns minutos.',
  internal: 'Erro interno.',
  key_limit: 'Você já tem o máximo de chaves de acesso. Revogue uma para criar outra.',
  plan_limit: 'Você chegou ao limite do seu plano neste mês.',
  not_found: 'Não encontrado.',
  too_many_requests: 'Muitas tentativas. Espere um pouco.',
  unauthorized: 'Sessão inválida ou encerrada. Entre de novo.',
};

function registerApiRoutes({ app, botService, config = {}, duplicateReply = '', limits = {}, logger = console, now = () => new Date(), unfinishedReply = '' }) {
  const { accessKeys, audit, changes, chat, currentMonth, devicePairing, deviceSessions, entitlements, identity, listExpenses, metrics, nameOf, publicIds } = botService.platform;
  const expenses = createExpenseReader({ currentMonth, listExpenses, now, publicIds });
  const router = express.Router();
  const allowedOrigins = new Set(config.http?.allowedOrigins || []);
  const clock = () => now().getTime();
  const limiter = Object.fromEntries(Object.entries({ ...LIMITS, ...limits }).map(([name, settings]) => [name, createRateLimiter({ ...settings, now: clock })]));
  const replies = new Map();
  const running = new Map();

  const fail = (res, status, code, extra = {}) => res.status(status).json({ error: { code, message: MESSAGES[code] || MESSAGES.internal }, ...extra });
  // As respostas das rotas entre pessoas já trazem a mensagem, os campos com problema e quanto esperar.
  const refuse = (res, { code, extra, fields, message, retryAfterSeconds, status }) => {
    if (retryAfterSeconds) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
    }

    return res.status(status).json({ error: { code, message, ...(fields ? { fields } : {}) }, ...extra });
  };
  const tooMany = (res, { retryAfterSeconds }) => {
    res.setHeader('Retry-After', String(retryAfterSeconds));

    return fail(res, 429, 'too_many_requests');
  };
  const caller = (req) => String(req.ip || req.socket?.remoteAddress || 'desconhecido');

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const origin = String(req.get('origin') || '').replace(/\/+$/, '');

    // Sem cookie, um site estranho não consegue agir em nome de ninguém; a lista só decide quais
    // sites podem ler a resposta dentro do navegador.
    if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      // Sem isto o navegador esconde do aplicativo quanto tempo esperar depois de um 429.
      res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
      res.setHeader('Access-Control-Max-Age', '600');
      res.setHeader('Vary', 'Origin');
    }

    return req.method === 'OPTIONS' ? res.sendStatus(204) : next();
  });
  router.use(express.json({ limit: BODY_LIMIT }));

  const handle = (work) => async (req, res) => {
    try {
      await work(req, res);
    } catch (error) {
      if (error instanceof ApiError && !res.headersSent) {
        return refuse(res, error);
      }

      logger.error('Erro na API:', errorSummary(error));

      if (!res.headersSent) {
        fail(res, 500, 'internal');
      }
    }
  };

  // ─── ENTRAR ───────────────────────────────────────────────
  router.post('/auth/pin', handle(async (req, res) => {
    const allowed = limiter.pairing.hit(caller(req));
    if (!allowed.allowed) return tooMany(res, allowed);
    const token = await devicePairing.redeemPin(req.body || {});
    return token ? res.json({ token }) : fail(res, 401, 'unauthorized');
  }));

  router.post('/auth/pairing', handle(async (req, res) => {
    const allowed = limiter.pairing.hit(caller(req));

    if (!allowed.allowed) {
      return tooMany(res, allowed);
    }

    const started = await devicePairing.start({ device: req.body?.device });

    if (started.error) {
      return fail(res, 503, 'busy');
    }

    return res.status(201).json({ ...started, pollAfterSeconds: 3 });
  }));

  router.post('/auth/pairing/claim', handle(async (req, res) => {
    const allowed = limiter.claim.hit(caller(req));

    if (!allowed.allowed) {
      return tooMany(res, allowed);
    }

    const { session, status, tag, token } = await devicePairing.claim({ id: req.body?.id, secret: req.body?.secret });

    if (status === 'approved') {
      return res.json({ session, status, token, user: { id: await identity.ensureUid(tag) } });
    }

    return res.status({ expired: 410, pending: 200, refused: 410 }[status] || 404).json({ status });
  }));

  // ─── DAQUI PARA BAIXO, SÓ COM A SESSÃO DO APARELHO ─────────
  const authed = (work, { limit = 'session' } = {}) => handle(async (req, res) => {
    const auth = await deviceSessions.find(bearerToken(req));

    if (!auth) {
      const allowed = limiter.authFailures.hit(caller(req));

      return allowed.allowed ? fail(res, 401, 'unauthorized') : tooMany(res, allowed);
    }

    const allowed = limiter[limit].hit(auth.device.id);

    if (!allowed.allowed) {
      return tooMany(res, allowed);
    }

    return await work(req, res, auth);
  });

  router.get('/me', authed(async (req, res, { device, phone, session, tag }) => res.json({
    channels: { whatsapp: { ending: phone.slice(-4), linked: true } },
    device: { id: device.id, name: device.aparelho, since: device.criadoEm },
    features: Object.fromEntries(Object.entries(config.features || {}).map(([name, on]) => [name, Boolean(on)])),
    user: { id: await identity.ensureUid(tag), name: await nameOf(session) || '' },
  })));

  router.post('/auth/logout', authed(async (req, res, { device, tag }) => {
    await deviceSessions.revoke(tag, device.id);
    await audit.record(tag, 'aparelho_removido', { canal: 'app', detalhe: device.aparelho });

    return res.sendStatus(204);
  }));

  router.get('/devices', authed(async (req, res, { device, tag }) => res.json({
    devices: (await deviceSessions.list(tag)).map(({ aparelho, criadoEm, id, usadoEm }) => ({ current: id === device.id, id, lastUsedAt: usadoEm, name: aparelho, since: criadoEm })),
  })));

  router.delete('/devices/:id', authed(async (req, res, { tag }) => {
    // O id só vale dentro da conta de quem chamou: o de outra pessoa não existe aqui.
    const target = (await deviceSessions.list(tag)).find(({ id }) => id === req.params.id);

    if (!target) {
      return fail(res, 404, 'not_found');
    }

    await deviceSessions.revoke(tag, target.id);
    await audit.record(tag, 'aparelho_removido', { canal: 'app', detalhe: target.aparelho });

    return res.sendStatus(204);
  }));

  router.get('/activity', authed(async (req, res, { tag }) => res.json({
    events: (await audit.list(tag, { limit: 50 })).map(({ canal, detalhe, em, tipo }) => ({ at: em, channel: canal, detail: detalhe, type: tipo })),
  })));

  // ─── NÚMEROS ──────────────────────────────────────────────
  router.get('/dashboard', authed(async (req, res, { phone, session }) => res.json({ painel: await botService.panel.snapshot(session, phone) })));

  router.post('/dashboard/actions', authed(async (req, res, { phone, session }) => {
    const result = await botService.panel.act(session, phone, req.body || {});

    return result ? res.json(result) : fail(res, 400, 'bad_request');
  }));

  // O plano da conta, os limites dele e o que já foi usado no mês. Com os planos desligados: enabled false.
  router.get('/plan', authed(async (req, res, { tag }) => res.json(await entitlements.view(tag))));

  // Os gastos de um mês. Sem `month`, o mês atual do servidor, e a resposta diz qual é.
  router.get('/expenses', authed(async (req, res, { session, tag }) => {
    const month = String(req.query.month || '');

    if (month && !MONTH.test(month)) {
      return fail(res, 400, 'bad_request');
    }

    return res.json(await expenses.month({ session, tag }, month));
  }));

  // Os gastos de um mês em CSV, para abrir em planilha. Só os da própria conta, e o pedido fica
  // registrado na atividade dela.
  router.get('/expenses/export', authed(async (req, res, { session, tag }) => {
    const month = String(req.query.month || '');

    if (!MONTH.test(month)) {
      return fail(res, 400, 'bad_request');
    }

    // Com os planos ligados, a exportação em planilha tem cota mensal. A cópia completa dos dados,
    // pedida pelo WhatsApp (*exportar dados*), nunca tem cota: é um direito de quem é dono deles.
    const quota = await entitlements.consume(tag, 'exportacoesPorMes');

    if (!quota.allowed) {
      return fail(res, 403, 'plan_limit', { limit: quota.limit, plan: quota.plano, used: quota.used });
    }

    const csv = expensesCsv((await expenses.month({ session, tag }, month)).items.reverse());

    await audit.record(tag, 'dados_exportados', { canal: 'app', detalhe: `gastos de ${month} em CSV` });
    metrics.bump('exportacoes');
    res.setHeader('Content-Disposition', `attachment; filename="salvamoney-${month}.csv"`);

    return res.type('text/csv; charset=utf-8').send(csv);
  }, { limit: 'export' }));

  // ─── CHAVES DE ACESSO PARA OUTROS PROGRAMAS ───────────────
  // Só existem com a API pública ligada. O segredo de uma chave sai uma única vez, na criação.
  if (config.features?.publicApi) {
    const keyView = ({ criadoEm, escopos, expiraEm, id, nome, usadoEm = null, vencida = false }) => ({
      createdAt: criadoEm, expired: vencida, expiresAt: expiraEm, id, lastUsedAt: usadoEm, name: nome, scopes: escopos,
    });

    router.get('/access-keys', authed(async (req, res, { tag }) => res.json({
      defaultDays: KEY_DEFAULTS.defaultDays,
      keys: (await accessKeys.list(tag)).map(keyView),
      max: KEY_DEFAULTS.maxKeys,
      maxDays: KEY_DEFAULTS.maxDays,
      scopes: Object.entries(SCOPES).map(([id, description]) => ({ description, id })),
    })));

    router.post('/access-keys', authed(async (req, res, { phone, tag }) => {
      const { days, name, scopes } = req.body || {};
      const created = await accessKeys.create({ canal: 'app', ...(days === undefined ? {} : { days }), name: typeof name === 'string' ? name : '', phone, scopes, tag });

      if (created.error === 'limit') {
        return fail(res, 409, 'key_limit', { max: created.max });
      }

      if (created.error) {
        return fail(res, 400, 'bad_request');
      }

      const { token, ...key } = created;

      return res.status(201).json({ key: keyView(key), token });
    }, { limit: 'keys' }));

    router.delete('/access-keys/:id', authed(async (req, res, { tag }) => (
      await accessKeys.revoke(tag, req.params.id, { canal: 'app' }) ? res.sendStatus(204) : fail(res, 404, 'not_found')
    )));
  }

  // ─── O QUE MUDOU ──────────────────────────────────────────
  // O painel aberto pergunta o que mudou na conta, por qualquer canal, e recarrega só isso. Com `wait`, o pedido fica
  // esperando: a mudança chega na tela em menos de um segundo, sem perguntar a cada segundo.
  router.get('/sync', authed(async (req, res, { tag }) => {
    const { cursor, wait } = readQuery(req, { cursor: is.text({ max: 60 }), wait: is.integer({ fallback: 0, max: MAX_WAIT_SECONDS }) });
    const gone = new AbortController();

    // A aba fechou ou a rede caiu: ninguém mais espera por esta resposta.
    res.on('close', () => gone.abort());

    const { cursor: next, events, held, reset } = await changes.wait(tag, cursor, { ms: wait * 1000, signal: gone.signal });

    return gone.signal.aborted ? null : res.json({ cursor: next, events, pollAfterSeconds: wait && (held || reset || events.length) ? 0 : POLL_SECONDS, reset });
  }, { limit: 'sync' }));

  // ─── CONVERSA ─────────────────────────────────────────────
  // A mesma conversa do WhatsApp: mesmo motor, mesma IA, mesma pergunta em aberto. A resposta volta
  // só para o aplicativo; nada do que é dito aqui é reenviado ao WhatsApp da pessoa.
  //
  // A conversa recente, de qualquer canal: as mesmas mensagens que o assistente guarda para reler.
  // É assim que o que foi dito no WhatsApp aparece no aplicativo. Só a da própria conta.
  router.get('/chat/messages', authed(async (req, res, { tag }) => (
    res.json(await chat.page(tag, readQuery(req, { after: is.text({ max: 60 }), before: is.text({ max: 60 }), limit: PAGE.limit })))
  )));

  router.post('/chat/messages', authed(async (req, res, { device, phone, tag }) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const clientMessageId = String(req.body?.clientMessageId || '');

    if (!text || text.length > MAX_TEXT || !CLIENT_ID.test(clientMessageId)) {
      return fail(res, 400, 'bad_request');
    }

    const key = `${device.id}:${clientMessageId}`;
    const at = clock();

    for (const [other, { savedAt }] of replies) {
      if (at - savedAt > REPLY_TTL_MS || replies.size > MAX_REPLIES) {
        replies.delete(other);
      }
    }

    // O aplicativo repetiu o envio (rede caiu, tocou duas vezes): a mesma resposta, sem processar de novo.
    if (replies.has(key)) {
      return res.json({ ...replies.get(key).answer, duplicate: true });
    }

    // A pergunta e a resposta como ficaram na conversa guardada, para a tela reconhecer as duas quando reler a conversa.
    // Sem elas (nada é guardado, ou o banco falhou agora) a resposta vale do mesmo jeito: a mensagem já foi atendida.
    const kept = async () => await chat.exchange(tag, clientMessageId).catch(() => []);

    const first = !running.has(key);

    if (first) {
      running.set(key, botService.processarMensagem(phone, text, null, { channel: 'app', clientMessageId, messageId: `app:${key}` }).finally(() => running.delete(key)));
    }

    const reply = await running.get(key);

    // Depois de um reinício, quem lembra é o banco: a mensagem não roda de novo. A resposta é a que ficou na conversa
    // guardada; quem não guarda a conversa só fica sabendo que a mensagem já foi atendida.
    if (duplicateReply && reply === duplicateReply) {
      const messages = await kept();
      const answered = messages.find(({ from }) => from === 'bot');

      return answered ? res.json({ duplicate: true, messages, reply: answered.text }) : fail(res, 409, 'duplicate');
    }

    // A tentativa anterior parou no meio (ou ainda roda em outro processo). Não é "já processada":
    // o aplicativo mantém a mensagem como não enviada, e a nova tentativa funciona em poucos minutos.
    if (unfinishedReply && reply === unfinishedReply) {
      res.set('Retry-After', String(UNFINISHED_RETRY_SECONDS));

      return fail(res, 503, 'in_progress');
    }

    const answer = { messages: await kept(), reply: reply || '' };

    replies.set(key, { answer, savedAt: at });

    return res.json({ ...answer, duplicate: !first });
  }, { limit: 'chat' }));

  // ─── AMIGOS E CONTAS DIVIDIDAS ────────────────────────────
  registerSharedRoutes({ authed, now, platform: botService.platform, router });

  router.use((req, res) => fail(res, 404, 'not_found'));
  // JSON malformado ou grande demais.
  router.use((error, req, res, _next) => fail(res, error?.type === 'entity.too.large' ? 413 : 400, 'bad_request'));

  app.use('/api/v1', router);
}

module.exports = { BODY_LIMIT, LIMITS, MESSAGES, registerApiRoutes };
