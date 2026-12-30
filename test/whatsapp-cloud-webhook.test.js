'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeliveryLog } = require('../src/channels/cloud-deliveries');
const { USERS, createHarness } = require('./helpers/assistant-harness');
const { createFakeFirebase } = require('./helpers/fake-firebase');
const { ANA, CLOUD, HOUR, NOW, captureLogs, message, payload, refusal, signature, startCloud, status } = require('./helpers/fake-meta');

const { ana, carlos } = USERS;
const NOTICE = { buttons: [{ id: 'cobranca:c1:aceitar', title: 'Aceitar' }], text: 'Carlos dividiu uma conta com você.' };
const FULL = `${NOTICE.text}\n\n1. Aceitar`;

test('API oficial, entrega: cada notícia chega uma vez, em ordem, e a falha diz de que aviso era', async (t) => {
  const logs = captureLogs(t);
  const heard = [];
  const { channel, graph, post } = await startCloud(t, { onStatus: (news) => heard.push(news) });

  await post(payload({ messages: [message()] }));
  assert.deepEqual(await channel.sendMessage.tracked(ANA, FULL, NOTICE), { id: 'wamid.SAIU2', ok: true });

  const news = (fields) => payload({ statuses: [status({ id: 'wamid.SAIU2', ...fields })] });

  await post(news({ status: 'sent' }));
  await post(news({ status: 'sent' }));
  await post(news({ errors: [{ code: 131026, title: 'Message undeliverable' }], status: 'failed' }));
  await post(news({ errors: [{ code: 131026 }], status: 'failed' }));

  const base = { errorCode: null, id: 'wamid.SAIU2', phone: ANA, subject: 'cobranca:c1' };

  assert.deepEqual(heard.splice(0), [{ ...base, status: 'sent' }, { ...base, errorCode: 131026, reason: 'recusada', status: 'failed' }]);
  assert.equal(graph.sent().length, 2, 'uma falha não é reenviada sozinha');
  assert.ok(logs.some((line) => /não entregou uma mensagem: 131026 \(não dá para entregar a este número\) cobranca$/.test(line)));

  // Várias no mesmo pedido, uma delas de uma mensagem que o bot não lembra (saiu antes de um reinício).
  await post(payload({ statuses: [status({ id: 'wamid.SAIU1', status: 'read' }), status({ id: 'wamid.SAIU1', status: 'delivered' }), status({ id: 'wamid.ANTES', status: 'delivered' })] }));
  assert.deepEqual(heard.map(({ id, status: name, subject }) => [id, name, subject]), [['wamid.SAIU1', 'read', null], ['wamid.ANTES', 'delivered', null]]);
  assert.doesNotMatch(logs.join('\n'), new RegExp(`${ANA}|dividiu uma conta`));
});

test('API oficial, entrega: o registro é pequeno, não anda para trás e ignora o que não conhece', () => {
  const log = createDeliveryLog({ max: 2 });
  const names = (id, ...statuses) => statuses.map((name) => log.heard({ id, status: name })?.status || null);

  log.sent('a', 'cobranca:c1');
  assert.deepEqual(names('a', 'delivered', 'sent', 'delivered', 'read', 'delivered'), ['delivered', null, null, 'read', null]);
  // Quem usa dois aparelhos pode receber em um só: a falha do outro não apaga a entrega, e a entrega corrige a falha.
  assert.deepEqual(names('b', 'delivered', 'failed'), ['delivered', null]);
  assert.deepEqual(names('c', 'failed', 'delivered'), ['failed', 'delivered']);
  assert.deepEqual(names('d', 'played', 'constructor', undefined), [null, null, null]);
  [undefined, {}, { id: '', status: 'sent' }, { id: 7, status: 'sent' }].forEach((status) => assert.equal(log.heard(status), null));

  // Só as duas últimas ficam: a primeira é notícia de novo, agora sem o assunto.
  assert.deepEqual(log.heard({ id: 'a', status: 'sent' }), { errorCode: null, id: 'a', status: 'sent', subject: null });
  assert.deepEqual(log.heard({ errors: 'x', id: 'e', status: 'failed' }), { errorCode: null, id: 'e', status: 'failed', subject: null });
});

