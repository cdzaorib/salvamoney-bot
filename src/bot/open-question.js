'use strict';

const { normalizedCommand } = require('./finance-utils');

// ─── RESPOSTAS CURTAS ─────────────────────────────────────
const wordsOf = (main, extra) => new RegExp(`^(?=.*\\b(?:${main})\\b)(?:(?:${main}|${extra})(?: |$))+$`);
const YES = wordsOf(
  'sim|s|ss|yes|claro(?: que)?|isso|pode|quero|aham|uhum|positivo|confirm(?:o|ado|ar)|com certeza|bora|vamos|anot[ae]|lanc[ae]|salva',
  'ai|eu|la|mesmo|ser|anotar|atualizar|colocar|criar|fazer|gravar|guardar|lancar|mandar|mudar|salvar|separar',
);
// "Ok" e "beleza" só respondem quando a pergunta foi a última coisa dita. Depois disso, é conversa.
const AGREED = wordsOf('ok|okay|certo|certinho|beleza|blz|fechou|fechado|combinado|joia|tranquilo|demorou|perfeito|show|exato|exatamente|correto|confere|(?:esta?|ta|tudo) (?:bom|bem|certo|otimo)', 'ai|entao|isso|por mim|sim');
const NO = /^(?:nao|n|nn|nao nao|nao quero|nao precisa|(?:acho )?melhor nao|claro que nao|de jeito nenhum|nem pensar|negativo)$/;
const LEAVE = /^(?:cancelar?|desist(?:ir|i|o)|esquece(?: isso)?|deixa(?: (?:para|pra) la| quieto| assim)?)$/;
const LATER = /^(?:depois(?: eu (?:vejo|respondo|decido))?|mais tarde|outra hora|outro dia|agora nao|hoje nao|nao agora|por enquanto nao|ainda nao|nao ainda)$/;
const UNSURE = /^(?:talvez|acho que (?:sim|nao)|sei la|nao (?:sei|lembro|tenho certeza)|tanto faz|depende|qualquer (?:um|uma)|h[mu]+)$/;

// "Sim! 👍", "isso mesmo" e "pode lançar" dizem a mesma coisa.
function readAnswer(text, { justAsked = true } = {}) {
  const plain = normalizedCommand(String(text || '')
    .replace(/👍/gu, ' sim ').replace(/👎/gu, ' não ')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f,;!.]+/gu, ' '));
  const later = LATER.test(plain);
  const leave = LEAVE.test(plain);
  const sure = YES.test(plain);

  const agreed = AGREED.test(plain);

  return { agreed, later, leave, no: NO.test(plain) || later || leave, sure, text, yes: sure || (justAsked && agreed) };
}

// O jeito de digitar no WhatsApp, escrito por extenso: "n fui nao" é "não fui", e em "blz, aceito" e "eu? nem fui" a resposta é o que
// vem depois. O "não" do começo só sai quando o resto diz o que não foi ("não, foi 50"): em "não, pode deixar", ele é a resposta.
const TYPED = { eh: 'é', n: 'não', num: 'não', oq: 'o que', oque: 'o que', pq: 'porque', q: 'que', tava: 'estava', vc: 'você', vcs: 'vocês' };
const OPENS = /^(?:(?:ah+|aff|beleza|blz|certo|claro|demorou|eita|epa|entendi|nossa|okay|ok|opa|ops|oxe|oxi|perfeito|poxa|putz|show|t[aá] (?:bom|certo)|top|tudo bem|u[eé]|uai|vish|vixe)(?:[\s,.!?;:]+)|(?:eu|mas|olha|sim|t[áa]|mano|cara)[,.!?;:]+\s*|n[aã]o[,.!?;:]+\s*(?=.*\d|(?:eu )?(?:n[aã]o|nem)\s))(?=\S)/i;

function inFull(text) {
  let plain = String(text || '').replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]+/gu, ' ').replace(/\p{L}+/gu, (word) => TYPED[word.toLowerCase()] || word)
    .replace(/\s+/g, ' ').trim();

  while (OPENS.test(plain)) {
    plain = plain.replace(OPENS, '');
  }

  return plain.replace(/^((?:eu )?(?:n[aã]o|nem) .+?),? n[aã]o([.!]*)$/i, '$1$2');
}

// Lê a mensagem por extenso e, se ninguém entendeu, como ela foi escrita.
function readAsSaid(read, text, said = readAnswer(text)) {
  const plain = inFull(text);

  return (plain && plain !== text ? read(plain, readAnswer(plain)) : null) || read(text, said);
}

// Uma resposta que não abre assunto nenhum: só faz sentido junto da pergunta.
function isShortAnswer(text) {
  const { no, yes } = readAnswer(text);

  return no || yes || UNSURE.test(normalizedCommand(text));
}

