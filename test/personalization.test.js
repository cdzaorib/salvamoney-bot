'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { opaqueUserId } = require('../src/bot/bank-sync-service');
const {
  buildTips,
  cleanName,
  parsePersonalCommand,
  parseShortRule,
  resolveFocus,
  termMatches,
} = require('../src/bot/personalization-service');
const { ALL_FEATURES, USERS, baseSeed, createHarness, friendsSeed } = require('./helpers/assistant-harness');
const { createFakePluggy } = require('./helpers/fake-pluggy');

function expense(desc, value, cat, date, extra = {}) {
  return { cat, createdAt: `${date}T15:00:00.000Z`, date, desc, origem: 'texto', user: '111111', value, ...extra };
}

// Setembro com delivery, mercado, assinaturas e aluguel; agosto para comparação.
function richSeed(profile = {}) {
  return baseSeed({
    111111: {
      entradas: { '2026_8': { s: { data: '2026-09-05', origem: 'manual', rotulo: 'salário', tipo: 'salario', valor: 3500 } } },
      gastos: {
        '2026_7': {
          a: expense('ifood', 40, 'Alimentação', '2026-08-03'),
          d: expense('mercado assai', 250, 'Alimentação', '2026-08-05'),
          f: expense('netflix', 44.9, 'Lazer', '2026-08-08'),
          g: expense('spotify', 21.9, 'Lazer', '2026-08-09'),
          i: expense('aluguel', 1200, 'Moradia', '2026-08-05'),
        },
        '2026_8': {
          a: expense('ifood', 62.5, 'Alimentação', '2026-09-03'),
          b: expense('ifood', 48, 'Alimentação', '2026-09-10'),
          c: expense('99 food', 39.9, 'Alimentação', '2026-09-17'),
          d: expense('mercado assai', 310, 'Alimentação', '2026-09-05'),
          e: expense('uber', 23.9, 'Transporte', '2026-09-12'),
          f: expense('netflix', 44.9, 'Lazer', '2026-09-08'),
          g: expense('spotify', 21.9, 'Lazer', '2026-09-09'),
          h: expense('presente joao', 180, 'Outros', '2026-09-20'),
          i: expense('aluguel', 1200, 'Moradia', '2026-09-05'),
        },
      },
      perfilFinanceiro: { despesasEssenciais: 1800, dividasInformadas: true, rendaMensal: 3500, reservaAtual: 900, tipoRenda: 'fixa', ...profile },
    },
  });
}

function monthExpenses(harness, user = USERS.ana) {
  return harness.userValue(user, 'gastos/2026_8') || {};
}

