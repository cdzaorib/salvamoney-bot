import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { errorMessage } from './api';
import { newMessageId } from './format';
import { useSession } from './session';

// A conversa do aplicativo. Fica só na memória enquanto o aplicativo está aberto: o servidor ainda
// não guarda histórico para devolver, e o aparelho não grava a conversa em disco.

export interface ChatMessage {
  // Para as mensagens da pessoa, é o identificador enviado ao servidor (o mesmo em toda nova tentativa).
  id: string;
  from: 'me' | 'bot' | 'note';
  text: string;
  state?: 'sending' | 'failed' | 'sent';
  error?: string;
}

interface ChatValue {
  messages: ChatMessage[];
  busy: boolean;
  send(text: string): void;
  retry(id: string): void;
}

const MAX_MESSAGES = 200;
const ChatContext = createContext<ChatValue | null>(null);

export function ChatProvider({ children }: { children: ReactNode }) {
  const { api, status, touchData } = useSession();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);
  // Trocou de conta, saiu ou entrou na demonstração: a conversa anterior não aparece para a próxima.
  const owner = useRef(status);

  useEffect(() => {
    owner.current = status;
    flight.current = false;
    setMessages([]);
    setBusy(false);
  }, [status]);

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
  }, [api, touchData]);

  const send = useCallback((raw: string) => {
    const text = raw.trim();

    if (!text || flight.current) {
      return;
    }

    const id = newMessageId();

    setMessages((list) => [...list, { from: 'me' as const, id, state: 'sending' as const, text }].slice(-MAX_MESSAGES));
    void deliver(id, text);
  }, [deliver]);

  const latest = useRef(messages);

  latest.current = messages;

  // Nova tentativa com o MESMO identificador: se a primeira tinha chegado, o servidor não processa duas vezes.
  const retry = useCallback((id: string) => {
    const message = latest.current.find((item) => item.id === id && item.from === 'me' && item.state === 'failed');

    if (message) {
      void deliver(id, message.text);
    }
  }, [deliver]);

  const value = useMemo(() => ({ busy, messages, retry, send }), [busy, messages, retry, send]);

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat(): ChatValue {
  const value = useContext(ChatContext);

  if (!value) {
    throw new Error('useChat fora do ChatProvider');
  }

  return value;
}
