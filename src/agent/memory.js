'use strict';

const { randomBytes } = require('node:crypto');
const { redactText } = require('../ai/privacy');
const { hideLabels, toKeep, toReread } = require('./bank-text');
const { normalizedCommand } = require('../bot/finance-utils');
const { normalizeText } = require('../bot/text-utils');
const { sessionTag } = require('../bot/user-data');
const { SUMMARIZE, formatDay } = require('./prompt');

// A memória de cada pessoa, guardada junto dos dados dela (some quando ela apaga a conta).
//
//   memoria/ativa                 false desliga: nada novo é guardado nem usado
//   memoria/conversa/mensagens    as últimas mensagens, com prazo. Cada uma tem quando (em), a ordem (n), quem falou (p: u,
//                                 a pessoa; a, o bot) e o texto (t). Quando é o caso: a mensagem a que o bot respondeu (r),
//                                 se foi no aplicativo (c: a), o id que o aparelho deu a ela (k) e se foi cortada (x)
//   memoria/conversa/serie        muda quando a conversa é apagada: uma tela aberta percebe e apaga a cópia dela
//   memoria/conversa/saiu         a ordem da última mensagem que já saiu da lista
//   memoria/resumo                resumo automático do que saiu da janela
//   memoria/itens/{id}            o que a pessoa pediu para lembrar, com as palavras dela
//
// O que não fica aqui: números. Renda, metas, contas e gastos têm lugar próprio no banco e chegam
// ao modelo pelas ferramentas. Um item só entra com um trecho que a pessoa realmente escreveu:
// suposição do modelo não vira fato sobre ela.

const NODE = 'memoria';
// `maxChars` é quanto de cada mensagem o modelo relê. O que fica guardado é maior, para a tela mostrar a resposta inteira.
const DEFAULTS = { keepAfterSummary: 12, maxChars: 600, maxItems: 40, maxMessages: 24, maxStored: 2000, retentionDays: 30, summaryDays: 90 };
const MAX_ITEM = 160;
const MAX_SUMMARY = 700;
const MIN_QUOTE = 6;
const MONEY = /R\$\s*[\d.,]+|\b\d[\d.,]*\s*(?:reais|mil|k)\b/gi;
const DAY_MS = 24 * 60 * 60 * 1000;

// Os comandos pedem a palavra "memória" ou "lembrança" por extenso: "esquece" e "apagar 2" já
// querem dizer outras coisas no bot (deixar uma pergunta para lá, apagar um gasto da lista).
const COMMANDS = [
  { action: 'view', pattern: /^(?:(?:ver |mostrar? )?(?:a )?minha memoria|memoria|o que (?:voce|vc|vce) (?:lembra|sabe|guardou|guarda)(?: (?:de|sobre) mim)?|minhas lembrancas)$/ },
  { action: 'clear', pattern: /^(?:apagar|apague|apaga|limpar|limpe|limpa|esquecer|zerar) (?:a |minha |toda a |toda a minha |toda minha )?memoria$|^esquec(?:a|e|er) tudo (?:de|sobre) mim$/ },
  { action: 'off', pattern: /^(?:desligar|desligue|desliga|desativar|desative|desativa|pausar) (?:a |minha )?memoria$/ },
  { action: 'on', pattern: /^(?:ligar|ligue|liga|ativar|ative|ativa|reativar) (?:a |minha )?memoria$/ },
  { action: 'forget', pattern: /^(?:esquec(?:a|e|er)|apagar|apague|apaga|remover|tirar) (?:a |o )?(?:lembranca|item da memoria) (\d{1,2})$|^esquec(?:a|e|er) (?:o |a )?(?:numero )?(\d{1,2})$/ },
];
const EDIT = /^(?:corrigir|corrija|editar|edite|mudar|mude) (?:a |o )?(?:lembran[cç]a|item da mem[oó]ria) (\d{1,2})\s*(?:para|:|=)\s*(.+)$/i;

