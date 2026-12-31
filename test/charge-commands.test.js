'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseObligationCommand, subjectWords } = require('../src/bot/charge-commands');

// O que cada frase quer dizer. Aqui só se lê: quem sabe se existe uma cobrança assim é a conversa.
const plain = (text) => {
  const { raw, ...reading } = parseObligationCommand(text) || {};

  return Object.keys(reading).length ? reading : null;
};

function readsAs(cases) {
  for (const [text, expected] of cases) {
    const reading = plain(text);

    if (expected === null) {
      assert.equal(reading, null, `"${text}" não é sobre uma cobrança: ${JSON.stringify(reading)}`);
      continue;
    }

    assert.ok(reading, `"${text}" não foi entendido`);

    for (const [field, value] of Object.entries(expected)) {
      assert.deepEqual(reading[field] ?? null, value, `"${text}": ${field} (${JSON.stringify(reading)})`);
    }
  }
}

test('leitura: as consultas do jeito que as pessoas pedem', () => {
  readsAs([
    ['Pendentes', { action: 'pending' }],
    ['Minhas pendências', { action: 'pending' }],
    ['Tenho alguma coisa pendente?', { action: 'pending' }],
    ['tem algo esperando por mim?', null],
    ['tem alguma coisa pendente pra mim?', { action: 'pending' }],
    ['Quem me deve?', { action: 'list', role: 'credor' }],
    ['quem é que me deve', { action: 'list', role: 'credor' }],
    ['Quanto eu devo?', { action: 'list', role: 'devedor' }],
    ['Contas que dividi', { action: 'splits' }],
    ['Cobranças aguardando confirmação', { action: 'list', filter: 'confirmacao' }],
    ['Cobranças vencidas', { action: 'list', filter: 'vencidas' }],
    ['Pagamentos pendentes', { action: 'list', filter: 'pagamentos' }],
    ['Histórico de pagamentos', { action: 'history', name: null }],
    ['histórico de pagamentos com o Carlos', { action: 'history', name: 'carlos' }],
    ['cobranças com Carlos', { action: 'list_with', name: 'carlos' }],
    ['detalhes da cobrança 2', { action: 'details', index: 2 }],
  ]);
});

test('leitura: aceitar, recusar e contestar', () => {
  readsAs([
    ['aceitar 1', { action: 'accept', index: 1 }],
    ['aceitar cobrança', { action: 'accept', index: null }],
    ['aceito', { action: 'accept', natural: true }],
    ['ok, aceito', { action: 'accept', natural: true }],
    ['aceitar todas', { action: 'accept', all: true }],
    ['aceitar a do Carlos', { action: 'accept', about: 'do carlos', soft: true }],
    ['recusar 2 motivo não fui', { action: 'refuse', index: 2, reason: 'não fui' }],
    ['recuso', { action: 'refuse', natural: true }],
    ['não aceito', { action: 'refuse', natural: true }],
    ['contestar 1 era 40', { action: 'contest', index: 1, suggested: 40 }],
    ['contestar cobrança 3 valor 20', { action: 'contest', index: 3, suggested: 20 }],
    ['contesto, o certo é 40', { action: 'contest', soft: true, suggested: 40 }],
    ['minha parte era 50', { action: 'contest', own: true, suggested: 50 }],
    ['não, a minha parte era 50', { action: 'contest', own: true, suggested: 50 }],
    ['minha parte é 50 por mês', { action: 'contest', per: 'parcela', suggested: 50 }],
    ['minha parte era 150 no total', { action: 'contest', per: 'total', suggested: 150 }],
  ]);
});

test('leitura: a conta dita pelo nome, com o valor e o motivo separados dela', () => {
  readsAs([
    ['contestar mercado', { about: 'mercado', action: 'contest', reason: '', suggested: null }],
    ['contestar o mercado, foi 60', { about: 'mercado', action: 'contest', suggested: 60 }],
    ['contestar o valor do mercado', { about: 'mercado', action: 'contest', suggested: null }],
    ['contestar mercado valor 60 motivo desconto', { about: 'mercado', action: 'contest', reason: 'desconto', suggested: 60 }],
    ['recusar mercado porque não comi', { about: 'mercado', action: 'refuse', reason: 'não comi', titled: true }],
    ['recusar a pizza', { about: 'pizza', action: 'refuse', soft: true }],
    ['aceitar mercado', { about: 'mercado', action: 'accept', titled: true }],
    // Sem um número já dito na lista, "50" tanto pode ser a cobrança 50 quanto o valor certo.
    ['contestar 50', { action: 'contest', ambiguousNumber: true, index: 50, suggested: null }],
  ]);
  assert.equal(parseObligationCommand('contestar essa cobrança').about, undefined, 'sem nome nenhum, é a conta de que se está falando');
});

test('leitura: desistir de uma conta, de uma pessoa ou de tudo', () => {
  readsAs([
    ['cancelar a divisão da pizza', { about: 'da pizza', action: 'cancel', all: true, isSplit: true }],
    ['cancelar todas as cobranças do Carlos', { about: 'do carlos', action: 'cancel', all: true }],
    ['não quero mais cobrar o Carlos', { action: 'cancel', all: true, name: 'carlos', soft: true }],
    ['o Carlos não precisa mais pagar o uber', { about: 'uber', action: 'cancel', all: true, name: 'carlos' }],
    ['cancelar cobrança 2', { action: 'cancel', index: 2 }],
  ]);

  // Assinatura, meta, conta da casa e pergunta aberta: nada disso é cobrança.
  for (const text of ['cancelar', 'cancelar netflix', 'cancelar meta viagem', 'cancelar o aluguel', 'cancela']) {
    assert.equal(parseObligationCommand(text), null, text);
  }
});

