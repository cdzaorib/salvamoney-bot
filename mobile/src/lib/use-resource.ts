import { useCallback, useEffect, useRef, useState } from 'react';

import { errorMessage } from './api';

interface Resource<T> {
  data: T | null;
  error: string;
  loading: boolean;
  // A pessoa pediu para atualizar e a resposta ainda não chegou.
  refreshing: boolean;
  reload(): void;
  // Troca o dado por um que o servidor acabou de devolver (a resposta de uma ação, por exemplo).
  set(data: T): void;
}

interface State<T> {
  data: T | null;
  error: string;
  key: string;
  loading: boolean;
  refreshing: boolean;
}

// Busca um dado da API e guarda o estado da busca.
// - `key` diz QUAL dado é (o mês, a conta): quando muda, a tela volta ao estado de carregando.
// - `version` diz que o mesmo dado pode ter mudado: busca de novo em silêncio, mantendo o que está na tela.
// Uma resposta atrasada de um pedido antigo nunca passa por cima de um pedido mais novo.
export function useResource<T>(load: () => Promise<T>, key: string, version = 0): Resource<T> {
  const [state, setState] = useState<State<T>>({ data: null, error: '', key, loading: true, refreshing: false });
  const [turn, setTurn] = useState(0);
  const seenTurn = useRef(0);

  useEffect(() => {
    let alive = true;
    const asked = seenTurn.current !== turn;

    seenTurn.current = turn;
    setState((current) => (current.key === key && current.data !== null
      ? { ...current, error: '', refreshing: asked || current.refreshing }
      : { data: null, error: '', key, loading: true, refreshing: false }));

    load().then(
      (data) => {
        if (alive) {
          setState({ data, error: '', key, loading: false, refreshing: false });
        }
      },
      (error: unknown) => {
        if (alive) {
          setState((current) => ({ data: current.key === key ? current.data : null, error: errorMessage(error), key, loading: false, refreshing: false }));
        }
      },
    );

    return () => {
      alive = false;
    };
    // `key` e `version` identificam o que `load` busca; a função em si muda a cada desenho da tela.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, turn, version]);

  const reload = useCallback(() => setTurn((value) => value + 1), []);
  const set = useCallback((data: T) => setState((current) => (current.key === key ? { ...current, data, error: '', loading: false } : current)), [key]);
  const current = state.key === key;

  return { data: current ? state.data : null, error: current ? state.error : '', loading: state.loading || !current, refreshing: current && state.refreshing, reload, set };
}
