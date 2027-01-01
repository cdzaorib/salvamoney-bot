'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createOpenQuestion, questionOf, readAnswer } = require('../src/bot/open-question');
const { baseSeed, createHarness, friendsSeed, USERS } = require('./helpers/assistant-harness');
const { connectedEnv, fakePluggy, onCard } = require('./helpers/fake-pluggy');

const { ana, bia } = USERS;
const NOW = new Date('2026-12-22T15:00:00.000Z');
const spent = (date, desc, value, extra = {}) => ({ cat: 'Outros', createdAt: `${date}T12:00:00.000Z`, date, desc, value, ...extra });
const names = (chat) => Object.values(chat.userValue(ana, 'gastos/2026_11') || {}).filter(Boolean).map(({ desc }) => desc).sort();

function start(user = {}, options = {}) {
  return createHarness({ now: NOW, seed: baseSeed({ [ana.tag]: user }), ...options });
}

test('entende o sim e o não do jeito que se escreve no WhatsApp', () => {
  for (const text of ['sim', 'Sim! 👍', '👍🏽', 'isso mesmo', 'claro que sim', 'com certeza', 'pode lançar', 'sim, pode anotar', 'quero sim', 'aham', 'anota aí']) {
    assert.equal(readAnswer(text).sure, true, text);
  }

  for (const text of ['não', 'Não!', '👎', 'melhor não', 'claro que não', 'não precisa', 'agora não', 'deixa pra lá', 'cancelar', 'esquece']) {
    const { no, sure, yes } = readAnswer(text);

    assert.deepEqual([no, sure, yes], [true, false, false], text);
  }

  for (const text of ['talvez', 'acho que sim', 'isso não', 'que isso', 'pode apagar', 'quero 500', 'mercado', 'salve', 'anota 50 mercado', '']) {
    const { no, yes } = readAnswer(text);

    assert.deepEqual([no, yes], [false, false], text);
  }

  // "Beleza" aceita uma proposta, mas é só conversa quando o assunto já é outro.
  for (const text of ['ok', 'beleza', 'beleza 👍', 'tá bom', 'fechou', 'certo']) {
    assert.deepEqual([readAnswer(text).yes, readAnswer(text).sure, readAnswer(text, { justAsked: false }).yes], [true, false, false], text);
  }
});

test('repete só a pergunta, sem o resumo que veio antes dela', () => {
  assert.equal(questionOf('Resumo longo\n\nTudo certo? Sim.\n\nQual delas?\n1. A\n\nResponda com o número.'), 'Qual delas?\n1. A\n\nResponda com o número.');
  assert.equal(questionOf('Uma linha\n\nResponda SIM'), 'Uma linha\n\nResponda SIM');
});

test('a pergunta some depois de três mensagens sobre outro assunto', async () => {
  const pendingAction = { expiresAt: '2026-12-22T15:30:00.000Z', pergunta: 'Quer?', tipo: 'copiloto' };
  let session = { pendingAction, user: '111111' };
  const question = createOpenQuestion({ getSession: async () => session, now: () => NOW, saveSession: async (_phone, data) => { session = data; } });
  const pass = () => question.afterMessage('55', pendingAction);

  await pass();
  await pass();
  assert.equal(session.pendingAction, pendingAction);
  // Lembrar da pergunta dá mais uma chance de responder.
  assert.match(await question.repeat('55'), /é sobre isto\?\n\nQuer\?/);
  await pass();
  assert.equal(session.pendingAction, pendingAction);
  assert.equal(question.read('55', pendingAction, 'sim').unclear, false);
  assert.equal(await question.repeat('55'), null, 'não repete para sempre');
  await pass();
  assert.deepEqual(session, { user: '111111' });
});

test('beleza aceita o que o bot acabou de propor', async () => {
  const chat = start({ gastos: { '2026_11': { a: spent('2026-12-20', 'Farmácia', 80) } } });

  await chat.say(ana, 'revisar');
  await chat.say(ana, 'mudar farmacia para saude');
  assert.equal(chat.userValue(ana, 'gastos/2026_11/a').cat, 'Saúde');
  // A pergunta agora é se vale para as próximas compras.
  assert.match(await chat.say(ana, 'beleza'), /Combinado ✅ As próximas compras em \*Farmácia\* vão para \*Saúde\*/);
  assert.equal(await chat.say(ana, 'beleza'), 'Combinado. Quando quiser, é só escrever.');
});

