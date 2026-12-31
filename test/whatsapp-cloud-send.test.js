'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { phoneHash } = require('../src/bot/phone');
const { createCloudClient } = require('../src/channels/whatsapp-cloud');
const { CALL_AGAIN_MS, HOLD_MS, NODE, WINDOW_MS, createWindowTracker } = require('../src/channels/cloud-window');
const { createSafeLog } = require('../src/safe-log');
const { createFakeFirebase } = require('./helpers/fake-firebase');
const { DATABASE_URL, createSchema } = require('./helpers/pg-schema');
const { ANA, CLOUD, HOUR, NOW, captureLogs, createFakeGraph, message, payload, refusal, startCloud } = require('./helpers/fake-meta');

const CLOSED = { id: null, ok: false, reason: 'fora_da_janela' };
const NOT_SENT = { id: null, ok: false };
const NOTICE = {
  buttons: [{ id: 'cobranca:c1:aceitar', title: 'Aceitar' }, { id: 'cobranca:c1:recusar', title: 'Recusar' }],
  text: 'Carlos dividiu uma conta com você: *Restaurante*, sua parte R$ 50,00.',
};
const FULL = `${NOTICE.text}\n\n1. Aceitar\n2. Recusar`;
const timeout = Object.assign(new Error('timeout of 15000ms exceeded'), { code: 'ECONNABORTED' });
const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });

// Só o envio, sem servidor. As esperas entre as tentativas são anotadas, e não esperadas.
function sender({ answer, cloud = {}, clock = { now: NOW }, firebase = null, isTracking = true } = {}) {
  const graph = createFakeGraph({ answer });
  const waits = [];
  const windows = isTracking ? createWindowTracker({ db: firebase ? {} : null, firebaseOps: firebase?.ops, now: () => clock.now }) : null;
  const client = createCloudClient({
    cloud: { ...CLOUD, ...cloud }, http: graph, pause: async (ms) => waits.push(ms), safeLog: createSafeLog(false), windows,
  });

  return { ...client, clock, graph, send: client.sendMessage.tracked, sent: graph.sent, waits, windows };
}

const kinds = (sent) => sent.map(({ type }) => type);

test('API oficial, respostas possíveis: até três viram botões, até dez viram lista, e o que não cabe sai em texto numerado', async (t) => {
  captureLogs(t);

  const { send, sent } = sender({ isTracking: false });
  const option = (index, fields = {}) => ({ id: `cobranca:c${index}:ver`, title: `Conta ${index}`, ...fields });
  const typeOf = async (buttons, { full = FULL, text = NOTICE.text } = {}) => {
    assert.equal((await send(ANA, full, { buttons, text })).ok, true);

    const last = sent().at(-1);

    return last.interactive?.type || (assert.equal(last.text.body, full), last.type);
  };
  const many = (count) => Array.from({ length: count }, (_, index) => option(index));

  assert.equal(await typeOf(many(1)), 'button');
  assert.equal(await typeOf(many(3)), 'button');
  assert.equal(await typeOf(many(4)), 'list');
  assert.equal(await typeOf(many(10)), 'list');
  assert.equal(await typeOf(many(11)), 'text');
  // Um nome comprido demais para um botão ainda cabe em uma linha da lista.
  assert.equal(await typeOf([option(1, { title: 'a'.repeat(20) })]), 'button');
  assert.equal(await typeOf([option(1, { title: 'a'.repeat(21) })]), 'list');
  assert.equal(await typeOf([option(1, { title: 'a'.repeat(25) })]), 'text');
  // A Meta recusaria a mensagem inteira por causa de uma opção repetida, vazia ou com espaço no id.
  for (const wrong of [[option(1), option(1, { title: 'Outra' })], [option(1), option(2, { title: 'Conta 1' })], [option(1, { title: ' ' })], [option(1, { id: '' })],
    [option(1, { id: ' cobranca:c1:ver' })], [option(1, { id: `cobranca:${'c'.repeat(250)}:ver` })]]) {
    assert.equal(await typeOf(wrong), 'text', JSON.stringify(wrong));
  }

  // O limite do texto é menor quando há botões. Na lista, conta a mensagem inteira.
  assert.equal(await typeOf(many(2), { text: 'a'.repeat(1024) }), 'button');
  assert.equal(await typeOf(many(2), { text: 'a'.repeat(1025) }), 'text');
  assert.equal(await typeOf(many(4), { full: 'a'.repeat(1025) }), 'text');
  assert.equal(await typeOf([]), 'text');
});

