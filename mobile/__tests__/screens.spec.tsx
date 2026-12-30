import { act, render, renderHook, screen, userEvent, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { AppState } from 'react-native';

import ChatScreen from '@/app/conversa';
import AccountScreen from '@/app/conta';
import ExpensesScreen from '@/app/gastos';
import HomeScreen from '@/app/index';
import { REFRESH_AFTER_MS, useChat } from '@/lib/chat';
import { useSession } from '@/lib/session';
import type { Panel } from '@/lib/types';
import { usePanelActions } from '@/lib/use-panel-actions';

import { App, Providers, TOKEN_KEY, createFakeServer } from './helpers';

const mockVault = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  deleteItemAsync: jest.fn(async (key: string) => {
    mockVault.delete(key);
  }),
  getItemAsync: jest.fn(async (key: string) => mockVault.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockVault.set(key, value);
  }),
}));

const month = { categorias: [{ cents: 37135, nome: 'Alimentação' }, { cents: 2730, nome: 'Transporte' }], mes: '2026-09', totalCents: 39865 };
const forecast = {
  ate: '2026-10-05',
  compromissos: { contasCents: 18000, metaCents: 30000, natureza: 'informado' },
  dias: 10,
  gastoAtePagamento: { cents: 65000, diasDeHistorico: 28, natureza: 'previsto', ritmoPorDiaCents: 6500 },
  saldoDeHoje: { cents: 410135, natureza: 'observado' },
  sobraNoPagamento: { cents: 297135, natureza: 'previsto' },
};
const tick = (ms: number) => act(async () => {
  await jest.advanceTimersByTimeAsync(ms);
});

beforeEach(() => {
  mockVault.clear();
  mockVault.set(TOKEN_KEY, 'chave');
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('início', () => {
  test('sem renda informada, a tela diz o que falta e não mostra valor nenhum como livre', async () => {
    const server = createFakeServer();

    server.on('GET /dashboard', { json: { painel: { gastos: month, livre: { bancoFalhou: false, faltaDado: true }, nome: 'Ana' } } });
    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);

    expect(await screen.findByText(/Ainda não dá para calcular/)).toBeOnTheScreen();
    expect(screen.queryByTestId('valor-livre')).not.toBeOnTheScreen();
    expect(screen.queryByTestId('cartao-previsao')).not.toBeOnTheScreen();
    // O que é fato (os gastos anotados) continua aparecendo.
    expect(screen.getByTestId('total-mes')).toHaveTextContent('R$ 398,65');
  });

  test('previsão completa: cada número diz se foi visto no banco, informado ou estimado', async () => {
    const server = createFakeServer();

    server.on('GET /dashboard', { json: { painel: { gastos: month, livre: { dicas: [], livreCents: 362135, partes: [], previsao: forecast }, nome: 'Ana' } } });
    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);

    expect(await screen.findByTestId('valor-livre')).toHaveTextContent('R$ 3.621,35');
    expect(screen.getByText('visto no banco')).toBeOnTheScreen();
    expect(screen.getByText('informado por você')).toBeOnTheScreen();
    expect(screen.getAllByText('estimativa')).toHaveLength(2);
    expect(screen.getByTestId('sobra-prevista')).toHaveTextContent('R$ 2.971,35');
    expect(screen.getByText('É uma estimativa, não um saldo. Muda conforme você gasta.')).toBeOnTheScreen();
    // Contas e meta somadas pelo que o servidor mandou, em centavos.
    expect(screen.getByText('R$ 480,00')).toBeOnTheScreen();
  });

  test('sem histórico para estimar, a tela diz que não vai inventar', async () => {
    const server = createFakeServer();
    const partial = { ...forecast, compromissos: { contasCents: 0, metaCents: 0, natureza: 'informado' }, gastoAtePagamento: null, saldoDeHoje: { cents: 410135, natureza: 'calculado' }, sobraNoPagamento: null };

    server.on('GET /dashboard', { json: { painel: { gastos: month, livre: { livreCents: 410135, previsao: partial }, nome: 'Ana' } } });
    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);

    expect(await screen.findByText(/Não vou inventar um número/)).toBeOnTheScreen();
    expect(screen.queryByText('estimativa')).not.toBeOnTheScreen();
    expect(screen.queryByTestId('sobra-prevista')).not.toBeOnTheScreen();
    expect(screen.getByText('Nenhuma conta ou meta cadastrada até lá.')).toBeOnTheScreen();
    expect(screen.getByText('calculado')).toBeOnTheScreen();
  });

  test('previsão pela metade (só uma das duas partes da estimativa) não vira número na tela', async () => {
    const server = createFakeServer();

    server.on('GET /dashboard', { json: { painel: { gastos: month, livre: { livreCents: 410135, previsao: { ...forecast, sobraNoPagamento: null } }, nome: 'Ana' } } });
    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);

    expect(await screen.findByText(/Não vou inventar um número/)).toBeOnTheScreen();
    expect(screen.queryByText('R$ 650,00')).not.toBeOnTheScreen();
  });

  test('falha ao buscar: mensagem, botão de tentar de novo e nenhum número antigo ou inventado', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();
    let fail = true;

    server.on('GET /dashboard', () => (fail ? { json: { error: { code: 'internal', message: 'x' } }, status: 500 } : { json: { painel: { gastos: month, livre: { faltaDado: true }, nome: 'Ana' } } }));
    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);

    expect(await screen.findByText('O servidor teve um problema. Tente de novo daqui a pouco.')).toBeOnTheScreen();
    expect(screen.queryByText(/R\$/)).not.toBeOnTheScreen();

    fail = false;
    await user.press(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText('Olá, Ana')).toBeOnTheScreen();
  });
});

