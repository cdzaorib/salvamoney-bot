'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { findSensitiveData, placeholdersFor, redactText, restorePlaceholders, sanitizeChatMessages, sanitizeForExternal } = require('../src/ai/privacy');
const { createConversationContext } = require('../src/ai/conversation-context');
const { stripPhones } = require('../src/bot/privacy-data-service');
const { ALL_FEATURES, USERS, createHarness } = require('./helpers/assistant-harness');

const AI_FEATURES = { ...ALL_FEATURES, conversationalAi: true };

test('sanitização: remove e-mail, telefone, tags, CPF, apelidos e nome; mantém valores', () => {
  const { placeholders, text } = redactText(
    'Oi, sou Ana (ana.souza@mail.com, +55 11 98888-7777, CPF 123.456.789-09). Dividi 150 com Carlos trabalho e Bia, tag 222222.',
    { knownTags: ['222222'], names: ['Ana'], nicknames: ['Carlos trabalho', 'Bia'] }
  );

  assert.doesNotMatch(text, /ana\.souza|98888|123\.456|222222|Carlos|Bia|\bAna\b/);
  assert.match(text, /150/);
  assert.deepEqual(placeholders, { PESSOA_1: 'Carlos trabalho', PESSOA_2: 'Bia' });
});

test('sanitização: objetos perdem identificadores e descrições pessoais', () => {
  const sanitized = sanitizeForExternal({
    categorias: [{ categoria: 'Lazer', total: 90 }],
    maioresGastos: [{ descricao: 'Presente da Júlia', id: '-Nabc', valor: 90 }],
    nome: 'Ana',
    perguntaUsuario: 'minha tag é 111111',
    phone: '5511911111111',
    tagOrigem: '111111',
  }, { knownTags: ['111111'] });

  assert.deepEqual(sanitized, {
    categorias: [{ categoria: 'Lazer', total: 90 }],
    maioresGastos: [{ valor: 90 }],
    perguntaUsuario: 'minha tag é [tag]',
  });
  assert.deepEqual(findSensitiveData(JSON.stringify(sanitized), { knownTags: ['111111'], names: ['Ana', 'Júlia'], phones: ['5511911111111'] }), []);
});

test('sanitização: o sobrenome da própria pessoa sai com um marcador e volta igual na resposta', () => {
  const privacy = { names: ['Ana'], nicknames: ['Carlos'], surnames: ['Souza', 'Lima'] };
  const { placeholders, text } = redactText('Sou a Ana Souza Lima e o Carlos comprou lima no mercado.', privacy);

  assert.equal(text, 'Sou a [usuario] SOBRENOME_1 SOBRENOME_2 e o PESSOA_1 comprou SOBRENOME_2 no mercado.');
  assert.deepEqual(placeholders, { PESSOA_1: 'Carlos', SOBRENOME_1: 'Souza', SOBRENOME_2: 'Lima' });
  assert.deepEqual(placeholdersFor(privacy), placeholders, 'os marcadores não dependem do texto');
  assert.equal(restorePlaceholders('Oi, SOBRENOME_1 SOBRENOME_2. O PESSOA_1 levou SOBRENOME_2.', placeholders), 'Oi, Souza Lima. O Carlos levou Lima.');
  assert.deepEqual(findSensitiveData('a Ana Souza', privacy), ['name']);
  assert.deepEqual(findSensitiveData(text, privacy), []);
});

test('sanitização: nenhum PIN nem senha segue para o modelo; valores e palavras parecidas ficam', () => {
  for (const [typed, clean] of [
    ['meu pin de amizade é SM-7K4P9X, anota aí', 'meu pin de amizade é [pin de amizade], anota aí'],
    ['adiciona sm 7k4p9x', 'adiciona [pin de amizade]'],
    ['meu pin é 48213097', 'meu pin é [numero]'],
    ['a senha do banco é 4821 e gastei 50', 'a senha do banco é [numero] e gastei 50'],
    ['comprei um smartphone por 1500', 'comprei um smartphone por 1500'],
    ['smartwatch 900 em 10x', 'smartwatch 900 em 10x'],
    ['gastei 120 no mercado', 'gastei 120 no mercado'],
  ]) {
    assert.equal(redactText(typed).text, clean, typed);
  }
});

test('sanitização: com dez amigos ou mais, cada marcador volta para o nome certo', () => {
  const nicknames = ['Ana', 'Bia', 'Caio', 'Davi', 'Enzo', 'Fabi', 'Gabi', 'Hugo', 'Igor', 'Júlia', 'Kátia'];
  const placeholders = placeholdersFor({ nicknames });
  const tenth = Object.keys(placeholders).find((key) => key === 'PESSOA_10');

  assert.ok(tenth);
  assert.equal(restorePlaceholders('PESSOA_10 e PESSOA_1 dividiram.', placeholders), `${placeholders.PESSOA_10} e ${placeholders.PESSOA_1} dividiram.`);
});

