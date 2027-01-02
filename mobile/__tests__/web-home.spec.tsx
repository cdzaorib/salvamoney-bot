import type { ReactNode } from 'react';

import { BalanceSummary } from '@/components/balance-summary';
import type { FreeBalance } from '@/lib/types';

// O resumo do Início no navegador. Ele usa as tags da página, então o teste lê o HTML desenhado:
// `closed` é o que aparece sem tocar em "Ver conta"; `opened`, o que fica lá dentro.
jest.mock('@/components/ui', () => ({ NatureTag: () => null, Rich: ({ text }: { text: string }) => text }));

// Sem os tipos de react-dom no projeto, a assinatura usada fica escrita aqui.
const { renderToStaticMarkup } = jest.requireActual<{ renderToStaticMarkup(node: ReactNode): string }>('react-dom/server');

const WAITING = 'Achei *11 compras* no seu banco (R$ 578,76) que ainda não estão nos seus gastos. Na conversa, envie *conciliar banco* e depois *sim*.';
const SOURCE = 'Usei o saldo das suas contas no banco. Poupança e investimentos não entram.';
const free: FreeBalance = { contas: [], dicas: [WAITING, SOURCE], livreCents: 44702, partes: [], previsao: null };

const plain = (html: string) => html.replace(/<[^>]+>/g, '');

function draw(props: Parameters<typeof BalanceSummary>[0]) {
  const html = renderToStaticMarkup(<BalanceSummary {...props} />);
  const details = /<details>.*<\/details>/s.exec(html)?.[0] ?? '';

  return { closed: plain(html.replace(details, '')), opened: plain(details), tips: [...html.matchAll(/<div class="tip">(.*?)<\/div>/g)].map(([, tip]) => tip) };
}

describe('início no navegador', () => {
  test('compras do banco esperando o sim aparecem sem abrir a conta, e uma vez só', () => {
    const { closed, opened, tips } = draw({ bank: { comprasParaLancar: 11, paraLancarCents: 57876 }, free });

    expect(closed).toContain('11 compras');
    expect(closed).toContain('R$ 578,76');
    expect(closed).toMatch(/conciliar banco.*sim/);
    expect(opened).not.toContain('conciliar banco');
    expect(tips).toEqual([SOURCE]);
  });

  test('uma compra só: o aviso fala no singular', () => {
    const { closed } = draw({ bank: { comprasParaLancar: 1, paraLancarCents: 1290 }, free });

    expect(closed).toContain('1 compra');
    expect(closed).not.toContain('1 compras');
    expect(closed).toContain('Ainda não está nos seus gastos');
  });

  test('sem o valor livre calculado, o aviso do banco continua na tela', () => {
    const { closed } = draw({ bank: { comprasParaLancar: 2, paraLancarCents: 5000 }, free: { faltaDado: true } });

    expect(closed).toContain('A calcular');
    expect(closed).toContain('2 compras');
  });

  test('nada esperando no banco: nenhum cartão do banco', () => {
    for (const bank of [null, undefined, { comprasParaLancar: 0, paraLancarCents: 0 }]) {
      expect(draw({ bank, free: { ...free, dicas: [SOURCE] } }).closed).not.toContain('banco');
    }
  });

  test('cada dica fica no próprio bloco, sem grudar na seguinte', () => {
    const { tips } = draw({ bank: null, free: { ...free, dicas: [SOURCE, 'Outra dica.'] } });

    expect(tips).toEqual([SOURCE, 'Outra dica.']);
  });
});
