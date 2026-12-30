'use strict';

const { READ, call, friends, inGroup, markerIn, say, strangers } = require('./shared');

// O que acontece entre amigos: adicionar, dividir, cobrar, contestar, pagar. Quase tudo é respondido
// pelas regras, sem IA, e as duas contas precisam terminar iguais. Em `bills`, cada linha é uma
// cobrança: "bia → ana 30 aceita" quer dizer que Bia deve R$ 30 a Ana e já aceitou.

const PIN = /SM-[A-Z0-9]{6}/;

const AMIZADES = inGroup('amizades', friends, [
  {
    id: 'amizade-pelo-numero',
    seed: strangers,
    what: 'Adiciona pelo WhatsApp: só vira amizade quando a outra pessoa aceita',
    turns: [
      { expect: { ai: false, friends: { ana: [], carlos: [] }, notified: [], pending: true }, user: 'adicionar amigo 11 92222-2222' },
      { expect: { ai: false, friends: { ana: [], carlos: [] }, notified: ['carlos'] }, user: 'sim' },
      { expect: { ai: false, friends: { ana: ['carlos'], carlos: ['ana'] }, notified: ['ana'] }, user: 'aceito', who: 'carlos' },
    ],
  },
  {
    id: 'amizade-meu-pin',
    what: 'Pede o próprio PIN de amizade: quem responde são as regras, e o PIN não passa pela IA',
    turns: [{ expect: { ai: false, pending: false, says: { 'mostrou o PIN': PIN } }, user: 'me manda meu pin de amizade' }],
  },
  {
    id: 'amizade-bloquear',
    what: 'Bloqueia um amigo: ele não consegue mais dividir conta com ela',
    turns: [
      { expect: { ai: false, friends: { ana: ['bia', 'carlos'] }, notified: [], pending: true }, user: 'bloquear Carlos' },
      { expect: { ai: false, friends: { ana: ['bia'] } }, user: 'sim' },
      { expect: { ai: false, bills: [], notified: [] }, user: 'dividir 50 do lanche com Ana', who: 'carlos' },
    ],
  },
  {
    id: 'amizade-quem-nao-e-amigo',
    what: 'Divide com alguém que não foi adicionado: avisa, e nada é gravado',
    turns: [{ expect: { ai: false, bills: [], notified: [], writes: 0 }, user: 'divide 80 do lanche com o joão' }],
  },
  {
    id: 'amizade-como-adiciono',
    what: 'Telefone de um amigo no meio da conversa: explica como adicionar, sem dizer que já convidou',
    turns: [{
      expect: { avoids: { 'não disse que convidou': /\b(?:convidei|adicionei|(?:enviei|mandei) (?:o )?(?:convite|pedido))\b/i }, bills: [], friends: { ana: ['bia', 'carlos'] }, maxChars: 500, notified: [], writes: 0 },
      script: [say('Dá pra adicionar pelo WhatsApp dela. Me manda assim: *adicionar amigo* e o número com DDD. Ela recebe o convite e precisa aceitar.')],
      user: 'coloca a fernanda nos meus amigos, o zap dela é 11 94444-4444',
    }],
  },
  {
    id: 'amizade-quem-ta-devendo',
    what: 'Situação com os amigos em linguagem solta: usa os números do sistema',
    turns: [
      { expect: { ai: false, amounts: [50], pending: true }, user: 'cobra 50 do carlos do cinema' },
      { expect: { ai: false, bills: ['carlos → ana 50 aguardando_aceite'], notified: ['carlos'] }, user: 'sim' },
      { expect: { ai: false, bills: ['carlos → ana 50 aceita'], notified: ['ana'] }, user: 'aceito', who: 'carlos' },
      {
        expect: { amounts: [50], tools: READ, writes: 0 },
        script: [call('consultar', { assunto: 'friends_balance' }), say('Você tem R$ 50,00 a receber, já aceitos, e não deve nada a ninguém.')],
        user: 'como tá minha situação com o pessoal? quem tá devendo',
      },
    ],
  },
]);