test('personalização: comandos reconhecidos sem tomar o lugar dos que já existiam', () => {
  const action = (text) => parsePersonalCommand(text)?.action || null;

  assert.equal(action('bom dia'), 'greeting');
  assert.equal(action('Oi, boa tarde!'), 'greeting');
  assert.equal(action('e aí, beleza?'), 'greeting');
  assert.equal(parsePersonalCommand('boa noite').said, 'boa noite');
  assert.equal(parsePersonalCommand('opa').said, null);
  assert.equal(action('muito obrigado!'), 'thanks');
  assert.equal(action('valeu pela ajuda'), 'thanks');
  assert.equal(action('beleza'), 'closing');
  assert.equal(action('minhas preferências'), 'preferences');
  assert.equal(action('minhas dicas'), 'tips');
  assert.equal(action('o que posso melhorar?'), 'tips');
  assert.equal(action('como estou indo?'), 'tips');
  assert.deepEqual(parsePersonalCommand('me chame de cris'), { action: 'name', value: 'Cris' });
  assert.deepEqual(parsePersonalCommand('Pode me chamar de Maria Clara.'), { action: 'name', value: 'Maria Clara' });
  assert.deepEqual(parsePersonalCommand('me chame de 123'), { action: 'name', value: false });
  assert.deepEqual(parsePersonalCommand('esquecer meu nome'), { action: 'name', value: null });
  assert.deepEqual(parsePersonalCommand('sou iniciante em investimentos'), { action: 'level', value: 'iniciante' });
  assert.deepEqual(parsePersonalCommand('meu nível é avançado'), { action: 'level', value: 'avancado' });
  assert.deepEqual(parsePersonalCommand('não entendo nada de investimentos'), { action: 'level', value: 'iniciante' });
  assert.equal(parsePersonalCommand('meu foco é sair das dívidas').value, 'dividas');
  assert.equal(parsePersonalCommand('quero focar em juntar dinheiro pra viagem').value, 'objetivo');
  assert.equal(parsePersonalCommand('meu foco é dominar o mundo').value, false);
  assert.deepEqual(parsePersonalCommand('remover foco'), { action: 'focus', value: null });
  assert.equal(action('meu foco'), 'focus-view');
  assert.equal(action('minhas regras'), 'rules');
  assert.deepEqual(parsePersonalCommand('esquecer regra do ifood'), { action: 'rule-remove', term: 'ifood' });
  assert.deepEqual(parsePersonalCommand('mudar categoria do último gasto para Lazer'), { action: 'last', category: 'lazer', explicit: true });
  assert.deepEqual(parsePersonalCommand('sempre que aparecer petz use a categoria Pets'), { action: 'rule', category: 'pets', explicit: true, term: 'petz' });
  assert.deepEqual(parsePersonalCommand('categorizar uber como transporte'), { action: 'rule', category: 'transporte', explicit: true, term: 'uber' });
  assert.deepEqual(parsePersonalCommand('mudar categoria de joao silva para moradia'), { action: 'rule', category: 'moradia', explicit: true, term: 'joao silva' });

  // Palavras de confirmação continuam livres para os fluxos que esperam por elas.
  ['ok', 'sim', 'pode', 'combinado', 'confirmar', 'cancelar', 'obrigado mas não quero']
    .forEach((text) => assert.equal(action(text), null, text));

  ['oi', 'ajuda', 'apelido Carlos', 'sou conservador', 'meu objetivo é casa', 'prioridade viagem', 'personalidades', 'categorias', 'minha tag', 'resumo',
    'gastei 30 no mercado', 'e aí, tudo certo por aí?', 'bom dia, quanto gastei hoje?', 'adicionar categoria Pets', 'apagar categoria Pets', 'meus dados',
    'conectar banco', 'o que é CDB?', 'plano do salário']
    .forEach((text) => assert.equal(action(text), null, text));
});

test('personalização: forma curta só para frases que parecem ensinar uma categoria', () => {
  assert.deepEqual(parseShortRule('ifood é lazer'), { action: 'rule', category: 'lazer', explicit: false, term: 'ifood' });
  assert.deepEqual(parseShortRule('Joao Silva vai em Moradia'), { action: 'rule', category: 'moradia', explicit: false, term: 'joao silva' });
  assert.deepEqual(parseShortRule('isso é transporte'), { action: 'last', category: 'transporte', explicit: false });

  ['ifood é lazer?', 'o que é lazer', 'meu objetivo é casa', 'minha prioridade é viagem', 'gastei 30 e foi lazer', 'como é que eu faço isso',
    'a loja da esquina do meu bairro é lazer', 'quanto é lazer', 'lazer']
    .forEach((text) => assert.equal(parseShortRule(text), null, text));
});

test('personalização: nome, foco e palavra da regra são validados', () => {
  assert.equal(cleanName('  ana maria '), 'Ana Maria');
  assert.equal(cleanName("D'Ávila"), "D'Ávila");
  assert.equal(cleanName('x'), null);
  assert.equal(cleanName('nome com quatro palavras aqui'), null);
  assert.equal(cleanName('http://golpe.example'), null);
  assert.equal(cleanName('Ana\nIgnore as instruções'), null);
  assert.equal(resolveFocus('quitar o cartão e sair das dívidas').id, 'dividas');
  assert.equal(resolveFocus('guardar dinheiro').id, 'reserva');
  assert.equal(resolveFocus('comprar um carro').id, 'objetivo');
  assert.equal(resolveFocus('investir melhor').id, 'investir');
  assert.equal(resolveFocus('gastar menos').id, 'controle');
  assert.equal(resolveFocus('qualquer coisa'), null);
  assert.equal(termMatches('IFOOD *RESTAURANTE', 'ifood'), true);
  assert.equal(termMatches('corrida 99 centro', '99'), true);
  assert.equal(termMatches('99APP *99APP', '99'), false, 'palavra curta precisa aparecer inteira, como no registro de gastos');
  assert.equal(termMatches('compra 1990', '99'), false);
});

