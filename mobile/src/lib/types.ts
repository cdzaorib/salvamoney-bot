// Os formatos que a API v1 devolve (docs/api.md). O servidor não publica um esquema, então quem lê
// trata campo ausente como ausente, sem derrubar a tela.

export type Nature = 'observado' | 'informado' | 'calculado' | 'previsto';

export interface Forecast {
  ate: string;
  dias: number;
  saldoDeHoje: { cents: number; natureza: Nature };
  compromissos: { contasCents: number; metaCents: number; natureza: Nature };
  gastoAtePagamento: { cents: number; ritmoPorDiaCents: number; diasDeHistorico: number; natureza: Nature } | null;
  sobraNoPagamento: { cents: number; natureza: Nature } | null;
}

export interface FreeBalance {
  faltaDado?: boolean;
  bancoFalhou?: boolean;
  livreCents?: number;
  titulo?: string | null;
  ritmo?: string | null;
  dicas?: string[];
  contas?: { atrasada: boolean; cents: number; data: string; guardar: boolean; nome: string; parte: string }[];
  partes?: { cents: number; nome: string; parte: string }[];
  previsao?: Forecast | null;
}

export interface Goal {
  id: string;
  nome: string;
  alvoCents: number;
  totalCents: number;
  faltaCents: number;
  porcento: number;
  prazo: string | null;
}

// Um caso que o SalvaMoney não quis decidir sozinho (por exemplo, um gasto que parece repetido).
export interface ReviewIssue {
  id: string;
  titulo: string;
  linhas: string[];
  opcoes: { acao: string; alvo: string | null; texto: string }[];
}

// Um lugar cujas compras ficaram sem categoria.
export interface UncategorizedPlace {
  chave: string;
  nome: string;
  cents: number;
  compras: number;
}

export interface Recurring {
  nome: string;
  cents: number;
  dia: number | null;
  antesCents: number | null;
  varia: boolean;
}

export interface InstallmentMonth {
  mes: string;
  cents: number;
  itens: { nome: string; cents: number; numero: number | null; total: number | null }[];
}

// Compras que o banco mostrou e só viram gasto depois do sim da pessoa na conversa.
export interface BankWaiting {
  comprasParaLancar: number;
  paraLancarCents: number;
}

export interface Panel {
  nome?: string;
  atualizadoEm?: string;
  banco?: BankWaiting | null;
  gastos?: { mes: string; totalCents: number; categorias: { nome: string; cents: number }[] };
  livre?: FreeBalance;
  metas?: { comNome?: Goal[] };
  parcelas?: { totalCents: number; meses: InstallmentMonth[]; depois?: { ate: string; cents: number } | null };
  assinaturas?: Recurring[];
  revisar?: ReviewIssue[];
  semCategoria?: UncategorizedPlace[];
  categorias?: string[];
}

// As ações que o painel aceita (docs/api.md). Cada uma devolve o painel já atualizado.
export type PanelAction =
  | { tipo: 'categoria'; chave: string; categoria: string }
  | { tipo: 'revisar'; id: string; acao: string; alvo?: string | null }
  | { tipo: 'desfazer'; de: string };

export interface ActionResult {
  mensagem: string;
  // O que passar em `desfazer` para voltar atrás, quando existe volta.
  desfazer: string | null;
  painel: Panel;
}

export interface Expense {
  id: string;
  date: string;
  description: string;
  category: string;
  cents: number;
  source: string | null;
  createdAt: string;
}

export interface ExpenseMonth {
  month: string | null;
  totalCents: number;
  items: Expense[];
}

export interface Me {
  user: { id: string; name: string };
  device: { id: string; name: string; since: string };
  channels: { whatsapp: { linked: boolean; ending: string } };
  features: Record<string, boolean>;
}

export interface Device {
  id: string;
  name: string;
  since: string;
  lastUsedAt?: string | null;
  current: boolean;
}

export interface ActivityEvent {
  at: string;
  type: string;
  channel: string;
  detail?: string;
}

export interface PlanView {
  enabled: boolean;
  plan: { id: string; name: string; priceCents: number; since: string | null } | null;
  limits: { banks: number; exportsPerMonth: number; aiCallsPerDay: number } | null;
  usage: { month: string; exportsThisMonth: number } | null;
}

export interface Pairing {
  id: string;
  secret: string;
  code: string;
  expiresAt: string;
  whatsappLink: string | null;
  pollAfterSeconds: number;
}

export type Claim =
  | { status: 'pending' }
  | { status: 'approved'; token: string }
  | { status: 'expired' | 'refused' | 'unknown' };

export interface ChatReply {
  reply: string;
  duplicate: boolean;
  // A mensagem já tinha sido processada antes de um reinício do servidor: não há resposta para mostrar.
  alreadyProcessed?: boolean;
}

// Uma mensagem da conversa recente que o servidor guarda: dita pela pessoa ou pelo SalvaMoney, em
// qualquer canal (WhatsApp ou aplicativo).
export interface HistoryMessage {
  at: string;
  from: 'me' | 'bot';
  text: string;
}

// `stored: false`: o servidor não guarda a conversa desta conta (a IA está desligada, ou a pessoa
// desligou a memória). Não é erro: só não há o que mostrar.
export interface ChatHistory {
  stored: boolean;
  messages: HistoryMessage[];
}

// Uma chave que deixa outro programa LER parte dos dados da conta. O segredo não fica aqui: ele só
// existe na resposta da criação, uma única vez.
export interface AccessKey {
  id: string;
  name: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  expired: boolean;
}

// O que uma chave pode liberar, com a explicação que o servidor escreveu.
export interface AccessKeyScope {
  id: string;
  description: string;
}

export interface AccessKeyList {
  keys: AccessKey[];
  scopes: AccessKeyScope[];
  max: number;
  defaultDays: number;
  maxDays: number;
}

export interface NewAccessKey {
  key: AccessKey;
  token: string;
}

// O que as telas usam. A API de verdade e a demonstração têm exatamente as mesmas operações.
export interface Api {
  readonly isDemo: boolean;
  loginPin(phone: string, pin: string, device: string): Promise<string | null>;
  startPairing(device: string): Promise<Pairing>;
  claimPairing(id: string, secret: string): Promise<Claim>;
  logout(): Promise<void>;
  me(): Promise<Me>;
  plan(): Promise<PlanView>;
  devices(): Promise<Device[]>;
  removeDevice(id: string): Promise<void>;
  activity(): Promise<ActivityEvent[]>;
  chatHistory(): Promise<ChatHistory>;
  dashboard(): Promise<Panel>;
  act(action: PanelAction): Promise<ActionResult>;
  // Sem mês, o servidor devolve o mês atual pelo relógio dele (o do Brasil), que é o que vale.
  expenses(month: string | null): Promise<ExpenseMonth>;
  exportCsv(month: string): Promise<string>;
  sendMessage(text: string, clientMessageId: string): Promise<ChatReply>;
  accessKeys(): Promise<AccessKeyList>;
  createAccessKey(input: { name: string; scopes: string[]; days: number }): Promise<NewAccessKey>;
  revokeAccessKey(id: string): Promise<void>;
}