const asList = (value) => (Array.isArray(value) ? value : Object.values(value || {})).filter(Boolean);
const clean = (text, max) => redactText(String(text || '').replace(/\s+/g, ' ').trim(), {}).text.slice(0, max);
// O texto como a pessoa o viu, com as quebras de linha.
const cleanLines = (text) => redactText(String(text || '').replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), {}).text;

// A ordem de cada mensagem: um número que só cresce, mesmo depois de a conversa ser apagada. Vem do relógio, e duas no
// mesmo instante ficam uma depois da outra. As que foram guardadas antes de existir a ordem ganham uma, pela posição.
function numbered(messages) {
  let last = 0;

  return messages.map((message) => {
    last = Math.max(message.n || Date.parse(message.em) || 0, last + 1);

    return { ...message, n: last };
  });
}

function createMemory({ aiGateway = null, audit = null, bankLabels = async () => [], config = {}, listTags = async () => [], logger = console, now = () => new Date(), userData }) {
  const settings = { ...DEFAULTS, ...(config.ai?.memory || {}) };
  const background = new Set();

  async function readNode(tag) {
    return (await userData.readChild(tag, NODE)) || {};
  }

  function itemsOf(node) {
    return Object.entries(node.itens || {})
      .filter(([, item]) => item?.texto)
      .map(([id, item]) => ({ ...item, id }))
      .sort((a, b) => String(a.criadoEm).localeCompare(String(b.criadoEm)));
  }

  // As mensagens dentro do prazo, e a ordem da última que já não está aqui.
  function stored(conversation) {
    const oldest = now().getTime() - settings.retentionDays * DAY_MS;
    const all = numbered(asList(conversation?.mensagens));
    const messages = all.filter(({ em, t }) => t && Date.parse(em) >= oldest);

    return { gone: Math.max(conversation?.saiu || 0, ...all.filter((message) => !messages.includes(message)).map(({ n }) => n)), messages };
  }

  const messagesOf = (node) => stored(node.conversa).messages;

  function summaryOf(node) {
    const { atualizadoEm, texto } = node.resumo || {};

    return texto && Date.parse(atualizadoEm) >= now().getTime() - settings.summaryDays * DAY_MS ? texto : null;
  }

  // O que o agente usa para montar a conversa. Com a memória desligada, volta tudo vazio.
  async function load(tag) {
    const node = await readNode(tag);

    if (node.ativa === false) {
      return { active: false, items: [], messages: [], summary: null };
    }

    return {
      active: true,
      items: itemsOf(node),
      messages: messagesOf(node).map(({ em, p, t }) => ({ at: em, role: p === 'a' ? 'assistant' : 'user', text: clean(p === 'a' ? toReread(t) : t, settings.maxChars) })),
      summary: summaryOf(node),
    };
  }

  // A conversa guardada, para mostrar em uma tela (src/platform/chat-view.js).
  async function conversation(tag) {
    const node = await readNode(tag);
    const { gone, messages } = stored(node.ativa === false ? null : node.conversa);

    return {
      active: node.ativa !== false,
      gone,
      messages: messages.map(({ c, em, k = null, n, p, r = null, t, x = false }) => ({
        at: em, channel: c === 'a' ? 'app' : 'whatsapp', clientId: k, cut: x, fromBot: p === 'a', n, replyTo: r, text: t,
      })),
      series: messages.length ? node.conversa.serie || '' : null,
    };
  }

  async function summarize(tag, node, dropped) {
    if (!aiGateway?.chat) {
      return;
    }

    const labels = await bankLabels(tag);
    const reread = ({ p, t }) => (p === 'a' ? `Assistente: ${clean(hideLabels(toReread(t), labels), settings.maxChars)}` : `Pessoa: ${clean(t, settings.maxChars)}`);
    const result = await aiGateway.chat({
      messages: [
        { cache: true, content: SUMMARIZE, role: 'system' },
        {
          content: [
            `Resumo atual:\n${summaryOf(node) || '(vazio)'}`,
            `Mensagens novas:\n${dropped.map(reread).join('\n')}`,
          ].join('\n\n'),
          role: 'user',
        },
      ],
      task: 'agent_summary',
    });

    if (!result.ok) {
      return;
    }

    // O resumo não é fonte de números: valor em dinheiro que escapar sai do texto.
    const texto = String(result.message.content || '').replace(MONEY, '[valor]').trim().slice(0, MAX_SUMMARY);

    if (texto) {
      await userData.updateChild(tag, NODE, { resumo: { atualizadoEm: now().toISOString(), origem: 'resumo_automatico', texto } });
    }
  }

  // Guarda a troca que acabou de acontecer. Quando a janela enche, a metade mais antiga vira resumo
  // em segundo plano: a pessoa não espera por isso. A mesma pessoa pode estar falando pelo WhatsApp e
  // pelo aplicativo: a lista é lida e gravada em um passo só, e nenhuma das duas trocas se perde.
  async function record(tag, userText, assistantText, { channel = 'whatsapp', clientId = null, receivedAt = null } = {}) {
    if (!tag || !String(userText || '').trim() || !String(assistantText || '').trim()) {
      return;
    }

    const node = await readNode(tag);

    if (node.ativa === false) {
      return;
    }

    const at = now().toISOString();
    const isApp = channel === 'app';
    const written = (p, em, text, more) => {
      const full = cleanLines(text);

      return { em, p, t: full.slice(0, settings.maxStored), ...(full.length > settings.maxStored ? { x: true } : {}), ...(isApp ? { c: 'a' } : {}), ...more };
    };
    const said = written('u', receivedAt || at, userText, isApp && clientId ? { k: clientId } : {});
    const answered = written('a', at, toKeep(assistantText), {});
    const series = randomBytes(6).toString('base64url');
    let dropped = [];

    await userData.changeChild(tag, `${NODE}/conversa`, (current) => {
      const { gone, messages: before } = stored(current);
      const n = Math.max(now().getTime(), Math.max(gone, before.at(-1)?.n || 0) + 1);
      const all = [...before, { ...said, n }, { ...answered, n: n + 1, r: n }];
      const overflow = all.length > settings.maxMessages ? all.length - settings.keepAfterSummary : 0;

      dropped = all.slice(0, overflow);

      return { atualizadoEm: at, mensagens: all.slice(overflow), saiu: dropped.at(-1)?.n || gone, serie: before.length ? current.serie || '' : series };
    });

    if (dropped.length) {
      const job = summarize(tag, node, dropped)
        .catch(() => logger.warn?.('[memoria] não consegui resumir a conversa.'))
        .finally(() => background.delete(job));

      background.add(job);
    }
  }

  // Só entra o que a pessoa disse: `citacao` precisa estar no que ela escreveu.
  async function addItem(tag, { citacao, said, texto, tipo }) {
    const quote = normalizeText(citacao || '').trim();
    const node = await readNode(tag);
    const text = clean(texto, MAX_ITEM);

    if (node.ativa === false) {
      return { error: 'A memória está desligada. A pessoa pode ligar com "ligar memória".' };
    }

    if (quote.length < MIN_QUOTE || !normalizeText(said || '').includes(quote)) {
      return { error: 'O trecho em "citacao" não está no que a pessoa escreveu. Só guarde o que ela mesma disse.' };
    }

    if (!text) {
      return { error: 'Faltou o texto do que é para lembrar.' };
    }

    const items = itemsOf(node);
    const same = items.find((item) => normalizeText(item.texto) === normalizeText(text));

    if (same) {
      return { id: same.id, repeated: true };
    }

    if (items.length >= settings.maxItems) {
      return { error: `A memória está cheia (${settings.maxItems} itens). A pessoa pode ver e apagar com "minha memória".` };
    }

    const id = `m${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

    await userData.updateChild(tag, `${NODE}/itens/${id}`, {
      citacao: clean(citacao, MAX_ITEM),
      confianca: 'declarado',
      criadoEm: now().toISOString(),
      origem: 'dito_pela_pessoa',
      texto: text,
      tipo: tipo === 'preferencia' ? 'preferencia' : 'fato',
    });

    return { id };
  }

  async function itemAt(tag, position) {
    return itemsOf(await readNode(tag))[Number(position) - 1] || null;
  }

  async function removeItem(tag, position) {
    const item = await itemAt(tag, position);

    if (item) {
      await userData.updateChild(tag, `${NODE}/itens`, { [item.id]: null });
      // Só o fato: o texto da lembrança apagada não fica em lugar nenhum.
      await audit?.record(tag, 'memoria_apagada', { detalhe: 'uma lembrança' });
    }

    return item;
  }

  async function editItem(tag, position, texto) {
    const item = await itemAt(tag, position);
    const text = clean(texto, MAX_ITEM);

    if (item && text) {
      await userData.updateChild(tag, `${NODE}/itens/${item.id}`, { atualizadoEm: now().toISOString(), origem: 'corrigido_pela_pessoa', texto: text });
    }

    return item && text ? { ...item, texto: text } : null;
  }

  async function clearConversation(tag) {
    await userData.updateChild(tag, NODE, { conversa: null, resumo: null });
  }

  async function clearAll(tag) {
    await userData.updateChild(tag, NODE, { conversa: null, itens: null, resumo: null });
    await audit?.record(tag, 'memoria_apagada', { detalhe: 'tudo' });
  }

  async function setActive(tag, active) {
    await userData.updateChild(tag, NODE, { ativa: active, ...(active ? {} : { conversa: null, resumo: null }) });
  }

  function viewMessage(node) {
    const items = itemsOf(node);
    const messages = messagesOf(node);
    const summary = summaryOf(node);

    if (node.ativa === false) {
      return [
        '🧠 Sua memória está *desligada*: não guardo a conversa nem uso o que você pediu para lembrar.',
        ...(items.length ? [`Há ${items.length} ${items.length === 1 ? 'item guardado' : 'itens guardados'}, sem uso.`] : []),
        'Para ligar: *ligar memória* · Para apagar tudo: *apagar memória*',
      ].join('\n');
    }

    return [
      '🧠 O que eu guardo para conversar com você:',
      '',
      items.length ? '*O que você pediu para lembrar*' : 'Você ainda não me pediu para lembrar de nada.',
      ...items.map(({ criadoEm, texto }, index) => `${index + 1}. ${texto} _(${formatDay(String(criadoEm).slice(0, 10))})_`),
      '',
      `*Conversa recente:* ${messages.length} ${messages.length === 1 ? 'mensagem' : 'mensagens'}, apagadas depois de ${settings.retentionDays} dias.`,
      ...(summary ? ['*Resumo automático das conversas anteriores:*', summary] : []),
      '',
      'Seus números (renda, gastos, metas) não ficam aqui: vêm sempre dos seus dados.',
      ...(items.length ? ['Para tirar ou corrigir um item: *esquecer 1* · *corrigir lembrança 1 para ...*'] : []),
      'Para apagar tudo: *apagar memória* · Para eu parar de guardar: *desligar memória*',
    ].join('\n');
  }

  // Controles da memória. São comandos fixos de propósito: ver, corrigir, apagar e desligar não
  // dependem de a IA entender o pedido.
  async function process(session, text) {
    const tag = sessionTag(session);
    const command = normalizedCommand(text);
    const edit = String(text || '').trim().match(EDIT);

    if (edit) {
      const item = await editItem(tag, edit[1], edit[2]);

      return item ? `✅ Lembrança ${edit[1]} corrigida: ${item.texto}` : 'Não achei essa lembrança. Envie *minha memória* para ver a lista.';
    }

    const matched = COMMANDS.map(({ action, pattern }) => ({ action, match: command.match(pattern) })).find(({ match }) => match);

    if (!matched) {
      return null;
    }

    if (matched.action === 'view') {
      return viewMessage(await readNode(tag));
    }

    if (matched.action === 'forget') {
      const position = matched.match[1] || matched.match[2];
      const item = await removeItem(tag, position);

      return item ? `✅ Esqueci: ${item.texto}` : 'Não achei essa lembrança. Envie *minha memória* para ver a lista.';
    }

    if (matched.action === 'clear') {
      await clearAll(tag);

      return '✅ Memória apagada: a conversa guardada, o resumo e tudo o que você tinha pedido para lembrar. Seus gastos e metas continuam como estavam.';
    }

    await setActive(tag, matched.action === 'on');

    return matched.action === 'on'
      ? '✅ Memória ligada. Volto a guardar a conversa recente para dar contexto.'
      : '✅ Memória desligada. Apaguei a conversa guardada e o resumo, e não guardo mais nada. O que você pediu para lembrar fica parado; para apagar também: *apagar memória*.';
  }

  const tools = [
    {
      description: 'Guarda algo que a pessoa pediu para lembrar ou contou sobre como prefere ser atendida (por exemplo: "prefiro respostas curtas", "sou autônoma", "não me chame de senhor"). Só use para o que ela mesma disse. Não use para renda, contas, metas ou gastos: isso tem lugar próprio em "pedir". Em "citacao", copie o trecho exato da mensagem dela.',
      async handler({ citacao, texto, tipo }, { said, session }) {
        const saved = await addItem(sessionTag(session), { citacao, said, texto, tipo });

        return saved.error ? { data: { erro: saved.error }, isError: true } : { data: { guardado: true, ...(saved.repeated ? { jaEstavaGuardado: true } : {}) }, did: true };
      },
      name: 'lembrar',
      parameters: {
        additionalProperties: false,
        properties: {
          citacao: { description: 'Trecho exato do que a pessoa escreveu.', maxLength: MAX_ITEM, type: 'string' },
          texto: { description: 'O que lembrar, em uma frase curta.', maxLength: MAX_ITEM, type: 'string' },
          tipo: { enum: ['preferencia', 'fato'], type: 'string' },
        },
        required: ['tipo', 'texto', 'citacao'],
        type: 'object',
      },
    },
    {
      description: 'Apaga um item da lista do que a pessoa pediu para lembrar, pelo número dele na lista. Use quando ela pedir para esquecer algo.',
      async handler({ numero }, { session }) {
        const removed = await removeItem(sessionTag(session), numero);

        return removed ? { data: { esquecido: removed.texto }, did: true } : { data: { erro: 'Não existe item com esse número.' }, isError: true };
      },
      name: 'esquecer',
      parameters: {
        additionalProperties: false,
        properties: { numero: { maximum: 99, minimum: 1, type: 'integer' } },
        required: ['numero'],
        type: 'object',
      },
    },
  ];

  // Espera o que ficou em segundo plano. Serve para os testes e para o desligamento do servidor.
  async function idle() {
    await Promise.all([...background]);
  }

  // Apaga de verdade o que passou do prazo, também de quem não voltou a conversar: sem isto, a
  // conversa de uma pessoa que sumiu ficaria guardada para sempre. Roda uma vez por dia.
  async function purgeExpired() {
    const limit = now().getTime();
    let purged = 0;

    for (const tag of await listTags()) {
      const node = await readNode(tag);
      const lastMessage = Date.parse(node.conversa?.atualizadoEm);
      const lastSummary = Date.parse(node.resumo?.atualizadoEm);
      const expired = {
        ...(node.conversa && !(lastMessage >= limit - settings.retentionDays * DAY_MS) ? { conversa: null } : {}),
        ...(node.resumo && !(lastSummary >= limit - settings.summaryDays * DAY_MS) ? { resumo: null } : {}),
      };

      if (Object.keys(expired).length) {
        await userData.updateChild(tag, NODE, expired);
        purged += 1;
      }
    }

    return purged;
  }

  return { addItem, clearAll, clearConversation, conversation, editItem, idle, load, process, purgeExpired, record, removeItem, setActive, tools };
}

module.exports = { createMemory };
