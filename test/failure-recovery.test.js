'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DONE, UNFINISHED } = require('../src/bot/repeated-message');
const { FAILURE_REPLY, createInboundHandler } = require('../src/channels/inbound');
const { createMessageDedupe } = require('../src/message-dedupe');
const { createSafeLog } = require('../src/safe-log');
const { STALE_PROCESSING_MS, hashKey } = require('../src/services/idempotency-store');
const { USERS, createHarness } = require('./helpers/assistant-harness');

const { ana } = USERS;
const OUTAGE = () => Object.assign(new Error('Connection terminated unexpectedly: senha=segredo-do-banco'), { code: 'ECONNRESET' });

// Durante os testes, o log não é impresso: só conferido quando o teste pede.
function captureLogs(t) {
  const lines = [];
  const original = { error: console.error, log: console.log, warn: console.warn };

  Object.keys(original).forEach((level) => {
    console[level] = (...args) => lines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
  });
  t.after(() => Object.assign(console, original));

  return lines;
}

// O bot inteiro, com um banco de dados que pode "cair", atrás do mesmo caminho de entrada que os
// dois provedores de WhatsApp usam.
//   database.down      tudo falha (ou só as gravações, com readsToo = false)
//   database.cutAfter  as gravações depois da enésima falham (o banco cai no meio do trabalho)
//   database.dieOn     o banco cai de vez na primeira chamada desse tipo
//   whatsapp.down      o envio de mensagens falha
function setup({ seed } = {}) {
  const database = { cutAfter: null, dieOn: null, down: false, readsToo: true, writes: 0 };
  const whatsapp = { down: false };
  const delivered = [];
  let harness = null;
  const guarded = (name) => (...args) => {
    const write = name !== 'get';

    if (write) {
      database.writes += 1;
    }

    if (database.dieOn === name) {
      database.dieOn = null;
      database.down = true;
    }

    if ((write && database.cutAfter !== null && database.writes > database.cutAfter) || (database.down && (database.readsToo || write))) {
      return Promise.reject(OUTAGE());
    }

    return harness.firebase.ops[name](...args);
  };

  harness = createHarness({
    firebaseOpsOverrides: Object.fromEntries(['get', 'push', 'remove', 'set', 'transaction', 'update'].map((name) => [name, guarded(name)])),
    ...(seed ? { seed } : {}),
  });

  // O provedor oficial lança erro quando o envio falha; o Evolution devolve `false`.
  const sendMessage = async (phone, message) => {
    if (whatsapp.down === 'recusa') {
      return false;
    }

    if (whatsapp.down) {
      throw Object.assign(new Error('provedor de WhatsApp fora do ar'), { status: 503 });
    }

    delivered.push({ message, phone });

    return true;
  };
  // Cada chamada devolve uma entrada nova, sem a lista de mensagens recentes (como depois de dez
  // minutos). O serviço por trás é o mesmo: o que ele lembra em memória continua valendo.
  const start = () => createInboundHandler({ botService: harness.service, messageDedupe: createMessageDedupe(), safeLog: createSafeLog(false), sendMessage });
  const expenses = () => Object.values(harness.userValue(ana, 'gastos') || {}).flatMap((month) => Object.values(month || {})).filter(Boolean);
  const take = () => delivered.splice(0).map(({ message }) => message);
  const later = (ms) => {
    harness.clock.now = new Date(harness.clock.now.getTime() + ms);
  };

  return { database, expenses, harness, later, start, take, whatsapp };
}

const incoming = (text, messageId) => ({ messageId, phone: ana.phone, text });

test('falha: o banco de dados cai na hora de anotar; a pessoa é avisada, nada é gravado e a mesma mensagem entregue de novo entra uma vez', async (t) => {
  const lines = captureLogs(t);
  const { database, expenses, harness, start, take } = setup();
  const deliver = start();
  const before = JSON.stringify(harness.firebase.data);

  database.down = true;
  await deliver(incoming('gastei 30 no mercado', 'wamid-queda'));

  // Sem silêncio: a pessoa fica sabendo, e o aviso não afirma o que não dá para saber.
  assert.deepEqual(take(), [FAILURE_REPLY]);
  assert.match(FAILURE_REPLY, /não consegui concluir/);
  assert.doesNotMatch(FAILURE_REPLY, /nada foi (anotado|gravado|registrado)|R\$/i);
  assert.equal(JSON.stringify(harness.firebase.data), before, 'nada ficou gravado pela metade');
  assert.deepEqual(expenses(), []);
  // No log, só o tipo do erro: nem a mensagem dele, nem o texto da pessoa.
  assert.ok(lines.some((line) => /Erro ao processar a mensagem/.test(line) && /ECONNRESET/.test(line)));
  assert.ok(!lines.join('\n').includes('segredo-do-banco'));

  // O banco volta. A mesma mensagem, entregue de novo pelo provedor, agora é atendida.
  database.down = false;
  await deliver(incoming('gastei 30 no mercado', 'wamid-queda'));
  assert.match(take().join('\n'), /Anotei: \*mercado\* — R\$ 30,00/);
  assert.equal(expenses().length, 1);

  // Mais entregas da mesma mensagem não anotam de novo, nem neste processo nem depois de reiniciar.
  await deliver(incoming('gastei 30 no mercado', 'wamid-queda'));
  assert.deepEqual(take(), [], 'a repetição recente é descartada sem resposta');
  await start()(incoming('gastei 30 no mercado', 'wamid-queda'));
  assert.match(take().join('\n'), /já foi registrada antes/);
  assert.equal(expenses().length, 1);
  assert.equal(expenses()[0].value, 30);
});

