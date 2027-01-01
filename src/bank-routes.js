'use strict';

const { randomBytes } = require('node:crypto');
const { bankConnectCsp, bankConnectPage, bankReturnPage } = require('./bank-connect-page');
const { errorSummary } = require('./error-summary');

// A página é igual para todo mundo e não tem dado nenhum: o segredo do link é que diz de quem é a conexão.
function registerBankRoutes({ app, bankLink, logger = console, scriptUrl }) {
  function setHeaders(res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }

  app.get('/banco/conectar', (_, res) => {
    const nonce = randomBytes(18).toString('base64');

    setHeaders(res);
    res.setHeader('Content-Security-Policy', bankConnectCsp({ mode: bankLink.page?.mode, nonce, scriptUrl }));
    res.type('html').send(bankConnectPage({ ...bankLink.page, nonce, scriptUrl }));
  });

  // Para onde o celular volta depois de autorizar no aplicativo ou no site do banco.
  app.get('/banco/retorno', (_, res) => {
    setHeaders(res);
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    res.type('html').send(bankReturnPage());
  });

  const answer = (work) => async (req, res) => {
    setHeaders(res);

    try {
      const { error, status, ...result } = await work(req.body || {}, req.params);

      return error ? res.status(status).json({ error }) : res.json(result);
    } catch (failure) {
      logger.error('Erro ao conectar o banco:', errorSummary(failure));

      return res.status(502).json({ error: 'indisponivel' });
    }
  };

  app.post('/api/banco/abrir', answer(({ token }) => bankLink.openLink(token)));
  app.post('/api/banco/registrar', answer(({ itemId, token }) => bankLink.registerItem(token, itemId)));
  // Um erro nosso responde 502, e o provedor avisa de novo mais tarde. O que não serve responde igual ao que serviu.
  app.post('/api/banco/aviso/:codeHash', answer((notice, { codeHash }) => bankLink.receiveNotice(codeHash, notice)));
}

module.exports = { registerBankRoutes };