test('API oficial, entrega: a falha por janela fechada fecha a janela, menos para quem escreveu depois dela', async (t) => {
  captureLogs(t);

  const heard = [];
  const { channel, clock, graph, post } = await startCloud(t, { onStatus: (news) => heard.push(news) });
  const failed = (id, at) => payload({ statuses: [status({ errors: [{ code: 131047 }], id, status: 'failed' }, at)] });

  await post(payload({ messages: [message({}, NOW - HOUR)] }));
  // Notícia de uma mensagem de ontem: a pessoa já escreveu de novo.
  await post(failed('wamid.ONTEM', NOW - 2 * HOUR));
  assert.equal((await channel.sendMessage.tracked(ANA, FULL, NOTICE)).ok, true);

  await post(failed('wamid.AGORA', NOW));
  assert.deepEqual(await channel.sendMessage.tracked(ANA, FULL, NOTICE), { id: null, ok: false, reason: 'fora_da_janela' });
  assert.deepEqual(heard.map(({ id, reason }) => [id, reason]), [['wamid.ONTEM', 'fora_da_janela'], ['wamid.AGORA', 'fora_da_janela']]);

  clock.now += 60 * 1000;
  await post(payload({ messages: [message({ id: 'wamid.CHEGOU2' }, clock.now)] }));
  assert.equal(graph.sent().at(-1).text.body, 'Anotado ✅');
});

test('API oficial, entrega: quando a Meta avisa depois que a pessoa não pode receber, os modelos param e a conversa continua', async (t) => {
  captureLogs(t);

  const templates = JSON.stringify({ convite: { botoes: ['aceitar'], idioma: 'pt_BR', nome: 'novo_convite', variaveis: ['quem'] } });
  const { channel, graph, post } = await startCloud(t, { cloud: { templates } });
  const invite = async () => await channel.sendMessage.tracked(ANA, 'x', { buttons: [{ id: 'amizade:222222:aceitar', title: 'Aceitar' }], params: { quem: 'Carlos' }, text: 'x' });

  // A Meta aceita o modelo, e só depois avisa que ele não chegou.
  assert.deepEqual(await invite(), { id: 'wamid.SAIU1', ok: true });
  await post(payload({ statuses: [status({ errors: [{ code: 131049 }], id: 'wamid.SAIU1', status: 'failed' })] }));
  assert.deepEqual(await invite(), { id: null, ok: false, reason: 'fora_da_janela' });
  assert.equal(graph.sent().length, 1);

  await post(payload({ messages: [message()] }));
  assert.equal(graph.sent().at(-1).text.body, 'Anotado ✅');
  assert.equal((await invite()).ok, true);
});

test('API oficial, janela: reação, mensagem de sistema e tipo desconhecido não abrem a janela; figurinha e localização abrem', async (t) => {
  captureLogs(t);

  const opens = async (fields) => {
    const { channel, post, received } = await startCloud(t);

    await post(payload({ messages: [message({ text: undefined, ...fields })] }));
    assert.deepEqual(received, [], 'o bot não responde a nenhum deles');

    return (await channel.sendMessage.tracked(ANA, FULL, NOTICE)).ok;
  };

  for (const fields of [{ reaction: { emoji: '👍', message_id: 'x' }, type: 'reaction' }, { system: { type: 'user_changed_number', wa_id: ANA }, type: 'system' },
    { errors: [{ code: 131051 }], type: 'unsupported' }, { type: 'algo_novo' }]) {
    assert.equal(await opens(fields), false, fields.type);
  }

  for (const fields of [{ sticker: { id: 's1' }, type: 'sticker' }, { location: { latitude: 1, longitude: 2 }, type: 'location' }, { type: 'video', video: { id: 'v1' } }]) {
    assert.equal(await opens(fields), true, fields.type);
  }
});

