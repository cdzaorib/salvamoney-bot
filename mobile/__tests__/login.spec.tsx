import { act, render, screen, userEvent } from '@testing-library/react-native';
import { Linking } from 'react-native';

import HomeScreen from '@/app/index';

import { App, TOKEN_KEY, createFakeServer } from './helpers';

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

const pairing = () => ({
  code: 'APP-123456',
  expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  id: 'p1',
  pollAfterSeconds: 3,
  secret: 's1',
  whatsappLink: 'https://wa.me/5511900000000?text=APP-123456',
});
const tick = (ms: number) => act(async () => {
  await jest.advanceTimersByTimeAsync(ms);
});

beforeEach(() => {
  mockVault.clear();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('entrar no aplicativo', () => {
  test('mostra o código, espera o sim no WhatsApp e só então guarda a chave no cofre do aparelho', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();
    const answers = ['pending', 'approved'];
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);

    server.on('POST /auth/pairing', { json: pairing(), status: 201 });
    server.on('POST /auth/pairing/claim', () => {
      const status = answers.shift() ?? 'pending';

      return { json: status === 'approved' ? { session: {}, status, token: 'chave-nova', user: {} } : { status } };
    });

    await render(<App fetchImpl={server.fetchImpl} />);
    await user.press(await screen.findByRole('button', { name: 'Gerar código' }));

    expect(await screen.findByText('APP-123456')).toBeOnTheScreen();
    expect(server.to('POST /auth/pairing')[0].body.device).toEqual(expect.any(String));
    expect(server.to('POST /auth/pairing')[0].body.device.length).toBeGreaterThan(0);

    await user.press(screen.getByRole('button', { name: 'Abrir o WhatsApp com o código' }));
    expect(open).toHaveBeenCalledWith('https://wa.me/5511900000000?text=APP-123456');

    // Primeira consulta: ninguém confirmou ainda. Nada de sessão.
    await tick(3000);
    expect(server.to('POST /auth/pairing/claim').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Aguardando a sua confirmação/)).toBeOnTheScreen();
    expect(mockVault.has(TOKEN_KEY)).toBe(false);

    // Segunda consulta: a pessoa respondeu sim no WhatsApp.
    await tick(3000);
    expect(await screen.findByText('estado: signedIn')).toBeOnTheScreen();
    expect(mockVault.get(TOKEN_KEY)).toBe('chave-nova');
    expect(server.to('POST /auth/pairing/claim').every(({ body }) => body.id === 'p1' && body.secret === 's1')).toBe(true);

    // Depois de entrar, as consultas param.
    const polled = server.to('POST /auth/pairing/claim').length;

    await tick(15000);
    expect(server.to('POST /auth/pairing/claim')).toHaveLength(polled);
  });

  test('o número sozinho não permite entrar nem dispara consultas', async () => {
    const server = createFakeServer();

    await render(<App fetchImpl={server.fetchImpl} />);
    await screen.findByRole('button', { name: 'Gerar código' });

    const user = userEvent.setup();
    await user.type(screen.getByLabelText('WhatsApp com DDD'), '21900000000');
    expect(screen.getByLabelText('PIN de acesso').props.secureTextEntry).toBe(true);
    expect(screen.getByRole('button', { name: 'Entrar com PIN' })).toBeDisabled();
    expect(mockVault.has(TOKEN_KEY)).toBe(false);
    expect(screen.getByText(/Não pedimos senha de banco/)).toBeOnTheScreen();
    expect(server.calls).toHaveLength(0);
  });

  test('recusar no WhatsApp ou deixar o código vencer não dá acesso', async () => {
    for (const [status, message] of [['refused', /recusado no WhatsApp/], ['expired', /código venceu/], ['unknown', /código venceu/]] as const) {
      const user = userEvent.setup();
      const server = createFakeServer();

      server.on('POST /auth/pairing', { json: pairing(), status: 201 });
      server.on('POST /auth/pairing/claim', { json: { status }, status: status === 'unknown' ? 404 : 410 });

      const view = await render(<App fetchImpl={server.fetchImpl} />);

      await user.press(await screen.findByRole('button', { name: 'Gerar código' }));
      await screen.findByText('APP-123456');
      await tick(3000);

      expect(await screen.findByText(message)).toBeOnTheScreen();
      expect(screen.queryByText('APP-123456')).not.toBeOnTheScreen();
      expect(mockVault.has(TOKEN_KEY)).toBe(false);

      // Acabou: não fica consultando um código morto.
      const polled = server.to('POST /auth/pairing/claim').length;

      await tick(15000);
      expect(server.to('POST /auth/pairing/claim')).toHaveLength(polled);
      await view.unmount();
    }
  });

  test('código que passou da validade para de ser consultado mesmo se o servidor continuar dizendo pendente', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('POST /auth/pairing', { json: { ...pairing(), expiresAt: new Date(Date.now() + 5000).toISOString() }, status: 201 });
    server.on('POST /auth/pairing/claim', { json: { status: 'pending' } });

    await render(<App fetchImpl={server.fetchImpl} />);
    await user.press(await screen.findByRole('button', { name: 'Gerar código' }));
    await screen.findByText('APP-123456');
    await tick(9000);

    expect(await screen.findByText(/código venceu/)).toBeOnTheScreen();
  });

  test('cancelar para de consultar o servidor', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('POST /auth/pairing', { json: pairing(), status: 201 });
    server.on('POST /auth/pairing/claim', { json: { status: 'pending' } });

    await render(<App fetchImpl={server.fetchImpl} />);
    await user.press(await screen.findByRole('button', { name: 'Gerar código' }));
    await screen.findByText('APP-123456');
    await user.press(screen.getByRole('button', { name: 'Cancelar' }));

    const polled = server.to('POST /auth/pairing/claim').length;

    await tick(15000);
    expect(server.to('POST /auth/pairing/claim')).toHaveLength(polled);
    expect(screen.getByRole('button', { name: 'Gerar código' })).toBeOnTheScreen();
  });

  test('servidor ocupado ao gerar o código: mensagem clara e a tela volta ao começo', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    server.on('POST /auth/pairing', { json: { error: { code: 'busy', message: 'x' } }, status: 503 });

    await render(<App fetchImpl={server.fetchImpl} />);
    await user.press(await screen.findByRole('button', { name: 'Gerar código' }));

    expect(await screen.findByText('Muita gente entrando ao mesmo tempo. Tente de novo em alguns minutos.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Gerar código' })).toBeEnabled();
  });

  test('queda de rede durante a espera aparece, e a consulta continua', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();
    let online = false;

    server.on('POST /auth/pairing', { json: pairing(), status: 201 });

    const fetchImpl = async (url: string, init?: RequestInit) => {
      if (url.endsWith('/claim') && !online) {
        throw new TypeError('Network request failed');
      }

      return server.fetchImpl(url, init);
    };

    server.on('POST /auth/pairing/claim', { json: { session: {}, status: 'approved', token: 'chave-nova', user: {} } });

    await render(<App fetchImpl={fetchImpl} />);
    await user.press(await screen.findByRole('button', { name: 'Gerar código' }));
    await screen.findByText('APP-123456');
    await tick(3000);
    expect(await screen.findByText('Sem conexão com o servidor. Confira a internet e tente de novo.')).toBeOnTheScreen();

    online = true;
    await tick(3000);
    expect(await screen.findByText('estado: signedIn')).toBeOnTheScreen();
  });

  test('aplicativo montado sem endereço seguro de servidor: só a demonstração, e nenhum pedido sai', async () => {
    const user = userEvent.setup();
    const server = createFakeServer();

    for (const baseUrl of ['', 'http://api.salvamoney.example']) {
      const view = await render(<App baseUrl={baseUrl} fetchImpl={server.fetchImpl} />);

      expect(await screen.findByText(/só a demonstração funciona/)).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: 'Gerar código' })).not.toBeOnTheScreen();
      await view.unmount();
    }

    await render(<App baseUrl="" fetchImpl={server.fetchImpl} />);
    await user.press(await screen.findByRole('button', { name: 'Ver demonstração' }));

    expect(await screen.findByText('estado: demo')).toBeOnTheScreen();
    expect(server.calls).toHaveLength(0);
    expect(mockVault.size).toBe(0);
  });
});

