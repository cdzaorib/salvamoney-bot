'use strict';

const { randomBytes } = require('node:crypto');
const { bankConnectCsp, bankConnectPage } = require('./bank-connect-page');
const { SIGNATURE_HEADER, verifyPluggySignature } = require('./pluggy/webhook-signature');
const { tokenMatches, webhookRequestToken } = require('./security');

const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX = 60;
const RATE_MEMORY = 5000;

// Limite simples por IP para as rotas públicas da conexão bancária.
function createRateLimiter({ max = RATE_MAX, now = () => new Date(), windowMs = RATE_WINDOW_MS } = {}) {
  const hits = new Map();

  return function allow(key) {
    const time = now().getTime();
    const entry = hits.get(key);

    if (!entry || time - entry.start >= windowMs) {
      if (hits.size >= RATE_MEMORY) {
        hits.clear();
      }

      hits.set(key, { count: 1, start: time });

      return true;
    }

    entry.count += 1;

    return entry.count <= max;
  };
}

// Aceita a assinatura HMAC do Pluggy ou, quando ela não vem, o token configurado.
// Sem nenhum dos dois configurado, toda chamada é recusada.
function pluggyWebhookAuthorized(req, settings = {}, now = new Date()) {
  const secrets = [settings.webhookSecret, settings.webhookSecretOld].filter(Boolean);
  const signature = req.get(SIGNATURE_HEADER);

  if (secrets.length && signature) {
    return verifyPluggySignature({ header: String(signature), now, rawBody: req.rawBody, secrets }).valid;
  }

  return Boolean(settings.webhookToken) && tokenMatches(settings.webhookToken, webhookRequestToken(req));
}

// Guarda o corpo bruto do webhook do Pluggy: a assinatura é calculada sobre ele.
function captureRawBody(req, _res, buffer) {
  if (String(req.originalUrl || req.url || '').split('?')[0] === '/webhook/pluggy') {
    req.rawBody = Buffer.from(buffer);
  }
}

function registerBankRoutes({ app, bankService, config, logger = console, now = () => new Date() }) {
  if (!config?.features?.bankSync || !bankService) {
    return;
  }

  const settings = config.pluggy || {};
  const allow = createRateLimiter({ now });

  function limited(req, res) {
    if (allow(String(req.ip || 'desconhecido'))) {
      return false;
    }

    res.status(429).json({ error: 'muitas_tentativas' });

    return true;
  }

  function noStore(res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
  }

  app.get('/banco/conectar', (req, res) => {
    const nonce = randomBytes(18).toString('base64');

    noStore(res);
    res.setHeader('Content-Security-Policy', bankConnectCsp({ nonce, scriptUrl: settings.connectScriptUrl }));
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(bankConnectPage({ nonce, scriptUrl: settings.connectScriptUrl }));
  });

  app.post('/api/banco/connect-token', async (req, res) => {
    noStore(res);

    if (limited(req, res)) {
      return;
    }

    try {
      const result = await bankService.connectToken(req.body?.token);

      if (result.error) {
        res.status(result.status || 400).json({ error: result.error });
        return;
      }

      res.json(result);
    } catch (_) {
      logger.error?.('[banco] erro ao preparar a conexão.');
      res.status(500).json({ error: 'erro_interno' });
    }
  });

  app.post('/api/banco/item', async (req, res) => {
    noStore(res);

    if (limited(req, res)) {
      return;
    }

    try {
      const result = await bankService.registerItem(req.body?.token, req.body?.itemId);

      if (result.error) {
        res.status(result.status || 400).json({ error: result.error });
        return;
      }

      res.json({ banco: result.banco, ok: true });
      // A primeira sincronização segue em segundo plano; o resumo chega pelo WhatsApp.
      void bankService.syncAndNotify(result.tag, result.itemId, { direct: true })
        .catch(() => logger.error?.('[banco] erro na primeira sincronização.'));
    } catch (_) {
      logger.error?.('[banco] erro ao registrar a conexão.');
      res.status(500).json({ error: 'erro_interno' });
    }
  });

  app.post('/webhook/pluggy', (req, res) => {
    if (!pluggyWebhookAuthorized(req, settings, now())) {
      res.sendStatus(401);
      return;
    }

    // Responde logo (o Pluggy espera poucos segundos) e processa depois.
    res.sendStatus(200);

    const event = String(req.body?.event || '').slice(0, 40).replace(/[^a-z_/]/gi, '');

    void Promise.resolve()
      .then(() => bankService.handleWebhook(req.body))
      .then((result) => logger.info?.(`[pluggy-webhook] evento=${event} resultado=${result?.state || (result?.ignored ? 'ignorado' : result?.duplicate ? 'repetido' : 'ok')}`))
      .catch(() => logger.error?.(`[pluggy-webhook] evento=${event} resultado=erro`));
  });
}

module.exports = {
  captureRawBody,
  createRateLimiter,
  pluggyWebhookAuthorized,
  registerBankRoutes,
};
