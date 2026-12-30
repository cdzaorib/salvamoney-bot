'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { USERS, createHarness, friendsSeed } = require('./helpers/assistant-harness');

const { ana, bia, carlos } = USERS;
const MINUTE = 60000;

// O gasto de uma conta dividida depende da outra pessoa. Aqui: desistir da conta, apagar o gasto, mudar o valor, dividir duas vezes a
// mesma coisa. Em todos os casos, o que uma pessoa vê tem de continuar batendo com o que a outra vê.
//   Mercado   Ana pagou 200, Carlos deve 100 e já aceitou
//   Pizza     Ana pagou 120, Carlos deve 40 e já aceitou, Bia recusou os 40 dela
//   Cinema    Ana pagou 60, Bia deve 30 e ainda não respondeu
async function world({ cinema = true, pizza = true, wait = 180 * MINUTE } = {}) {
  const harness = createHarness({ seed: friendsSeed() });
  const tell = async (user, ...texts) => {
    let reply = null;

    for (const text of texts) {
      harness.clock.now = new Date(harness.clock.now.getTime() + MINUTE);
      reply = await harness.say(user, text);
    }

    return reply;
  };

  await tell(ana, 'dividir 200 do mercado no pix com Carlos', 'sim');
  await tell(carlos, 'aceito');

  if (pizza) {
    await tell(ana, 'dividir 120 da pizza no pix com Carlos e Bia', 'sim');
    await tell(carlos, 'aceito');
    await tell(bia, 'recusar');
  }

  if (cinema) {
    await tell(ana, 'dividir 60 do cinema no pix com Bia', 'sim');
  }

  // Depois de um tempo, nenhum aviso está na tela: a frase precisa dizer sozinha de que conta fala.
  harness.clock.now = new Date(harness.clock.now.getTime() + wait);
  harness.takeSent();

  return { ...harness, tell };
}

const node = (harness, user, path) => Object.values(harness.userValue(user, path) || {});
const spent = (harness, user) => node(harness, user, 'gastos').flatMap((month) => Object.values(month || {})).filter(Boolean)
  .map(({ cancelado, desc, pendente, value }) => [desc, value, cancelado ? 'cancelado' : pendente ? 'a pagar' : 'pago'].join(' '));
const NAMES = { [bia.tag]: 'Bia', [carlos.tag]: 'Carlos' };
const charges = (harness) => node(harness, ana, 'cobrancasEnviadas').map(({ descricao, estado, tagDestino }) => `${descricao} ${NAMES[tagDestino]} ${estado}`).sort();
const OPEN = ['Cinema Bia aguardando_aceite', 'Mercado Carlos aceita', 'Pizza Bia recusada', 'Pizza Carlos aceita'];

// As duas pessoas enxergam a mesma coisa: cada cobrança enviada é igual à que o outro recebeu.
function assertBothSides(harness) {
  const received = [carlos, bia].flatMap((user) => node(harness, user, 'cobrancasRecebidas'));

  assert.equal(received.length, charges(harness).length);
  received.forEach((charge) => assert.deepEqual(harness.userValue(ana, `cobrancasEnviadas/${charge.id}`), charge));
}

// ─── DESISTIR DA CONTA ────────────────────────────────────
test('desistir: a divisão inteira, do jeito que a pessoa fala, mostra quem está nela e só cancela com o sim', async () => {
  const phrases = [
    'cancelar a divisão da pizza', 'cancela a divisão da pizza', 'desfazer a divisão da pizza', 'apagar a divisão da pizza', 'excluir o rateio da pizza',
    'quero cancelar a divisão da pizza', 'cancelar as cobranças da pizza', 'cancelar todas as cobranças da pizza',
  ];

  for (const phrase of phrases) {
    const harness = await world();

    assert.equal(await harness.tell(ana, phrase), [
      'Cancelar a divisão *Pizza* inteira?', '• Bia não reconheceu Pizza (R$ 40,00)', '• Carlos: Pizza, R$ 40,00', 'Responda SIM para confirmar ou CANCELAR.',
    ].join('\n'), phrase);
    assert.deepEqual(charges(harness), OPEN, 'antes do sim, nada muda');
    assert.equal(harness.sent.length, 0, 'e ninguém é avisado');

    assert.equal(await harness.tell(ana, 'sim'), [
      'Cancelado:', '✅ Bia: Pizza, que já tinha recusado', '✅ Carlos: Pizza', 'Os R$ 40,00 voltaram para o seu gasto de Pizza.',
    ].join('\n'), phrase);
    // O que o Carlos pagaria volta para a Ana uma vez só. A parte da Bia já tinha voltado quando ela recusou.
    assert.deepEqual(spent(harness, ana), ['Mercado 100 pago', 'Pizza 120 pago', 'Cinema 30 pago'], phrase);
    assert.deepEqual(spent(harness, carlos), ['Mercado 100 a pagar', 'Pizza 40 cancelado']);
    assertBothSides(harness);

    const notices = harness.takeSent();

    assert.equal(notices.length, 1, 'só o Carlos tinha algo a pagar');
    assert.equal(notices[0].phone, carlos.phone);
    assert.match(notices[0].message, /\*Ana\* cancelou a cobrança de \*Pizza\*/);

    // De novo: não há mais nada para cancelar, e o Carlos não recebe outro aviso.
    assert.match(await harness.tell(ana, phrase), /^Não encontrei essa (?:divisão|cobrança)/, phrase);
    assert.equal(harness.takeSent().length, 0);
  }
});