describe('início: ações', () => {
  const issue = {
    id: 'caso1',
    linhas: ['A) 25/09 · mercado · R$ 50,00 · anotado por você', 'B) 25/09 · mercado · R$ 50,00 · anotado por você'],
    opcoes: [{ acao: 'mesma', alvo: null, texto: 'É a mesma: deixe só um' }, { acao: 'diferente', alvo: null, texto: 'São gastos diferentes' }],
    titulo: 'Esse gasto está duas vezes?',
  };
  const place = { cents: 20000, chave: 'tv', compras: 1, nome: 'Tv' };
  const base = { categorias: ['Alimentação', 'Lazer', 'Outros'], gastos: month, livre: { faltaDado: true }, nome: 'Ana' };

  // Um servidor que guarda o painel: o que uma ação muda é o que a próxima busca devolve.
  function statefulServer(first: Record<string, unknown>, after: (body: any, current: Record<string, unknown>) => { mensagem: string; desfazer?: string; painel: Record<string, unknown> }) {
    const server = createFakeServer();
    let current = first;

    server.on('GET /dashboard', () => ({ json: { painel: current } }));
    server.on('POST /dashboard/actions', ({ body }) => {
      const result = after(body, current);

      current = result.painel;

      return { json: result };
    });

    return server;
  }

  test('resolver um caso de revisão: manda a escolha, mostra o painel que o servidor devolveu e deixa desfazer', async () => {
    const user = userEvent.setup();
    const before = { ...base, revisar: [issue] };
    const resolved = { ...base, gastos: { ...month, totalCents: 34865 }, revisar: [] };
    const server = statefulServer(before, (body) => (body.tipo === 'revisar'
      ? { desfazer: 'revisar', mensagem: 'Pronto: deixei só *um*.', painel: resolved }
      : { mensagem: 'Desfiz. Está como antes.', painel: before }));

    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);

    expect(await screen.findByText('Esse gasto está duas vezes?')).toBeOnTheScreen();
    expect(screen.getByTestId('total-mes')).toHaveTextContent('R$ 398,65');

    await user.press(screen.getByRole('button', { name: 'É a mesma: deixe só um' }));

    expect(await screen.findByTestId('aviso-acao')).toHaveTextContent('Pronto: deixei só um.', { exact: false });
    expect(server.to('POST /dashboard/actions')[0].body).toEqual({ acao: 'mesma', alvo: null, id: 'caso1', tipo: 'revisar' });
    expect(screen.getByTestId('total-mes')).toHaveTextContent('R$ 348,65');
    expect(screen.queryByTestId('cartao-revisar')).not.toBeOnTheScreen();

    await user.press(screen.getByRole('button', { name: 'Desfazer' }));

    expect(await screen.findByText('Desfiz. Está como antes.')).toBeOnTheScreen();
    expect(server.to('POST /dashboard/actions')[1].body).toEqual({ de: 'revisar', tipo: 'desfazer' });
    expect(screen.getByTestId('total-mes')).toHaveTextContent('R$ 398,65');
    expect(screen.getByTestId('cartao-revisar')).toBeOnTheScreen();
    // Depois de desfazer, não existe "desfazer o desfazer".
    expect(screen.queryByRole('button', { name: 'Desfazer' })).not.toBeOnTheScreen();
  });

  test('escolher a categoria de um lugar: só as categorias que o servidor mandou, e a chave certa vai no pedido', async () => {
    const user = userEvent.setup();
    const before = { ...base, semCategoria: [place] };
    const server = statefulServer(before, () => ({ desfazer: 'categoria', mensagem: '*Tv* fica em *Lazer*. As próximas compras também.', painel: { ...base, semCategoria: [] } }));

    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);

    expect(await screen.findByText('1 compra')).toBeOnTheScreen();
    // As categorias só aparecem depois de pedir.
    expect(screen.queryByRole('button', { name: 'Lazer' })).not.toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Escolher categoria' }));
    expect(screen.getAllByRole('button').map((button) => button.props.accessibilityLabel)).toEqual(expect.arrayContaining(['Alimentação', 'Lazer', 'Outros']));
    await user.press(screen.getByRole('button', { name: 'Lazer' }));

    expect(await screen.findByTestId('aviso-acao')).toHaveTextContent('Tv fica em Lazer. As próximas compras também.', { exact: false });
    expect(server.to('POST /dashboard/actions')[0].body).toEqual({ categoria: 'Lazer', chave: 'tv', tipo: 'categoria' });
    expect(screen.queryByTestId('cartao-sem-categoria')).not.toBeOnTheScreen();
  });

  test('ação que falha: a tela avisa e nada muda', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('GET /dashboard', { json: { painel: { ...base, revisar: [issue] } } });
    server.on('POST /dashboard/actions', { json: { error: { code: 'internal', message: 'x' } }, status: 500 });

    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);
    await user.press(await screen.findByRole('button', { name: 'São gastos diferentes' }));

    expect(await screen.findByText('O servidor teve um problema. Tente de novo daqui a pouco.')).toBeOnTheScreen();
    expect(screen.getByTestId('cartao-revisar')).toBeOnTheScreen();
    expect(screen.queryByTestId('aviso-acao')).not.toBeOnTheScreen();
    expect(screen.getByTestId('total-mes')).toHaveTextContent('R$ 398,65');
    // O botão volta a funcionar para uma nova tentativa.
    expect(screen.getByRole('button', { name: 'São gastos diferentes' })).toBeEnabled();
  });

  test('enquanto uma ação está em andamento, as outras esperam: nada de dois pedidos ao mesmo tempo', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();
    let release: (() => void) | undefined;

    server.on('GET /dashboard', { json: { painel: { ...base, revisar: [issue], semCategoria: [place] } } });
    server.on('POST /dashboard/actions', () => new Promise((resolve) => {
      release = () => resolve({ json: { mensagem: 'ok', painel: { ...base } } });
    }));

    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);
    await user.press(await screen.findByRole('button', { name: 'É a mesma: deixe só um' }));

    expect(screen.getByRole('button', { name: 'São gastos diferentes' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Escolher categoria' })).toBeDisabled();
    await user.press(screen.getByRole('button', { name: 'São gastos diferentes' }));
    expect(server.to('POST /dashboard/actions')).toHaveLength(1);

    await act(async () => {
      release?.();
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(await screen.findByTestId('aviso-acao')).toHaveTextContent('ok');
  });

  test('dois toques antes de a tela se redesenhar: só a primeira ação vai ao servidor', async () => {
    const server = createFakeServer();
    const received: Panel[] = [];
    let release: (() => void) | undefined;

    server.on('POST /dashboard/actions', () => new Promise((resolve) => {
      release = () => resolve({ json: { desfazer: 'revisar', mensagem: 'ok', painel: { nome: 'Ana' } } });
    }));

    const { result } = await renderHook(() => ({ actions: usePanelActions((panel) => received.push(panel)), session: useSession() }), {
      wrapper: ({ children }: { children: ReactNode }) => <Providers fetchImpl={server.fetchImpl}>{children}</Providers>,
    });

    await waitFor(() => expect(result.current.session.status).toBe('signedIn'));
    await act(async () => {
      void result.current.actions.run('a', { acao: 'mesma', id: 'caso1', tipo: 'revisar' });
      void result.current.actions.run('b', { acao: 'diferente', id: 'caso1', tipo: 'revisar' });
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(server.to('POST /dashboard/actions').map(({ body }) => body.acao)).toEqual(['mesma']);
    expect(result.current.actions.acting).toBe('a');

    await act(async () => {
      release?.();
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(received).toEqual([{ nome: 'Ana' }]);
    expect(result.current.actions.done).toEqual({ text: 'ok', undo: 'revisar' });
    // Nada fica preso: a próxima ação volta a funcionar, e as outras telas são avisadas da mudança.
    expect(result.current.actions.acting).toBe('');
    expect(result.current.session.dataVersion).toBe(1);

    await act(async () => {
      void result.current.actions.run('c', { de: 'revisar', tipo: 'desfazer' });
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(server.to('POST /dashboard/actions')).toHaveLength(2);
  });

  test('parcelas e gastos que se repetem aparecem com os valores do servidor', async () => {
    const server = createFakeServer();

    server.on('GET /dashboard', {
      json: {
        painel: {
          ...base,
          assinaturas: [
            { antesCents: 3990, cents: 4490, dia: 10, grupo: 'assinatura', nome: 'Vídeo', varia: false },
            { antesCents: null, cents: 18000, dia: null, grupo: 'conta', nome: 'Luz', varia: true },
          ],
          parcelas: {
            depois: { ate: '2027-02', cents: 40000 },
            meses: [
              { cents: 20000, itens: [{ cents: 20000, fim: '2027-02', nome: 'tv', numero: 1, total: 6 }], mes: '2026-09' },
              { cents: 0, itens: [], mes: '2026-10' },
            ],
            totalCents: 60000,
          },
        },
      },
    });

    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);

    expect(await screen.findByText('Parcelas a vencer')).toBeOnTheScreen();
    expect(screen.getByText('R$ 600,00')).toBeOnTheScreen();
    expect(screen.getByText('tv 1/6')).toBeOnTheScreen();
    expect(screen.getByText('Depois, até fevereiro de 2027')).toBeOnTheScreen();
    // Mês sem parcela não vira linha de R$ 0,00.
    expect(screen.queryByText('outubro de 2026')).not.toBeOnTheScreen();
    expect(screen.getByText('todo dia 10 · antes era R$ 39,90')).toBeOnTheScreen();
    expect(screen.getByText('o valor varia')).toBeOnTheScreen();
    expect(screen.getByText('R$ 44,90')).toBeOnTheScreen();
  });

  test('sem nada para conferir, sem parcela e sem recorrente, esses cartões não aparecem', async () => {
    const server = createFakeServer();

    server.on('GET /dashboard', { json: { painel: { ...base, assinaturas: [], parcelas: { depois: null, meses: [{ cents: 0, itens: [], mes: '2026-09' }], totalCents: 0 }, revisar: [], semCategoria: [] } } });
    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);

    expect(await screen.findByTestId('cartao-mes')).toBeOnTheScreen();

    for (const card of ['cartao-revisar', 'cartao-sem-categoria', 'cartao-parcelas', 'cartao-recorrentes', 'aviso-acao']) {
      expect(screen.queryByTestId(card)).not.toBeOnTheScreen();
    }
  });

  test('depois de uma mensagem respondida na conversa, o Início busca os números de novo sem piscar', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();
    let total = 39865;

    server.on('GET /dashboard', () => ({ json: { painel: { ...base, gastos: { ...month, totalCents: total } } } }));
    server.on('POST /chat/messages', () => {
      total += 1200;

      return { json: { duplicate: false, reply: '✅ Anotei' } };
    });

    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /><ChatScreen /></App>);

    expect(await screen.findByTestId('total-mes')).toHaveTextContent('R$ 398,65');
    await user.type(screen.getByLabelText('Mensagem para o SalvaMoney'), 'padaria 12');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));
    await screen.findByTestId('resposta');

    await waitFor(() => expect(screen.getByTestId('total-mes')).toHaveTextContent('R$ 410,65'));
    expect(server.to('GET /dashboard')).toHaveLength(2);
    // A busca em silêncio não troca a tela pelo aviso de carregando.
    expect(screen.queryByLabelText('Carregando…')).not.toBeOnTheScreen();
  });
});

describe('demonstração', () => {
  test('toda tela da demonstração mostra o aviso de números inventados e não usa a rede', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    mockVault.clear();

    for (const element of [<HomeScreen key="a" />, <ExpensesScreen key="b" />, <ChatScreen key="c" />, <AccountScreen key="d" />]) {
      const view = await render(<App fetchImpl={server.fetchImpl}>{element}</App>);

      await user.press(await screen.findByRole('button', { name: 'Ver demonstração' }));
      expect(await screen.findByText('Demonstração: todos os números desta tela são inventados.')).toBeOnTheScreen();
      await view.unmount();
    }

    expect(server.calls).toHaveLength(0);
  });
});

