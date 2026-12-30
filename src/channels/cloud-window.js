'use strict';

const { phoneHash } = require('../bot/phone');

// A janela de atendimento da API oficial: texto livre só vai para quem escreveu ao bot nas últimas 24 horas. Fora dela,
// a Meta aceita apenas modelos aprovados. Quem nunca escreveu, ou de quem não se sabe, está fora.
//
//   plataforma/janelasWhatsapp/{resumo do telefone}   { ultimaEm, chamadoEm? }
//
// `ultimaEm` é a última mensagem da pessoa. `chamadoEm` é quando saiu um modelo que só pede para ela abrir a conversa,
// e deixa de valer assim que ela escreve.
const NODE = 'plataforma/janelasWhatsapp';
const HOUR = 60 * 60 * 1000;
// Uma folga antes das 24 horas: o relógio daqui e o da Meta podem não bater.
const WINDOW_MS = 24 * HOUR - 5 * 60 * 1000;
// Gravar a cada mensagem pesaria no banco. Depois de um reinício, a janela pode parecer até uma hora menor, nunca maior.
const SAVE_EVERY_MS = HOUR;
// Quem não respondeu a um chamado, ou não pode receber modelos, não é procurado de novo tão cedo.
const CALL_AGAIN_MS = 7 * 24 * HOUR;
// Modelo recusado por outro motivo, ou que pode ter saído sem a Meta responder: repetir logo incomoda e custa.
const HOLD_MS = 24 * HOUR;
const PURGE_EVERY_MS = 6 * HOUR;

function createWindowTracker({ db = null, firebaseOps = null, now = () => Date.now() } = {}) {
  const people = new Map();
  let purgedAt = 0;

  const isInside = ({ heardAt }) => now() - heardAt < WINDOW_MS;
  const isCalled = ({ calledAt, heardAt }) => calledAt > heardAt && now() - calledAt < CALL_AGAIN_MS;
  const isOnHold = ({ heldUntil = 0 }) => now() < heldUntil;
  const isOver = (person) => !isInside(person) && !isCalled(person) && !isOnHold(person);
  const fromSaved = (saved) => ({ calledAt: Date.parse(saved?.chamadoEm) || 0, heardAt: Date.parse(saved?.ultimaEm) || 0 });
  const iso = (at) => new Date(at).toISOString();
  const nodeOf = ({ hash }) => firebaseOps.ref(db, `${NODE}/${hash}`);

  function personOf(phone) {
    const hash = phoneHash(phone);

    if (!people.has(hash)) {
      people.set(hash, { calledAt: 0, hash, heardAt: 0, heldUntil: 0, latest: '', savedAt: 0 });
    }

    return people.get(hash);
  }

  // Uma falha do banco aqui não pode atrasar nem impedir a resposta a quem escreveu.
  async function save(person, values) {
    try {
      if (db) {
        await firebaseOps.update(nodeOf(person), values);
      }
    } catch {
      console.warn('⚠️ A janela de atendimento de uma pessoa não foi gravada.');
    }
  }

  // A pessoa escreveu. `at` é a hora da Meta, em milissegundos: uma mensagem que chega atrasada não reabre a janela.
  function heard(phone, at, messageId) {
    const person = personOf(phone);
    const moment = Math.min(at, now());

    if (moment >= person.heardAt) {
      Object.assign(person, { heardAt: moment, latest: messageId });

      if (moment - person.savedAt >= SAVE_EVERY_MS) {
        person.savedAt = moment;
        void save(person, { ultimaEm: iso(moment) });
      }
    }

    if (now() - purgedAt >= PURGE_EVERY_MS) {
      purgedAt = now();
      void purge().catch(() => console.warn('⚠️ As janelas de atendimento vencidas não foram apagadas.'));
    }
  }

  // Depois de um reinício, quem sabe é o banco.
  async function recall(phone) {
    const person = personOf(phone);

    if (!isInside(person) && db) {
      const saved = fromSaved((await firebaseOps.get(nodeOf(person))).val());

      person.calledAt = Math.max(person.calledAt, saved.calledAt);
      person.heardAt = Math.max(person.heardAt, saved.heardAt);
    }

    return person;
  }

  const isOpen = async (phone) => isInside(await recall(phone));

  // A Meta disse que a janela está fechada. `at` é a hora da notícia: se a pessoa escreveu depois, vale a mensagem dela.
  async function close(phone, at = now()) {
    const person = personOf(phone);

    if (at > person.heardAt) {
      Object.assign(person, { heardAt: 0, savedAt: 0 });
      await save(person, { ultimaEm: null });
    }
  }

  // Um chamado por vez. `send` envia e diz se saiu; null quando a pessoa já foi chamada e ainda não escreveu.
  async function callOnce(phone, send) {
    const person = await recall(phone);

    if (isCalled(person)) {
      return null;
    }

    // Marcado antes do envio: outro aviso para a mesma pessoa, no mesmo instante, não a chama de novo.
    person.calledAt = now();

    const sent = await send();

    if (sent.ok) {
      await save(person, { chamadoEm: iso(person.calledAt) });
    } else {
      person.calledAt = 0;
    }

    return sent;
  }

  const isHeld = (phone) => isOnHold(personOf(phone));

  // Nenhum modelo para esta pessoa por um tempo. Fica só na memória: um reinício libera uma tentativa.
  function hold(phone, isPersonal) {
    personOf(phone).heldUntil = now() + (isPersonal ? CALL_AGAIN_MS : HOLD_MS);
  }

  // A pessoa já mandou outra mensagem depois desta?
  function hasNewer(phone, messageId) {
    const { latest } = personOf(phone);

    return Boolean(latest) && latest !== messageId;
  }

  // Quem está fora da janela não precisa de registro: não ter um já quer dizer isso.
  async function purge() {
    [...people.values()].filter(isOver).forEach(({ hash }) => people.delete(hash));

    const saved = db ? (await firebaseOps.get(firebaseOps.ref(db, NODE))).val() || {} : {};
    // Quem voltou a escrever enquanto a lista era lida está na memória, e o registro novo não pode ser apagado.
    const old = Object.keys(saved).filter((hash) => !people.has(hash) && isOver(fromSaved(saved[hash])));

    if (old.length) {
      await firebaseOps.update(firebaseOps.ref(db), Object.fromEntries(old.map((hash) => [`${NODE}/${hash}`, null])));
    }
  }

  return { callOnce, close, hasNewer, heard, hold, isHeld, isOpen };
}

module.exports = { CALL_AGAIN_MS, HOLD_MS, NODE, SAVE_EVERY_MS, WINDOW_MS, createWindowTracker };
