'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { USERS, createHarness, friendsSeed } = require('./helpers/assistant-harness');

// Como as pessoas respondem de verdade a um aviso no WhatsApp. Ana divide um almoço de R$ 150,00 com Carlos: a parte dele é R$ 75,00.
const { ana, carlos } = USERS;
const MINUTE = 60 * 1000;

function start({ friends = true } = {}) {
  const seed = friendsSeed();

  if (!friends) {
    delete seed.grupos.SALVAMONEY.usuarios[ana.tag].amigos[carlos.tag];
    delete seed.grupos.SALVAMONEY.usuarios[carlos.tag].amigos[ana.tag];
  }

  const harness = createHarness({ seed });
  const wait = (ms) => {
    harness.clock.now = new Date(harness.clock.now.getTime() + ms);
  };

  return Object.assign(harness, {
    // Uma cópia: a cobrança guardada continua mudando depois.
    charge: () => structuredClone(Object.values(harness.userValue(ana, 'cobrancasEnviadas') || {}).find(Boolean)),
    expenses: (user) => Object.values(harness.userValue(user, 'gastos') || {}).flatMap((month) => Object.values(month || {})).filter(Boolean),
    async tell(user, ...texts) {
      let reply = '';

      for (const text of texts) {
        wait(MINUTE);
        reply = await harness.say(user, text);
      }

      return String(reply || '');
    },
    wait,
  });
}

// O aviso que está na frente de cada pessoa, e quem responde.
const NOTICES = {
  cobranca: [carlos, async () => {}],
  contestacao: [ana, async ({ tell }) => await tell(carlos, 'contesto, era 50')],
  lembrete: [carlos, async ({ tell, wait }) => {
    await tell(carlos, 'aceito');
    wait(26 * 60 * MINUTE);
    await tell(ana, 'cobrar Carlos de novo');
  }],
  pagamento: [ana, async ({ tell }) => await tell(carlos, 'aceito', 'paguei 40', 'sim')],
  recusa: [ana, async ({ tell }) => await tell(carlos, 'recuso')],
};

async function answering(notice, phrase, ...next) {
  const world = start();
  const [who, before] = NOTICES[notice];

  await world.tell(ana, 'dividir 150 do almoço no pix com Carlos', 'sim');
  await before(world);

  const expensesBefore = world.expenses(who).length;
  const reply = await world.tell(who, phrase);
  const asked = { charge: world.charge(), noted: world.expenses(who).length - expensesBefore, reply };

  return next.length ? { ...asked, after: { reply: await world.tell(who, ...next), charge: world.charge() } } : asked;
}

// Cada frase em uma conversa nova, todas ao mesmo tempo.
const each = async (phrases, check) => await Promise.all(phrases.map(check));

test('respostas do dia a dia: quem não estava na conta recusa, e nada vira gasto', async () => {
  await each([
    'eu nem fui nesse almoço', 'nem fui', 'não fui', 'não fui não', 'eu n fui', 'nao fui n', 'não almocei com vcs', 'não participei desse almoço', 'não era eu',
    'não reconheço', 'não reconheço isso', 'não reconheço o almoço', 'n aceito', 'não aceito o almoço', 'não vou pagar', 'não vou pagar isso', 'não devo nada',
    'deve ser engano', 'acho que é engano', 'cobrou a pessoa errada', 'nem tava lá', 'eu não estava nesse almoço', 'tá errado, eu não fui',
    'recuso, não fui', 'recuso pq n fui', 'recusado', 'nao', 'n', 'nao, nao fui', 'eu? nem fui', 'de jeito nenhum',
  ], async (phrase) => {
    const { charge, noted, reply } = await answering('cobranca', phrase);

    assert.equal(charge.estado, 'recusada', `${phrase} → ${reply}`);
    assert.equal(noted, 0, phrase);
  });

  // O motivo é o que a pessoa escreveu.
  assert.equal((await answering('cobranca', 'eu nem fui nesse almoço')).charge.motivoRecusa, 'eu nem fui nesse almoço');
});

