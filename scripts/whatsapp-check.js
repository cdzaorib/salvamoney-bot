'use strict';

const axios = require('axios');
const { VARIABLES, checkCloudConfig, describeInvalid } = require('../src/channels/cloud-check');
const { explain } = require('../src/channels/cloud-errors');
const { KINDS } = require('../src/channels/cloud-templates');
const { WEBHOOK_PATH } = require('../src/channels/whatsapp-cloud');
const { resolvePanelUrl, resolveWhatsAppProvider } = require('../src/config');

// Confere a configuração da API oficial do WhatsApp antes de ligá-la. Não envia mensagem, não cadastra nada e não muda
// o provedor em uso.
//   node scripts/whatsapp-check.js                                 → só nesta máquina, sem usar a internet
//   node scripts/whatsapp-check.js --consultar-meta                → também pergunta à Meta se o número existe
//   node scripts/whatsapp-check.js --consultar-meta --conta=ID     → e se o app e os modelos daquela conta do WhatsApp
//                                                                    (WABA) estão prontos
const GRAPH_URL = 'https://graph.facebook.com';

function describeTemplate(kind, template) {
  if (!template) {
    return `${kind}: sem modelo. Fora das 24 horas, este aviso espera a pessoa escrever.`;
  }

  const { botoes, idioma, isWhole, nome, variaveis } = template;

  return [
    `${kind}: ${nome} (${idioma}).`,
    kind === 'relatorio' ? 'Avisa que o relatório está pronto.' : isWhole ? 'Vale como o próprio aviso.' : 'Só chama a pessoa para a conversa; o aviso espera ela escrever.',
    ...(variaveis.length ? [`Variáveis: ${variaveis.map((name, index) => `{{${index + 1}}} é ${name}`).join(', ')}.`] : []),
    ...(botoes.length ? [`Botões, nesta ordem: ${botoes.join(', ')}.`] : []),
  ].join(' ');
}

// Compara o modelo configurado com o que a Meta tem. Vazio: combinam.
function templateProblem({ botoes, variaveis }, found) {
  const part = (type) => found?.components?.find((component) => component.type === type);
  const variablesIn = (text) => new Set(String(text || '').match(/\{\{[^{}]+\}\}/g) || []).size;
  const header = part('HEADER');
  const buttons = part('BUTTONS')?.buttons || [];

  if (!found) {
    return 'não existe na Meta com esse nome e idioma';
  }

  if (found.status !== 'APPROVED') {
    return `ainda não pode ser usado (situação na Meta: ${found.status})`;
  }

  if (header && (header.format !== 'TEXT' || variablesIn(header.text))) {
    return 'tem um cabeçalho com arquivo ou variável, que o bot não preenche';
  }

  if (variablesIn(part('BODY')?.text) !== variaveis.length) {
    return `tem ${variablesIn(part('BODY')?.text)} variáveis no texto, e a configuração tem ${variaveis.length}`;
  }

  return buttons.length < botoes.length || botoes.some((_, index) => buttons[index].type !== 'QUICK_REPLY')
    ? `precisa ter ${botoes.length} botões de resposta rápida, na ordem da configuração`
    : '';
}

