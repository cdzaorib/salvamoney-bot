'use strict';

const { normalizedCommand } = require('../bot/finance-utils');
const { phoneKey, phoneVariants } = require('../bot/phone');
const { randomInt } = require('node:crypto');
const { hasValidAccessSession, sessionTag } = require('../bot/user-data');
const { deviceName } = require('./device-sessions');
const { hashOf, newCode, newId, newToken, sameHash } = require('./secrets');

// Entrar no aplicativo sem senha, provando que o número de WhatsApp é da pessoa.
//
//   1. O aplicativo pede um pareamento e recebe um código (APP-123456) e um segredo que só ele guarda.
//   2. A pessoa manda o código para o bot, do WhatsApp dela. Quem prova a posse do número é o próprio
//      WhatsApp: a mensagem chega daquele número.
//   3. O bot diz qual aparelho quer entrar e espera o "sim". Só então o pedido fica aprovado.
//   4. O aplicativo, que ficou perguntando com o segredo, recebe a sessão uma única vez.
//
// O servidor nunca manda mensagem para um número que alguém digitou em uma tela: não dá para usar
// este fluxo para incomodar terceiros, e ele cabe na janela de atendimento da API oficial.
const ROOT = 'plataforma/pareamentos';
const CODES = 'plataforma/codigos';
const TTL_MS = 10 * 60 * 1000;
const MAX_OPEN = 500;
const MAX_TRIES = 5;
const TRY_WINDOW_MS = 10 * 60 * 1000;
const CODE = /(?:^|[^\p{L}\p{N}])app[\s-]?(\d{3})[\s-]?(\d{3})(?![\p{L}\p{N}])/iu;
const LIST = /^(?:(?:ver |mostrar? |listar? )?(?:os )?(?:meus )?(?:aparelhos|dispositivos)(?: conectados| ligados)?|(?:quem|onde) (?:esta|ta|estou) conectad[oa])$/;
const REMOVE_ONE = /^(?:desconectar|desconecte|desconecta|remover|remova|remove|tirar|tire|tira|sair d[oe]) (?:o )?(?:aparelho|dispositivo) (\d{1,2})$/;
const REMOVE_ALL = /^(?:desconectar|desconecte|desconecta|remover|remova|remove|sair de) (?:todos|tudo)(?: os)?(?: (?:meus )?(?:aparelhos|dispositivos))?$|^sair de todos os lugares$/;

const day = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