test('respostas do dia a dia: "não fui nesse jantar" não recusa o almoço', async () => {
  for (const phrase of ['não fui nesse jantar', 'não reconheço o jantar', 'que jantar?']) {
    const { charge, reply } = await answering('cobranca', phrase);

    assert.equal(charge.estado, 'aguardando_aceite', `${phrase} → ${reply}`);
  }
});

test('respostas do dia a dia: aceitar, com ou sem o dia do pagamento', async () => {
  await each([
    'blz, aceito', 'show, aceito', 'opa, aceito', 'tá certo, aceito', 'aceito sim', 'aceitei', 'concordo', 'pode ser', 'isso mesmo', 'sim', 'ss', 'aham', '👍',
    'eu pago', 'eu pago sim', 'vou pagar', 'vou pagar sim', 'já te pago', 'te mando já', 'depois te pago', 'te pago depois',
    'aceito 75', 'aceito os 75', 'aceito pagar 75', 'pago 75', 'vou pagar 75',
  ], async (phrase) => {
    const { charge, reply } = await answering('cobranca', phrase);

    assert.equal(charge.estado, 'aceita', `${phrase} → ${reply}`);
    // "Eu pago" é o que vai acontecer: ninguém pagou nada ainda.
    assert.equal(charge.pagamentoInformado, undefined, phrase);
  });

  await each([['aceito, pago sexta', '2026-10-02'], ['aceito e pago amanhã', '2026-09-26'], ['ok, pago sexta', '2026-10-02'], ['pago amanhã', '2026-09-26']], async ([phrase, day]) => {
    const { charge } = await answering('cobranca', phrase);

    assert.deepEqual([charge.estado, charge.promessa?.data], ['aceita', day], phrase);
  });

  const paid = await answering('cobranca', 'aceito, já paguei');

  assert.deepEqual([paid.charge.estado, paid.charge.pagamentoInformado.valor], ['pagamento_informado', 75]);
});

test('respostas do dia a dia: "ok" e "beleza" podem ser só um "vi": o bot mostra as opções de novo', async () => {
  await each(['ok', 'blz', 'beleza', 'tá certo', 'confere', 'tudo certo', 'tudo bem', 'show', 'perfeito', 'entendi', 'vi aqui', 'pode deixar', 'deixa comigo', 'pago 50 agora'], async (phrase) => {
    const { charge, noted, reply } = await answering('cobranca', phrase);

    assert.equal(charge.estado, 'aguardando_aceite', phrase);
    assert.equal(noted, 0, phrase);
    assert.match(reply, /dividiu uma conta com você[^]*1\. Aceitar/, phrase);
  });
});

test('respostas do dia a dia: uma pergunta sobre o aviso mostra os detalhes da conta', async () => {
  await each([
    'q almoço?', 'que almoço é esse?', 'qual almoço?', 'que conta é essa?', 'do que é?', 'como assim?', 'oq é isso?', 'o que é isso?', 'quando foi isso?', 'quem foi?', 'quanto deu no total?',
  ], async (phrase) => {
    const { charge, reply } = await answering('cobranca', phrase);

    assert.match(reply, /Conta toda: R\$ 150,00/, phrase);
    assert.equal(charge.estado, 'aguardando_aceite', phrase);
  });

  // Sem aviso nenhum na frente, a mesma pergunta é sobre o bot.
  assert.match(await start().tell(ana, 'o que é isso?'), /anoto seus gastos/);
});