test('API oficial, pedidos estranhos: com assinatura válida são confirmados, e um item com defeito não leva os outros', async (t) => {
  captureLogs(t);

  const { post, received } = await startCloud(t, {
    bot: (_, text) => {
      if (text === 'quebra') {
        throw new Error('erro no meio');
      }

      return 'ok';
    },
    onStatus: ({ id }) => {
      if (id === 'wamid.QUEBRA') {
        throw new Error('erro no meio');
      }
    },
  });
  const strange = [null, [], 'texto', 7, {}, { entry: null, object: 'whatsapp_business_account' }, { entry: [null, 7, { changes: 'x' }, { changes: [null, {}, { field: 'messages' }, { field: 'messages', value: 'x' }] }], object: 'whatsapp_business_account' },
    payload({ messages: 'x', statuses: 'x' }), payload({ messages: [null, 7, 'x', [], {}], statuses: [null, {}, { id: 'x' }, { id: 'x', status: 'failed' }] }), payload({ errors: [{ code: 130429 }, null], messages: null }),
    payload({ messages: [message({ text: null }), message({ id: 'wamid.X1', type: 'interactive' }), message({ id: 'wamid.X2', type: 'audio' }), message({ context: 'x', id: 'wamid.X3', type: 'button' }),
      message({ contacts: [null, { phones: 'x' }], id: 'wamid.X4', type: 'contacts' }), message({ document: null, id: 'wamid.X5', type: 'document' }), message({ id: 'wamid.X6', type: {} })] })];

  for (const body of strange) {
    assert.equal((await post(body)).status, body === null || typeof body !== 'object' ? 400 : 200, JSON.stringify(body));
  }

  assert.deepEqual(received, []);

  await post(payload({
    messages: [message({ id: 'wamid.1', text: { body: 'quebra' } }), message({ id: 'wamid.2', text: { body: 'uber 25' } }), message({ id: 'wamid.3', text: { body: 'resumo' } })],
    statuses: [status({ id: 'wamid.QUEBRA' }), status()],
  }));
  assert.deepEqual(received.map(({ text }) => text), ['quebra', 'uber 25', 'resumo']);
});

test('API oficial, quem não pode ser atendido: grupo, mensagem sem telefone e mensagem sem id são ignorados sem abrir janela', async (t) => {
  const logs = captureLogs(t);
  const { channel, post, received } = await startCloud(t);

  await post(payload({ messages: [
    message({ group_id: 'grupo-1', id: 'wamid.G' }), message({ from: undefined, from_user_id: 'BR.123456', id: 'wamid.U' }), message({ id: undefined }), message({ id: 'wamid.VELHA' }, NOW - 8 * 24 * HOUR),
  ] }));

  assert.deepEqual(received, []);
  assert.equal(await channel.sendMessage(ANA, 'oi'), false);
  assert.deepEqual(logs.filter((line) => /Mensagem ignorada/.test(line)).map((line) => line.replace(/^.*ignorada: /, '')), ['de grupo.', 'sem o telefone de quem mandou.', 'sem identificação.', 'antiga.']);
});

test('API oficial, corpo do pedido: limite próprio, e nada do que veio sem assinatura conferida volta na resposta ou vai para o log', async (t) => {
  const logs = captureLogs(t);
  const { post, received } = await startCloud(t);
  const raw = '{"segredo": "texto de alguém", ';
  const broken = await post(null, { raw });

  assert.equal(broken.status, 400);
  assert.doesNotMatch(broken.body + logs.join('\n'), /texto de alguém|SyntaxError|node_modules/);

  const big = await post(payload({ messages: [message({ text: { body: 'a'.repeat(5 * 1024 * 1024) } })] }));

  assert.equal(big.status, 413);
  assert.ok(big.body.length < 100);
  // Três megabytes é o maior pedido que a Meta diz que manda.
  assert.equal((await post(payload({ enchimento: 'a'.repeat(3 * 1024 * 1024) }))).status, 200);
  // Sem o tipo certo, o corpo não é lido e a assinatura não tem o que conferir.
  assert.equal((await post(payload({ messages: [message()] }), { headers: { 'Content-Type': 'text/plain' } })).status, 401);
  assert.deepEqual(received, []);

  // Endereço cadastrado com uma barra a mais, ou em maiúsculas.
  assert.equal((await post(payload({ messages: [message()] }), { path: '/' })).status, 200);
  assert.equal(received.length, 1);
});