test('API oficial, botões recusados: o texto vai no lugar só quando o problema é o formato', async (t) => {
  captureLogs(t);

  const refuseChoices = (answer) => (body) => (body.type === 'interactive' ? answer : null);
  const byFormat = sender({ answer: refuseChoices(refusal(131009)), isTracking: false });

  assert.deepEqual(await byFormat.send(ANA, FULL, NOTICE), { id: 'wamid.SAIU1', ok: true });
  assert.deepEqual(kinds(byFormat.sent()), ['interactive', 'text']);
  assert.equal(byFormat.sent()[1].text.body, FULL);

  // Limite de ritmo, falta de resposta e problema da conta: o texto teria o mesmo destino, ou a pessoa receberia dois avisos.
  for (const answer of [refusal(130429, { status: 429 }), refusal(131000, { status: 500 }), timeout, refusal(190, { status: 401 })]) {
    const { send, sent } = sender({ answer: refuseChoices(answer), isTracking: false });

    assert.deepEqual(await send(ANA, FULL, NOTICE), NOT_SENT);
    assert.deepEqual(kinds(sent()), ['interactive']);
  }
});

test('API oficial, resposta que não saiu: só a falha passageira é repetida, no máximo duas vezes e com espera crescente', async (t) => {
  captureLogs(t);

  const reply = async (answers) => {
    const queue = [...answers];
    const it = sender({ answer: () => queue.shift() });

    it.windows.heard(ANA, NOW, 'wamid.CHEGOU1');

    return { ...it, result: await it.send(ANA, 'Anotado ✅', 'wamid.CHEGOU1') };
  };
  const passing = refusal(131016, { status: 503 });

  for (const answer of [passing, refusal(130429, { status: 429 }), refusal(131056), refusal(80007), refusal(999999, { is_transient: true }), refused]) {
    const once = await reply([answer]);

    assert.equal(once.result.ok, true);
    assert.deepEqual([once.sent().length, once.waits], [2, [1000]]);
  }

  const never = await reply([passing, passing, passing, passing]);

  assert.deepEqual(never.result, NOT_SENT);
  assert.deepEqual([never.sent().length, never.waits], [3, [1000, 4000]]);

  // Sem resposta da Meta, a mensagem pode ter saído. Recusa e problema da conta não melhoram em segundos.
  for (const answer of [timeout, refusal(131009), refusal(190, { status: 401 }), refusal(131026), refusal(131048, { status: 429 }), refusal(424242)]) {
    const { result, sent, waits } = await reply([answer]);

    assert.equal(result.ok, false);
    assert.deepEqual([sent().length, waits], [1, []]);
  }

  // Um aviso não insiste aqui: a fila de avisos já tenta de novo mais tarde.
  const notice = sender({ answer: () => passing, isTracking: false });

  assert.deepEqual(await notice.send(ANA, 'Bia informou um pagamento.'), NOT_SENT);
  assert.deepEqual(await notice.send(ANA, FULL, NOTICE), NOT_SENT);
  assert.deepEqual([notice.sent().length, notice.waits], [2, []]);
});