test('respostas do dia a dia: dizer o valor certo contesta; o que é só um palpite espera o "sim"', async () => {
  await each([['tá errado, era 50', 50], ['não era 75, era 50', 50], ['não, foi 50', 50], ['foi só 50', 50], ['só comi 30', 30], ['eu só bebi, foi 20', 20]], async ([phrase, value]) => {
    const { charge, reply } = await answering('cobranca', phrase);

    assert.deepEqual([charge.estado, charge.contestacao?.valorSugerido], ['contestada', value], `${phrase} → ${reply}`);
  });
  assert.equal((await answering('cobranca', 'eu só bebi, foi 20')).charge.contestacao.motivo, 'eu só bebi');

  await each([['acho que era 50', 50], ['comi só 30', 30], ['aceito pagar 50', 50], ['só pago 50', 50], ['50', 50]], async ([phrase, value]) => {
    const { after, charge, noted, reply } = await answering('cobranca', phrase, 'sim');

    assert.match(reply, new RegExp(`Quer contestar, dizendo que a sua parte em \\*Almoço\\* é R\\$ ${value},00\\?`), phrase);
    assert.deepEqual([charge.estado, noted], ['aguardando_aceite', 0], phrase);
    assert.deepEqual([after.charge.estado, after.charge.contestacao.valorSugerido], ['contestada', value], phrase);
  });

  for (const phrase of ['tá caro', 'valor errado', 'o valor tá errado']) {
    assert.match((await answering('cobranca', phrase)).reply, /^Qual seria o valor certo/, phrase);
  }

  // O mesmo valor não contesta nada.
  await each(['75', 'era 75 mesmo', '75?'], async (phrase) => {
    const { after, charge, reply } = await answering('cobranca', phrase, 'sim');

    assert.match(reply, /^R\$ 75,00 é mesmo a sua parte em \*Almoço\*\. Quer aceitar\?/, phrase);
    assert.deepEqual([charge.estado, after.charge.estado], ['aguardando_aceite', 'aceita'], phrase);
  });
});

test('respostas do dia a dia: o dinheiro chegou, não chegou ou chegou só uma parte', async () => {
  await each(['n recebi nao', 'nao caiu', 'ainda não caiu', 'aqui não chegou nada', 'chegou nada', 'ainda nada', 'não vi nada na conta', 'n'], async (phrase) => {
    const { charge, reply } = await answering('pagamento', phrase);

    assert.deepEqual([charge.estado, charge.valorPago || 0], ['aceita', 0], `${phrase} → ${reply}`);
  });

  await each([
    ['recebi sim', 40], ['blz, recebi', 40], ['caiu aqui', 40], ['tá na conta', 40], ['ja ta aqui', 40], ['recebi os 40', 40], ['os 40 chegaram', 40], ['foi 40', 40],
    ['só chegou 20', 20], ['veio 20', 20], ['caiu 20', 20], ['recebi só 20', 20],
  ], async ([phrase, value]) => {
    const { charge, noted, reply } = await answering('pagamento', phrase);

    assert.deepEqual([charge.estado, charge.valorPago, noted], ['pagamento_parcial', value, 0], `${phrase} → ${reply}`);
  });
});

test('respostas do dia a dia: "era 75", para quem avisou que pagou 40, não dá a conta por paga', async () => {
  for (const phrase of ['era 75', 'mas era 75', 'foi 75']) {
    const { charge, reply } = await answering('pagamento', phrase);

    assert.match(reply, /^O aviso foi de R\$ 40,00, e não de R\$ 75,00\. Quanto chegou\?/, phrase);
    assert.deepEqual([charge.estado, charge.valorPago || 0], ['pagamento_informado', 0], phrase);
  }

  // Um valor diferente do que foi avisado, ou dito sem explicar, só vale depois do "sim".
  await each([['recebi 75', 'paga', 75], ['foi 20 só', 'pagamento_parcial', 20], ['20', 'pagamento_parcial', 20], ['40', 'pagamento_parcial', 40]], async ([phrase, state, value]) => {
    const { after, charge, reply } = await answering('pagamento', phrase, 'sim');

    assert.match(reply, new RegExp(`^Confirmar recebimento de R\\$ ${value},00 de Carlos\\?`), phrase);
    assert.equal(charge.estado, 'pagamento_informado', phrase);
    assert.deepEqual([after.charge.estado, after.charge.valorPago], [state, value], phrase);
  });
});

