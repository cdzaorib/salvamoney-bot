'use strict';

// Os modelos aprovados pela Meta, a única coisa que sai para quem está fora da janela de 24 horas. O bot não cria nem
// envia modelos para aprovação, e não tem nome nenhum de fábrica: só usa o que estiver em WHATSAPP_CLOUD_TEMPLATES.
//
//   { "relatorio": { "nome": "...", "idioma": "pt_BR" },
//     "convite": { "nome": "...", "idioma": "pt_BR", "variaveis": ["quem"], "botoes": ["aceitar", "recusar"] } }
//
// `variaveis` são os dados, na ordem de {{1}}, {{2}}. `botoes` são as respostas, na ordem dos botões do modelo.
//
// Um modelo que diz tudo o que o aviso precisa (`needs`) vale como o próprio aviso. Um que não diz é só um chamado ("você
// tem um aviso novo"): o aviso continua sem sair, para ninguém aceitar com um "sim" uma conta que não viu.
const KINDS = {
  cobranca: { needs: ['quem', 'valor', 'conta'] },
  convite: { needs: ['quem'] },
  lembrete: { needs: ['quem', 'valor'] },
  pagamento: { needs: ['quem', 'valor'] },
  // O relatório não cabe em um modelo. O botão dele traz o pedido escrito, e a resposta é o relatório.
  relatorio: { needs: [] },
};
const VARIABLES = ['conta', 'quem', 'valor'];
// O assunto do aviso, pelo começo do id dos botões (src/social/inbox.js). Os outros assuntos não têm modelo.
const KIND_OF_BUTTON = { acerto: 'lembrete', amizade: 'convite', cobranca: 'cobranca', pagamento: 'pagamento' };
const MAX_VALUE = 60;
const MAX_BUTTONS = 10;

const isTextList = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string') && new Set(value).size === value.length;

// O que está errado em um modelo, em uma frase para quem configura. Vazio: pode ser usado.
function problemOf(kind, template) {
  const { botoes = [], idioma, nome, variaveis = [] } = template && typeof template === 'object' ? template : {};

  if (!Object.hasOwn(KINDS, kind)) {
    return `"${String(kind).slice(0, 40)}" não é um aviso que pode usar modelo. Os que podem: ${Object.keys(KINDS).join(', ')}.`;
  }

  if (typeof nome !== 'string' || !/^\S{1,512}$/.test(nome)) {
    return `${kind}: falta "nome", o nome do modelo aprovado na Meta.`;
  }

  if (typeof idioma !== 'string' || !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(idioma)) {
    return `${kind}: falta "idioma", como "pt_BR".`;
  }

  if (!isTextList(variaveis) || variaveis.some((name) => !VARIABLES.includes(name))) {
    return `${kind}: "variaveis" aceita só ${VARIABLES.join(', ')}, sem repetir.`;
  }

  if (!isTextList(botoes) || botoes.length > MAX_BUTTONS || botoes.some((action) => !/^[a-z_]+$/.test(action))) {
    return `${kind}: "botoes" é a lista das respostas, como ["aceitar", "recusar"].`;
  }

  const lacking = KINDS[kind].needs.filter((name) => !variaveis.includes(name));

  return botoes.length && (lacking.length || kind === 'relatorio')
    ? `${kind}: ${kind === 'relatorio' ? 'este aviso não tem respostas, tire "botoes".' : `para ter "botoes", o modelo precisa dizer ${lacking.join(', ')}.`}`
    : '';
}

// Lê a configuração. Um modelo com erro fica de fora, e o aviso dele espera a pessoa escrever: nunca sai pela metade.
function readTemplates(raw) {
  const text = String(raw || '').trim();
  let parsed = {};

  if (!text) {
    return { problems: [], templates: {} };
  }

  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { problems: ['não é um JSON válido.'], templates: {} };
  }

  const entries = Object.entries(parsed).map(([kind, template]) => ({ kind, problem: problemOf(kind, template), template }));

  return {
    problems: entries.map(({ problem }) => problem).filter(Boolean),
    templates: Object.fromEntries(entries.filter(({ problem }) => !problem).map(({ kind, template: { botoes = [], idioma, nome, variaveis = [] } }) =>
      [kind, { botoes, idioma, isWhole: KINDS[kind].needs.every((name) => variaveis.includes(name)), nome, variaveis }])),
  };
}

// Um valor de variável vai em uma linha só, e curto.
function oneLine(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();

  return text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE - 1).trim()}…` : text;
}

function createTemplates(raw) {
  const { templates } = readTemplates(raw);

  // O modelo que serve para este aviso, já preenchido. Null quando não há um, ou quando falta um dado ou uma resposta.
  function contentFor({ buttons = [], kind, params = {} } = {}) {
    const [prefix] = String(buttons[0]?.id || '').split(':');
    const template = templates[kind || KIND_OF_BUTTON[prefix]];

    if (!template) {
      return null;
    }

    const values = template.variaveis.map((name) => oneLine(params?.[name]));
    // O botão do modelo devolve o mesmo id do botão comum: a resposta acha o aviso do mesmo jeito.
    const payloads = template.botoes.map((action) => buttons.find(({ id }) => String(id).endsWith(`:${action}`))?.id);

    if (![...values, ...payloads].every(Boolean)) {
      return null;
    }

    return {
      content: {
        template: {
          ...(values.length || payloads.length ? {
            components: [
              ...(values.length ? [{ parameters: values.map((text) => ({ text, type: 'text' })), type: 'body' }] : []),
              ...payloads.map((payload, index) => ({ index: String(index), parameters: [{ payload, type: 'payload' }], sub_type: 'quick_reply', type: 'button' })),
            ],
          } : {}),
          language: { code: template.idioma, policy: 'deterministic' },
          name: template.nome,
        },
        type: 'template',
      },
      isWhole: template.isWhole,
    };
  }

  return { contentFor, kinds: Object.keys(templates).sort() };
}

module.exports = { KINDS, VARIABLES, createTemplates, readTemplates };
