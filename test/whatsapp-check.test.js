'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { check } = require('../scripts/whatsapp-check');
const { channelSummary, checkCloudConfig } = require('../src/channels/cloud-check');
const { createTemplates, readTemplates } = require('../src/channels/cloud-templates');

const ROOT = join(__dirname, '..');
const NAMES = ['WHATSAPP_CLOUD_ACCESS_TOKEN', 'WHATSAPP_CLOUD_API_VERSION', 'WHATSAPP_CLOUD_APP_SECRET', 'WHATSAPP_CLOUD_PHONE_NUMBER_ID', 'WHATSAPP_CLOUD_VERIFY_TOKEN'];
const FULL = {
  WHATSAPP_CLOUD_ACCESS_TOKEN: 'chave-secreta-de-teste', WHATSAPP_CLOUD_API_VERSION: 'v27.0', WHATSAPP_CLOUD_APP_SECRET: 'segredo-de-teste',
  WHATSAPP_CLOUD_PHONE_NUMBER_ID: '100200300', WHATSAPP_CLOUD_VERIFY_TOKEN: 'frase de conferência de teste',
};
const SECRETS = /chave-secreta|segredo-de-teste|frase de conferência/;
const TEMPLATES = {
  cobranca: { botoes: ['aceitar', 'recusar'], idioma: 'pt_BR', nome: 'nova_conta', variaveis: ['quem', 'valor', 'conta'] },
  convite: { idioma: 'pt_BR', nome: 'novo_convite' },
};

// Tudo o que foi impresso, em um texto só.
async function run(options) {
  const lines = [];
  const isRight = await check({ http: { get: async () => assert.fail('a internet não pode ser usada sem pedir') }, print: (line) => lines.push(line), ...options });

  return { isRight, text: lines.join('\n') };
}

test('configuração da API oficial: diz exatamente quais variáveis faltam e o que há de errado, sem mostrar valor nenhum', () => {
  assert.deepEqual(checkCloudConfig({}), { invalid: [], missing: NAMES, ready: false, templateProblems: [], templates: {} });
  assert.deepEqual(checkCloudConfig({ ...FULL, WHATSAPP_CLOUD_APP_SECRET: ' \n' }).missing, ['WHATSAPP_CLOUD_APP_SECRET']);
  assert.deepEqual(checkCloudConfig(FULL), { invalid: [], missing: [], ready: true, templateProblems: [], templates: {} });

  // Uma quebra de linha no fim, de um valor colado, não é problema: ela é tirada.
  assert.equal(checkCloudConfig({ ...FULL, WHATSAPP_CLOUD_ACCESS_TOKEN: 'chave-secreta-de-teste\n' }).ready, true);

  const { invalid, ready } = checkCloudConfig({ ...FULL, WHATSAPP_CLOUD_ACCESS_TOKEN: 'chave-secreta de-teste', WHATSAPP_CLOUD_API_VERSION: '27', WHATSAPP_CLOUD_PHONE_NUMBER_ID: '+55 11 91111-1111' });

  assert.equal(ready, false);
  assert.deepEqual(invalid.map(({ name }) => name), ['WHATSAPP_CLOUD_ACCESS_TOKEN', 'WHATSAPP_CLOUD_API_VERSION', 'WHATSAPP_CLOUD_PHONE_NUMBER_ID']);
  assert.doesNotMatch(JSON.stringify(invalid), /chave-secreta|91111/);
});

test('configuração da API oficial: a linha do início diz o provedor em uso, o que falta e os modelos', () => {
  const summary = (name, env) => channelSummary(name, checkCloudConfig(env)).join('\n');

  assert.match(summary('evolution', {}), new RegExp(`pela Evolution.*desligada, e para ligar: faltam ${NAMES.join(', ')}\\.$`));
  assert.match(summary('evolution', { ...FULL, WHATSAPP_CLOUD_API_VERSION: '27' }), /para ligar: WHATSAPP_CLOUD_API_VERSION deve ter o formato v23\.0/);
  assert.match(summary('evolution', FULL), /pela Evolution\. API oficial da Meta desligada, com as variáveis dela completas\.$/);
  assert.match(summary('cloud', FULL), /pela API oficial da Meta\. Modelos configurados: nenhum\. Quem não escreve há 24 horas não recebe avisos\.$/);
  assert.match(summary('cloud', { ...FULL, WHATSAPP_CLOUD_TEMPLATES: JSON.stringify(TEMPLATES) }), /Modelos configurados: cobranca, convite\.$/);
  assert.match(summary('cloud', { ...FULL, WHATSAPP_CLOUD_TEMPLATES: '{' }), /nenhum.*\n⚠️ WHATSAPP_CLOUD_TEMPLATES: não é um JSON válido\.$/);
  assert.doesNotMatch(summary('cloud', FULL) + summary('evolution', FULL), SECRETS);
});