test('leitura: quem cobrou muda, mantém, cancela ou lembra', () => {
  readsAs([
    ['mudar cobrança 2 para 50', { action: 'propose', amount: 50, index: 2 }],
    ['mudar a cobrança do almoço para 50', { about: 'do almoco', action: 'propose', amount: 50 }],
    ['a parte do Gabriel é 50', { action: 'propose', amount: 50, name: 'gabriel', soft: true }],
    ['aprovar sugestão', { action: 'approve_suggestion', index: null }],
    ['manter cobrança 3', { action: 'keep', index: 3 }],
    ['cancelar cobrança 1', { action: 'cancel', index: 1 }],
    ['cancelar a cobrança do cinema', { about: 'do cinema', action: 'cancel' }],
    ['lembrar Carlos', { action: 'remind', name: 'carlos', soft: true }],
    ['mandar um lembrete para o Carlos', { action: 'remind', name: 'carlos' }],
    ['cobrar o Carlos de novo', { action: 'remind', name: 'carlos', soft: true }],
    ['silenciar lembretes', { action: 'silence', value: true }],
    ['reativar lembretes', { action: 'silence', value: false }],
  ]);
});

test('leitura: quem devia conta que pagou', () => {
  readsAs([
    ['paguei', { action: 'inform_payment', amount: null }],
    ['já paguei', { action: 'inform_payment', amount: null }],
    ['paguei metade', { action: 'inform_payment', half: true }],
    ['paguei cobrança 2', { action: 'inform_payment', index: 2 }],
    ['paguei 30 da cobrança 2', { action: 'inform_payment', amount: 30, index: 2 }],
    ['paguei 30 daqueles 100', { action: 'inform_payment', amount: 30, of: 100 }],
    ['paguei 30 pro Carlos', { action: 'inform_payment', amount: 30, name: 'carlos' }],
    ['fiz um pix de 20 pra Ana', { action: 'inform_payment', amount: 20, name: 'ana' }],
    ['mandei 20 pra ela', { action: 'inform_payment', amount: 20, pronoun: true }],
    // Sem ninguém com esse nome, a conversa procura a conta que explica a frase.
    ['paguei a cobrança do almoço', { action: 'inform_payment', name: 'cobranca do almoco' }],
    ['paguei minha parte do cinema', { about: 'minha parte do cinema', action: 'inform_payment', sure: true }],
    ['fiz o pix do cinema', { about: 'do cinema', action: 'inform_payment', sure: true }],
    ['quitei tudo com a Ana', { action: 'inform_payment', all: true, sure: true }],
    // Estas também podem ser um gasto: sem uma conta assim, a frase segue para o resto do bot.
    ['paguei o almoço', { action: 'inform_payment', name: 'almoco' }],
    ['paguei o almoço da Ana', { action: 'inform_payment', name: 'almoco da ana' }],
    ['paguei 50 de mercado', { action: 'inform_payment', loose: true, sure: false }],
    ['paguei 20 do almoço', { action: 'inform_payment', amount: 20, loose: null, sure: false }],
    ['vou pagar o Carlos amanhã', { action: 'promise', soft: true }],
  ]);
});

test('leitura: quem cobrou conta que recebeu', () => {
  readsAs([
    ['recebi', { action: 'confirm_receipt', amount: null }],
    ['recebi 20 do Carlos', { action: 'confirm_receipt', amount: 20, name: 'carlos' }],
    ['Gabriel me pagou 30 daqueles 100', { action: 'confirm_receipt', amount: 30, name: 'gabriel', of: 100 }],
    ['ele já me mandou 20', { action: 'confirm_receipt', amount: 20, name: null, pronoun: true }],
    ['o Carlos já me devolveu os 20 do uber', { about: 'do uber o carlos', action: 'confirm_receipt', amount: 20 }],
    ['a Bia pagou o cinema', { about: 'o cinema bia', action: 'confirm_receipt', onlyNamed: true }],
    ['o Carlos pagou', { action: 'confirm_receipt', name: 'carlos', natural: true }],
    ['chegou', { action: 'confirm_receipt', natural: true }],
    ['o pix caiu', { action: 'confirm_receipt', natural: true }],
    ['não recebi', { action: 'deny_receipt' }],
    ['ainda não chegou', { action: 'deny_receipt', natural: true }],
  ]);
});

test('leitura: outros assuntos não viram cobrança', () => {
  readsAs([
    ['aceitar ia', null],
    ['aceitar amigo 1111', null],
    ['aceito os termos', null],
    ['recusar convite', null],
    ['apagar almoço', null],
    ['excluir 1', null],
    ['cobrar 50 do Carlos', null],
    ['chegou a conta de luz', null],
    ['gastei 50 no mercado', null],
    ['quanto gastei hoje?', null],
    ['o banco vai me cobrar juros?', null],
  ]);
});

test('leitura: as palavras que dizem de qual conta a frase fala', () => {
  assert.deepEqual(subjectWords('minha parte do cinema com a bia'), ['cinema', 'bia']);
  assert.deepEqual(subjectWords('tudo que eu devia'), []);
});
