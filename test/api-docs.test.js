'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync, readdirSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { LIMITS, MESSAGES: OLD_MESSAGES } = require('../src/platform/api-routes');
const { CHARGE_STATUSES, HISTORY } = require('../src/platform/api/charge-json');
const { MESSAGES } = require('../src/platform/api/kit');
const { TYPES: NOTICES } = require('../src/platform/api/notice-json');
const { DAILY } = require('../src/social/daily-limits');
const { GROUPS, STATUSES, TYPES: PENDING } = require('../src/social/pending-center');
const { withApi } = require('./helpers/api-harness');
const { GUIDE, loadContract, parseTypes } = require('./helpers/contract');

// O guia de integração (docs/web-integration.md) é o que o painel tem para trabalhar. Cada resposta dos outros testes já é
// comparada com ele (test/helpers/contract.js); aqui se confere que nada ficou de fora.
const guide = loadContract();
const valuesOf = (name) => {
  const { type } = guide.types[name];

  return (type.items || [type]).map(({ value }) => value).sort();
};
const sorted = (list) => [...new Set(list)].sort();

test('guia: toda rota do servidor está nele, e ele não promete nenhuma que não existe', async () => {
  await withApi(async ({ routes }) => {
    assert.deepEqual(guide.routes.map(({ about }) => about).sort(), sorted(routes().map(([method, path]) => `${method} ${path}`)));
  }, { config: { features: { appApi: true, publicApi: true } } });
});

test('guia: todos os códigos, estados, avisos e passos do histórico, sem sobrar nem faltar', () => {
  assert.deepEqual(valuesOf('ErrorCode'), sorted([...Object.keys(MESSAGES), ...Object.keys(OLD_MESSAGES)]));
  assert.deepEqual(valuesOf('ChargeStatus'), sorted(CHARGE_STATUSES));
  assert.deepEqual(valuesOf('HistoryType'), sorted(Object.values(HISTORY)));
  assert.deepEqual(valuesOf('NoticeType'), sorted(Object.values(NOTICES)));
  assert.deepEqual(valuesOf('PendingGroup'), sorted(GROUPS));
  assert.deepEqual(valuesOf('PendingStatus'), sorted(STATUSES));
  assert.deepEqual(valuesOf('PendingType'), sorted(Object.values(PENDING).flat()));

  // As ações nascem em vários lugares: o que o código escreve é comparado com o que o guia explica.
  const source = (name) => readFileSync(join(__dirname, '..', 'src', 'platform', 'api', `${name}.js`), 'utf8');
  const known = valuesOf('ActionName');
  const written = sorted([
    ...source('charge-json').matchAll(/\bto\('([a-z_]+)'/g), ...['expense-json', 'split-json'].flatMap((name) => [...source(name).matchAll(/action: '([a-z_]+)'/g)]),
    ...source('pending-routes').split('\n').filter((line) => line.includes('moves(')).flatMap((line) => [...line.matchAll(/\['([a-z_]+)', '/g)]),
  ].map(([, name]) => name));

  assert.ok(written.length > 25, written.join(', '));
  assert.deepEqual(written.filter((name) => !known.includes(name)), []);
});

test('guia: cada código aparece explicado em uma tabela, e não só na lista', () => {
  const tables = guide.markdown.split('\n').filter((line) => line.startsWith('|')).join('\n');

  for (const name of ['ActionName', 'ChargeStatus', 'ErrorCode', 'HistoryType', 'PendingGroup']) {
    assert.deepEqual(valuesOf(name).filter((value) => !tables.includes(`\`${value}\``)), [], name);
  }
});

test('guia: os exemplos em JSON têm o formato que o título deles diz', () => {
  const examples = guide.blocks('json');

  assert.ok(examples.length > 0);
  examples.forEach(({ text, title }) => assert.equal(guide.problemIn(title, JSON.parse(text)), null, title));
});

test('guia: os limites são os do servidor', () => {
  const table = guide.markdown.slice(guide.markdown.indexOf('### Limites'), guide.markdown.indexOf('## 4.'));
  const words = ({ max, windowMs }) => `${max} ${windowMs === 60000 ? 'por minuto' : `a cada ${windowMs / 60000} minutos`}`;

  Object.entries(LIMITS).filter(([name]) => name !== 'keys').forEach(([name, limit]) => assert.ok(table.includes(words(limit)), `${name}: ${words(limit)}`));
  assert.ok(table.includes([DAILY.convites, DAILY.buscas, DAILY.erros, DAILY.pins].join(' · ')));
});

test('documentação: nenhum link interno quebrado', () => {
  const folder = dirname(GUIDE);
  const anchorsOf = (text) => new Set([...text.replace(/^```[\s\S]*?^```/gm, '').matchAll(/^#+ (.+)$/gm)].map(([, title]) => title.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')));
  const files = [join(folder, '..', 'README.md'), ...readdirSync(folder).filter((name) => name.endsWith('.md')).map((name) => join(folder, name))];
  const broken = files.flatMap((file) => {
    const text = readFileSync(file, 'utf8');

    return [...text.matchAll(/\]\((?!https?:|mailto:)([^)\s#]*)(?:#([^)\s]+))?\)/g)].filter(([, path, anchor]) => {
      const target = path ? join(dirname(file), path) : file;

      return !existsSync(target) || (anchor && target.endsWith('.md') && !anchorsOf(readFileSync(target, 'utf8')).has(decodeURIComponent(anchor)));
    }).map(([link]) => `${file.split('/').at(-1)}: ${link}`);
  });

  assert.deepEqual(broken, []);
});

test('leitor do guia: um formato escrito errado é um erro, e não um "tudo certo"', () => {
  assert.throws(() => parseTypes('type A = { a: string '), /não se lê|esperava/);
  assert.throws(() => parseTypes('type A = ;'), /não se lê/);
  assert.match(guide.check({ json: { error: { code: 'codigo_novo', message: 'x' } }, method: 'GET', path: '/friends', status: 409 }), /codigo_novo/);
  assert.match(guide.check({ json: { items: [], nextCursor: null, total: 1 }, method: 'GET', path: '/friends', status: 200 }), /"total".*não está no guia/);
  assert.match(guide.check({ json: { items: [] }, method: 'GET', path: '/friends?limit=2', status: 200 }), /falta o campo "nextCursor"/);
  assert.match(guide.check({ json: { items: [], nextCursor: null }, method: 'GET', path: '/friends?cor=azul', status: 200 }), /"cor"/);
  assert.match(guide.check({ json: {}, method: 'GET', path: '/nao-existe', status: 200 }), /não está no guia/);
  assert.match(guide.check({ body: { amount: 1 }, json: {}, method: 'POST', path: '/charges/x/accept', status: 200 }), /"amount"/);
  assert.equal(guide.check({ json: { items: [], nextCursor: null }, method: 'GET', path: '/friends?limit=2', status: 200 }), null);
});