test('resposta que não serve repete a pergunta, e cancelar encerra', async () => {
  const chat = start();

  await chat.say(ana, 'recebo 5000 todo dia 5');
  assert.match(await chat.say(ana, 'talvez'), /^🤔 Não entendi\. Esta pergunta ficou em aberto:\n\nQual você quer como meta\?.*\n\nPara deixar para lá, responda \*cancelar\*\.$/s);
  assert.match(await chat.say(ana, 'xpto blablabla'), /Qual você quer como meta\?/);
  assert.match(await chat.say(ana, 'cancelar'), /Tudo bem/);
  assert.match(await chat.say(ana, 'sim'), /Não tenho nenhuma pergunta em aberto/);
  assert.match(await chat.say(ana, 'xpto blablabla'), /^🤔 Não entendi essa\. Pode dizer de outro jeito\?/);
});

test('um sim depois de outro assunto confirma a pergunta antes de lançar', async () => {
  const chat = start({}, { env: connectedEnv(ana), fetchImpl: fakePluggy({ pages: [[onCard('a', 'PADARIA DO ZE', 18.5, '2026-12-20')]] }).fetchImpl });

  assert.match(await chat.say(ana, 'conciliar banco'), /1 compra nova/);
  assert.match(await chat.say(ana, 'gastei 30 no açougue'), /30,00/);
  assert.match(await chat.say(ana, 'sim'), /^🤔 \*Ainda não fiz nada\.\* Só para eu não errar, é sobre isto\?\n\n🏦 Lanço nos seus gastos a \*compra nova\* do banco \(R\$ 18,50\)\? Responda \*SIM\*/);
  assert.deepEqual(names(chat), ['açougue']);
  assert.match(await chat.say(ana, 'sim'), /Lancei 1 compra/);
  assert.deepEqual(names(chat), ['Padaria do Ze', 'açougue']);

  // Três mensagens depois, a pergunta já não vale.
  assert.match(await chat.say(ana, 'desfazer conciliação'), /Desfiz|Tirei/);
  assert.match(await chat.say(ana, 'conciliar banco'), /1 compra nova/);

  for (const text of ['gastei 10 no café', 'gastei 11 no lanche', 'gastei 12 na banca']) {
    await chat.say(ana, text);
  }

  assert.match(await chat.say(ana, 'sim'), /Não tenho nenhuma pergunta em aberto/);
  assert.equal(names(chat).includes('Padaria do Ze'), false);
});

test('um número solto depois de uma lista numerada não vira valor', async () => {
  const chat = createHarness({ now: NOW, seed: friendsSeed() });

  await chat.say(ana, 'cobrar 20 do Carlos pelo Uber');
  await chat.say(ana, 'sim');
  await chat.say(ana, 'cobrar 30 da Bia pelo cinema');
  await chat.say(ana, 'sim');
  assert.match(await chat.say(ana, 'dividir a pizza com o Carlos'), /Qual foi o valor total\?/);
  assert.match(await chat.say(ana, 'pendências'), /^1\. [^]*^2\. /m);
  // "2" pode ser o segundo item da lista. Só depois de ver a pergunta de novo ele é o valor.
  assert.match(await chat.say(ana, '2'), /é sobre isto\?\n\nQual foi o valor total\?/);
  assert.match(await chat.say(ana, '80'), /Total: R\$ 80,00/);

  // Sem lista no meio, o número responde à pergunta mesmo depois de outra mensagem.
  await chat.say(ana, 'cancelar');
  assert.match(await chat.say(ana, 'dividir o jantar com o Carlos'), /Qual foi o valor total\?/);
  await chat.say(ana, 'obrigada');
  assert.match(await chat.say(ana, '90'), /Total: R\$ 90,00/);
});

