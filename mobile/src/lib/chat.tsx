import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { errorMessage } from './api';
import { newMessageId } from './format';
import { useSession } from './session';

// A conversa do aplicativo. O aparelho não grava nada em disco: ao abrir, e ao voltar para o
// aplicativo, a tela busca no servidor a conversa recente da conta (o que foi dito no WhatsApp e no
// aplicativo), quando ele a guarda.

export interface ChatMessage {
  // Para as mensagens da pessoa, é o identificador enviado ao servidor (o mesmo em toda nova tentativa).
  id: string;
  from: 'me' | 'bot' | 'note';
  text: string;
  state?: 'sending' | 'failed' | 'sent';
  error?: string;
}

// A conversa recente que veio do servidor:
//   loading  ainda buscando
//   ready    veio (pode estar vazia)
//   off      o servidor não guarda a conversa desta conta
//   error    não deu para buscar; a conversa nova funciona do mesmo jeito
export type HistoryState = 'loading' | 'ready' | 'off' | 'error';

interface ChatValue {
  messages: ChatMessage[];
  // Quantas das primeiras mensagens vieram da conversa guardada.
  earlier: number;
  history: HistoryState;
  busy: boolean;
  send(text: string): void;
  retry(id: string): void;
}

const MAX_MESSAGES = 200;
// Voltou ao aplicativo depois desse tempo fora: a conversa da tela dá lugar à do servidor, que tem o
// que foi dito nos outros canais. Antes disso, o que a pessoa acabou de conversar aqui fica como está
// (a cópia do servidor é resumida: sem quebras de linha e com cada mensagem cortada).
export const REFRESH_AFTER_MS = 5 * 60 * 1000;
const ChatContext = createContext<ChatValue | null>(null);

