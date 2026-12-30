import { DarkTheme, DefaultTheme, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import AppTabs from '@/components/app-tabs';
import { Loading } from '@/components/ui';
import { ChatProvider } from '@/lib/chat';
import { SessionProvider, useSession } from '@/lib/session';
import { AppThemeProvider, useAppTheme } from '@/lib/theme';
import LoginScreen from '@/screens/login';

void SplashScreen.preventAutoHideAsync();

// Sem sessão, a única tela é a de entrada: nenhuma tela de dados existe para quem não entrou.
function Gate() {
  const { status } = useSession();
  const { colors, dark } = useAppTheme();

  useEffect(() => {
    if (status !== 'loading') {
      void SplashScreen.hideAsync();
    }
  }, [status]);

  return (
    <ThemeProvider value={dark ? DarkTheme : DefaultTheme}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <View style={{ backgroundColor: colors.background, flex: 1 }}>
        {status === 'loading' ? <Loading /> : status === 'signedOut' ? <LoginScreen /> : <AppTabs />}
      </View>
    </ThemeProvider>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AppThemeProvider>
        <SessionProvider>
          <ChatProvider>
            <Gate />
          </ChatProvider>
        </SessionProvider>
      </AppThemeProvider>
    </SafeAreaProvider>
  );
}
