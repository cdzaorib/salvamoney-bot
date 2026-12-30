import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { createApi } from './api';
import { API_URL, isSafeServerUrl } from './config';
import { createDemoApi } from './demo';
import { loadToken, saveToken } from './storage';
import type { Api } from './types';

// Quem está usando o aplicativo: ninguém ainda, uma conta de verdade ou a demonstração.
export type SessionStatus = 'loading' | 'signedOut' | 'signedIn' | 'demo';

interface SessionValue {
  status: SessionStatus;
  api: Api;
  // Existe um servidor configurado com endereço seguro? Sem isso, só a demonstração funciona.
  hasServer: boolean;
  // Aviso para mostrar na tela de entrada (por exemplo, a sessão foi encerrada pelo servidor).
  notice: string;
  // Aumenta toda vez que algo mudou na conta por este aplicativo: as telas buscam os dados de novo.
  dataVersion: number;
  touchData(): void;
  signIn(token: string): Promise<void>;
  signOut(): Promise<void>;
  enterDemo(): void;
  leaveDemo(): void;
}

const SessionContext = createContext<SessionValue | null>(null);

interface ProviderProps {
  children: ReactNode;
  // Os dois existem para os testes: o aplicativo usa o endereço da montagem e a rede do aparelho.
  baseUrl?: string;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
}

export function SessionProvider({ baseUrl = API_URL, children, fetchImpl }: ProviderProps) {
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [notice, setNotice] = useState('');
  const [dataVersion, setDataVersion] = useState(0);
  const touchData = useCallback(() => setDataVersion((value) => value + 1), []);
  const token = useRef<string | null>(null);

  const drop = useCallback((message: string) => {
    token.current = null;
    void saveToken(null);
    setNotice(message);
    setStatus((current) => (current === 'demo' ? current : 'signedOut'));
  }, []);

  const realApi = useMemo(
    () => createApi({ baseUrl, ...(fetchImpl ? { fetchImpl } : {}), getToken: () => token.current, onUnauthorized: () => drop('Sua sessão foi encerrada. Entre de novo.') }),
    [baseUrl, drop, fetchImpl],
  );
  const hasServer = isSafeServerUrl(baseUrl, typeof __DEV__ !== 'undefined' && __DEV__);
  const demoApi = useMemo(() => createDemoApi(), []);

  useEffect(() => {
    let alive = true;

    loadToken().then((saved) => {
      if (alive) {
        token.current = saved;
        setStatus(saved ? 'signedIn' : 'signedOut');
      }
    });

    return () => {
      alive = false;
    };
  }, []);

  const value = useMemo<SessionValue>(() => ({
    api: status === 'demo' ? demoApi : realApi,
    dataVersion,
    enterDemo: () => {
      setNotice('');
      setStatus('demo');
    },
    hasServer,
    leaveDemo: () => setStatus(token.current ? 'signedIn' : 'signedOut'),
    notice,
    signIn: async (next) => {
      token.current = next;
      await saveToken(next);
      setNotice('');
      setStatus('signedIn');
    },
    signOut: async () => {
      // Avisa o servidor para a chave deixar de valer. Sem rede, a chave some deste aparelho do mesmo jeito.
      await realApi.logout().catch(() => null);
      drop('');
    },
    status,
    touchData,
  }), [dataVersion, demoApi, drop, hasServer, notice, realApi, status, touchData]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);

  if (!value) {
    throw new Error('useSession fora do SessionProvider');
  }

  return value;
}
