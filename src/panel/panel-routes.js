'use strict';

const path = require('node:path');
const express = require('express');
const { errorSummary } = require('../error-summary');
const { bearerToken } = require('../security');
const { AGENTS, createPanelAgents } = require('./panel-agents');

const PUBLIC_DIR = path.join(__dirname, 'public');
const PAGE_HEADERS = {
  'Cache-Control': 'no-cache',
  'Content-Security-Policy': [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "img-src 'self' data:", "manifest-src 'self'", "connect-src 'self'",
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; '),
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
};

// A página é igual para todo mundo e não tem dado nenhum. Os dados só saem com o segredo do link.
function registerPanelRoutes({ app, logger = console, panel, agents = createPanelAgents() }) {
  const setHeaders = (res) => Object.entries(PAGE_HEADERS).forEach(([name, value]) => res.setHeader(name, value));

  app.get('/painel', (_, res) => {
    setHeaders(res);
    res.sendFile(path.join(PUBLIC_DIR, 'painel.html'), { cacheControl: false });
  });
  app.use('/painel', express.static(PUBLIC_DIR, { cacheControl: false, index: false, redirect: false, setHeaders }));

  const answer = (work) => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');

    try {
      const session = await panel.sessionFor(bearerToken(req));

      if (!session) {
        return res.status(401).json({ ok: false });
      }

      const result = await work(session, req.body || {});

      return result ? res.json(result) : res.status(400).json({ ok: false });
    } catch (error) {
      logger.error('Erro no painel:', errorSummary(error));

      return res.status(500).json({ ok: false });
    }
  };

  app.get('/api/painel', answer(async (session) => ({
    painel: await panel.snapshot(session, session.phone),
    capacidades: { chat: typeof panel.chat === 'function' },
  })));
  // Adapter boundary for the bot team. Never fall through to an unbound phone-based processor.
  app.post('/api/painel/chat', answer(async (session, { mensagem, id }) => {
    if (typeof panel.chat !== 'function') return null;
    if (typeof mensagem !== 'string' || !mensagem.trim() || mensagem.length > 2000
      || typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return null;
    const result = await panel.chat(session, session.phone, { mensagem: mensagem.trim(), id });
    return typeof result?.resposta === 'string' && result.resposta.trim() ? { resposta: result.resposta } : null;
  }));
  app.post('/api/painel/agentes', answer(async (session, { agente }) => {
    if (!AGENTS.includes(agente)) return null;
    return await agents.run(session, await panel.snapshot(session, session.phone), agente);
  }));
  app.post('/api/painel', answer(async (session, body) => await panel.act(session, session.phone, body)));
  app.delete('/api/painel', answer(async (session) => {
    await panel.close(session);

    return { ok: true };
  }));
}

module.exports = { registerPanelRoutes };