test('modelos aprovados: não há nome de fábrica, e um modelo com erro fica de fora com a explicação', () => {
  assert.deepEqual(createTemplates('').kinds, []);
  assert.deepEqual(createTemplates(undefined).kinds, []);

  const base = { idioma: 'pt_BR', nome: 'x' };
  const problemOf = (kind, template) => {
    const { problems, templates } = readTemplates(JSON.stringify({ [kind]: template, relatorio: base }));

    // O erro de um não desliga o outro.
    assert.deepEqual(Object.keys(templates), problems.length ? ['relatorio'] : [kind, 'relatorio']);

    return problems.join();
  };

  assert.equal(problemOf('convite', base), '');
  assert.equal(problemOf('cobranca', TEMPLATES.cobranca), '');
  assert.match(problemOf('promocao', base), /"promocao" não é um aviso que pode usar modelo/);
  assert.match(problemOf('__proto__x', base), /não é um aviso/);
  assert.match(problemOf('convite', null), /falta "nome"/);
  assert.match(problemOf('convite', { ...base, nome: 'com espaço' }), /falta "nome"/);
  assert.match(problemOf('convite', { nome: 'x' }), /falta "idioma"/);
  assert.match(problemOf('convite', { ...base, idioma: 'português' }), /falta "idioma"/);
  assert.match(problemOf('convite', { ...base, variaveis: ['telefone'] }), /"variaveis" aceita só conta, quem, valor/);
  assert.match(problemOf('convite', { ...base, variaveis: ['quem', 'quem'] }), /sem repetir/);
  assert.match(problemOf('convite', { ...base, botoes: 'aceitar' }), /"botoes" é a lista/);
  // Um botão "Aceitar" embaixo de um texto que não diz quem cobra nem quanto seria uma armadilha.
  assert.match(problemOf('cobranca', { ...base, botoes: ['aceitar'], variaveis: ['quem'] }), /precisa dizer valor, conta/);
  assert.match(problemOf('convite', { ...base, botoes: ['aceitar'] }), /precisa dizer quem/);

  ['{', '[]', '7', 'null', '"x"'].forEach((raw) => assert.deepEqual(readTemplates(raw), { problems: ['não é um JSON válido.'], templates: {} }, raw));
  assert.deepEqual(readTemplates('{"constructor":{"nome":"x","idioma":"pt_BR"}}').templates, {});
});

