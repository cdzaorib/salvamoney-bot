'use strict';

const { userPath } = require('../bot/user-data');

// Um aviso que espera resposta ("Carlos dividiu uma conta com você: 1. Aceitar 2. Recusar") chega no meio da
// conversa de outra pessoa. Aqui fica o que é preciso para a resposta achar o caminho de volta:
//
//   usuarios/{tag}/avisosAbertos/{chave}   { em, id, tipo, acoes, itens?, mensagem?, novo? }
//
// `acoes` são as opções na ordem em que foram mostradas: o "2" vale para o que a pessoa leu, mesmo que as opções
// de agora sejam outras. `mensagem` é o id da mensagem do WhatsApp, para quem responde citando o aviso. `novo` diz que a pessoa ainda
// não escreveu nada desde que ele chegou: é a ele que um "1" ou um "sim" responde. O que está ou não esperando
// resposta quem sabe é cada assunto (o convite, a cobrança). `itens` são as cobranças de que o aviso falou. Isto é
// só o endereço.
const NODE = 'avisosAbertos';
const KEEP_MS = 45 * 24 * 60 * 60 * 1000;
const keyOf = (kind, id) => `${kind}_${String(id).replace(/[.#$[\]/\s]/g, '_')}`;
// O aplicativo e o WhatsApp são duas telas: o que uma acabou de mostrar não é a última coisa dita na outra.
const placeOf = (tag, channel) => (channel === 'app' ? `${tag}@app` : tag);

function createInbox({ db, firebaseOps, hasOpenQuestion = async () => false, notify, now = () => new Date(), userData }) {
  const { ref, update } = firebaseOps;
  // Os avisos novos de cada conversa. Depois de um reinício, a primeira mensagem de cada pessoa lê os dela do banco.
  const unanswered = new Map();

  async function list(tag) {
    const saved = (await userData.readChild(tag, NODE)) || {};

    return Object.entries(saved).map(([key, notice]) => ({ ...notice, key }));
  }

  // Envia o aviso com as opções. Quem está no meio de outra pergunta recebe as opções em palavras, sem
  // números: "1" continua respondendo só à pergunta que já estava aberta. `params` são os dados do aviso (quem, valor,
  // conta) para um modelo aprovado. Devolve o que o canal respondeu: { id, ok, reason? }.
  async function ask(person, { id, itens = null, kind, options, params = null, text }) {
    const key = keyOf(kind, id);
    const busy = await hasOpenQuestion(person.phone).catch(() => false);
    const choices = options.map(({ label, say }, index) => (busy ? `• ${label}: *${say}*` : `${index + 1}. ${label}`));
    const em = now().toISOString();
    const old = (await list(person.tag)).filter((notice) => Date.parse(notice.em) < now().getTime() - KEEP_MS);

    await update(ref(db), {
      ...Object.fromEntries(old.map((notice) => [`${userPath(person.tag)}/${NODE}/${notice.key}`, null])),
      [`${userPath(person.tag)}/${NODE}/${key}`]: { acoes: options.map(({ action }) => action), em, id, tipo: kind, ...(itens ? { itens } : {}) },
    });

    const sent = await notify.tracked(person.phone, [text, '', ...choices].join('\n'), {
      buttons: options.map(({ action, label }) => ({ id: `${kind}:${id}:${action}`, title: label })),
      ...(params ? { params } : {}),
      text,
    });

    if (sent.ok) {
      unanswered.get(person.tag)?.add(key);
      await update(ref(db, `${userPath(person.tag)}/${NODE}/${key}`), { ...(sent.id ? { mensagem: sent.id } : {}), novo: true });
    }

    return sent;
  }

  // A pessoa mandou uma mensagem. Devolve os avisos que tinham chegado desde a anterior, que são aqueles a que
  // esta pode estar respondendo; daqui em diante eles deixam de ser a última coisa dita.
  async function heard(tag, channel) {
    const place = placeOf(tag, channel);
    const inApp = channel === 'app';
    const known = unanswered.get(place);

    unanswered.set(place, new Set());

    const fresh = known || new Set(inApp ? [] : (await list(tag)).filter(({ novo }) => novo).map(({ key }) => key));

    if (fresh.size && !inApp) {
      await update(ref(db), Object.fromEntries([...fresh].map((key) => [`${userPath(tag)}/${NODE}/${key}/novo`, null])));
    }

    return fresh;
  }

  // O aviso foi mostrado de novo dentro da conversa: a próxima resposta curta é para ele.
  async function shown(tag, channel, kind, id, options = []) {
    const key = keyOf(kind, id);

    unanswered.set(placeOf(tag, channel), new Set([key]));

    if (options.length && (await userData.readChild(tag, `${NODE}/${key}`))) {
      await update(ref(db), { [`${userPath(tag)}/${NODE}/${key}/acoes`]: options.map(({ action }) => action) });
    }
  }

  async function close(tag, kind, id) {
    const key = keyOf(kind, id);

    unanswered.get(tag)?.delete(key);
    unanswered.get(placeOf(tag, 'app'))?.delete(key);
    await update(ref(db), { [`${userPath(tag)}/${NODE}/${key}`]: null });
  }

  // O aviso citado na resposta ("responder" do WhatsApp), pelo id da mensagem.
  async function quoted(tag, messageId) {
    const notice = messageId ? (await list(tag)).find(({ mensagem }) => mensagem === messageId) : null;

    return notice ? { id: notice.id, kind: notice.tipo } : null;
  }

  // Os avisos de um assunto que ainda não foram respondidos.
  const open = async (tag, kind) => (await list(tag)).filter(({ tipo }) => tipo === kind);

  return { ask, close, heard, open, quoted, shown };
}

module.exports = { createInbox, keyOf };
