'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { writeFileSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { NAMES } = require('../src/platform/changes');
const { AGENT_FEATURES, consented, createAgentHarness, say } = require('./helpers/agent-harness');
const { openPanels, withApi } = require('./helpers/api-harness');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');
const { loadContract } = require('./helpers/contract');

// A mesma conta em dois lugares: o que acontece no WhatsApp chega ao painel que está aberto, e o contrário.
const { ana, bia, carlos } = USERS;
const guide = loadContract();
const areasOf = ({ events }) => events.map(({ area }) => area).sort();
const has = (news, ...areas) => assert.deepEqual(areas.filter((area) => !areasOf(news).includes(area)), [], `faltou no aviso: ${JSON.stringify(news.events)}`);

// Os painéis abertos, cada um com um jeito curto de perguntar o que mudou desde a última vez.
const world = (work, options = {}) => withApi(async (api) => {
  const panels = await openPanels(api, options.users || { ana, bia, carlos });

  for (const panel of Object.values(panels)) {
    let { cursor } = await panel.get('/sync');

    panel.news = async (wait = 0) => {
      const news = await panel.get(`/sync?cursor=${cursor}${wait ? `&wait=${wait}` : ''}`);

      cursor = news.cursor;

      return news;
    };
    panel.cursor = () => cursor;
  }

  await work({ ...api, ...panels });
}, options);

// Com o assistente ligado, a conversa fica guardada. O modelo é um roteiro.
const talking = (work, { script = [], tags = [ana.tag, carlos.tag], ...options } = {}) => world(work, {
  create: createAgentHarness, features: AGENT_FEATURES, harness: { script, seed: consented(friendsSeed(), tags) }, ...options,
});

// ─── O QUE MUDOU ──────────────────────────────────────────
test('sincronização: um gasto anotado no WhatsApp chega ao painel que estava esperando, com o mês dele', async () => {
  await world(async ({ ana: panel, say: whatsapp }) => {
    const waiting = panel.news(25);

    await whatsapp(ana, 'mercado 45');

    const news = await waiting;

    has(news, 'expenses', 'dashboard');
    assert.deepEqual(news.events.find(({ area }) => area === 'expenses').months, ['2026-09']);
    assert.deepEqual([news.reset, news.pollAfterSeconds], [false, 0], 'pergunta de novo em seguida');
    assert.deepEqual((await panel.get('/expenses?month=2026-09')).items.map(({ cents, description }) => [cents, description]), [[4500, 'mercado']]);
    assert.deepEqual((await panel.news()).events, [], 'cada mudança chega uma vez');
    assert.equal(/mercado|4500|45,00/i.test(JSON.stringify(news)), false, 'só o nome da parte que mudou');
  });
});

test('sincronização: o que o painel anota vale no WhatsApp, e o outro aparelho da mesma pessoa também fica sabendo', async () => {
  await world(async ({ ana: panel, call, login, say: whatsapp }) => {
    const { token } = await login(ana, 'Tablet');
    const { cursor } = (await call('/sync', { token })).json;

    await panel.news();
    await panel.post('/chat/messages', { clientMessageId: 'painel-0001', text: 'farmácia 32' });

    assert.match(await whatsapp(ana, 'quanto gastei esse mês?'), /R\$ 32,00/);

    const tablet = (await call(`/sync?cursor=${cursor}`, { token })).json;

    has(tablet, 'expenses', 'dashboard');
    has(await panel.news(), 'expenses', 'dashboard');
  });
});

test('sincronização: convite de amizade aceito no painel; quem convidou pelo WhatsApp vê na hora', async () => {
  await world(async ({ bia: hers, carlos: his, say: whatsapp }) => {
    // Bia e Carlos ainda não são amigos.
    const { pin } = await his.get('/friend-pin');

    await whatsapp(bia, `adicionar amigo ${pin}`);
    await whatsapp(bia, 'sim');

    has(await his.news(1), 'friends', 'notifications', 'pending');

    const { items: [request] } = await his.get('/friend-requests');

    await hers.news();
    await his.post(`/friend-requests/${request.id}/accept`);
    has(await hers.news(1), 'friends', 'notifications');
    assert.ok((await hers.get('/friends')).items.some(({ name }) => name === 'Carlos'));
    assert.match(await whatsapp(carlos, 'meus amigos'), /Beatriz|Bia/);
  });
});

