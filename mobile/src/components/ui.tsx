import type { ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { parseEmphasis } from '@/lib/format';
import { useSession } from '@/lib/session';
import { MAX_WIDTH, Space, useAppTheme } from '@/lib/theme';
import type { Nature } from '@/lib/types';

// As peças de tela do aplicativo. Poucas, para as telas ficarem parecidas entre si.

type Tone = 'text' | 'muted' | 'accent' | 'danger';
type Size = 'title' | 'heading' | 'body' | 'small' | 'big';

const web = Platform.OS === 'web';
const SIZES: Record<Size, TextStyle> = {
  big: { fontSize: 34, fontWeight: '700', lineHeight: 40 },
  body: { fontSize: web ? 14 : 16, lineHeight: web ? 20 : 23 },
  heading: { fontSize: web ? 16 : 17, fontWeight: '700', lineHeight: 23 },
  small: { fontSize: web ? 12 : 14, lineHeight: web ? 18 : 20 },
  title: { fontSize: web ? 20 : 24, fontWeight: '700', lineHeight: 30 },
};

interface TxtProps {
  children: ReactNode;
  size?: Size;
  tone?: Tone;
  style?: StyleProp<TextStyle>;
  selectable?: boolean;
  role?: 'header';
  testID?: string;
  // Em uma linha com rótulo e valor: o rótulo ocupa o que sobra, e o valor nunca quebra no meio.
  part?: 'label' | 'value';
}

export function Txt({ children, part, role, selectable, size = 'body', style, testID, tone = 'text' }: TxtProps) {
  const { colors } = useAppTheme();

  return (
    <Text
      accessibilityRole={role}
      numberOfLines={part === 'value' ? 1 : undefined}
      selectable={selectable}
      style={[SIZES[size], { color: colors[tone] }, part === 'label' && styles.label, part === 'value' && styles.value, style]}
      testID={testID}>
      {children}
    </Text>
  );
}

// Texto escrito como no WhatsApp (*negrito*, _itálico_), desenhado com os destaques.
export function Rich({ size = 'body', text, tone = 'text' }: { text: string; size?: Size; tone?: Tone }) {
  return (
    <Txt selectable size={size} tone={tone}>
      {parseEmphasis(text).map((part, index) => (
        <Text key={index} style={[part.bold && styles.bold, part.italic && styles.italic]}>
          {part.text}
        </Text>
      ))}
    </Txt>
  );
}

export function Card({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const { colors } = useAppTheme();

  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, style]} testID={testID}>
      {children}
    </View>
  );
}

interface ButtonProps {
  label: string;
  onPress(): void;
  kind?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  busy?: boolean;
  testID?: string;
  hint?: string;
}

export function Button({ busy = false, disabled = false, hint, kind = 'primary', label, onPress, testID }: ButtonProps) {
  const { colors } = useAppTheme();
  const off = disabled || busy;
  const background = kind === 'primary' ? colors.accent : kind === 'danger' ? colors.dangerSoft : 'transparent';
  const color = kind === 'primary' ? colors.accentText : kind === 'danger' ? colors.danger : colors.accent;

  return (
    <Pressable
      accessibilityHint={hint}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: off }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [styles.button, { backgroundColor: background, borderColor: kind === 'secondary' ? colors.border : 'transparent', opacity: off ? 0.55 : pressed ? 0.8 : 1 }]}
      testID={testID}>
      {busy ? <ActivityIndicator color={color} /> : <Text style={[styles.buttonLabel, { color }]}>{label}</Text>}
    </Pressable>
  );
}

// O aviso que aparece em TODAS as telas da demonstração.
export function DemoBanner() {
  const { colors } = useAppTheme();
  const { leaveDemo, status } = useSession();

  if (status !== 'demo') {
    return null;
  }

  return (
    <View accessibilityRole="alert" style={[styles.demo, { backgroundColor: colors.demoSoft, borderColor: colors.demo }]} testID="aviso-demo">
      <Text style={[styles.demoText, { color: colors.demo }]}>Demonstração: todos os números desta tela são inventados.</Text>
      <Pressable accessibilityRole="button" hitSlop={8} onPress={leaveDemo} testID="sair-demo">
        <Text style={[styles.demoLink, { color: colors.demo }]}>Sair da demonstração</Text>
      </Pressable>
    </View>
  );
}

interface ScreenProps {
  headerAction?: ReactNode;
  title: string;
  children: ReactNode;
  onRefresh?(): void;
  refreshing?: boolean;
  scroll?: boolean;
  testID?: string;
}