function createDevicePairing({ audit = null, botPhone = () => '', db, deviceSessions, firebaseOps, getSession, now = () => new Date(), onPinLogin = () => {}, ttlMs = TTL_MS }) {
  const { get, ref, transaction, update } = firebaseOps;
  const tries = new Map();

  async function read(path) {
    return (await get(ref(db, path))).val();
  }

  const alive = (record) => Date.parse(record?.expiraEm) > now().getTime();

  // Pedidos vencidos saem a cada pedido novo: a lista nunca cresce sem limite.
  async function prune() {
    const codes = Object.entries(await read(CODES) || {}).filter(([, entry]) => entry);
    const stale = codes.filter(([, entry]) => !alive(entry));

    if (stale.length) {
      await update(ref(db), Object.fromEntries(stale.flatMap(([hash, { id }]) => [[`${CODES}/${hash}`, null], [`${ROOT}/${id}`, null]])));
    }

    return codes.length - stale.length;
  }

  async function start({ device = '' } = {}) {
    if (await prune() >= MAX_OPEN) {
      return { error: 'busy' };
    }

    const criadoEm = now().toISOString();
    const expiraEm = new Date(now().getTime() + ttlMs).toISOString();
    const id = newId();
    const secret = newToken();
    let code = newCode();

    // Dois pedidos ao mesmo tempo nunca ficam com o mesmo código.
    for (let attempt = 0; attempt < 8 && alive(await read(`${CODES}/${hashOf(code)}`)); attempt += 1) {
      code = newCode();
    }

    if (alive(await read(`${CODES}/${hashOf(code)}`))) {
      return { error: 'busy' };
    }

    await update(ref(db), {
      [`${CODES}/${hashOf(code)}`]: { expiraEm, id },
      [`${ROOT}/${id}`]: { aparelho: deviceName(device), codigo: hashOf(code), criadoEm, estado: 'aguardando', expiraEm, segredo: hashOf(secret) },
    });

    const shown = `APP-${code}`;
    const phone = String(botPhone() || '').replace(/\D/g, '');

    return {
      code: shown,
      expiresAt: expiraEm,
      id,
      secret,
      whatsappLink: phone ? `https://wa.me/${phone}?text=${encodeURIComponent(`Quero entrar no aplicativo do SalvaMoney. Código ${shown}`)}` : null,
    };
  }

  async function discard(id, record) {
    await update(ref(db), { [`${ROOT}/${id}`]: null, ...(record?.codigo ? { [`${CODES}/${record.codigo}`]: null } : {}) });
  }

  // O aplicativo pergunta se já foi liberado. A sessão é entregue uma vez só, para quem tem o segredo.
  async function claim({ id, secret } = {}) {
    const record = /^[0-9a-f]{24}$/.test(String(id || '')) ? await read(`${ROOT}/${id}`) : null;

    if (!record || !sameHash(record.segredo, secret)) {
      return { status: 'unknown' };
    }

    if (record.estado === 'recusado') {
      await discard(id, record);

      return { status: 'refused' };
    }

    if (!alive(record)) {
      await discard(id, record);

      return { status: 'expired' };
    }

    if (record.estado !== 'aprovado') {
      return { status: 'pending' };
    }

    // Duas perguntas ao mesmo tempo: só a primeira leva a sessão.
    const taken = await transaction(ref(db, `${ROOT}/${id}/estado`), (estado) => (estado === 'aprovado' ? 'entregue' : undefined));

    if (!taken.committed) {
      return { status: 'unknown' };
    }

    const created = await deviceSessions.create({ canal: 'app', device: record.aparelho, phone: record.phone, tag: record.tag });

    await discard(id, record);
    await audit?.record(record.tag, 'aparelho_conectado', { canal: 'app', detalhe: created.aparelho });

    return { session: { expiresAt: created.expiraEm, id: created.id }, status: 'approved', tag: record.tag, token: created.token };
  }

  function tooManyTries(phone) {
    const at = now().getTime();
    const recent = (tries.get(phone) || []).filter((time) => at - time < TRY_WINDOW_MS);

    tries.set(phone, [...recent, at]);

    return recent.length >= MAX_TRIES;
  }

  async function devicesMessage(tag) {
    const devices = await deviceSessions.list(tag);

    if (!devices.length) {
      return 'Nenhum aparelho está conectado à sua conta. Só este WhatsApp.';
    }

    return [
      `📱 *Aparelhos conectados à sua conta* (${devices.length})`,
      ...devices.map(({ aparelho, criadoEm, usadoEm }, index) => `${index + 1}. ${aparelho} · desde ${day(criadoEm)} · último uso ${day(usadoEm)}`),
      '',
      'Para remover um: *desconectar aparelho 1*',
      'Para remover todos: *desconectar todos os aparelhos*',
    ].join('\n');
  }

  // O que chega pelo WhatsApp de quem já tem conta: o código do aplicativo e a lista de aparelhos.
  async function process(phone, session, text) {
    const tag = sessionTag(session);
    const [, first, second] = String(text || '').match(CODE) || [];
    const command = normalizedCommand(text);

    if (first) {
      if (tooManyTries(String(phone))) {
        return 'Foram muitas tentativas seguidas. Espere dez minutos e gere um código novo no aplicativo.';
      }

      const entry = await read(`${CODES}/${hashOf(`${first}${second}`)}`);
      const record = alive(entry) ? await read(`${ROOT}/${entry.id}`) : null;

      if (!record || record.estado !== 'aguardando' || !alive(record)) {
        return 'Esse código não vale mais. Abra o aplicativo e gere outro: ele dura dez minutos.';
      }

      return {
        message: [
          '📱 *Pedido para entrar na sua conta pelo aplicativo*',
          `Aparelho: *${record.aparelho}*`,
          '',
          'Foi você que abriu o aplicativo agora? Responda *sim* para liberar.',
          'Se alguém pediu esse código por mensagem ou por ligação, responda *não*: quem entra vê todos os seus dados.',
        ].join('\n'),
        pendingAction: { pareamento: entry.id, tipo: 'device_link' },
      };
    }

    if (LIST.test(command)) {
      return await devicesMessage(tag);
    }

    if (REMOVE_ALL.test(command)) {
      const removed = await deviceSessions.revokeAll(tag);

      if (removed) {
        await audit?.record(tag, 'aparelhos_removidos', { detalhe: `${removed}` });
      }

      return removed ? 'Pronto: nenhum aparelho está mais conectado. Só este WhatsApp continua com acesso.' : 'Nenhum aparelho estava conectado.';
    }

    const [, position] = command.match(REMOVE_ONE) || [];

    if (position) {
      const device = (await deviceSessions.list(tag))[Number(position) - 1];

      if (!device) {
        return `Não achei o aparelho ${position}. Veja a lista: *meus aparelhos*`;
      }

      await deviceSessions.revoke(tag, device.id);
      await audit?.record(tag, 'aparelho_removido', { detalhe: device.aparelho });

      return `Pronto, *${device.aparelho}* não acessa mais a sua conta.`;
    }

    return null;
  }

  // A resposta ao "foi você?". O sim libera o pedido para a conta de quem respondeu, e de mais ninguém.
  async function answer({ no, pending, phone, session, yes }) {
    const id = String(pending?.pareamento || '');
    const tag = sessionTag(session);

    if (!yes && !no) {
      return null;
    }

    const result = await transaction(ref(db, `${ROOT}/${id}`), (record) => {
      if (!record || record.estado !== 'aguardando' || !alive(record)) {
        return undefined;
      }

      return yes
        ? { ...record, aprovadoEm: now().toISOString(), estado: 'aprovado', phone: String(phone).replace(/\D/g, ''), tag }
        : { ...record, estado: 'recusado' };
    });

    if (!result.committed) {
      return 'Esse pedido já venceu. Se era você, gere um código novo no aplicativo.';
    }

    if (no) {
      await audit?.record(tag, 'aparelho_recusado', { detalhe: result.snapshot.val().aparelho });

      return 'Recusado: ninguém entrou na sua conta. Não envie códigos como esse para outras pessoas.';
    }

    return [
      'Liberado ✅ O aplicativo vai abrir com a sua conta em instantes.',
      'Para ver ou remover aparelhos: *meus aparelhos*',
    ].join('\n');
  }

  // Um registro por número. Reemitir substitui o anterior e o contador vale em todas as instâncias.
  // O WhatsApp de contas antigas não tem o nono dígito, e a pessoa digita o número com ele: o PIN é do número, com ou
  // sem o 9.
  const pinPath = (phone) => 'plataforma/pins/' + hashOf(phoneKey(phone));
  // O número do jeito que a conta o guarda, entre as duas formas em que ele pode ter sido digitado.
  async function ownerOf(typed, tag) {
    for (const phone of phoneVariants(`+${typed}`).variants || []) {
      const session = await getSession(phone);

      if (hasValidAccessSession(session) && sessionTag(session) === tag) {
        return phone;
      }
    }

    return null;
  }

  // Devolve { pin } ou { error: 'no_account' | 'wait' }. Quem escreve a mensagem é src/platform/app-access.js.
  async function issuePin(phone, session) {
    if (!hasValidAccessSession(session) || !/^\d{10,15}$/.test(phone)) {
      return { error: 'no_account' };
    }

    const pin = String(randomInt(100000000)).padStart(8, '0');
    const salt = newToken();
    const at = now().getTime();
    const result = await transaction(ref(db, pinPath(phone)), (old) => {
      if (old && at - old.at < 60000) return undefined;
      return { at, salt, digest: hashOf(salt + pin), tag: sessionTag(session), attempts: 0 };
    });

    return result.committed ? { pin } : { error: 'wait' };
  }

  async function redeemPin({ phone, pin, device }) {
    if (typeof phone !== 'string' || !/^\d{10,15}$/.test(phone) || typeof pin !== 'string' || !/^\d{8}$/.test(pin)) return null;
    const path = pinPath(phone);
    const current = await read(path);
    if (!current?.digest) return null;
    const result = await transaction(ref(db, path), (record) => {
      if (!record?.digest || record.salt !== current.salt || now().getTime() - record.at >= 300000) return undefined;
      if (sameHash(record.digest, record.salt + pin)) return { at: record.at, used: true };
      return record.attempts + 1 >= MAX_TRIES ? { at: record.at } : { ...record, attempts: record.attempts + 1 };
    });
    if (!result.committed || !result.snapshot.val()?.used) return null;
    const tag = current.tag;
    const owner = await ownerOf(phone, tag);
    if (!owner) return null;
    const aparelho = deviceName(device);
    const created = await deviceSessions.create({ canal: 'app', device: aparelho, phone: owner, tag });
    await audit?.record(tag, 'aparelho_conectado', { canal: 'app', detalhe: aparelho });
    // No código APP-123456 a pessoa respondeu "sim" no WhatsApp. Aqui foi só o PIN: ela fica sabendo na hora.
    void Promise.resolve(onPinLogin({ device: created.aparelho, phone: owner, tag })).catch(() => {});
    return created.token;
  }

  return { answer, claim, issuePin, process, redeemPin, start };
}

module.exports = { CODE, CODES, ROOT, TTL_MS, createDevicePairing };
