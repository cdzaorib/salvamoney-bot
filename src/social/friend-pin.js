'use strict';

const crypto = require('node:crypto');
const { saidAmounts } = require('../bot/amount-text');
const { userPath } = require('../bot/user-data');
const { normalizeAccessTag } = require('../services/user-service');

// O PIN de amizade é um convite, não uma chave: serve só para outra pessoa achar a conta e pedir amizade.
// Não entra em conta nenhuma, não mostra dado financeiro e vale até a pessoa trocar. O PIN de acesso (só
// números, uso único, poucos minutos) é de outra parte do sistema e nunca se mistura com este.
//
//   pinsAmizade/{PIN}                                { tag, em }          de quem é cada PIN
//   grupos/SALVAMONEY/usuarios/{tag}/pinAmizade      { codigo, criadoEm } o PIN atual da pessoa
//
// Um PIN só vale quando os dois lados concordam: assim o antigo para de funcionar na hora da troca,
// mesmo que a limpeza do índice não chegue a acontecer.
const ROOT = 'pinsAmizade';
const PREFIX = 'SM';
const SIZE = 6;
// Sem 0/O e 1/I/L, que se confundem na leitura, e sem vogais, para o sorteio não formar palavras.
const ALPHABET = '23456789BCDFGHJKMNPQRSTVWXYZ';
const ATTEMPTS = 20;

const CODE = new RegExp(`(?<![\\p{L}\\p{N}])${PREFIX}[\\s–—-]*([${ALPHABET}]{${SIZE}})(?![\\p{L}\\p{N}])`, 'iu');
const BARE = new RegExp(`(?<![\\p{L}\\p{N}-])([${ALPHABET}]{${SIZE}})(?![\\p{L}\\p{N}])`, 'iu');
// "SM-" seguido de outra coisa: a pessoa quis escrever um PIN, mas ele está incompleto ou com letra errada.
const LOOKS_LIKE = new RegExp(`(?<![\\p{L}\\p{N}])${PREFIX}\\s*[–—-]\\s*([\\p{L}\\p{N}]{2,12})(?![\\p{L}\\p{N}])`, 'iu');

const isMixed = (code) => /\d/.test(code) && /[A-Z]/.test(code);
const format = (code) => `${PREFIX}-${code}`;

// O PIN que está no texto: { pin }, { malformed: true } ou null. Sem o "SM", as seis posições só contam
// quando quem chamou sabe que a pessoa está falando de um PIN (`bare`), e com letra e número juntos.
function readFriendPin(text, { bare = false } = {}) {
  const typed = String(text || '');
  const [, code] = typed.match(CODE) || (bare ? typed.match(BARE) : null) || [];

  if (code && isMixed(code.toUpperCase())) {
    return { pin: format(code.toUpperCase()) };
  }

  return LOOKS_LIKE.test(typed) ? { malformed: true } : null;
}

const normalizeFriendPin = (typed) => readFriendPin(typed, { bare: true })?.pin || '';

function createFriendPins({ db, firebaseOps, now = () => new Date(), randomInt = crypto.randomInt }) {
  const { get, ref, transaction, update } = firebaseOps;
  const read = async (path) => (await get(ref(db, path))).val();
  const ownPath = (tag) => `${userPath(tag)}/pinAmizade`;

  function draw() {
    let code = '';

    // Pelo menos uma letra e um número, e nada que a conversa leia como dinheiro ("…69K" seria 69 mil): um PIN nunca
    // parece um valor nem uma palavra.
    while (!isMixed(code) || saidAmounts(code) !== code) {
      code = Array.from({ length: SIZE }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    }

    return format(code);
  }

  // Separa um PIN que ninguém tem. O sorteio repetido é descartado dentro da própria gravação.
  async function reserve(tag, em) {
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const pin = draw();
      const { committed } = await transaction(ref(db, `${ROOT}/${pin}`), (current) => (current ? undefined : { em, tag }));

      if (committed) {
        return pin;
      }
    }

    throw new Error('Não foi possível gerar um PIN de amizade agora.');
  }

  const release = async (pin) => await update(ref(db), { [`${ROOT}/${pin}`]: null });
  const view = (record) => ({ createdAt: record.criadoEm, pin: record.codigo });

  // O PIN da pessoa. Quem já tinha conta antes de o PIN existir ganha o seu na primeira vez que precisar dele.
  async function ensure(rawTag) {
    const tag = normalizeAccessTag(rawTag);

    if (!tag) {
      return null;
    }

    const current = await read(ownPath(tag));

    if (current?.codigo) {
      // Uma queda entre as duas gravações deixaria o PIN sem dono: a leitura seguinte conserta.
      if (normalizeAccessTag(await read(`${ROOT}/${current.codigo}/tag`)) !== tag) {
        await transaction(ref(db, `${ROOT}/${current.codigo}`), (owner) => (owner ? undefined : { em: current.criadoEm, tag }));
      }

      return view(current);
    }

    const criadoEm = now().toISOString();
    const codigo = await reserve(tag, criadoEm);
    // Dois pedidos ao mesmo tempo não criam dois PINs: vale o primeiro que gravou.
    const { committed, snapshot } = await transaction(ref(db, ownPath(tag)), (value) => (value?.codigo ? undefined : { codigo, criadoEm }));

    if (!committed) {
      await release(codigo);
    }

    return view(snapshot.val());
  }

  // Um PIN novo. O anterior para de funcionar na mesma gravação (resolve confere o registro da pessoa); as amizades
  // continuam como estão. A troca é uma só por vez: cada uma sabe qual PIN substituiu, e nenhum fica sem dono.
  async function regenerate(rawTag) {
    const tag = normalizeAccessTag(rawTag);

    if (!tag) {
      return null;
    }

    const criadoEm = now().toISOString();
    const codigo = await reserve(tag, criadoEm);
    let previous = null;

    await transaction(ref(db, ownPath(tag)), (value) => {
      previous = value?.codigo || null;

      return { codigo, criadoEm };
    });

    if (previous) {
      await release(previous);
    }

    return view({ codigo, criadoEm });
  }

  // De quem é este PIN. Devolve null para o que não existe e para o que já foi trocado.
  async function resolve(typed) {
    const pin = normalizeFriendPin(typed);
    const tag = pin ? normalizeAccessTag(await read(`${ROOT}/${pin}/tag`)) : '';

    return tag && (await read(`${ownPath(tag)}/codigo`)) === pin ? tag : null;
  }

  // O que este módulo guarda fora dos dados da pessoa, para apagar junto com a conta.
  async function deletionPaths(rawTag) {
    const tag = normalizeAccessTag(rawTag);
    const codigo = tag ? await read(`${ownPath(tag)}/codigo`) : null;

    return codigo ? { [`${ROOT}/${codigo}`]: null } : {};
  }

  return { deletionPaths, ensure, regenerate, resolve };
}

module.exports = { ALPHABET, ROOT, createFriendPins, normalizeFriendPin, readFriendPin };