test('API oficial, recusa definitiva: quem mandou fica sabendo que não adianta repetir, e o log diz o que fazer', async (t) => {
  const logs = captureLogs(t);
  const resultOf = async (answer) => await sender({ answer: () => answer, isTracking: false }).send(ANA, 'Bia informou um pagamento.');

  assert.deepEqual(await resultOf(refusal(131026)), { ...NOT_SENT, reason: 'recusada' });
  assert.deepEqual(await resultOf(refusal(131049)), { ...NOT_SENT, reason: 'recusada' });
  assert.deepEqual(await resultOf(refusal(131009)), { ...NOT_SENT, reason: 'recusada' });
  assert.deepEqual(await resultOf(refusal(424242)), { ...NOT_SENT, reason: 'recusada' }, 'um 4xx desconhecido não é repetido');
  // Chave vencida ou conta com pendência: alguém resolve no painel, e a mesma mensagem ainda pode sair.
  assert.deepEqual(await resultOf(refusal(190, { status: 401 })), NOT_SENT);
  assert.deepEqual(await resultOf(refusal(131042)), NOT_SENT);
  assert.deepEqual(await resultOf(refusal(424242, { status: 403 })), NOT_SENT);

  // O número configurado não existe, ou a chave não enxerga ele. Um aviso não pode ser descartado por um erro de quem configurou.
  for (const answer of [refusal(100, { type: 'GraphMethodException' }), refusal(803, { status: 404 }), refusal(33), refusal(424242, { status: 404 })]) {
    assert.deepEqual(await resultOf(answer), NOT_SENT, JSON.stringify(answer));
  }

  assert.deepEqual(await resultOf(refusal(100, { type: 'OAuthException' })), { ...NOT_SENT, reason: 'recusada' }, 'o mesmo 100 é também o de um campo errado');
  assert.deepEqual(await resultOf(refusal(131030)), { ...NOT_SENT, reason: 'recusada' });

  assert.ok(logs.some((line) => /recusou envio: 400 100 \(identificador errado, ou a chave de acesso não tem permissão para ele\)/.test(line)));
  assert.ok(logs.some((line) => /recusou envio: 400 131030 \(o número de teste da Meta só fala com os telefones cadastrados no painel\)/.test(line)));
  assert.ok(logs.some((line) => /recusou envio: 401 190 \(chave de acesso vencida ou inválida\)/.test(line)));
  assert.doesNotMatch(logs.join('\n'), new RegExp([CLOUD.accessToken, ANA, 'um texto da Meta', 'Bia informou'].join('|')));
});

test('API oficial, janela de 24 horas: texto livre só vai para quem escreveu; para os outros nada sai, e o motivo é claro', async (t) => {
  captureLogs(t);

  const { clock, send, sendMessage, sent, windows } = sender();

  // Quem nunca escreveu está fora.
  assert.deepEqual(await send(ANA, FULL, NOTICE), CLOSED);
  assert.equal(await sendMessage(ANA, 'Bia informou um pagamento.'), false);
  assert.deepEqual(sent(), []);

  windows.heard(ANA, NOW, 'wamid.CHEGOU1');
  assert.equal((await send(ANA, FULL, NOTICE)).ok, true);
  // O mesmo número sem o 9 da frente, como em contas antigas do WhatsApp, é a mesma pessoa.
  windows.heard('551188887777', NOW, 'wamid.CHEGOU2');
  assert.equal(await sendMessage('5511988887777', 'Bia informou um pagamento.'), true);
  assert.equal(sent().length, 2);

  // Um pouco antes das 24 horas a janela já conta como fechada.
  clock.now = NOW + WINDOW_MS - 1;
  assert.equal(await sendMessage(ANA, 'oi'), true);
  clock.now = NOW + WINDOW_MS;
  assert.ok(WINDOW_MS < 24 * HOUR);
  assert.deepEqual(await send(ANA, 'oi'), CLOSED);

  // Uma mensagem antiga, entregue com atraso, não reabre nem encurta a janela. Nem a resposta a ela sai.
  windows.heard(ANA, NOW - HOUR, 'wamid.ATRASADA');
  assert.deepEqual(await send(ANA, 'oi', 'wamid.ATRASADA'), CLOSED);
  windows.heard(ANA, clock.now, 'wamid.CHEGOU2');
  windows.heard(ANA, NOW, 'wamid.ATRASADA');
  assert.equal(await sendMessage(ANA, 'oi'), true);
});

