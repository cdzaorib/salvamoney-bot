import * as SecureStore from 'expo-secure-store';

// No celular, a chave da sessão fica no cofre do aparelho (Keychain no iPhone, Keystore no Android).
// A preferência de tema não é segredo, mas fica no mesmo lugar para não trazer outra dependência.
const TOKEN = 'salvamoney.sessao';
const THEME = 'salvamoney.tema';

async function read(key: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

async function write(key: string, value: string | null): Promise<void> {
  try {
    if (value === null) {
      await SecureStore.deleteItemAsync(key);
    } else {
      await SecureStore.setItemAsync(key, value);
    }
  } catch {
    // Sem cofre disponível, a sessão vale só enquanto o aplicativo estiver aberto.
  }
}

export const loadToken = () => read(TOKEN);
export const saveToken = (token: string | null) => write(TOKEN, token);
export const loadThemePreference = () => read(THEME);
export const saveThemePreference = (value: string) => write(THEME, value);