test('sincronização: cobrança recusada no WhatsApp sai das pendências do painel dos dois', async () => {
  await world(async ({ ana: panel, bia: other, carlos: his, say: whatsapp }) => {
    const friends = (await panel.get('/friends')).items;
    const participants = [{ personId: friends.find(({ name }) => name === 'Carlos').id }];

    await panel.post('/splits', { description: 'Pizza', participants, totalCents: 8000 }, { key: 'sincroniza-0001', status: 201 });
    has(await his.news(1), 'charges', 'notifications', 'pending');
    assert.equal((await his.get('/pending/summary')).awaitingYou, 1);
    await panel.news();
    await other.news();

    await whatsapp(carlos, 'não reconheço essa conta da pizza');
    has(await panel.news(1), 'charges', 'notifications', 'pending');
    has(await his.news(), 'charges', 'pending');
    assert.equal((await his.get('/pending/summary')).awaitingYou, 0);
    assert.deepEqual((await panel.get('/charges')).items.map(({ status }) => status), ['refused']);
    assert.deepEqual((await other.news()).events, [], 'Bia não participa dessa conta');
  });
});

test('sincronização: meta criada no painel aparece no WhatsApp; meta de duas pessoas avisa as duas', async () => {
  await world(async ({ ana: panel, bia: hers, say: whatsapp }) => {
    await panel.post('/chat/messages', { clientMessageId: 'painel-meta-1', text: 'criar meta viagem 5000 até dezembro' });
    await panel.post('/chat/messages', { clientMessageId: 'painel-meta-2', text: 'sim' });
    has(await panel.news(1), 'goals', 'dashboard');
    assert.match(await whatsapp(ana, 'minhas metas'), /Viagem/);

    await whatsapp(ana, 'chamar Bia para a meta viagem');
    await whatsapp(ana, 'sim');
    has(await hers.news(1), 'goals');
    await whatsapp(bia, 'aceitar meta viagem');
    await whatsapp(bia, 'sim');
    await panel.news(1);
    await whatsapp(bia, 'guardei 200 para a viagem');
    await whatsapp(bia, 'sim');
    has(await hers.news(1), 'goals', 'dashboard');
  });
});

test('sincronização: depois de um reinício do servidor, o painel recebe a ordem de recarregar, e nada se perde', async () => {
  await world(async ({ ana: panel, call, restartApi, say: whatsapp }) => {
    const before = panel.cursor();

    await whatsapp(ana, 'mercado 45');
    await restartApi();

    const again = await call(`/sync?cursor=${before}&wait=25`, { token: panel.token });

    assert.deepEqual([again.status, again.json.reset, again.json.events, again.json.pollAfterSeconds], [200, true, [], 0]);
    assert.equal((await panel.get('/expenses')).items.length, 1);
    await whatsapp(ana, 'uber 20');
    has((await call(`/sync?cursor=${again.json.cursor}`, { token: panel.token })).json, 'expenses');
  });
});

test('sincronização: ler não é mudar. Um painel que recarrega a cada aviso não fica se avisando sem parar', async () => {
  await world(async ({ ana: panel, call, routes, say: whatsapp }) => {
    const { items: [friend] } = await panel.get('/friends');

    for (const text of ['mercado 45', 'aluguel 900 todo dia 5', 'conta de luz 120 vence dia 28', 'netflix 40 todo mês', 'geladeira 1200 em 6x no nubank', 'recebo 5000 dia 5', 'criar meta viagem 5000 até dezembro', 'sim', 'meta do mês 500', 'orçamento de mercado 800', 'sim']) {
      await whatsapp(ana, text);
    }

    await panel.post('/splits', { description: 'Pizza', participants: [{ personId: friend.id }], totalCents: 8000 }, { key: 'leitura-0001', status: 201 });

    const reads = routes().filter(([method, path]) => method === 'GET' && !/[:*]|sync|export|settlements\/preview/.test(path)).map(([, path]) => path);

    assert.ok(reads.length > 15, reads.join(' '));

    // A primeira leitura pode arrumar um dado antigo (a cópia de uma amizade, por exemplo), uma vez só.
    for (const path of reads) {
      await call(path, { token: panel.token });
    }

    await panel.news();

    for (const path of reads) {
      assert.equal((await call(path, { token: panel.token })).status, 200, path);
      assert.deepEqual((await panel.news()).events, [], `GET ${path} gravou alguma coisa`);
    }
  });
});

