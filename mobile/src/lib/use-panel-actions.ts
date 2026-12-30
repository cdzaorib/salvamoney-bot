import { useCallback, useRef, useState } from 'react';

import { errorMessage } from './api';
import { useSession } from './session';
import type { Panel, PanelAction } from './types';

interface Done {
  text: string;
  // O que mandar ao servidor para voltar atrás; null quando não há volta.
  undo: string | null;
}

interface PanelActions {
  // Qual botão está trabalhando agora ('' = nenhum).
  acting: string;
  // O que o servidor respondeu à última ação que deu certo.
  done: Done | null;
  failed: string;
  run(key: string, action: PanelAction): Promise<void>;
}

// As ações do painel (resolver um caso, escolher a categoria de um lugar, desfazer).
// Uma por vez: enquanto uma espera a resposta, as outras são ignoradas, mesmo que os dois toques
// cheguem antes de a tela se redesenhar. O servidor devolve o painel já recalculado e é esse que
// vai para a tela; aqui não se refaz conta nenhuma.
export function usePanelActions(onPanel: (panel: Panel) => void): PanelActions {
  const { api, touchData } = useSession();
  const [acting, setActing] = useState('');
  const [done, setDone] = useState<Done | null>(null);
  const [failed, setFailed] = useState('');
  const flight = useRef(false);

  const run = useCallback(async (key: string, action: PanelAction) => {
    if (flight.current) {
      return;
    }

    flight.current = true;
    setActing(key);
    setFailed('');

    try {
      const result = await api.act(action);

      onPanel(result.painel);
      // Depois de desfazer não existe "desfazer o desfazer".
      setDone({ text: result.mensagem, undo: action.tipo === 'desfazer' ? null : result.desfazer });
      // As outras telas (os gastos do mês) também mudaram.
      touchData();
    } catch (failure) {
      setFailed(errorMessage(failure));
    } finally {
      flight.current = false;
      setActing('');
    }
  }, [api, onPanel, touchData]);

  return { acting, done, failed, run };
}