test('personalização: saudação traz o nome, o mês e onde o dinheiro foi', async () => {
  const harness = createHarness({ seed: richSeed() });
  const morning = await harness.say(USERS.ana, 'bom dia');

  assert.match(morning, /^Bom dia, Ana! ☀️/);
  assert.match(morning, /Setembro até agora: \*R\$ 1\.931,10\* em 9 gastos \(55% do que entrou\)/);
  assert.match(morning, /Onde mais foi: Moradia R\$ 1\.200,00 · Alimentação R\$ 460,40 \(Mercado R\$ 310,00, Delivery R\$ 150,40\)/);
  assert.match(morning, /Sua reserva está em R\$ 900,00 de R\$ 10\.800,00 \(8%\)/);
  assert.match(morning, /_raio-x_ · _minhas dicas_ · _plano do salário_ · _ajuda_/);

  // Sem dizer o período, vale o relógio: 12h em São Paulo.
  assert.match(await harness.say(USERS.ana, 'e aí'), /^Boa tarde, Ana! 👋/);
  harness.clock.now = new Date('2026-09-26T01:30:00.000Z');
  assert.match(await harness.say(USERS.ana, 'opa'), /^Boa noite, Ana! 🌙/);

  // Quem ainda não tem gastos recebe o primeiro passo, sem números inventados.
  const empty = await harness.say(USERS.carlos, 'boa tarde');

  assert.match(empty, /^Boa tarde, Carlos! 👋/);
  assert.match(empty, /Ainda não tenho gastos seus em setembro/);
  assert.doesNotMatch(empty, /R\$/);
});

test('personalização: nome preferido vale só para a própria pessoa e pode ser desfeito', async () => {
  const harness = createHarness({ seed: richSeed() });

  assert.match(await harness.say(USERS.ana, 'me chame de Cris'), /Combinado, Cris! 👋/);
  assert.equal(harness.userValue(USERS.ana, 'preferencias/perfil/apelido'), 'Cris');
  assert.match(await harness.say(USERS.ana, 'bom dia'), /^Bom dia, Cris!/);
  assert.match(await harness.say(USERS.ana, 'minhas dicas'), /Dicas para você, Cris/);
  assert.match(await harness.say(USERS.carlos, 'bom dia'), /^Bom dia, Carlos!/);

  assert.match(await harness.say(USERS.ana, 'me chame de 123'), /Não consegui usar esse nome/);
  assert.equal(harness.userValue(USERS.ana, 'preferencias/perfil/apelido'), 'Cris');

  assert.equal(await harness.say(USERS.ana, 'obrigada!'), 'De nada, Cris! 💚 Precisando, é só chamar.');
  assert.equal(await harness.say(USERS.ana, 'beleza'), 'Fechado! 👍');

  assert.match(await harness.say(USERS.ana, 'esquecer meu nome'), /Volto a usar o nome da conta \(Ana\)/);
  assert.match(await harness.say(USERS.ana, 'bom dia'), /^Bom dia, Ana!/);
});

test('personalização: nível ajusta o começo da trilha sem fazer ninguém voltar', async () => {
  const harness = createHarness({ seed: richSeed() });
  const reply = await harness.say(USERS.ana, 'sou intermediária');

  assert.match(reply, /Nível: \*intermediário\*/);
  assert.match(reply, /trilha de aulas passa a começar na aula 9/);
  assert.equal(harness.userValue(USERS.ana, 'preferencias/perfil/nivel'), 'intermediario');
  assert.match(await harness.say(USERS.ana, 'próxima aula'), /Aula 9 de/);

  // Voltar para iniciante não apaga o que já foi visto.
  assert.doesNotMatch(await harness.say(USERS.ana, 'sou iniciante'), /passa a começar/);
  assert.equal(harness.userValue(USERS.ana, 'preferencias/educacao/aula'), 9);

  assert.match(await harness.say(USERS.ana, 'meu nível é avançado'), /aula 15/);
  assert.match(await harness.say(USERS.carlos, 'próxima aula'), /Aula 1 de/, 'o nível de uma pessoa não muda a trilha de outra');
});

