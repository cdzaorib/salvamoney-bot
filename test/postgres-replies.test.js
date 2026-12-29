'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { ALL_FEATURES, USERS, createHarness } = require('./helpers/assistant-harness');

const STRANGER = { phone: '5521900000000' };
const PHRASES = ['oi', 'ajuda', 'site', 'gastei 30 no mercado', 'resumo', 'parcelei 100 tênis em 2x'];

async function replies({ storageBackend, webPanel }) {
  const user = Object.values(USERS)[0];
  const { say } = createHarness({
    configOverrides: { panelUrl: 'https://bot.example', storageBackend },
    features: { ...ALL_FEATURES, webPanel },
  });
  const answers = [];

  for (const phrase of PHRASES) answers.push(await say(user, phrase));
  for (const phrase of ['oi', 'site', 'resumo']) answers.push(await say(STRANGER, phrase));

  return answers;
}

test('com os dados no Postgres, nenhuma resposta manda para o site que lê o Firebase', async () => {
  for (const webPanel of [true, false]) {
    const answers = await replies({ storageBackend: 'postgres', webPanel });

    answers.forEach((answer) => {
      assert.ok(answer);
      assert.doesNotMatch(answer, /site\.example|[Vv]er no site|undefined|\n{3,}/);
    });
    assert.equal(answers.some((answer) => /envie \*painel\*/.test(answer)), webPanel);
  }
});

test('com os dados no Firebase, as respostas continuam levando ao site', async () => {
  const answers = await replies({ storageBackend: 'firebase', webPanel: false });

  assert.match(answers[2], /^🌐 Site:\nhttps:\/\/site\.example\/$/);
  assert.match(answers[3], /🌐 Ver no site:\nhttps:\/\/site\.example\/\n\nSe eu errei alguma coisa/);
});
