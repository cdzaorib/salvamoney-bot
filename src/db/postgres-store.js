'use strict';

const { createPostgresDb, pushKey, segments } = require('../postgres-db');
const { LAYOUT_CHANGED, createPostgresDocsDb } = require('../postgres-docs-db');
const { currentLayout } = require('./layout');

// O banco PostgreSQL que o bot usa, no formato em que os dados estiverem. Quem diz o formato é o
// próprio banco (tabela sm_storage_state): não existe variável de ambiente para errar. Se o formato
// mudar com o bot no ar, a primeira gravação recusada faz a troca aqui, sem reinício.
function createPostgresStore(pool, { logger = console } = {}) {
  let current = null;

  function detect() {
    current = current || currentLayout(pool).then((layout) => ({
      db: layout === 'documents' ? createPostgresDocsDb(pool) : createPostgresDb(pool),
      layout: layout === 'documents' ? 'documents' : 'single',
    })).catch((error) => {
      current = null;
      throw error;
    });

    return current;
  }

  async function run(path, method, args) {
    const used = await detect();

    try {
      return await used.db.ref(path)[method](...args);
    } catch (error) {
      if (error?.code !== LAYOUT_CHANGED) {
        throw error;
      }

      // A gravação recusada não deixou nada pela metade: é refeita no formato que vale agora.
      if (current && await current === used) {
        current = null;
      }

      const next = await detect();

      logger.warn(`[banco] o formato dos dados mudou para "${next.layout}"; o bot passou a usá-lo.`);

      return await next.db.ref(path)[method](...args);
    }
  }

  function ref(path) {
    const clean = segments(path).join('/');
    const call = (method) => (...args) => run(clean, method, args);

    return {
      key: segments(path).at(-1) ?? null,
      once: call('once'),
      push(value) {
        const item = ref(`${clean}/${pushKey()}`);

        return value === undefined ? item : item.set(value).then(() => item);
      },
      remove: call('remove'),
      set: call('set'),
      transaction: call('transaction'),
      update: call('update'),
    };
  }

  return {
    layout: async () => (await detect()).layout,
    ref,
    verifyImported: async () => await (await detect()).db.verifyImported(),
  };
}

module.exports = { createPostgresStore };