test('sanitização da conversa com ferramentas: instruções fixas intactas, resultado de ferramenta limpo e compacto', () => {
  const privacy = { knownTags: ['111111'], names: ['Rosa'], nicknames: ['Carlos'] };
  const fixed = 'Fale sobre a rosa dos ventos e a tag 111111 se for preciso.';
  const sent = sanitizeChatMessages([
    { cache: true, content: fixed, role: 'system' },
    { content: 'A Rosa pediu respostas curtas.', role: 'system' },
    { content: 'oi, sou a Rosa, meu email é rosa@exemplo.com', role: 'user' },
    { content: '', role: 'assistant', toolCalls: [{ args: { amigo: 'PESSOA_1' }, id: 't1', name: 'saldo' }] },
    { content: JSON.stringify({ apelido: 'Carlos', itens: [{ desc: 'presente da Rosa', valor: 30 }], telefone: '5511999999999', total: 30 }), name: 'saldo', role: 'tool', toolCallId: 't1' },
  ], privacy);

  assert.deepEqual(sent[0], { cache: true, content: fixed, role: 'system' }, 'o texto fixo é igual para todo mundo: não passa pela troca de nomes');
  assert.deepEqual(sent[1], { content: 'A [usuario] pediu respostas curtas.', role: 'system' });
  assert.equal(sent[2].content, 'oi, sou a [usuario], meu email é [email]');
  assert.deepEqual(sent[3].toolCalls[0].args, { amigo: 'PESSOA_1' }, 'o que o próprio modelo pediu volta como ele escreveu, já com o marcador');
  assert.equal(sent[4].content, '{"itens":[{"valor":30}],"total":30}', 'chaves que identificam alguém são descartadas');
});

test('contexto conversacional: curto (últimas mensagens) e expira em ~24h, só em memória', () => {
  let now = 0;
  const context = createConversationContext({ maxMessages: 3, now: () => now, ttlMs: 24 * 60 * 60 * 1000 });

  ['a', 'b', 'c', 'd'].forEach((text) => context.add('111111', 'user', text));
  assert.deepEqual(context.recent('111111').map((entry) => entry.text), ['b', 'c', 'd']);
  now = 25 * 60 * 60 * 1000;
  assert.deepEqual(context.recent('111111'), []);
});

test('consentimento: aviso antes do primeiro uso da IA; aceite grava versão e data', async () => {
  const calls = [];
  const aiGateway = {
    complete: async (request) => {
      calls.push(request);
      return { json: { confidence: 0.9, intent: 'smalltalk', resposta: 'Oi! Posso ajudar com seus gastos.' }, ok: true, text: '{}' };
    },
  };
  const harness = createHarness({ aiGateway, features: AI_FEATURES });
  const notice = await harness.say(USERS.ana, 'e aí, tudo certo por aí?');

  assert.match(notice, /Qwen, nos servidores da Groq/);
  assert.match(notice, /envio a frase dele para achar a categoria/);
  assert.doesNotMatch(notice, /DeepSeek/);
  assert.match(notice, /aceito/);
  assert.equal(calls.length, 0);

  const accepted = await harness.say(USERS.ana, 'aceito');
  const consent = harness.userValue(USERS.ana, 'privacidade/ia');

  assert.match(accepted, /IA ativada/);
  assert.match(accepted, /Posso ajudar/);
  assert.equal(consent.estado, 'aceito');
  assert.equal(consent.versao, 'v-test');
  assert.equal(consent.aceitoEm, '2026-09-25T15:00:00.000Z');
  assert.equal(calls.length, 1);
});