test('falha: só as gravações falham (banco em modo de leitura); o resultado é o mesmo', async (t) => {
  captureLogs(t);

  const { database, expenses, harness, start, take } = setup();
  const deliver = start();
  const before = JSON.stringify(harness.firebase.data);

  database.readsToo = false;
  database.down = true;
  await deliver(incoming('uber 25', 'wamid-leitura'));
  assert.deepEqual(take(), [FAILURE_REPLY]);
  assert.equal(JSON.stringify(harness.firebase.data), before);

  database.down = false;
  await deliver(incoming('uber 25', 'wamid-leitura'));
  assert.match(take().join('\n'), /Anotei: \*uber\* — R\$ 25,00/);
  assert.equal(expenses().length, 1);
});

test('falha: o WhatsApp cai na hora de responder; o gasto fica anotado uma vez e a nova entrega não duplica', async (t) => {
  const lines = captureLogs(t);
  const { expenses, start, take, whatsapp } = setup();
  const deliver = start();

  whatsapp.down = true;
  // Não pode derrubar o servidor: quem chama não trata erro.
  await deliver(incoming('padaria 12,50', 'wamid-envio'));
  assert.equal(expenses().length, 1, 'o gasto entrou, mesmo sem a confirmação ter saído');
  assert.deepEqual(take(), []);
  assert.ok(lines.some((line) => /Erro no webhook/.test(line)));

  // O outro jeito de o envio falhar: o provedor responde que não enviou, sem erro. Também fica no log.
  whatsapp.down = 'recusa';
  await deliver(incoming('farmácia 20', 'wamid-recusa'));
  assert.equal(expenses().length, 2);
  assert.deepEqual(take(), []);
  assert.ok(lines.some((line) => /A resposta não saiu/.test(line)));
  assert.ok(!lines.slice(-2).some((line) => /sendMessage finalizado/.test(line)), 'o log não diz que enviou');

  // O provedor volta e entrega de novo. Depois de reiniciar, a resposta diz que já estava anotado.
  whatsapp.down = false;
  await deliver(incoming('padaria 12,50', 'wamid-envio'));
  assert.deepEqual(take(), []);
  await start()(incoming('padaria 12,50', 'wamid-envio'));
  assert.match(take().join('\n'), /já foi registrada antes/);
  assert.equal(expenses().length, 2);
});

test('falha: banco e WhatsApp fora ao mesmo tempo; nada quebra, e tudo volta a funcionar depois', async (t) => {
  const lines = captureLogs(t);
  const { database, expenses, start, take, whatsapp } = setup();
  const deliver = start();

  database.down = true;
  whatsapp.down = true;
  await deliver(incoming('mercado 80', 'wamid-tudo'));
  assert.deepEqual(take(), []);
  assert.deepEqual(expenses(), []);
  assert.ok(lines.some((line) => /Erro ao processar a mensagem/.test(line)) && lines.some((line) => /Erro no webhook/.test(line)));

  database.down = false;
  whatsapp.down = false;
  await deliver(incoming('mercado 80', 'wamid-tudo'));
  assert.match(take().join('\n'), /Anotei: \*mercado\* — R\$ 80,00/);
  // Uma mensagem nova, depois da queda, segue normalmente.
  await deliver(incoming('quanto gastei esse mês?', 'wamid-depois'));
  assert.match(take().join('\n'), /R\$ 80,00/);
  assert.equal(expenses().length, 1);
});

test('falha: a queda no meio de uma pergunta em aberto não perde a pergunta', async (t) => {
  captureLogs(t);

  const { database, expenses, start, take } = setup();
  const deliver = start();

  await deliver(incoming('R$ 800', 'wamid-p1'));
  assert.match(take().join('\n'), /de quê/i);

  // A resposta chega com o banco fora: a pessoa é avisada e a pergunta continua valendo.
  database.down = true;
  await deliver(incoming('aluguel', 'wamid-p2'));
  assert.deepEqual(take(), [FAILURE_REPLY]);
  assert.deepEqual(expenses(), []);

  database.down = false;
  await deliver(incoming('aluguel', 'wamid-p3'));
  assert.doesNotMatch(take().join('\n'), /Não entendi/);
  assert.deepEqual(expenses().map(({ value }) => value), [800]);
});