test('desistir: responder não mantém tudo como estava', async () => {
  const harness = await world();

  await harness.tell(ana, 'cancelar a divisão da pizza');
  assert.equal(await harness.tell(ana, 'não'), 'Tudo bem, não mudei nada.');
  assert.deepEqual(charges(harness), OPEN);
  assert.equal(harness.takeSent().length, 0);
});

test('desistir: tudo o que uma pessoa deve, com as palavras de quem perdoa', async () => {
  const both = /^Cancelar estas 2 cobranças\?\n• Carlos: Mercado, R\$ 100,00\n• Carlos: Pizza, R\$ 40,00\nResponda SIM/;
  const which = /Qual delas\?\n\n1\. Carlos: Mercado, R\$ 100,00\n2\. Carlos: Pizza, R\$ 40,00\n3\. Todas: R\$ 140,00$/;
  const only = /^Cancelar a cobrança \*Mercado\* — de Carlos \(saldo R\$ 100,00\)\?/;
  const cases = [
    ['cancelar as cobranças do Carlos', both], ['não quero mais cobrar o Carlos', both], ['não vou cobrar mais o Carlos', both], ['o Carlos não precisa mais me pagar', both],
    ['esquece a cobrança do Carlos', which], ['perdoar a dívida do Carlos', which],
    ['o Carlos não precisa mais pagar o mercado', only], ['cancela a cobrança do mercado', only], ['tira a cobrança do mercado', only], ['esquece a cobrança do mercado do Carlos', only],
  ];

  for (const [phrase, expected] of cases) {
    const harness = await world();

    assert.match(await harness.tell(ana, phrase), expected, phrase);
    assert.deepEqual(charges(harness), OPEN, phrase);
  }

  const harness = await world();

  await harness.tell(ana, 'não quero mais cobrar o Carlos');
  assert.match(await harness.tell(ana, 'sim'), /^Cancelado:\n✅ Carlos: Mercado\n✅ Carlos: Pizza\nOs R\$ 100,00 voltaram para o seu gasto de Mercado\.\nOs R\$ 40,00 voltaram para o seu gasto de Pizza\.$/);
  assert.deepEqual(spent(harness, ana), ['Mercado 200 pago', 'Pizza 120 pago', 'Cinema 30 pago']);
  assert.deepEqual(spent(harness, carlos), ['Mercado 100 cancelado', 'Pizza 40 cancelado']);
  assertBothSides(harness);
});

test('desistir: "Todas" mostra o que vai sair antes de cancelar', async () => {
  const harness = await world();

  assert.match(await harness.tell(ana, 'cancelar cobrança'), /1\. Carlos: Mercado, R\$ 100,00\n2\. Carlos: Pizza, R\$ 40,00\n3\. Bia ainda não respondeu: Cinema, R\$ 30,00\n4\. Todas: R\$ 170,00$/);
  assert.match(await harness.tell(ana, '4'), /^Cancelar estas 3 cobranças\?\n• Carlos: Mercado, R\$ 100,00\n• Carlos: Pizza, R\$ 40,00\n• Bia ainda não respondeu: Cinema, R\$ 30,00\nResponda SIM/);
  assert.deepEqual(charges(harness), OPEN, 'escolher ainda não é confirmar');
  await harness.tell(ana, 'sim');
  assert.deepEqual(charges(harness), ['Cinema Bia cancelada', 'Mercado Carlos cancelada', 'Pizza Bia recusada', 'Pizza Carlos cancelada']);
  assert.deepEqual(harness.takeSent().map(({ phone }) => phone).sort(), [carlos.phone, carlos.phone, bia.phone].sort());
});

