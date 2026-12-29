'use strict';

function clone(value) {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function pathParts(path) {
  return String(path || '').split('/').filter(Boolean);
}

// Mesmas recusas do Firebase real: sem isso um teste passa e a gravação falha em produção.
function assertValidUpdate(values) {
  const paths = Object.keys(values || {}).map((path) => pathParts(path).join('/'));
  const hasUndefined = (value) => value === undefined ||
    (value && typeof value === 'object' && Object.values(value).some(hasUndefined));

  paths.forEach((path) => {
    if (/[.#$[\]]/.test(path)) {
      throw new Error(`Caminho inválido no Firebase: ${path}`);
    }

    if (paths.some((other) => other !== path && other.startsWith(`${path}/`))) {
      throw new Error(`Atualização sobreposta no Firebase: ${path}`);
    }
  });

  Object.entries(values || {}).forEach(([path, value]) => {
    if (hasUndefined(value)) {
      throw new Error(`Valor indefinido no Firebase: ${path}`);
    }
  });
}

// optimisticTransactions simula a concorrência otimista do Firebase: o handler
// roda, o commit espera o próximo ciclo e, se outro escritor mudou o nó nesse
// intervalo, o handler roda de novo com o valor atual.
function createFakeFirebase(seed = {}, { optimisticTransactions = false } = {}) {
  const data = clone(seed) || {};
  const pushes = [];
  const removals = [];
  const sets = [];
  const transactions = [];
  const updates = [];
  let nextPushId = 1;

  function getValue(path) {
    return pathParts(path).reduce((value, key) => value?.[key], data);
  }

  function setValue(path, value) {
    const parts = pathParts(path);
    const last = parts.pop();
    let parent = data;

    parts.forEach((key) => {
      parent[key] ||= {};
      parent = parent[key];
    });

    parent[last] = clone(value);
  }

  function removeValue(path) {
    const parts = pathParts(path);
    const last = parts.pop();
    const parent = parts.reduce((value, key) => value?.[key], data);

    if (parent && Object.hasOwn(parent, last)) {
      delete parent[last];
    }
  }

  const ops = {
    ref(_, path) {
      return String(path || '');
    },
    async get(path) {
      const value = getValue(path);

      return {
        exists: () => value !== undefined && value !== null,
        val: () => clone(value) ?? null,
      };
    },
    async push(path, value) {
      const id = `push_${nextPushId++}`;

      setValue(`${path}/${id}`, value);
      pushes.push({ id, path, value: clone(value) });

      return { key: id };
    },
    async remove(path) {
      removals.push(String(path || ''));
      removeValue(path);
    },
    async set(path, value) {
      sets.push({ path, value: clone(value) });
      setValue(path, value);
    },
    async transaction(path, updateFunction) {
      let current = clone(getValue(path)) ?? null;
      let next = updateFunction(current);

      while (optimisticTransactions && next !== undefined) {
        await new Promise((resolve) => setImmediate(resolve));

        const latest = clone(getValue(path)) ?? null;

        if (JSON.stringify(latest) === JSON.stringify(current)) {
          break;
        }

        current = latest;
        next = updateFunction(current);
      }

      transactions.push({
        current,
        next: clone(next),
        path,
      });

      if (next === undefined) {
        return {
          committed: false,
          snapshot: {
            val: () => clone(current),
          },
        };
      }

      setValue(path, next);

      return {
        committed: true,
        snapshot: {
          val: () => clone(next),
        },
      };
    },
    async update(path, value) {
      assertValidUpdate(value);
      updates.push({ path, value: clone(value) });

      Object.entries(value || {}).forEach(([key, fieldValue]) => {
        setValue(`${path}/${key}`, fieldValue);
      });
    },
  };

  return {
    data,
    getValue,
    ops,
    pushes,
    removals,
    sets,
    transactions,
    updates,
  };
}

module.exports = {
  createFakeFirebase,
};
