import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform, useColorScheme } from 'react-native';

import { loadThemePreference, saveThemePreference } from './storage';

// Cores do aplicativo no claro e no escuro. Texto sobre fundo com contraste de leitura confortável.
const LIGHT = {
  accent: '#0b6e4f',
  accentSoft: '#dff3ea',
  accentText: '#ffffff',
  background: '#f6f7f9',
  border: '#d9dee4',
  card: '#ffffff',
  danger: '#a4262c',
  dangerSoft: '#fde7e9',
  demo: '#7a4b00',
  demoSoft: '#fff1cc',
  muted: '#55616e',
  text: '#16202b',
};
const DARK: typeof LIGHT = {
  accent: '#42edaa',
  accentSoft: '#173a2e',
  accentText: '#0c1a14',
  background: '#080c0a',
  border: '#29342f',
  card: '#111715',
  danger: '#ff9aa2',
  dangerSoft: '#43191d',
  demo: '#ffd27a',
  demoSoft: '#3d2f10',
  muted: '#a3b5ad',
  text: '#e8edf2',
};

export type Palette = typeof LIGHT;
export type ThemePreference = 'system' | 'light' | 'dark';

interface ThemeValue {
  colors: Palette;
  dark: boolean;
  preference: ThemePreference;
  setPreference(value: ThemePreference): void;
}

const ThemeContext = createContext<ThemeValue | null>(null);
const isPreference = (value: unknown): value is ThemePreference => value === 'system' || value === 'light' || value === 'dark';

export function AppThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [preference, setValue] = useState<ThemePreference>(Platform.OS === 'web' ? 'dark' : 'system');

  useEffect(() => {
    let alive = true;

    loadThemePreference().then((saved) => {
      if (alive && isPreference(saved)) {
        setValue(saved);
      }
    });

    return () => {
      alive = false;
    };
  }, []);

  const setPreference = useCallback((value: ThemePreference) => {
    setValue(value);
    void saveThemePreference(value);
  }, []);
  const dark = preference === 'system' ? system === 'dark' : preference === 'dark';
  const value = useMemo(() => ({ colors: dark ? DARK : LIGHT, dark, preference, setPreference }), [dark, preference, setPreference]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useAppTheme(): ThemeValue {
  const value = useContext(ThemeContext);

  if (!value) {
    throw new Error('useAppTheme fora do AppThemeProvider');
  }

  return value;
}

export const Space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const MAX_WIDTH = 720;