test('desistir: o que já foi pago fica no histórico, e só o resto volta para quem pagou', async () => {
  const harness = await world({ cinema: false, pizza: false });

  await harness.tell(carlos, 'paguei 30 do mercado', 'sim');
  await harness.tell(ana, 'recebi');
  assert.match(await harness.tell(ana, 'cancelar a divisão do mercado'), /saldo R\$ 70,00\)\?\nOs R\$ 30,00 que você já recebeu continuam no histórico\./);
  await harness.tell(ana, 'sim');
  assert.deepEqual(spent(harness, ana), ['Mercado 170 pago']);
  assert.deepEqual(spent(harness, carlos).sort(), ['Mercado 30 pago', 'Mercado 70 cancelado']);
  assertBothSides(harness);
});

test('desistir: se o amigo paga entre a pergunta e o sim, o bot confere de qual assunto a resposta fala', async () => {
  const harness = await world();

  await harness.tell(ana, 'cancelar as cobranças do Carlos');
  await harness.tell(carlos, 'paguei 20 do mercado', 'sim');
  assert.match(await harness.tell(ana, 'sim'), /você está respondendo a qual destes\?\n\n1\. Carlos informou um pagamento de R\$ 20,00 \(Mercado\)\n2\. A outra pergunta: Cancelar estas 2 cobranças\?/);
  assert.ok(charges(harness).includes('Mercado Carlos pagamento_informado'));
  assert.ok(charges(harness).includes('Pizza Carlos aceita'));
});

test('desistir: duas divisões com o mesmo nome aparecem com a data e quem está em cada uma', async () => {
  const harness = await world({ cinema: false, pizza: false });

  harness.clock.now = new Date(harness.clock.now.getTime() + 24 * 60 * MINUTE);
  await harness.tell(ana, 'dividir 90 do mercado no pix com Bia', 'sim');
  assert.equal(await harness.tell(ana, 'cancelar a divisão do mercado'), [
    'Qual divisão você quer cancelar?', '', '1. Mercado de 25/09, com Carlos (aceita)', '2. Mercado de 26/09, com Bia (aguardando aceite)',
  ].join('\n'));
  assert.match(await harness.tell(ana, '1'), /Carlos: Mercado, R\$ 100,00[^]*Responda SIM/, 'escolher mostra o que vai sair');
  await harness.tell(ana, 'sim');
  assert.deepEqual(charges(harness), ['Mercado Bia aguardando_aceite', 'Mercado Carlos cancelada']);

  // Sem dizer qual, é a que ela acabou de fazer.
  const last = await world();

  assert.match(await last.tell(ana, 'cancelar a divisão'), /^Cancelar a cobrança \*Cinema\* — de Bia/);
});

test('desistir: quem deve não cancela a cobrança do outro, e fica sabendo o que pode fazer', async () => {
  const harness = await world();

  assert.equal(await harness.tell(carlos, 'cancelar a cobrança do mercado'), 'Só Ana pode cancelar essa cobrança. Se o valor está errado, *contestar Mercado*.');
  assert.equal(await harness.tell(carlos, 'cancelar a divisão do mercado'), 'Só Ana pode cancelar essa cobrança. Se o valor está errado, *contestar Mercado*.');
  assert.equal(await harness.tell(bia, 'cancelar a cobrança do cinema'),
    'Só Ana pode cancelar essa cobrança. Se você não reconhece, envie *recusar a cobrança de Cinema*. Se o valor está errado, *contestar Cinema*.');
  assert.deepEqual(charges(harness), OPEN);
});

test('desistir: frase sobre outra coisa não vira cancelamento de cobrança', async () => {
  for (const phrase of ['cancelar a divisão da praia', 'apagar a dívida do cartão', 'cancelar netflix', 'cancelar', 'apagar uber', 'remover a categoria pizza']) {
    const harness = await world();

    assert.doesNotMatch(await harness.tell(ana, phrase), /Cancelar (?:a cobrança|a divisão|estas)/, phrase);
    await harness.tell(ana, 'sim');
    assert.deepEqual(charges(harness), OPEN, phrase);
  }
});

