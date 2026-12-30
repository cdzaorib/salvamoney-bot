'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDeadline } = require('../src/bot/date-text');
const { goalProgress, parseGoalCommand } = require('../src/bot/goals');
const { createNotifier } = require('../src/bot/notifier');
const { ALL_FEATURES, USERS, baseSeed, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;
const TODAY = '2026-12-10';
const filled = (node) => Object.fromEntries(Object.entries(node || {}).filter(([, value]) => value));

function talk(options = {}) {
  const harness = createHarness({ now: new Date(`${TODAY}T15:00:00.000Z`), seed: friendsSeed(), ...options });

  return {
    ...harness,
    goals: () => Object.values(filled(harness.firebase.getValue('metasCompartilhadas'))),
    say: async (user, text) => {
      harness.clock.now = new Date(harness.clock.now.getTime() + 60000);

      return await harness.say(user, text);
    },
  };
}

test('entende metas com nome sem roubar os comandos da meta do mês', () => {
  const short = (text) => {
    const { action, goal, nome, person, prazo, valor } = parseGoalCommand(text, TODAY) || {};

    return [action, nome ?? goal, valor, prazo, person].map((item) => item || '').join('|');
  };

  Object.entries({
    'criar meta viagem 5000 até dezembro com Bia': 'save|Viagem|5000|2026-12-31|Bia',
    'quero juntar 5000 pra viajar em julho': 'save|Viagem|5000|2027-07-31|',
    'criar meta viagem com Bia 5000 até março': 'save|Viagem|5000|2027-03-31|Bia',
    'nova meta: reserva do bebê R$ 8.000 em 10 meses': 'save|Reserva do bebê|8000|2027-10-10|',
    'quero juntar 5000 para a viagem até 12/2027': 'save|Viagem|5000|2027-12-31|',
    'vamos juntar 10000 pra casa própria com 333333': 'save|Casa própria|10000||333333',
    'mudar o prazo da meta viagem para março': 'save|Viagem||2027-03-31|',
    'meta viagem até o fim do ano que vem': 'save|Viagem||2027-12-31|',
    'como está a meta viagem?': 'view|viagem|||',
    'chama a Bia pra nossa meta viagem': 'invite|viagem|||bia',
    'compartilhar meta viagem com a Bia': 'invite|viagem|||bia',
    'aceitar convite da meta viagem': 'accept|viagem|||',
    'metas do casal': 'list||||',
    'apagar meta viagem': 'leave|viagem|||',
  }).forEach(([text, expected]) => assert.equal(short(text), expected, text));

  ['minha meta', 'mudar minha meta para 600', 'criar meta de economizar 500 esse mês', 'guardar 500 por mês', 'quero economizar 500', 'juntar 5000',
    'cancelar minha meta', 'meta de gastos 2000', 'metade do valor', 'aceitar convite', 'quero guardar dinheiro']
    .forEach((text) => assert.notEqual((parseGoalCommand(text, TODAY) || {}).action, 'save', text));
});

test('calcula o prazo a partir de hoje e recusa datas que já passaram', () => {
  assert.equal(parseDeadline('até 15/03', TODAY).iso, '2027-03-15');
  assert.equal(parseDeadline('em um ano', TODAY).iso, '2027-12-10');
  assert.equal(parseDeadline('até 31/02', TODAY).iso, '2027-02-28');
  assert.equal(parseDeadline('até dezembro de 2025', TODAY).invalid, true);
  assert.equal(parseDeadline('viagem 5000', TODAY), null);
});

test('soma cada pessoa e só mostra os valores de quem deixou', () => {
  const entry = (cents) => ({ cents, date: TODAY, destino: 'meta', em: TODAY, para: 'v' });
  const goal = {
    alvo: 1000, id: 'v', nome: 'Viagem', prazo: '2027-02-28',
    participantes: {
      1: { estado: 'ativa', mostra: 'total', nome: 'Ana' },
      2: { estado: 'ativa', mostra: 'valores', nome: 'Bia' },
      3: { estado: 'convite', nome: 'Caio' },
    },
  };
  const savings = { 1: [entry(20000), { ...entry(99900), para: 'outra' }], 2: [entry(10000), entry(-5000)], 3: [entry(50000)] };
  const seen = (viewer) => goalProgress(goal, { savingsOf: (tag) => savings[tag], today: TODAY, viewer });

  assert.deepEqual([seen('1').totalCents, seen('1').percent, seen('1').missingCents, seen('1').monthlyCents], [25000, 25, 75000, 37500]);
  assert.deepEqual(seen('1').people.map(({ entries, nome }) => [nome, entries.length]), [['Ana', 1], ['Bia', 2]]);
  assert.deepEqual(seen('2').people.map(({ entries, nome }) => [nome, entries.length]), [['Bia', 2], ['Ana', 0]]);
  assert.deepEqual(seen('1').waiting, ['Caio']);
});

test('o casal cria, aceita, escolhe o que mostrar e acompanha junto', async () => {
  const chat = talk();
  const created = await chat.say(ana, 'criar meta viagem 5000 até dezembro de 2027 com Bia');

  assert.match(created, /R\$ 5\.000.*até 31\/12\/2027[\s\S]*R\$ 417 por mês[\s\S]*Convite enviado para Beatriz[\s\S]*\*1\*[\s\S]*\*2\*/);
  assert.deepEqual(chat.takeSent().map(({ phone }) => phone), [bia.phone]);
  assert.match(await chat.say(ana, '2'), /vê cada valor/);

  assert.match(await chat.say(bia, 'guardei 100 para a viagem'), /convite para \*Viagem\*/);
  assert.match(await chat.say(bia, 'aceitar meta'), /você e Ana[\s\S]*O que Ana pode ver/);
  assert.match(await chat.say(bia, '1'), /só o total/);
  chat.takeSent();

  await chat.say(ana, 'guardei 500 para a viagem');
  assert.match(chat.takeSent()[0].message, /Ana guardou R\$ 500 para \*Viagem\*[\s\S]*R\$ 500\* de R\$ 5\.000/);
  await chat.say(bia, 'guardei 300 para a viagem');
  assert.deepEqual(chat.takeSent(), [], 'quem mostra só o total não gera aviso a cada valor');

  assert.match(await chat.say(bia, 'meta viagem'), /R\$ 800\*[\s\S]*Ana: R\$ 500[\s\S]*Últimos valores:\n• 10\/12 · Ana guardou R\$ 500/);
  const seenByAna = await chat.say(ana, 'meta viagem');

  assert.match(seenByAna, /Beatriz: R\$ 300/);
  assert.doesNotMatch(seenByAna, /Últimos valores/);
});

test('convite para uma meta que ainda não existe diz qual faltou e como criar', async () => {
  const chat = talk();

  assert.equal(await chat.say(ana, 'convidar Bia para a meta viagem'),
    'Você ainda não tem a meta *Viagem*. Crie primeiro: *criar meta viagem 5000 até dezembro*. Depois é só repetir o convite.');
  assert.deepEqual(chat.takeSent(), []);
  assert.equal(await chat.say(ana, 'sair da meta viagem'), 'Não achei essa meta. Para ver todas: *minhas metas*.');
  await chat.say(ana, 'criar meta viagem 5000');
  assert.match(await chat.say(ana, 'convidar Bia para a meta viagem'), /^Convite enviado para Beatriz ✅/);
});

test('avisa os dois quando a meta é batida, mesmo mostrando só o total', async () => {
  const chat = talk();

  await chat.say(ana, 'criar meta show 400 com Bia');
  await chat.say(bia, 'aceitar meta show');
  await chat.say(ana, 'guardei 250 para o show');
  chat.takeSent();

  assert.match(await chat.say(bia, 'guardei 150 para o show'), /Meta batida/);
  assert.match(chat.takeSent()[0].message, /Vocês chegaram na meta \*Show\*/);
  assert.match(await chat.say(bia, 'tirei 200 do show'), /Você tem R\$ 150 guardados/);
  assert.match(await chat.say(bia, 'tirei 50 do show'), /R\$ 350\* de R\$ 400/);
});

test('o orçamento de cada um continua separado', async () => {
  const seed = friendsSeed();
  const profile = { diaRecebimento: 5, idadeConfirmada: 'maior', rendaMensal: 4000 };

  seed.grupos.SALVAMONEY.usuarios[ana.tag].perfilFinanceiro = profile;
  seed.grupos.SALVAMONEY.usuarios[bia.tag].perfilFinanceiro = profile;

  const chat = talk({ seed });

  await chat.say(ana, 'criar meta viagem 5000 com Bia');
  await chat.say(bia, 'aceitar meta');
  await chat.say(ana, 'guardei 500 para a viagem');

  assert.match(await chat.say(ana, 'quanto posso gastar?'), /3\.500/);
  assert.match(await chat.say(bia, 'quanto posso gastar?'), /4\.000/);
  assert.match(await chat.say(bia, 'quanto eu guardei?'), /ainda não anotou|R\$ 0/);
  assert.deepEqual(filled(chat.userValue(bia, 'economias')), {});
});

test('não repete convite no mesmo dia, nem apagando e criando a meta de novo', async () => {
  const seed = baseSeed({});
  const chat = talk({ seed });

  assert.match(await chat.say(ana, 'criar meta viagem 5000 com 333333'), /Convite enviado/);
  assert.equal(chat.takeSent().length, 1);
  assert.match(await chat.say(ana, 'convidar 333333 para a meta viagem'), /já convidou Beatriz hoje/);
  await chat.say(bia, 'recusar meta viagem');
  chat.takeSent();
  assert.match(await chat.say(ana, 'convidar 333333 para a meta viagem'), /não aceitou/);

  await chat.say(ana, 'apagar meta viagem');
  await chat.say(ana, 'sim');
  assert.match(await chat.say(ana, 'criar meta praia 900 com 333333'), /já convidou Beatriz hoje/);
  assert.deepEqual(chat.takeSent(), []);

  chat.clock.now = new Date('2026-12-12T15:00:00.000Z');
  assert.match(await chat.say(ana, 'convidar 333333 para a meta praia'), /Convite enviado/);
});

test('quem sai leva o que guardou e a meta continua com quem fica', async () => {
  const chat = talk();

  await chat.say(ana, 'criar meta viagem 1000 com Bia');
  await chat.say(bia, 'aceitar meta');
  await chat.say(ana, 'guardei 300 para a viagem');
  await chat.say(bia, 'guardei 200 para a viagem');
  chat.takeSent();

  assert.match(await chat.say(ana, 'sair da meta viagem'), /continua com Beatriz[\s\S]*SIM/);
  assert.match(await chat.say(ana, 'sim'), /Você saiu/);
  assert.match(chat.takeSent()[0].message, /Ana saiu da meta/);
  assert.match(await chat.say(bia, 'meta viagem'), /R\$ 200\* de R\$ 1\.000/);
  assert.match(await chat.say(ana, 'quanto eu guardei?'), /R\$ 300/);
  assert.deepEqual(filled(chat.userValue(ana, 'metas')), {});

  await chat.say(bia, 'apagar meta viagem');
  await chat.say(bia, 'sim');
  assert.deepEqual(chat.goals(), []);
});

test('apagar a conta tira a pessoa da meta sem apagar a meta de quem fica', async () => {
  const chat = talk();

  await chat.say(ana, 'criar meta viagem 1000 com Bia');
  await chat.say(bia, 'aceitar meta');
  await chat.say(bia, 'guardei 200 para a viagem');
  await chat.say(ana, 'criar meta notebook 3000 com Carlos');
  await chat.say(ana, '1');
  await chat.say(ana, 'apagar meus dados');
  assert.match(await chat.say(ana, `APAGAR MEUS DADOS ${ana.tag}`), /dados foram apagados/);

  const [viagem, ...others] = chat.goals();

  assert.deepEqual(others, [], 'a meta sem mais ninguém some junto com o convite');
  assert.deepEqual(filled(chat.userValue(carlos, 'metas')), {});
  assert.deepEqual(Object.keys(filled(viagem.participantes)), [bia.tag]);
  assert.match(await chat.say(bia, 'meta viagem'), /R\$ 200\* de R\$ 1\.000/);
});

test('com a função desligada, cada um segue só com a própria meta', async () => {
  const chat = talk({ features: { ...ALL_FEATURES, sharedGoals: false } });

  assert.match(await chat.say(ana, 'criar meta viagem 5000 com Bia'), /criada[\s\S]*ainda não estão ativas/);
  assert.match(await chat.say(ana, 'guardei 100 para a viagem'), /R\$ 100\* de R\$ 5\.000/);
  assert.match(await chat.say(bia, 'aceitar meta viagem'), /não estão ativas/);
  assert.deepEqual(chat.takeSent(), []);
});

test('uma falha no aviso não desfaz o convite', async () => {
  const notify = createNotifier({ logger: { warn() {} }, notificationSender: async () => { throw new Error('fora do ar'); } });

  assert.equal(await notify(bia.phone, 'oi'), false);

  const seed = friendsSeed();

  seed.grupos.SALVAMONEY.usuarios[bia.tag].phone = '';
  delete seed.shareTags;

  const chat = talk({ seed });

  assert.match(await chat.say(ana, 'criar meta viagem 5000 com Bia'), /não consegui avisar Beatriz[\s\S]*aceitar meta Viagem/);
  assert.match(await chat.say(bia, 'aceitar meta viagem'), /você e Ana/);
});

test('compara a meta com a renda e não mistura com a meta do mês', async () => {
  const seed = friendsSeed();

  seed.grupos.SALVAMONEY.usuarios[ana.tag].perfilFinanceiro = { diaRecebimento: 5, idadeConfirmada: 'maior', rendaMensal: 4000 };

  const chat = talk({ seed });

  assert.match(await chat.say(ana, 'criar meta viagem 5000 até dezembro de 2027'), /417 por mês[\s\S]*10% da sua renda\.\n/);
  assert.match(await chat.say(ana, 'criar meta carro 30000 até dezembro de 2027'), /63% da sua renda\. É bastante/);
  assert.match(await chat.say(ana, 'mudar meta viagem'), /Para quanto/);
  assert.match(await chat.say(ana, 'mudar minha meta para 600'), /Guardar \*R\$ 600 por mês\*/);
  assert.match(await chat.say(ana, 'meta de gastos 2000'), /Seu orçamento é de \*R\$ 2\.000,00\* por mês\./);
  assert.match(await chat.say(ana, 'meta viagem'), /de R\$ 5\.000/);
});

test('muda valor e prazo de uma meta sem criar outra igual', async () => {
  const chat = talk();

  assert.match(await chat.say(ana, 'criar meta carro 20000'), /Meta \*Carro\* criada/);
  assert.match(await chat.say(ana, 'criar meta carro 30000'), /já tem a meta \*Carro\*/);
  assert.match(await chat.say(ana, 'mudar meta carro para 30000 até dezembro de 2028'), /R\$ 30\.000[\s\S]*31\/12\/2028/);
  assert.match(await chat.say(ana, 'criar meta moto 9000 até 10/10/2020'), /já passou/);
});

test('uma meta dita de qualquer jeito é meta, e nunca um gasto', async () => {
  const spent = (harness) => Object.values(harness.userValue(ana, 'gastos') || {}).flatMap((month) => Object.values(month || {})).filter(Boolean);

  for (const phrase of ['definir meta viagem 5000', 'cria uma meta viagem de 5000', 'faz uma meta viagem 5000', 'coloca meta viagem 5000', 'uma meta de 5000 pra viagem', 'registra a meta viagem 5000']) {
    const harness = talk();
    const reply = await harness.say(ana, phrase);

    assert.deepEqual(harness.goals().map(({ alvo, nome }) => [nome, alvo]), [['Viagem', 5000]], `${phrase} → ${reply}`);
    assert.deepEqual(spent(harness), [], phrase);
  }

  // Um valor sem dizer para quê: o bot mostra os dois caminhos.
  for (const phrase of ['meta 200', 'minha meta é 200', 'definir meta 200']) {
    const harness = talk();

    assert.equal(await harness.say(ana, phrase), 'Meta de R$ 200 para quê?\n• Guardar todo mês: *guardar 200 por mês*\n• Juntar para alguma coisa: *criar meta viagem 200*', phrase);
    assert.deepEqual([harness.goals(), spent(harness)], [[], []], phrase);
  }
});
