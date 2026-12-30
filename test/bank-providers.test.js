'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { bankConnectCsp, bankConnectPage } = require('../src/bank-connect-page');
const { createBankProviders, resolveBankProvider } = require('../src/bank/providers');
const { METHODS, SNAPSHOT_FIELDS, contractProblems } = require('../src/bank/providers/contract');
const { createPluggyProvider } = require('../src/bank/providers/pluggy');
const { createSimulatedProvider } = require('../src/bank/providers/simulated');
const { ALL_FEATURES, USERS, baseSeed, createHarness } = require('./helpers/assistant-harness');

// O contrato comum dos provedores bancários, a escolha por configuração e o banco de demonstração.

const { ana, carlos } = USERS;
const NOW = new Date('2026-12-22T15:00:00.000Z');
const tokenIn = (text) => text.match(/https:\/\/salva\.example\/banco\/conectar#([\w-]{43})/)?.[1];

function demo(options = {}) {
  // Qualquer chamada para fora derruba o teste: o banco de demonstração não fala com ninguém.
  const harness = createHarness({ configOverrides: { bank: { provider: 'simulado' }, nodeEnv: 'test', panelUrl: 'https://salva.example' }, features: ALL_FEATURES, now: NOW, seed: baseSeed(), ...options });
  const askLink = async (user) => tokenIn(await harness.say(user, 'conectar banco')) || tokenIn(await harness.say(user, 'sim'));
  const connect = async (user) => {
    const token = await askLink(user);
    const opened = await harness.service.bankLink.openLink(token);

    return { opened, registered: await harness.service.bankLink.registerItem(token, opened.connectionId), token };
  };

  return { ...harness, askLink, connect };
}

test('contrato: todo provedor tem as mesmas operações e nenhum faz pagamento', () => {
  const providers = [createPluggyProvider({ clientId: 'a', clientSecret: 'b' }), createSimulatedProvider()];

  providers.forEach((provider) => {
    assert.deepEqual(contractProblems(provider), [], provider.name);
    assert.equal(provider.capabilities.payments, false);
    METHODS.forEach((method) => assert.equal(typeof provider[method], 'function', `${provider.name}.${method}`));
  });

  const pluggy = providers[0];

  assert.deepEqual(contractProblems({ ...pluggy, capabilities: { ...pluggy.capabilities, payments: true } }), ['capabilities.payments precisa ser false: provedores bancários são somente leitura']);
  assert.deepEqual(contractProblems({ ...pluggy, capabilities: { ...pluggy.capabilities, connect: 'instant' } }), ['só o provedor de demonstração conecta sem um banco de verdade']);
  assert.ok(contractProblems({ name: 'X' }).length > 5, 'um objeto qualquer não passa');
  assert.equal(createPluggyProvider().isReady, false, 'sem chaves, o Pluggy não está pronto');
  // As chaves só aparecem no objeto que vai para o leitor, dentro do servidor.
  assert.deepEqual(pluggy.connectionOf(['x']), { clientId: 'a', clientSecret: 'b', itemIds: ['x'] });
});

test('escolha do provedor: Pluggy é o padrão, demonstração nunca em produção, Banco MCP ainda não', () => {
  assert.deepEqual(resolveBankProvider(''), { name: 'pluggy' });
  assert.deepEqual(resolveBankProvider(' Pluggy '), { name: 'pluggy' });
  assert.deepEqual(resolveBankProvider('simulado', { nodeEnv: 'development' }), { name: 'simulado' });
  assert.match(resolveBankProvider('simulado', { nodeEnv: 'production' }).error, /não pode ser usado em produção/);
  assert.match(resolveBankProvider('bancomcp').error, /ainda não lê contas e movimentações/);
  assert.match(resolveBankProvider('outro').error, /Valores aceitos: pluggy, simulado/);

  assert.throws(() => createBankProviders({ nodeEnv: 'production', provider: 'simulado' }), /não pode ser usado em produção/);
  assert.deepEqual(createBankProviders({}).names, ['pluggy'], 'sem pedir, o banco de demonstração nem é carregado');
  assert.equal(createBankProviders({}).byName('simulado'), null);
  assert.equal(createBankProviders({ nodeEnv: 'test', provider: 'simulado' }).active.name, 'simulado');
});

test('banco de demonstração: conecta sem falar com ninguém e avisa em toda resposta que os dados são inventados', async () => {
  const chat = demo();
  const notice = await chat.say(ana, 'conectar banco');

  assert.match(notice, /banco de demonstração/i);
  assert.match(notice, /Este banco não existe/);
  assert.doesNotMatch(notice, /Pluggy|senha é digitada/);

  const token = tokenIn(await chat.say(ana, 'sim'));
  const opened = await chat.service.bankLink.openLink(token);

  assert.equal(opened.mode, 'instant');
  assert.match(opened.connectionId, /^sim-[0-9a-f]{24}$/);
  assert.deepEqual(await chat.service.bankLink.registerItem(token, opened.connectionId), { banco: 'Banco de Demonstração' });
  assert.equal(Object.values(chat.userValue(ana, 'bancos').itens)[0].provedor, 'simulado', 'a conexão guarda de qual provedor é');

  for (const command of ['saldo bancário', 'extrato bancário', 'conciliar banco']) {
    const reply = await chat.say(ana, command);

    assert.match(reply, /🧪 \*Dados de demonstração\.\* Este banco não existe/, command);
  }

  assert.match(await chat.say(ana, 'saldo bancário'), /Conta de demonstração: R\$ /);
  assert.deepEqual(chat.userValue(carlos, 'bancos') ?? null, null, 'nada aparece na conta de outra pessoa');
});

test('banco de demonstração: os mesmos dados a cada consulta, no formato comum', async () => {
  const provider = createSimulatedProvider({ now: () => NOW });
  const { connectionId } = await provider.startConnection({ clientRef: 'ref-1' });
  const period = { from: '2026-11-01', to: '2026-12-22' };
  const first = await provider.fetchSnapshot(provider.connectionOf([connectionId]), period);
  const again = await provider.fetchSnapshot(provider.connectionOf([connectionId]), period);

  assert.deepEqual(first, again);
  assert.deepEqual(Object.keys(first).filter((key) => key !== 'simulated').sort(), [...SNAPSHOT_FIELDS].sort());
  assert.equal(first.simulated, true);
  assert.ok(first.rows.length > 20, 'há movimentações suficientes para testar a conciliação');
  assert.ok(first.rows.every(({ cents, date, flow, key, kind }) => Number.isSafeInteger(cents) && cents > 0 && date >= period.from && date <= period.to &&
    ['entrada', 'saida'].includes(flow) && ['BANK', 'CREDIT'].includes(kind) && /^[0-9a-f]{24}$/.test(key)));
  assert.equal(new Set(first.rows.map(({ key }) => key)).size, first.rows.length, 'cada movimentação tem a sua chave');
  assert.deepEqual(first.accounts.map(({ kind }) => kind), ['BANK', 'CREDIT']);

  // Outra conexão é outro "banco": os números não se repetem de uma pessoa para outra.
  const other = await provider.startConnection({ clientRef: 'ref-2' });

  assert.notDeepEqual((await provider.fetchSnapshot(provider.connectionOf([other.connectionId]), period)).rows, first.rows);
  // Um id que não tem o formato do provedor não lê nada.
  assert.equal((await provider.fetchSnapshot({ itemIds: ['../x', 'aaaaaaaa-0000-4000-8000-000000000001'] }, period)).available, false);
});

test('banco de demonstração: o id que vem do navegador não basta, e ninguém registra a conexão de outra pessoa', async () => {
  const chat = demo();
  const anaToken = await chat.askLink(ana);
  const carlosToken = await chat.askLink(carlos);
  const carlosOpened = await chat.service.bankLink.openLink(carlosToken);

  // Um id com o formato certo, que o servidor nunca abriu.
  assert.equal((await chat.service.bankLink.registerItem(anaToken, 'sim-0123456789abcdef01234567')).status, 403);
  // O id de outra pessoa, usado com o link da Ana.
  assert.equal((await chat.service.bankLink.registerItem(anaToken, carlosOpened.connectionId)).status, 403);
  assert.equal((await chat.service.bankLink.registerItem(anaToken, '../../usuarios')).status, 400);
  assert.equal(chat.userValue(ana, 'bancos')?.itens ?? null, null);

  // Com o próprio link, o Carlos registra a conexão dele.
  assert.deepEqual(await chat.service.bankLink.registerItem(carlosToken, carlosOpened.connectionId), { banco: 'Banco de Demonstração' });
  assert.match(await chat.say(ana, 'saldo bancário'), /ainda não tem banco conectado/);
});

test('banco de demonstração: desconectar apaga a conexão e fica registrado na atividade', async () => {
  const chat = demo();

  await chat.connect(ana);
  await chat.say(ana, 'desconectar banco');
  assert.match(await chat.say(ana, 'sim'), /Banco desconectado ✅/);
  assert.match(await chat.say(ana, 'saldo bancário'), /ainda não tem banco conectado/);
  assert.deepEqual(Object.values(chat.userValue(ana, 'auditoria')).filter(Boolean).map(({ detalhe, tipo }) => [tipo, detalhe]), [
    ['banco_conectado', 'Banco de Demonstração'], ['banco_desconectado', 'Banco de Demonstração'],
  ]);
});

test('troca de provedor: conexão de outro provedor não é lida, mas pode ser desconectada', async () => {
  const seed = baseSeed();

  seed.grupos.SALVAMONEY.usuarios[ana.tag].bancos = {
    codigo: 'a'.repeat(40), consentimento: { em: '2026-12-01T00:00:00.000Z', versao: 'bancos-v2' },
    itens: { 'sim-0123456789abcdef01234567': { banco: 'Banco de Demonstração', conectadoEm: '2026-12-01T00:00:00.000Z', provedor: 'simulado' } },
    telefone: ana.phone,
  };

  // O servidor voltou a usar o Pluggy; a chamada externa do teste falharia se algo fosse consultado.
  const chat = createHarness({
    configOverrides: { panelUrl: 'https://salva.example', pluggy: { clientId: 'app-exemplo', clientSecret: 'chave-exemplo' } }, features: ALL_FEATURES, now: NOW, seed,
  });

  assert.match(await chat.say(ana, 'saldo bancário'), /ainda não tem banco conectado|não respondeu|Para conectar/i);
  assert.match(await chat.say(ana, 'meus bancos'), /Banco de Demonstração/);
  await chat.say(ana, 'desconectar banco');
  assert.match(await chat.say(ana, 'sim'), /Banco desconectado ✅/);
  assert.equal(chat.userValue(ana, 'bancos').itens ?? null, null);
});

test('banco de demonstração: reconectar confirma a mesma conexão, sem criar outro banco', async () => {
  const chat = demo();
  const { opened } = await chat.connect(ana);
  const token = tokenIn(await chat.say(ana, 'reconectar banco'));
  const again = await chat.service.bankLink.openLink(token);

  assert.equal(again.connectionId, opened.connectionId);
  assert.equal(again.updateItem, opened.connectionId);
  assert.deepEqual(await chat.service.bankLink.registerItem(token, again.connectionId), { banco: 'Banco de Demonstração' });
  assert.deepEqual(Object.keys(chat.userValue(ana, 'bancos').itens), [opened.connectionId]);
});

test('banco de demonstração: toda movimentação leva a marca DEMO, que segue a linha aonde ela for', async () => {
  const provider = createSimulatedProvider({ now: () => NOW });
  const { connectionId } = await provider.startConnection({ clientRef: 'ref-1' });
  const { rows } = await provider.fetchSnapshot(provider.connectionOf([connectionId]), { from: '2026-10-01', to: '2026-12-22' });

  assert.ok(rows.length > 30);
  assert.ok(rows.every(({ description }) => description.startsWith('DEMO ')));
});

test('troca de provedor: o aceite dado a uma empresa não vale para outra', async () => {
  const seed = baseSeed();

  // A Ana aceitou a conexão quando o servidor usava o Pluggy.
  seed.grupos.SALVAMONEY.usuarios[ana.tag].bancos = { consentimento: { em: '2026-12-01T00:00:00.000Z', versao: 'bancos-v2' } };

  const chat = demo({ seed });
  const notice = await chat.say(ana, 'conectar banco');

  assert.match(notice, /Posso mandar o link\? Responda \*SIM\* ou \*NÃO\*/, 'o aviso é mostrado de novo, com o provedor atual');
  assert.ok(tokenIn(await chat.say(ana, 'sim')));
  assert.equal(chat.userValue(ana, 'bancos').consentimento.provedor, 'simulado');
  // Com o aceite do provedor atual, o próximo pedido já manda o link.
  assert.ok(tokenIn(await chat.say(ana, 'conectar banco')));
});

test('troca de provedor: a autorização de um provedor ausente fica na fila de encerramento, com o nome dele', async () => {
  const seed = baseSeed();

  seed.grupos.SALVAMONEY.usuarios[ana.tag].bancos = {
    codigo: 'a'.repeat(40), consentimento: { em: '2026-12-01T00:00:00.000Z', versao: 'bancos-v2' },
    itens: { 'conexao-de-outro-provedor': { banco: 'Banco X', conectadoEm: '2026-12-01T00:00:00.000Z', provedor: 'outroprovedor' } }, telefone: ana.phone,
  };

  const chat = createHarness({
    configOverrides: { panelUrl: 'https://salva.example', pluggy: { clientId: 'app-exemplo', clientSecret: 'chave-exemplo' } }, features: ALL_FEATURES, now: NOW, seed,
  });

  await chat.say(ana, 'desconectar banco');
  assert.match(await chat.say(ana, 'sim'), /Banco desconectado ✅/);
  assert.equal(chat.userValue(ana, 'bancos').itens ?? null, null, 'para a pessoa, o banco saiu na hora');
  assert.equal(chat.firebase.getValue('pluggyPendingDeletes')['conexao-de-outro-provedor'].provedor, 'outroprovedor');
});

test('página do banco de demonstração: nada vem de fora e o aviso está na tela', () => {
  const page = bankConnectPage({ label: 'demonstração', mode: 'instant', nonce: 'abc', scriptUrl: 'https://cdn.pluggy.ai/x.js' });
  const csp = bankConnectCsp({ mode: 'instant', nonce: 'abc', scriptUrl: 'https://cdn.pluggy.ai/x.js' });

  assert.match(page, /Este banco não existe\./);
  assert.doesNotMatch(page, /cdn\.pluggy\.ai/, 'a tela do Pluggy não é carregada');
  assert.doesNotMatch(page.match(/<ul>[\s\S]*<\/ul>/)[0], /tela segura|só de leitura/, 'nem prometida no texto que a pessoa lê');
  assert.doesNotMatch(page, /<script[^>]+src=/);
  assert.doesNotMatch(csp, /pluggy|frame-src/);
  assert.match(csp, /connect-src 'self'/);

  // A página de um provedor de verdade continua como era, com o nome dele.
  const real = bankConnectPage({ label: 'Pluggy', mode: 'widget', nonce: 'abc', scriptUrl: 'https://cdn.pluggy.ai/x.js' });

  assert.match(real, /tela segura do Pluggy/);
  assert.match(real, /<script nonce="abc" src="https:\/\/cdn\.pluggy\.ai\/x\.js"><\/script>/);
  assert.match(bankConnectCsp({ nonce: 'abc', scriptUrl: 'https://cdn.pluggy.ai/x.js' }), /frame-src https:\/\/connect\.pluggy\.ai/);
});
