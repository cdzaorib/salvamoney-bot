'use strict';

const { registerChargeRoutes } = require('./charge-routes');
const { registerExpenseRoutes } = require('./expense-routes');
const { registerFriendRoutes } = require('./friend-routes');
const { createOnce } = require('./kit');
const { registerPaymentRoutes } = require('./payment-routes');
const { registerPendingRoutes } = require('./pending-routes');
const { registerProfileRoutes } = require('./profile-routes');
const { registerSplitRoutes } = require('./split-routes');
const { createWorlds } = require('./world');

// As rotas dos gastos, da renda e do que é entre pessoas: amigos, contas divididas, cobranças, pagamentos, pendências e
// notificações. Todas usam a sessão do aparelho. As que são entre pessoas só existem com a parte de amigos ligada no
// servidor.
//
// `authed` é o que confere a sessão em api-routes.js. Cada rota daqui recebe quem pediu (`me`, sempre da sessão), um jeito
// de ler as contas dessa pessoa (`see`) e devolve o que vai na resposta.
function registerAccountRoutes({ authed, now, platform, router }) {
  const { cardsOf, categoriesOf, currentMonth, dateUtils, expenses, idempotency, listExpenses, moneyProfile, noticeSettings, outbox, publicIds, sharedBills: bills, social, todayIso } = platform;
  const route = (method, path, work, options) => router[method](path, authed(async (req, res, { phone, session, tag }) => {
    const me = { phone, tag };
    const ids = await publicIds.load();

    return res.json(await work({ ids, me, params: req.params, req, res, see: async () => await createWorlds({ bills, ids, social, todayIso }).look(me), session }));
  }, options));
  const shared = { bills, dayOf: (at) => dateUtils.todayIso(new Date(at)), nowMs: () => now().getTime(), once: createOnce(idempotency), route, todayIso };

  registerExpenseRoutes({ ...shared, cardsOf, categoriesOf, currentMonth, expenses, listExpenses, now, publicIds });
  registerProfileRoutes({ noticeSettings, profile: moneyProfile, route });

  if (!social) {
    return;
  }

  registerFriendRoutes({ ...shared, hasBills: Boolean(bills), social });

  if (bills) {
    registerSplitRoutes({ ...shared, cardsOf });
    registerPaymentRoutes({ ...shared, ...registerChargeRoutes(shared) });
    registerPendingRoutes({ ...shared, outbox });
  }
}

module.exports = { registerAccountRoutes };
