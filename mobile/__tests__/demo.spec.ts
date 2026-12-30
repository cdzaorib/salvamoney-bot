import { createDemoApi } from '@/lib/demo';

// A demonstração tem de ser honesta: números coerentes entre si, marcados como exemplo, e nenhuma
// conversa com servidor.
describe('modo demonstração', () => {
  const realFetch = globalThis.fetch;
  const now = () => new Date(2026, 8, 25, 12, 0, 0);

  beforeEach(() => {
    globalThis.fetch = jest.fn(() => {
      throw new Error('a demonstração não pode usar a rede');
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test('não fala com servidor nenhum', async () => {
    const demo = createDemoApi(now);

    await Promise.all([demo.me(), demo.plan(), demo.devices(), demo.activity(), demo.dashboard(), demo.expenses(null), demo.expenses('2026-08'), demo.sendMessage('oi', 'id-12345678'), demo.chatHistory(), demo.logout()]);

    expect(demo.isDemo).toBe(true);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    // Sem conta, não há conversa guardada: a demonstração não inventa uma.
    expect(await demo.chatHistory()).toEqual({ messages: [], stored: false });
  });

  test('os números fecham entre si', async () => {
    const demo = createDemoApi(now);
    const panel = await demo.dashboard();
    const month = await demo.expenses(null);
    const forecast = panel.livre?.previsao;

    expect(month.month).toBe('2026-09');
    expect(month.items.reduce((total, { cents }) => total + cents, 0)).toBe(month.totalCents);
    expect(panel.gastos?.totalCents).toBe(month.totalCents);
    expect(panel.gastos?.categorias.reduce((total, { cents }) => total + cents, 0)).toBe(month.totalCents);
    expect(month.items.every(({ cents }) => Number.isSafeInteger(cents) && cents > 0)).toBe(true);
    // Nenhum gasto com data no futuro.
    expect(month.items.every(({ date }) => date <= '2026-09-25')).toBe(true);

    expect(forecast).toBeTruthy();
    expect(panel.livre?.livreCents).toBe(forecast!.saldoDeHoje.cents - forecast!.compromissos.contasCents - forecast!.compromissos.metaCents);
    expect(forecast!.gastoAtePagamento!.cents).toBe(forecast!.gastoAtePagamento!.ritmoPorDiaCents * forecast!.dias);
    expect(forecast!.sobraNoPagamento!.cents).toBe(panel.livre!.livreCents! - forecast!.gastoAtePagamento!.cents);
    expect(forecast!.ate).toBe('2026-10-05');
    expect(forecast!.dias).toBe(10);
    // O que é estimativa está marcado como estimativa.
    expect(forecast!.gastoAtePagamento!.natureza).toBe('previsto');
    expect(forecast!.sobraNoPagamento!.natureza).toBe('previsto');
  });

  test('tudo que aparece está marcado como exemplo', async () => {
    const demo = createDemoApi(now);
    const panel = await demo.dashboard();
    const month = await demo.expenses('2026-07');

    expect(month.items.length).toBeGreaterThan(0);
    expect(month.items.every(({ description }) => description.includes('(exemplo)'))).toBe(true);
    expect(panel.metas?.comNome?.every(({ nome }) => nome.includes('(exemplo)'))).toBe(true);
    expect(panel.livre?.contas?.every(({ nome }) => nome.includes('(exemplo)'))).toBe(true);
    expect(panel.livre?.dicas?.join(' ')).toMatch(/inventados/);
    expect(panel.assinaturas?.length).toBeGreaterThan(0);
    expect(panel.assinaturas?.every(({ nome }) => nome.includes('(exemplo)'))).toBe(true);
    expect(panel.parcelas?.meses.flatMap(({ itens }) => itens).every(({ nome }) => nome.includes('(exemplo)'))).toBe(true);
    expect((await demo.me()).channels.whatsapp.linked).toBe(false);
    expect((await demo.plan()).enabled).toBe(false);
  });

  test('parcelas de exemplo fecham com o total, e nada na demonstração pede uma ação', async () => {
    const panel = await createDemoApi(now).dashboard();
    const months = panel.parcelas?.meses ?? [];

    expect(months.map(({ mes }) => mes)).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(months.reduce((total, { cents }) => total + cents, 0)).toBe(panel.parcelas?.totalCents);
    expect(months.every(({ cents, itens }) => itens.reduce((total, item) => total + item.cents, 0) === cents)).toBe(true);
    expect(months.map(({ itens }) => `${itens[0].numero}/${itens[0].total}`)).toEqual(['4/6', '5/6', '6/6']);
    // Casos para conferir e lugares sem categoria mudariam uma conta que não existe.
    expect(panel.revisar ?? []).toEqual([]);
    expect(panel.semCategoria ?? []).toEqual([]);
  });

  test('fora da janela de exemplo não há gastos, e o total é zero', async () => {
    const demo = createDemoApi(now);

    expect(await demo.expenses('2020-01')).toEqual({ items: [], month: '2020-01', totalCents: 0 });
    expect(await demo.expenses('2026-10')).toEqual({ items: [], month: '2026-10', totalCents: 0 });
  });

  test('a conversa diz que é demonstração em vez de fingir uma resposta', async () => {
    const { reply } = await createDemoApi(now).sendMessage('padaria 12', 'id-12345678');

    expect(reply).toMatch(/demonstração/);
    expect(reply).toMatch(/não há conta/);
    expect(reply).not.toMatch(/Anotei/);
  });

  test('o que mexeria em uma conta de verdade não existe na demonstração', async () => {
    const demo = createDemoApi(now);

    await expect(demo.exportCsv('2026-09')).rejects.toThrow();
    await expect(demo.act({ de: 'categoria', tipo: 'desfazer' })).rejects.toThrow();
    await expect(demo.removeDevice('demo')).rejects.toThrow();
    await expect(demo.startPairing('Celular')).rejects.toThrow();
    await expect(demo.claimPairing('a', 'b')).rejects.toThrow();
  });
});
