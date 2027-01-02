import { useRef, useState, type ComponentRef } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Rich, Screen, Txt } from '@/components/ui';
import { useChat, type ChatMessage, type HistoryState } from '@/lib/chat';
import { useSession } from '@/lib/session';
import { Space, useAppTheme } from '@/lib/theme';

const MAX_TEXT = 2000;
// O que a tela vazia diz sobre a conversa guardada, conforme o que o servidor respondeu.
const EMPTY_NOTE: Record<HistoryState, string> = {
  error: 'Não consegui buscar a conversa recente agora. Você pode escrever normalmente: os gastos e os números são os mesmos do WhatsApp.',
  loading: 'Buscando a conversa recente…',
  off: 'A conversa não fica guardada nesta conta, então o que foi dito antes (aqui ou no WhatsApp) não aparece. Os gastos e os números são os mesmos nos dois. O que você escrever aqui não é enviado ao seu WhatsApp.',
  ready: 'Ainda não há conversa recente guardada. O que você escrever aqui não é enviado ao seu WhatsApp; os gastos e os números são os mesmos nos dois.',
};
const DEMO_NOTE = 'Esta é a demonstração: não há conta por trás, então nada do que você escrever aqui é anotado, respondido de verdade ou guardado.';

// A conversa com o SalvaMoney: o mesmo assistente do WhatsApp, sobre os mesmos dados.
export default function ChatScreen() {
  const { colors } = useAppTheme();
  const { busy, earlier, history, messages, retry, send } = useChat();
  const { status } = useSession();
  const [text, setText] = useState('');
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const canSend = text.trim().length > 0 && !busy;

  const submit = () => {
    if (canSend) {
      send(text);
      setText('');
    }
  };

  return (
    <Screen scroll={false} testID="tela-conversa" title="Conversa">
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.fill}>
        <ScrollView
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}
          ref={scroll}
          style={styles.fill}
          testID="mensagens">
          {messages.length === 0 ? (
            <View style={{ gap: Space.sm, backgroundColor: colors.card, padding: Space.lg, borderRadius: 18 }} testID="conversa-vazia">
              <Txt tone="muted">Escreva como você escreveria no WhatsApp. Por exemplo: padaria 12, quanto gastei este mês, ou quanto posso gastar hoje.</Txt>
              <Txt size="small" tone="muted">{status === 'demo' ? DEMO_NOTE : EMPTY_NOTE[history]}</Txt>
            </View>
          ) : null}
          {messages.slice(0, earlier).map((message) => <Bubble key={message.id} message={message} onRetry={() => retry(message.id)} retryDisabled={busy} />)}
          {earlier > 0 ? (
            <View style={[styles.note, { borderColor: colors.border }]} testID="conversa-anterior">
              <Txt size="small" tone="muted">
                Acima, a conversa recente que o SalvaMoney guarda para ter contexto, do WhatsApp e do aplicativo. É uma cópia resumida: sem quebras de linha, e com documentos, e-mails e números longos escondidos. Para apagá-la, escreva: apagar memória.
              </Txt>
            </View>
          ) : null}
          {messages.slice(earlier).map((message) => <Bubble key={message.id} message={message} onRetry={() => retry(message.id)} retryDisabled={busy} />)}
          {busy ? <Txt size="small" testID="respondendo" tone="muted">Respondendo…</Txt> : null}
        </ScrollView>

        <View style={[styles.composer, { borderTopColor: colors.border }]}>
          <TextInput
            accessibilityLabel="Mensagem para o SalvaMoney"
            maxLength={MAX_TEXT}
            multiline
            onChangeText={setText}
            onKeyPress={(event) => {
              // No navegador, Enter envia e Shift+Enter quebra a linha.
              const key = event.nativeEvent as unknown as { key: string; shiftKey?: boolean };

              if (Platform.OS === 'web' && key.key === 'Enter' && !key.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            numberOfLines={Platform.OS === 'web' ? 1 : undefined}
            placeholder="Escreva uma mensagem"
            placeholderTextColor={colors.muted}
            style={[styles.input, { backgroundColor: colors.card, borderColor: colors.border, color: colors.text }]}
            testID="campo-mensagem"
            value={text}
          />
          <Pressable
            accessibilityLabel="Enviar"
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSend }}
            disabled={!canSend}
            onPress={submit}
            style={[styles.send, { backgroundColor: colors.accent, opacity: canSend ? 1 : 0.5 }]}
            testID="enviar">
            <Text style={[styles.sendLabel, { color: colors.accentText }]}>Enviar</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}

function Bubble({ message, onRetry, retryDisabled }: { message: ChatMessage; onRetry(): void; retryDisabled: boolean }) {
  const { colors } = useAppTheme();

  if (message.from === 'note') {
    return (
      <View style={[styles.note, { borderColor: colors.border }]} testID="nota">
        <Txt size="small" tone="muted">{message.text}</Txt>
      </View>
    );
  }

  const mine = message.from === 'me';

  return (
    <View style={[styles.bubbleRow, mine ? styles.right : styles.left]}>
      <View style={[styles.bubble, { backgroundColor: mine ? colors.accentSoft : colors.card, borderColor: colors.border }]} testID={mine ? 'minha-mensagem' : 'resposta'}>
        {mine ? <Txt selectable>{message.text}</Txt> : <Rich text={message.text} />}
      </View>
      {message.state === 'failed' ? (
        <View style={{ alignItems: 'flex-end', gap: Space.xs }}>
          <Txt size="small" testID="falha-envio" tone="danger">{message.error || 'Não foi enviada.'}</Txt>
          <Pressable accessibilityRole="button" disabled={retryDisabled} hitSlop={8} onPress={onRetry} testID="tentar-de-novo">
            <Text style={[styles.retry, { color: colors.accent }]}>Tentar de novo</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bubble: { borderRadius: 16, borderWidth: 1, maxWidth: '88%', paddingHorizontal: Space.md, paddingVertical: Space.md },
  bubbleRow: { gap: Space.xs },
  composer: { alignItems: 'flex-end', borderTopWidth: 1, flexDirection: 'row', gap: Space.sm, paddingTop: Space.md },
  fill: { flex: 1, minHeight: 0 },
  input: { minWidth: 0, borderRadius: 14, borderWidth: 1, flex: 1, fontSize: 16, maxHeight: 140, minHeight: 48, paddingHorizontal: Space.md, paddingVertical: Space.md },
  left: { alignItems: 'flex-start' },
  list: { gap: Space.md, paddingBottom: Space.md },
  note: { alignSelf: 'center', borderRadius: 10, borderStyle: 'dashed', borderWidth: 1, maxWidth: '92%', padding: Space.sm },
  retry: { fontSize: 14, fontWeight: '700', textDecorationLine: 'underline' },
  right: { alignItems: 'flex-end' },
  send: { alignItems: 'center', borderRadius: 14, justifyContent: 'center', minHeight: 48, paddingHorizontal: Space.lg },
  sendLabel: { fontSize: 14, fontWeight: '700' },
});