test('consentimento: recusa, revogação e nova versão pedem aceite de novo', async () => {
  const aiGateway = { complete: async () => ({ json: { confidence: 0.9, intent: 'smalltalk', resposta: 'oi' }, ok: true }) };
  const harness = createHarness({ aiGateway, features: AI_FEATURES });

  await harness.say(USERS.ana, 'e aí, tudo certo por aí?');
  assert.match(await harness.say(USERS.ana, 'não aceito'), /só com respostas locais/);
  assert.equal(harness.userValue(USERS.ana, 'privacidade/ia/estado'), 'recusado');
  assert.doesNotMatch(await harness.say(USERS.ana, 'e aí, tudo certo por aí?'), /IA externa \(/);

  assert.match(await harness.say(USERS.ana, 'ativar IA'), /IA externa \(/);
  await harness.say(USERS.ana, 'aceito');
  assert.match(await harness.say(USERS.ana, 'desativar IA'), /Consentimento revogado/);
  assert.equal(harness.userValue(USERS.ana, 'privacidade/ia/estado'), 'revogado');
  assert.ok(harness.userValue(USERS.ana, 'privacidade/ia/revogadoEm'));

  harness.firebase.data.grupos.SALVAMONEY.usuarios[111111].privacidade.ia = { estado: 'aceito', versao: 'versao-antiga' };
  assert.match(await harness.say(USERS.ana, 'e aí, tudo certo por aí?'), /IA externa \(/);
});

test('consentimento: IA desativada não impede registrar, consultar ou apagar gastos', async () => {
  const harness = createHarness({ aiGateway: { complete: async () => ({ ok: false, reason: 'erro' }) }, features: AI_FEATURES });

  await harness.say(USERS.ana, 'desativar IA');
  assert.match(await harness.say(USERS.ana, 'gastei 40 no mercado'), /✅ (?:Anot|Pronto, anot)/);
  assert.match(await harness.say(USERS.ana, 'hoje'), /R\$ 40,00/);
  assert.match(await harness.say(USERS.ana, 'apagar último'), /Apaguei/);
});

test('pesquisa externa: ativar e desativar ficam registrados por usuário', async () => {
  const harness = createHarness();

  assert.match(await harness.say(USERS.ana, 'ativar pesquisa externa'), /ativada/);
  assert.equal(harness.userValue(USERS.ana, 'privacidade/pesquisaExterna/ativo'), true);
  assert.match(await harness.say(USERS.ana, 'desativar pesquisa externa'), /desativada/);
  assert.equal(harness.userValue(USERS.ana, 'privacidade/pesquisaExterna/ativo'), false);
});

test('meus dados e exportação mostram os dados sem telefones', async () => {
  const harness = createHarness();

  await harness.say(USERS.ana, 'gastei 12 no café');
  await harness.say(USERS.ana, 'conta a pagar boleto 300 dia 28');

  const view = await harness.say(USERS.ana, 'meus dados');
  const exported = await harness.say(USERS.ana, 'exportar meus dados');

  assert.match(view, /Gastos: 1 · Fixos: 0 · Contas avulsas: 1/);
  assert.match(exported, /"desc":"Boleto"/);
  assert.match(view, /Amigos: 2 · Cartões: 2 · Convites, bloqueios e amizades encerradas: 0/);
  assert.match(view, /PIN de amizade: ainda não · Avisos sobre as contas com amigos: 0/);
  assert.match(exported, /"desc":"café"/);
  assert.doesNotMatch(exported, /5511911111111/);
  assert.deepEqual(stripPhones({ a: { phone: '1', phoneOrigem: '2', x: 1 } }), { a: { x: 1 } });
});

test('meus dados: as contas com amigos, o PIN e os avisos aparecem na tela e na exportação, sem telefone', async () => {
  const harness = createHarness();

  await harness.say(USERS.ana, 'meu PIN de amizade');
  await harness.say(USERS.ana, 'dividir 60 de pizza com Carlos todo mês dia 5');
  await harness.say(USERS.ana, 'sim');
  await harness.say(USERS.carlos, '1');

  const pin = harness.userValue(USERS.ana, 'pinAmizade');
  const view = await harness.say(USERS.ana, 'meus dados');
  const exported = await harness.say(USERS.ana, 'exportar meus dados');

  assert.match(view, /Divisões: 1 · Divisões de todo mês: 1 · Propostas de compensação: 0/);
  assert.match(view, /PIN de amizade: criado · Avisos sobre as contas com amigos: 1/);
  assert.ok(pin, 'o PIN existe');
  assert.match(exported, /"avisosDeAmigos":\[\{[^\]]*"tipo":"cobranca_aceita"/);
  assert.doesNotMatch(exported, /55119\d{8}/);
});

test('apagar meus dados exige frase reforçada e preserva cópias dos amigos', async () => {
  const harness = createHarness();

  await harness.say(USERS.ana, 'dividir 60 no pix com Carlos');
  await harness.say(USERS.ana, 'sim');

  assert.match(await harness.say(USERS.ana, 'apagar meus dados'), /APAGAR MEUS DADOS 111111/);
  assert.match(await harness.say(USERS.ana, 'APAGAR MEUS DADOS 999999'), /envie exatamente/);
  assert.ok(harness.userValue(USERS.ana), 'frase errada não apaga');

  await harness.say(USERS.ana, 'apagar meus dados');
  assert.match(await harness.say(USERS.ana, 'APAGAR MEUS DADOS 111111'), /foram apagados/);
  assert.equal(harness.userValue(USERS.ana), null);
  assert.equal(harness.firebase.getValue(`users/${USERS.ana.phone}`), null);
  assert.equal(Object.keys(harness.userValue(USERS.carlos, 'cobrancasRecebidas')).length, 1);
  assert.equal(harness.userValue(USERS.carlos, 'amigos/111111/estado'), 'removida');
});
