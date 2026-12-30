'use strict';

const { readTemplates } = require('./cloud-templates');

// O que falta para ligar a API oficial da Meta. Daqui só saem nomes de variáveis e o que há de errado com elas: os
// valores são segredos.
const noSpaces = (value) => (/\s/.test(value) ? 'não pode ter espaço nem quebra de linha' : '');
const VARIABLES = {
  WHATSAPP_CLOUD_ACCESS_TOKEN: noSpaces,
  WHATSAPP_CLOUD_API_VERSION: (value) => (/^v\d{1,3}\.\d{1,2}$/.test(value) ? '' : 'deve ter o formato v23.0, a versão mostrada no painel do app na Meta'),
  WHATSAPP_CLOUD_APP_SECRET: noSpaces,
  WHATSAPP_CLOUD_PHONE_NUMBER_ID: (value) => (/^\d+$/.test(value) ? '' : 'deve ter só algarismos: é o identificador do número no painel da Meta, não o telefone'),
  WHATSAPP_CLOUD_VERIFY_TOKEN: () => '',
};

function checkCloudConfig(env = process.env) {
  const values = Object.keys(VARIABLES).map((name) => ({ name, value: String(env[name] || '').trim() }));
  const missing = values.filter(({ value }) => !value).map(({ name }) => name);
  const invalid = values.filter(({ value }) => value).map(({ name, value }) => ({ name, problem: VARIABLES[name](value) })).filter(({ problem }) => problem);
  const { problems, templates } = readTemplates(env.WHATSAPP_CLOUD_TEMPLATES);

  return { invalid, missing, ready: !missing.length && !invalid.length, templateProblems: problems, templates };
}

const describeInvalid = ({ name, problem }) => `${name} ${problem}`;

// O que o log de início diz sobre o canal ligado (`name`).
function channelSummary(name, { invalid, missing, ready, templateProblems, templates } = checkCloudConfig()) {
  if (name !== 'cloud') {
    const pending = [...(missing.length ? [`faltam ${missing.join(', ')}`] : []), ...invalid.map(describeInvalid)];

    return [`💬 WhatsApp pela Evolution. API oficial da Meta desligada, ${ready ? 'com as variáveis dela completas.' : `e para ligar: ${pending.join('; ')}.`}`];
  }

  return [
    `💬 WhatsApp pela API oficial da Meta. Modelos configurados: ${Object.keys(templates).sort().join(', ') || 'nenhum. Quem não escreve há 24 horas não recebe avisos'}.`,
    ...templateProblems.map((problem) => `⚠️ WHATSAPP_CLOUD_TEMPLATES: ${problem}`),
  ];
}

module.exports = { VARIABLES, channelSummary, checkCloudConfig, describeInvalid };
