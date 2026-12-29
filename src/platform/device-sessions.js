'use strict';

const { hasValidAccessSession, sessionTag, userPath } = require('../bot/user-data');
const { TOKEN, hashOf, newId, newToken } = require('./secrets');

// Sessões de aplicativo e de navegador. Cada aparelho recebe um segredo sorteado, e o banco guarda
// só o resumo dele: quem lê o banco não consegue entrar na conta de ninguém.
//
//   plataforma/sessoes/{resumo}        de quem é, quando vence (busca pelo segredo)
//   plataforma/sessaoPorId/{id}        resumo (para remover pelo id)
//   usuarios/{conta}/aparelhos/{id}    nome do aparelho e datas: é o que a pessoa vê e exporta
//
// A sessão vale enquanto o WhatsApp da pessoa estiver ligado à conta. Sair da conta no WhatsApp,
// remover o aparelho ou apagar a conta encerra o acesso na requisição seguinte.
const ROOT = 'plataforma/sessoes';
const BY_ID = 'plataforma/sessaoPorId';
const DEVICES = 'aparelhos';
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULTS = { idleDays: 30, maxDays: 180, maxDevices: 10, touchMs: 60 * 60 * 1000 };
const MAX_NAME = 40;

function deviceName(value) {
  // Só o que cabe em um nome de aparelho: nada que vire formatação ou link na mensagem do WhatsApp.
  // O ponto entre letras sai ("banco.com" viraria link); entre números fica ("iOS 19.2").
  const clean = String(value || '').replace(/[^\p{L}\p{N} .,'()+-]/gu, ' ').replace(/(?<=\p{L})\.(?=\p{L})/gu, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();

  return clean || 'Aparelho sem nome';
}

function createDeviceSessions({ db, firebaseOps, getSession, now = () => new Date(), settings = {} }) {
  const { get, ref, update } = firebaseOps;
  const limits = { ...DEFAULTS, ...settings };

  async function read(path) {
    return (await get(ref(db, path))).val();
  }

  function expiryFrom(createdAt, usedAt) {
    return new Date(Math.min(Date.parse(usedAt) + limits.idleDays * DAY_MS, Date.parse(createdAt) + limits.maxDays * DAY_MS)).toISOString();
  }

  async function list(tag) {
    return Object.entries(await read(`${userPath(tag)}/${DEVICES}`) || {})
      .filter(([, device]) => device?.criadoEm)
      .map(([id, { aparelho, canal = 'app', criadoEm, usadoEm = criadoEm }]) => ({ aparelho, canal, criadoEm, id, usadoEm }))
      .sort((a, b) => a.criadoEm.localeCompare(b.criadoEm));
  }

  async function revoke(tag, id) {
    const device = /^[0-9a-f]{24}$/.test(String(id)) ? await read(`${userPath(tag)}/${DEVICES}/${id}`) : null;

    if (!device) {
      return false;
    }

    const hash = await read(`${BY_ID}/${id}`);

    await update(ref(db), {
      ...(hash ? { [`${ROOT}/${hash}`]: null } : {}),
      [`${BY_ID}/${id}`]: null,
      [`${userPath(tag)}/${DEVICES}/${id}`]: null,
    });

    return true;
  }

  async function revokeAll(tag) {
    const devices = await list(tag);

    for (const { id } of devices) {
      await revoke(tag, id);
    }

    return devices.length;
  }

  async function create({ canal = 'app', device = '', phone, tag }) {
    const createdAt = now().toISOString();
    const token = newToken();
    const id = newId();
    const current = await list(tag);

    // Passou do limite: sai o aparelho que está há mais tempo sem uso.
    for (const old of [...current].sort((a, b) => a.usadoEm.localeCompare(b.usadoEm)).slice(0, Math.max(0, current.length + 1 - limits.maxDevices))) {
      await revoke(tag, old.id);
    }

    const aparelho = deviceName(device);
    const expiraEm = expiryFrom(createdAt, createdAt);

    await update(ref(db), {
      [`${ROOT}/${hashOf(token)}`]: { criadoEm: createdAt, expiraEm, id, phone: String(phone).replace(/\D/g, ''), tag, usadoEm: createdAt },
      [`${BY_ID}/${id}`]: hashOf(token),
      [`${userPath(tag)}/${DEVICES}/${id}`]: { aparelho, canal: String(canal).slice(0, 12), criadoEm: createdAt, usadoEm: createdAt },
    });

    return { aparelho, expiraEm, id, token };
  }

  // Devolve a sessão do bot (a mesma que o WhatsApp usa) para quem apresentou um segredo válido.
  async function find(token) {
    if (!TOKEN.test(String(token || ''))) {
      return null;
    }

    const hash = hashOf(token);
    const record = await read(`${ROOT}/${hash}`);

    if (!record?.tag) {
      return null;
    }

    const at = now();

    if (!(Date.parse(record.expiraEm) > at.getTime())) {
      await revoke(record.tag, record.id);

      return null;
    }

    const [device, session] = await Promise.all([read(`${userPath(record.tag)}/${DEVICES}/${record.id}`), getSession(record.phone)]);

    // O aparelho foi removido, a conta foi apagada ou o WhatsApp saiu da conta.
    if (!device || !hasValidAccessSession(session) || sessionTag(session) !== record.tag) {
      return null;
    }

    if (at.getTime() - Date.parse(record.usadoEm) > limits.touchMs) {
      const usadoEm = at.toISOString();

      await update(ref(db), {
        [`${ROOT}/${hash}/expiraEm`]: expiryFrom(record.criadoEm, usadoEm),
        [`${ROOT}/${hash}/usadoEm`]: usadoEm,
        [`${userPath(record.tag)}/${DEVICES}/${record.id}/usadoEm`]: usadoEm,
      });
    }

    return { device: { aparelho: device.aparelho, criadoEm: record.criadoEm, id: record.id }, phone: record.phone, session: { ...session, phone: record.phone }, tag: record.tag };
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

  return { create, deletionPaths, find, list, revoke, revokeAll };
}

module.exports = { BY_ID, DEFAULTS, ROOT, createDeviceSessions, deviceName };
