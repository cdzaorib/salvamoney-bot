'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// O guia de integração do painel é um contrato: os formatos escritos nele em TypeScript são lidos aqui e comparados com
// cada pedido e cada resposta de verdade dos testes da API. Um campo sem explicação, um que sumiu ou um estado que o guia
// não conhece derruba o teste.
//
// Só uma parte pequena da linguagem é entendida: nomes, textos fixos, listas, objetos, `|`, `&`, `?` e parâmetros (<T>).
const GUIDE = join(__dirname, '..', '..', 'docs', 'web-integration.md');
const blocksOf = (markdown, language) => [...markdown.matchAll(new RegExp(`^\`\`\`${language}\\b *([^\\n]*)\\n([\\s\\S]*?)^\`\`\``, 'gm'))].map(([, title, text]) => ({ text, title: title.trim() }));
const BASIC = {
  Cents: Number.isInteger,
  Day: (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value),
  Id: (value) => typeof value === 'string' && /^[a-z]{3}_[\w-]{22}$/.test(value),
  Instant: (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value),
  Month: (value) => typeof value === 'string' && /^\d{4}-\d{2}$/.test(value),
  boolean: (value) => typeof value === 'boolean',
  null: (value) => value === null,
  number: (value) => typeof value === 'number',
  string: (value) => typeof value === 'string',
  unknown: () => true,
};

// ─── LER OS FORMATOS ──────────────────────────────────────
function parseTypes(source) {
  const tokens = [...source.matchAll(/\/\/[^\n]*|'([^'\n]*)'|\w+|\S/g)].filter(([text]) => !text.startsWith('//')).map(([text, literal]) => ({ literal, text }));
  const types = {};
  let at = 0;

  const near = () => tokens.slice(Math.max(at - 4, 0), at + 4).map(({ text }) => text).join(' ');
  const take = () => {
    at += 1;

    return tokens[at - 1];
  };
  const eat = (text) => (tokens[at]?.text === text ? take() : null);
  const need = (text) => {
    if (!eat(text)) {
      throw new Error(`O guia tem um formato que não se lê: esperava ${text} perto de "${near()}"`);
    }
  };
  // Vários itens com o mesmo separador, que também pode vir antes do primeiro (como nas uniões de várias linhas).
  const joined = (separator, item, kind) => () => {
    eat(separator);

    const items = [item()];

    while (eat(separator)) {
      items.push(item());
    }

    return items.length === 1 ? items[0] : { items, kind };
  };

  function object() {
    const fields = {};

    while (!eat('}')) {
      const { literal, text } = take() || {};
      const optional = Boolean(eat('?'));

      need(':');
      fields[literal ?? text] = { optional, type: type() };
      eat(';');
    }

    return { fields, kind: 'object' };
  }

  function single() {
    const { literal, text } = take() || {};
    let found = null;

    if (literal !== undefined) {
      found = { kind: 'literal', value: literal };
    } else if (text === '(') {
      found = type();
      need(')');
    } else if (text === '{') {
      found = object();
    } else if (/^\w+$/.test(text || '')) {
      found = { args: [], kind: 'name', name: text };

      while (eat(found.args.length ? ',' : '<')) {
        found.args.push(type());
      }

      if (found.args.length) {
        need('>');
      }
    } else {
      throw new Error(`O guia tem um formato que não se lê perto de "${near()}"`);
    }

    while (eat('[')) {
      need(']');
      found = { kind: 'list', of: found };
    }

    return found;
  }

  const type = joined('|', joined('&', single, 'both'), 'union');

  while (at < tokens.length) {
    need('type');

    const { text: name } = take();
    const params = [];

    while (eat(params.length ? ',' : '<')) {
      params.push(take().text);
    }

    if (params.length) {
      need('>');
    }

    need('=');
    types[name] = { params, type: type() };
    need(';');
  }

  return types;
}

