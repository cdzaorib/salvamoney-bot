'use strict';

const express = require('express');
const { errorSummary } = require('../error-summary');
const { bearerToken } = require('../security');
const { expensesCsv } = require('./csv-export');
const { createRateLimiter } = require('./rate-limit');

// A API do aplicativo e do navegador. Ela não tem regra de negócio própria: cada rota chama o mesmo
// serviço que atende o WhatsApp, com a mesma conta. O que é de cada pessoa só sai com a sessão do
// aparelho dela; nenhuma rota aceita telefone, código de conta ou id de outra pessoa como parâmetro.
const BODY_LIMIT = '64kb';
const MAX_TEXT = 2000;
const CLIENT_ID = /^[\w-]{8,64}$/;
const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const REPLY_TTL_MS = 10 * 60 * 1000;
const MAX_REPLIES = 1000;
const MINUTE = 60 * 1000;
const LIMITS = {
  authFailures: { max: 30, windowMs: 10 * MINUTE },
  chat: { max: 30, windowMs: MINUTE },
  claim: { max: 300, windowMs: 10 * MINUTE },
  export: { max: 10, windowMs: 10 * MINUTE },
  pairing: { max: 10, windowMs: 10 * MINUTE },
  session: { max: 240, windowMs: MINUTE },
};
const MESSAGES = {
  bad_request: 'Pedido inválido.',
  busy: 'Muitos pedidos ao mesmo tempo. Tente de novo em alguns minutos.',
  duplicate: 'Essa mensagem já foi processada.',
  internal: 'Erro interno.',
  plan_limit: 'Você chegou ao limite do seu plano neste mês.',
  not_found: 'Não encontrado.',
  too_many_requests: 'Muitas tentativas. Espere um pouco.',
  unauthorized: 'Sessão inválida ou encerrada. Entre de novo.',
};

function registerApiRoutes({ app, botService, config = {}, duplicateReply = '', limits = {}, logger = console, now = () => new Date() }) {
  const { audit, devicePairing, deviceSessions, entitlements, identity, listExpenses, metrics, nameOf } = botService.platform;
  const router = express.Router();
  const allowedOrigins = new Set(config.http?.allowedOrigins || []);
  const clock = () => now().getTime();
  const limiter = Object.fromEntries(Object.entries({ ...LIMITS, ...limits }).map(([name, settings]) => [name, createRateLimiter({ ...settings, now: clock })]));
  const replies = new Map();
  const running = new Map();

  const fail = (res, status, code, extra = {}) => res.status(status).json({ error: { code, message: MESSAGES[code] || MESSAGES.internal }, ...extra });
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
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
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
      logger.error('Erro na API:', errorSummary(error));

      if (!res.headersSent) {
        fail(res, 500, 'internal');
      }
    }
  };

  // ─── ENTRAR ───────────────────────────────────────────────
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

  // Os gastos de um mês, no formato que as duas rotas abaixo devolvem.
  async function monthExpenses(session, month) {
    // Meio-dia do dia 15: nenhum fuso horário empurra a data para o mês vizinho.
    const date = month ? new Date(`${month}-15T12:00:00.000Z`) : now();
    const items = (await listExpenses(session, date)).map(({ cat, createdAt, date: day, desc, id, origem, value }) => ({
      category: cat || 'Outros', cents: Math.round(Number(value || 0) * 100), createdAt: createdAt || '', date: day || '', description: desc || 'Gasto', id, source: origem || 'texto',
    }));

    return items.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  }

  router.get('/expenses', authed(async (req, res, { session }) => {
    const month = String(req.query.month || '');

    if (month && !MONTH.test(month)) {
      return fail(res, 400, 'bad_request');
    }

    const items = await monthExpenses(session, month);

    return res.json({ items, month: month || null, totalCents: items.reduce((total, { cents }) => total + cents, 0) });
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

    const csv = expensesCsv((await monthExpenses(session, month)).reverse());

    await audit.record(tag, 'dados_exportados', { canal: 'app', detalhe: `gastos de ${month} em CSV` });
    metrics.bump('exportacoes');
    res.setHeader('Content-Disposition', `attachment; filename="salvamoney-${month}.csv"`);

    return res.type('text/csv; charset=utf-8').send(csv);
  }, { limit: 'export' }));

  // ─── CONVERSA ─────────────────────────────────────────────
  // A mesma conversa do WhatsApp: mesmo motor, mesma IA, mesma pergunta em aberto. A resposta volta
  // só para o aplicativo; nada do que é dito aqui é reenviado ao WhatsApp da pessoa.
  router.post('/chat/messages', authed(async (req, res, { device, phone }) => {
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
      return res.json({ duplicate: true, reply: replies.get(key).reply });
    }

    const first = !running.has(key);

    if (first) {
      running.set(key, botService.processarMensagem(phone, text, null, { channel: 'app', messageId: `app:${key}` }).finally(() => running.delete(key)));
    }

    const reply = await running.get(key);

    // Depois de um reinício, quem lembra é o banco: a mensagem não roda de novo, e a resposta antiga não existe mais.
    if (duplicateReply && reply === duplicateReply) {
      return fail(res, 409, 'duplicate');
    }

    replies.set(key, { reply: reply || '', savedAt: at });

    return res.json({ duplicate: !first, reply: reply || '' });
  }, { limit: 'chat' }));

  router.use((req, res) => fail(res, 404, 'not_found'));
  // JSON malformado ou grande demais.
  router.use((error, req, res, _next) => fail(res, error?.type === 'entity.too.large' ? 413 : 400, 'bad_request'));

  app.use('/api/v1', router);
}

module.exports = { BODY_LIMIT, LIMITS, registerApiRoutes };