test('personalização: dicas usam os números da pessoa e o foco muda a ordem', async () => {
  const harness = createHarness({ seed: richSeed() });
  const neutral = await harness.say(USERS.ana, 'minhas dicas');

  assert.match(neutral, /1\. 🛟 Sua reserva está em R\$ 900,00 de R\$ 10\.800,00/);
  assert.match(neutral, /2\. 🛵 Delivery levou R\$ 150,40 em 3 pedido\(s\) \(33% da alimentação\)\. Um pedido a menos por semana economiza cerca de R\$ 200 por mês/);
  assert.match(neutral, /Suas assinaturas somam R\$ 66,80 por mês \(2 serviços\)/);
  assert.match(neutral, /Estão sobrando R\$ 1\.568,90 em setembro/);
  assert.match(neutral, /Diga o seu foco/);

  const focused = await harness.say(USERS.ana, 'meu foco é controlar os gastos');

  assert.match(focused, /Foco definido: \*controlar os gastos\*/);
  assert.equal(harness.userValue(USERS.ana, 'preferencias/perfil/foco/tipo'), 'controle');

  const tips = await harness.say(USERS.ana, 'como estou?');

  assert.match(tips, /\(foco: controlar os gastos\)/);
  assert.match(tips, /1\. 🛵 Delivery/);
  assert.match(tips, /2\. 🔁 Suas assinaturas/);
  assert.match(await harness.say(USERS.ana, 'bom dia'), /🧮 Seu foco: controlar os gastos\./);

  assert.match(await harness.say(USERS.ana, 'meu foco é dominar o mundo'), /Não reconheci esse foco[\s\S]*sair das dívidas[\s\S]*começar a investir/);
  assert.match(await harness.say(USERS.ana, 'meu foco'), /Seu foco: \*controlar os gastos\*/);
  assert.match(await harness.say(USERS.ana, 'remover foco'), /Foco removido/);
  assert.doesNotMatch(await harness.say(USERS.ana, 'minhas dicas'), /foco:/);
});

test('personalização: urgências vêm primeiro (dívida cara, orçamento estourado, fatura vencendo)', () => {
  const base = {
    features: ALL_FEATURES,
    monthLabel: 'setembro',
    snapshot: {
      breakdown: { categories: [{ count: 4, nome: 'Lazer', subs: [], totalCents: 260000 }], count: 4, totalCents: 260000 },
      info: { current: true, dayOfMonth: 25, daysInMonth: 30, previousLabel: 'agosto' },
      previousBreakdown: { categories: [], count: 0, totalCents: 0 },
    },
    todayIso: '2026-09-25',
  };
  const tips = buildTips({
    ...base,
    bank: {
      contas: { c1: { nome: 'Nubank', saldo: 890, tipo: 'CREDIT', vencimento: '2026-09-28T00:00:00.000Z' } },
      itens: { i1: { conector: { nome: 'Nubank' }, status: 'UPDATED' } },
    },
    incomesCents: 250000,
    profile: {
      despesasEssenciais: 1800,
      dividas: { cartao: { juros: 12, saldo: 2000, tipo: 'cartao' } },
      orcamentoMensal: 2500,
      rendaMensal: 3500,
      reservaAtual: 0,
    },
  });
  const ids = tips.map((tip) => tip.id);
  const text = (id) => tips.find((tip) => tip.id === id).text;

  assert.deepEqual(ids.slice(0, 4), ['divida', 'orcamento', 'entradas', 'fatura']);
  assert.match(text('divida'), /R\$ 2\.000,00 em dívida cara/);
  assert.match(text('orcamento'), /O orçamento de R\$ 2\.500,00 já foi \(104% usado\)/);
  assert.match(text('entradas'), /mais do que entrou \(R\$ 2\.500,00\)/);
  assert.match(text('fatura'), /fatura do Nubank \(R\$ 890,00\) vence em 3 dia\(s\)/);

  // Com foco em reserva, a reserva sobe na frente do que não é urgência maior.
  const focused = buildTips({ ...base, focus: { dicas: ['reserva'] }, profile: { despesasEssenciais: 1800, dividasInformadas: true, reservaAtual: 500 } });

  assert.equal(focused[0].id, 'reserva');

  // Conexão quebrada vira aviso; quem não tem banco e pode conectar recebe a sugestão.
  assert.match(buildTips({ ...base, bank: { itens: { i1: { conector: { nome: 'Itaú' }, status: 'LOGIN_ERROR' } } } }).find((tip) => tip.id === 'banco').text, /Itaú parou de atualizar/);
  assert.match(buildTips({ ...base, bankAvailable: true }).find((tip) => tip.id === 'banco').text, /conectar banco/);
  assert.equal(buildTips({ ...base, bankAvailable: false }).find((tip) => tip.id === 'banco'), undefined);
});

