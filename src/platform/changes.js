'use strict';

const { randomBytes } = require('node:crypto');
const { DEFAULT_GROUP } = require('../services/user-service');

// O que mudou em cada conta desde a última vez que um aparelho perguntou. É o que mantém o painel aberto em dia sem ele
// reler tudo: ele pergunta "o que mudou desde o cursor X?" e recarrega só essas partes.
//
// Toda gravação do bot passa por aqui, venha ela do WhatsApp, do painel, de um amigo ou de uma tarefa agendada: ninguém
// precisa lembrar de avisar. O que se guarda é só QUAL parte da conta mudou, nunca o conteúdo, e só na memória, e só de
// quem tem um painel aberto. Um reinício do servidor muda a época do cursor, e o painel recebe a ordem de recarregar.
//
// Limite conhecido: com dois servidores ao mesmo tempo, um não vê o que o outro gravou (docs/web-integration.md).
const DASHBOARD = 'dashboard';
// Onde cada parte da conta aparece para a pessoa. O que não está aqui nem em SILENT vira "other": uma parte nova que
// alguém esqueceu de mapear ainda faz o painel recarregar.
const AREAS = {
  acertos: ['charges', 'pending'],
  alertas: ['budgets', DASHBOARD],
  amigos: ['friends', 'pending'],
  aparelhos: ['devices'],
  assinaturas: ['bills', DASHBOARD],
  auditoria: ['activity'],
  banco: ['bank', DASHBOARD],
  bancos: ['bank', DASHBOARD],
  cartoes: ['cards', DASHBOARD],
  categorias: ['categories', DASHBOARD],
  chavesDeAcesso: ['devices'],
  cobrancasEnviadas: ['charges', 'pending', DASHBOARD],
  cobrancasRecebidas: ['charges', 'pending', DASHBOARD],
  contasAvulsas: ['bills', DASHBOARD],
  convitesMeta: ['goals'],
  convitesNumero: ['friends'],
  despesasAnuais: ['bills', DASHBOARD],
  divisoes: ['splits', 'pending'],
  divisoesRecorrentes: ['splits', 'pending'],
  economias: ['goals', DASHBOARD],
  faturasInformadas: ['cards', DASHBOARD],
  fixos: ['bills', DASHBOARD],
  gastos: ['expenses', DASHBOARD],
  metas: ['goals', DASHBOARD],
  metasEconomia: ['goals', DASHBOARD],
  nome: ['profile', DASHBOARD],
  pagamentosFatura: ['cards', DASHBOARD],
  perfilFinanceiro: ['profile', DASHBOARD],
  pinAmizade: ['friends'],
  plano: ['plan'],
  preferencias: ['settings'],
  privacidade: ['chat', 'settings'],
  regrasEstabelecimento: ['categories'],
  revisao: [DASHBOARD],
  saldoInformado: ['bank', DASHBOARD],
  usoPlano: ['plan'],
};
// A conversa e o que a pessoa pediu para lembrar moram no mesmo lugar, mas são telas diferentes. O resumo que a IA faz
// das conversas antigas não aparece em nenhuma.
const MEMORY = { ativa: ['chat', 'memory'], conversa: ['chat'], itens: ['memory'], resumo: [] };
// Anotações do próprio bot, que nenhuma tela mostra. Os gastos apagados mudam sempre junto com `gastos`, que já avisa.
const SILENT = new Set([
  'acoesAcompanhadas', 'avisosAbertos', 'avisosCobranca', 'createdAt', 'gastosApagados', 'idempotencia', 'migracoes', 'origem', 'painel', 'pesquisas', 'phone', 'tag', 'uid',
  'ultimaLista', 'ultimoRegistro', 'updatedAt', 'usoAmizade', 'usoIA',
]);
const NAMES = [...new Set([...Object.values(AREAS).flat(), ...Object.values(MEMORY).flat(), 'notifications', 'other'])].sort();
// O que é de várias pessoas fica fora da conta de cada uma: aqui se diz onde achar de quem é.
const SHARED = { metasCompartilhadas: { areas: ['goals', DASHBOARD], people: 'participantes' } };
const CURSOR = /^([\w-]{8})\.(\d{1,12})$/;
const MAX_ACCOUNTS = 2000;
const MAX_MONTHS = 36;
const MAX_WAITING = { account: 6, total: 500 };
const IDLE_MS = 2 * 60 * 60 * 1000;
// Uma mensagem grava em vários lugares seguidos. Esperar um instante junta tudo em uma resposta só.
const SETTLE_MS = 250;

