'use strict';

// Meta da taxa Selic, série 432 do Banco Central. Consulta pública, sem dado de quem pergunta.
const SELIC_URL = 'https://api.bcb.gov.br/dados/serie/bcdata.sgs.432/dados/ultimos/1?formato=json';
const TIMEOUT_MS = 5000;
const FRESH_MS = 12 * 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const MAX_BODY = 2000;
const MAX_RATE = 60;

function parseSelic(body) {
  const rows = JSON.parse(body);
  const raw = Array.isArray(rows) ? rows[rows.length - 1]?.valor : null;
  const rate = ['number', 'string'].includes(typeof raw) && raw !== '' ? Number(String(raw).replace(',', '.')) : NaN;

  // Fora disto a resposta não é a Selic: melhor não calcular do que calcular errado.
  return rate > 0 && rate <= MAX_RATE ? rate : null;
}

function createSelicClient({ fetchImpl = fetch, logger = console, now = () => new Date() } = {}) {
  let last = { at: -Infinity, rate: null };

  // Taxa ao ano em porcentagem, ou null quando o Banco Central não responde.
  return async function currentSelic() {
    const time = now().getTime();

    if (time - last.at < (last.rate ? FRESH_MS : RETRY_MS)) {
      return last.rate;
    }

    let rate = null;

    try {
      const response = await fetchImpl(SELIC_URL, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });

      rate = response.ok ? parseSelic((await response.text()).slice(0, MAX_BODY)) : null;
    } catch {
      rate = null;
    }

    if (!rate) {
      logger.warn?.('[selic] taxa indisponível no Banco Central.');
    }

    last = { at: time, rate };

    return rate;
  };
}

module.exports = { SELIC_URL, createSelicClient };
