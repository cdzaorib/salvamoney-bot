'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { join } = require('node:path');

const SCRIPT = join(__dirname, '..', 'scripts', 'dev-api.js');

function start(env = {}) {
  const child = spawn(process.execPath, [SCRIPT], { env: { ...process.env, DEV_API_PORT: '0', NODE_ENV: '', RAILWAY_ENVIRONMENT: '', ...env } });
  let printed = '';

  [child.stdout, child.stderr].forEach((stream) => stream.on('data', (chunk) => {
    printed += chunk;
  }));

  const closed = new Promise((resolve) => {
    child.on('close', resolve);
  });

  // Espera o texto aparecer no terminal, sem contar o que já tinha aparecido antes de `from`.
  async function until(pattern, from = 0) {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const found = printed.slice(from).match(pattern);

      if (found) {
        return found;
      }

      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
    }

    return assert.fail(`não apareceu ${pattern}:\n${printed}`);
  }

  return { child, closed, printed: () => printed, until };
}

test('servidor de ensaio: o painel entra com o PIN, e o que ele faz aparece no WhatsApp do terminal', async () => {
  const { child, closed, printed, until } = start();

  try {
    const [, url] = await until(/(http:\/\/127\.0\.0\.1:\d+)\/api\/v1/);

    await until(/O WhatsApp é aqui/);

    const call = async (path, { body, key, token } = {}) => {
      const response = await fetch(`${url}/api/v1${path}`, {
        body: body && JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:8081', ...(key ? { 'Idempotency-Key': key } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        method: body ? 'POST' : 'GET',
      });

      return { json: await response.json(), origin: response.headers.get('access-control-allow-origin'), status: response.status };
    };

    child.stdin.write('ana: pin\n');

    const [, pin] = await until(/PIN de acesso ao SalvaMoney é \*(\d{8})\*/);
    const { json: { token }, origin } = await call('/auth/pin', { body: { device: 'Navegador', phone: '5511911111111', pin } });

    assert.equal(origin, 'http://localhost:8081');
    assert.equal((await call('/me', { token })).json.user.name.split(' ')[0], 'Ana');

    const { json: { items } } = await call('/friends', { token });
    const sent = await call('/charges', { body: { description: 'Uber', participants: [{ amountCents: 3000, personId: items.find(({ name }) => name === 'Carlos').id }] }, key: 'cobranca-de-ensaio', token });

    assert.equal(sent.status, 201);
    await until(/WhatsApp de carlos recebeu:[\s\S]*Uber/);

    const from = printed().length;

    child.stdin.write('fulano: oi\n');
    await until(/Escreva quem está falando/, from);
    child.stdin.end();
    assert.equal(await closed, 0);
  } finally {
    child.kill();
  }
});

test('servidor de ensaio: não sobe em produção', async () => {
  for (const env of [{ NODE_ENV: 'production' }, { RAILWAY_ENVIRONMENT: 'production' }]) {
    const { closed, printed } = start(env);

    assert.equal(await closed, 1);
    assert.match(printed(), /só para desenvolvimento/);
  }
});