export function Screen({ headerAction, children, onRefresh, refreshing = false, scroll = true, testID, title }: ScreenProps) {
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();
  const content = (
    <View style={[styles.content, Platform.OS === 'web' && testID === 'tela-inicio' && { maxWidth: 1216 }, Platform.OS === 'web' && testID === 'tela-entrar' && { maxWidth: 520 }, !scroll && styles.fill]}>
      <DemoBanner />
      <View style={styles.titleRow}>
        <Txt part="label" role="header" size="title">{title}</Txt>
        {/* No navegador não existe o gesto de puxar para atualizar. */}
        {onRefresh && Platform.OS === 'web' ? <Button busy={refreshing} kind="secondary" label="Atualizar" onPress={onRefresh} testID="atualizar" /> : null}
        {headerAction}
      </View>
      {children}
    </View>
  );

  return (
    <View style={[styles.fill, { backgroundColor: colors.background, paddingTop: insets.top }]} testID={testID}>
      {scroll ? (
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          refreshControl={onRefresh ? <RefreshControl onRefresh={onRefresh} refreshing={refreshing} tintColor={colors.accent} /> : undefined}>
          {content}
        </ScrollView>
      ) : content}
    </View>
  );
}

export function Loading({ label = 'Carregando…' }: { label?: string }) {
  const { colors } = useAppTheme();

  return (
    <View accessibilityLabel={label} accessibilityRole="progressbar" style={styles.center}>
      <ActivityIndicator color={colors.accent} size="large" />
      <Txt size="small" tone="muted">{label}</Txt>
    </View>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?(): void }) {
  const { colors } = useAppTheme();

  return (
    <View accessibilityRole="alert" style={[styles.card, { backgroundColor: colors.dangerSoft, borderColor: colors.danger }]} testID="erro">
      <Txt tone="danger">{message}</Txt>
      {onRetry ? <Button kind="secondary" label="Tentar de novo" onPress={onRetry} /> : null}
    </View>
  );
}

const NATURES: Record<Nature, { label: string; help: string }> = {
  calculado: { help: 'Conta feita com a renda que você informou e o que você anotou.', label: 'calculado' },
  informado: { help: 'Valor que você informou.', label: 'informado por você' },
  observado: { help: 'Lido no banco conectado.', label: 'visto no banco' },
  previsto: { help: 'Estimativa pelo seu ritmo de gastos. Não é saldo.', label: 'estimativa' },
};

// Diz de onde vem um número: visto no banco, informado, calculado ou estimado.
export function NatureTag({ nature }: { nature: Nature | undefined }) {
  const { colors } = useAppTheme();
  const info = nature ? NATURES[nature] : undefined;

  if (!info) {
    return null;
  }

  const estimate = nature === 'previsto';

  return (
    <View accessibilityHint={info.help} accessibilityLabel={info.label} style={[styles.tag, { backgroundColor: estimate ? colors.demoSoft : colors.accentSoft }]}>
      <Text style={[styles.tagText, { color: estimate ? colors.demo : colors.accent }]}>{web && nature === 'informado' ? 'informado' : info.label}</Text>
    </View>
  );
}

export function natureHelp(nature: Nature | undefined): string {
  return nature ? NATURES[nature]?.help ?? '' : '';
}

// Uma barra de proporção (0 a 1), para comparar categorias sem gráfico.
export function Bar({ ratio }: { ratio: number }) {
  const { colors } = useAppTheme();
  const width = `${Math.round(Math.min(Math.max(ratio, 0), 1) * 100)}%` as const;

  return (
    <View style={[styles.barTrack, { backgroundColor: colors.border }]}>
      <View style={[styles.barFill, { backgroundColor: colors.accent, width }]} />
    </View>
  );
}

export function Row({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.row, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  barFill: { borderRadius: 4, height: 8 },
  barTrack: { borderRadius: 4, height: 8, overflow: 'hidden' },
  bold: { fontWeight: '700' },
  button: { alignItems: 'center', borderRadius: 10, borderWidth: 1, justifyContent: 'center', minHeight: web ? 44 : 48, minWidth: 44, paddingHorizontal: web ? Space.md : Space.lg, paddingVertical: web ? Space.sm : Space.md },
  buttonLabel: { fontSize: web ? 14 : 16, fontWeight: '700' },
  card: { borderRadius: web ? 18 : 14, borderWidth: 1, gap: Space.md, padding: Space.lg },
  center: { alignItems: 'center', gap: Space.md, justifyContent: 'center', paddingVertical: Space.xxl },
  content: { alignSelf: 'center', gap: Space.lg, maxWidth: MAX_WIDTH, padding: Space.lg, width: '100%' },
  demo: { borderRadius: 10, borderWidth: 1, gap: Space.xs, padding: Space.md },
  demoLink: { fontSize: 14, fontWeight: '700', textDecorationLine: 'underline' },
  demoText: { fontSize: 14, fontWeight: '600', lineHeight: 20 },
  fill: { flex: 1 },
  italic: { fontStyle: 'italic' },
  label: { flex: 1, minWidth: 0 },
  row: { alignItems: 'center', flexDirection: 'row', gap: Space.md, justifyContent: 'space-between' },
  scroll: { flexGrow: 1, paddingBottom: Space.xl },
  tag: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: web ? 6 : Space.sm, paddingVertical: 2 },
  tagText: { fontSize: 12, fontWeight: '700' },
  titleRow: { alignItems: 'center', flexDirection: 'row', gap: Space.md, justifyContent: 'space-between' },
  value: { flexShrink: 0, textAlign: 'right' },
});