describe('sessão guardada', () => {
  test('quem já entrou abre direto nos dados, com a chave do cofre', async () => {
    const server = createFakeServer();

    mockVault.set(TOKEN_KEY, 'chave-guardada');
    server.on('GET /dashboard', { json: { painel: { gastos: { categorias: [], mes: '2026-09', totalCents: 0 }, livre: { faltaDado: true }, nome: 'Ana' } } });

    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);

    expect(await screen.findByText('Olá, Ana')).toBeOnTheScreen();
    expect(server.to('GET /dashboard')[0].headers.Authorization).toBe('Bearer chave-guardada');
  });

  test('sessão encerrada no servidor: volta para a entrada com o aviso e apaga a chave do aparelho', async () => {
    const server = createFakeServer();

    mockVault.set(TOKEN_KEY, 'chave-antiga');
    server.on('GET /dashboard', { json: { error: { code: 'unauthorized', message: 'x' } }, status: 401 });

    await render(<App fetchImpl={server.fetchImpl}><HomeScreen /></App>);

    expect(await screen.findByText('Sua sessão foi encerrada. Entre de novo.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Gerar código' })).toBeOnTheScreen();
    expect(mockVault.has(TOKEN_KEY)).toBe(false);
  });
});

test('login com PIN preserva zero inicial e salva somente a sessão', async () => {
  const user = userEvent.setup();
  const server = createFakeServer();
  server.on('POST /auth/pin', { json: { token: 'sessao-pin' } });
  await render(<App fetchImpl={server.fetchImpl} />);
  await user.type(await screen.findByLabelText('WhatsApp com DDD'), '21900000000');
  await user.type(screen.getByLabelText('PIN de acesso'), '01234567');
  await user.press(screen.getByRole('button', { name: 'Entrar com PIN' }));
  expect(await screen.findByText('estado: signedIn')).toBeOnTheScreen();
  expect(server.to('POST /auth/pin')[0].body).toMatchObject({ phone: '5521900000000', pin: '01234567' });
  expect(mockVault.get(TOKEN_KEY)).toBe('sessao-pin');
});