test('falha: o banco cai depois de cada uma das gravações de um gasto; em nenhum ponto a pessoa ouve que foi anotado sem ter sido, e no fim há um gasto só', async (t) => {
  captureLogs(t);

  // Quantas gravações uma entrega normal faz.
  const clean = setup();

  await clean.start()(incoming('gastei 30 no mercado', 'wamid-conta'));

  const total = clean.database.writes;

  assert.ok(total >= 4, 'reserva da mensagem, gasto e conclusão');
  assert.equal(clean.expenses().length, 1);

  const SAVED = /Anotei: \*mercado\* — R\$ 30,00/;
  let interrupted = 0;
  let savedWithoutMark = 0;

  for (let cut = 0; cut < total; cut += 1) {
    const { database, expenses, later, start, take } = setup();
    const again = async () => {
      await start()(incoming('gastei 30 no mercado', 'wamid-corte'));

      return take().join('\n');
    };

    database.writes = 0;
    database.cutAfter = cut;

    const during = await again();

    // Ou não anotou e avisou da falha, ou anotou e confirmou. Nunca uma confirmação sem gasto.
    if (expenses().length === 0) {
      assert.equal(during, FAILURE_REPLY, `corte ${cut}`);
    } else {
      assert.match(during, SAVED, `corte ${cut}`);
      savedWithoutMark += 1;
    }

    // O banco volta, e a mesma mensagem chega de novo logo em seguida.
    database.cutAfter = null;

    const soon = await again();

    if (expenses().length === 0) {
      // A tentativa anterior ficou marcada como em andamento: a resposta não pode dizer que entrou.
      assert.equal(soon, UNFINISHED, `corte ${cut}`);
      interrupted += 1;
    } else {
      assert.ok(SAVED.test(soon) || soon === DONE, `corte ${cut}: ${soon}`);
    }

    // Vencido o prazo da tentativa interrompida, a mesma mensagem é atendida.
    later(STALE_PROCESSING_MS);

    const afterwards = await again();

    assert.ok(SAVED.test(afterwards) || afterwards === DONE, `corte ${cut}: ${afterwards}`);
    assert.equal(expenses().length, 1, `corte ${cut}: um gasto, nem zero nem dois`);

    // Mais entregas, agora e bem depois, nunca anotam de novo.
    assert.equal(await again(), DONE, `corte ${cut}`);
    later(20 * 60 * 1000);
    assert.equal(await again(), DONE, `corte ${cut}`);
    assert.equal(expenses().length, 1, `corte ${cut}`);
    assert.equal(expenses()[0].value, 30);
  }

  // O teste só vale se passou pelos dois casos difíceis: parar antes de anotar com a reserva presa,
  // e anotar sem conseguir gravar a conclusão.
  assert.ok(interrupted >= 1, 'houve corte com a tentativa presa em andamento');
  assert.ok(savedWithoutMark >= 2, 'houve corte depois de o gasto entrar');
});

test('falha: o banco cai no meio da confirmação de uma divisão; a pergunta continua aberta, a divisão entra uma vez e o amigo é avisado uma vez', async (t) => {
  captureLogs(t);

  const { database, expenses, harness, later, start, take } = setup();
  const deliver = start();
  const charges = () => Object.keys(harness.userValue(ana, 'cobrancasEnviadas') || {});
  const toldCarlos = () => harness.sent.filter(({ phone }) => phone === USERS.carlos.phone).length;

  await deliver(incoming('dividir 90 no pix com Carlos', 'wamid-d1'));
  assert.match(take().join('\n'), /Posso enviar a solicitação\?/, 'a prévia pede confirmação');

  // O "sim" chega, a confirmação é reservada e o banco cai na hora de gravar a divisão.
  database.dieOn = 'update';
  await deliver(incoming('sim', 'wamid-d2'));
  assert.deepEqual(take(), [FAILURE_REPLY]);
  assert.deepEqual(charges(), []);
  assert.equal(toldCarlos(), 0, 'o amigo não é avisado de uma divisão que não foi gravada');

  // O banco volta e a pessoa repete o "sim" (mensagem nova). A primeira confirmação ainda consta
  // como em andamento: a resposta diz isso, e a pergunta não se perde.
  database.down = false;
  await deliver(incoming('sim', 'wamid-d3'));
  assert.deepEqual(take(), [UNFINISHED]);
  assert.deepEqual(charges(), []);

  // Passado o prazo, o "sim" vale. Aqui é a MESMA mensagem entregue de novo pelo provedor: como ela
  // não tinha feito nada, não ficou marcada como atendida.
  later(STALE_PROCESSING_MS);
  await deliver(incoming('sim', 'wamid-d3'));

  const confirmed = take().join('\n');

  assert.doesNotMatch(confirmed, /problema técnico|Recebi isso de novo/);
  assert.equal(charges().length, 1);
  assert.equal(toldCarlos(), 1);
  assert.equal(expenses().filter((expense) => expense.origem === 'divisao').length, 1);

  // Outro "sim" não faz a divisão de novo.
  await deliver(incoming('sim', 'wamid-d5'));
  take();
  assert.equal(charges().length, 1);
  assert.equal(toldCarlos(), 1);
  assert.equal(expenses().filter((expense) => expense.origem === 'divisao').length, 1);
});