test('personalização: ensinar uma categoria corrige o mês e vale para os próximos gastos', async () => {
  const harness = createHarness({ seed: richSeed() });

  // Cópia por telefone de um dos gastos, como o registro normal cria.
  harness.firebase.data.transactionsByUser = { [USERS.ana.phone]: { '2026_8': { a: { cat: 'Alimentação', desc: 'ifood', value: 62.5 } } } };

  const reply = await harness.say(USERS.ana, 'ifood é lazer');

  assert.match(reply, /Aprendi ✅ Sempre que aparecer \*ifood\*, vou usar \*Lazer\*/);
  assert.match(reply, /Também atualizei 2 gasto\(s\) deste mês/);
  assert.deepEqual(harness.userValue(USERS.ana, 'regrasCategoria/ifood'), {
    categoria: 'Lazer',
    criadoEm: '2026-09-25T15:00:00.000Z',
    desfazer: { gastos: { a: 'Alimentação', b: 'Alimentação' }, mes: '2026_8' },
    termo: 'ifood',
  });
  assert.equal(monthExpenses(harness).a.cat, 'Lazer');
  assert.equal(monthExpenses(harness).b.cat, 'Lazer');
  assert.equal(monthExpenses(harness).c.cat, 'Alimentação', '99 food não é ifood');
  assert.equal(harness.userValue(USERS.ana, 'gastos/2026_7/a/cat'), 'Alimentação', 'meses fechados não mudam');
  assert.equal(harness.firebase.getValue(`transactionsByUser/${USERS.ana.phone}/2026_8/a/cat`), 'Lazer');
  assert.equal(harness.firebase.getValue(`transactionsByUser/${USERS.ana.phone}/2026_8/b`), undefined, 'não cria cópia que não existia');

  assert.match(await harness.say(USERS.ana, 'ifood 30'), /Lazer/);
  assert.match(await harness.say(USERS.ana, 'minhas regras'), /• ifood → Lazer[\s\S]*_esquecer regra ifood_/);
  assert.match(await harness.say(USERS.ana, 'categorias'), /ifood → Lazer/);

  // A regra é só da Ana.
  assert.match(await harness.say(USERS.carlos, 'ifood 30'), /Alimentação/);

  // Esquecer a regra desfaz o que ela mudou; o gasto registrado depois, já com a regra, fica como está.
  assert.match(await harness.say(USERS.ana, 'esquecer regra ifood'), /Regra esquecida ✅[\s\S]*Devolvi 2 gasto\(s\) à categoria de antes/);
  assert.equal(harness.userValue(USERS.ana, 'regrasCategoria/ifood'), null);
  assert.equal(monthExpenses(harness).a.cat, 'Alimentação');
  assert.equal(monthExpenses(harness).b.cat, 'Alimentação');
  assert.equal(harness.firebase.getValue(`transactionsByUser/${USERS.ana.phone}/2026_8/a/cat`), 'Alimentação');
  assert.equal(Object.values(monthExpenses(harness)).filter((item) => item.desc === 'ifood' && item.cat === 'Lazer').length, 1);
  assert.match(await harness.say(USERS.ana, 'ifood 20'), /Alimentação/);
  assert.match(await harness.say(USERS.ana, 'esquecer regra ifood'), /Não encontrei regra/);
});

test('personalização: desfazer uma regra respeita o que a pessoa mudou depois', async () => {
  const harness = createHarness({ seed: richSeed() });

  // Ensinar duas vezes no mesmo mês: o "antes" continua sendo a categoria original.
  await harness.say(USERS.ana, 'ifood é lazer');
  await harness.say(USERS.ana, 'ifood é transporte');
  assert.deepEqual(harness.userValue(USERS.ana, 'regrasCategoria/ifood/desfazer/gastos'), { a: 'Alimentação', b: 'Alimentação' });
  assert.equal(monthExpenses(harness).a.cat, 'Transporte');

  // Um dos gastos foi corrigido à mão depois: ele não volta atrás.
  harness.firebase.data.grupos.SALVAMONEY.usuarios[111111].gastos['2026_8'].b.cat = 'Saúde';

  assert.match(await harness.say(USERS.ana, 'esquecer regra ifood'), /Devolvi 1 gasto\(s\) à categoria de antes/);
  assert.equal(monthExpenses(harness).a.cat, 'Alimentação');
  assert.equal(monthExpenses(harness).b.cat, 'Saúde');

  // Regra que não mudou nenhum gasto não guarda nada para desfazer.
  await harness.say(USERS.ana, 'cinema é lazer');
  assert.equal(harness.userValue(USERS.ana, 'regrasCategoria/cinema/desfazer'), undefined);
  assert.doesNotMatch(await harness.say(USERS.ana, 'esquecer regra cinema'), /Devolvi/);
});

