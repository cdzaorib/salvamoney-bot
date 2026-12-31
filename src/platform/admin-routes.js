'use strict';

const { randomBytes } = require('node:crypto');
const express = require('express');
const { errorSummary } = require('../error-summary');
const { bearerToken, tokenMatches } = require('../security');
const { adminCsp, adminPage } = require('./admin-page');
const { createRateLimiter } = require('./rate-limit');

// Rotas do operador do produto. Existem só quando ADMIN_TOKEN está configurado.
//
// O operador vê CONTAGENS do sistema e troca o plano de uma conta. Ele não lê gasto, saldo,
// conversa nem memória de ninguém por aqui: nenhuma rota devolve dado de uma pessoa, e a troca de
// plano fica registrada na atividade da própria conta, onde ela pode ver.
const BODY_LIMIT = '8kb';
const MINUTE = 60 * 1000;
const LIMITS = { failures: { max: 10, windowMs: 10 * MINUTE }, requests: { max: 120, windowMs: MINUTE } };
const MESSAGES = {
  bad_request: 'Pedido inválido.',
  internal: 'Erro interno.',
  not_found: 'Não encontrado.',
  too_many_requests: 'Muitas tentativas. Espere um pouco.',
  unauthorized: 'Não autorizado.',
};
const PHONE = /^\d{10,15}$/;

function registerAdminRoutes({ app, botService, costTracker = null, limits = {}, logger = console, now = () => new Date(), token }) {
  if (!token) {
    return false;
  }

  const { aiMetrics = null, entitlements, metrics, tagOfPhone } = botService.platform;
  const router = express.Router();
  const clock = () => now().getTime();
  const limiter = Object.fromEntries(Object.entries({ ...LIMITS, ...limits }).map(([name, settings]) => [name, createRateLimiter({ ...settings, now: clock })]));
  const fail = (res, status, code) => res.status(status).json({ error: { code, message: MESSAGES[code] || MESSAGES.internal } });
  const caller = (req) => String(req.ip || req.socket?.remoteAddress || 'desconhecido');
  const tooMany = (res, { retryAfterSeconds }) => {
    res.setHeader('Retry-After', String(retryAfterSeconds));

    return fail(res, 429, 'too_many_requests');
  };

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    // Sem cabeçalhos de CORS: estas rotas não são para um site chamar de dentro do navegador.
    if (!tokenMatches(token, bearerToken(req))) {
      const allowed = limiter.failures.hit(caller(req));

      return allowed.allowed ? fail(res, 401, 'unauthorized') : tooMany(res, allowed);
    }

    const allowed = limiter.requests.hit(caller(req));

    return allowed.allowed ? next() : tooMany(res, allowed);
  });
  router.use(express.json({ limit: BODY_LIMIT }));

  const handle = (work) => async (req, res) => {
    try {
      await work(req, res);
    } catch (error) {
      logger.error('[admin] erro:', errorSummary(error));

      if (!res.headersSent) {
        fail(res, 500, 'internal');
      }
    }
  };

  // Contagens por dia: contas ativas, mensagens, respostas da IA, importações, exportações, contas novas.
  // `qualidadeIa` soma o período (até 30 dias): tempo, erros, descartes, tokens e custo por modelo e por tarefa.
  router.get('/metrics', handle(async (req, res) => {
    const days = req.query.days === undefined ? 30 : Number(req.query.days);

    if (!Number.isInteger(days) || days < 1 || days > 90) {
      return fail(res, 400, 'bad_request');
    }

    return res.json({
      ia: costTracker?.usage ? await aiSpend() : null,
      metricas: await metrics.summary({ days }),
      planos: await entitlements.overview(),
      qualidadeIa: aiMetrics ? await aiMetrics.summary({ days }) : null,
    });
  }));

  // O gasto estimado de IA do sistema no mês, contra o teto. Um número do sistema, não de uma pessoa.
  async function aiSpend() {
    try {
      const { limite, mes, total } = await costTracker.usage();

      return { gastoBrl: Number(total || 0), mes, tetoBrl: Number(limite || 0) };
    } catch {
      return null;
    }
  }

  router.get('/plans', handle(async (req, res) => res.json(await entitlements.overview())));

  // Troca o plano de uma conta, pelo número de WhatsApp dela. Não envolve pagamento.
  router.put('/accounts/plan', handle(async (req, res) => {
    const phone = String(req.body?.phone ?? '').replace(/\D/g, '');
    const plan = String(req.body?.plan ?? '');

    if (!PHONE.test(phone) || !plan) {
      return fail(res, 400, 'bad_request');
    }

    const tag = await tagOfPhone(phone);
    const result = tag ? await entitlements.setPlan(tag, plan) : { error: 'conta_desconhecida' };

    if (result.error) {
      return fail(res, result.error === 'plano_desconhecido' ? 400 : 404, result.error === 'plano_desconhecido' ? 'bad_request' : 'not_found');
    }

    return res.json({ plan: result.plan });
  }));

  router.use((req, res) => fail(res, 404, 'not_found'));
  // Corpo malformado ou grande demais.
  router.use((error, req, res, next) => (res.headersSent ? next(error) : fail(res, error?.status === 413 ? 413 : 400, 'bad_request')));
  app.use('/api/admin', router);
  // A tela do operador. A página é igual para todo mundo e não tem dado nenhum: sem a senha, não mostra nada.
  app.get('/admin', (req, res) => {
    const nonce = randomBytes(18).toString('base64');

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', adminCsp(nonce));
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.type('html').send(adminPage({ nonce }));
  });

  return true;
}

module.exports = { registerAdminRoutes };