describe('gastos', () => {
  test('o total é o do servidor, e o mês atual é o que o servidor disser', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('GET /expenses', ({ path }) => (path.includes('month=2026-08')
      ? { json: { items: [], month: '2026-08', totalCents: 0 } }
      : {
        json: {
          items: [
            { category: 'Alimentação', cents: 4590, createdAt: '', date: '2026-09-25', description: 'mercado', id: 'a', source: 'texto' },
            { category: 'Transporte', cents: 2730, createdAt: '', date: '2026-09-12', description: 'corrida', id: 'b', source: 'banco' },
          ],
          month: '2026-09',
          // De propósito diferente da soma dos itens: a tela mostra o total do servidor, não refaz a conta.
          totalCents: 9999,
        },
      }));

    await render(<App fetchImpl={server.fetchImpl}><ExpensesScreen /></App>);

    expect(await screen.findByText('mercado')).toBeOnTheScreen();
    expect(screen.getByTestId('mes-atual')).toHaveTextContent('setembro de 2026');
    expect(screen.getByTestId('total-gastos')).toHaveTextContent('R$ 99,99');
    expect(screen.getByText('12/09 · Transporte · veio do banco')).toBeOnTheScreen();
    expect(screen.getByText('25/09 · Alimentação')).toBeOnTheScreen();
    expect(server.calls[0].path).toBe('/expenses');
    // Não dá para avançar além do mês atual do servidor.
    expect(screen.getByTestId('mes-seguinte')).toBeDisabled();

    await user.press(screen.getByTestId('mes-anterior'));
    expect(await screen.findByText('Nenhum gasto anotado em agosto de 2026.')).toBeOnTheScreen();
    expect(screen.getByTestId('total-gastos')).toHaveTextContent('R$ 0,00');
    expect(server.calls.at(-1)?.path).toBe('/expenses?month=2026-08');
  });
});