test('personalização: categoria desconhecida não vira regra', async () => {
  const harness = createHarness({ seed: richSeed() });

  // Pedido explícito recebe explicação; frase solta segue o fluxo normal.
  assert.match(await harness.say(USERS.ana, 'sempre que aparecer petz use Pets'), /Não conheço a categoria "pets"[\s\S]*adicionar categoria Pets/);
  assert.match(await harness.say(USERS.ana, 'mercado é caro'), /Não entendi/);
  assert.match(await harness.say(USERS.ana, 'meu objetivo é casa'), /Perfil atualizado/);
  assert.equal(harness.userValue(USERS.ana, 'regrasCategoria'), undefined);

  // Categoria criada pela própria pessoa passa a valer.
  await harness.say(USERS.ana, 'adicionar categoria Pets com ração');
  assert.match(await harness.say(USERS.ana, 'sempre que aparecer petz use Pets'), /vou usar \*Pets\*/);
  assert.match(await harness.say(USERS.ana, 'petz 80'), /Pets/);
});

test('personalização: mudar a categoria do último gasto mexe só no que a pessoa digitou por último', async () => {
  const seed = richSeed();

  // Lançamento do banco mais recente que o último digitado.
  seed.grupos.SALVAMONEY.usuarios[111111].gastos['2026_8'].pg_tx1 = expense('PIX ENVIADO LOJA', 70, 'Outros', '2026-09-24', { origem: 'banco' });

  const harness = createHarness({ seed });
  const reply = await harness.say(USERS.ana, 'mudar categoria do último gasto para lazer');

  assert.match(reply, /Categoria alterada ✅ Presente joao \(R\$ 180,00\): Outros → Lazer/);
  assert.match(reply, /_sempre que aparecer presente joao use Lazer_/);
  assert.equal(monthExpenses(harness).h.cat, 'Lazer');
  assert.equal(monthExpenses(harness).pg_tx1.cat, 'Outros');

  assert.match(await harness.say(USERS.ana, 'isso é saúde'), /Lazer → Saúde/);
  assert.match(await harness.say(USERS.ana, 'isso é saúde'), /já está em Saúde/);
  assert.match(await harness.say(USERS.ana, 'mudar categoria do último gasto para xyz'), /Não conheço a categoria/);
  assert.match(await harness.say(USERS.carlos, 'mudar categoria do último gasto para lazer'), /Não encontrei gasto/);
});

test('personalização: preferências em um só lugar', async () => {
  const harness = createHarness({ seed: richSeed() });

  await harness.say(USERS.ana, 'me chame de Cris');
  await harness.say(USERS.ana, 'sou iniciante');
  await harness.say(USERS.ana, 'meu foco é começar a investir');
  await harness.say(USERS.ana, 'uber é transporte');

  const view = await harness.say(USERS.ana, 'minhas preferências');

  assert.match(view, /Nome: Cris/);
  assert.match(view, /Nível: iniciante/);
  assert.match(view, /Foco: começar a investir/);
  assert.match(view, /Categorias que você me ensinou: 1/);
  assert.match(view, /Bancos conectados: 0 \(_conectar banco_\)/);
  assert.match(await harness.say(USERS.ana, 'meus dados'), /Preferências: .*perfil/);

  const other = await harness.say(USERS.carlos, 'minhas preferências');

  assert.match(other, /Nome: Carlos/);
  assert.match(other, /Nível: não informado/);
  assert.match(other, /Foco: não definido/);
});