// ─── A CONTA DITA PELO NOME ───────────────────────────────
test('contestar, aceitar e recusar pelo nome da conta, com várias em aberto', async () => {
  const waiting = async () => {
    const harness = await world({ cinema: false, pizza: false });

    await harness.tell(ana, 'dividir 80 do uber no pix com Carlos', 'sim', 'dividir 50 do lanche no pix com Carlos', 'sim');
    harness.clock.now = new Date(harness.clock.now.getTime() + 180 * MINUTE);
    harness.takeSent();

    return harness;
  };
  const cases = [
    ['aceitar uber', /^Cobrança aceita ✅ \*Uber\*/, 'Uber Carlos aceita'],
    ['aceito a do uber', /^Cobrança aceita ✅ \*Uber\*/, 'Uber Carlos aceita'],
    ['recusar lanche', /\*Lanche\*/, 'Lanche Carlos recusada'],
    ['recusar o lanche porque eu não fui', /\*Lanche\*/, 'Lanche Carlos recusada'],
    ['contestar o mercado, foi 60', /^Contestação enviada: \*Mercado\* — para Ana\.\nVocê sugeriu R\$ 60,00 no lugar de R\$ 100,00\./, 'Mercado Carlos contestada'],
    ['contestar mercado valor 60 motivo teve desconto', /^Contestação enviada: \*Mercado\*[^]*R\$ 60,00/, 'Mercado Carlos contestada'],
    ['contesto a cobrança do uber, minha parte era 10', /^Contestação enviada: \*Uber\*[^]*R\$ 10,00/, 'Uber Carlos contestada'],
  ];

  for (const [phrase, expected, state] of cases) {
    const harness = await waiting();

    assert.match(await harness.tell(carlos, phrase), expected, phrase);
    assert.ok(charges(harness).includes(state), `${phrase}: ${charges(harness)}`);
    assert.equal(harness.takeSent().length, 1, phrase);
  }

  // Um aviso que acabou de chegar não fica com a resposta de outra conta, nem a conta que a pessoa abriu na lista.
  const noticed = await world({ cinema: false, pizza: false });

  await noticed.tell(ana, 'dividir 80 do uber no pix com Carlos', 'sim');
  assert.match(await noticed.tell(carlos, 'contestar o mercado, foi 60'), /^Contestação enviada: \*Mercado\*[^]*R\$ 60,00/);
  assert.deepEqual(charges(noticed), ['Mercado Carlos contestada', 'Uber Carlos aguardando_aceite']);
  assert.match(await noticed.tell(carlos, 'contesto, era 30'), /^Contestação enviada: \*Uber\*[^]*R\$ 30,00/, 'sem o nome, é o aviso que está esperando');

  const opened = await world();

  await opened.tell(carlos, 'cobranças', '1');
  assert.match(await opened.tell(carlos, 'contestar a pizza, foi 30'), /^Contestação enviada: \*Pizza\*[^]*R\$ 30,00/);
  assert.ok(charges(opened).includes('Mercado Carlos aceita'));

  // O motivo dito vai junto.
  const refused = await waiting();

  await refused.tell(carlos, 'recusar lanche porque eu não fui');
  assert.match(refused.takeSent()[0].message, /eu não fui/);

  // Sem o valor, o bot pergunta, já falando da conta certa.
  const asking = await waiting();

  assert.match(await asking.tell(carlos, 'contestar Mercado'), /^Qual seria o valor certo da sua parte em \*Mercado\*\? Hoje está em R\$ 100,00\./);
  await asking.tell(carlos, '60');
  assert.ok(charges(asking).includes('Mercado Carlos contestada'));
});

test('contestar uma conta que não existe não cai em outra, nem quando só há uma em aberto', async () => {
  const harness = await world({ cinema: false, pizza: false });

  assert.equal(await harness.tell(carlos, 'contestar a praia, foi 60'), 'Não achei essa conta entre as que você deve. É uma destas?\n\n1. Ana: Mercado, R$ 100,00');
  assert.deepEqual(charges(harness), ['Mercado Carlos aceita']);
  assert.match(await harness.tell(carlos, '1'), /^Contestação enviada: \*Mercado\*[^]*R\$ 60,00/, 'o valor dito antes continua valendo');

  assert.equal(await harness.tell(ana, 'contestar mercado'), 'Essa cobrança foi você quem enviou: *Mercado* — de Carlos. Quem responde é Carlos.');
});

test('contestar pelo número da lista: o número não vira o valor', async () => {
  const harness = await world();

  assert.match(await harness.tell(carlos, 'cobranças'), /1\. [^\n]*Mercado[^]*2\. [^\n]*Pizza/);
  assert.match(await harness.tell(carlos, 'contestar 2'), /^Qual seria o valor certo da sua parte em \*Pizza\*\? Hoje está em R\$ 40,00\./);
  await harness.tell(carlos, 'cancelar');
  assert.match(await harness.tell(carlos, 'contestar 2 era 25'), /^Contestação enviada: \*Pizza\*[^]*R\$ 25,00 no lugar de R\$ 40,00/);

  // Um número que não está na lista é o valor: falta dizer de qual conta.
  assert.match(await harness.tell(carlos, 'contestar 60'), /Contestação enviada: \*Mercado\*[^]*R\$ 60,00|Qual delas\?/);
});

