import type { AccessKey, AccessKeyList, ActionResult, ActivityEvent, Api, ChatHistory, ChatReply, Claim, Device, ExpenseMonth, HistoryMessage, Me, NewAccessKey, Pairing, Panel, PlanView } from './types';

// Cliente da API v1. Não tem regra de negócio nem faz conta: pede, confere o formato mínimo e entrega.
// Nenhuma chave de serviço mora aqui: só o endereço do servidor e a sessão do próprio aparelho.

const DEFAULT_TIMEOUT_MS = 15000;
// A conversa pode esperar o modelo de IA responder.
const CHAT_TIMEOUT_MS = 60000;
const BOM = '\uFEFF';
// O formato de uma chave de acesso. Qualquer outra coisa na resposta da criação é erro do servidor.
const ACCESS_KEY = /^smk_[\w-]{43}$/;
// A conversa recente: quantas mensagens a tela mostra e o tamanho máximo de cada uma.
const MAX_HISTORY = 60;
const MAX_HISTORY_TEXT = 2000;

const MESSAGES: Record<string, string> = {
  bad_request: 'Não consegui enviar esse pedido.',
  busy: 'Muita gente entrando ao mesmo tempo. Tente de novo em alguns minutos.',
  // A tentativa anterior da mesma mensagem parou no meio. Não é "já processada": pode não ter entrado.
  in_progress: 'A tentativa anterior dessa mensagem não terminou. Confira em Gastos se ela entrou e, se não entrou, tente de novo em alguns minutos.',
  internal: 'O servidor teve um problema. Tente de novo daqui a pouco.',
  key_limit: 'Você já tem o máximo de chaves de acesso. Revogue uma para criar outra.',
  network: 'Sem conexão com o servidor. Confira a internet e tente de novo.',
  not_found: 'Não encontrei isso na sua conta.',
  plan_limit: 'Você chegou ao limite do seu plano neste mês.',
  timeout: 'O servidor demorou demais para responder. Tente de novo.',
  too_many_requests: 'Muitas tentativas seguidas. Espere um pouco e tente de novo.',
  unauthorized: 'Sua sessão foi encerrada. Entre de novo.',
};

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds: number | null;
  readonly body: unknown;

  constructor(status: number, code: string, { body = null, retryAfterSeconds = null }: { body?: unknown; retryAfterSeconds?: number | null } = {}) {
    super(MESSAGES[code] || MESSAGES.internal);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.body = body;
  }
}

// A mensagem que a pessoa lê. Nunca o texto cru de um erro técnico.
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.code === 'too_many_requests' && error.retryAfterSeconds
      ? `Muitas tentativas seguidas. Espere ${waitLabel(error.retryAfterSeconds)} e tente de novo.`
      : error.message;
  }

  return MESSAGES.internal;
}

function waitLabel(seconds: number): string {
  return seconds < 90 ? `${Math.max(1, Math.round(seconds))} segundos` : `${Math.round(seconds / 60)} minutos`;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

interface Options {
  baseUrl: string;
  fetchImpl?: FetchLike;
  getToken?: () => string | null;
  // A sessão deixou de valer no servidor: quem usa o cliente volta para a tela de entrada.
  onUnauthorized?: () => void;
}

interface RequestOptions {
  body?: unknown;
  method?: string;
  // Status que fazem parte da resposta esperada e não viram erro.
  expected?: number[];
  auth?: boolean;
  timeoutMs?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);

function accessKey(value: unknown): AccessKey | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id) {
    return null;
  }

  return {
    createdAt: String(value.createdAt || ''),
    expired: value.expired === true,
    expiresAt: String(value.expiresAt || ''),
    id: value.id,
    lastUsedAt: typeof value.lastUsedAt === 'string' && value.lastUsedAt ? value.lastUsedAt : null,
    name: String(value.name || ''),
    scopes: texts(value.scopes),
  };
}

export function normalizeBaseUrl(value: string | undefined | null): string {
  return String(value || '').trim().replace(/\/+$/, '');
}

