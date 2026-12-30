import { useRef, useState, type ComponentRef } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Rich, Screen, Txt } from '@/components/ui';
import { useChat, type ChatMessage } from '@/lib/chat';
import { Space, useAppTheme } from '@/lib/theme';

const MAX_TEXT = 2000;

// A conversa com o SalvaMoney: o mesmo assistente do WhatsApp, sobre os mesmos dados.
export default function ChatScreen() {
  const { colors } = useAppTheme();
  const { busy, messages, retry, send } = useChat();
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
            <View style={{ gap: Space.sm }} testID="conversa-vazia">
              <Txt tone="muted">Escreva como você escreveria no WhatsApp. Por exemplo: padaria 12, quanto gastei este mês, ou quanto posso gastar hoje.</Txt>
              <Txt size="small" tone="muted">
                O que você escreve aqui não aparece no WhatsApp, e o de lá não aparece aqui. Os gastos e os números são os mesmos nos dois. Esta tela não guarda a conversa: ao fechar o aplicativo, ela some daqui.
              </Txt>
            </View>
          ) : null}
          {messages.map((message) => <Bubble key={message.id} message={message} onRetry={() => retry(message.id)} retryDisabled={busy} />)}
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
  bubble: { borderRadius: 14, borderWidth: 1, maxWidth: '88%', paddingHorizontal: Space.md, paddingVertical: Space.sm },
  bubbleRow: { gap: Space.xs },
  composer: { alignItems: 'flex-end', borderTopWidth: 1, flexDirection: 'row', gap: Space.sm, paddingTop: Space.md },
  fill: { flex: 1 },
  input: { borderRadius: 10, borderWidth: 1, flex: 1, fontSize: 16, maxHeight: 140, minHeight: 48, paddingHorizontal: Space.md, paddingVertical: Space.md },
  left: { alignItems: 'flex-start' },
  list: { gap: Space.md, paddingBottom: Space.md },
  note: { alignSelf: 'center', borderRadius: 10, borderStyle: 'dashed', borderWidth: 1, maxWidth: '92%', padding: Space.sm },
  retry: { fontSize: 14, fontWeight: '700', textDecorationLine: 'underline' },
  right: { alignItems: 'flex-end' },
  send: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', minHeight: 48, paddingHorizontal: Space.lg },
  sendLabel: { fontSize: 16, fontWeight: '700' },
});