test('respostas do dia a dia: quem cobrou concorda, mantém ou propõe outro valor', async () => {
  await each([
    'aceito', 'pode ser', 'concordo', 'tá certo', 'pode mudar', 'beleza, pode mudar', 'tem razão', 'vc tem razão', 'verdade', 'errei mesmo', 'muda pra 50', 'pode ser 50', 'aceito 50', 'ta, 50 então', '50',
  ], async (phrase) => {
    const { charge, reply } = await answering('contestacao', phrase);

    // Quem sugeriu 50 já concordou com 50: não precisa responder de novo.
    assert.deepEqual([charge.estado, charge.valorCobrado], ['aceita', 50], `${phrase} → ${reply}`);
  });

  await each(['não aceito', 'não concordo', 'mantém', 'manter', 'não, era 75', 'era 75 mesmo', 'é 75'], async (phrase) => {
    const { charge, reply } = await answering('contestacao', phrase);

    assert.deepEqual([charge.estado, charge.valorCobrado], ['aguardando_aceite', 75], `${phrase} → ${reply}`);
  });

  await each(['faz por 60', 'fica 60 então', 'pode ser 60'], async (phrase) => {
    const { charge, reply } = await answering('contestacao', phrase);

    assert.deepEqual([charge.estado, charge.valorCobrado], ['aguardando_aceite', 60], `${phrase} → ${reply}`);
  });
});

test('respostas do dia a dia: o que fazer com a parte que alguém recusou', async () => {
  await each(['tudo bem', 'eu pago', 'deixa comigo', 'errei', 'foi engano'], async (phrase) => {
    const { charge, reply } = await answering('recusa', phrase);

    assert.match(reply, /fica com você: R\$ 75,00/, phrase);
    assert.equal(charge.estado, 'recusada', phrase);
  });

  assert.equal((await answering('recusa', 'manda de novo')).charge.estado, 'aguardando_aceite');
});

test('respostas do dia a dia: um lembrete aceita um dia, um "já mandei" ou um "agora não dá"', async () => {
  await each(['já paguei', 'já te mandei', 'mandei ontem', 'fiz o pix'], async (phrase) => {
    assert.equal((await answering('lembrete', phrase)).charge.estado, 'pagamento_informado', phrase);
  });
  await each(['mês que vem', 'pago mês que vem', 'semana que vem', 'pago dia 5'], async (phrase) => {
    const { charge } = await answering('lembrete', phrase);

    assert.deepEqual([charge.estado, typeof charge.promessa?.data], ['aceita', 'string'], phrase);
  });
  await each(['vou pagar', 'não tenho agora', 'depois'], async (phrase) => {
    assert.match((await answering('lembrete', phrase)).reply, /Que dia você pretende pagar/, phrase);
  });
  // Uma parte que ainda vai ser paga não é um pagamento.
  await each(['pago metade agora', 'te mando 30 agora', 'ok'], async (phrase) => {
    const { charge, noted, reply } = await answering('lembrete', phrase);

    assert.match(reply, /Quando pagar, é só me dizer \*já paguei\*/, phrase);
    assert.deepEqual([charge.estado, noted], ['aceita', 0], phrase);
  });
});

test('respostas do dia a dia: o convite de amizade', async () => {
  const invited = async (...texts) => {
    const world = start({ friends: false });

    await world.tell(ana, `adicionar amigo ${carlos.phone}`, 'sim');

    return { reply: await world.tell(carlos, ...texts), state: world.userValue(carlos, `amigos/${ana.tag}/estado`), world };
  };

  await each(['aceitei', 'blz, aceito', 'pode adicionar', 'adiciona', 'claro'], async (phrase) => assert.equal((await invited(phrase)).state, 'ativa', phrase));
  await each(['n conheço', 'nem conheço', 'não quero', 'n'], async (phrase) => assert.equal((await invited(phrase)).state, 'recusada', phrase));

  await each(['quem é?', 'quem é esse?', 'o que é isso?'], async (phrase) => {
    const { reply, state } = await invited(phrase);

    assert.match(reply, /^É \*Ana \(final 1111\)\*[^]*Nenhum dos dois vê o saldo, a renda nem os gastos do outro[^]*1\. Aceitar\n2\. Recusar/, phrase);
    assert.equal(state, 'convite_recebido', phrase);
  });

  // A explicação mostrou as opções de novo: a próxima resposta curta é para ela.
  assert.equal((await invited('quem é?', '1')).state, 'ativa');
  assert.match((await invited('bloquear')).reply, /^Bloquear Ana\?/);
  assert.equal((await invited('bloquear')).state, 'convite_recebido');
  assert.equal((await invited('bloquear', 'sim')).state, 'bloqueada');
});

