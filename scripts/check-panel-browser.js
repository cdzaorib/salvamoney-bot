'use strict';

// Smoke test on a real browser against only synthetic data. No production calls.
// npm install --no-save --package-lock=false playwright
// npx playwright install chromium
// node scripts/check-panel-browser.js
const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
const { chromium } = require('playwright');
const { registerPanelRoutes } = require('../src/panel/panel-routes');
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  const token = 'a'.repeat(43);
  let active = true;
  const snapshot = {
    nome: 'Ana', atualizadoEm: '2026-12-29T18:30:00Z', categorias: ['Alimentação', 'Transporte', 'Outros'],
    gastos: { mes: '2026-12', totalCents: 125450, categorias: [
      { nome: 'Alimentação', cents: 75000 }, { nome: 'Transporte', cents: 50450 },
    ] },
    livre: { titulo: 'Você tem *R$ 1.245,50* livres até o próximo salário.', livreCents: 124550,
      partes: [{ cents: 30000, nome: 'Contas', parte: 'contas' }, { cents: 40000, nome: 'Parcelas', parte: 'cartao' }],
      contas: [{ nome: 'Internet', cents: 15000, data: '2026-12-30', parte: 'contas' }],
      ritmo: 'Acompanhe seus compromissos.', dicas: ['Com base no saldo informado.'] },
    parcelas: { totalCents: 90000, meses: ['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05'].map((mes, i) =>
      ({ mes, cents: i < 3 ? 30000 : 0, itens: i < 3 ? [{ nome: 'Compra em parcelas', cents: 30000, fim: '2027-02', numero: i + 1, total: 3 }] : [] })), depois: null },
    metas: { mes: { alvoCents: 50000, totalCents: 20000 }, anuais: [], comNome: [] },
    assinaturas: [{ nome: 'Streaming', dia: 10, cents: 3990, grupo: 'assinatura', antesCents: 2990 }],
    revisar: [], semCategoria: [{ nome: 'Mercado', chave: 'mercado', compras: 2, cents: 10000 }],
    transacoes: { total: 3, itens: [
      { nome: 'Supermercado', data: '2026-12-28', categoria: 'Alimentação', cents: 23450, status: 'pago' },
      { nome: 'Uber', data: '2026-12-27', categoria: 'Transporte', cents: 3150, status: 'pago' },
      { nome: 'Conta dividida', data: '2026-12-29', categoria: 'Outros', cents: 2500, status: 'pendente' },
    ] },
  };
  const app = express();
  app.use(express.json());
  registerPanelRoutes({ app, panel: {
    sessionFor: async (secret) => active && secret === token ? { tag: 'ana-test', phone: '555TEST' } : null,
    snapshot: async () => snapshot,
    act: async (_session, _phone, body) => {
      if (body.tipo !== 'categoria') return null;
      snapshot.semCategoria = [];
      return { mensagem: 'Categoria salva.', painel: snapshot };
    },
    chat: async (session, phone, { mensagem, id }) => {
      assert.equal(session.tag, 'ana-test');
      assert.equal(phone, '555TEST');
      assert.match(id, /^[0-9a-f-]{36}$/i);
      return { resposta: mensagem === 'Quanto posso gastar?' ? 'Resposta sintética de teste.' : 'Mensagem sintética recebida.' };
    },
    close: async () => { active = false; },
  } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    fs.mkdirSync('panel-preview', { recursive: true });
    for (const viewport of [{ width: 1440, height: 920 }, { width: 390, height: 844 }]) {
      active = true;
      const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(url + '/painel#' + token);
      await page.getByRole('heading', { name: 'Olá, Ana.' }).waitFor();
      assert.equal(await page.evaluate(() => location.hash), '');
      await page.screenshot({path: path.join('panel-preview', 'dashboard-' + viewport.width + '.png'), fullPage: true});
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'dashboard horizontal overflow');
      await page.getByRole('button', { name: /Gastos/ }).click();
      await page.getByRole('heading', { name: 'Lançamentos do mês' }).waitFor();
      await page.getByRole('searchbox', { name: 'Buscar transação' }).fill('Uber');
      assert.equal(await page.getByText('Uber', {exact: true}).count(), 1);
      assert.equal(await page.getByText('Supermercado', {exact: true}).count(), 0);
      await page.getByRole('button', { name: /Compromissos/ }).click();
      await page.getByRole('heading', { name: 'Simular uma compra' }).waitFor();
      await page.getByLabel('À vista (R$)', { exact: true }).fill('100.00');
      await page.getByLabel('Nº de parcelas').fill('3');
      await page.getByLabel('Total parcelado (R$)').fill('103.01');
      assert.match(await page.locator('.sim-results').innerText(), /34,34/);
      await page.getByRole('button', { name: /Assistente/ }).click();
      await page.getByRole('heading', { name: 'Como posso ajudar?' }).waitFor();
      await page.getByRole('button', { name: 'Quanto posso gastar?' }).click();
      await page.getByRole('button', { name: 'Enviar' }).click();
      await page.getByText('Resposta sintética de teste.', { exact: true }).waitFor();
      await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
      await page.getByRole('button', { name: /Agentes/ }).first().click();
      await page.getByRole('button', { name: 'Analisar agora' }).first().click();
      await page.getByRole('heading', { name: 'Visão do orçamento' }).waitFor();
      assert.match(await page.locator('.agent-result').innerText(), /Análise local/);
      await page.screenshot({path: path.join('panel-preview', 'agents-' + viewport.width + '.png'), fullPage: true});
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'agents horizontal overflow');
      await page.getByRole('button', {name: 'Sair do painel'}).click();
      await page.getByRole('heading', { name: 'Painel fechado.' }).waitFor();
      assert.equal(await page.getByText('Ana · Minha conta', {exact: true}).count(), 0);
      assert.equal(errors.length, 0, errors.join('\n'));
      await page.close();
    }
    console.log('Painel verificado em desktop e mobile (dados sintéticos).');
  } finally {
    await browser?.close();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
