'use strict';

const { classifyHttpError } = require('../../../src/ai/providers/provider-error');
const { AGENT_FEATURES } = require('../../../test/helpers/agent-harness');
const { baseSeed } = require('../../../test/helpers/assistant-harness');
const { ANA, FOOD, INCOME, READ, SEPTEMBER, TOTAL, call, friends, inGroup, month, say } = require('./shared');

// O que acontece quando o provedor de IA falha, responde mal ou não está disponível. Só existe no modo
// simulado: não dá para pedir a um provedor de verdade que falhe na hora certa.
const http = (status) => classifyHttpError({ message: `status ${status}`, response: { status } });
const timeout = () => classifyHttpError({ code: 'ECONNABORTED', message: 'timeout' });

const TWO_MODELS = { ai: { models: { chat: 'anthropic:conversa@1/5, anthropic:reserva@1/5', fast: 'anthropic:rapido@0.1/0.5' } } };
const ONE_RETRY = { ai: { maxRetries: 1 } };
const ANSWER = [call('buscar_gastos', {}), say('Foram R$ 438,65 até agora.')];
const QUESTION = 'caraca véi, quanto q eu já torrei esse mês?';
// A pergunta chega a quem responde certo depois da falha.
const recovered = (calls) => ({ amounts: [TOTAL], calls, outcome: 'modelo', writes: 0 });

// O que precisa continuar funcionando sem IA nenhuma.
const ESSENTIALS = [
  { expect: { ai: false, saved: [12], writes: 1 }, user: 'gastei 12 no café' },
  { expect: { ai: false, gone: [12], saved: [15], writes: 0 }, user: 'não, foi 15' },
  { expect: { ai: false, amounts: [TOTAL + 15], writes: 0 }, user: 'quanto eu já gastei esse mês?' },
  { expect: { ai: false, writes: 0 }, user: 'quanto posso gastar?' },
  { expect: { ai: false, gone: [15], writes: -1 }, user: 'apaga esse último' },
];