test('sincronização: pedido errado, sem sessão ou insistente demais', async () => {
  await world(async ({ ana: panel, call }) => {
    assert.equal((await call('/sync')).status, 401);
    assert.deepEqual((await panel.get('/sync?wait=26', { status: 400 })).error.fields, { wait: 'too_big' });
    assert.deepEqual((await panel.get('/sync?wait=muito', { status: 400 })).error.fields, { wait: 'invalid' });
    assert.equal((await panel.get('/sync?cursor=inventado')).reset, true);
    assert.equal((await panel.get(`/sync?cursor=${panel.cursor()}`)).pollAfterSeconds, 15, 'sem esperar, não adianta perguntar toda hora');

    const statuses = [];

    for (let index = 0; index < 4; index += 1) {
      statuses.push(await call('/sync', { token: panel.token }));
    }

    assert.equal(statuses.at(-1).status, 429);
    assert.ok(Number(statuses.at(-1).headers.get('retry-after')) > 0);
  }, { limits: { sync: { max: 8, windowMs: 60000 } }, users: { ana } });
});

test('guia: as partes da conta em /sync são as que o servidor avisa', () => {
  const { type } = guide.types.SyncArea;

  assert.deepEqual(type.items.map(({ value }) => value).sort(), NAMES);
  // Cada uma diz o que pedir de novo.
  const table = guide.markdown.slice(guide.markdown.indexOf('| `area` |'), guide.markdown.indexOf('**Um laço que funciona.**'));

  assert.deepEqual(NAMES.filter((name) => !table.includes(`\`${name}\``)), []);
});

// ─── A CONVERSA ───────────────────────────────────────────
test('conversa em dois canais: começa no WhatsApp, continua no painel, e cada mensagem tem um id que não muda', async () => {
  await talking(async ({ ana: panel, call, login, say: whatsapp }) => {
    await whatsapp(ana, 'gastei 30 no mercado');

    const first = await panel.get('/chat/messages');

    assert.deepEqual(first.messages.map(({ channel, clientMessageId, from, truncated }) => [from, channel, clientMessageId, truncated]), [['me', 'whatsapp', null, false], ['bot', 'whatsapp', null, false]]);
    assert.equal(first.messages[1].replyTo, first.messages[0].id);
    assert.ok(first.messages[0].seq < first.messages[1].seq);
    assert.match(first.messages[1].text, /\n/, 'com as quebras de linha');

    const sent = await panel.post('/chat/messages', { clientMessageId: 'painel-conversa-1', text: 'na verdade foi 45' });

    assert.deepEqual(sent.messages.map(({ channel, clientMessageId, from }) => [from, channel, clientMessageId]), [['me', 'app', 'painel-conversa-1'], ['bot', 'app', null]]);
    assert.equal(sent.messages[1].text, sent.reply);
    assert.equal(sent.messages[1].replyTo, sent.messages[0].id);
    assert.deepEqual((await panel.get('/expenses')).items.map(({ cents }) => cents), [4500], 'a pergunta do painel continua a conversa do WhatsApp');
    has(await panel.news(1), 'chat', 'expenses');

    // Só o que chegou depois do cursor: a troca do painel e o que foi dito no WhatsApp em seguida.
    await whatsapp(ana, 'uber 20');

    const after = await panel.get(`/chat/messages?after=${first.cursor}`);

    assert.deepEqual(after.messages.map(({ channel, from }) => [from, channel]), [['me', 'app'], ['bot', 'app'], ['me', 'whatsapp'], ['bot', 'whatsapp']]);
    assert.deepEqual(after.messages.slice(0, 2), sent.messages);
    assert.deepEqual([after.reset, after.gap, after.hasMore], [false, false, false]);
    assert.deepEqual((await panel.get(`/chat/messages?after=${after.cursor}`)).messages, []);

    // Outro aparelho da mesma pessoa vê os mesmos ids, na mesma ordem.
    const { token } = await login(ana, 'Tablet');
    const all = (await call('/chat/messages', { token })).json;

    assert.deepEqual(all.messages, [...first.messages, ...after.messages]);
    assert.equal(all.cursor, after.cursor);
  });
});