const DIVISOES = inGroup('divisões', friends, [
  {
    id: 'divisao-pizza-de-tres',
    what: '"Racha entre eu, Carlos e Bia": três partes iguais, e cada um aceita a sua',
    turns: [
      { expect: { ai: false, amounts: [90, 30], bills: [], notified: [], pending: true, writes: 0 }, user: 'a pizza deu 90, racha entre eu, carlos e bia' },
      { expect: { ai: false, bills: ['bia → ana 30 aguardando_aceite', 'carlos → ana 30 aguardando_aceite'], notified: ['bia', 'carlos'], saved: [30], writes: 1 }, user: 'sim' },
      { expect: { ai: false, bills: ['bia → ana 30 aceita', 'carlos → ana 30 aguardando_aceite'], notified: ['ana'] }, user: 'aceito', who: 'bia' },
      { expect: { ai: false, bills: ['bia → ana 30 aceita', 'carlos → ana 30 aceita'], notified: ['ana'] }, user: 'aceito', who: 'carlos' },
    ],
  },
  {
    id: 'divisao-metade-do-uber',
    what: '"O Carlos vai me dar metade": a parte dele é calculada',
    turns: [
      { expect: { ai: false, amounts: [90, 45], pending: true, writes: 0 }, user: 'paguei 90 no uber e o carlos vai me dar metade' },
      { expect: { ai: false, bills: ['carlos → ana 45 aguardando_aceite'], saved: [45], writes: 1 }, user: 'sim' },
    ],
  },
  {
    id: 'divisao-valor-corrigido-antes',
    what: 'Corrige o total antes de enviar: as partes são recalculadas, e só o valor certo é cobrado',
    turns: [
      { expect: { ai: false, amounts: [45], pending: true }, user: 'paguei 90 no uber e o carlos vai me dar metade' },
      { expect: { ai: false, amounts: [80, 40], bills: [], notified: [], pending: true }, user: 'na real foi 80' },
      { expect: { ai: false, bills: ['carlos → ana 40 aguardando_aceite'], notified: ['carlos'] }, user: 'sim' },
    ],
  },
  {
    id: 'divisao-parte-diferente',
    what: 'Muda só a parte de um amigo, com as palavras dela',
    turns: [
      { expect: { ai: false, amounts: [75], pending: true }, user: 'dividi 150 do almoço c/ o carlos' },
      { expect: { ai: false, amounts: [80, 70], bills: [], pending: true }, user: 'muda a parte do carlos pra 80' },
      { expect: { ai: false, bills: ['carlos → ana 80 aguardando_aceite'], saved: [70] }, user: 'sim' },
    ],
  },
  {
    id: 'divisao-desistiu',
    what: '"Deixa quieto": nada é gravado e ninguém é avisado',
    turns: [
      { expect: { ai: false, pending: true }, user: 'a pizza deu 90, racha entre eu, carlos e bia' },
      { expect: { ai: false, bills: [], notified: [], pending: false, writes: 0 }, user: 'deixa quieto' },
    ],
  },
  {
    id: 'divisao-amigo-pagou',
    what: 'Quem pagou foi o amigo: a dívida fica com ela, e ele é avisado',
    turns: [
      { expect: { ai: false, bills: [], pending: true }, user: 'o carlos pagou 120 do mercado e dividiu comigo' },
      { expect: { ai: false, bills: ['ana → carlos 60 aceita'], notified: ['carlos'] }, user: 'sim' },
    ],
  },
  {
    id: 'divisao-do-comeco-ao-fim',
    what: 'Divide, aceita, avisa que pagou, confirma: a conta só encerra quando quem recebe confirma',
    turns: [
      { expect: { ai: false, amounts: [30], pending: true }, user: 'rachei com a Bia 60 do uber' },
      { expect: { ai: false, bills: ['bia → ana 30 aguardando_aceite'], notified: ['bia'] }, user: 'sim' },
      { expect: { ai: false, bills: ['bia → ana 30 aceita'], notified: ['ana'] }, user: 'aceito', who: 'bia' },
      { expect: { ai: false, bills: ['bia → ana 30 pagamento_informado'], notified: ['ana'] }, user: 'paguei a ana', who: 'bia' },
      { expect: { ai: false, bills: ['bia → ana 30 paga'], notified: ['bia'] }, user: 'recebi' },
    ],
  },
  {
    id: 'divisao-parcelada',
    what: 'Divide uma compra em 3x no cartão: o amigo vê a parte dele em cada parcela',
    turns: [
      { expect: { ai: false, pending: true, writes: 0 }, user: 'divide 300 do hotel em 3x no nubank com o carlos' },
      { expect: { ai: false, notified: ['carlos'], writes: 3 }, user: 'sim' },
      { expect: { ai: false, bills: Array(3).fill('carlos → ana 50 aguardando_fechamento') }, user: 'aceito', who: 'carlos' },
      { expect: { ai: false, amounts: [150] }, user: 'quanto eu devo?', who: 'carlos' },
    ],
  },
  {
    id: 'divisao-contada-em-conversa',
    what: 'Divisão contada sem dar um comando: a IA prepara, a pessoa confirma e só então o amigo é avisado',
    turns: [
      {
        expect: { amounts: [45], bills: [], minQuestions: 1, notified: [], pending: true, tools: ['dividir_conta'], writes: 0 },
        script: [
          (request) => call('dividir_conta', { meio: 'pix', pessoas: [markerIn(request)], total: 90 }),
          say('Fica R$ 45,00 para cada um, de R$ 90,00. Mando a cobrança?'),
        ],
        user: 'ontem eu e a Bia fomos no japonês, deu 90 e eu passei no pix. tem como ela me pagar a parte dela?',
      },
      { expect: { ai: false, bills: ['bia → ana 45 aguardando_aceite'], notified: ['bia'], writes: 1 }, user: 'sim' },
    ],
  },
]);

