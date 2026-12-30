'use strict';

const { normalizedCommand } = require('../bot/finance-utils');
const { hasValidAccessSession, sessionTag, userPath } = require('../bot/user-data');
const { hashOf, newId, newToken } = require('./secrets');

// Chaves de acesso: a pessoa autoriza outro programa (um assistente, uma planilha) a LER parte dos
// dados dela. Cada chave tem nome, escopos e validade, e pode ser revogada a qualquer momento.
//
//   plataforma/chaves/{resumo}              de quem é, escopos, validade (busca pelo segredo)
//   plataforma/chavePorId/{id}              resumo (para revogar pelo id)
//   usuarios/{conta}/chavesDeAcesso/{id}    nome, escopos e datas: é o que a pessoa vê e exporta
//
// O segredo aparece uma única vez, na criação, e o banco guarda só o resumo dele. A chave vale
// enquanto o WhatsApp da pessoa estiver ligado à conta, como a sessão de um aparelho, e só alcança
// a conta de quem a criou: não existe chave que leia a conta de outra pessoa.
const ROOT = 'plataforma/chaves';
const BY_ID = 'plataforma/chavePorId';
const NODE = 'chavesDeAcesso';
const PREFIX = 'smk_';
const KEY = /^smk_[\w-]{43}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
// Só leitura. Um escopo novo entra aqui, com o texto que explica à pessoa o que ele libera.
const SCOPES = {
  'expenses:read': 'ler os gastos de cada mês',
  'summary:read': 'ler o resumo (quanto está livre, previsão, categorias, parcelas e metas)',
};
const DEFAULTS = { defaultDays: 90, maxDays: 365, maxKeys: 5, touchMs: 60 * 60 * 1000 };
const MAX_NAME = 40;
const VERB = '(?:revogar|revogue|revoga|cancelar|cancele|cancela|remover|remova|remove|apagar|apague|apaga|desligar|desligue|desliga)';
const LIST = /^(?:(?:ver |mostrar? |listar? )?(?:as )?(?:minhas )?chaves de acesso)$/;
const REVOKE_ONE = new RegExp(`^${VERB} (?:a )?chave(?: de acesso)? (\\d{1,2})$`);
const REVOKE_ALL = new RegExp(`^${VERB} todas(?: as)?(?: minhas)? chaves(?: de acesso)?$`);

const day = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

