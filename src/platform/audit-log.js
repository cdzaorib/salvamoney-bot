'use strict';

const { getContext } = require('../ai/request-context');
const { userPath } = require('../bot/user-data');

// Registro das operações sensíveis de cada conta (aparelho conectado, aparelho removido, dados
// exportados…). Fica junto dos dados da pessoa: ela pode ver, e some quando ela apaga a conta.
// Nunca guarda segredo, valor em dinheiro, texto de conversa nem endereço de rede.
const NODE = 'auditoria';
const MAX_EVENTS = 200;
const MAX_DETAIL = 80;
const TYPES = new Set([
  'aparelho_conectado', 'aparelho_recusado', 'aparelho_removido', 'aparelhos_removidos',
  'banco_conectado', 'banco_desconectado', 'chave_criada', 'chave_revogada', 'chave_usada', 'chaves_revogadas',
  'dados_exportados', 'ia_aceita', 'ia_desligada',
  'memoria_apagada', 'plano_alterado', 'whatsapp_vinculado',
]);

function createAuditLog({ db, firebaseOps, logger = console, now = () => new Date() }) {
  const { get, push, ref, update } = firebaseOps;

  // Registrar nunca derruba a operação principal: a falha vai para o log técnico, sem conteúdo.
  async function record(tag, tipo, { canal = getContext()?.canal || 'whatsapp', detalhe = '' } = {}) {
    if (!tag || !TYPES.has(tipo)) {
      return false;
    }

    try {
      await push(ref(db, `${userPath(tag)}/${NODE}`), {
        canal: String(canal).slice(0, 20),
        ...(detalhe ? { detalhe: String(detalhe).replace(/\s+/g, ' ').trim().slice(0, MAX_DETAIL) } : {}),
        em: now().toISOString(),
        tipo,
      });
      await prune(tag);

      return true;
    } catch {
      logger.error('[auditoria] falha ao registrar', tipo);

      return false;
    }
  }

  async function prune(tag) {
    const all = Object.entries((await get(ref(db, `${userPath(tag)}/${NODE}`))).val() || {});

    if (all.length <= MAX_EVENTS) {
      return;
    }

    const stale = all.sort(([, a], [, b]) => String(a?.em).localeCompare(String(b?.em))).slice(0, all.length - MAX_EVENTS);

    await update(ref(db, `${userPath(tag)}/${NODE}`), Object.fromEntries(stale.map(([key]) => [key, null])));
  }

  async function list(tag, { limit = 50 } = {}) {
    const all = Object.entries((await get(ref(db, `${userPath(tag)}/${NODE}`))).val() || {});

    return all
      .filter(([, event]) => event?.tipo && event?.em)
      .map(([id, { canal, detalhe = '', em, tipo }]) => ({ canal, detalhe, em, id, tipo }))
      .sort((a, b) => b.em.localeCompare(a.em))
      .slice(0, Math.max(1, Math.min(Number(limit) || 50, MAX_EVENTS)));
  }

  return { list, record };
}

module.exports = { MAX_EVENTS, TYPES, createAuditLog };