// "2026_8" é setembro de 2026: no banco, os meses começam em zero (ou em um, com MONTH_INDEX_MODE=one).
function monthOf(key, firstMonth) {
  const [, year, index] = String(key || '').match(/^(\d{4})_(\d{1,2})$/) || [];

  return year ? `${year}-${String(Number(index) + 1 - firstMonth).padStart(2, '0')}` : null;
}

function areasAt(node, child) {
  if (!node) {
    return NAMES.filter((name) => name !== 'other');
  }

  return node === 'memoria' ? (child ? MEMORY[child] || [] : [...new Set(Object.values(MEMORY).flat())]) : SILENT.has(node) ? [] : AREAS[node] || ['other'];
}

// De quem é um caminho do banco e o que ele muda para essa pessoa. `null`: não é de nenhuma tela.
function describe(path, firstMonth = 0) {
  const [root, second, third, tag, node, child] = String(path || '').split('/').filter(Boolean);

  if (root === 'grupos' && second === DEFAULT_GROUP && third === 'usuarios' && tag) {
    return { areas: areasAt(node, child), month: node === 'gastos' ? monthOf(child, firstMonth) : null, tag };
  }

  if (root === 'notificacoes' && second) {
    return { areas: ['notifications'], tag: second };
  }

  return SHARED[root] && second ? { ...SHARED[root], shared: `${root}/${second}` } : null;
}