test('respostas que o bot não entende: o aviso que acabou de chegar aparece de novo, com as opções', async () => {
  const { charge, reply } = await answering('recusa', 'mas ele foi');

  assert.match(reply, /^🤔 Não entendi essa\. Se é a resposta para este aviso, escolha uma opção:\n\n\*Carlos\* não reconheceu \*Almoço\*/);
  assert.equal(charge.estado, 'recusada');
  // Mostrado de novo, o número vale para ele.
  assert.match((await answering('recusa', 'mas ele foi', '1')).after.reply, /fica com você|Enviei para Carlos|dividir/);

  const world = start();

  await world.tell(ana, 'dividir 150 do almoço no pix com Carlos', 'sim', 'dividir 80 da pizza no pix com Carlos', 'sim');
  assert.match(await world.tell(carlos, 'xis da questão'), /^🤔 Não entendi essa\. Você está respondendo a um destes avisos\?\n\n1\. /);

  // Depois de falar de outra coisa, não há por que voltar ao aviso.
  await world.tell(carlos, 'gastei 12 de pão');
  assert.match(await world.tell(carlos, 'xis da questão'), /^🤔 Não entendi essa\. Pode dizer de outro jeito\?/);
});

test('aceitar ou recusar pelo nome uma conta que não existe: o bot mostra as que esperam resposta', async () => {
  const waiting = async (...texts) => {
    const world = start();

    await world.tell(ana, 'dividir 200 do mercado no pix com Carlos', 'sim', 'dividir 120 da pizza no pix com Carlos e Bia', 'sim');
    await world.tell(carlos, 'gastei 12 de pão');

    const reply = await world.tell(carlos, ...texts);
    const states = Object.values(world.userValue(carlos, 'cobrancasRecebidas')).filter(Boolean).map(({ descricao, estado, motivoRecusa }) => [descricao, estado, motivoRecusa || null]);

    return { reply, states: Object.fromEntries(states.map(([name, ...rest]) => [name, rest])) };
  };

  for (const phrase of ['recusar cinema', 'aceitar o cinema', 'não reconheço o cinema', 'não aceito o cinema']) {
    const { reply, states } = await waiting(phrase);

    assert.match(reply, /^Não achei essa conta entre as que esperam a sua resposta\. É uma destas\?\n\n1\. Mercado: R\$ 100,00 para Ana\n2\. Pizza: R\$ 40,00 para Ana$/, phrase);
    assert.deepEqual(Object.values(states).map(([state]) => state), ['aguardando_aceite', 'aguardando_aceite'], phrase);
  }

  // O motivo dito antes da escolha vai junto.
  assert.deepEqual((await waiting('recusar o cinema porque não fui', '2')).states, { Mercado: ['aguardando_aceite', null], Pizza: ['recusada', 'não fui'] });
  assert.match((await waiting('aceitar Ana')).reply, /^É uma destas\?/);
  // Metas e convites também se aceitam pelo nome, e respondem primeiro.
  assert.match((await waiting('aceitar meta viagem')).reply, /convite de meta/);
  assert.match((await waiting('recusar solicitação do Pedro')).reply, /convite de amizade/);

  assert.match((await waiting('recusar todas')).reply, /^Recusar estas 2 cobranças\?/);
  assert.deepEqual((await waiting('não aceito nenhuma porque não fui', 'sim')).states, { Mercado: ['recusada', 'não fui'], Pizza: ['recusada', 'não fui'] });
  assert.deepEqual(Object.values((await waiting('recusar tudo', 'não')).states).map(([state]) => state), ['aguardando_aceite', 'aguardando_aceite']);
});

test('"aceito" e "recuso" sem nada esperando resposta: o bot diz que não há nada, sem inventar', async () => {
  for (const phrase of ['aceito', 'recuso', 'não aceito']) {
    assert.match(await start().tell(carlos, phrase), /^Não há nada esperando a sua resposta agora\./, phrase);
  }

  assert.match(await start().tell(carlos, 'recusar cinema'), /^Não encontrei nada com esse nome esperando a sua resposta\./);
  // Uma compra do extrato que a pessoa não reconhece é outro assunto.
  assert.match(await start().tell(carlos, 'não reconheço essa compra'), /Não entendi essa/);
});