describe('conversa', () => {
  test('envia com um identificador por mensagem e mostra a resposta com os destaques', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('POST /chat/messages', { json: { duplicate: false, reply: '✅ Anotei: *padaria* — R$ 12,00' } });
    await render(<App fetchImpl={server.fetchImpl}><ChatScreen /></App>);

    const send = await screen.findByRole('button', { name: 'Enviar' });

    // Mensagem vazia não é enviada.
    expect(send).toBeDisabled();
    await user.type(screen.getByLabelText('Mensagem para o SalvaMoney'), '  padaria 12  ');
    await user.press(send);

    expect(await screen.findByTestId('resposta')).toHaveTextContent('✅ Anotei: padaria — R$ 12,00');
    expect(screen.getByTestId('minha-mensagem')).toHaveTextContent('padaria 12');
    expect(server.to('POST /chat/messages')).toHaveLength(1);
    expect(server.to('POST /chat/messages')[0].body.text).toBe('padaria 12');
    expect(server.to('POST /chat/messages')[0].body.clientMessageId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(server.to('POST /chat/messages')[0].headers.Authorization).toBe('Bearer chave');
    expect(screen.getByLabelText('Mensagem para o SalvaMoney')).toHaveDisplayValue('');
  });

  test('falhou no envio: tentar de novo repete o MESMO identificador, para o servidor não processar duas vezes', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();
    let online = false;

    server.on('POST /chat/messages', { json: { duplicate: true, reply: '✅ Anotei: uber — R$ 20,00' } });

    const fetchImpl = async (url: string, init?: RequestInit) => {
      if (!online) {
        // O pedido pode ter chegado ao servidor antes de a rede cair: por isso o identificador se repete.
        await server.fetchImpl(url, init);
        throw new TypeError('Network request failed');
      }

      return server.fetchImpl(url, init);
    };

    await render(<App fetchImpl={fetchImpl}><ChatScreen /></App>);
    await user.type(await screen.findByLabelText('Mensagem para o SalvaMoney'), 'uber 20');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));

    expect(await screen.findByText('Sem conexão com o servidor. Confira a internet e tente de novo.')).toBeOnTheScreen();
    expect(screen.queryByTestId('resposta')).not.toBeOnTheScreen();

    online = true;
    await user.press(screen.getByText('Tentar de novo'));

    expect(await screen.findByTestId('resposta')).toHaveTextContent('✅ Anotei: uber — R$ 20,00');
    expect(server.to('POST /chat/messages')).toHaveLength(2);
    expect(server.to('POST /chat/messages')[1].body).toEqual(server.to('POST /chat/messages')[0].body);
    expect(screen.queryByText('Tentar de novo')).not.toBeOnTheScreen();
    // A mensagem da pessoa aparece uma vez só.
    expect(screen.getAllByTestId('minha-mensagem')).toHaveLength(1);
  });

  test('a tentativa anterior parou no meio no servidor: a mensagem continua como não enviada, sem dizer que já foi processada', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();
    let stuck = true;

    server.on('POST /chat/messages', () => (stuck
      ? { headers: { 'retry-after': '120' }, json: { error: { code: 'in_progress', message: 'x' } }, status: 503 }
      : { json: { duplicate: false, reply: '✅ Anotei: *padaria* — R$ 12,50' } }));
    await render(<App fetchImpl={server.fetchImpl}><ChatScreen /></App>);
    await user.type(await screen.findByLabelText('Mensagem para o SalvaMoney'), 'padaria 12,50');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));

    expect(await screen.findByText(/A tentativa anterior dessa mensagem não terminou/)).toBeOnTheScreen();
    expect(screen.queryByText(/já tinha sido recebida antes/)).not.toBeOnTheScreen();
    expect(screen.queryByTestId('resposta')).not.toBeOnTheScreen();

    // Mais tarde, a mesma mensagem (mesmo identificador) é aceita.
    stuck = false;
    await user.press(screen.getByText('Tentar de novo'));

    expect(await screen.findByTestId('resposta')).toHaveTextContent('✅ Anotei: padaria — R$ 12,50');
    expect(server.to('POST /chat/messages')[1].body).toEqual(server.to('POST /chat/messages')[0].body);
    expect(screen.getAllByTestId('minha-mensagem')).toHaveLength(1);
  });

  test('mensagem que o servidor já tinha processado antes de reiniciar vira um aviso, não uma resposta inventada', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('POST /chat/messages', { json: { error: { code: 'duplicate', message: 'x' } }, status: 409 });
    await render(<App fetchImpl={server.fetchImpl}><ChatScreen /></App>);
    await user.type(await screen.findByLabelText('Mensagem para o SalvaMoney'), 'padaria 12');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));

    expect(await screen.findByTestId('nota')).toHaveTextContent(/já tinha sido recebida antes/);
    expect(screen.queryByTestId('resposta')).not.toBeOnTheScreen();
  });

  test('enquanto uma resposta não chega, outra mensagem não sai', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();
    let release: (() => void) | undefined;

    server.on('POST /chat/messages', () => new Promise((resolve) => {
      release = () => resolve({ json: { duplicate: false, reply: 'ok' } });
    }));
    await render(<App fetchImpl={server.fetchImpl}><ChatScreen /></App>);

    const field = await screen.findByLabelText('Mensagem para o SalvaMoney');

    await user.type(field, 'primeira');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));
    await user.type(field, 'segunda');

    expect(await screen.findByText('Respondendo…')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeDisabled();
    await user.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(server.to('POST /chat/messages')).toHaveLength(1);

    await act(async () => {
      release?.();
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(await screen.findByTestId('resposta')).toHaveTextContent('ok');
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeEnabled();
  });

  test('dois envios seguidos por baixo da tela: só o primeiro existe, e nada fica preso em "enviando"', async () => {
    const server = createFakeServer();
    let release: (() => void) | undefined;

    server.on('POST /chat/messages', () => new Promise((resolve) => {
      release = () => resolve({ json: { duplicate: false, reply: 'ok' } });
    }));

    const { result } = await renderHook(() => ({ chat: useChat(), dataVersion: useSession().dataVersion, status: useSession().status }), {
      wrapper: ({ children }: { children: ReactNode }) => <Providers fetchImpl={server.fetchImpl}>{children}</Providers>,
    });

    await waitFor(() => expect(result.current.status).toBe('signedIn'));
    await act(async () => {
      result.current.chat.send('primeira');
      result.current.chat.send('segunda');
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(server.to('POST /chat/messages')).toHaveLength(1);
    expect(result.current.chat.messages.map(({ text }) => text)).toEqual(['primeira']);

    await act(async () => {
      release?.();
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(result.current.chat.messages.map(({ from, state, text }) => [from, state, text])).toEqual([['me', 'sent', 'primeira'], ['bot', undefined, 'ok']]);
    expect(result.current.chat.busy).toBe(false);
    // Uma mensagem respondida avisa as outras telas de que os números podem ter mudado.
    expect(result.current.dataVersion).toBe(1);
  });

  test('ao abrir, mostra a conversa recente da conta (do WhatsApp e do aplicativo) e continua a partir dela', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('GET /chat/messages', {
      json: {
        messages: [
          { at: '2026-09-25T14:00:00.000Z', from: 'me', text: 'gastei 30 no mercado' },
          { at: '2026-09-25T14:00:00.000Z', from: 'bot', text: '✅ Anotei: *mercado* — R$ 30,00 (Alimentação)' },
        ],
        stored: true,
      },
    });
    server.on('POST /chat/messages', { json: { duplicate: false, reply: 'Até agora, R$ 30,00 neste mês.' } });
    await render(<App fetchImpl={server.fetchImpl}><ChatScreen /></App>);

    // O que foi dito antes (no WhatsApp) aparece, na ordem, com os destaques do texto.
    expect(await screen.findByTestId('conversa-anterior')).toHaveTextContent('conversa recente', { exact: false });
    expect(screen.getByTestId('minha-mensagem')).toHaveTextContent('gastei 30 no mercado');
    expect(screen.getByTestId('resposta')).toHaveTextContent('✅ Anotei: mercado — R$ 30,00 (Alimentação)');
    expect(screen.queryByTestId('conversa-vazia')).not.toBeOnTheScreen();
    // Mensagem antiga não tem nova tentativa: ela não é enviada de novo.
    expect(screen.queryByText('Tentar de novo')).not.toBeOnTheScreen();
    expect(server.to('GET /chat/messages')).toHaveLength(1);
    expect(server.to('GET /chat/messages')[0].headers.Authorization).toBe('Bearer chave');
    expect(server.to('POST /chat/messages')).toHaveLength(0);

    // A conversa continua daí: a mensagem nova entra depois do aviso, e a antiga não é reenviada.
    await user.type(screen.getByLabelText('Mensagem para o SalvaMoney'), 'quanto gastei?');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));

    await waitFor(() => expect(screen.getAllByTestId('resposta')).toHaveLength(2));
    expect(screen.getAllByTestId('minha-mensagem').map((node) => node).length).toBe(2);
    expect(screen.getAllByTestId('resposta')[1]).toHaveTextContent('Até agora, R$ 30,00 neste mês.');
    expect(server.to('POST /chat/messages')).toHaveLength(1);
    expect(server.to('POST /chat/messages')[0].body.text).toBe('quanto gastei?');
    // Depois da resposta, o aplicativo confere se o servidor ainda guarda a conversa que está na tela.
    // Ele guarda (a resposta é a mesma do começo): nada muda, e nenhuma mensagem aparece duas vezes.
    await waitFor(() => expect(server.to('GET /chat/messages')).toHaveLength(2));
    expect(screen.getAllByTestId('minha-mensagem')).toHaveLength(2);
    expect(screen.getByTestId('conversa-anterior')).toBeOnTheScreen();
  });

  test('apagar a memória pelo aplicativo: a conversa guardada sai da tela logo depois da resposta', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('GET /chat/messages', { json: { messages: [{ at: '2026-09-25T14:00:00.000Z', from: 'me', text: 'gastei 30 no mercado' }, { at: '2026-09-25T14:00:01.000Z', from: 'bot', text: 'Anotei: mercado, R$ 30,00' }], stored: true } });
    server.on('POST /chat/messages', () => {
      // O servidor apagou a conversa guardada ao atender este pedido.
      server.on('GET /chat/messages', { json: { messages: [], stored: true } });

      return { json: { duplicate: false, reply: 'Memória apagada.' } };
    });
    await render(<App fetchImpl={server.fetchImpl}><ChatScreen /></App>);

    expect(await screen.findByText('gastei 30 no mercado')).toBeOnTheScreen();
    await user.type(screen.getByLabelText('Mensagem para o SalvaMoney'), 'apagar memória');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));

    expect(await screen.findByText('Memória apagada.')).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText('gastei 30 no mercado')).not.toBeOnTheScreen());
    expect(screen.queryByTestId('conversa-anterior')).not.toBeOnTheScreen();
    // O que a pessoa acabou de escrever aqui continua na tela.
    expect(screen.getByTestId('minha-mensagem')).toHaveTextContent('apagar memória');
  });

  test('desligar a memória pelo aplicativo: a conversa guardada sai da tela; sem conversa guardada na tela, não há o que conferir', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('GET /chat/messages', { json: { messages: [{ at: '2026-09-25T14:00:00.000Z', from: 'bot', text: 'conversa de antes' }], stored: true } });
    server.on('POST /chat/messages', () => {
      server.on('GET /chat/messages', { json: { messages: [], stored: false } });

      return { json: { duplicate: false, reply: 'Memória desligada.' } };
    });
    await render(<App fetchImpl={server.fetchImpl}><ChatScreen /></App>);

    expect(await screen.findByText('conversa de antes')).toBeOnTheScreen();
    await user.type(screen.getByLabelText('Mensagem para o SalvaMoney'), 'desligar memória');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));

    expect(await screen.findByText('Memória desligada.')).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByText('conversa de antes')).not.toBeOnTheScreen());
    expect(server.to('GET /chat/messages')).toHaveLength(2);

    // Agora não há mais conversa guardada na tela: a mensagem seguinte não gera outra conferência.
    server.on('POST /chat/messages', { json: { duplicate: false, reply: 'ok' } });
    await user.type(screen.getByLabelText('Mensagem para o SalvaMoney'), 'oi');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(await screen.findByText('ok')).toBeOnTheScreen();
    await tick(0);
    expect(server.to('GET /chat/messages')).toHaveLength(2);
  });

  test('conversa recente: a ordem é a do servidor, com o aviso entre o que é antigo e o que é novo', async () => {
    const server = createFakeServer();
    let release: (() => void) | undefined;

    server.on('GET /chat/messages', { json: { messages: [{ at: '2026-09-25T14:00:00.000Z', from: 'me', text: 'antiga' }, { at: '2026-09-25T14:00:01.000Z', from: 'bot', text: 'resposta antiga' }], stored: true } });
    server.on('POST /chat/messages', () => new Promise((resolve) => {
      release = () => resolve({ json: { duplicate: false, reply: 'resposta nova' } });
    }));

    const { result } = await renderHook(() => ({ chat: useChat(), status: useSession().status }), {
      wrapper: ({ children }: { children: ReactNode }) => <Providers fetchImpl={server.fetchImpl}>{children}</Providers>,
    });

    await waitFor(() => expect(result.current.chat.history).toBe('ready'));
    expect(result.current.chat.earlier).toBe(2);
    expect(result.current.chat.messages.map(({ from, state, text }) => [from, state, text])).toEqual([['me', undefined, 'antiga'], ['bot', undefined, 'resposta antiga']]);

    // A mensagem antiga não pode ser tentada de novo: reenviar repetiria um gasto que já existe.
    await act(async () => {
      result.current.chat.retry(result.current.chat.messages[0].id);
      result.current.chat.retry(result.current.chat.messages[1].id);
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(server.to('POST /chat/messages')).toHaveLength(0);
    expect(result.current.chat.busy).toBe(false);

    await act(async () => {
      result.current.chat.send('nova');
      await jest.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      release?.();
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(result.current.chat.earlier).toBe(2);
    expect(result.current.chat.messages.map(({ text }) => text)).toEqual(['antiga', 'resposta antiga', 'nova', 'resposta nova']);
    expect(server.to('POST /chat/messages')).toHaveLength(1);
  });

  test('sem conta aberta, a conversa recente não é pedida ao servidor', async () => {
    const server = createFakeServer();

    mockVault.clear();
    server.on('GET /chat/messages', { json: { messages: [{ at: '2026-09-25T14:00:00.000Z', from: 'me', text: 'de outra pessoa' }], stored: true } });

    const { result } = await renderHook(() => ({ chat: useChat(), status: useSession().status }), {
      wrapper: ({ children }: { children: ReactNode }) => <Providers fetchImpl={server.fetchImpl}>{children}</Providers>,
    });

    await waitFor(() => expect(result.current.status).toBe('signedOut'));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(result.current.chat.history).toBe('off');
    expect(result.current.chat.messages).toEqual([]);
    expect(server.calls).toHaveLength(0);
  });

  describe('ao voltar para o aplicativo', () => {
    const OLD = [{ at: '2026-09-25T14:00:00.000Z', from: 'me', text: 'gastei 30 no mercado' }, { at: '2026-09-25T14:00:01.000Z', from: 'bot', text: 'Anotei: mercado, R$ 30,00' }];
    const FROM_WHATSAPP = [...OLD, { at: '2026-09-25T15:00:00.000Z', from: 'me', text: 'uber 25 (dito no WhatsApp)' }, { at: '2026-09-25T15:00:01.000Z', from: 'bot', text: 'Anotei: uber, R$ 25,00' }];
    const texts = (list: { text: string }[]) => list.map(({ text }) => text);

    // O aplicativo foi para o fundo (a pessoa abriu o WhatsApp, por exemplo) e voltou depois de `ms`.
    async function leaveAndReturn(ms: number) {
      const calls = (AppState.addEventListener as jest.Mock).mock.calls.filter(([type]) => type === 'change');
      const handler = calls[calls.length - 1][1] as (state: string) => void;

      await act(async () => {
        handler('inactive');
        handler('background');
        await jest.advanceTimersByTimeAsync(ms);
        handler('active');
        await jest.advanceTimersByTimeAsync(0);
      });
    }

    async function open(server: ReturnType<typeof createFakeServer>) {
      const { result } = await renderHook(() => useChat(), {
        wrapper: ({ children }: { children: ReactNode }) => <Providers fetchImpl={server.fetchImpl}>{children}</Providers>,
      });

      await waitFor(() => expect(result.current.history).not.toBe('loading'));

      return result;
    }

    async function write(result: Awaited<ReturnType<typeof open>>, text: string) {
      await act(async () => {
        result.current.send(text);
        await jest.advanceTimersByTimeAsync(0);
      });
    }

    test('sem ter escrito nada aqui: a conversa é buscada de novo e mostra o que foi dito no WhatsApp nesse meio tempo', async () => {
      const server = createFakeServer();

      server.on('GET /chat/messages', { json: { messages: OLD, stored: true } });

      const result = await open(server);

      expect(texts(result.current.messages)).toEqual(texts(OLD));

      server.on('GET /chat/messages', { json: { messages: FROM_WHATSAPP, stored: true } });
      await leaveAndReturn(20 * 1000);

      expect(server.to('GET /chat/messages')).toHaveLength(2);
      expect(texts(result.current.messages)).toEqual(texts(FROM_WHATSAPP));
      expect(result.current.earlier).toBe(4);
    });

    test('logo depois de ter escrito aqui: a conversa da tela fica como está, sem repetir mensagem', async () => {
      const server = createFakeServer();

      server.on('GET /chat/messages', { json: { messages: OLD, stored: true } });
      server.on('POST /chat/messages', { json: { duplicate: false, reply: 'Resumo:\n• Mercado: R$ 30,00\n• Total: R$ 30,00' } });

      const result = await open(server);

      await write(result, 'resumo');
      // O servidor guarda uma cópia resumida do que foi dito aqui: sem as quebras de linha.
      server.on('GET /chat/messages', { json: { messages: [...OLD, { at: '2026-09-25T15:00:00.000Z', from: 'me', text: 'resumo' }, { at: '2026-09-25T15:00:01.000Z', from: 'bot', text: 'Resumo: • Mercado: R$ 30,00 • Total: R$ 30,00' }], stored: true } });
      const before = server.to('GET /chat/messages').length;

      await leaveAndReturn(4 * 60 * 1000);

      expect(server.to('GET /chat/messages')).toHaveLength(before + 1);
      expect(texts(result.current.messages)).toEqual([...texts(OLD), 'resumo', 'Resumo:\n• Mercado: R$ 30,00\n• Total: R$ 30,00']);
      expect(result.current.earlier).toBe(2);
    });

    test('depois de mais de cinco minutos fora: a tela passa a mostrar a conversa do servidor, com o que foi dito nos dois canais', async () => {
      const server = createFakeServer();

      server.on('GET /chat/messages', { json: { messages: OLD, stored: true } });
      server.on('POST /chat/messages', { json: { duplicate: false, reply: 'Até agora, R$ 30,00.' } });

      const result = await open(server);

      await write(result, 'quanto gastei?');

      const everything = [...OLD, { at: '2026-09-25T15:00:00.000Z', from: 'me', text: 'quanto gastei?' }, { at: '2026-09-25T15:00:01.000Z', from: 'bot', text: 'Até agora, R$ 30,00.' },
        { at: '2026-09-25T15:04:00.000Z', from: 'me', text: 'uber 25 (dito no WhatsApp)' }, { at: '2026-09-25T15:04:01.000Z', from: 'bot', text: 'Anotei: uber, R$ 25,00' }];

      server.on('GET /chat/messages', { json: { messages: everything, stored: true } });
      await leaveAndReturn(REFRESH_AFTER_MS);

      // Cada mensagem uma vez só, na ordem do servidor.
      expect(texts(result.current.messages)).toEqual(texts(everything));
      expect(result.current.earlier).toBe(6);

      // A partir daí, nada foi escrito aqui: uma volta rápida já traz o que foi dito no WhatsApp.
      const more = [...everything, { at: '2026-09-25T15:20:00.000Z', from: 'me', text: 'farmácia 18 (dito no WhatsApp)' }];

      server.on('GET /chat/messages', { json: { messages: more, stored: true } });
      await leaveAndReturn(1000);
      expect(texts(result.current.messages)).toEqual(texts(more));

      // E depois de escrever aqui, uma volta rápida não troca mais nada.
      await write(result, 'e hoje?');
      await leaveAndReturn(1000);
      expect(texts(result.current.messages)).toEqual([...texts(more), 'e hoje?', 'Até agora, R$ 30,00.']);
    });

    test('com uma mensagem esperando nova tentativa, nada é trocado: ela não some da tela', async () => {
      const server = createFakeServer();

      server.on('GET /chat/messages', { json: { messages: OLD, stored: true } });
      server.on('POST /chat/messages', { json: { error: { code: 'internal', message: 'x' } }, status: 500 });

      const result = await open(server);

      await write(result, 'padaria 12');
      expect(result.current.messages[2]).toMatchObject({ state: 'failed', text: 'padaria 12' });

      server.on('GET /chat/messages', { json: { messages: FROM_WHATSAPP, stored: true } });
      await leaveAndReturn(60 * 60 * 1000);

      expect(texts(result.current.messages)).toEqual([...texts(OLD), 'padaria 12']);
      expect(result.current.messages[2].state).toBe('failed');

      // A nova tentativa continua valendo, com o mesmo identificador.
      server.on('POST /chat/messages', { json: { duplicate: false, reply: 'Anotei: padaria, R$ 12,00' } });
      await act(async () => {
        result.current.retry(result.current.messages[2].id);
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(server.to('POST /chat/messages')[1].body).toEqual(server.to('POST /chat/messages')[0].body);
      expect(result.current.messages[2].state).toBe('sent');
    });

    test('enquanto uma resposta não chega, a volta ao aplicativo não troca a conversa nem perde a resposta', async () => {
      const server = createFakeServer();
      let release: (() => void) | undefined;

      server.on('GET /chat/messages', { json: { messages: OLD, stored: true } });
      server.on('POST /chat/messages', () => new Promise((resolve) => {
        release = () => resolve({ json: { duplicate: false, reply: 'resposta que demorou' } });
      }));

      const result = await open(server);

      await write(result, 'pergunta demorada');
      server.on('GET /chat/messages', { json: { messages: FROM_WHATSAPP, stored: true } });
      await leaveAndReturn(REFRESH_AFTER_MS * 2);

      expect(texts(result.current.messages)).toEqual([...texts(OLD), 'pergunta demorada']);

      await act(async () => {
        release?.();
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(texts(result.current.messages)).toEqual([...texts(OLD), 'pergunta demorada', 'resposta que demorou']);
      expect(result.current.busy).toBe(false);
    });

    test('o servidor deixou de guardar a conversa (a pessoa desligou a memória): o que veio dele sai da tela, o que foi escrito aqui fica', async () => {
      const server = createFakeServer();

      server.on('GET /chat/messages', { json: { messages: OLD, stored: true } });
      server.on('POST /chat/messages', { json: { duplicate: false, reply: 'Memória desligada.' } });

      const result = await open(server);

      await write(result, 'desligar memória');
      server.on('GET /chat/messages', { json: { messages: [], stored: false } });
      await leaveAndReturn(1000);

      expect(result.current.history).toBe('off');
      expect(result.current.earlier).toBe(0);
      expect(texts(result.current.messages)).toEqual(['desligar memória', 'Memória desligada.']);
    });

    test('a busca falha na volta: a tela fica como estava, sem aviso de erro', async () => {
      const server = createFakeServer();

      server.on('GET /chat/messages', { json: { messages: OLD, stored: true } });

      const result = await open(server);

      server.on('GET /chat/messages', { json: { error: { code: 'internal', message: 'x' } }, status: 500 });
      await leaveAndReturn(REFRESH_AFTER_MS);

      expect(result.current.history).toBe('ready');
      expect(texts(result.current.messages)).toEqual(texts(OLD));

      // E a busca seguinte volta a funcionar (uma falha não deixa a busca presa).
      server.on('GET /chat/messages', { json: { messages: FROM_WHATSAPP, stored: true } });
      await leaveAndReturn(1000);
      expect(texts(result.current.messages)).toEqual(texts(FROM_WHATSAPP));
    });

    test('a conversa recente chega depois de a pessoa já ter escrito: não entra na tela, para a mensagem não aparecer duas vezes', async () => {
      const server = createFakeServer();
      let arrive: (() => void) | undefined;

      server.on('GET /chat/messages', () => new Promise((resolve) => {
        arrive = () => resolve({ json: { messages: [...OLD, { at: '2026-09-25T15:00:00.000Z', from: 'me', text: 'padaria 12' }, { at: '2026-09-25T15:00:01.000Z', from: 'bot', text: 'Anotei: padaria, R$ 12,00' }], stored: true } });
      }));
      server.on('POST /chat/messages', { json: { duplicate: false, reply: 'Anotei: padaria, R$ 12,00' } });

      const { result } = await renderHook(() => ({ chat: useChat(), status: useSession().status }), {
        wrapper: ({ children }: { children: ReactNode }) => <Providers fetchImpl={server.fetchImpl}>{children}</Providers>,
      });

      await waitFor(() => expect(result.current.status).toBe('signedIn'));
      expect(result.current.chat.history).toBe('loading');

      await act(async () => {
        result.current.chat.send('padaria 12');
        await jest.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        arrive?.();
        await jest.advanceTimersByTimeAsync(0);
      });

      expect(result.current.chat.history).toBe('ready');
      expect(result.current.chat.earlier).toBe(0);
      expect(texts(result.current.chat.messages)).toEqual(['padaria 12', 'Anotei: padaria, R$ 12,00']);
    });

    test('a conversa pedida por uma sessão não entra na tela depois que a pessoa saiu dela', async () => {
      const server = createFakeServer();
      let arrive: (() => void) | undefined;

      server.on('GET /chat/messages', () => new Promise((resolve) => {
        arrive = () => resolve({ json: { messages: OLD, stored: true } });
      }));

      const { result } = await renderHook(() => ({ chat: useChat(), session: useSession() }), {
        wrapper: ({ children }: { children: ReactNode }) => <Providers fetchImpl={server.fetchImpl}>{children}</Providers>,
      });

      await waitFor(() => expect(result.current.session.status).toBe('signedIn'));
      await act(async () => {
        result.current.session.enterDemo();
        await jest.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        arrive?.();
        await jest.advanceTimersByTimeAsync(0);
      });

      // A resposta chegou com a demonstração aberta: a conversa da conta não aparece nela.
      expect(result.current.session.status).toBe('demo');
      expect(result.current.chat.messages).toEqual([]);
      expect(result.current.chat.history).toBe('off');
    });

    test('sair da conta: o aplicativo deixa de buscar a conversa ao voltar', async () => {
      const server = createFakeServer();

      server.on('GET /chat/messages', { json: { messages: OLD, stored: true } });

      const { result } = await renderHook(() => ({ chat: useChat(), session: useSession() }), {
        wrapper: ({ children }: { children: ReactNode }) => <Providers fetchImpl={server.fetchImpl}>{children}</Providers>,
      });

      await waitFor(() => expect(result.current.chat.history).toBe('ready'));
      await act(async () => {
        await result.current.session.signOut();
      });

      expect(result.current.session.status).toBe('signedOut');
      expect(result.current.chat.messages).toEqual([]);

      const listeners = (AppState.addEventListener as jest.Mock).mock.results;

      // O aviso de "voltou ao aplicativo" da sessão encerrada foi desligado.
      expect(listeners[listeners.length - 1].value.remove).toHaveBeenCalledTimes(1);
      expect(server.to('GET /chat/messages')).toHaveLength(1);
    });
  });

  test('o servidor não guarda a conversa desta conta: a tela diz isso, e conversar funciona igual', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('GET /chat/messages', { json: { messages: [], stored: false } });
    server.on('POST /chat/messages', { json: { duplicate: false, reply: '✅ Anotei: *padaria* — R$ 12,00' } });
    await render(<App fetchImpl={server.fetchImpl}><ChatScreen /></App>);

    expect(await screen.findByText(/A conversa não fica guardada nesta conta/)).toBeOnTheScreen();
    expect(screen.queryByTestId('conversa-anterior')).not.toBeOnTheScreen();

    await user.type(screen.getByLabelText('Mensagem para o SalvaMoney'), 'padaria 12');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(await screen.findByTestId('resposta')).toHaveTextContent('✅ Anotei: padaria — R$ 12,00');
  });

  test('conversa guardada, mas ainda vazia: a tela não diz que ela não é guardada', async () => {
    const server = createFakeServer();

    server.on('GET /chat/messages', { json: { messages: [], stored: true } });
    await render(<App fetchImpl={server.fetchImpl}><ChatScreen /></App>);

    expect(await screen.findByText(/Ainda não há conversa recente guardada/)).toBeOnTheScreen();
    expect(screen.queryByText(/não fica guardada/)).not.toBeOnTheScreen();
  });

  test('não deu para buscar a conversa recente: a tela avisa sem travar, e a mensagem nova sai', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('GET /chat/messages', { json: { error: { code: 'internal', message: 'x' } }, status: 500 });
    server.on('POST /chat/messages', { json: { duplicate: false, reply: 'ok' } });
    await render(<App fetchImpl={server.fetchImpl}><ChatScreen /></App>);

    expect(await screen.findByText(/Não consegui buscar a conversa recente agora/)).toBeOnTheScreen();

    await user.type(screen.getByLabelText('Mensagem para o SalvaMoney'), 'oi');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(await screen.findByTestId('resposta')).toHaveTextContent('ok');
  });

  test('a conversa recente de uma conta não aparece depois de sair, nem na demonstração', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('GET /chat/messages', { json: { messages: [{ at: '2026-09-25T14:00:00.000Z', from: 'me', text: 'segredo da conta anterior' }], stored: true } });
    server.on('POST /chat/messages', { json: { error: { code: 'unauthorized', message: 'x' } }, status: 401 });
    await render(<App fetchImpl={server.fetchImpl}><ChatScreen /></App>);

    expect(await screen.findByText('segredo da conta anterior')).toBeOnTheScreen();

    // A sessão é encerrada pelo servidor no meio da conversa.
    await user.type(screen.getByLabelText('Mensagem para o SalvaMoney'), 'oi');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(await screen.findByText('Sua sessão foi encerrada. Entre de novo.')).toBeOnTheScreen();
    expect(screen.queryByText('segredo da conta anterior')).not.toBeOnTheScreen();

    await user.press(screen.getByRole('button', { name: 'Ver demonstração' }));
    await tick(0);
    expect(screen.queryByText('segredo da conta anterior')).not.toBeOnTheScreen();
    // A tela vazia da demonstração diz que é demonstração, e não fala em conversa guardada na conta.
    expect(screen.getByTestId('conversa-vazia')).toHaveTextContent('Esta é a demonstração: não há conta por trás', { exact: false });
    expect(screen.queryByText(/não fica guardada nesta conta/)).not.toBeOnTheScreen();
    // A demonstração não tem conta: não pede conversa nenhuma ao servidor.
    expect(server.to('GET /chat/messages')).toHaveLength(1);
  });

  test('sessão encerrada no meio da conversa: volta para a entrada e a conversa não fica para o próximo', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('POST /chat/messages', { json: { error: { code: 'unauthorized', message: 'x' } }, status: 401 });
    await render(<App fetchImpl={server.fetchImpl}><ChatScreen /></App>);
    await user.type(await screen.findByLabelText('Mensagem para o SalvaMoney'), 'quanto gastei');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));

    expect(await screen.findByText('Sua sessão foi encerrada. Entre de novo.')).toBeOnTheScreen();
    expect(screen.queryByText('quanto gastei')).not.toBeOnTheScreen();
    expect(mockVault.has(TOKEN_KEY)).toBe(false);

    await user.press(screen.getByRole('button', { name: 'Ver demonstração' }));
    await tick(0);
    expect(screen.queryByText('quanto gastei')).not.toBeOnTheScreen();
    expect(screen.getByTestId('conversa-vazia')).toBeOnTheScreen();
  });
});

