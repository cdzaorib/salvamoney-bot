'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { normalizedCommand } = require('../bot/finance-utils');
const { hasValidAccessSession, sessionTag, userPath } = require('../bot/user-data');

const ROOT = 'painelAcessos';
const TTL_HOURS = 2;
const TOKEN = /^[\w-]{43}$/;
const NAME = '(?:o )?(?:link (?:do|de|para o|pro) )?(?:meu )?(?:painel|dashboard)(?: (?:do bot|do salvamoney|financeiro))?';
const OPEN = new RegExp(`^(?:(?:me )?(?:abr[ae]|abrir|acessar|entrar no|envi[ae]r?|mand[ae]r?|mostr[ae]r?|quero(?: ver| abrir)?|ver) )?${NAME}$`);
const CLOSE = new RegExp(`^(?:fech[ae]r?|cancel[ae]r?|desativ[ae]r?|sair d[oe]) ${NAME}$`);

function hashOf(token) {
  return createHash('sha256').update(token).digest('hex');
}

// O link do painel leva um segredo sorteado, e o banco guarda só o resumo dele. Cada pessoa
// tem um link por vez: pedir outro cancela o anterior, e sair da conta no WhatsApp também.
function createPanelAccess({ baseUrl = '', db, firebaseOps, getSession, now = () => new Date() }) {
  const { get, ref, update } = firebaseOps;

  async function read(path) {
    return (await get(ref(db, path))).val();
  }

  async function replaceAccess(tag, access) {
    const token = randomBytes(32).toString('base64url');
    const previous = await read(`${userPath(tag)}/painel/acesso`);

    await update(ref(db), {
      ...(previous ? { [`${ROOT}/${previous}`]: null } : {}),
      ...(access ? { [`${ROOT}/${hashOf(token)}`]: access } : {}),
      [`${userPath(tag)}/painel/acesso`]: access ? hashOf(token) : null,
    });

    return token;
  }

  async function createLink(session, phone) {
    const tag = sessionTag(session);
    const expiraEm = new Date(now().getTime() + TTL_HOURS * 3600000).toISOString();

    // Depois do "#" o navegador não envia ao servidor: o segredo não aparece em nenhum log.
    return `${baseUrl}/painel#${await replaceAccess(tag, { expiraEm, phone, tag })}`;
  }

  async function sessionFor(token) {
    const access = TOKEN.test(token) ? await read(`${ROOT}/${hashOf(token)}`) : null;

    if (!(Date.parse(access?.expiraEm) > now().getTime())) {
      return null;
    }

    const session = await getSession(access.phone);

    return hasValidAccessSession(session) && sessionTag(session) === access.tag ? { ...session, phone: access.phone } : null;
  }

  async function close(session) {
    await replaceAccess(sessionTag(session), null);
  }

  async function process(session, phone, text) {
    const command = normalizedCommand(text);

    if (CLOSE.test(command)) {
      await close(session);

      return 'Pronto, o link do painel não abre mais. Para receber outro: *painel*.';
    }

    if (!OPEN.test(command)) {
      return null;
    }

    if (!baseUrl) {
      return 'O painel ainda não está pronto para abrir.';
    }

    return [
      '📊 *Seu painel*',
      await createLink(session, phone),
      '',
      `Este link é só seu e vale por ${TTL_HOURS} horas. Não encaminhe para ninguém.`,
      'Para cancelar antes: *fechar painel*.',
    ].join('\n');
  }

  return { close, process, sessionFor };
}

module.exports = { ROOT, createPanelAccess };
