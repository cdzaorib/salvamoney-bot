'use strict';

const { registerChargeRoutes } = require('./charge-routes');
const { registerFriendRoutes } = require('./friend-routes');
const { createOnce } = require('./kit');
const { registerPaymentRoutes } = require('./payment-routes');
const { registerPendingRoutes } = require('./pending-routes');
const { registerSplitRoutes } = require('./split-routes');
const { createWorlds } = require('./world');

// As rotas do que é entre pessoas: amigos, contas divididas, cobranças, pagamentos, pendências e notificações. Elas usam
// a sessão do aparelho, como todas as outras, e só existem com a parte de amigos ligada no servidor.
//
// `authed` é o que confere a sessão em api-routes.js. Cada rota daqui recebe quem pediu (`me`, sempre da sessão), um jeito
// de ler as contas dessa pessoa (`see`) e devolve o que vai na resposta.
function registerSharedRoutes({ authed, now, platform, router }) {
  const { cardsOf, dateUtils, idempotency, outbox, publicIds, sharedBills: bills, social, todayIso } = platform;

  if (!social) {
    return;
  }

  const route = (method, path, work, options) => router[method](path, authed(async (req, res, { phone, tag }) => {
    const me = { phone, tag };
    const worlds = createWorlds({ bills, ids: await publicIds.load(), social, todayIso });

    return res.json(await work({ me, params: req.params, req, res, see: async () => await worlds.look(me) }));
  }, options));
  const shared = { bills, dayOf: (at) => dateUtils.todayIso(new Date(at)), nowMs: () => now().getTime(), once: createOnce(idempotency), route, todayIso };

  registerFriendRoutes({ ...shared, hasBills: Boolean(bills), social });

  if (bills) {
    registerSplitRoutes({ ...shared, cardsOf });
    registerPaymentRoutes({ ...shared, ...registerChargeRoutes(shared) });
    registerPendingRoutes({ ...shared, outbox });
  }
}

module.exports = { registerSharedRoutes };