export function ChatProvider({ children }: { children: ReactNode }) {
  const { api, status, touchData } = useSession();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [earlier, setEarlier] = useState<ChatMessage[]>([]);
  const [history, setHistory] = useState<HistoryState>('loading');
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);
  // Trocou de conta, saiu ou entrou na demonstração: a conversa anterior não aparece para a próxima.
  const owner = useRef(status);
  // Muda a cada troca de sessão: a resposta pedida por uma sessão não entra na tela da seguinte.
  const epoch = useRef(0);
  const fetching = useRef(false);
  // A pessoa já escreveu aqui desde a última vez que a conversa veio do servidor.
  const wrote = useRef(false);
  const latest = useRef(messages);
  // Quantas mensagens da conversa guardada estão na tela.
  const shown = useRef(0);

  latest.current = messages;
  shown.current = earlier.length;

  // Busca a conversa recente. `first`: é a busca de quando a sessão abre. `long`: a pessoa voltou ao
  // aplicativo depois de um bom tempo fora.
  const load = useCallback(({ first = false, long = false } = {}) => {
    if (fetching.current) {
      return;
    }

    const mine = epoch.current;

    fetching.current = true;
    api.chatHistory().then((answer) => {
      if (epoch.current !== mine) {
        return;
      }

      fetching.current = false;

      // O servidor não guarda (ou deixou de guardar) a conversa: o que tinha vindo dele sai da tela.
      if (!answer.stored) {
        setEarlier([]);
        setHistory('off');

        return;
      }

      // O que veio do servidor inclui o que foi escrito aqui. Então ele só entra na tela quando nada
      // foi escrito aqui desde a última busca (senão a mensagem apareceria duas vezes), ou quando a
      // pessoa ficou um bom tempo fora e nada está sendo enviado nem esperando nova tentativa: aí a
      // conversa da tela inteira dá lugar à do servidor.
      const idle = !flight.current && !latest.current.some(({ state }) => state === 'failed');

      if (!wrote.current || (long && idle)) {
        wrote.current = false;
        setMessages([]);
        setEarlier(answer.messages.map((message, index) => ({ from: message.from, id: `antes-${index}`, text: message.text })));
      } else if (answer.messages.length === 0) {
        // O servidor não tem mais nada guardado (a pessoa apagou a memória): o que veio dele sai da tela.
        setEarlier([]);
      }

      setHistory('ready');
    }, () => {
      if (epoch.current !== mine) {
        return;
      }

      fetching.current = false;

      // Sem a conversa antiga, a nova funciona igual. Ao voltar para o aplicativo, uma busca que
      // falha deixa a tela como estava.
      if (first) {
        setHistory('error');
      }
    });
  }, [api]);

  useEffect(() => {
    owner.current = status;
    epoch.current += 1;
    flight.current = false;
    fetching.current = false;
    wrote.current = false;
    setMessages([]);
    setEarlier([]);
    setBusy(false);

    // Só com uma conta de verdade aberta há conversa guardada para buscar.
    if (status !== 'signedIn') {
      setHistory('off');

      return undefined;
    }

    setHistory('loading');
    load({ first: true });

    // Ao voltar para o aplicativo (por exemplo, depois de conversar no WhatsApp), busca de novo.
    let leftAt = 0;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        leftAt = Date.now();

        return;
      }

      const away = leftAt ? Date.now() - leftAt : 0;

      leftAt = 0;
      load({ long: away >= REFRESH_AFTER_MS });
    });

    // Onde não há como saber se o aplicativo está na frente (certos navegadores), não há o que desligar.
    return () => subscription?.remove();
  }, [load, status]);

  const deliver = useCallback(async (id: string, text: string) => {
    if (flight.current) {
      return;
    }

    const startedAs = owner.current;
    const patch = (change: Partial<ChatMessage>) => setMessages((list) => list.map((item) => (item.id === id ? { ...item, ...change } : item)));

    flight.current = true;
    setBusy(true);
    patch({ error: undefined, state: 'sending' });

    try {
      const answer = await api.sendMessage(text, id);

      if (owner.current !== startedAs) {
        return;
      }

      const reply: ChatMessage = answer.alreadyProcessed
        ? { from: 'note', id: `${id}-r`, text: 'Essa mensagem já tinha sido recebida antes, então não foi processada de novo. Confira o resultado em Início e Gastos.' }
        : answer.reply
          ? { from: 'bot', id: `${id}-r`, text: answer.reply }
          : { from: 'note', id: `${id}-r`, text: 'O SalvaMoney não respondeu a essa mensagem.' };

      setMessages((list) => [...list.map((item) => (item.id === id ? { ...item, error: undefined, state: 'sent' as const } : item)), reply].slice(-MAX_MESSAGES));
      // A mensagem pode ter mudado os números (um gasto novo, uma meta): as outras telas buscam de novo.
      touchData();

      // Ela também pode ter apagado ou desligado a memória: se há conversa guardada na tela, confere
      // se o servidor ainda a tem.
      if (shown.current > 0) {
        load();
      }
    } catch (failure) {
      if (owner.current === startedAs) {
        patch({ error: errorMessage(failure), state: 'failed' });
      }
    } finally {
      if (owner.current === startedAs) {
        flight.current = false;
        setBusy(false);
      }
    }
  }, [api, load, touchData]);

  const send = useCallback((raw: string) => {
    const text = raw.trim();

    if (!text || flight.current) {
      return;
    }

    const id = newMessageId();

    wrote.current = true;
    setMessages((list) => [...list, { from: 'me' as const, id, state: 'sending' as const, text }].slice(-MAX_MESSAGES));
    void deliver(id, text);
  }, [deliver]);

  // Nova tentativa com o MESMO identificador: se a primeira tinha chegado, o servidor não processa duas vezes.
  const retry = useCallback((id: string) => {
    const message = latest.current.find((item) => item.id === id && item.from === 'me' && item.state === 'failed');

    if (message) {
      void deliver(id, message.text);
    }
  }, [deliver]);

  const value = useMemo(() => ({ busy, earlier: earlier.length, history, messages: [...earlier, ...messages], retry, send }), [busy, earlier, history, messages, retry, send]);

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat(): ChatValue {
  const value = useContext(ChatContext);

  if (!value) {
    throw new Error('useChat fora do ChatProvider');
  }

  return value;
}
