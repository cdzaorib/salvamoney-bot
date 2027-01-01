'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openPanels, withApi } = require('./helpers/api-harness');
const { USERS, friendsSeed } = require('./helpers/assistant-harness');
const { createFakeFirebase } = require('./helpers/fake-firebase');
const { BANK, CARD, connectedEnv, fakePluggy, fromBank, onCard } = require('./helpers/fake-pluggy');

// O WhatsApp e o painel usados ao mesmo tempo pela mesma pessoa. O caminho de ida e volta de cada assunto está em
// live-sync, api-sync, api-friends, api-splits e api-payments; aqui fica o que só aparece quando os dois se cruzam.
const { ana, carlos } = USERS;
let keys = 0;
const key = () => `chave-de-teste-${String(keys += 1).padStart(6, '0')}`;
const world = (work, { harness = {}, ...options } = {}) => withApi(async (api) => {
  const { ana: panel } = await openPanels(api, { ana });

  await work({
    ...api, panel,
    add: async (amountCents, description, more = {}) => await panel.post('/expenses', { amountCents, description, ...more }, { key: key() }),
    list: async () => (await panel.get('/expenses')).items.map(({ cents, description }) => `${description} ${cents}`).sort(),
    talk: async (text) => (await panel.post('/chat/messages', { clientMessageId: key(), text })).reply,
    whatsapp: async (text) => await api.say(ana, text),
  });
}, { harness: { seed: friendsSeed(), ...harness }, ...options });

test('dois canais: a mesma compra anotada na conversa e no painel é avisada, e nada é apagado sozinho', async () => {
  await world(async ({ add, list, whatsapp }) => {
    await whatsapp('gastei 60 na padaria');

    const { notes } = await add(6000, 'Padaria');

    assert.match(notes.join('\n'), /já tinha anotado padaria de R\$ 60,00 nesse mesmo dia, pela conversa/);
    assert.deepEqual(await list(), ['Padaria 6000', 'padaria 6000'], 'podem ser duas compras: quem decide é a pessoa');
    await add(2500, 'farmácia');
    assert.match(await whatsapp('gastei 25 na farmácia'), /já tinha anotado \*farmácia\* de R\$ 25,00 nesse mesmo dia, pelo painel.+apagar último/s);
    await whatsapp('apagar último');
    assert.deepEqual(await list(), ['Padaria 6000', 'farmácia 2500', 'padaria 6000']);

    // Outro valor, outro lugar, outro dia ou o mesmo canal: não há o que avisar.
    assert.doesNotMatch((await add(6100, 'padaria')).notes.join('\n'), /já tinha anotado/);
    assert.doesNotMatch((await add(6000, 'mercado')).notes.join('\n'), /já tinha anotado/);
    assert.doesNotMatch((await add(6000, 'padaria', { date: '2026-09-20' })).notes.join('\n'), /já tinha anotado/);
    await whatsapp('gastei 12 no lanche');
    assert.doesNotMatch(await whatsapp('gastei 12 no lanche'), /já tinha anotado/);
  });
});

test('dois canais: gastos e depósitos ao mesmo tempo entram todos, uma vez cada', async () => {
  await world(async ({ add, list, panel, talk, whatsapp }) => {
    await Promise.all([whatsapp('gastei 10 no café'), add(1000, 'estacionamento'), whatsapp('gastei 7 na banca'), add(300, 'bala'), talk('gastei 5 no pão')]);
    assert.deepEqual(await list(), ['bala 300', 'banca 700', 'café 1000', 'estacionamento 1000', 'pão 500']);
    assert.match(await whatsapp('quanto gastei esse mês?'), /R\$ 35,00/);

    await whatsapp('criar meta viagem 100 até dezembro');
    await Promise.all([whatsapp('guardei 30 para a viagem'), talk('guardei 20 para a viagem')]);

    const [goal] = (await panel.get('/dashboard')).painel.metas.comNome;

    assert.deepEqual([goal.nome, goal.totalCents, goal.faltaCents], ['Viagem', 5000, 5000]);
    // Tirar mais do que há, pelos dois lados ao mesmo tempo: só um consegue.
    await Promise.all([whatsapp('tirei 40 da viagem'), talk('tirei 40 da viagem')]);
    assert.equal((await panel.get('/dashboard')).painel.metas.comNome[0].totalCents, 1000);
  });
});

test('dois canais: corrigir no painel enquanto o WhatsApp apaga não deixa um gasto pela metade', async () => {
  const { ref, ...ops } = createFakeFirebase(friendsSeed()).ops;
  // Espera o outro lado chegar ao ponto combinado, ou desiste: com a fila, ele só anda depois deste.
  const gate = () => { let open; const reached = new Promise((resolve) => { open = resolve; }); return { open, wait: async () => await Promise.race([reached, new Promise((resolve) => { setTimeout(resolve, 80); })]) }; };
  const [fixing, removed] = [gate(), gate()];
  let duringRemoval = null;
  const overrides = {
    ...ops, ref,
    // O WhatsApp já decidiu apagar. Nesse instante o painel lê o mesmo gasto para corrigir.
    remove: async (target) => {
      if (!duringRemoval) {
        return await ops.remove(target);
      }

      const start = duringRemoval;

      duringRemoval = null;
      start();
      await fixing.wait();
      await ops.remove(target);
      removed.open();
    },
    update: async (target, changes) => {
      if (Object.keys(changes).some((path) => /gastos\/.+\/value$/.test(path))) {
        fixing.open();
        await removed.wait();
      }

      return await ops.update(target, changes);
    },
  };

  await world(async ({ list, panel, whatsapp }) => {
    await whatsapp('gastei 45 no mercado');

    const [{ id }] = (await panel.get('/expenses')).items;
    let fix = null;

    duringRemoval = () => { fix = panel.patch(`/expenses/${id}`, { amountCents: 6000 }, { key: key(), status: 404 }); };
    assert.match(await whatsapp('apagar último'), /Apaguei:\n\*mercado\*/);
    assert.equal((await fix).error.code, 'not_found', 'o painel fica sabendo que o gasto saiu');
    assert.deepEqual(await list(), []);
    assert.deepEqual((await panel.get('/expenses/deleted')).items.map(({ cents, description }) => [description, cents]), [['mercado', 4500]], 'e ele volta inteiro se a pessoa quiser');
  }, { harness: { firebaseOpsOverrides: overrides, seed: {} } });
});