test('API oficial, janela: quando a Meta diz que ela fechou, o bot acredita e para de tentar até a pessoa escrever', async (t) => {
  captureLogs(t);

  let isClosed = true;
  const { clock, send, sent, windows } = sender({ answer: () => (isClosed ? refusal(131047) : null) });

  windows.heard(ANA, NOW - HOUR, 'wamid.CHEGOU1');
  assert.deepEqual(await send(ANA, FULL, NOTICE), CLOSED);
  assert.deepEqual(kinds(sent()), ['interactive'], 'o texto teria a mesma resposta');
  assert.deepEqual(await send(ANA, FULL, NOTICE), CLOSED);
  assert.equal(sent().length, 1, 'a segunda nem chega à Meta');

  isClosed = false;
  clock.now += 1000;
  windows.heard(ANA, clock.now, 'wamid.CHEGOU2');
  assert.equal((await send(ANA, FULL, NOTICE)).ok, true);
});

test('API oficial, janela: sobrevive a um reinício, não guarda telefone, grava pouco e se apaga sozinha', async (t) => {
  captureLogs(t);

  const firebase = createFakeFirebase();
  const clock = { now: NOW };
  const saved = () => Object.fromEntries(Object.entries(firebase.getValue(NODE) || {}).filter(([, record]) => record));
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const first = sender({ clock, firebase });

  for (let minute = 0; minute < 59; minute += 1) {
    clock.now = NOW + minute * 60 * 1000;
    first.windows.heard(ANA, clock.now, `wamid.${minute}`);
  }

  await settle();
  assert.equal(firebase.updates.length, 1, 'uma conversa de uma hora é uma gravação');
  assert.deepEqual(saved(), { [phoneHash(ANA)]: { ultimaEm: new Date(NOW).toISOString() } });
  assert.doesNotMatch(JSON.stringify(firebase.data), /1111111/);

  // O servidor reiniciou: vale o que está no banco. Quem não está lá está fora.
  const second = sender({ clock, firebase });

  assert.equal((await second.send(ANA, 'oi')).ok, true);
  assert.deepEqual(await second.send('5511922222222', 'oi'), CLOSED);

  // Outra pessoa escreve dias depois: o registro vencido some.
  clock.now = NOW + 3 * 24 * HOUR;
  second.windows.heard('5511933333333', clock.now, 'wamid.BIA');
  await settle();
  await settle();
  assert.deepEqual(Object.keys(saved()), [phoneHash('5511933333333')]);
  assert.deepEqual(await second.send(ANA, 'oi'), CLOSED);
});

test('API oficial, janela: o banco fora do ar não cala o bot com quem acabou de escrever, e não libera quem ele não conhece', async (t) => {
  captureLogs(t);

  const down = async () => { throw Object.assign(new Error('banco fora do ar'), { code: 'ECONNRESET' }); };
  const firebase = { ops: { get: down, ref: (_, path) => path, update: down } };
  const { send, sent, windows } = sender({ firebase });

  windows.heard(ANA, NOW, 'wamid.CHEGOU1');
  assert.equal((await send(ANA, 'Anotado ✅', 'wamid.CHEGOU1')).ok, true);
  // Sem saber se a janela está aberta, não sai agora; a fila tenta de novo.
  assert.deepEqual(await send('5511922222222', FULL, NOTICE), NOT_SENT);
  assert.equal(sent().length, 1);
});

