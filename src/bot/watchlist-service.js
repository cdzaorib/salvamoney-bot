'use strict';

const { normalizedCommand } = require('./finance-utils');
const { hasValidAccessSession, userPath, sessionTag } = require('./user-data');

const B3_COMPANIES = 'https://sistemaswebb3-listados.b3.com.br/listedCompaniesPage/?language=pt-br';

function createWatchlistService({ db, firebaseOps, now, remember = async () => {} }) {
  const { get, ref, set, remove } = firebaseOps;

  async function process(session, text) {
    const command = normalizedCommand(text);
    const change = command.match(/^(acompanhar|parar de acompanhar)\s+([a-z]{4}\d{1,2})$/);
    const view = command === 'minha lista de acoes';
    if (!view && !change) return null;
    if (!hasValidAccessSession(session)) return 'Entre na sua conta do SalvaMoney para acompanhar suas ações.';

    const path = `${userPath(sessionTag(session))}/acoesAcompanhadas`;
    if (view) {
      const list = Object.keys((await get(ref(db, path))).val() || {}).sort();
      return list.length
        ? `📌 Acompanhar: ${list.join(', ')}\nDemonstrações e fatos relevantes das empresas na B3: ${B3_COMPANIES}`
        : 'Sua lista está vazia. Para adicionar um código, envie: acompanhar PETR4.';
    }
    const ticker = change[2].toUpperCase();
    const record = ref(db, `${path}/${ticker}`);
    await remember(session, [`acoesAcompanhadas/${ticker}`]);
    if (change[1] === 'acompanhar') {
      await set(record, { addedAt: now().toISOString() });
      return `${ticker} está na sua lista de acompanhamento. Confirme o código na B3: ${B3_COMPANIES}`;
    }
    await remove(record);
    return `${ticker} removido da lista de acompanhamento.`;
  }

  return { process };
}

module.exports = { createWatchlistService };
