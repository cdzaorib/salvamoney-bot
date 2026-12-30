import { normalizeBaseUrl } from './api';

// O endereço do servidor do SalvaMoney, definido na hora de montar o aplicativo. É público por
// natureza: qualquer pessoa com o aplicativo consegue vê-lo. Por isso NENHUM segredo entra aqui.

const LOOPBACK = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;
// Redes de casa e o endereço que o emulador de Android usa para falar com o computador.
const PRIVATE = /^http:\/\/(?:10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)(?::\d+)?$/;

// A chave da sessão viaja em todo pedido, então o endereço precisa ser https. Sem criptografia só
// vale o próprio computador e, durante o desenvolvimento, a rede local.
export function isSafeServerUrl(url: string, development: boolean): boolean {
  if (/^https:\/\/[^\s/?#@]+$/.test(url)) {
    return true;
  }

  return LOOPBACK.test(url) || (development && PRIVATE.test(url));
}

export const API_URL = normalizeBaseUrl(process.env.EXPO_PUBLIC_API_URL);