test('API oficial, assinatura: cobre os bytes recebidos, e não o conteúdo reescrito', async (t) => {
  captureLogs(t);

  const { post, received } = await startCloud(t);
  // Espaços, escapes e ordem dos campos diferentes dos que o JSON.stringify faria.
  const raw = JSON.stringify(payload({ messages: [message({ text: { body: 'pão 5' } })] }), null, 2).replace('pão', 'p\\u00e3o');

  assert.equal((await post(null, { raw })).status, 200);
  assert.equal(received[0].text, 'pão 5');
  assert.equal((await post(null, { raw: raw.replace('5', '6'), signed: signature(raw) })).status, 401);
  assert.equal((await post(null, { raw, signed: signature(raw, `${CLOUD.appSecret}x`) })).status, 401);
  assert.equal(received.length, 1);
});

test('API oficial, entrega repetida: o log não mostra o telefone que a Meta escreve dentro do id da mensagem', async (t) => {
  const logs = captureLogs(t);
  const { graph, post } = await startCloud(t);
  // Como nos exemplos da documentação da Meta: o telefone, em base64, e depois o código da mensagem.
  const id = `wamid.${Buffer.from(`\x1c\x18\x0d${ANA}\x15\x02\x00\x12\x18\x1497C0F84E5A5B5D069912\x00`, 'latin1').toString('base64')}`;

  await post(payload({ messages: [message({ id })] }));
  await post(payload({ messages: [message({ id })] }));
  assert.equal(graph.sent().length, 1);

  const line = logs.find((text) => /Mensagem duplicada ignorada/.test(text));

  assert.match(line, /ignorada: …\S{12}$/);
  assert.ok(logs.every((text) => !text.includes(id.slice(6, 24)) && !text.includes(ANA)));
});

test('API oficial, arquivos: a entrega repetida não baixa de novo, e o que não abriu é avisado uma vez só', async (t) => {
  captureLogs(t);

  const media = { A1: { bytes: Buffer.from('áudio'), mime: 'audio/ogg' }, O1: { bytes: Buffer.from('OFXHEADER:100'), mime: 'application/octet-stream' } };
  const { graph, post, received } = await startCloud(t, { media });
  const audio = payload({ messages: [message({ audio: { id: 'A1' }, id: 'wamid.AUDIO', text: undefined, type: 'audio' })] });
  const downloads = () => graph.requests.filter(({ method }) => method === 'GET').length;

  await post(audio);
  await post(audio);
  assert.equal(received.length, 1);
  assert.equal(downloads(), 2, 'o endereço e o arquivo, uma vez');

  await post(payload({ messages: [message({ document: { filename: 'extrato.OFX', id: 'O1' }, id: 'wamid.OFX', text: undefined, type: 'document' })] }));
  assert.deepEqual([received[1].mediaInfo.type, received[1].mediaInfo.mimeType, Buffer.from(received[1].mediaInfo.base64, 'base64').toString()], ['statement-ofx', 'application/x-ofx', 'OFXHEADER:100']);

  // A legenda não é atendida sem a foto: "50" sozinho seria outro pedido.
  const lost = payload({ messages: [message({ id: 'wamid.SUMIU', image: { caption: 'mercado 50', id: 'SUMIU' }, text: undefined, type: 'image' })] });

  await post(lost);
  await post(lost);
  assert.equal(received.length, 2);
  assert.deepEqual(graph.sent().slice(2).map(({ text }) => text.body), ['Não consegui abrir o arquivo que você mandou. Tente de novo ou escreva em texto.']);
});

test('API oficial, marcar como lida: desligado por padrão; ligado, não atrapalha a resposta mesmo quando falha', async (t) => {
  captureLogs(t);

  const reads = ({ requests }) => requests.filter(({ body }) => body?.status === 'read').map(({ body }) => body);
  const off = await startCloud(t);

  await off.post(payload({ messages: [message()] }));
  assert.deepEqual(reads(off.graph), []);

  const on = await startCloud(t, { answer: (body) => (body.status === 'read' ? new Error('sem conexão') : null), cloud: { markRead: true } });

  await on.post(payload({ messages: [message()] }));
  assert.deepEqual(reads(on.graph), [{ message_id: 'wamid.CHEGOU1', messaging_product: 'whatsapp', status: 'read' }]);
  assert.deepEqual(on.graph.sent().map(({ text }) => text.body), ['Anotado ✅']);
});