// Só leitura: três consultas, nenhuma mensagem.
async function askMeta({ account, env, http, print, templates }) {
  const value = (name) => String(env[name]).trim();
  const problems = [];
  const get = async (what, path, params = {}) => {
    const { data, status } = await http.get(`${GRAPH_URL}/${value('WHATSAPP_CLOUD_API_VERSION')}/${path}`, {
      headers: { Authorization: `Bearer ${value('WHATSAPP_CLOUD_ACCESS_TOKEN')}` }, params, timeout: 15000, validateStatus: () => true,
    }).catch((error) => ({ data: {}, status: error.code || 'sem resposta' }));
    const code = Number(data?.error?.code) || 0;

    if (status !== 200) {
      problems.push(`${what}: a Meta respondeu ${[status, code || '', explain(code, data?.error?.type)].filter(Boolean).join(' ')}`);
    }

    return status === 200 ? data : null;
  };
  const number = await get('Número', value('WHATSAPP_CLOUD_PHONE_NUMBER_ID'), { fields: 'display_phone_number,quality_rating,status,verified_name' });

  if (number) {
    print(`✅ Número encontrado, com final ${String(number.display_phone_number || '').slice(-4)}. Nome: ${number.verified_name || 'sem nome'}. Qualidade: ${number.quality_rating || 'não informada'}.`);

    // Ter o número no painel não basta: ele só envia e recebe depois de registrado na API, com um PIN.
    if (number.status !== 'CONNECTED') {
      problems.push(`Número: ainda não pode enviar nem receber (situação na Meta: ${number.status || 'não informada'}). Veja como registrar em docs/canais-whatsapp.md`);
    }
  }

  if (!account) {
    print('ℹ️ Para conferir o app e os modelos, informe a conta do WhatsApp: --conta=ID (o "WhatsApp Business Account ID" do painel).');
    return problems;
  }

  const apps = await get('App', `${account}/subscribed_apps`);

  if (apps && !apps.data?.length) {
    problems.push('App: nenhum app está inscrito nesta conta do WhatsApp, e as mensagens não chegariam ao bot');
  }

  for (const [kind, template] of Object.entries(templates)) {
    const answer = await get(`Modelo ${kind}`, `${account}/message_templates`, { name: template.nome });
    const found = answer?.data?.find(({ language, name }) => name === template.nome && language === template.idioma);
    const problem = answer && templateProblem(template, found);

    if (problem) {
      problems.push(`Modelo ${kind}: ${problem}`);
    } else if (found) {
      print(`✅ Modelo ${kind}: aprovado, na categoria ${found.category}.`);
    }
  }

  return problems;
}

async function check({ args = [], env = process.env, http = axios, print = console.log } = {}) {
  const account = args.map((arg) => arg.match(/^--conta=(\d+)$/)?.[1]).find(Boolean) || '';
  const unknown = args.filter((arg) => arg !== '--consultar-meta' && !/^--conta=\d+$/.test(arg));

  if (unknown.length) {
    print(`❌ Opção desconhecida: ${unknown.join(' ')}. Use --consultar-meta e, com ela, --conta=ID (só algarismos).`);
    return false;
  }

  const { invalid, missing, ready, templateProblems, templates } = checkCloudConfig(env);
  const provider = resolveWhatsAppProvider(env);

  print(`Provedor em uso: ${provider === 'cloud' ? 'API oficial da Meta' : 'Evolution'}.`);
  print('');
  Object.keys(VARIABLES).forEach((name) => {
    const wrong = invalid.find((item) => item.name === name);

    print(missing.includes(name) ? `❌ ${name} está faltando` : wrong ? `❌ ${describeInvalid(wrong)}` : `✅ ${name}`);
  });
  print('');
  print(`Webhook para cadastrar na Meta, com o campo messages: ${resolvePanelUrl(env) || 'https://ENDERECO-DO-BOT'}${WEBHOOK_PATH}`);
  print('');
  print('Modelos configurados (WHATSAPP_CLOUD_TEMPLATES):');
  Object.keys(KINDS).forEach((kind) => print(`  ${describeTemplate(kind, templates[kind])}`));
  templateProblems.forEach((problem) => print(`❌ WHATSAPP_CLOUD_TEMPLATES: ${problem}`));
  print('');

  const problems = [];

  if (args.includes('--consultar-meta') && ready) {
    problems.push(...await askMeta({ account, env, http, print, templates }));
    problems.forEach((problem) => print(`❌ ${problem}.`));
  } else {
    print(args.includes('--consultar-meta') ? 'A Meta não foi consultada: complete antes as variáveis acima.' : 'Nada saiu desta máquina. Para perguntar à Meta, só leitura: --consultar-meta');
  }

  const isRight = ready && !templateProblems.length && !problems.length;

  print(isRight
    ? provider === 'cloud' ? '✅ Configuração completa.' : '✅ Configuração completa. Para trocar de provedor, mude WHATSAPP_PROVIDER para cloud (docs/canais-whatsapp.md).'
    : '❌ Ainda não está pronto.');

  return isRight;
}

if (require.main === module) {
  require('dotenv').config();
  check({ args: process.argv.slice(2) }).then((isRight) => {
    process.exitCode = isRight ? 0 : 1;
  });
}

module.exports = { check };