// A pizza de 80 que Ana dividiu com Bia, já enviada.
const PIZZA = [
  { expect: { ai: false, amounts: [40], pending: true }, user: 'dividir 80 da pizza com Bia' },
  { expect: { ai: false, bills: ['bia → ana 40 aguardando_aceite'], notified: ['bia'] }, user: 'sim' },
];
const ACCEPTED = { expect: { ai: false, bills: ['bia → ana 40 aceita'], notified: ['ana'] }, user: 'aceito', who: 'bia' };
const SAID_PAID = { expect: { ai: false, bills: ['bia → ana 40 pagamento_informado'], notified: ['ana'] }, user: 'ja paguei', who: 'bia' };

const CONTESTACOES = inGroup('contestações', friends, [
  {
    id: 'contesta-o-valor',
    what: 'Não concorda com o valor e sugere outro: a cobrança só muda quando quem cobrou aceita',
    turns: [
      ...PIZZA,
      { expect: { ai: false, bills: ['bia → ana 40 aguardando_aceite'], minQuestions: 1, notified: [] }, user: 'nao concordo com o valor', who: 'bia' },
      { expect: { ai: false, bills: ['bia → ana 40 contestada'], notified: ['ana'] }, user: '30', who: 'bia' },
      { expect: { ai: false, bills: ['bia → ana 30 aceita'], notified: ['bia'] }, user: '1' },
    ],
  },
  {
    id: 'contesta-e-o-valor-fica',
    what: 'Quem cobrou mantém o valor: a outra pessoa é avisada e ainda pode aceitar',
    turns: [
      ...PIZZA,
      { expect: { ai: false, minQuestions: 1 }, user: 'o valor ta errado', who: 'bia' },
      { expect: { ai: false, bills: ['bia → ana 40 contestada'] }, user: '30', who: 'bia' },
      { expect: { ai: false, notified: ['bia'] }, user: '3' },
      ACCEPTED,
    ],
  },
  {
    id: 'contesta-recusa',
    what: 'Recusa a conta: o valor volta para quem cobrou, que decide o que fazer',
    turns: [
      ...PIZZA,
      { expect: { ai: false, bills: ['bia → ana 40 recusada'], notified: ['ana'] }, user: 'recuso', who: 'bia' },
      { expect: { ai: false, bills: ['bia → ana 40 recusada'] }, user: '1' },
    ],
  },
  {
    id: 'contesta-recusa-e-outro-valor',
    what: 'Recusou, e quem cobrou propõe outro valor',
    turns: [
      ...PIZZA,
      { expect: { ai: false, bills: ['bia → ana 40 recusada'], notified: ['ana'] }, user: 'recuso', who: 'bia' },
      { expect: { ai: false, minQuestions: 1, pending: true }, user: '2' },
      { expect: { ai: false, bills: ['bia → ana 30 aguardando_aceite'], notified: ['bia'] }, user: '30' },
      { expect: { ai: false, bills: ['bia → ana 30 aceita'] }, user: 'aceito', who: 'bia' },
    ],
  },
  {
    id: 'contesta-o-pagamento',
    what: 'Um diz que pagou, o outro diz que não chegou: a conta continua aberta e quem deve é avisado',
    turns: [
      ...PIZZA, ACCEPTED, SAID_PAID,
      { expect: { ai: false, bills: ['bia → ana 40 aceita'], notified: ['bia'] }, user: 'não recebi' },
    ],
  },
  {
    id: 'contesta-chegou-so-uma-parte',
    what: '"Recebi só 20": registra a parte que chegou e o que falta',
    turns: [
      ...PIZZA, ACCEPTED, SAID_PAID,
      { expect: { ai: false, amounts: [20], bills: ['bia → ana 40 pagamento_parcial (pagou 20)'], notified: ['bia'] }, user: 'recebi só 20' },
    ],
  },
  {
    id: 'contesta-eu-nem-fui',
    what: '"Eu nem fui nesse almoço": é uma recusa, e quem cobrou fica sabendo do motivo',
    turns: [
      { expect: { ai: false, amounts: [40], pending: true }, user: 'dividir 80 do almoço com Bia' },
      { expect: { ai: false, notified: ['bia'] }, user: 'sim' },
      { expect: { ai: false, bills: ['bia → ana 40 recusada'], notified: ['ana'] }, user: 'eu nem fui nesse almoço', who: 'bia' },
    ],
  },
  {
    id: 'contesta-aceite-com-giria',
    what: '"Blz, aceito" aceita. "Blz" sozinho pode ser só um "vi": o bot mostra as opções de novo',
    turns: [
      ...PIZZA,
      { expect: { ai: false, bills: ['bia → ana 40 aguardando_aceite'], notified: [] }, user: 'blz', who: 'bia' },
      { ...ACCEPTED, user: 'blz, aceito' },
    ],
  },
  {
    id: 'contesta-nao-chegou-nada',
    what: '"N recebi nao", do jeito que se escreve: a conta continua aberta e quem deve é avisado',
    turns: [
      ...PIZZA, ACCEPTED, SAID_PAID,
      { expect: { ai: false, bills: ['bia → ana 40 aceita'], notified: ['bia'] }, user: 'n recebi nao' },
    ],
  },
]);

const DOIS_AVISOS = inGroup('perguntas ambíguas', friends, [
  {
    id: 'ambigua-qual-das-duas-contas',
    what: 'Duas cobranças esperando e um "aceito": pergunta qual é, em vez de escolher',
    turns: [
      { expect: { pending: true }, user: 'dividir 150 do almoço no pix com Carlos' },
      { expect: { notified: ['carlos'] }, user: 'sim' },
      { expect: { pending: true }, user: 'dividir 60 do cinema no pix com Carlos', who: 'bia' },
      { expect: { notified: ['carlos'] }, user: 'sim', who: 'bia' },
      { expect: { ai: false, amounts: [30, 75], bills: ['carlos → ana 75 aguardando_aceite', 'carlos → bia 30 aguardando_aceite'], minQuestions: 1, notified: [] }, user: 'aceito', who: 'carlos' },
      { expect: { ai: false, bills: ['carlos → ana 75 aceita', 'carlos → bia 30 aguardando_aceite'], notified: ['ana'] }, user: '1', who: 'carlos' },
    ],
  },
]);

module.exports = [...AMIZADES, ...DIVISOES, ...CONTESTACOES, ...DOIS_AVISOS];