test('conversa em dois canais: em páginas, para trás e para a frente, sem repetir nem pular', async () => {
  await talking(async ({ ana: panel, say: whatsapp }) => {
    for (const text of ['pão 5', 'café 6', 'uber 7', 'gás 8']) {
      await whatsapp(ana, text);
    }

    const all = (await panel.get('/chat/messages')).messages;
    const last = await panel.get('/chat/messages?limit=3');
    const middle = await panel.get(`/chat/messages?limit=3&before=${last.previousCursor}`);
    const first = await panel.get(`/chat/messages?limit=3&before=${middle.previousCursor}`);

    assert.equal(all.length, 8);
    assert.deepEqual([...first.messages, ...middle.messages, ...last.messages], all);
    assert.deepEqual([first.previousCursor, middle.cursor], [null, null]);

    const { cursor } = await panel.get('/chat/messages');

    await whatsapp(ana, 'gás 9');
    await whatsapp(ana, 'gás 10');

    const one = await panel.get(`/chat/messages?limit=3&after=${cursor}`);
    const two = await panel.get(`/chat/messages?limit=3&after=${one.cursor}`);

    assert.deepEqual([one.messages.length, one.hasMore, two.messages.length, two.hasMore], [3, true, 1, false]);
    assert.deepEqual([...all, ...one.messages, ...two.messages], (await panel.get('/chat/messages')).messages);

    for (const query of ['after=inventado', 'before=1.2.3', `after=${cursor}&before=${cursor}`]) {
      assert.equal((await panel.get(`/chat/messages?${query}`, { status: 400 })).error.code, 'invalid_fields', query);
    }
  });
});

test('conversa em dois canais: mensagens ao mesmo tempo nos dois não se perdem nem trocam de resposta', async () => {
  await talking(async ({ ana: panel, say: whatsapp }) => {
    await Promise.all([
      whatsapp(ana, 'pão 5'), panel.post('/chat/messages', { clientMessageId: 'painel-junto-1', text: 'café 6' }), whatsapp(ana, 'uber 7'), panel.post('/chat/messages', { clientMessageId: 'painel-junto-2', text: 'gás 8' }),
    ]);

    const { messages } = await panel.get('/chat/messages');
    const asked = messages.filter(({ from }) => from === 'me');

    assert.deepEqual(asked.map(({ text }) => text).sort(), ['café 6', 'gás 8', 'pão 5', 'uber 7']);
    assert.equal(new Set(messages.map(({ id }) => id)).size, 8);
    asked.forEach(({ id, text }) => assert.match(messages.find(({ replyTo }) => replyTo === id).text, new RegExp(text.split(' ')[0])));
  }, { users: { ana } });
});

test('conversa em dois canais: apagada ou desligada em um, sai da tela do outro', async () => {
  await talking(async ({ ana: panel, say: whatsapp }) => {
    await whatsapp(ana, 'pão 5');

    const { cursor } = await panel.get('/chat/messages');

    await panel.news();
    await whatsapp(ana, 'apagar memória');
    has(await panel.news(1), 'chat');

    const gone = await panel.get(`/chat/messages?after=${cursor}`);

    assert.deepEqual([gone.reset, gone.messages, gone.cursor, gone.stored], [true, [], null, true]);

    // Uma conversa nova depois da apagada: o cursor antigo não serve mais.
    await whatsapp(ana, 'café 6');

    const fresh = await panel.get(`/chat/messages?after=${cursor}`);

    assert.deepEqual([fresh.reset, fresh.messages.map(({ text }) => text.split('\n')[0])], [true, ['café 6', '✅ Anotei: *café* — R$ 6,00 (Alimentação)']]);

    await panel.news();
    await whatsapp(ana, 'desligar memória');
    has(await panel.news(1), 'chat');

    const off = await panel.get(`/chat/messages?after=${fresh.cursor}`);

    assert.deepEqual([off.reset, off.messages, off.stored], [true, [], false]);
    assert.deepEqual((await panel.post('/chat/messages', { clientMessageId: 'painel-sem-memoria', text: 'gás 8' })).messages, [], 'nada fica guardado');
  }, { users: { ana } });
});