test('responder de novo a uma conta já aceita diz como ela está e ensina o caminho certo', async () => {
  const harness = await world();

  for (const phrase of ['recusar mercado porque não comi', 'aceitar a do mercado']) {
    assert.equal(await harness.tell(carlos, phrase), 'Você já aceitou essa cobrança: *Mercado* — para Ana. Se o valor estiver errado, envie *contestar Mercado*.', phrase);
  }

  assert.match(await harness.tell(carlos, 'contestar Mercado'), /valor certo da sua parte em \*Mercado\*/, 'a frase ensinada funciona');
  assert.equal(harness.takeSent().length, 0);
});

test('"aceitar Carlos" continua sendo o convite de amizade, mesmo com uma cobrança do Carlos esperando', async () => {
  const seed = friendsSeed();

  // A Ana é amiga da Bia, e as duas não têm nada com o Carlos: ele convida a Ana.
  delete seed.grupos.SALVAMONEY.usuarios[ana.tag].amigos[carlos.tag];
  delete seed.grupos.SALVAMONEY.usuarios[carlos.tag].amigos[ana.tag];

  const harness = createHarness({ seed });

  await harness.say(carlos, 'adicionar amigo 11 91111-1111');
  await harness.say(carlos, 'sim');
  assert.match(await harness.say(ana, 'aceitar Carlos'), /agora são amigos|vocês já podem|amigos/i);
});

// ─── O GASTO QUE DEPENDE DE OUTRA PESSOA ──────────────────
test('apagar: o gasto de uma conta em aberto não sai sozinho, por nenhum caminho', async () => {
  const kept = 'Se eu apagasse só o gasto, a cobrança continuaria valendo.\nPara desistir da divisão: *cancelar a divisão de Mercado*. Depois disso, dá para apagar o gasto.';

  for (const phrase of ['apagar mercado', 'apagar o gasto do mercado', 'excluir mercado']) {
    const harness = await world({ cinema: false, pizza: false });

    assert.ok((await harness.tell(ana, phrase)).endsWith(kept), phrase);
    assert.deepEqual(spent(harness, ana), ['Mercado 100 pago'], phrase);
    assert.deepEqual(charges(harness), ['Mercado Carlos aceita']);
  }

  // "O último" foi a própria divisão, que o Carlos já recebeu.
  for (const phrase of ['apagar último', 'desfazer']) {
    const harness = await world({ cinema: false, pizza: false });

    assert.match(await harness.tell(ana, phrase), /^Isso já foi avisado para outra pessoa, então não muda por aqui\. Para desistir de uma conta que você dividiu: \*cancelar a divisão\*/, phrase);
    assert.deepEqual([spent(harness, ana), charges(harness)], [['Mercado 100 pago'], ['Mercado Carlos aceita']], phrase);
  }

  // Quem deve não fez nada por último: "apagar último" encontra o gasto que acompanha a cobrança.
  const owing = await world({ cinema: false, pizza: false });

  assert.match(await owing.tell(carlos, 'apagar último gasto'), /Esse gasto acompanha a cobrança, então não sai sozinho|já foi avisado para outra pessoa/);
  assert.deepEqual(spent(owing, carlos), ['Mercado 100 a pagar']);

  // Escolhido em uma lista com outro gasto parecido, que sai normalmente.
  const harness = await world({ cinema: false, pizza: false });

  await harness.tell(ana, 'mercado 35');

  const list = await harness.tell(ana, 'apagar mercado');
  const [shared, own] = ['100,00', '35,00'].map((value) => list.match(new RegExp(`(\\d)\\. [Mm]ercado — R\\$ ${value}`))[1]);

  assert.ok((await harness.tell(ana, shared)).endsWith(kept));
  await harness.tell(ana, 'apagar mercado', own);
  assert.deepEqual(spent(harness, ana), ['Mercado 100 pago']);
});

test('apagar: quem deve também não apaga só o gasto, e as frases sugeridas funcionam', async () => {
  const harness = await world();

  assert.equal(await harness.tell(carlos, 'apagar mercado'), [
    '*Mercado* é a sua parte de uma conta com Ana, e ainda faltam R$ 100,00. Esse gasto acompanha a cobrança, então não sai sozinho.',
    'Se o valor está errado: *contestar Mercado*. Se já pagou: *paguei Mercado*.',
  ].join('\n'));
  assert.deepEqual(spent(harness, carlos), ['Mercado 100 a pagar', 'Pizza 40 a pagar']);
  assert.match(await harness.tell(carlos, 'paguei Mercado'), /^Informar pagamento de R\$ 100,00 em \*Mercado\*/);
});