test('API oficial, problema na conta: o log diz o código e o que é, sem o texto da Meta', async (t) => {
  const logs = captureLogs(t);
  const { post } = await startCloud(t);

  await post(payload({ errors: [{ code: 131031, message: 'um texto da Meta' }] }));
  assert.ok(logs.some((line) => /problema na conta: 131031 \(conta bloqueada pela Meta\)/.test(line)));
  assert.doesNotMatch(logs.join('\n'), /um texto da Meta/);
});

// O bot inteiro atrás da API oficial. Cada `connect` é um servidor que acabou de subir sobre o mesmo banco.
function wholeBot(t, options = {}) {
  let channel = null;
  const harness = createHarness({ sendResult: (phone, text, extra) => channel.sendMessage.tracked(phone, text, extra) });
  const clock = { get now() { return harness.clock.now.getTime(); } };
  const connect = async () => {
    const started = await startCloud(t, { bot: (...args) => harness.service.processarMensagem(...args), clock, firebaseOps: harness.firebase.ops, ...options });

    channel = started.channel;

    return started;
  };
  const from = (user, fields) => payload({ messages: [message({ from: user.phone, ...fields }, clock.now)] });

  return { connect, from, harness };
}

test('API oficial, depois de um reinício: a mensagem que a Meta entrega de novo não anota o gasto duas vezes', async (t) => {
  captureLogs(t);

  const { connect, from, harness } = wholeBot(t);
  const expenses = () => Object.values(harness.userValue(ana, 'gastos') || {}).flatMap((month) => Object.values(month)).length;
  const delivery = from(ana, { id: 'wamid.MERCADO', text: { body: 'gastei 30 no mercado' } });
  const first = await connect();

  await first.post(delivery);
  await first.post(delivery);
  assert.equal(expenses(), 1);
  assert.equal(first.graph.sent().length, 1);

  harness.restart();

  const second = await connect();

  await second.post(delivery);
  assert.equal(expenses(), 1);
  assert.match(second.graph.sent()[0].text.body, /já foi registrada antes/);
});

test('API oficial, conversa completa: a cobrança chega com botões, o toque aceita aquela conta, e a citação também acha o aviso', async (t) => {
  captureLogs(t);

  const { connect, from, harness } = wholeBot(t);
  const { graph, post } = await connect();
  const charges = () => Object.values(harness.userValue(carlos, 'cobrancasRecebidas') || {}).map(({ descricao, estado }) => [descricao, estado]);
  const lastTo = (user) => graph.sent().filter(({ to }) => to === user.phone).at(-1);
  let count = 0;
  const say = async (user, fields) => await post(from(user, { id: `wamid.C${count += 1}`, ...(typeof fields === 'string' ? { text: { body: fields } } : fields) }));

  // O Carlos precisa ter escrito ao bot para receber um aviso em texto livre.
  await say(carlos, 'oi');
  await say(ana, 'dividir 150 do almoço no pix com Carlos');
  await say(ana, 'sim');

  const { interactive } = lastTo(carlos);
  const [accept] = interactive.action.buttons;

  assert.equal(interactive.type, 'button');
  assert.match(interactive.body.text, /Almoço/);
  assert.match(accept.reply.id, /^cobranca:[^:]+:aceitar$/);

  await say(carlos, { interactive: { button_reply: accept.reply, type: 'button_reply' }, text: undefined, type: 'interactive' });
  assert.deepEqual(charges(), [['Almoço', 'aceita']]);

  // A segunda conta é recusada por escrito, citando o aviso dela.
  await say(ana, 'dividir 40 do uber no pix com Carlos');
  await say(ana, 'sim');

  await say(carlos, { context: { id: `wamid.SAIU${graph.sent().indexOf(lastTo(carlos)) + 1}` }, text: { body: 'recuso' } });
  assert.deepEqual(Object.fromEntries(charges()), { Almoço: 'aceita', Uber: 'recusada' });
});