test('na revisão, sim tira o que sobra e não mantém os dois', async () => {
  const twice = { a: spent('2026-12-20', 'Farmácia', 80), b: spent('2026-12-20', 'farmacia', 80) };
  const same = start({ gastos: { '2026_11': twice } });

  assert.match(await same.say(ana, 'revisar'), /Esse gasto está duas vezes\?/);
  assert.match(await same.say(ana, 'sim'), /Revisão concluída/);
  assert.equal(names(same).length, 1);

  const other = start({ gastos: { '2026_11': twice } });

  await other.say(ana, 'revisar');
  assert.match(await other.say(ana, 'não'), /Revisão concluída!\*\nNenhum valor foi alterado/);
  assert.equal(names(other).length, 2);
  assert.match(await other.say(ana, 'revisar'), /Seus números estão limpos/, 'a resposta ficou guardada');

  const later = start({ gastos: { '2026_11': twice } });

  await later.say(ana, 'revisar');
  assert.match(await later.say(ana, 'agora não'), /Parei por aqui/);
  assert.match(await later.say(ana, 'revisar'), /Esse gasto está duas vezes\?/);
});

test('um não solto não conta a fatura como gasto', async () => {
  const chat = start();

  assert.match(await chat.say(ana, 'paguei a fatura 850'), /Você já anota aqui as compras desse cartão\?/);
  assert.match(await chat.say(ana, 'gastei 30 no açougue'), /30,00/);
  assert.match(await chat.say(ana, 'não'), /é sobre isto\?[\s\S]*Você já anota aqui/);
  assert.deepEqual(names(chat), ['açougue']);
  assert.match(await chat.say(ana, 'cancelar'), /não anotei nada/);
  assert.equal(chat.userValue(ana, 'preferencias'), undefined);
  assert.equal(chat.userValue(ana, 'pagamentosFatura'), undefined);
});

test('divisão com amigos também não aceita um sim de outra conversa', async () => {
  const chat = createHarness({ now: NOW, seed: friendsSeed() });

  await chat.say(ana, 'dividir 80 da pizza no pix com Bia');
  assert.match(await chat.say(ana, 'quanto gastei hoje?'), /Não encontrei gastos hoje/);
  assert.match(await chat.say(ana, 'sim'), /é sobre isto\?/);
  assert.equal(chat.userValue(bia, 'cobrancasRecebidas'), undefined);
  await chat.say(ana, 'sim');
  assert.equal(Object.keys(chat.userValue(bia, 'cobrancasRecebidas')).length, 1);
});

test('um ok depois de outro assunto mostra a pergunta de novo, em vez de dizer "combinado" sem ter feito nada', async () => {
  const chat = createHarness({ now: NOW, seed: friendsSeed() });

  await chat.say(ana, 'dividir 80 da pizza no pix com Bia');
  assert.match(await chat.say(ana, 'quanto gastei hoje?'), /Não encontrei gastos hoje/);

  const reply = await chat.say(ana, 'ok');

  assert.match(reply, /^🤔 Só para eu não errar, é sobre isto\?\n\nPosso enviar a solicitação\?/);
  assert.doesNotMatch(reply, /Combinado/);
  assert.equal(chat.userValue(bia, 'cobrancasRecebidas'), undefined);
  // Mostrada a pergunta, o "beleza" seguinte vale como resposta.
  assert.match(await chat.say(ana, 'beleza'), /Divisão registrada ✅/);
  assert.equal(Object.keys(chat.userValue(bia, 'cobrancasRecebidas')).length, 1);
});

test('falha ao atualizar a pergunta não custa a resposta da pessoa', async () => {
  const errors = [];
  const chat = start({}, { logger: { error: (...args) => errors.push(args.join(' ')), info() {}, warn() {} } });

  await chat.say(ana, 'recebo 5000 todo dia 5');

  const stuck = chat.sessions[ana.phone];

  await chat.say(ana, 'gastei 10 no café');
  await chat.say(ana, 'gastei 11 no lanche');
  Object.defineProperty(chat.sessions, ana.phone, { configurable: true, get: () => stuck, set: () => { throw new Error('sem conexão com 5511911111111'); } });
  assert.match(await chat.say(ana, 'gastei 12 na banca'), /12,00/);
  assert.deepEqual(errors, ['[conversa] falha ao atualizar a pergunta em aberto.']);
});