test('apagar: depois que a conta acaba, o gasto volta a ser só da pessoa e pode sair', async () => {
  // A divisão cancelada.
  const cancelled = await world({ cinema: false, pizza: false });

  await cancelled.tell(ana, 'cancelar a divisão de Mercado', 'sim', 'apagar mercado', '1');
  assert.deepEqual(spent(cancelled, ana), []);

  // A conta quitada: os dois já acertaram, e apagar a anotação não muda nada para o outro.
  const paid = await world({ cinema: false, pizza: false });

  await paid.tell(carlos, 'paguei mercado', 'sim');
  await paid.tell(ana, 'recebi');
  await paid.tell(ana, 'apagar mercado', '1');
  assert.deepEqual(spent(paid, ana), []);
  assert.deepEqual(spent(paid, carlos), ['Mercado 100 pago']);
  assert.deepEqual(charges(paid), ['Mercado Carlos paga']);
});

test('apagar: um parcelamento dividido e com cobrança aberta fica inteiro', async () => {
  const harness = createHarness({ seed: friendsSeed() });
  const talk = async (user, ...texts) => {
    let reply = null;

    for (const text of texts) {
      harness.clock.now = new Date(harness.clock.now.getTime() + MINUTE);
      reply = await harness.say(user, text);
    }

    return reply;
  };

  await talk(ana, 'dividir 1200 do notebook em 3x no nubank com Carlos', 'no total', 'sim');
  await talk(carlos, 'aceito');

  const before = spent(harness, ana);

  assert.equal(before.length, 3);
  assert.match(await talk(ana, 'apagar parcelamento notebook'), /\*Notebook\* é a sua parte de uma conta que você dividiu com Carlos[^]*\*cancelar a divisão de Notebook\*/);
  assert.deepEqual(spent(harness, ana), before);
  await talk(ana, 'cancelar a divisão de Notebook', 'sim');
  await talk(ana, 'apagar parcelamento notebook');

  if (spent(harness, ana).length) {
    await talk(ana, '1', 'sim');
  }

  assert.deepEqual(spent(harness, ana), []);
});

// ─── O VALOR ──────────────────────────────────────────────
test('valor: a parte de uma conta dividida não muda sozinha, e o bot diz de quem ela depende', async () => {
  const mine = /^\*Mercado\* veio de uma divisão com Carlos, então o valor não muda só por aqui\. Se o total está errado, envie \*cancelar a divisão de Mercado\* e divida de novo/;
  const owed = /^\*Mercado\* é a sua parte de uma conta com Ana, então o valor não muda só por aqui\. Se ele está errado, envie \*contestar Mercado\*: Ana recebe o seu pedido/;

  for (const phrase of ['mudar mercado para 80', 'corrigir mercado para 80', 'o mercado foi 80', 'mudar mercado']) {
    const harness = await world({ cinema: false, pizza: false, wait: MINUTE });

    assert.match(await harness.tell(ana, phrase), mine, phrase);
    assert.match(await harness.tell(carlos, phrase), owed, phrase);
    assert.deepEqual([spent(harness, ana), spent(harness, carlos)], [['Mercado 100 pago'], ['Mercado 100 a pagar']], phrase);
    assert.deepEqual(charges(harness), ['Mercado Carlos aceita'], phrase);
  }

  const settled = await world({ cinema: false, pizza: false });

  await settled.tell(carlos, 'paguei mercado', 'sim');
  await settled.tell(ana, 'recebi');
  assert.equal(await settled.tell(carlos, 'mudar mercado para 80'), '*Mercado* já foi acertado com Ana, então o valor não muda mais por aqui.');
  assert.match(await settled.tell(ana, 'mudar mercado para 80'), /que já foi encerrada, então o valor não muda por aqui\./);
});

test('valor: com a divisão cancelada antes de qualquer pagamento, a compra volta a ser só de quem pagou', async () => {
  const harness = await world({ cinema: false, pizza: false });

  await harness.tell(ana, 'cancelar a divisão do mercado', 'sim');
  assert.match(await harness.tell(ana, 'mudar mercado para 80'), /agora é de \*R\$ 80,00\* \(antes, R\$ 200,00\)/);
  assert.deepEqual(node(harness, ana, 'gastos').flatMap(Object.values).map(({ value, valorBruto }) => [value, valorBruto]), [[80, 80]]);
});

