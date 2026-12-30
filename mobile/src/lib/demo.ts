import { addMonths, currentMonth } from './format';
import type { ActivityEvent, Api, Device, Expense, ExpenseMonth, Panel } from './types';

// Modo demonstração: dados INVENTADOS, para a pessoa conhecer as telas antes de entrar.
// Não fala com servidor nenhum e não guarda nada. Toda tela mostra o aviso de demonstração, e a
// conversa diz com todas as letras que não há conta por trás.

const DEMO_NAME = 'Visitante';
const ROWS: [day: number, description: string, category: string, cents: number, source: string | null][] = [
  [2, 'Aluguel (exemplo)', 'Moradia', 140000, null],
  [3, 'Mercado (exemplo)', 'Alimentação', 31245, null],
  [5, 'Transporte por aplicativo (exemplo)', 'Transporte', 2730, null],
  [8, 'Farmácia (exemplo)', 'Saúde', 4550, null],
  [11, 'Entrega de comida (exemplo)', 'Alimentação', 5890, 'fatura_csv'],
  [14, 'Cinema (exemplo)', 'Lazer', 4000, null],
  [17, 'Mercado (exemplo)', 'Alimentação', 18760, 'banco'],
  [20, 'Academia (exemplo)', 'Academia', 9990, null],
];

function monthItems(month: string, today: Date): Expense[] {
  const isCurrent = month === currentMonth(today);

  return ROWS
    .filter(([day]) => !isCurrent || day <= today.getDate())
    .map(([day, description, category, cents, source], index) => {
      const date = `${month}-${String(day).padStart(2, '0')}`;

      return { category, cents, createdAt: `${date}T12:00:00.000Z`, date, description, id: `demo-${month}-${index}`, source };
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

const sum = (items: { cents: number }[]) => items.reduce((total, { cents }) => total + cents, 0);

export function createDemoApi(now: () => Date = () => new Date()): Api {
  const fail = async (): Promise<never> => {
    throw new Error('Operação indisponível na demonstração.');
  };

  function expensesOf(month: string): ExpenseMonth {
    const first = addMonths(currentMonth(now()), -5);
    const items = month >= first && month <= currentMonth(now()) ? monthItems(month, now()) : [];

    return { items, month, totalCents: sum(items) };
  }

  return {
    isDemo: true,
    accessKeys: async () => ({ defaultDays: 90, keys: [], max: 5, maxDays: 365, scopes: [] }),
    act: fail,
    activity: async (): Promise<ActivityEvent[]> => [],
    claimPairing: fail,
    createAccessKey: fail,
    loginPin: fail,
    startPairing: fail,

    async dashboard(): Promise<Panel> {
      const today = now();
      const month = currentMonth(today);
      const { items, totalCents } = expensesOf(month);
      const categories = new Map<string, number>();

      items.forEach(({ category, cents }) => categories.set(category, (categories.get(category) || 0) + cents));

      const payday = `${addMonths(month, 1)}-05`;
      const dias = Math.max(1, Math.round((Date.parse(`${payday}T12:00:00`) - Date.parse(`${month}-${String(today.getDate()).padStart(2, '0')}T12:00:00`)) / 86400000));
      const saldo = 500000 - totalCents;
      const contas = 18000;
      const meta = 30000;
      const livre = saldo - contas - meta;
      const ritmo = 6500;

      return {
        atualizadoEm: today.toISOString(),
        gastos: { categorias: [...categories.entries()].map(([nome, cents]) => ({ cents, nome })).sort((a, b) => b.cents - a.cents), mes: month, totalCents },
        livre: {
          contas: [{ atrasada: false, cents: contas, data: `${addMonths(month, 1)}-02`, guardar: false, nome: 'Conta de luz (exemplo)', parte: 'contas' }],
          dicas: ['Estes números são inventados para a demonstração.'],
          livreCents: livre,
          partes: [{ cents: contas, nome: 'Contas', parte: 'contas' }, { cents: meta, nome: 'Sua meta', parte: 'meta' }],
          previsao: {
            ate: payday,
            compromissos: { contasCents: contas, metaCents: meta, natureza: 'informado' },
            dias,
            gastoAtePagamento: { cents: ritmo * dias, diasDeHistorico: 28, natureza: 'previsto', ritmoPorDiaCents: ritmo },
            saldoDeHoje: { cents: saldo, natureza: 'calculado' },
            sobraNoPagamento: { cents: livre - ritmo * dias, natureza: 'previsto' },
          },
          ritmo: null,
          titulo: null,
        },
        metas: { comNome: [{ alvoCents: 300000, faltaCents: 210000, id: 'demo-meta', nome: 'Viagem (exemplo)', porcento: 30, prazo: null, totalCents: 90000 }] },
        nome: DEMO_NAME,
        // Só leitura: na demonstração não há casos para resolver nem categorias para escolher,
        // porque essas ações mudariam uma conta que não existe.
        assinaturas: [
          { antesCents: null, cents: 3990, dia: 10, nome: 'Assinatura de vídeo (exemplo)', varia: false },
          { antesCents: null, cents: 9990, dia: 20, nome: 'Academia (exemplo)', varia: false },
        ],
        parcelas: {
          depois: null,
          meses: [0, 1, 2].map((index) => ({
            cents: 15000,
            itens: [{ cents: 15000, nome: 'Celular (exemplo)', numero: index + 4, total: 6 }],
            mes: addMonths(month, index),
          })),
          totalCents: 45000,
        },
      };
    },

    devices: async (): Promise<Device[]> => [{ current: true, id: 'demo', lastUsedAt: null, name: 'Este aparelho (demonstração)', since: now().toISOString() }],
    expenses: async (month) => expensesOf(month ?? currentMonth(now())),
    exportCsv: fail,
    logout: async () => {},
    me: async () => ({
      channels: { whatsapp: { ending: '', linked: false } },
      device: { id: 'demo', name: 'Este aparelho (demonstração)', since: now().toISOString() },
      features: {},
      user: { id: 'demo', name: DEMO_NAME },
    }),
    plan: async () => ({ enabled: false, limits: null, plan: null, usage: null }),
    removeDevice: fail,
    revokeAccessKey: fail,

    // Na demonstração não há conta: também não há conversa guardada para mostrar.
    chatHistory: async () => ({ messages: [], stored: false }),

    // Na demonstração não há IA nem conta: a resposta diz isso em vez de fingir uma conversa.
    sendMessage: async () => ({
      duplicate: false,
      reply: 'Esta é a *demonstração*: não há conta por trás, então nada do que você escrever aqui é anotado ou respondido de verdade.\n\nPara conversar com o SalvaMoney, saia da demonstração e entre com o seu WhatsApp.',
    }),
  };
}