test('dois canais: a pergunta aberta em um é respondida no outro, com o gasto como ele está agora', async () => {
  await world(async ({ add, list, panel, talk, whatsapp }) => {
    await add(4500, 'mercado');
    await add(9000, 'mercado');

    assert.match(await whatsapp('apagar mercado'), /1\..+2\./s);
    assert.match(await talk('cancelar'), /Nenhum gasto foi apagado/);

    // Entre a lista e a resposta, um mudou de mês e o outro saiu, os dois pelo painel.
    const idOf = async (cents) => (await panel.get('/expenses')).items.find((item) => item.cents === cents).id;
    const order = (await whatsapp('apagar mercado')).split('\n').filter((line) => /^\d/.test(line)).map((line) => (/45,00/.test(line) ? 4500 : 9000));

    await panel.patch(`/expenses/${await idOf(4500)}`, { date: '2026-08-31' }, { key: key() });
    await panel.delete(`/expenses/${await idOf(9000)}`, { key: key() });
    assert.match(await whatsapp(String(order.indexOf(9000) + 1)), /já não está mais na sua lista/);
    assert.deepEqual((await panel.get('/expenses?month=2026-08')).items.map(({ cents }) => cents), [4500]);

    await add(8000, 'mercado');
    await add(7000, 'mercado');

    const again = (await whatsapp('apagar mercado')).split('\n').filter((line) => /^\d/.test(line));

    await panel.patch(`/expenses/${await idOf(8000)}`, { date: '2026-08-30' }, { key: key() });
    assert.match(await talk(String(again.findIndex((line) => /80,00/.test(line)) + 1)), /Apaguei:\n\*mercado\* — R\$ 80,00/, 'achado no mês para onde foi');
    assert.deepEqual([await list(), (await panel.get('/expenses?month=2026-08')).items.length], [['mercado 7000'], 1]);
  });
});

test('dois canais: o que o Open Finance trouxe aparece no painel com a origem, e o painel aberto fica sabendo', async () => {
  const bank = fakePluggy({
    accounts: [CARD, BANK], pages: [[onCard('c1', 'MERCADO CENTRAL', 88.4, '2026-09-20'), fromBank('b1', 'FARMACIA SAUDE', -31.5, '2026-09-21')]],
  });

  await world(async ({ add, list, panel, whatsapp }) => {
    await add(8840, 'mercado central', { date: '2026-09-20' });

    const { cursor } = await panel.get('/sync');

    // Conectar não lança nada: até o sim, o painel diz que há compras esperando.
    const waiting = (await panel.get('/dashboard')).painel;

    assert.deepEqual(waiting.banco, { comprasParaLancar: 1, paraLancarCents: 3150 });
    assert.match(waiting.livre.dicas[0], /^Achei \*1 compra\* no seu banco \(R\$ 31,50\) que ainda não está nos seus gastos\. Na conversa, envie \*conciliar banco\*/);
    assert.deepEqual(await list(), ['mercado central 8840']);

    await whatsapp('conciliar banco');
    await whatsapp('sim');

    const launched = (await panel.get('/dashboard')).painel;

    assert.equal(launched.banco, null);
    assert.doesNotMatch(launched.livre.dicas.join(), /Achei/);

    const areas = (await panel.get(`/sync?cursor=${cursor}`)).events.map(({ area }) => area);

    assert.ok(areas.includes('expenses') && areas.includes('dashboard'), String(areas));
    assert.deepEqual(await list(), ['Farmacia Saude 3150', 'mercado central 8840'], 'a compra que já estava anotada no painel foi ligada, e não repetida');

    const imported = (await panel.get('/expenses')).items.find(({ cents }) => cents === 3150);

    assert.deepEqual([imported.source, imported.editable], ['banco', ['category']]);
  }, { harness: { env: connectedEnv(ana), fetchImpl: bank.fetchImpl } });
});

test('dois canais: o que uma pessoa muda em um não aparece na conta de outra, em nenhum dos dois', async () => {
  await world(async ({ add, say, whatsapp }) => {
    await add(4321, 'padaria da Ana');
    await whatsapp('gastei 98,76 na loja da Ana');

    for (const text of ['últimos gastos', 'resumo', 'meus gastos', 'apagar último']) {
      assert.doesNotMatch(await say(carlos, text), /43,21|98,76|da Ana/, text);
    }
  });
});