test('valor: a categoria de uma conta dividida continua livre, dos dois lados', async () => {
  const harness = await world({ cinema: false, pizza: false });
  const category = (user) => node(harness, user, 'gastos').flatMap(Object.values).map(({ cat }) => cat);

  await harness.tell(ana, 'mudar mercado para Moradia');
  await harness.tell(carlos, 'mudar mercado para Lazer');
  assert.deepEqual([category(ana), category(carlos)], [['Moradia'], ['Lazer']]);
  assertBothSides(harness);
});

// ─── A MESMA CONTA DUAS VEZES ─────────────────────────────
test('dividir duas vezes a mesma conta: a prévia avisa antes, e nada sai sem o sim', async () => {
  const warning = '⚠️ Você já enviou uma conta igual a esta para Carlos. Se for a mesma, responda *cancelar*.';
  const harness = await world({ cinema: false, pizza: false });

  assert.ok((await harness.tell(ana, 'dividir 200 do mercado no pix com Carlos')).includes(warning));
  await harness.tell(ana, 'cancelar');
  assert.deepEqual(charges(harness), ['Mercado Carlos aceita']);

  // Outro valor, outra pessoa, outro nome ou outro dia: é outra conta.
  for (const phrase of ['dividir 210 do mercado no pix com Carlos', 'dividir 200 do mercado no pix com Bia', 'dividir 200 da farmácia no pix com Carlos', 'dividir 200 do mercado de ontem no pix com Carlos']) {
    assert.doesNotMatch(await harness.tell(ana, phrase), /⚠️ Você já enviou/, phrase);
    await harness.tell(ana, 'cancelar');
  }

  // São mesmo duas compras: a pessoa confirma, e a revisão de gastos não pede para juntar uma com a outra.
  await harness.tell(ana, 'dividir 200 do mercado no pix com Carlos');
  assert.doesNotMatch(await harness.tell(ana, 'sim'), /duas vezes/);
  assert.match(await harness.tell(ana, 'revisar'), /Não encontrei compra repetida/);
  assert.deepEqual(spent(harness, ana), ['Mercado 100 pago', 'Mercado 100 pago']);

  // Parceladas, também: duas compras iguais que o amigo já recebeu não viram uma só.
  const parceled = await world({ cinema: false, pizza: false });

  for (const count of [1, 2]) {
    await parceled.tell(ana, 'dividir 1200 do notebook em 3x no nubank com Carlos', 'sim');
    assert.match(await parceled.tell(ana, 'revisar'), /Não encontrei compra repetida/);
    assert.equal(spent(parceled, ana).filter((line) => /Notebook/.test(line)).length, 3 * count);
  }

  // Com a cobrança cancelada, dividir de novo é o conserto, e não uma repetição.
  const fixed = await world({ cinema: false, pizza: false });

  await fixed.tell(ana, 'cancelar a divisão do mercado', 'sim');
  assert.doesNotMatch(await fixed.tell(ana, 'dividir 200 do mercado no pix com Carlos'), /⚠️ Você já enviou/);
});

test('revisão: a parte de uma conta dividida não sai como repetida enquanto alguém ainda deve', async () => {
  const harness = await world({ cinema: false, pizza: false });

  // A mesma compra, anotada também como gasto comum: quem sai é a anotação, e nunca a divisão.
  await harness.tell(ana, 'mercado 200');

  const question = await harness.tell(ana, 'revisar');

  assert.match(question, /duas vezes/);
  await harness.tell(ana, 'sim');
  assert.deepEqual(spent(harness, ana), ['Mercado 100 pago']);
  assert.deepEqual(charges(harness), ['Mercado Carlos aceita']);
});

test('desistir: numa conta que se repete, o bot diz que cancelou só a deste mês e como parar as próximas', async () => {
  const start = async (text) => {
    const harness = await world({ cinema: false, pizza: false });

    await harness.tell(ana, text, 'sim');

    return harness;
  };
  const note = 'Essa conta se repete todo mês. Para parar as próximas: *parar de repetir internet*.';
  const alone = await start('dividir 120 da internet no pix com Carlos todo mês');

  assert.ok((await alone.tell(ana, 'cancelar a divisão da internet', 'sim')).endsWith(note));

  const pair = await start('dividir 120 da internet no pix com Carlos e Bia todo mês');

  assert.ok((await pair.tell(ana, 'cancelar a divisão da internet', 'sim')).endsWith(note));

  // Sem repetição, ou com ela já encerrada, não há o que avisar.
  const stopped = await start('dividir 120 da internet no pix com Carlos todo mês');

  assert.match(await stopped.tell(ana, 'parar de repetir internet'), /./);
  await stopped.tell(ana, 'sim');
  assert.doesNotMatch(await stopped.tell(ana, 'cancelar a divisão da internet', 'sim'), /se repete/);
  assert.doesNotMatch(await stopped.tell(ana, 'cancelar a divisão do mercado', 'sim'), /se repete/);
});

