'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { USERS, createHarness, friendsSeed } = require('./helpers/assistant-harness');

// O que os documentos ensinam a escrever precisa funcionar, e com a IA desligada. As frases são lidas dos próprios
// documentos: uma linha nova que o bot não entenda derruba este teste.
const { ana, bia, carlos } = USERS;
const HOUR = 3600000;
const read = (path) => readFileSync(join(__dirname, '..', path), 'utf8');

// Contas dos dois lados: o Carlos deve o almoço (já aceito) e o uber (sem resposta) à Ana, que deve o hotel a ele e ainda
// não respondeu ao café.
async function ready() {
  const seed = friendsSeed();
  const users = seed.grupos.SALVAMONEY.usuarios;

  users[carlos.tag].amigos[bia.tag] = { apelido: 'Bia', estado: 'ativa' };
  users[bia.tag].amigos[carlos.tag] = { apelido: 'Carlos', estado: 'ativa' };

  const harness = createHarness({ seed });

  for (const [user, ...texts] of [
    [ana, 'dividir 150 do almoço no pix com Carlos', 'sim'], [carlos, 'aceito'], [ana, 'cobrar 40 do Carlos pelo uber', 'sim'],
    [carlos, 'cobrar 80 da Ana pelo hotel', 'sim'], [ana, 'aceito'], [carlos, 'cobrar 25 da Ana pelo café', 'sim'],
  ]) {
    for (const text of texts) {
      await harness.say(user, text);
    }

    harness.clock.now = new Date(harness.clock.now.getTime() + 60000);
  }

  return { now: new Date(harness.clock.now.getTime() + 3 * HOUR), seed: harness.firebase.getValue('') };
}

async function repliesTo(phrases) {
  const { now, seed } = await ready();

  return await Promise.all(phrases.map(async ({ before, text }, index) => {
    const harness = createHarness({ now, seed: structuredClone(seed) });

    // O banco já conhece as mensagens que montaram as contas: sem um identificador novo, estas seriam tidas como repetidas.
    if (before) {
      await harness.say(ana, before, { messageId: `antes-${index}` });
    }

    return [text, String(await harness.say(ana, text, { messageId: `frase-${index}` }) ?? '')];
  }));
}

const lost = (replies) => replies.filter(([, reply]) => !reply || /Não entendi|Anotei|já foi registrada/.test(reply)).map(([text, reply]) => `${text} → ${reply.slice(0, 80)}`);

test('README: todo comando de amigos, divisões e cobranças é entendido', async () => {
  // Estas só fazem sentido com a prévia de uma divisão aberta.
  const before = { 'e mais 2 pessoas': 'dividir 200 com Carlos', 'éramos 4': 'dividir 200 com Carlos' };
  // Um gasto comum, que também serve para dividir.
  const isExpense = new Set(['2 ingressos por 150 cada']);
  const readme = read('README.md');
  const phrases = ['👥 Amigos', '➗ Divisões', '🧾 Cobranças e pagamentos'].flatMap((title) => {
    const at = readme.indexOf(`\n## ${title}\n`);

    assert.ok(at > 0, title);

    return readme.slice(at + 1, readme.indexOf('\n## ', at + 5)).split('\n').filter((line) => line.startsWith('| `'))
      .flatMap((line) => [...line.split('|')[1].matchAll(/`([^`]+)`/g)].map(([, text]) => ({ before: before[text], text: text.replace('...', 'não fui') })));
  });

  assert.ok(phrases.length > 60, `só ${phrases.length} comandos foram lidos`);
  assert.deepEqual(lost(await repliesTo(phrases.filter(({ text }) => !isExpense.has(text)))), []);
});

test('guia do painel: as frases que ele manda para a conversa são entendidas', async () => {
  const [, list = ''] = read('docs/web-integration.md').match(/\*\*Frases que o painel pode mandar para a conversa\*\*([^]*?)\. Mas,/) || [];
  const phrases = [...list.matchAll(/`([^`]+)`/g)].map(([, text]) => ({ text: text.replace(/\s+/g, ' ') }));

  assert.ok(phrases.length >= 14, `só ${phrases.length} frases foram lidas`);
  assert.deepEqual(lost(await repliesTo(phrases)), []);
  // A conferência percebe mesmo uma frase que o bot não entende?
  assert.equal(lost(await repliesTo([{ text: 'frase que ninguém entende aqui' }])).length, 1);
});
