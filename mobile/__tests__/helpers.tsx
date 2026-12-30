import type { ReactNode } from 'react';
import { Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ChatProvider } from '@/lib/chat';
import { SessionProvider, useSession } from '@/lib/session';
import { AppThemeProvider } from '@/lib/theme';
import LoginScreen from '@/screens/login';

// Um servidor de mentira para os testes: responde o que cada teste combinar e anota o que recebeu.

export const BASE = 'https://api.exemplo.test';

export interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: any;
}

interface Answer {
  status?: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
}

type Handler = (call: Call) => Answer | Promise<Answer>;

export function response({ headers = {}, json, status = 200, text }: Answer): Response {
  const body = text ?? (json === undefined ? '' : JSON.stringify(json));
  const all: Record<string, string> = { ...(json === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' }), ...headers };

  return {
    headers: { get: (name: string) => all[name.toLowerCase()] ?? null },
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  } as unknown as Response;
}

export function createFakeServer() {
  const calls: Call[] = [];
  const handlers = new Map<string, Handler>();

  const fetchImpl = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const path = url.replace(`${BASE}/api/v1`, '');
    const call: Call = {
      body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
      headers: (init.headers || {}) as Record<string, string>,
      method: init.method || 'GET',
      path,
    };

    calls.push(call);

    const handler = handlers.get(`${call.method} ${path}`) ?? handlers.get(`${call.method} ${path.split('?')[0]}`);

    if (!handler) {
      return response({ json: { error: { code: 'not_found', message: 'Não encontrado.' } }, status: 404 });
    }

    return response(await handler(call));
  };

  return {
    calls,
    fetchImpl,
    on(route: string, handler: Handler | Answer) {
      handlers.set(route, typeof handler === 'function' ? handler : () => handler);
    },
    to(route: string) {
      return calls.filter(({ method, path }) => `${method} ${path}` === route || `${method} ${path.split('?')[0]}` === route);
    },
  };
}

const METRICS = { frame: { height: 844, width: 390, x: 0, y: 0 }, insets: { bottom: 0, left: 0, right: 0, top: 0 } };

export function Providers({ baseUrl = BASE, children, fetchImpl }: { children: ReactNode; baseUrl?: string; fetchImpl?: (url: string, init?: RequestInit) => Promise<Response> }) {
  return (
    <SafeAreaProvider initialMetrics={METRICS}>
      <AppThemeProvider>
        <SessionProvider baseUrl={baseUrl} fetchImpl={fetchImpl}>
          <ChatProvider>{children}</ChatProvider>
        </SessionProvider>
      </AppThemeProvider>
    </SafeAreaProvider>
  );
}

// O mesmo portão do aplicativo: sem sessão, só existe a tela de entrada.
function Gate({ children }: { children: ReactNode }) {
  const { status } = useSession();

  if (status === 'loading') {
    return <Text>carregando</Text>;
  }

  return status === 'signedOut' ? <LoginScreen /> : <>{children}</>;
}

interface AppProps {
  children?: ReactNode;
  baseUrl?: string;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
}

export function App({ baseUrl, children, fetchImpl }: AppProps) {
  return (
    <Providers baseUrl={baseUrl} fetchImpl={fetchImpl}>
      <Gate>{children ?? <Status />}</Gate>
    </Providers>
  );
}

function Status() {
  const { status } = useSession();

  return <Text>estado: {status}</Text>;
}

export const TOKEN_KEY = 'salvamoney.sessao';
