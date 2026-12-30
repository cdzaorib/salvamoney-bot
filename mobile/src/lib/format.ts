// Formatação em português do Brasil, feita à mão para sair igual em todo aparelho.
// Dinheiro chega em centavos inteiros e nunca passa por número quebrado.

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

export function formatCents(cents: number | null | undefined): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) {
    return '—';
  }

  const value = Math.abs(Math.trunc(cents));
  const whole = String(Math.floor(value / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

  return `${cents < 0 ? '−' : ''}R$ ${whole},${String(value % 100).padStart(2, '0')}`;
}

export function isMonth(value: string): boolean {
  return /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value);
}

// '2026-09' → 'setembro de 2026'
export function formatMonth(month: string | null | undefined): string {
  if (!month || !isMonth(month)) {
    return '';
  }

  return `${MONTHS[Number(month.slice(5)) - 1]} de ${month.slice(0, 4)}`;
}

export function addMonths(month: string, delta: number): string {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1 + delta;

  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

// O mês de hoje no relógio do aparelho.
export function currentMonth(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

// '2026-09-25' → '25/09'
export function formatDay(date: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date || ''));

  return match ? `${match[3]}/${match[2]}` : '';
}

// '2026-09-25' → '25/09/2026'
export function formatDate(date: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date || ''));

  return match ? `${match[3]}/${match[2]}/${match[1]}` : '';
}

// Instante (ISO) → '25/09/2026 12:30', no horário do aparelho.
export function formatDateTime(iso: string | null | undefined): string {
  const date = new Date(String(iso || ''));

  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const two = (value: number) => String(value).padStart(2, '0');

  return `${two(date.getDate())}/${two(date.getMonth() + 1)}/${date.getFullYear()} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

// Instante (ISO) → '22:13', no horário do aparelho.
export function formatTime(iso: string | null | undefined): string {
  const date = new Date(String(iso || ''));

  return Number.isNaN(date.getTime()) ? '' : `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export interface Segment {
  text: string;
  bold: boolean;
  italic: boolean;
}

// O bot escreve como no WhatsApp: *negrito* e _itálico_. Aqui isso vira trechos para a tela desenhar.
// Só essas duas marcas são lidas; o resto do texto aparece exatamente como veio.
export function parseEmphasis(text: string): Segment[] {
  const segments: Segment[] = [];
  const pattern = /\*([^*\n]+)\*|(?<![\p{L}\p{N}])_([^_\n]+)_(?![\p{L}\p{N}])/gu;
  let last = 0;

  for (const match of String(text ?? '').matchAll(pattern)) {
    const start = match.index ?? 0;

    if (start > last) {
      segments.push({ bold: false, italic: false, text: text.slice(last, start) });
    }

    segments.push({ bold: match[1] !== undefined, italic: match[2] !== undefined, text: match[1] ?? match[2] });
    last = start + match[0].length;
  }

  if (last < text.length) {
    segments.push({ bold: false, italic: false, text: text.slice(last) });
  }

  return segments;
}

// Um identificador por mensagem enviada, no formato que a API aceita (8 a 64 letras, números, _ e -).
export function newMessageId(random: () => number = Math.random, now: () => number = Date.now): string {
  const part = () => Math.floor(random() * 0xffffffff).toString(36).padStart(7, '0');

  return `app-${now().toString(36)}-${part()}${part()}`;
}

const ACTIVITY: Record<string, string> = {
  aparelho_conectado: 'Aparelho conectado',
  aparelho_recusado: 'Pedido de aparelho recusado',
  aparelho_removido: 'Aparelho removido',
  aparelhos_removidos: 'Todos os aparelhos removidos',
  banco_conectado: 'Banco conectado',
  banco_desconectado: 'Banco desconectado',
  chave_criada: 'Chave de acesso criada',
  chave_revogada: 'Chave de acesso revogada',
  chave_usada: 'Outro programa leu seus dados com uma chave',
  chaves_revogadas: 'Todas as chaves de acesso revogadas',
  dados_exportados: 'Dados exportados',
  ia_aceita: 'Uso de IA aceito',
  ia_desligada: 'Uso de IA desligado',
  memoria_apagada: 'Memória apagada',
  plano_alterado: 'Plano alterado',
  whatsapp_vinculado: 'WhatsApp vinculado à conta',
};
const CHANNELS: Record<string, string> = { api: 'outro programa', app: 'aplicativo', operador: 'operador do SalvaMoney', web: 'página web', whatsapp: 'WhatsApp' };

export function activityLabel(type: string): string {
  return ACTIVITY[type] || 'Atividade na conta';
}

export function channelLabel(channel: string): string {
  return CHANNELS[channel] || channel;
}
