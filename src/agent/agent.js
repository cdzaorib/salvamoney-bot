'use strict';

const { hideLinks } = require('../ai/link-guard');
const { redactSecrets, redactText, restorePlaceholders } = require('../ai/privacy');
const { getContext } = require('../ai/request-context');
const { factsMessage } = require('../bot/money-facts');
const { sessionTag } = require('../bot/user-data');
const { hideLabels, toReread } = require('./bank-text');
const { conceptIn } = require('./concepts');
const { createFacts, readText, sameAmount } = require('./facts');
const { CONCEPT, NARRATE, STABLE, formatDay, situation } = require('./prompt');
const { checkReply, correctionNote } = require('./reply-guard');

// O laço do agente. O modelo lê a conversa, escolhe ferramentas e escreve a resposta; o servidor
// executa as ferramentas, junta os números que elas devolveram e confere a resposta antes de enviar.
//
// O que pode sair daqui, em ordem de preferência:
//   1. a resposta do modelo, conferida;
//   2. a mesma resposta refeita uma vez, quando a conferência reprova a primeira;
//   3. uma resposta mínima montada só com o que o servidor produziu (prévia de confirmação, texto do
//      motor de regras, números da pessoa);
//   4. nada (null): quem chamou cai na resposta de sempre do motor de regras.

const MAX_ROUNDS = 6;
const MIN_NARRATED = 20;
const MAX_TOOL_CALLS = 8;
const NARRATION_HISTORY = 4;
const SAID_WINDOW_MS = 24 * 60 * 60 * 1000;
const SAID_MESSAGES = 6;
const MIN_TIME_LEFT_MS = 1500;
// Com uma conversa em andamento, até "o que é amortização?" pode ser sobre o que se falava.
const TALKING_MS = 60 * 60 * 1000;
const MAX_CONCEPT_CHARS = 700;
const SUCCESS = /(?:^|\n)\s*(?:✅|💳|🗑️|↩️)/u;
const DAY_MS = 24 * 60 * 60 * 1000;

function restoreDeep(value, placeholders) {
  if (typeof value === 'string') {
    return restorePlaceholders(value, placeholders);
  }

  if (Array.isArray(value)) {
    return value.map((item) => restoreDeep(item, placeholders));
  }

  return value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, restoreDeep(item, placeholders)]))
    : value;
}

// O que o modelo relê do que o bot já disse, sem os links e sem os nomes que vieram do banco.
const rereadWithout = (labels) => ({ role, text }) => ({ content: role === 'assistant' ? hideLabels(hideLinks(text), labels) : text, role });

