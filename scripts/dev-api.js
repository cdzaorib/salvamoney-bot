'use strict';

// O servidor de ensaio do painel: a API de verdade, com as regras de verdade, um banco que só existe na memória e
// pessoas inventadas. O WhatsApp é este terminal. Nada sai deste computador, e tudo some quando ele é desligado.
//
//   npm run dev:api
//
// Para usar outra porta: DEV_API_PORT=4000 npm run dev:api
const readline = require('node:readline');
const { withApi } = require('../test/helpers/api-harness');
const { USERS, friendsSeed } = require('../test/helpers/assistant-harness');

const PORT = Number(process.env.DEV_API_PORT ?? 3333);
// Onde o painel costuma rodar no computador de quem desenvolve.
const ORIGINS = ['http://localhost:8081', 'http://127.0.0.1:8081', 'http://localhost:19006', 'http://localhost:3000', 'http://localhost:5173',
  ...String(process.env.API_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean)];
const ROOMY = { max: 10000, windowMs: 60000 };
// O que cada um já tinha contado ao bot, para as telas não abrirem vazias.
const STORY = [
  ['ana', 'gastei 212,40 no mercado'], ['ana', 'gastei 38,90 no ifood'], ['ana', 'gastei 27 no uber'], ['carlos', 'gastei 64 na farmácia'], ['bia', 'gastei 45 no cinema'],
];

if (process.env.NODE_ENV === 'production' || process.env.RAILWAY_ENVIRONMENT) {
  console.error('Este servidor é só para desenvolvimento. Em produção, use: npm start');
  process.exit(1);
}

const nameOf = (phone) => Object.entries(USERS).find(([, user]) => user.phone === phone)?.[0] || phone;
const indented = (text) => String(text || '(sem resposta)').split('\n').map((line) => `    ${line}`).join('\n');
const phoneText = (phone) => `(${phone.slice(2, 4)}) ${phone.slice(4, 9)}-${phone.slice(9)}`;
let ready = false;

// O aviso que chegaria no celular da outra pessoa aparece aqui na hora, também quando foi o painel que o provocou.
function sendResult(phone, message) {
  if (ready) {
    console.log(`\n  WhatsApp de ${nameOf(phone)} recebeu:\n${indented(message)}`);
  }

  return true;
}

async function run(api) {
  const { login, say, url } = api;
  const tokens = {};

  // O relógio anda: vencimentos, PINs e sessões vencem na hora em que venceriam.
  Object.defineProperty(api.clock, 'now', { get: () => new Date() });

  for (const [name, text] of STORY) {
    await say(USERS[name], text);
  }

  for (const [name, user] of Object.entries(USERS)) {
    tokens[name] = (await login(user, 'Servidor de ensaio')).token;
  }

  ready = true;
  console.log([
    `API de ensaio em ${url()}/api/v1`,
    '',
    'No painel, use EXPO_PUBLIC_API_URL com este endereço (sem o /api/v1) e entre com um destes números:',
    ...Object.entries(USERS).map(([name, { phone }]) => `  ${name.padEnd(7)} ${phoneText(phone)}`),
    '',
    'Sessões já abertas, para chamar a API direto (Authorization: Bearer …):',
    ...Object.entries(tokens).map(([name, token]) => `  ${name.padEnd(7)} ${token}`),
    '',
    'O WhatsApp é aqui. Escreva "ana: pin" para receber o PIN de acesso, "carlos: pendentes", "bia: 1"…',
  ].join('\n'));

  for await (const line of readline.createInterface({ input: process.stdin })) {
    const [, name, text] = line.match(/^\s*(\p{L}+)\s*:\s*(.+?)\s*$/u) || [];
    const user = USERS[String(name || '').toLowerCase()];

    if (user) {
      console.log(`\n  SalvaMoney respondeu para ${name.toLowerCase()}:\n${indented(await say(user, text))}`);
    } else if (line.trim()) {
      console.log(`Escreva quem está falando: ${Object.keys(USERS).map((person) => `"${person}: oi"`).join(', ')}.`);
    }
  }
}

withApi(run, {
  config: { features: { appApi: true, cards: true }, http: { allowedOrigins: ORIGINS } },
  // No ensaio, o aviso aparece na hora mesmo de madrugada, e o PIN vem com o endereço de onde o painel costuma rodar.
  harness: {
    configOverrides: { appWebUrl: process.env.APP_WEB_URL || 'http://localhost:8081', schedulers: { night: { from: 24, until: 0 }, quietHourStart: 24, reminderHour: 0 } },
    logger: { error: console.error, info() {}, warn() {} }, now: new Date(), seed: friendsSeed(), sendResult,
  },
  limits: { claim: ROOMY, create: ROOMY, pairing: ROOMY },
  port: PORT,
}).then(() => process.exit(0), (error) => {
  console.error(error.code === 'EADDRINUSE' ? `A porta ${PORT} já está em uso. Escolha outra: DEV_API_PORT=4000 npm run dev:api` : error);
  process.exit(1);
});
