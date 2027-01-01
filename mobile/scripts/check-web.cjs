const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => console.error(error.message));
    await page.goto('http://127.0.0.1:8100/');
    await page.getByText('Ver demonstração', {exact:true}).click();
    const click = label => page.locator('.sm-nav').getByText(label,{exact:true}).first().click();
    for (const width of [375,390,430,768,1024,1440]) {
      await page.setViewportSize({width,height:900});
      for (const label of ['Assistentes','Amigos','Simular','Detalhes','Visão geral']) {
        await click(label);
        const overflow = await page.locator('.sm').evaluate(el=>el.scrollWidth-el.clientWidth);
        assert.ok(overflow<=1, label+' overflow '+overflow+'px at '+width);
      }
      const summary = page.locator('.balance summary');
      await summary.click();
      await page.getByText(/A separar · Sua meta/).waitFor();
      assert.ok(await page.locator('.balance').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await summary.click();
      if (width <= 390) {
        for (const tab of ['gastos', 'conversa', 'conta', 'inicio']) {
          await page.getByTestId('aba-'+tab).click();
          const screen = page.getByTestId('tela-'+tab);
          await screen.waitFor();
          assert.ok(await screen.evaluate(el => el.scrollWidth <= el.clientWidth + 1), tab+' at '+width);
        }
      }
      console.log('Painel OK', width);
    }
    await click('Simular');
    await page.locator('.sm input').first().fill('100,00');
    await page.locator('.sm select').selectOption('3');
    await page.getByText(/Primeira parcela de .*33,34/).waitFor();
    await page.getByRole('button',{name:'Ocultar valores'}).click();
    assert.equal(await page.locator('.sm-body').count(),0);
    await page.getByRole('button',{name:'Mostrar valores'}).click();
    await click('Visão geral');
    if (await page.locator('.legend button').count()) {
      await page.locator('.legend button').first().click();
      await page.getByText('Limpar filtro').click();
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode=1; });