// ─── O NOME ───────────────────────────────────────────────
test('nome: o gasto de quem deve tem só o nome da conta, também nos gravados do jeito antigo', async () => {
  const harness = await world({ cinema: false, pizza: false });
  const [month, items] = Object.entries(harness.userValue(carlos, 'gastos'))[0];
  const [id] = Object.keys(items);

  assert.equal(items[id].desc, 'Mercado');

  // Como os gastos eram gravados antes: o prefixo some só na hora de mostrar, sem regravar o banco.
  for (const old of ['Cobrança aceita - Mercado', 'Pagamento cobrança - Mercado', 'Cobrança pendente - Mercado']) {
    items[id].desc = old;
    assert.match(await harness.tell(carlos, 'últimos gastos'), /\bMercado\b/, old);
    assert.doesNotMatch(await harness.tell(carlos, 'últimos gastos'), /Cobrança|cobrança -/, old);
    assert.match(await harness.tell(carlos, 'não paguei o mercado'), /./);
    assert.equal(harness.userValue(carlos, `gastos/${month}/${id}/desc`), old);
  }

  // Um gasto da própria pessoa que começa igual não perde o nome.
  await harness.tell(carlos, 'gastei 12 com pagamento cobrança - taxa');
  assert.match(await harness.tell(carlos, 'últimos gastos'), /pagamento cobrança - taxa/i);
});

// ─── O QUE FOI GASTO E O QUE FALTA PAGAR ──────────────────
test('total: o que falta pagar a um amigo aparece à parte em todas as respostas', async () => {
  const harness = await world({ cinema: false });
  const { tell } = harness;

  await tell(carlos, 'uber 20');

  const month = await tell(carlos, 'quanto gastei esse mês?');

  assert.match(month, /R\$ 20,00/);
  assert.match(month, /Ainda falta pagar R\$ 140,00 de contas divididas: (?:Mercado e Pizza|Pizza e Mercado)\./);
  assert.doesNotMatch(month, /R\$ 160,00/);
  assert.match(await tell(carlos, 'resumo'), /R\$ 20,00[^]*R\$ 140,00/);

  const day = await tell(carlos, 'gastos hoje');

  assert.match(day, /R\$ 20,00/);
  assert.doesNotMatch(day, /R\$ 160,00/);
  assert.match(await tell(carlos, 'últimos gastos'), /Mercado[^\n]*\(a pagar\)/);

  // Pago e confirmado, passa a contar, uma vez só.
  await tell(carlos, 'paguei mercado', 'sim');
  await tell(ana, 'recebi');
  assert.match(await tell(carlos, 'quanto gastei esse mês?'), /R\$ 120,00[^]*Ainda falta pagar R\$ 40,00 de uma conta dividida: Pizza\./);
});

test('total: o limite do mês só conta o que já foi pago', async () => {
  const harness = await world({ cinema: false, pizza: false });
  const { tell } = harness;

  await tell(carlos, 'alerta de 90 no mês');
  assert.doesNotMatch(await tell(carlos, 'uber 20'), /Alerta financeiro/, 'R$ 100 a pagar não estouram o limite de R$ 90');
  await tell(carlos, 'paguei mercado', 'sim');
  await tell(ana, 'recebi');
  assert.match(await tell(carlos, 'uber 5'), /Alerta financeiro ⚠️\nSeus gastos do mês passaram de R\$ 90,00\.\nTotal atual: R\$ 125,00\./, 'pagos, contam');
});

test('total: relatórios, plano da semana, conselho e meta não chamam de gasto o que ainda falta pagar', async () => {
  const phrases = {
    'como estou financeiramente': /Total do mês: R\$ 20,00/,
    'onde posso economizar': /Total do mês: R\$ 20,00/,
    'plano da semana': /Você gastou R\$ 20,00 este mês\./,
    'relatório semanal': /Gastos dos últimos 7 dias: R\$ 20,00 \(1 registro\)/,
  };

  for (const [phrase, expected] of Object.entries(phrases)) {
    const { tell } = await world({ cinema: false });

    await tell(carlos, 'recebo 3000 todo dia 5', 'uber 20');

    const reply = await tell(carlos, phrase);

    assert.match(reply, expected, phrase);
    assert.doesNotMatch(reply, /R\$ 160,00/, phrase);
  }
});
