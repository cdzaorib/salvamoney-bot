'use strict';

const { verifySignedWebhook } = require('./webhook-signature');

const MAX_BYTES = 256 * 1024;
const PATH_PREFIX = '/webhook/banco/';

// O corpo exato do pedido só é guardado para os webhooks de banco: é sobre ele que a assinatura é conferida.
function keepBankRawBody(req, _res, buffer) {
  if (req.path.startsWith(PATH_PREFIX)) {
    req.rawBody = buffer;
  }
}

// Recebe avisos assinados de um provedor bancário. Um aviso é só um sinal de que algo mudou:
// nunca traz a movimentação em si, e quem cuida do que fazer é `onEvent`, que consulta o provedor.
//
// • sem assinatura válida sobre o corpo bruto, nada é lido (401)
// • a mesma entrega repetida é reconhecida e não roda de novo, mesmo depois de reiniciar o servidor
// • entrega mais velha que a janela é recusada
// • a resposta nunca diz por que recusou, e o log nunca mostra o corpo
function registerBankWebhook({
  app, header = 'x-mcp-signature', idempotency, logger = console, now = () => new Date(), onEvent, parseEvent, provider, secret, toleranceMs,
}) {
  // Só letras: o nome entra no endereço e na chave que impede a mesma entrega de rodar duas vezes.
  if (!/^[a-z]{2,20}$/.test(String(provider || ''))) {
    throw new Error('Nome de provedor inválido para webhook.');
  }

  const path = `${PATH_PREFIX}${provider}`;

  app.post(path, async (req, res) => {
    const rawBody = req.rawBody;

    if (!Buffer.isBuffer(rawBody) || rawBody.length > MAX_BYTES) {
      return res.status(400).json({ ok: false });
    }

    const verified = verifySignedWebhook({ header: req.get(header), now: now(), rawBody, secret, toleranceMs });

    if (!verified.ok) {
      logger.warn?.(`[banco] webhook de ${provider} recusado: ${verified.reason}.`);

      return res.status(401).json({ ok: false });
    }

    let event = null;

    try {
      event = parseEvent(JSON.parse(rawBody.toString('utf8')));
    } catch {
      event = null;
    }

    // Assinado, mas de um tipo que este servidor não usa: confirma o recebimento e não faz nada.
    if (!event) {
      return res.status(200).json({ ignored: true, ok: true });
    }

    try {
      const outcome = await idempotency.run({ execute: async () => await onEvent(event), key: verified.id, scope: `webhook-banco-${provider}`, tipo: 'webhook_banco' });

      return res.status(200).json(outcome.duplicate ? { duplicate: true, ok: true } : { ok: true });
    } catch (error) {
      // Um erro nosso devolve 500 para o provedor tentar de novo; a entrega não fica marcada como feita.
      logger.error?.(`[banco] falha ao tratar webhook de ${provider}: ${error?.name || 'erro'}.`);

      return res.status(500).json({ ok: false });
    }
  });

  return { path };
}

module.exports = { MAX_BYTES, PATH_PREFIX, keepBankRawBody, registerBankWebhook };