// ─── A PERGUNTA EM ABERTO ─────────────────────────────────
const MAX_MESSAGES = 3;
const NUMBERED = /^\*?\d{1,2}\. /m;
const BARE_NUMBER = /^(?:(?:o|a|item|numero|opcao) )*\d{1,2}[ªº]?$/;

// Só a pergunta, com as opções dela. Sem pergunta no texto, vale a mensagem inteira.
function questionOf(message) {
  const blocks = String(message || '').split('\n\n');
  const at = blocks.findLastIndex((block) => block.includes('?'));

  return blocks.slice(Math.max(at, 0)).join('\n\n');
}

// Acompanha a pergunta que o bot deixou na conversa. Repete quando a resposta não serve e
// esquece quando a pessoa já está falando de outra coisa: um "sim" solto não pode valer para
// uma pergunta antiga. A contagem fica só na memória, e o prazo da pergunta fica na sessão.
function createOpenQuestion({ getSession, now = () => new Date(), saveSession }) {
  const waiting = new Map();

  function stateOf(phone, pending) {
    const state = waiting.get(phone);

    return state?.expiresAt === pending.expiresAt ? state : { expiresAt: pending.expiresAt, messages: 0, moved: false };
  }

  // Lê a resposta para a pergunta em aberto. Depois de outro assunto, um "sim" ou um "ok" pode ser de
  // outra conversa: o bot mostra a pergunta de novo em vez de lançar, ou de responder "combinado" sem
  // ter feito nada. O "não" só preocupa quando também grava alguma coisa, e um número solto, quando a
  // última resposta foi uma lista numerada: "1" pode ser o primeiro item, e não um real.
  function read(phone, pending, text, { noSaves = false } = {}) {
    const { listed = false, moved } = stateOf(phone, pending);
    const answer = readAnswer(text, { justAsked: !moved });
    const { agreed, later, leave, no, sure } = answer;
    const isItem = listed && BARE_NUMBER.test(normalizedCommand(text));

    return { ...answer, justAsked: !moved, unclear: moved && !later && !leave && (sure || agreed || isItem || (no && noSaves)) };
  }

  // A pergunta foi a última coisa dita na conversa?
  const isLast = (phone, pending) => !stateOf(phone, pending).moved;

  // O bot acabou de falar da pergunta outra vez, então a próxima mensagem ainda pode ser a resposta.
  function keep(phone, pending) {
    waiting.set(phone, { ...stateOf(phone, pending), kept: true });
  }

  // A IA respondeu no meio da pergunta: ela volta por último, e o "sim" seguinte é a resposta a ela. Depois de
  // algumas mensagens sem resposta, a pergunta deixa de voltar e é esquecida como as outras.
  function remind(phone, pending) {
    if (stateOf(phone, pending).messages + 1 >= MAX_MESSAGES) {
      return null;
    }

    keep(phone, pending);

    return pending.pergunta;
  }

  async function repeat(phone, { onlyIfLast = false } = {}) {
    const pending = (await getSession(phone))?.pendingAction;

    if (!pending?.pergunta || !(Date.parse(pending.expiresAt) > now().getTime())) {
      return null;
    }

    const { messages, moved } = stateOf(phone, pending);

    if (messages >= MAX_MESSAGES || (onlyIfLast && moved)) {
      return null;
    }

    keep(phone, pending);

    return `🤔 ${moved ? `${pending.resumo ? '*Ainda não fiz nada.* ' : ''}Só para eu não errar, é sobre isto?` : 'Não entendi. Esta pergunta ficou em aberto:'}\n\n${pending.pergunta}\n\nPara deixar para lá, responda *cancelar*.`;
  }

  // Chamado depois de cada mensagem da pessoa, com a pergunta que estava aberta antes dela e o que o bot respondeu.
  async function afterMessage(phone, before, reply = '') {
    const { pendingAction: pending, ...rest } = (before && await getSession(phone)) || {};

    if (!pending || JSON.stringify(pending) !== JSON.stringify(before)) {
      waiting.delete(phone);
      return;
    }

    const { expiresAt, kept = false, messages } = stateOf(phone, pending);

    if (kept || messages + 1 < MAX_MESSAGES) {
      waiting.set(phone, { expiresAt, listed: !kept && NUMBERED.test(String(reply || '')), messages: messages + 1, moved: !kept });
      return;
    }

    waiting.delete(phone);
    await saveSession(phone, rest);
  }

  return { afterMessage, isLast, keep, read, remind, repeat };
}

module.exports = { createOpenQuestion, inFull, isShortAnswer, questionOf, readAnswer, readAsSaid };