// O WhatsApp usa um asterisco para negrito e não tem títulos.
function tidy(text) {
  return String(text || '')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function shiftDay(iso, days) {
  return new Date(Date.parse(`${iso}T12:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

// Todo valor e percentual de `source` aparece em `reply`?
function keepsNumbers(reply, source) {
  const written = readText(reply);
  const wanted = readText(source);
  const amounts = [...written.marked, ...written.numbers];

  return wanted.marked.every((amount) => amounts.some((other) => sameAmount(other, amount))) &&
    wanted.percents.every((percent) => written.percents.includes(percent));
}

const MAX_NARRATED_CHARS = 500;
const MAX_NARRATED_LINES = 8;
const MAX_NARRATED_ITEMS = 2;
const EXACT_ANSWER = /\bSIM\b|\bCANCELAR\b|responda|envie exatamente|digite/i;
const LIST_ITEM = /^\s*(?:[•\-–▪◦]|\d{1,2}[.)])\s/;
const PRIVATE_START = /^\s*(?:🔒|📂|📦|🧠|🔑|⚠️)/u;

// Um bloco com link (o endereço do site, do painel) segue sempre como está, depois do texto.
function splitLinks(text) {
  const blocks = String(text || '').split(/\n{2,}/);
  const hasLink = (block) => /https?:\/\//i.test(block);

  return {
    body: blocks.filter((block) => !hasLink(block)).join('\n\n').trim(),
    kept: blocks.filter(hasLink).join('\n\n').trim(),
  };
}

// Só vale reescrever o que é curto e não exige leitura exata: confirmação de gasto, resposta com um
// ou dois números, aviso simples. Lista, relatório, código e pergunta com resposta marcada
// ("responda SIM") seguem como o motor de regras escreveu.
function narratable(text) {
  const content = String(text || '');
  const lines = content.split('\n').filter((line) => line.trim());

  return Boolean(content.trim()) &&
    content.length <= MAX_NARRATED_CHARS &&
    lines.length <= MAX_NARRATED_LINES &&
    lines.filter((line) => LIST_ITEM.test(line)).length <= MAX_NARRATED_ITEMS &&
    !/https?:\/\//i.test(content) &&
    !/\d{5,}/.test(content.replace(/[.,]/g, '')) &&
    // Um PIN ou um código sai como o servidor escreveu, sem passar pela IA.
    redactSecrets(content) === content &&
    !EXACT_ANSWER.test(content) &&
    !PRIVATE_START.test(content);
}

function createAgent({
  aiGateway,
  // As descrições de compras importadas, que não saem do servidor.
  bankLabels = async () => [],
  config = {},
  forbidden = () => false,
  logger = console,
  memory = null,
  now = () => new Date(),
  // Preferências de conversa que a pessoa configurou (frases curtas, escritas pelo servidor).
  preferences = async () => [],
  privacyTerms = async () => ({}),
  todayIso,
  tools,
}) {
  const settings = config.ai || {};
  const definitions = tools.definitions();

  function enabled() {
    return Boolean(aiGateway?.chat && config.features?.conversationalAi && settings.agent !== false);
  }

  function knownDays(facts, today) {
    facts.addData({ amanha: shiftDay(today, 1), hoje: today, ontem: shiftDay(today, -1) });
  }

  // O que a pessoa escreveu há pouco: é contra isso que as ferramentas conferem valores e nomes.
  function recentlySaid(remembered, text) {
    const since = now().getTime() - SAID_WINDOW_MS;
    const before = (remembered?.messages || []).filter(({ at, role }) => role === 'user' && Date.parse(at) >= since).slice(-SAID_MESSAGES);

    return [...before.map((message) => message.text), text].join('\n');
  }

  function ownName(session) {
    const first = String(session?.name || '').trim().split(/\s+/)[0];

    return first.length >= 2 ? { '[usuario]': first } : {};
  }

  // O que a conferência disse de cada resposta do modelo, para as métricas: aprovada ou o que não fechou.
  function noteChecked(task, problems) {
    aiGateway.noteQuality?.(task, 'conferidas', ...(problems.length ? problems.map(({ kind }) => kind) : ['aprovadas']));
  }

  // "O que é debênture?" fora de uma conversa: vai só a pergunta, para o modelo barato, e a explicação
  // pode ser guardada para quem perguntar o mesmo. Devolve null quando é melhor conversar.
  async function explain({ privacy, text, today }) {
    const concept = conceptIn(text);
    const question = `O que é ${concept}?`;

    // Com o nome de alguém no meio, a pergunta não é sobre um termo.
    if (!concept || redactText(question, privacy).text !== question) {
      return null;
    }

    // Conferida contra nada, e não contra os números de quem perguntou: a explicação serve para qualquer pessoa.
    const facts = createFacts();
    const problemsOf = (written) => [
      ...checkReply(written, { facts, forbidden, year: Number(today.slice(0, 4)) }).problems,
      ...(/^\W*fora\W*$/i.test(written) ? [{ kind: 'fora_do_assunto' }] : []),
      ...(written.length > MAX_CONCEPT_CHARS ? [{ kind: 'longa' }] : []),
    ];
    const result = await aiGateway.chat({
      messages: [{ cache: true, content: CONCEPT, role: 'system' }, { content: question, role: 'user' }],
      privacy,
      reusable: (written) => !problemsOf(tidy(written)).length,
      task: 'agent_concept',
    });

    if (!result.ok) {
      return null;
    }

    const written = tidy(result.message.content);
    const problems = problemsOf(written);

    if (!result.saved) {
      noteChecked('agent_concept', problems);
    }

    logger.info?.('[agente]', { guardada: Boolean(result.saved), motivo: problems[0]?.kind || null, saida: problems.length ? 'conversa' : 'explicacao' });

    return problems.length ? null : written;
  }

  function minimalReply(state) {
    if (state.preview) {
      return state.preview;
    }

    const shown = [...state.receipts, ...state.attachments];

    if (shown.length) {
      return shown.join('\n\n');
    }

    if (state.engineTexts.length) {
      return state.engineTexts[state.engineTexts.length - 1];
    }

    return state.panorama ? factsMessage(state.panorama) : null;
  }

  // Responde a uma mensagem que o motor de regras não resolveu. Devolve { text, source } ou, quando
  // não há o que enviar, { text: null, reason }.
  // `repeats`: o servidor mostra a pergunta em aberto de novo logo depois da resposta.
  async function reply({ openQuestion: asked = '', phone, repeats = false, session, text }) {
    if (!enabled()) {
      return { reason: 'desligado', text: null };
    }

    const tag = sessionTag(session);
    const today = todayIso();
    const [remembered, privacy, configured, labels] = await Promise.all([memory ? memory.load(tag) : null, privacyTerms(tag), preferences(session), bankLabels(tag)]);
    const openQuestion = hideLabels(toReread(asked), labels);
    const history = remembered?.messages || [];
    const last = history[history.length - 1];
    const deadline = now().getTime() + Number(settings.agentDeadlineMs || 45000);
    const talking = Boolean(openQuestion) || (last && now().getTime() - Date.parse(last.at) < TALKING_MS);
    const explained = talking ? null : await explain({ privacy, text, today });

    if (explained) {
      return { asks: false, did: false, reason: null, source: 'modelo', text: explained };
    }

    const facts = createFacts();

    knownDays(facts, today);
    history.forEach((message) => facts.addText(message.text, { own: message.role === 'user', written: message.role === 'assistant' }));
    (remembered?.items || []).forEach(({ texto }) => facts.addText(texto, { own: true }));
    facts.addText(text, { own: true });
    facts.addText(openQuestion);

    const state = { attachments: [], did: false, engineTexts: [], final: null, panorama: null, preview: null, receipts: [], toolCalls: 0, toolErrors: 0, toolNames: [] };
    const context = { facts, logger, phone, said: recentlySaid(remembered, text), session, text };
    const messages = [
      { cache: true, content: STABLE, role: 'system' },
      {
        content: [
          situation({ memory: remembered, openQuestion, preferences: configured, repeats, today }),
          ...(last ? [`A última mensagem guardada da conversa é de ${formatDay(String(last.at).slice(0, 10))}.`] : []),
        ].join('\n'),
        role: 'system',
      },
      ...history.map(rereadWithout(labels)),
      { content: text, role: 'user' },
    ];
    // O nome da própria pessoa também sai trocado por um marcador; ele volta na resposta.
    let placeholders = ownName(session);
    let candidate = null;
    let regenerated = false;
    let failure = null;
    let rounds = 0;

    while (rounds < MAX_ROUNDS) {
      const left = deadline - now().getTime();

      if (left < MIN_TIME_LEFT_MS) {
        failure = 'prazo';
        break;
      }

      rounds += 1;

      const result = await aiGateway.chat({
        maxWaitMs: left,
        messages,
        privacy,
        task: 'agent_chat',
        tools: definitions,
      });

      if (!result.ok) {
        failure = result.reason;
        break;
      }

      placeholders = { ...placeholders, ...(result.placeholders || {}) };

      const { message } = result;

      if (message.toolCalls?.length) {
        messages.push(message);

        for (const call of message.toolCalls) {
          state.toolCalls += 1;

          const out = state.toolCalls > MAX_TOOL_CALLS || state.final
            ? { data: { erro: 'Limite de consultas desta resposta atingido. Responda com o que já tem.' }, isError: true }
            : await tools.run({ ...call, args: restoreDeep(call.args, placeholders) }, context);

          // Só o nome da ferramenta (vocabulário fixo) e se deu erro: nada do que a pessoa escreveu vai para o log.
          state.toolNames.push(definitions.some(({ name }) => name === call.name) ? call.name : 'desconhecida');
          state.toolErrors += out.isError ? 1 : 0;
          facts.addData(out.data);
          state.did = state.did || Boolean(out.did);
          state.final = state.final || out.final || null;
          state.preview = out.preview || state.preview;

          if (out.preview) {
            facts.addText(out.preview);
          }

          if (out.attachment) {
            state.attachments.push(out.attachment);
          }

          if (out.receipt) {
            state.receipts.push(out.receipt);
          }

          if (typeof out.data?.resposta === 'string') {
            state.engineTexts.push(out.data.resposta);
          }

          if (call.name === 'panorama' && !out.isError) {
            state.panorama = out.data;
          }

          messages.push({ content: JSON.stringify(out.data ?? {}), isError: Boolean(out.isError), name: call.name, role: 'tool', toolCallId: call.id });
        }

        // O motor de regras já fez a pergunta dele à pessoa: o turno termina com o texto dele.
        if (state.final) {
          break;
        }

        continue;
      }

      const written = tidy(restorePlaceholders(message.content, placeholders));
      const verdict = checkReply(written, { did: state.did, facts, forbidden, year: Number(today.slice(0, 4)) });
      // Com uma confirmação pendente, a resposta precisa ser a pergunta, com o valor que vai ser gravado.
      const asks = !state.preview || (written.includes('?') && keepsNumbers(written, state.preview));
      const problems = [
        ...verdict.problems,
        ...(asks ? [] : [{ kind: 'sem_pergunta', note: 'Há uma mudança esperando o sim da pessoa: a resposta precisa perguntar se pode gravar, com o valor que vai ser gravado.' }]),
      ];

      noteChecked('agent_chat', problems);

      if (!problems.length) {
        candidate = written;
        break;
      }

      if (regenerated) {
        failure = 'resposta_reprovada';
        break;
      }

      regenerated = true;
      messages.push(message, { content: correctionNote(problems), role: 'user' });
    }

    if (!candidate && !state.final && !failure) {
      failure = 'muitas_rodadas';
    }

    const source = state.final ? 'motor' : candidate ? 'modelo' : 'minima';
    const answer = state.final || (candidate ? [candidate, ...state.attachments].join('\n\n') : minimalReply(state));

    logger.info?.('[agente]', {
      erros: state.toolErrors,
      ferramentas: state.toolCalls,
      motivo: failure,
      refeita: regenerated,
      rodadas: rounds,
      saida: answer ? source : 'nenhuma',
      usadas: state.toolNames,
    });
    aiGateway.noteQuality?.('agent_chat', ...(regenerated ? ['refeitas'] : []), ...(answer && source === 'minima' ? ['minimas'] : []));

    if (!answer) {
      return { reason: failure, text: null };
    }

    // `asks`: a resposta do modelo termina em pergunta, então a próxima mensagem da pessoa tende a ser a resposta a ela.
    return { asks: source === 'modelo' && /\?\s*$/.test(candidate), did: state.did, reason: failure, source, text: answer };
  }

  // Diz com naturalidade um resultado curto que o motor de regras já produziu. Uma tentativa só:
  // se a versão do modelo perder ou trocar qualquer número, vale o texto do motor.
  async function narrate({ engineText: full, session, text }) {
    const { body: engineText, kept } = splitLinks(full);

    if (!enabled() || settings.narrate === false || !narratable(engineText)) {
      return null;
    }

    const tag = sessionTag(session);
    const today = todayIso();
    const [remembered, privacy, labels] = await Promise.all([memory ? memory.load(tag) : null, privacyTerms(tag), bankLabels(tag)]);

    // Com o nome de uma compra do banco, a resposta sai como está: a IA não pode ler nem repetir esse nome.
    if (hideLabels(engineText, labels) !== engineText || toReread(engineText) !== engineText) {
      return null;
    }

    const facts = createFacts();

    knownDays(facts, today);
    facts.addText(engineText);
    facts.addText(text, { own: true });

    const result = await aiGateway.chat({
      messages: [
        { cache: true, content: NARRATE, role: 'system' },
        ...(remembered?.messages || []).slice(-NARRATION_HISTORY).map(rereadWithout(labels)),
        { content: `Mensagem da pessoa:\n${text}\n\nResultado do servidor:\n${engineText}`, role: 'user' },
      ],
      privacy,
      task: 'agent_narrate',
    });

    if (!result.ok) {
      return null;
    }

    const written = tidy(restorePlaceholders(result.message.content, { ...ownName(session), ...(result.placeholders || {}) }));
    const verdict = checkReply(written, { did: SUCCESS.test(engineText), facts, forbidden, year: Number(today.slice(0, 4)) });
    // Uma versão curta demais ("Ok.") perdeu o recado, mesmo sem trocar nenhum número.
    const complete = keepsNumbers(written, engineText) && (!engineText.includes('?') || written.includes('?')) &&
      written.length >= Math.min(MIN_NARRATED, Math.ceil(engineText.length / 2));
    const problems = [...verdict.problems, ...(complete ? [] : [{ kind: 'incompleta' }])];

    noteChecked('agent_narrate', problems);

    if (problems.length) {
      logger.info?.('[agente]', { motivo: problems[0].kind, saida: 'texto_do_motor' });

      return null;
    }

    return [written, kept].filter(Boolean).join('\n\n');
  }

  // Guarda a mensagem e a resposta que a pessoa viu. Quem chama é o bot, no fim de cada mensagem.
  async function remember(tag, userText, assistantText) {
    const { canal, idNoAparelho, recebidaEm } = getContext() || {};

    try {
      await memory?.record(tag, userText, assistantText, { channel: canal, clientId: idNoAparelho, receivedAt: recebidaEm });
    } catch {
      logger.warn?.('[agente] não consegui guardar a conversa.');
    }
  }

  return { enabled, narrate, remember, reply };
}

module.exports = { createAgent, keepsNumbers, narratable, splitLinks, tidy };