// Quem segue o guia não programa: um exemplo errado ali vira um modelo recusado pela Meta ou um aviso que não sai.
test('guia do WhatsApp: os exemplos são configurações válidas, e os textos sugeridos cabem nas regras da Meta', () => {
  const guide = readFileSync(join(ROOT, 'docs/canais-whatsapp.md'), 'utf8');
  const examples = [...guide.matchAll(/```json\n([\s\S]*?)\n```/g)].map(([, json]) => json);
  const isAllowed = (text) => !/^\{\{|\}\}$|\}\}\s*\{\{/.test(text) && text.length <= 1024;

  assert.deepEqual(examples.map((json) => Object.keys(readTemplates(json).templates)), [['cobranca', 'convite', 'lembrete', 'pagamento', 'relatorio'], ['cobranca']]);
  examples.forEach((json) => assert.deepEqual(readTemplates(json).problems, []));

  // | `convite` | `texto` | quem | Aceitar (`aceitar`), Recusar (`recusar`) |
  const rows = [...guide.matchAll(/^\| `([a-z]+)` \| `(Olá![^`]+)` \| ([^|]+) \| ([^|]+) \|$/gm)].map(([, kind, text, variables, buttons]) => ({
    botoes: [...buttons.matchAll(/([^,(]+) \(`([a-z_]+)`\)/g)].map(([, label, action]) => ({ action, label: label.trim() })), kind, text, variaveis: variables.trim().split(', '),
  }));

  assert.deepEqual(rows.map(({ kind }) => kind).sort(), ['cobranca', 'convite', 'lembrete', 'pagamento']);
  rows.forEach(({ botoes, kind, text, variaveis }) => {
    const { problems, templates } = readTemplates(JSON.stringify({ [kind]: { botoes: botoes.map(({ action }) => action), idioma: 'pt_BR', nome: 'x', variaveis } }));

    assert.deepEqual(problems, []);
    assert.equal(templates[kind].isWhole, true, `${kind} vale como o próprio aviso`);
    assert.deepEqual(text.match(/\{\{\d\}\}/g), variaveis.map((_, index) => `{{${index + 1}}}`), kind);
    assert.ok(isAllowed(text) && botoes.every(({ label }) => label.length <= 25), kind);
  });
});

test('conferência da configuração: sem pedir, nada sai da máquina', async () => {
  const empty = await run({ env: {} });

  assert.equal(empty.isRight, false);
  NAMES.forEach((name) => assert.match(empty.text, new RegExp(`❌ ${name} está faltando`)));
  assert.match(empty.text, /https:\/\/ENDERECO-DO-BOT\/webhook\/whatsapp/);

  const full = await run({ env: { ...FULL, RAILWAY_PUBLIC_DOMAIN: 'bot.exemplo.com', WHATSAPP_CLOUD_TEMPLATES: JSON.stringify(TEMPLATES) } });

  assert.equal(full.isRight, true);
  assert.match(full.text, /Provedor em uso: Evolution\./);
  assert.match(full.text, /https:\/\/bot\.exemplo\.com\/webhook\/whatsapp/);
  assert.match(full.text, /cobranca: nova_conta \(pt_BR\)\. Vale como o próprio aviso\. Variáveis: \{\{1\}\} é quem, \{\{2\}\} é valor, \{\{3\}\} é conta\. Botões, nesta ordem: aceitar, recusar\./);
  assert.match(full.text, /convite: novo_convite \(pt_BR\)\. Só chama a pessoa/);
  assert.match(full.text, /lembrete: sem modelo/);
  assert.match(full.text, /Nada saiu desta máquina/);
  assert.doesNotMatch(full.text, SECRETS);

  assert.equal((await run({ env: { ...FULL, WHATSAPP_CLOUD_TEMPLATES: '{' } })).isRight, false);
  // Um erro de digitação não pode virar uma consulta, e com variáveis faltando não há o que consultar.
  assert.match((await run({ args: ['--consultar-metta'], env: FULL })).text, /Opção desconhecida/);
  assert.match((await run({ args: ['--consultar-meta', '--conta=abc'], env: FULL })).text, /Opção desconhecida/);
  assert.match((await run({ args: ['--consultar-meta'], env: {} })).text, /não foi consultada/);
});

test('conferência na Meta: só leitura, e cada diferença entre a configuração e o painel aparece', async () => {
  const requests = [];
  const approved = (name, components, fields = {}) => ({ category: 'UTILITY', components, language: 'pt_BR', name, status: 'APPROVED', ...fields });
  const CHARGE = [{ text: '{{1}} dividiu uma conta com você: {{3}}. Sua parte é {{2}}.', type: 'BODY' }, { buttons: [{ text: 'Aceitar', type: 'QUICK_REPLY' }, { text: 'Recusar', type: 'QUICK_REPLY' }], type: 'BUTTONS' }];
  const world = {
    apps: [{ whatsapp_business_api_data: { id: '1' } }], charge: approved('nova_conta', CHARGE), invite: approved('novo_convite', [{ text: 'Há um convite para você.', type: 'BODY' }]),
    number: 200, situation: 'CONNECTED',
  };
  const http = {
    // Um cliente só com leitura: qualquer envio quebraria o teste.
    async get(url, { headers, params }) {
      requests.push({ params, url });
      assert.equal(headers.Authorization, `Bearer ${FULL.WHATSAPP_CLOUD_ACCESS_TOKEN}`);

      if (url.endsWith('/100200300')) {
        return world.number === 200
          ? { data: { display_phone_number: '+55 11 90000-1234', quality_rating: 'GREEN', status: world.situation, verified_name: 'SalvaMoney' }, status: 200 }
          : { data: { error: { code: 190, message: 'texto com chave-secreta-de-teste', ...world.error } }, status: world.number };
      }

      return url.endsWith('/subscribed_apps') ? { data: { data: world.apps }, status: 200 }
        : { data: { data: [world.charge, world.invite, approved('outro_modelo', CHARGE)].filter(Boolean) }, status: 200 };
    },
  };
  const ask = async (changes = {}, args = ['--consultar-meta', '--conta=555']) => {
    Object.assign(world, changes);

    return await run({ args, env: { ...FULL, WHATSAPP_CLOUD_TEMPLATES: JSON.stringify(TEMPLATES) }, http });
  };
  const good = await ask();

  assert.equal(good.isRight, true, good.text);
  assert.match(good.text, /Número encontrado, com final 1234\. Nome: SalvaMoney/);
  assert.match(good.text, /Modelo cobranca: aprovado, na categoria UTILITY/);
  assert.doesNotMatch(good.text, /90000/);
  assert.deepEqual(requests.map(({ params, url }) => [url.replace('https://graph.facebook.com/v27.0/', ''), params]), [
    ['100200300', { fields: 'display_phone_number,quality_rating,status,verified_name' }], ['555/subscribed_apps', {}],
    ['555/message_templates', { name: 'nova_conta' }], ['555/message_templates', { name: 'novo_convite' }],
  ]);

  const charge = world.charge;
  const wrong = async (changes, expected) => {
    const { isRight, text } = await ask(changes);

    assert.equal(isRight, false);
    assert.match(text, expected);
    assert.doesNotMatch(text, SECRETS);
    Object.assign(world, { apps: [{}], charge, error: null, number: 200, situation: 'CONNECTED' });
  };

  await wrong({ apps: [] }, /nenhum app está inscrito/);
  await wrong({ situation: 'PENDING' }, /Número: ainda não pode enviar nem receber \(situação na Meta: PENDING\)/);
  await wrong({ situation: undefined }, /situação na Meta: não informada/);
  await wrong({ charge: { ...charge, status: 'PAUSED' } }, /Modelo cobranca: ainda não pode ser usado \(situação na Meta: PAUSED\)/);
  await wrong({ charge: { ...charge, language: 'en_US' } }, /Modelo cobranca: não existe na Meta com esse nome e idioma/);
  await wrong({ charge: { ...charge, components: [{ text: '{{1}} dividiu uma conta.', type: 'BODY' }, CHARGE[1]] } }, /tem 1 variáveis no texto, e a configuração tem 3/);
  await wrong({ charge: { ...charge, components: [CHARGE[0], { buttons: [{ text: 'Site', type: 'URL' }, { text: 'Aceitar', type: 'QUICK_REPLY' }], type: 'BUTTONS' }] } }, /precisa ter 2 botões de resposta rápida/);
  await wrong({ charge: { ...charge, components: [{ format: 'IMAGE', type: 'HEADER' }, ...CHARGE] } }, /cabeçalho com arquivo ou variável/);
  await wrong({ number: 401 }, /Número: a Meta respondeu 401 190 \(chave de acesso vencida ou inválida\)/);
  await wrong({ error: { code: 100, type: 'GraphMethodException' }, number: 400 }, /Número: a Meta respondeu 400 100 \(identificador errado, ou a chave de acesso não tem permissão para ele\)/);

  const offline = await run({ args: ['--consultar-meta'], env: FULL, http: { get: async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); } } });

  assert.match(offline.text, /Número: a Meta respondeu ENOTFOUND/);
});

// O bot não sobe com a API oficial pela metade. Cada caso é um processo, porque a configuração é lida uma vez só.
test('início do bot: com a API oficial ligada, exige as variáveis dela; com a Evolution, tudo como sempre', () => {
  const start = (env) => {
    const { status, stderr, stdout } = spawnSync(process.execPath, ['-e', 'require("./src/config").validateEnv(); console.log("subiu")'], {
      cwd: ROOT, encoding: 'utf8', env: { DATABASE_URL: 'postgres://x', NODE_ENV: 'test', PATH: process.env.PATH, STORAGE_BACKEND: 'postgres', ...env },
    });

    assert.doesNotMatch(stdout + stderr, SECRETS);

    return { isUp: status === 0 && /subiu/.test(stdout), log: stdout + stderr };
  };
  const evolution = { EVOLUTION_API_KEY: 'k', EVOLUTION_API_URL: 'http://x', EVOLUTION_INSTANCE: 'i' };

  assert.equal(start(evolution).isUp, true);
  assert.match(start({}).log, /Variáveis ausentes: EVOLUTION_API_URL, EVOLUTION_API_KEY, EVOLUTION_INSTANCE/);
  assert.equal(start({ ...FULL, WHATSAPP_PROVIDER: 'cloud' }).isUp, true, 'sem as variáveis da Evolution');

  const half = start({ ...FULL, ...evolution, WHATSAPP_CLOUD_APP_SECRET: '', WHATSAPP_PROVIDER: 'cloud' });

  assert.equal(half.isUp, false);
  assert.match(half.log, /Variáveis ausentes: WHATSAPP_CLOUD_APP_SECRET$/m);

  const wrong = start({ ...FULL, WHATSAPP_CLOUD_API_VERSION: '27.0', WHATSAPP_PROVIDER: 'cloud' });

  assert.equal(wrong.isUp, false);
  assert.match(wrong.log, /WHATSAPP_CLOUD_API_VERSION deve ter o formato v23\.0/);
  // Um modelo mal escrito não tira o bot do ar: só os avisos dele esperam.
  assert.equal(start({ ...FULL, WHATSAPP_CLOUD_TEMPLATES: '{', WHATSAPP_PROVIDER: 'cloud' }).isUp, true);
});
