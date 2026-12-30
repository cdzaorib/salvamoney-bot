import { TabList, TabSlot, TabTrigger, Tabs, type TabListProps, type TabTriggerSlotProps } from 'expo-router/ui';
import type { ComponentProps } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MAX_WIDTH, Space, useAppTheme } from '@/lib/theme';

// As quatro telas do aplicativo, com a barra embaixo. A mesma barra vale no celular e no navegador.
export default function AppTabs() {
  return (
    <Tabs style={styles.fill}>
      <TabSlot style={styles.fill} />
      <TabList asChild>
        <TabBar>
          <TabTrigger asChild href="/" name="inicio">
            <TabButton label="Início" />
          </TabTrigger>
          <TabTrigger asChild href="/gastos" name="gastos">
            <TabButton label="Gastos" />
          </TabTrigger>
          <TabTrigger asChild href="/conversa" name="conversa">
            <TabButton label="Conversa" />
          </TabTrigger>
          <TabTrigger asChild href="/conta" name="conta">
            <TabButton label="Conta" />
          </TabTrigger>
        </TabBar>
      </TabList>
    </Tabs>
  );
}

function TabBar(props: TabListProps) {
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();

  return (
    <View {...props} accessibilityRole="tablist" style={[styles.bar, { backgroundColor: colors.card, borderTopColor: colors.border, paddingBottom: Math.max(insets.bottom, Space.sm) }]}>
      <View style={styles.inner}>{props.children}</View>
    </View>
  );
}

type TabButtonProps = Omit<TabTriggerSlotProps, 'ref' | 'children'> & Pick<ComponentProps<typeof Pressable>, 'ref'> & { label: string };

function TabButton({ isFocused, label, ...props }: TabButtonProps) {
  const { colors } = useAppTheme();

  return (
    <Pressable
      {...props}
      accessibilityLabel={label}
      accessibilityRole="tab"
      accessibilityState={{ selected: Boolean(isFocused) }}
      style={({ pressed }) => [styles.tab, { backgroundColor: isFocused ? colors.accentSoft : 'transparent', opacity: pressed ? 0.7 : 1 }]}
      testID={`aba-${label.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')}`}>
      <Text style={[styles.label, { color: isFocused ? colors.accent : colors.muted }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: { borderTopWidth: 1, paddingHorizontal: Space.sm, paddingTop: Space.sm },
  fill: { flex: 1 },
  inner: { alignSelf: 'center', flexDirection: 'row', gap: Space.xs, maxWidth: MAX_WIDTH, width: '100%' },
  label: { fontSize: 14, fontWeight: '700' },
  tab: { alignItems: 'center', borderRadius: 10, flex: 1, justifyContent: 'center', minHeight: 48 },
});