test('API oficial, conversa completa: fora das 24 horas a cobrança espera, e chega com botões depois que a pessoa escreve', async (t) => {
  captureLogs(t);

  const { connect, from, harness } = wholeBot(t);
  const { graph, post } = await connect();
  const waiting = () => Object.values(harness.firebase.getValue('avisosPendentes') || {}).filter(Boolean).length;

  await post(from(ana, { id: 'wamid.D1', text: { body: 'dividir 150 do almoço no pix com Carlos' } }));
  await post(from(ana, { id: 'wamid.D2', text: { body: 'sim' } }));

  assert.deepEqual(graph.sent().filter(({ to }) => to === carlos.phone), []);
  assert.equal(Object.keys(harness.userValue(carlos, 'cobrancasRecebidas')).length, 1);
  assert.match(graph.sent().at(-1).text.body, /Almoço|almoço/);
  // O aviso continua na fila, e a janela não guarda o telefone de ninguém.
  assert.equal(waiting(), 1);
  assert.doesNotMatch(JSON.stringify(harness.firebase.getValue('plataforma/janelasWhatsapp')), /\d{10}/);

  // Dois dias depois, o Carlos escreve: primeiro a resposta a ele, e em seguida o aviso.
  harness.clock.now = new Date(harness.clock.now.getTime() + 48 * HOUR);
  await post(from(carlos, { id: 'wamid.D3', text: { body: 'gastei 12 no café' } }));
  await harness.service.platform.outbox.flush();

  const toCarlos = graph.sent().filter(({ to }) => to === carlos.phone);

  assert.deepEqual(toCarlos.map(({ type }) => type), ['text', 'interactive']);
  assert.match(toCarlos[1].interactive.body.text, /Almoço/);
  assert.equal(waiting(), 0);
});

test('API oficial, conversa completa: com um modelo aprovado, o aviso sai fora das 24 horas e o botão dele aceita aquela conta', async (t) => {
  captureLogs(t);

  const templates = JSON.stringify({ cobranca: { botoes: ['aceitar', 'recusar'], idioma: 'pt_BR', nome: 'nova_conta_dividida', variaveis: ['quem', 'conta', 'valor'] } });
  const { connect, from, harness } = wholeBot(t, { cloud: { templates } });
  const { graph, post } = await connect();

  await post(from(ana, { id: 'wamid.E1', text: { body: 'dividir 150 do almoço no pix com Carlos' } }));
  await post(from(ana, { id: 'wamid.E2', text: { body: 'sim' } }));

  const { template, type } = graph.sent().find(({ to }) => to === carlos.phone);
  const [body, accept] = template.components;

  assert.equal(type, 'template');
  assert.deepEqual(body.parameters.map(({ text }) => text), ['Ana', 'Almoço', 'R$ 75,00']);
  assert.deepEqual(Object.values(harness.firebase.getValue('avisosPendentes') || {}).filter(Boolean), []);

  // O toque no botão do modelo chega em outro formato, com o mesmo id.
  await post(from(carlos, { button: { payload: accept.parameters[0].payload, text: 'Aceitar' }, id: 'wamid.E3', text: undefined, type: 'button' }));
  assert.deepEqual(Object.values(harness.userValue(carlos, 'cobrancasRecebidas')).map(({ estado }) => estado), ['aceita']);
});

test('API oficial, mensagens recusadas em um pedido com muitas pessoas não atrasam as outras', async (t) => {
  captureLogs(t);

  const { graph, post, received } = await startCloud(t, { answer: (body) => (body.to === ANA ? refusal(131026) : null), firebaseOps: createFakeFirebase().ops });

  await post(payload({ messages: [message(), message({ from: carlos.phone, id: 'wamid.CARLOS' })] }));
  assert.equal(received.length, 2);
  assert.deepEqual(graph.sent().map(({ to }) => to), [ANA, carlos.phone]);
});