// ─── CONFERIR UM VALOR ────────────────────────────────────
function createChecker(types) {
  // Troca os parâmetros (<T>) pelos formatos que chegaram no lugar deles.
  const fill = (type, given) => {
    switch (type.kind) {
      case 'name': return given[type.name] || { ...type, args: type.args.map((item) => fill(item, given)) };
      case 'list': return { ...type, of: fill(type.of, given) };
      case 'object': return { ...type, fields: Object.fromEntries(Object.entries(type.fields).map(([name, field]) => [name, { ...field, type: fill(field.type, given) }])) };
      case 'both': case 'union': return { ...type, items: type.items.map((item) => fill(item, given)) };
      default: return type;
    }
  };

  function open(type) {
    if (type.kind === 'both') {
      const parts = type.items.map(open);

      return { fields: Object.assign({}, ...parts.map(({ fields }) => fields)), kind: 'object' };
    }

    if (type.kind !== 'name' || (Object.hasOwn(BASIC, type.name) || type.name === 'Record')) {
      return type;
    }

    const known = types[type.name];

    if (!known) {
      throw new Error(`O guia usa o formato ${type.name} e não o explica.`);
    }

    return open(fill(known.type, Object.fromEntries(known.params.map((name, index) => [name, type.args[index]]))));
  }

  const short = (value) => JSON.stringify(value)?.slice(0, 120);

  // O primeiro problema encontrado, com o caminho até ele, ou null quando o valor tem o formato prometido.
  function problem(wanted, value, path = '') {
    const type = open(wanted);
    const isObject = value !== null && typeof value === 'object' && !Array.isArray(value);
    const wrong = (text) => ({ depth: path.length, text: `${path || '(resposta)'}: ${text}` });

    switch (type.kind) {
      case 'literal': return value === type.value ? null : wrong(`esperava '${type.value}', veio ${short(value)}`);
      case 'list': return !Array.isArray(value) ? wrong(`esperava uma lista, veio ${short(value)}`) : firstOf(value.map((item, index) => () => problem(type.of, item, `${path}[${index}]`)));
      case 'union': {
        const found = type.items.map((item) => problem(item, value, path));

        return found.some((item) => !item) ? null : isObject ? found.sort((a, b) => b.depth - a.depth)[0] : wrong(`${short(value)} não está entre os valores do guia`);
      }
      case 'object': {
        if (!isObject) {
          return wrong(`esperava um objeto, veio ${short(value)}`);
        }

        const extra = Object.keys(value).find((name) => !Object.hasOwn(type.fields, name));

        return extra ? wrong(`o campo "${extra}" (${short(value[extra])}) não está no guia`)
          : firstOf(Object.entries(type.fields).map(([name, field]) => () => {
            const inside = path ? `${path}.${name}` : name;

            return value[name] !== undefined ? problem(field.type, value[name], inside) : field.optional ? null : wrong(`falta o campo "${name}"`);
          }));
      }
      default: {
        if (type.name === 'Record') {
          return isObject ? firstOf(Object.entries(value).map(([name, item]) => () => problem(type.args[1], item, `${path}.${name}`))) : wrong(`esperava um objeto, veio ${short(value)}`);
        }

        return BASIC[type.name](value) ? null : wrong(`${short(value)} não é ${type.name}`);
      }
    }
  }

  function firstOf(checks) {
    for (const check of checks) {
      const found = check();

      if (found) {
        return found;
      }
    }

    return null;
  }

  return { open, problemIn: (name, value) => problem(typeof name === 'string' ? { args: [], kind: 'name', name } : name, value)?.text || null };
}

// ─── AS ROTAS ─────────────────────────────────────────────
// Os formatos com nome terminado em "Routes" têm uma linha por rota: 'POST /charges/:id/accept': { body, query, response }.
function loadContract(markdown = readFileSync(GUIDE, 'utf8')) {
  const types = parseTypes(blocksOf(markdown, 'ts').map(({ text }) => text).join('\n'));
  const { open, problemIn } = createChecker(types);
  const routes = Object.entries(types).filter(([name]) => name.endsWith('Routes')).flatMap(([, { type }]) => Object.entries(type.fields)).map(([about, { type }]) => {
    const [method, path] = about.split(' ');

    return { about, method, params: (path.match(/:/g) || []).length, path, pattern: new RegExp(`^${path.replace(/:\w+/g, '[^/]+')}$`), ...Object.fromEntries(Object.entries(type.fields).map(([name, field]) => [name, field.type])) };
  }).sort((a, b) => a.params - b.params);
  const routeOf = (method, path) => routes.find((route) => route.method === method && route.pattern.test(path));

  // O que não bate com o guia em um pedido e na resposta dele. `null` quando está tudo como prometido.
  function check({ body, json, method, path, status }) {
    const [address, search = ''] = path.split('?');
    const route = routeOf(method, address);
    const about = (text) => (text ? `${method} ${path} → ${status}, diferente do guia (docs/web-integration.md). ${text}` : null);

    if (status >= 400) {
      const text = problemIn('ApiProblem', json);

      return about(text && route?.failure ? problemIn(route.failure, json) && text : text);
    }

    if (!route) {
      return about('Esta rota não está no guia.');
    }

    const asked = [...new URLSearchParams(search).keys()].find((name) => !Object.hasOwn(open(route.query || { fields: {}, kind: 'object' }).fields, name));

    return about((asked && `O filtro "${asked}" não está no guia.`) || (body && Object.keys(body).length ? (route.body ? problemIn(route.body, body) : 'O corpo do pedido não está no guia.') : null) ||
      (status === 204 ? null : problemIn(route.response, json)));
  }

  return { blocks: (language) => blocksOf(markdown, language), check, markdown, problemIn, routes, types };
}

let guide = null;

// Compara um pedido de um teste, e a resposta dele, com o guia. `extras: true` é para quem manda de propósito um filtro
// que não existe: no endereço, o servidor ignora o que não conhece.
function followsGuide({ extras = false, method, path, ...exchange }) {
  guide = guide || loadContract();

  const asked = method || (exchange.body ? 'POST' : 'GET');

  if (asked !== 'OPTIONS') {
    assert.equal(guide.check({ ...exchange, method: asked, path: extras ? path.split('?')[0] : path }), null);
  }
}

module.exports = { GUIDE, followsGuide, loadContract, parseTypes };