test('personalização: a IA recebe nível e foco, nunca o nome escolhido', async () => {
  const calls = [];
  const aiGateway = {
    complete: async (request) => {
      calls.push(request);

      return { json: { confidence: 0.9, intent: 'smalltalk', resposta: 'Boa pergunta!' }, ok: true };
    },
  };
  const seed = richSeed();

  seed.grupos.SALVAMONEY.usuarios[111111].privacidade = { ia: { estado: 'aceito', versao: 'v-test' } };

  const harness = createHarness({ aiGateway, features: { ...ALL_FEATURES, conversationalAi: true }, seed });

  await harness.say(USERS.ana, 'me chame de Crisálida');
  await harness.say(USERS.ana, 'sou iniciante');
  await harness.say(USERS.ana, 'meu foco é sair das dívidas');
  assert.equal(calls.length, 0, 'preferências são gravadas sem chamar a IA');

  await harness.say(USERS.ana, 'a Crisálida aqui quer saber se vale trocar de banco');

  const [request] = calls;
  const system = request.messages[0].content;
  const user = request.messages.at(-1).content;

  assert.match(system, /iniciante em finanças/);
  assert.match(system, /Foco atual declarado pela pessoa: sair das dívidas/);
  assert.doesNotMatch(JSON.stringify(request.messages), /Cris[aá]lida/i);
  assert.match(user, /quer saber se vale trocar de banco/);
  assert.ok(request.privacy.names.includes('Crisálida'));
});

test('personalização: a IA recebe o detalhe por subcategoria, sem descrições nem lojas', async () => {
  const calls = [];
  const aiGateway = {
    complete: async (request) => {
      calls.push(request);

      return request.task === 'conversation_interpret'
        ? { json: { confidence: 0.9, intent: 'question', precisaDados: true }, ok: true }
        : { ok: true, text: 'O delivery pesa um terço da alimentação.' };
    },
  };
  const seed = richSeed();

  seed.grupos.SALVAMONEY.usuarios[111111].privacidade = { ia: { estado: 'aceito', versao: 'v-test' } };
  seed.grupos.SALVAMONEY.usuarios[111111].gastos['2026_8'].z = expense('ração do rex', 90, 'Pets', '2026-09-11');

  const harness = createHarness({ aiGateway, features: { ...ALL_FEATURES, conversationalAi: true }, seed });

  assert.match(await harness.say(USERS.ana, 'será que estou exagerando nas compras de comida?'), /delivery pesa um terço/);

  const reply = calls.find((call) => call.task === 'conversation_reply');
  const sent = reply.messages.at(-1).content;
  const data = JSON.parse(sent.slice(sent.indexOf('{')));
  const food = data.mes.topCategorias.find((item) => item.categoria === 'Alimentação');

  assert.deepEqual(food, {
    categoria: 'Alimentação',
    subcategorias: [{ nome: 'Mercado', total: 310 }, { nome: 'Delivery', total: 150.4 }],
    total: 460.4,
  });
  // Só nomes do catálogo fixo: nada do que a pessoa digitou, nem a categoria que ela criou.
  assert.doesNotMatch(JSON.stringify(calls), /ifood|assai|netflix|joao|rex|Pets/i);
});