export function createApi({ baseUrl, fetchImpl = fetch, getToken = () => null, onUnauthorized = () => {} }: Options): Api {
  const root = `${normalizeBaseUrl(baseUrl)}/api/v1`;

  async function request(path: string, { auth = true, body, expected = [], method = body === undefined ? 'GET' : 'POST', timeoutMs = DEFAULT_TIMEOUT_MS }: RequestOptions = {}) {
    const token = auth ? getToken() : null;

    if (auth && !token) {
      throw new ApiError(401, 'unauthorized');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;

    try {
      response = await fetchImpl(`${root}${path}`, {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: {
          Accept: 'application/json, text/csv',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        method,
        signal: controller.signal,
      });
    } catch {
      throw new ApiError(0, controller.signal.aborted ? 'timeout' : 'network');
    } finally {
      clearTimeout(timer);
    }

    const text = await response.text().catch(() => '');
    const isJson = (response.headers.get('content-type') || '').includes('json');
    let data: unknown = null;

    if (isJson && text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }

    if (response.ok || expected.includes(response.status)) {
      return { data, status: response.status, text };
    }

    if (response.status === 401 && auth) {
      onUnauthorized();
    }

    const code = isRecord(data) && isRecord(data.error) && typeof data.error.code === 'string' ? data.error.code : 'internal';
    const retry = Number(response.headers.get('retry-after'));

    throw new ApiError(response.status, code, { body: data, retryAfterSeconds: Number.isFinite(retry) && retry > 0 ? retry : null });
  }

  // Uma resposta 200 que não tem o formato combinado é erro do servidor, não dado para mostrar.
  function record(data: unknown): Record<string, unknown> {
    if (!isRecord(data)) {
      throw new ApiError(502, 'internal');
    }

    return data;
  }

  return {
    isDemo: false,

    async loginPin(phone, pin, device) {
      const { data, status } = await request('/auth/pin', { auth: false, body: { device, phone, pin }, expected: [401] });
      if (status === 401) return null;
      if (!isRecord(data) || typeof data.token !== 'string' || !data.token) throw new ApiError(502, 'internal');
      return data.token;
    },

    async startPairing(device) {
      const data = record((await request('/auth/pairing', { auth: false, body: { device } })).data);

      if (typeof data.id !== 'string' || typeof data.secret !== 'string' || typeof data.code !== 'string') {
        throw new ApiError(502, 'internal');
      }

      return {
        code: data.code,
        expiresAt: String(data.expiresAt || ''),
        id: data.id,
        pollAfterSeconds: Math.min(Math.max(Number(data.pollAfterSeconds) || 3, 2), 30),
        secret: data.secret,
        // Só um link do WhatsApp é aberto: nenhum outro endereço vindo do servidor vira botão.
        whatsappLink: typeof data.whatsappLink === 'string' && data.whatsappLink.startsWith('https://wa.me/') ? data.whatsappLink : null,
      } satisfies Pairing;
    },

    async claimPairing(id, secret) {
      const { data } = await request('/auth/pairing/claim', { auth: false, body: { id, secret }, expected: [404, 410] });
      const status = isRecord(data) ? data.status : null;

      if (status === 'approved' && isRecord(data) && typeof data.token === 'string' && data.token) {
        return { status: 'approved', token: data.token } satisfies Claim;
      }

      if (status === 'pending' || status === 'expired' || status === 'refused' || status === 'unknown') {
        return { status } satisfies Claim;
      }

      throw new ApiError(502, 'internal');
    },

    async logout() {
      await request('/auth/logout', { method: 'POST' });
    },

    async me() {
      const data = record((await request('/me')).data);
      const user = record(data.user);
      const device = record(data.device);
      const whatsapp = isRecord(data.channels) && isRecord(data.channels.whatsapp) ? data.channels.whatsapp : {};

      return {
        channels: { whatsapp: { ending: String(whatsapp.ending || ''), linked: whatsapp.linked === true } },
        device: { id: String(device.id || ''), name: String(device.name || ''), since: String(device.since || '') },
        features: isRecord(data.features) ? Object.fromEntries(Object.entries(data.features).map(([name, on]) => [name, on === true])) : {},
        user: { id: String(user.id || ''), name: String(user.name || '') },
      } satisfies Me;
    },

    async plan() {
      const data = record((await request('/plan')).data);

      return (data.enabled === true ? data : { enabled: false, limits: null, plan: null, usage: null }) as unknown as PlanView;
    },

    async devices() {
      return listOf<Device>(record((await request('/devices')).data).devices);
    },

    async removeDevice(id) {
      await request(`/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },

    async activity() {
      return listOf<ActivityEvent>(record((await request('/activity')).data).events);
    },

    async dashboard() {
      return record(record((await request('/dashboard')).data).painel) as Panel;
    },

    async act(action) {
      const data = record((await request('/dashboard/actions', { body: action })).data);

      return {
        desfazer: typeof data.desfazer === 'string' && data.desfazer ? data.desfazer : null,
        mensagem: typeof data.mensagem === 'string' ? data.mensagem : '',
        painel: record(data.painel) as Panel,
      } satisfies ActionResult;
    },

    async expenses(month) {
      const data = record((await request(month ? `/expenses?month=${encodeURIComponent(month)}` : '/expenses')).data);

      if (!Number.isSafeInteger(data.totalCents)) {
        throw new ApiError(502, 'internal');
      }

      return { items: listOf(data.items), month: typeof data.month === 'string' ? data.month : null, totalCents: data.totalCents as number } satisfies ExpenseMonth;
    },

    async exportCsv(month) {
      const { text } = await request(`/expenses/export?month=${encodeURIComponent(month)}`);

      // O arquivo começa com uma marca que faz a planilha ler os acentos certos. Ao ler a resposta
      // como texto, o navegador some com ela; aqui ela volta para o começo.
      return text.startsWith(BOM) ? text : `${BOM}${text}`;
    },

    // A conversa recente, de qualquer canal. O servidor manda só a da conta desta sessão; aqui
    // fica só o que tem o formato esperado, e nada além do que a tela aguenta mostrar.
    async chatHistory() {
      const data = record((await request('/chat/messages')).data);
      const messages = listOf<unknown>(data.messages).flatMap((item) => {
        if (!isRecord(item) || (item.from !== 'me' && item.from !== 'bot') || typeof item.text !== 'string' || !item.text.trim()) {
          return [];
        }

        return [{ at: typeof item.at === 'string' && !Number.isNaN(Date.parse(item.at)) ? item.at : '', from: item.from, text: item.text.slice(0, MAX_HISTORY_TEXT) } satisfies HistoryMessage];
      });

      return { messages: messages.slice(-MAX_HISTORY), stored: data.stored === true } satisfies ChatHistory;
    },

    async sendMessage(text, clientMessageId) {
      const { data, status } = await request('/chat/messages', { body: { clientMessageId, text }, expected: [409], timeoutMs: CHAT_TIMEOUT_MS });

      // O servidor reiniciou e só lembra que a mensagem já foi processada.
      if (status === 409) {
        return { alreadyProcessed: true, duplicate: true, reply: '' } satisfies ChatReply;
      }

      const body = record(data);

      return { duplicate: body.duplicate === true, reply: typeof body.reply === 'string' ? body.reply : '' } satisfies ChatReply;
    },

    async accessKeys() {
      const data = record((await request('/access-keys')).data);
      const count = (value: unknown, fallback: number) => (Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : fallback);

      return {
        defaultDays: count(data.defaultDays, 90),
        keys: listOf<unknown>(data.keys).map(accessKey).filter((key): key is AccessKey => key !== null),
        max: count(data.max, 5),
        maxDays: count(data.maxDays, 365),
        scopes: listOf<unknown>(data.scopes).flatMap((scope) => (isRecord(scope) && typeof scope.id === 'string' && scope.id ? [{ description: String(scope.description || scope.id), id: scope.id }] : [])),
      } satisfies AccessKeyList;
    },

    async createAccessKey({ days, name, scopes }) {
      const data = record((await request('/access-keys', { body: { days, name, scopes } })).data);
      const key = accessKey(data.key);

      if (!key || typeof data.token !== 'string' || !ACCESS_KEY.test(data.token)) {
        throw new ApiError(502, 'internal');
      }

      return { key, token: data.token } satisfies NewAccessKey;
    },

    async revokeAccessKey(id) {
      await request(`/access-keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
  };
}