test('falha: a mesma entrada recebe de novo a mensagem interrompida; ela não é descartada como repetida e entra quando o prazo vence', async (t) => {
  captureLogs(t);

  const { database, expenses, later, start, take } = setup();
  // Uma entrada só, do começo ao fim: a lista de mensagens recentes dela é a mesma.
  const deliver = start();

  // O banco cai logo depois de a mensagem ser reservada.
  database.dieOn = 'push';
  await deliver(incoming('gastei 30 no mercado', 'wamid-mesma'));
  assert.deepEqual(take(), [FAILURE_REPLY]);

  database.down = false;
  await deliver(incoming('gastei 30 no mercado', 'wamid-mesma'));
  assert.deepEqual(take(), [UNFINISHED], 'a nova entrega é atendida, com a resposta verdadeira');
  assert.deepEqual(expenses(), []);

  later(STALE_PROCESSING_MS);
  await deliver(incoming('gastei 30 no mercado', 'wamid-mesma'));
  assert.match(take().join('\n'), /Anotei: \*mercado\* — R\$ 30,00/);
  assert.equal(expenses().length, 1);

  // Agora sim ela é uma repetição: descartada sem resposta e sem gasto novo.
  await deliver(incoming('gastei 30 no mercado', 'wamid-mesma'));
  assert.deepEqual(take(), []);
  assert.equal(expenses().length, 1);
});

test('falha: só a anotação do gasto ficou presa em andamento; a resposta não diz que foi registrada', async (t) => {
  captureLogs(t);

  const { expenses, harness, later, start, take } = setup();

  // A reserva da mensagem foi liberada, mas a da anotação do gasto ficou (o banco voltou no meio).
  await harness.firebase.ops.set(`grupos/SALVAMONEY/usuarios/${ana.tag}/idempotencia/${hashKey('msg:wamid-presa:gasto')}`, {
    em: harness.clock.now.toISOString(), estado: 'processando', tipo: 'gasto',
  });

  await start()(incoming('gastei 30 no mercado', 'wamid-presa'));
  assert.deepEqual(take(), [UNFINISHED]);
  assert.deepEqual(expenses(), []);

  // Essa entrega não fez nada, então a mensagem não ficou marcada como atendida: passado o prazo,
  // ela entra. (Se ficasse, a próxima entrega ouviria "já foi registrada" sem nada registrado.)
  later(STALE_PROCESSING_MS);
  await start()(incoming('gastei 30 no mercado', 'wamid-presa'));
  assert.match(take().join('\n'), /Anotei: \*mercado\* — R\$ 30,00/);
  assert.equal(expenses().length, 1);

  await start()(incoming('gastei 30 no mercado', 'wamid-presa'));
  assert.deepEqual(take(), [DONE]);
  assert.equal(expenses().length, 1);
});

test('falha: o banco cai no meio de outra confirmação (remover amigo); a pergunta continua aberta e o "sim" vale depois', async (t) => {
  captureLogs(t);

  const { database, harness, start, take } = setup();
  const deliver = start();
  const friendship = () => harness.userValue(ana, `amigos/${USERS.carlos.tag}/estado`);
  const before = friendship();

  await deliver(incoming('remover amigo Carlos', 'wamid-r1'));
  assert.match(take().join('\n'), /Responda SIM/);

  database.dieOn = 'update';
  await deliver(incoming('sim', 'wamid-r2'));
  assert.deepEqual(take(), [FAILURE_REPLY]);
  assert.equal(friendship(), before);

  // O registro da amizade aguenta a repetição sozinho: o novo "sim" termina o que ficou pela metade, sem espera.
  database.down = false;
  await deliver(incoming('sim', 'wamid-r3'));
  assert.match(take().join('\n'), /Amizade com Carlos removida/);
  assert.equal(friendship(), 'removida');
  assert.equal(harness.userValue(USERS.carlos, `amigos/${ana.tag}/estado`), 'removida');

  // E outro "sim" não encontra mais a pergunta.
  await deliver(incoming('sim', 'wamid-r4'));
  assert.doesNotMatch(take().join('\n'), /Amizade com Carlos/);
});