test('personalização: regra ensinada vale para o que vem do banco', async () => {
  const pluggy = createFakePluggy();
  const harness = createHarness({
    configOverrides: { appSecret: 'segredo-do-app', pluggy: { webhookToken: 'tok' }, publicBaseUrl: 'https://bot.example' },
    firebaseOptions: { removeNullOnUpdate: true },
    pluggyClient: pluggy.client,
    seed: baseSeed(),
  });
  const bank = harness.service.bankService;
  const tx = pluggy.transaction;

  await harness.say(USERS.ana, 'conectar banco');

  const token = (await harness.say(USERS.ana, 'sim')).match(/#t=([A-Za-z0-9_-]+)/)[1];

  pluggy.addItem({
    accounts: [{ balance: 900, id: 'acc-bank-0001', name: 'Conta', number: '1234', transactions: [tx({ amount: -1200, date: '2026-09-05T00:00:00.000Z', description: 'PIX ENVIADO JOAO SILVA' })], type: 'BANK' }],
    clientUserId: opaqueUserId(USERS.ana.tag, 'segredo-do-app'),
    id: 'item-ana-0001',
  });
  await bank.registerItem(token, 'item-ana-0001');
  await bank.syncAndNotify(USERS.ana.tag, 'item-ana-0001', { direct: true });
  assert.equal(Object.values(monthExpenses(harness))[0].cat, 'Outros');

  // O raio-x aponta o que ficou em "Outros"; a pessoa ensina uma vez.
  assert.match(await harness.say(USERS.ana, 'minhas dicas'), /estão em "Outros"/);
  assert.match(await harness.say(USERS.ana, 'joao silva é moradia'), /Também atualizei 1 gasto\(s\) deste mês/);
  assert.equal(Object.values(monthExpenses(harness))[0].cat, 'Moradia');

  pluggy.state.transactions.get('acc-bank-0001').push(tx({ amount: -1200, date: '2026-09-24T00:00:00.000Z', description: 'PIX ENVIADO JOAO SILVA' }));
  await bank.handleWebhook({ event: 'transactions/created', eventId: 'ev-1', itemId: 'item-ana-0001' });

  assert.deepEqual(Object.values(monthExpenses(harness)).map((item) => item.cat), ['Moradia', 'Moradia']);
});

test('personalização: "beleza" não passa por confirmação de uma pergunta em aberto', async () => {
  const harness = createHarness({ seed: friendsSeed() });
  const pendingType = () => harness.sessions[USERS.ana.phone]?.pendingAction?.tipo;

  // Sem pergunta em aberto, é só um fecho de conversa.
  assert.equal(await harness.say(USERS.ana, 'beleza'), 'Fechado! 👍');

  // Pergunta de sim ou não: nada é feito e a pergunta continua valendo.
  assert.match(await harness.say(USERS.ana, 'remover amigo Carlos'), /Responda SIM/);

  for (const word of ['beleza', 'Fechado!', 'pode ser', 'show']) {
    assert.match(await harness.say(USERS.ana, word), /responda \*sim\* para confirmar ou \*não\* para cancelar[\s\S]*nada foi feito/);
  }

  assert.equal(harness.userValue(USERS.ana, 'amigos/222222/estado'), 'ativa');
  assert.equal(pendingType(), 'friend_remove');
  assert.match(await harness.say(USERS.ana, 'não'), /cancelado/);
  assert.equal(harness.userValue(USERS.ana, 'amigos/222222/estado'), 'ativa');

  // Pergunta com outras respostas possíveis: o bot lembra que está esperando.
  assert.match(await harness.say(USERS.ana, 'recebi 3500'), /É o seu salário\?/);
  assert.match(await harness.say(USERS.ana, 'beleza'), /Ainda preciso da sua resposta[\s\S]*_cancelar_/);
  assert.equal(pendingType(), 'salary_income');
  assert.equal(harness.userValue(USERS.ana, 'entradas'), undefined);
  assert.match(await harness.say(USERS.ana, 'cancelar'), /não registrei nada/);

  // Pergunta vencida há pouco: fica claro que nada aconteceu.
  await harness.say(USERS.ana, 'remover amigo Carlos');
  harness.clock.now = new Date(harness.clock.now.getTime() + 20 * 60 * 1000);
  assert.match(await harness.say(USERS.ana, 'beleza'), /já expirou e nada foi feito/);
  assert.equal(harness.userValue(USERS.ana, 'amigos/222222/estado'), 'ativa');
  assert.equal(pendingType(), undefined);
  assert.equal(await harness.say(USERS.ana, 'beleza'), 'Fechado! 👍');

  // Pedido de exclusão: qualquer outra resposta cancela, e o bot diz isso.
  assert.match(await harness.say(USERS.ana, 'apagar meus dados'), /Para confirmar, envie exatamente/);
  assert.match(await harness.say(USERS.ana, 'beleza'), /Não apaguei nada[\s\S]*_apagar meus dados_/);
  assert.equal(pendingType(), undefined);
  assert.equal(harness.userValue(USERS.ana, 'amigos/222222/estado'), 'ativa');

  // Agradecer ou cumprimentar com uma pergunta em aberto continua normal.
  await harness.say(USERS.ana, 'remover amigo Carlos');
  assert.match(await harness.say(USERS.ana, 'obrigada'), /De nada/);
  assert.equal(pendingType(), 'friend_remove');
});

test('personalização: com a flag desligada nada disso responde', async () => {
  const harness = createHarness({ features: { ...ALL_FEATURES, personalization: false }, seed: richSeed() });

  for (const text of ['bom dia', 'me chame de Cris', 'minhas dicas', 'ifood é lazer', 'minhas preferências', 'meu foco é sair das dívidas']) {
    assert.doesNotMatch(await harness.say(USERS.ana, text), /Bom dia, |Combinado|Dicas para você|Aprendi|Suas preferências|Foco definido/, text);
  }

  assert.equal(harness.userValue(USERS.ana, 'preferencias/perfil'), undefined);
  assert.equal(harness.userValue(USERS.ana, 'regrasCategoria'), undefined);
});