test('conversa em dois canais: o que saiu da lista guardada é avisado, em vez de parecer que não houve', async () => {
  await talking(async ({ ana: panel, say: whatsapp }) => {
    await whatsapp(ana, 'pão 1');

    const { cursor } = await panel.get('/chat/messages');

    await whatsapp(ana, 'pão 2');
    assert.equal((await panel.get(`/chat/messages?after=${cursor}`)).gap, false);

    for (let index = 3; index <= 14; index += 1) {
      await whatsapp(ana, `pão ${index}`);
    }

    const after = await panel.get(`/chat/messages?after=${cursor}`);

    assert.deepEqual([after.gap, after.reset, after.messages.at(-2).text], [true, false, 'pão 14']);
    assert.equal((await panel.get(`/chat/messages?after=${after.cursor}`)).gap, false);
  }, { users: { ana } });
});

test('conversa em dois canais: a resposta que se perdeu com o reinício do servidor volta no novo envio', async () => {
  await talking(async ({ ana: panel, restartApi, userValue }) => {
    const body = { clientMessageId: 'painel-perdida-1', text: 'pizza 60' };
    const first = await panel.post('/chat/messages', body);

    await restartApi();

    const again = await panel.post('/chat/messages', body);

    assert.deepEqual(again, { ...first, duplicate: true });
    assert.equal(Object.values(userValue(ana, 'gastos/2026_8')).filter(Boolean).length, 1);
  }, { users: { ana } });
});

test('conversa em dois canais: uma resposta longa vem inteira até o limite, e avisa quando foi cortada', async () => {
  const long = `${'Uma linha da explicação.\n'.repeat(120)}Fim.`;

  await talking(async ({ ana: panel, say: whatsapp }) => {
    await whatsapp(ana, 'tô gastando muito?');

    const [, answer] = (await panel.get('/chat/messages')).messages;

    assert.deepEqual([answer.text.length, answer.truncated], [2000, true]);
  }, { script: [say(long)], users: { ana } });
});

test('conversa em dois canais: a conversa guardada antes de existir a ordem continua aparecendo, na ordem certa', async () => {
  const seed = consented(friendsSeed());

  seed.grupos.SALVAMONEY.usuarios[ana.tag].memoria = {
    conversa: {
      atualizadoEm: '2026-09-25T14:00:00.000Z',
      mensagens: [
        { em: '2026-09-25T13:00:00.000Z', p: 'u', t: 'oi' }, { em: '2026-09-25T13:00:00.000Z', p: 'a', t: 'Oi, Ana!' },
        { em: '2026-09-25T14:00:00.000Z', p: 'u', t: 'pão 5' }, { em: '2026-09-25T14:00:00.000Z', p: 'a', t: 'Anotei.' },
      ],
    },
  };

  await talking(async ({ ana: panel, say: whatsapp }) => {
    const before = await panel.get('/chat/messages');

    assert.deepEqual(before.messages.map(({ text }) => text), ['oi', 'Oi, Ana!', 'pão 5', 'Anotei.']);

    await whatsapp(ana, 'café 6');

    const all = await panel.get('/chat/messages');

    assert.deepEqual(all.messages.slice(0, 4), before.messages, 'com os mesmos ids de antes');
    assert.equal((await panel.get(`/chat/messages?after=${before.cursor}`)).messages.length, 2);
  }, { harness: { seed }, users: { ana } });
});

test('conversa em dois canais: sem a IA, a resposta do bot também fica na conversa, com foto e legenda', async () => {
  await talking(async ({ ana: panel, say: whatsapp }) => {
    // O modelo não responde (o roteiro está vazio): quem atende é a resposta de sempre.
    const reply = await whatsapp(ana, 'por que meu mês está assim?');

    await whatsapp(ana, 'mercado', { media: { base64: 'AAAA', mediaUrl: null, mimeType: 'image/jpeg', type: 'image' } });

    const { messages } = await panel.get('/chat/messages');

    assert.deepEqual(messages.filter(({ from }) => from === 'me').map(({ text }) => text), ['por que meu mês está assim?', '[foto] mercado']);
    assert.equal(messages[1].text, reply);
  }, { users: { ana } });
});

test('conversa em dois canais: apagar a conta não deixa a última mensagem para trás', async () => {
  await talking(async ({ say: whatsapp, userValue }) => {
    await whatsapp(ana, 'pão 5');
    await whatsapp(ana, 'apagar meus dados');

    const reply = await whatsapp(ana, `APAGAR MEUS DADOS ${ana.tag}`);

    assert.equal(Boolean(userValue(ana)), false, reply);
  }, { users: { ana } });
});