// `firebaseOps` são as operações do banco. O que sai em `ops` faz o mesmo e anota o que gravou: é o que o bot usa.
function createChangeFeed({ db, firebaseOps, maxAccounts = MAX_ACCOUNTS, monthIndexMode = 'zero', now = () => new Date(), settleMs = SETTLE_MS }) {
  const firstMonth = monthIndexMode === 'one' ? 1 : 0;
  // Só quem perguntou alguma vez: { areas: { [área]: { at, every, months: { [mês]: n }, n } }, epoch, last, usedAt, waiting }.
  // `n` é a última mudança daquela área. Nos gastos, `every` é a última que pode ter mexido em qualquer mês.
  const accounts = new Map();
  const paths = new WeakMap();
  const pathOf = (reference) => (typeof reference === 'string' ? reference : paths.get(reference) || '');
  let waitingNow = 0;

  function forgetIdle() {
    const limit = now().getTime() - IDLE_MS;
    const excess = accounts.size + 1 - maxAccounts;
    const idle = [...accounts].filter(([, { waiting }]) => !waiting.size).sort(([, a], [, b]) => a.usedAt - b.usedAt);

    idle.filter(([, { usedAt }], index) => usedAt < limit || index < excess).forEach(([tag]) => accounts.delete(tag));
  }

  function accountOf(tag) {
    if (!accounts.has(tag)) {
      forgetIdle();
      accounts.set(tag, { areas: {}, epoch: randomBytes(6).toString('base64url'), last: 0, waiting: new Set() });
    }

    return Object.assign(accounts.get(tag), { usedAt: now().getTime() });
  }

  // `months`: os meses de gastos que mudaram. Sem nenhum, a mudança pode ter sido em qualquer um.
  function mark(tag, areas, months = []) {
    const account = accounts.get(tag);

    if (!account || !areas.length) {
      return;
    }

    account.last += 1;

    const n = account.last;
    const at = now().toISOString();

    areas.forEach((area) => {
      const before = account.areas[area] || { every: 0, months: {} };
      const seen = Object.entries({ ...before.months, ...Object.fromEntries(months.map((month) => [month, n])) }).sort(([, a], [, b]) => b - a);

      // Um mês que não coube na lista passa a valer como "qualquer mês": a mudança dele não pode sumir.
      const every = months.length ? Math.max(before.every, ...seen.slice(MAX_MONTHS).map(([, last]) => last)) : n;

      account.areas[area] = { at, every, months: Object.fromEntries(seen.slice(0, MAX_MONTHS)), n };
    });
    account.waiting.forEach((wake) => wake());
  }

  // Algo que é de várias pessoas mudou: quem participa dele fica sabendo.
  async function markShared({ areas, people, shared }, value) {
    const members = value?.[people] || (await firebaseOps.get(firebaseOps.ref(db, `${shared}/${people}`))).val() || {};

    Object.keys(members).forEach((tag) => mark(tag, areas));
  }

  function note(written, valueAt = () => null) {
    // Sem nenhum painel aberto, gravar custa o mesmo que antes.
    if (!accounts.size) {
      return;
    }

    const own = new Map();

    written.forEach((path) => {
      const found = describe(path, firstMonth);

      if (found?.shared) {
        // Uma leitura que falha aqui não desfaz nem atrasa o que já foi gravado.
        markShared(found, valueAt(path)).catch(() => null);
      } else if (found) {
        const { areas, months } = own.get(found.tag) || { areas: new Set(), months: new Set() };

        found.areas.forEach((area) => areas.add(area));

        if (found.areas.includes('expenses')) {
          months.add(found.month);
        }

        own.set(found.tag, { areas, months });
      }
    });

    own.forEach(({ areas, months }, tag) => mark(tag, [...areas], months.has(null) ? [] : [...months]));
  }

  // Anota só o que foi mesmo gravado: uma falha do banco, ou uma transação que desistiu, não mudou nada.
  const writing = (name, written) => async (reference, ...args) => {
    const result = await firebaseOps[name](reference, ...args);

    if (result?.committed !== false) {
      note(written ? written(pathOf(reference), ...args) : [pathOf(reference)], () => (name === 'set' ? args[0] : null));
    }

    return result;
  };
  const writers = {
    push: writing('push'),
    remove: writing('remove'),
    set: writing('set'),
    transaction: writing('transaction'),
    update: writing('update', (path, values) => Object.keys(values || {}).map((key) => `${path}/${key}`)),
  };
  const ops = {
    ...firebaseOps,
    ...Object.fromEntries(Object.entries(writers).filter(([name]) => firebaseOps[name])),
    ref(database, path) {
      const reference = firebaseOps.ref(database, path);

      if (reference && typeof reference === 'object') {
        paths.set(reference, String(path || ''));
      }

      return reference;
    },
  };

  // O que mudou depois do cursor. Sem cursor, ou com um que este servidor não conhece mais, `reset`: recarregue tudo.
  function read(tag, cursor = null) {
    const account = accountOf(tag);
    const [, epoch, seen] = String(cursor || '').match(CURSOR) || [];
    const reset = epoch !== account.epoch || Number(seen) > account.last;
    const events = reset ? [] : Object.entries(account.areas).filter(([, { n }]) => n > Number(seen)).sort(([nameA, a], [nameB, b]) => a.n - b.n || nameA.localeCompare(nameB))
      .map(([area, { at, every, months, n }]) => {
        const changed = Object.keys(months).filter((month) => months[month] > Number(seen)).sort();

        return { area, at, id: `${account.epoch}.${n}.${area}`, ...(area === 'expenses' && every <= Number(seen) ? { months: changed } : {}) };
      });

    return { cursor: `${account.epoch}.${account.last}`, events, reset };
  }

  // Segura a pergunta até algo mudar, no máximo por `ms`. Com gente demais esperando, responde na hora, e `held` sai falso.
  async function wait(tag, cursor, { ms = 0, signal = null } = {}) {
    const first = read(tag, cursor);
    const account = accounts.get(tag);

    if (first.reset || first.events.length || ms <= 0 || signal?.aborted || account.waiting.size >= MAX_WAITING.account || waitingNow >= MAX_WAITING.total) {
      return { ...first, held: false };
    }

    waitingNow += 1;

    await new Promise((resolve) => {
      let settling = null;
      const timer = setTimeout(done, ms);

      function done() {
        clearTimeout(timer);
        clearTimeout(settling);
        account.waiting.delete(wake);
        signal?.removeEventListener('abort', done);
        resolve();
      }

      function wake() {
        settling = settling || setTimeout(done, settleMs);
      }

      account.waiting.add(wake);
      signal?.addEventListener('abort', done);
    });
    waitingNow -= 1;

    return { ...read(tag, cursor), held: true };
  }

  return { ops, read, wait };
}

module.exports = { AREAS, NAMES, SILENT, createChangeFeed, describe };