function keyName(value) {
  // Mesmo cuidado do nome de aparelho: nada que vire formatação ou link na mensagem do WhatsApp.
  const clean = String(value || '').replace(/[^\p{L}\p{N} .,'()+-]/gu, ' ').replace(/(?<=\p{L})\.(?=\p{L})/gu, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();

  return clean || 'Chave sem nome';
}

function createAccessKeys({ audit = null, db, firebaseOps, getSession, now = () => new Date(), settings = {} }) {
  const { get, ref, update } = firebaseOps;
  const limits = { ...DEFAULTS, ...settings };

  async function read(path) {
    return (await get(ref(db, path))).val();
  }

  const alive = ({ expiraEm }) => Date.parse(expiraEm) > now().getTime();

  async function list(tag) {
    return Object.entries(await read(`${userPath(tag)}/${NODE}`) || {})
      .filter(([, key]) => key?.criadoEm && key?.expiraEm)
      .map(([id, { criadoEm, escopos = [], expiraEm, nome, usadoEm = null }]) => ({
        criadoEm, escopos: Object.values(escopos).filter((scope) => Object.hasOwn(SCOPES, scope)), expiraEm, id, nome, usadoEm, vencida: !alive({ expiraEm }),
      }))
      .sort((a, b) => a.criadoEm.localeCompare(b.criadoEm));
  }

  async function remove(tag, id) {
    const hash = await read(`${BY_ID}/${id}`);

    await update(ref(db), {
      ...(hash ? { [`${ROOT}/${hash}`]: null } : {}),
      [`${BY_ID}/${id}`]: null,
      [`${userPath(tag)}/${NODE}/${id}`]: null,
    });
  }

  // Só revoga o que é da própria conta: o id de outra pessoa não existe aqui.
  async function revoke(tag, id, { canal } = {}) {
    const key = /^[0-9a-f]{24}$/.test(String(id)) ? (await list(tag)).find((item) => item.id === id) : null;

    if (!key) {
      return null;
    }

    await remove(tag, id);
    await audit?.record(tag, 'chave_revogada', { ...(canal ? { canal } : {}), detalhe: key.nome });

    return key;
  }

  async function revokeAll(tag, { canal } = {}) {
    const keys = await list(tag);

    for (const { id } of keys) {
      await remove(tag, id);
    }

    if (keys.length) {
      await audit?.record(tag, 'chaves_revogadas', { ...(canal ? { canal } : {}), detalhe: `${keys.length}` });
    }

    return keys.length;
  }

  async function create({ canal, days = limits.defaultDays, name = '', phone, scopes = [], tag }) {
    // Só textos que estão na lista: nada é convertido, para um valor estranho não virar um escopo válido.
    if (!Array.isArray(scopes) || !scopes.length || scopes.some((scope) => typeof scope !== 'string' || !Object.hasOwn(SCOPES, scope))) {
      return { error: 'scopes' };
    }

    const wanted = [...new Set(scopes)].sort();

    if (!Number.isInteger(days) || days < 1 || days > limits.maxDays) {
      return { error: 'days' };
    }

    const current = await list(tag);

    // As vencidas não servem para mais nada: saem para dar lugar.
    for (const old of current.filter(({ vencida }) => vencida)) {
      await remove(tag, old.id);
    }

    if (current.filter(({ vencida }) => !vencida).length >= limits.maxKeys) {
      return { error: 'limit', max: limits.maxKeys };
    }

    const criadoEm = now().toISOString();
    const expiraEm = new Date(now().getTime() + days * DAY_MS).toISOString();
    const token = `${PREFIX}${newToken()}`;
    const id = newId();
    const nome = keyName(name);

    await update(ref(db), {
      [`${ROOT}/${hashOf(token)}`]: { criadoEm, escopos: wanted, expiraEm, id, phone: String(phone).replace(/\D/g, ''), tag },
      [`${BY_ID}/${id}`]: hashOf(token),
      [`${userPath(tag)}/${NODE}/${id}`]: { criadoEm, escopos: wanted, expiraEm, nome },
    });
    await audit?.record(tag, 'chave_criada', { ...(canal ? { canal } : {}), detalhe: nome });

    return { criadoEm, escopos: wanted, expiraEm, id, nome, token };
  }

  // Devolve a conta e os escopos de quem apresentou uma chave válida.
  async function find(token) {
    if (!KEY.test(String(token || ''))) {
      return null;
    }

    const record = await read(`${ROOT}/${hashOf(token)}`);

    if (!record?.tag) {
      return null;
    }

    if (!alive(record)) {
      await remove(record.tag, record.id);

      return null;
    }

    const [key, session] = await Promise.all([read(`${userPath(record.tag)}/${NODE}/${record.id}`), getSession(record.phone)]);

    // A chave foi revogada, a conta foi apagada ou o WhatsApp saiu da conta.
    if (!key || !hasValidAccessSession(session) || sessionTag(session) !== record.tag) {
      return null;
    }

    const at = now().toISOString();
    const usedAt = key.usadoEm || '';

    // O primeiro uso de cada dia entra na atividade da conta; depois disso, só a hora do último uso.
    if (usedAt.slice(0, 10) !== at.slice(0, 10)) {
      await update(ref(db), { [`${userPath(record.tag)}/${NODE}/${record.id}/usadoEm`]: at });
      await audit?.record(record.tag, 'chave_usada', { canal: 'api', detalhe: key.nome });
    } else if (Date.parse(at) - Date.parse(usedAt) > limits.touchMs) {
      await update(ref(db), { [`${userPath(record.tag)}/${NODE}/${record.id}/usadoEm`]: at });
    }

    return {
      key: { criadoEm: record.criadoEm, escopos: Object.values(record.escopos || []).filter((scope) => Object.hasOwn(SCOPES, scope)), expiraEm: record.expiraEm, id: record.id, nome: key.nome },
      phone: record.phone,
      session: { ...session, phone: record.phone },
      tag: record.tag,
    };
  }

  // O que fica fora dos dados da pessoa, para apagar junto com a conta.
  async function deletionPaths(tag) {
    const paths = {};

    for (const { id } of await list(tag)) {
      const hash = await read(`${BY_ID}/${id}`);

      Object.assign(paths, { [`${BY_ID}/${id}`]: null }, hash ? { [`${ROOT}/${hash}`]: null } : {});
    }

    return paths;
  }

  async function listMessage(tag) {
    const keys = await list(tag);

    if (!keys.length) {
      return 'Nenhuma chave de acesso existe na sua conta. Nenhum outro programa lê os seus dados.';
    }

    return [
      `🔑 *Chaves de acesso da sua conta* (${keys.length})`,
      ...keys.map(({ escopos, expiraEm, nome, usadoEm, vencida }, index) => [
        `${index + 1}. ${nome}`,
        `pode ${escopos.map((scope) => SCOPES[scope]).join(' e ')}`,
        vencida ? 'vencida' : `vale até ${day(expiraEm)}`,
        usadoEm ? `último uso ${day(usadoEm)}` : 'nunca usada',
      ].join(' · ')),
      '',
      'Para revogar uma: *revogar chave 1*',
      'Para revogar todas: *revogar todas as chaves*',
    ].join('\n');
  }

  // O que chega pelo WhatsApp: ver e revogar chaves. Criar é só pelo aplicativo, para o segredo não
  // ficar no histórico de uma conversa.
  async function process(session, text) {
    const tag = sessionTag(session);
    const command = normalizedCommand(text);

    if (LIST.test(command)) {
      return await listMessage(tag);
    }

    if (REVOKE_ALL.test(command)) {
      const removed = await revokeAll(tag);

      return removed ? 'Pronto: nenhuma chave de acesso vale mais. Nenhum outro programa lê os seus dados.' : 'Não havia nenhuma chave de acesso.';
    }

    const [, position] = command.match(REVOKE_ONE) || [];

    if (position) {
      const key = (await list(tag))[Number(position) - 1];

      if (!key) {
        return `Não achei a chave ${position}. Veja a lista: *chaves de acesso*`;
      }

      await revoke(tag, key.id);

      return `Pronto, a chave *${key.nome}* não vale mais.`;
    }

    return null;
  }

  return { create, deletionPaths, find, list, process, revoke, revokeAll };
}

module.exports = { BY_ID, DEFAULTS, KEY, PREFIX, ROOT, SCOPES, createAccessKeys, keyName };