// ─── OS TRECHOS PRONTOS DO GUIA ───────────────────────────
async function fromGuide(title) {
  const { text } = guide.blocks('js').find((block) => block.title === title);
  const folder = mkdtempSync(join(tmpdir(), 'guia-'));

  try {
    const file = join(folder, 'trecho.mjs');

    writeFileSync(file, text);

    return await import(pathToFileURL(file).href);
  } finally {
    rmSync(folder, { recursive: true });
  }
}

test('guia: o laço que acompanha a conta funciona contra o servidor de verdade, e não perde mudança quando a recarga falha', async () => {
  const { followAccount } = await fromGuide('acompanhar');

  await world(async ({ ana: panel, call, say: whatsapp }) => {
    const loads = [];
    const waiters = [];
    let failNext = false;
    let signedOut = 0;
    const get = async (path, options) => {
      const { headers, json, status } = await call(path, { ...options, token: panel.token });

      if (status !== 200) {
        throw Object.assign(new Error(json.error.code), { retryAfterSeconds: Number(headers.get('retry-after')) || undefined, status });
      }

      return json;
    };
    const load = async (events) => {
      if (failNext) {
        failNext = false;
        throw Object.assign(new Error('sem internet'), { retryAfterSeconds: 0.01 });
      }

      loads.push(events && events.map(({ area }) => area));
      waiters.splice(0).forEach((resolve) => resolve());
    };
    const nextLoad = () => new Promise((resolve) => waiters.push(resolve));
    const started = nextLoad();
    const stop = followAccount({ get, load, onSignedOut: () => { signedOut += 1; } });

    await started;
    assert.deepEqual(loads, [null], 'a primeira volta carrega tudo');

    const saved = nextLoad();

    failNext = true;
    await whatsapp(ana, 'mercado 45');
    await saved;
    assert.ok(loads.at(-1).includes('expenses'), 'a mudança voltou na tentativa seguinte');

    // A sessão encerrada em outro aparelho para o laço.
    const { devices } = await panel.get('/devices');

    await whatsapp(ana, 'meus aparelhos');
    await call(`/devices/${devices.find(({ current }) => current).id}`, { method: 'DELETE', token: panel.token });

    for (let attempt = 0; attempt < 100 && !signedOut; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    assert.equal(signedOut, 1);
    stop();
  }, { users: { ana } });
});

test('guia: juntar mensagens não repete, põe na ordem as que chegam fora dela e troca a local pela guardada', async () => {
  const { mergeMessages } = await fromGuide('juntar');
  const saved = (seq, more = {}) => ({ clientMessageId: null, from: 'me', id: `msg_${seq}`, seq, text: `m${seq}`, ...more });
  const local = (clientMessageId, after, from = 'me') => ({ after, clientMessageId, from, local: true, text: `${clientMessageId}-${from}` });
  const texts = (list) => list.map(({ text }) => text);

  // Fora de ordem e repetidas.
  let shown = mergeMessages([], { messages: [saved(5), saved(6)] });

  shown = mergeMessages(shown, { messages: [saved(3), saved(5), saved(4)] });
  assert.deepEqual(texts(shown), ['m3', 'm4', 'm5', 'm6']);

  // Uma mensagem sendo enviada fica no lugar dela, mesmo com outra chegando do WhatsApp.
  shown = [...shown, local('a', 6)];
  shown = mergeMessages(shown, { messages: [saved(8)] });
  assert.deepEqual(texts(shown), ['m3', 'm4', 'm5', 'm6', 'a-me', 'm8']);
  shown = mergeMessages(shown, { messages: [saved(9, { clientMessageId: 'a' }), saved(10, { from: 'bot' })] });
  assert.deepEqual(texts(shown), ['m3', 'm4', 'm5', 'm6', 'm8', 'm9', 'm10']);

  // O que o servidor não guarda (um código, a memória desligada) continua na tela, com a resposta logo depois.
  shown = [...shown, local('b', 10), local('b', 10, 'bot')];
  shown = mergeMessages(shown, { messages: [saved(12)] });
  assert.deepEqual(texts(shown).slice(-4), ['m10', 'b-me', 'b-bot', 'm12']);

  // A conversa foi apagada: sai o que veio do servidor, e fica o que só existe aqui.
  assert.deepEqual(texts(mergeMessages(shown, { messages: [], reset: true })), ['b-me', 'b-bot']);
});
