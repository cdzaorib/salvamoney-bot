// No navegador não existe cofre. A chave da sessão fica em sessionStorage: some quando a aba fecha e
// não é enviada sozinha a nenhum site. Um script malicioso rodando NESTA página conseguiria lê-la;
// por isso a página não carrega script de terceiros. A preferência de tema não é segredo.
const TOKEN = 'salvamoney.sessao';
const THEME = 'salvamoney.tema';

function area(kind: 'session' | 'local'): Storage | null {
  try {
    return kind === 'session' ? globalThis.sessionStorage : globalThis.localStorage;
  } catch {
    return null;
  }
}

function read(kind: 'session' | 'local', key: string): string | null {
  try {
    return area(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(kind: 'session' | 'local', key: string, value: string | null): void {
  try {
    if (value === null) {
      area(kind)?.removeItem(key);
    } else {
      area(kind)?.setItem(key, value);
    }
  } catch {
    // Navegação privada pode recusar: a sessão vale só enquanto a página estiver aberta.
  }
}

export const loadToken = async () => read('session', TOKEN);
export const saveToken = async (token: string | null) => write('session', TOKEN, token);
export const loadThemePreference = async () => read('local', THEME);
export const saveThemePreference = async (value: string) => write('local', THEME, value);