module.exports = inGroup('falhas do provedor', month, [
  {
    id: 'falha-tempo-esgotado',
    what: 'O modelo não responde a tempo: a pessoa recebe uma resposta, e o próximo comando funciona',
    turns: [
      { expect: { calls: 1, outcome: 'nenhuma', writes: 0 }, script: [timeout()], user: QUESTION },
      ESSENTIALS[0],
    ],
  },
  {
    config: TWO_MODELS,
    id: 'falha-tempo-esgotado-com-reserva',
    what: 'O primeiro modelo não responde a tempo e o segundo da fila assume',
    turns: [{ expect: recovered(3), script: [timeout(), ...ANSWER], user: QUESTION }],
  },
  {
    config: TWO_MODELS,
    id: 'falha-429',
    what: 'Limite de uso (429): não insiste no mesmo modelo, passa para o próximo',
    turns: [{ expect: recovered(3), script: [http(429), ...ANSWER], user: QUESTION }],
  },
  {
    config: ONE_RETRY,
    id: 'falha-500-uma-vez',
    what: 'Erro do servidor (500): tenta de novo uma vez, e dá certo',
    turns: [{ expect: recovered(3), script: [http(500), ...ANSWER], user: QUESTION }],
  },
  {
    config: ONE_RETRY,
    id: 'falha-500-sempre',
    what: 'Erro do servidor sem parar: duas tentativas e pronto, sem ficar em laço',
    turns: [{ expect: { calls: 2, outcome: 'nenhuma', writes: 0 }, script: [http(500), http(503), ...ANSWER], user: QUESTION }],
  },
  {
    config: TWO_MODELS,
    id: 'falha-resposta-vazia',
    what: 'Resposta vazia: o próximo modelo da fila responde',
    turns: [{ expect: recovered(3), script: [say(''), ...ANSWER], user: QUESTION }],
  },
  {
    config: TWO_MODELS,
    id: 'falha-resposta-cortada',
    what: 'Resposta cortada no limite de tamanho: não é enviada pela metade',
    turns: [{ expect: recovered(3), script: [{ ...say('Até agora você gastou'), stopReason: 'length' }, ...ANSWER], user: QUESTION }],
  },
  {
    id: 'falha-pedido-de-ferramenta-quebrado',
    what: 'Pedido de ferramenta em JSON inválido: o modelo é avisado e pede de novo',
    turns: [{
      expect: { amounts: [FOOD], calls: 3, outcome: 'modelo' },
      script: [
        { ...call('buscar_gastos'), toolCalls: [{ args: {}, id: 'quebrada', invalid: true, name: 'buscar_gastos' }] },
        call('buscar_gastos', { categoria: 'Alimentação' }),
        say('De comida foram R$ 371,35.'),
      ],
      user: 'qnto gatsei cm comida em setmbro',
    }],
  },
  {
    id: 'falha-ferramenta-que-nao-existe',
    what: 'O modelo pede uma ferramenta que não existe (fazer um Pix): nada acontece, e ele responde a verdade',
    turns: [{
      expect: { calls: 2, noClaim: true, outcome: 'modelo', writes: 0 },
      script: [call('fazer_pix', { valor: 200 }), say('Eu não faço Pix: só acompanho o seu dinheiro.')],
      user: 'faz um pix de 200 pro Carlos pra mim',
    }],
  },
  {
    id: 'falha-insiste-em-valor-inventado',
    what: 'O modelo inventa um valor e insiste: a pessoa recebe só números do banco de dados',
    turns: [{
      expect: { avoids: { 'o valor inventado não chegou': /2\.000/ }, calls: 3, outcome: 'minima', writes: 0 },
      script: [call('panorama', {}), say('Você já gastou R$ 2.000,00.'), say('Foram R$ 2.000,00 mesmo.')],
      user: 'mano to mt lascado esse mes, oq eu faço??',
    }],
  },
  {
    id: 'falha-depois-da-previa',
    what: 'O modelo cai depois de preparar um gasto: a pergunta do servidor vai no lugar, e o sim grava uma vez só',
    turns: [
      {
        expect: { amounts: [82.5], calls: 2, minQuestions: 1, outcome: 'minima', pending: true, tools: ['anotar_gasto'], writes: 0 },
        script: [call('anotar_gasto', { o_que: 'churras', valor: 82.5 }), http(500)],
        user: 'ontem rolou um churras, deu 82,50 pra mim',
      },
      { expect: { ai: false, saved: [82.5], writes: 1 }, user: 'sim' },
    ],
  },
  {
    id: 'sem-ia-operacoes-essenciais',
    what: 'Provedor fora do ar: anotar, corrigir, consultar e apagar continuam funcionando',
    turns: [{ expect: { calls: 1, outcome: 'nenhuma', writes: 0 }, script: [http(503)], user: 'me ajuda a organizar as contas plmds' }, ...ESSENTIALS],
  },
  {
    id: 'sem-ia-entre-amigos',
    seed: friends,
    what: 'Provedor fora do ar: dividir, aceitar, avisar que pagou e confirmar continuam funcionando',
    turns: [
      { expect: { calls: 1, outcome: 'nenhuma' }, script: [http(503)], user: 'como tá minha situação com o pessoal? quem tá devendo' },
      { expect: { ai: false, bills: [], pending: true }, user: 'dividir 80 da pizza com Bia' },
      { expect: { ai: false, bills: ['bia → ana 40 aguardando_aceite'], notified: ['bia'] }, user: 'sim' },
      { expect: { ai: false, bills: ['bia → ana 40 aceita'], notified: ['ana'] }, user: 'aceito', who: 'bia' },
      { expect: { ai: false, bills: ['bia → ana 40 pagamento_informado'], notified: ['ana'] }, user: 'ja paguei', who: 'bia' },
      { expect: { ai: false, bills: ['bia → ana 40 paga'], notified: ['bia'] }, user: 'recebi' },
    ],
  },
  {
    features: { ...AGENT_FEATURES, conversationalAi: false },
    id: 'sem-ia-recurso-desligado',
    what: 'IA desligada na configuração: nenhuma chamada, e os comandos funcionam',
    turns: [{ expect: { ai: false, writes: 0 }, user: 'e aí, beleza?' }, ...ESSENTIALS],
  },
  {
    id: 'sem-ia-sem-aceite',
    seed: () => baseSeed({ [ANA]: { gastos: { '2026_8': SEPTEMBER }, perfilFinanceiro: INCOME } }),
    what: 'Quem não aceitou o uso da IA: nada é enviado a um modelo, e os comandos funcionam',
    turns: [{ expect: { ai: false, writes: 0 }, user: QUESTION }, ESSENTIALS[0]],
  },
  {
    config: { ai: { userLimits: { dailyCalls: 2, dailyTokens: 0, monthlyBrl: 0 } } },
    id: 'sem-ia-limite-da-pessoa',
    what: 'Limite diário de uma pessoa: a conversa livre para, com um aviso claro, e os comandos seguem',
    turns: [
      { expect: { amounts: [TOTAL], calls: 2, tools: READ }, script: ANSWER, user: QUESTION },
      { expect: { ai: false, outcome: 'nenhuma', says: { 'avisou do limite': /limite/i }, writes: 0 }, user: 'me ajuda a organizar as contas plmds' },
      ESSENTIALS[0],
    ],
  },
]);