// O mesmo, nos dois formatos do PostgreSQL de verdade (só com SALVAMONEY_TEST_DATABASE_URL).
for (const layout of ['linha única', 'documentos']) {
  test(`PostgreSQL (${layout}): a janela sobrevive a um reinício e as vencidas somem sem levar as outras`, { skip: !DATABASE_URL }, async (t) => {
    captureLogs(t);

    const { getFirebaseOps } = require('../src/firebase-db');
    const { createMigrator } = require('../src/db/migrator');
    const { init } = require('../src/db/layout');
    const { createPostgresDb } = require('../src/postgres-db');
    const { createPostgresDocsDb } = require('../src/postgres-docs-db');
    const pool = await createSchema(t);

    await createMigrator({ logger: { log() {}, warn() {} }, pool }).up();

    if (layout === 'documentos') {
      await init(pool, { apply: true });
    } else {
      await pool.query('INSERT INTO salvamoney_rtdb VALUES (1, $1::jsonb)', ['{}']);
    }

    const db = layout === 'documentos' ? createPostgresDocsDb(pool) : createPostgresDb(pool);
    const clock = { now: NOW };
    const start = () => createWindowTracker({ db, firebaseOps: getFirebaseOps(), now: () => clock.now });
    const saved = async () => (await db.ref(NODE).once('value')).val() || {};
    const until = async (isDone) => {
      for (let attempt = 0; attempt < 200 && !isDone(await saved()); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      return Object.keys(await saved()).sort();
    };
    const [bia, carlos] = ['5511933333333', '5511922222222'];

    await db.ref('plataforma/janelasWhatsappVizinha/x').set({ fica: true });
    start().heard(ANA, clock.now, 'wamid.1');
    await until((people) => Object.keys(people).length === 1);

    const windows = start();

    assert.deepEqual([await windows.isOpen(ANA), await windows.isOpen(bia)], [true, false]);
    await windows.callOnce(carlos, async () => ({ ok: true }));
    clock.now += 1000;
    await windows.close(ANA);
    assert.deepEqual(await saved(), { [phoneHash(carlos)]: { chamadoEm: new Date(NOW).toISOString() } });

    windows.heard(ANA, clock.now += 1000, 'wamid.2');
    await until((people) => Object.keys(people).length === 2);
    clock.now += 2 * 24 * HOUR;
    start().heard(bia, clock.now, 'wamid.3');

    // A Ana venceu. O Carlos foi chamado há dois dias, e isso ainda vale.
    assert.deepEqual(await until((people) => people[phoneHash(bia)] && !people[phoneHash(ANA)]), [phoneHash(bia), phoneHash(carlos)].sort());
    assert.deepEqual((await db.ref('plataforma/janelasWhatsappVizinha').once('value')).val(), { x: { fica: true } });
    assert.equal(await start().callOnce(carlos, async () => assert.fail('já foi chamado')), null);
  });
}

const TEMPLATES = JSON.stringify({
  cobranca: { botoes: ['aceitar', 'recusar'], idioma: 'pt_BR', nome: 'nova_conta_dividida', variaveis: ['quem', 'valor', 'conta'] },
  convite: { idioma: 'pt_BR', nome: 'novo_convite' },
  relatorio: { idioma: 'pt_BR', nome: 'fechamento_da_semana' },
});

test('API oficial, modelo completo: fora da janela o aviso sai pelo modelo aprovado, e o botão dele responde ao mesmo aviso', async (t) => {
  captureLogs(t);

  const { send, sent, windows } = sender({ cloud: { templates: TEMPLATES } });
  const params = { conta: 'Restaurante\n  de sábado', quem: 'Carlos', valor: 'R$ 50,00' };

  assert.deepEqual(await send(ANA, FULL, { ...NOTICE, params }), { id: 'wamid.SAIU1', ok: true });
  assert.deepEqual(sent(), [{
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    template: {
      components: [
        { parameters: [{ text: 'Carlos', type: 'text' }, { text: 'R$ 50,00', type: 'text' }, { text: 'Restaurante de sábado', type: 'text' }], type: 'body' },
        { index: '0', parameters: [{ payload: 'cobranca:c1:aceitar', type: 'payload' }], sub_type: 'quick_reply', type: 'button' },
        { index: '1', parameters: [{ payload: 'cobranca:c1:recusar', type: 'payload' }], sub_type: 'quick_reply', type: 'button' },
      ],
      language: { code: 'pt_BR', policy: 'deterministic' },
      name: 'nova_conta_dividida',
    },
    to: ANA,
    type: 'template',
  }]);

  // Um nome de conta enorme é encurtado, e dá para ver que foi.
  await send(ANA, FULL, { ...NOTICE, params: { ...params, conta: 'a'.repeat(80) } });
  assert.equal(sent().pop().template.components[0].parameters[2].text, `${'a'.repeat(59)}…`);

  // Falta um dado, falta uma das respostas, ou o assunto não tem modelo: nada sai pela metade.
  assert.deepEqual(await send(ANA, FULL, NOTICE), CLOSED);
  assert.deepEqual(await send(ANA, FULL, { ...NOTICE, params: { ...params, valor: ' ' } }), CLOSED);
  assert.deepEqual(await send(ANA, FULL, { ...NOTICE, buttons: NOTICE.buttons.slice(1), params }), CLOSED);
  assert.deepEqual(await send(ANA, FULL, { ...NOTICE, buttons: [{ id: 'contestacao:c1:aceitar', title: 'Aceitar' }], params }), CLOSED);
  assert.deepEqual(await send(ANA, 'Bia informou um pagamento.'), CLOSED);
  // Uma resposta comum nunca vira modelo.
  assert.deepEqual(await send(ANA, 'Anotado ✅', 'wamid.CHEGOU1'), CLOSED);
  assert.equal(sent().length, 2);

  // Dentro da janela, o aviso inteiro sai como texto livre.
  windows.heard(ANA, NOW, 'wamid.CHEGOU1');
  await send(ANA, FULL, { ...NOTICE, params });
  assert.equal(sent().at(-1).type, 'interactive');
});

test('API oficial, modelo que só chama: a pessoa é chamada uma vez, e o aviso continua esperando ela escrever', async (t) => {
  captureLogs(t);

  const firebase = createFakeFirebase();
  const clock = { now: NOW };
  const start = (answer) => sender({ answer, clock, cloud: { templates: TEMPLATES }, firebase });
  const invite = { buttons: [{ id: 'amizade:222222:aceitar', title: 'Aceitar' }], text: 'Carlos quer adicionar você.' };
  const it = start();

  // O modelo não diz quem convidou, então ele não vale como o convite: um "sim" não pode aceitar o que não foi mostrado.
  // Dois convites no mesmo instante são um chamado só.
  assert.deepEqual(await Promise.all([it.send(ANA, 'x', invite), it.send(ANA, 'x', invite)]), [CLOSED, CLOSED]);
  assert.deepEqual(it.sent().map(({ template }) => template), [{ language: { code: 'pt_BR', policy: 'deterministic' }, name: 'novo_convite' }]);

  // Outro convite, agora ou depois de um reinício, não chama de novo.
  assert.deepEqual(await it.send(ANA, 'x', invite), CLOSED);
  assert.equal(it.sent().length, 1);

  const again = start();

  assert.deepEqual(await again.send(ANA, 'x', invite), CLOSED);
  assert.deepEqual(again.sent(), []);

  // A pessoa escreveu: o aviso sai inteiro, e um dia depois ela pode ser chamada outra vez.
  again.windows.heard(ANA, clock.now += 1000, 'wamid.CHEGOU1');
  assert.equal((await again.send(ANA, 'x', invite)).ok, true);
  assert.equal(again.sent().at(-1).type, 'interactive');
  clock.now += 25 * HOUR;
  await again.send(ANA, 'x', invite);
  assert.equal(again.sent().at(-1).type, 'template');

  // Quem nunca responde recebe no máximo um por semana.
  clock.now += CALL_AGAIN_MS - 1;
  await again.send(ANA, 'x', invite);
  assert.equal(again.sent().length, 2);
  clock.now += 1;
  await again.send(ANA, 'x', invite);
  assert.equal(again.sent().length, 3);
});

test('API oficial, modelo que não saiu: a falha passageira fica para mais tarde, e a recusa espera a pessoa escrever', async (t) => {
  captureLogs(t);

  const params = { conta: 'Restaurante', quem: 'Carlos', valor: 'R$ 50,00' };
  const invite = { buttons: [{ id: 'amizade:222222:aceitar', title: 'Aceitar' }], text: 'Carlos quer adicionar você.' };
  let answer = null;
  const { send, sent } = sender({ answer: () => answer, cloud: { templates: TEMPLATES } });

  // Serviço fora do ar, ou pagamento pendente na conta: isso se resolve, e a pessoa não tem nada com o problema.
  for (answer of [refusal(131016, { status: 503 }), refusal(131042)]) {
    assert.deepEqual(await send(ANA, FULL, { ...NOTICE, params }), NOT_SENT);
    assert.deepEqual(await send(ANA, 'x', invite), NOT_SENT);
  }

  // O chamado que não saiu não conta: o próximo aviso tenta de novo.
  answer = null;
  assert.deepEqual(await send(ANA, 'x', invite), CLOSED);
  assert.equal(sent().filter(({ template }) => template.name === 'novo_convite').length, 3);

  // Modelo pausado, ou pessoa que não pode receber propaganda agora: o aviso em si ainda pode sair na conversa.
  for (const code of [132015, 131049]) {
    answer = refusal(code);
    assert.deepEqual(await send(ANA, FULL, { ...NOTICE, params }), CLOSED);
  }
});

test('API oficial, modelo recusado ou sem resposta da Meta: a mesma pessoa fica um tempo sem receber outro', async (t) => {
  captureLogs(t);

  const BIA = '5511888888888';
  const notice = { ...NOTICE, params: { conta: 'Restaurante', quem: 'Carlos', valor: 'R$ 50,00' } };
  const invite = { buttons: [{ id: 'amizade:222222:aceitar', title: 'Aceitar' }], text: 'Carlos quer adicionar você.' };

  // Quem não quer receber é deixado em paz por uma semana. Sem resposta da Meta, o modelo pode ter saído, e outro seria cobrado.
  for (const [answer, wait] of [[refusal(131050), CALL_AGAIN_MS], [refusal(132015), HOLD_MS], [timeout, HOLD_MS]]) {
    for (const [message, other] of [[notice, invite], [invite, notice]]) {
      const { clock, send, sent, windows } = sender({ answer: () => answer, clock: { now: NOW }, cloud: { templates: TEMPLATES } });

      assert.deepEqual(await send(ANA, 'x', message), CLOSED);
      // A limpeza de quem saiu da janela não pode apagar esta espera.
      windows.heard(BIA, NOW - 25 * HOUR, 'wamid.ONTEM');
      clock.now += wait - 1;
      assert.deepEqual(await send(ANA, 'x', message), CLOSED);
      assert.deepEqual(await send(ANA, 'x', other), CLOSED);
      assert.equal(sent().length, 1);

      // Vale só para esta pessoa.
      await send(BIA, 'x', notice);
      assert.equal(sent().length, 2);
      clock.now += 1;
      await send(ANA, 'x', message);
      assert.equal(sent().length, 3);

      // Se ela escreve antes, a conversa segue sem modelo.
      windows.heard(ANA, clock.now, 'wamid.CHEGOU1');
      await send(ANA, FULL, NOTICE);
      assert.equal(sent().find(({ to, type }) => to === ANA && type === 'interactive').to, ANA);
    }
  }
});

test('API oficial, relatório da semana: o modelo avisa que ele está pronto, e isso conta como enviado', async (t) => {
  captureLogs(t);

  const { send, sendMessage, sent, windows } = sender({ cloud: { templates: TEMPLATES } });

  assert.equal(await sendMessage(ANA, '📊 Seu fechamento da semana…', { kind: 'relatorio' }), true);
  assert.equal(sent()[0].template.name, 'fechamento_da_semana');
  windows.heard(ANA, NOW, 'wamid.CHEGOU1');
  await send(ANA, '📊 Seu fechamento da semana…', { kind: 'relatorio' });
  assert.equal(sent()[1].text.body, '📊 Seu fechamento da semana…');
  assert.deepEqual(await sender().send(ANA, '📊 Seu fechamento da semana…', { kind: 'relatorio' }), CLOSED, 'sem modelo, nada sai');
});

test('API oficial, duas mensagens seguidas: a resposta à primeira cita a primeira; em uma conversa normal, não cita nada', async (t) => {
  captureLogs(t);

  const { graph, post } = await startCloud(t, { bot: (_, text) => `sobre ${text}` });

  await post(payload({ messages: [
    message({ id: 'wamid.A', text: { body: 'uber 25' }, timestamp: String(NOW / 1000 - 3) }),
    message({ id: 'wamid.B', text: { body: 'resumo' }, timestamp: String(NOW / 1000 - 2) }),
  ] }));

  assert.deepEqual(graph.sent().map(({ context, text }) => [text.body, context]), [['sobre uber 25', { message_id: 'wamid.A' }], ['sobre resumo', undefined]]);
});