describe('conta', () => {
  const me = { channels: { whatsapp: { ending: '0001', linked: true } }, device: { id: 'd1', name: 'iPhone', since: '2026-09-25T15:00:00.000Z' }, features: {}, user: { id: 'u1', name: 'Ana' } };
  const devices = [{ current: true, id: 'd1', name: 'iPhone', since: '2026-09-25T15:00:00.000Z' }, { current: false, id: 'd2', name: 'Navegador', since: '2026-09-20T15:00:00.000Z' }];

  function account(server: ReturnType<typeof createFakeServer>, plan: unknown) {
    server.on('GET /me', { json: me });
    server.on('GET /plan', { json: plan });
    server.on('GET /devices', { json: { devices } });
    server.on('GET /activity', { json: { events: [{ at: '2026-09-25T15:00:00.000Z', channel: 'whatsapp', detail: 'iPhone', type: 'aparelho_conectado' }, { at: '2026-09-24T15:00:00.000Z', channel: 'operador', type: 'tipo_que_o_aplicativo_nao_conhece' }] } });
  }

  test('planos desligados no servidor: a tela não fala em plano', async () => {
    const server = createFakeServer();

    account(server, { enabled: false, limits: null, plan: null, usage: null });
    await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

    expect(await screen.findByText('WhatsApp terminado em 0001')).toBeOnTheScreen();
    expect(screen.queryByTestId('cartao-plano')).not.toBeOnTheScreen();
    expect(screen.queryByText(/Plano/)).not.toBeOnTheScreen();
    expect(screen.getByText('Aparelho conectado')).toBeOnTheScreen();
    expect(screen.getByText('Atividade na conta')).toBeOnTheScreen();
  });

  test('plano ligado: nome, preço de referência e uso do mês, sem botão de compra', async () => {
    const server = createFakeServer();

    account(server, { enabled: true, limits: { aiCallsPerDay: 300, banks: 0, exportsPerMonth: 30 }, plan: { id: 'plus', name: 'Plus', priceCents: 1990, since: null }, usage: { exportsThisMonth: 3, month: '2026-09' } });
    await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

    expect(await screen.findByText('Plano Plus')).toBeOnTheScreen();
    expect(screen.getByText('R$ 19,90 por mês')).toBeOnTheScreen();
    expect(screen.getByText('Planilhas exportadas em setembro de 2026: 3 de 30')).toBeOnTheScreen();
    expect(screen.getByText('Nenhuma cobrança é feita por este aplicativo.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /assinar|comprar|pagar|upgrade/i })).not.toBeOnTheScreen();
  });

  test('remover outro aparelho pede confirmação; o aparelho atual não tem botão de remover', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    account(server, { enabled: false, limits: null, plan: null, usage: null });
    server.on('DELETE /devices/d2', { status: 204 });
    await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

    expect(await screen.findByText('iPhone (este)')).toBeOnTheScreen();
    expect(screen.getAllByRole('button', { name: 'Remover' })).toHaveLength(1);

    await user.press(screen.getByRole('button', { name: 'Remover' }));
    // Um toque só não remove nada.
    expect(server.to('DELETE /devices/d2')).toHaveLength(0);
    await user.press(screen.getByRole('button', { name: 'Confirmar' }));
    await tick(0);

    expect(server.to('DELETE /devices/d2')).toHaveLength(1);
    expect(server.to('DELETE /devices/d1')).toHaveLength(0);
  });

  describe('acesso de outros programas', () => {
    const SECRET = `smk_${'Z'.repeat(43)}`;
    const catalog = { defaultDays: 90, max: 5, maxDays: 365, scopes: [{ description: 'ler os gastos de cada mês', id: 'expenses:read' }, { description: 'ler o resumo', id: 'summary:read' }] };
    const sheet = { createdAt: '2026-09-20T15:00:00.000Z', expired: false, expiresAt: '2026-12-19T15:00:00.000Z', id: 'k1', lastUsedAt: '2026-09-24T12:30:00.000Z', name: 'Planilha', scopes: ['expenses:read'] };
    const old = { createdAt: '2026-01-01T15:00:00.000Z', expired: true, expiresAt: '2026-04-01T15:00:00.000Z', id: 'k0', lastUsedAt: null, name: 'Antiga', scopes: ['expenses:read', 'summary:read'] };

    function withKeys(server: ReturnType<typeof createFakeServer>, keys: unknown[]) {
      account(server, { enabled: false, limits: null, plan: null, usage: null });
      server.on('GET /me', { json: { ...me, features: { publicApi: true } } });
      server.on('GET /access-keys', { json: { ...catalog, keys } });
    }

    test('com a opção desligada no servidor, o cartão não existe e nada é pedido', async () => {
      const server = createFakeServer();

      account(server, { enabled: false, limits: null, plan: null, usage: null });
      await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

      expect(await screen.findByTestId('cartao-aparelhos')).toBeOnTheScreen();
      expect(screen.queryByTestId('cartao-chaves')).not.toBeOnTheScreen();
      expect(server.to('GET /access-keys')).toHaveLength(0);
    });

    test('cada chave mostra o que pode ler, até quando vale e quando foi usada; o segredo não está na tela', async () => {
      const server = createFakeServer();

      withKeys(server, [sheet, old]);
      await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

      const cards = await screen.findAllByTestId('chave');

      expect(cards).toHaveLength(2);
      expect(cards[0]).toHaveTextContent('Planilha', { exact: false });
      expect(cards[0]).toHaveTextContent('Pode ler os gastos de cada mês.', { exact: false });
      expect(cards[0]).toHaveTextContent('Vale até 19/12/2026', { exact: false });
      expect(cards[0]).toHaveTextContent('último uso em 24/09/2026', { exact: false });
      expect(cards[1]).toHaveTextContent('Pode ler os gastos de cada mês e ler o resumo.', { exact: false });
      expect(cards[1]).toHaveTextContent('Vencida · nunca usada', { exact: false });
      expect(screen.getByText(/ninguém consegue anotar, mudar ou apagar nada/)).toBeOnTheScreen();
      expect(screen.queryByTestId('segredo-chave')).not.toBeOnTheScreen();
      expect(screen.queryByText(/smk_/)).not.toBeOnTheScreen();
    });

    test('criar: sem dizer o que a chave pode, não cria; o segredo aparece uma vez e some quando a pessoa diz que guardou', async () => {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const server = createFakeServer();

      withKeys(server, []);
      server.on('POST /access-keys', { json: { key: { ...sheet, id: 'k2', lastUsedAt: null, name: 'Meu assistente', scopes: ['summary:read'] }, token: SECRET }, status: 201 });
      await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

      expect(await screen.findByText('Nenhuma chave existe. Nenhum outro programa lê os seus dados.')).toBeOnTheScreen();
      await user.press(screen.getByRole('button', { name: 'Criar chave de acesso' }));
      await user.type(screen.getByLabelText('Nome da chave'), 'Meu assistente');

      // Nenhum escopo marcado: o botão existe, mas não cria.
      expect(screen.getByRole('button', { name: 'Criar chave' })).toBeDisabled();
      await user.press(screen.getByRole('button', { name: 'Criar chave' }));
      expect(server.to('POST /access-keys')).toHaveLength(0);

      await user.press(screen.getByRole('button', { name: 'Ler o resumo' }));
      await user.press(screen.getByRole('button', { name: '30 dias' }));
      await user.press(screen.getByRole('button', { name: 'Criar chave' }));
      await tick(0);

      expect(server.to('POST /access-keys')).toHaveLength(1);
      expect(server.to('POST /access-keys')[0].body).toEqual({ days: 30, name: 'Meu assistente', scopes: ['summary:read'] });
      expect(await screen.findByTestId('segredo-chave')).toHaveTextContent(SECRET);
      expect(screen.getByText(/Copie agora: ela não aparece de novo/)).toBeOnTheScreen();
      expect(screen.getByText(/nunca em conversas, e-mails ou imagens da tela/)).toBeOnTheScreen();
      // A lista e a atividade da conta são buscadas de novo.
      expect(server.to('GET /access-keys').length).toBeGreaterThan(1);
      expect(server.to('GET /activity').length).toBeGreaterThan(1);

      await user.press(screen.getByRole('button', { name: 'Já guardei' }));
      expect(screen.queryByTestId('segredo-chave')).not.toBeOnTheScreen();
      expect(screen.queryByText(SECRET)).not.toBeOnTheScreen();
      // A chave não vai para o cofre do aparelho: só a sessão mora lá.
      expect([...mockVault.values()].join(' ')).not.toContain('smk_');
    });

    test('criar sem escolher a validade usa a que o servidor indica como padrão', async () => {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const server = createFakeServer();

      withKeys(server, []);
      server.on('POST /access-keys', { json: { key: sheet, token: SECRET }, status: 201 });
      await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

      await user.press(await screen.findByRole('button', { name: 'Criar chave de acesso' }));
      await user.press(screen.getByRole('button', { name: 'Ler os gastos de cada mês' }));
      await user.press(screen.getByRole('button', { name: 'Ler o resumo' }));
      // Desmarcar tira o escopo do pedido.
      await user.press(screen.getByRole('button', { name: '✓ Ler o resumo' }));
      await user.press(screen.getByRole('button', { name: 'Criar chave' }));
      await tick(0);

      expect(server.to('POST /access-keys')[0].body).toEqual({ days: 90, name: '', scopes: ['expenses:read'] });
    });

    test('revogar pede confirmação e só então avisa o servidor', async () => {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const server = createFakeServer();

      withKeys(server, [sheet]);
      server.on('DELETE /access-keys/k1', { status: 204 });
      await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

      await user.press(await screen.findByRole('button', { name: 'Revogar' }));
      // Um toque só não revoga nada.
      expect(server.to('DELETE /access-keys/k1')).toHaveLength(0);
      await user.press(screen.getByTestId('confirmar-revogar'));
      await tick(0);

      expect(server.to('DELETE /access-keys/k1')).toHaveLength(1);
      expect(server.to('GET /access-keys').length).toBeGreaterThan(1);
    });

    test('com cinco chaves valendo, não há como criar a sexta; as vencidas não contam', async () => {
      const server = createFakeServer();
      const five = Array.from({ length: 5 }, (_, index) => ({ ...sheet, id: `k${index + 1}`, name: `Chave ${index + 1}` }));

      withKeys(server, [...five, old]);
      await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

      expect(await screen.findByText('Você já tem 5 chaves, que é o máximo. Revogue uma para criar outra.')).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: 'Criar chave de acesso' })).not.toBeOnTheScreen();
    });

    test('quatro chaves valendo e duas vencidas: ainda dá para criar', async () => {
      const server = createFakeServer();
      const four = Array.from({ length: 4 }, (_, index) => ({ ...sheet, id: `k${index + 1}`, name: `Chave ${index + 1}` }));

      withKeys(server, [...four, old, { ...old, id: 'k00' }]);
      await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

      expect(await screen.findByRole('button', { name: 'Criar chave de acesso' })).toBeOnTheScreen();
      expect(screen.queryByText(/que é o máximo/)).not.toBeOnTheScreen();
    });

    test('falha ao criar: a tela avisa, nenhum segredo aparece e o formulário continua preenchido', async () => {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const server = createFakeServer();

      withKeys(server, []);
      server.on('POST /access-keys', { json: { error: { code: 'key_limit', message: 'texto do servidor' }, max: 5 }, status: 409 });
      await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

      await user.press(await screen.findByRole('button', { name: 'Criar chave de acesso' }));
      await user.type(screen.getByLabelText('Nome da chave'), 'Planilha');
      await user.press(screen.getByRole('button', { name: 'Ler o resumo' }));
      await user.press(screen.getByRole('button', { name: 'Criar chave' }));
      await tick(0);

      expect(await screen.findByTestId('erro-chaves')).toHaveTextContent('Você já tem o máximo de chaves de acesso. Revogue uma para criar outra.');
      expect(screen.queryByText('texto do servidor')).not.toBeOnTheScreen();
      expect(screen.queryByTestId('segredo-chave')).not.toBeOnTheScreen();
      expect(screen.getByLabelText('Nome da chave')).toHaveDisplayValue('Planilha');
    });

    test('resposta de criação sem um segredo válido não vira uma chave na tela', async () => {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const server = createFakeServer();

      withKeys(server, []);
      server.on('POST /access-keys', { json: { key: sheet, token: 'qualquer-coisa' }, status: 201 });
      await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

      await user.press(await screen.findByRole('button', { name: 'Criar chave de acesso' }));
      await user.press(screen.getByRole('button', { name: 'Ler o resumo' }));
      await user.press(screen.getByRole('button', { name: 'Criar chave' }));
      await tick(0);

      expect(await screen.findByTestId('erro-chaves')).toBeOnTheScreen();
      expect(screen.queryByTestId('segredo-chave')).not.toBeOnTheScreen();
      expect(screen.queryByText('qualquer-coisa')).not.toBeOnTheScreen();
    });

    test('se a lista de chaves não carrega, o resto da conta continua na tela', async () => {
      const server = createFakeServer();

      account(server, { enabled: false, limits: null, plan: null, usage: null });
      server.on('GET /me', { json: { ...me, features: { publicApi: true } } });
      server.on('GET /access-keys', { json: { error: { code: 'internal', message: 'x' } }, status: 500 });
      await render(<App fetchImpl={server.fetchImpl}><AccountScreen /></App>);

      expect(await screen.findByTestId('cartao-chaves')).toHaveTextContent('O servidor teve um problema. Tente de novo daqui a pouco.', { exact: false });
      expect(screen.getByTestId('cartao-aparelhos')).toBeOnTheScreen();
      expect(screen.getByText('WhatsApp terminado em 0001')).toBeOnTheScreen();
    });
  });

  test('sair avisa o servidor e apaga a chave do aparelho, mesmo sem rede', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    account(server, { enabled: false, limits: null, plan: null, usage: null });

    const fetchImpl = async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/logout')) {
        await server.fetchImpl(url, init);
        throw new TypeError('Network request failed');
      }

      return server.fetchImpl(url, init);
    };

    await render(<App fetchImpl={fetchImpl}><AccountScreen /></App>);
    await user.press(await screen.findByRole('button', { name: 'Sair deste aparelho' }));

    expect(await screen.findByRole('button', { name: 'Gerar código' })).toBeOnTheScreen();
    expect(server.to('POST /auth/logout')).toHaveLength(1);
    expect(mockVault.has(TOKEN_KEY)).toBe(false);
  });
});
