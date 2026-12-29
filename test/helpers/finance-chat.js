'use strict';

const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./assistant-harness');

const { ana } = USERS;
const NUBANK = { apelido: 'Nubank', atualizadoEm: '2026-09-01T12:00:00.000Z', diaFechamento: 21, diaVencimento: 28, padrao: true };

// Uma conversa em 20/10/2026, com R$ 3.000 na conta e salário de R$ 4.000 no dia 5. Cada mensagem chega um minuto depois.
function chatWith(data = {}, options = {}) {
  const chat = createHarness({
    features: { ...ALL_FEATURES, conversationalAi: false },
    now: new Date('2026-10-20T12:00:00Z'),
    seed: baseSeed({
      111111: {
        cartoes: { c1: NUBANK },
        perfilFinanceiro: { diaRecebimento: 5, rendaMensal: 4000 },
        saldoInformado: { data: '2026-10-20', em: '2026-10-20T11:00:00.000Z', valor: 3000 },
        ...data,
      },
    }),
    ...options,
  });

  async function say(text) {
    chat.clock.now = new Date(chat.clock.now.getTime() + 60000);

    return String(await chat.say(ana, text));
  }

  async function talk(...texts) {
    let reply = '';

    for (const text of texts) {
      reply = await say(text);
    }

    return reply;
  }

  // No banco de verdade, um registro que só tem campos vazios não existe.
  const exists = (item) => (item && typeof item === 'object' ? Object.values(item).some(exists) : item !== null && item !== undefined);
  const list = (node) => Object.values(chat.userValue(ana, node) || {}).filter(exists);
  const spent = () => Object.values(chat.userValue(ana, 'gastos') || {}).flatMap((month) => Object.values(month || {}).filter(Boolean))
    .map(({ cat, desc, value }) => `${desc} ${value} ${cat}`);
  const free = async () => (await say('quanto posso gastar?')).match(/ainda tem \*R\$ ([\d.,]+)/)?.[1];

  return { ...chat, free, list, say, sayAs: chat.say, spent, talk };
}

module.exports = { NUBANK, chatWith };
