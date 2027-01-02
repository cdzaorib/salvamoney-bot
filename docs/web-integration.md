# Integração do painel web

O contrato entre o painel (`mobile/`) e o servidor do SalvaMoney: as rotas, o que cada uma recebe e devolve, os
erros, os avisos e as regras que as telas precisam respeitar.

Tudo o que está aqui existe e funciona. Os formatos em TypeScript deste arquivo são conferidos por máquina: os
testes da API comparam cada pedido e cada resposta de verdade com eles (`test/helpers/contract.js`,
`test/api-docs.test.js`). Uma rota, um campo ou um estado que não esteja neste guia derruba o CI. Eles podem ser
copiados para o painel como estão.

O que ainda **não** existe está dito em [O que ainda não existe](#13-o-que-ainda-não-existe). As decisões deste
contrato mudam somando, e nunca trocando o que já está aqui: veja [Mudanças](#14-mudanças).

## 1. O que já dá para construir

| Tela | Situação | Onde |
|---|---|---|
| Entrar com o PIN do WhatsApp, aparelhos conectados, atividade | Pronto | [4](#4-entrar-e-conta) |
| Amigos, PIN de amizade, solicitações, apelido, bloqueio | Pronto | [5](#5-amigos) |
| Dividir uma conta, cobrar alguém, anotar uma dívida, divisões de todo mês | Pronto | [6](#6-dividir) |
| Cobranças: aceitar, recusar, contestar, corrigir o valor, lembrar, cancelar | Pronto | [7](#7-cobranças) |
| Pagamentos parciais com confirmação, dívida em parcelas, compensação | Pronto | [8](#8-pagamentos-parcelas-e-compensação) |
| Central de pendências, com filtros, histórico e ações | Pronto | [9](#9-pendências) |
| Notificações dentro do painel, e a escolha de receber avisos da própria conta no WhatsApp | Pronto. Aviso do navegador com o painel fechado não existe | [10](#10-notificações) |
| Resumo do mês, livre para gastar, metas, parcelas, assinaturas, revisão | Leitura pronta, em um objeto só | [11](#11-números-e-conversa) |
| Gastos do mês e planilha. Criar, corrigir, apagar e recuperar um gasto | Pronto | [11](#11-números-e-conversa) |
| Renda, dia do pagamento e orçamento do mês | Pronto. Uma lista de entradas avulsas não existe | [11](#11-números-e-conversa) |
| Conversa com o assistente | Pronta, com a mesma memória do WhatsApp | [11](#11-números-e-conversa) |
| Tela sempre em dia com o que acontece no WhatsApp, em outro aparelho e nas contas com amigos | Pronto | [12](#12-manter-a-tela-atualizada) |
| Faturas, metas, assinaturas, grupos, agentes, simulações, bancos | Ainda sem rota própria | [13](#13-o-que-ainda-não-existe) |
| Ser aberto pelo WhatsApp: PIN com o endereço, links para cada tela | Pronto no servidor. Faltam telas no painel | [16](#16-do-whatsapp-para-o-painel) |

## 2. Testar no seu computador

O repositório tem um servidor de ensaio: a API de verdade, com as regras de verdade, um banco que só existe na
memória e três pessoas inventadas (Ana, Carlos e Bia, que já são amigas de Ana). Não precisa de credencial nenhuma e
não encosta em produção.

```bash
npm ci
```

```bash
npm run dev:api
```

Ele imprime o endereço (`http://127.0.0.1:3333`), os números de WhatsApp das três pessoas e uma sessão já aberta para
cada uma. **O WhatsApp é o próprio terminal**: escreva `ana: pin` para receber o PIN de acesso, `carlos: pendentes`
para ver o que Carlos veria, `bia: 1` para ela aceitar. O que o painel fizer aparece ali na hora, do jeito que
chegaria no celular da outra pessoa.

No painel, use esse endereço em `EXPO_PUBLIC_API_URL` (sem o `/api/v1`). Os endereços locais mais comuns já podem ler
as respostas; para outro, use `API_ALLOWED_ORIGINS`. A porta muda com `DEV_API_PORT`.

## 3. Regras de todas as rotas

**Endereço.** Tudo fica em `/api/v1`, em JSON, com corpo de até 64 kB. A API só existe com `FEATURE_APP_API=true` no
servidor, e o navegador só lê as respostas se o site estiver em `API_ALLOWED_ORIGINS`.

**Sessão.** Depois de entrar, toda chamada leva `Authorization: Bearer <token>`. Não há cookie. Um `401` quer dizer
que a sessão acabou: apague o token e volte para a tela de entrar. Só `POST /auth/pin`, `POST /auth/pairing` e
`POST /auth/pairing/claim` funcionam sem sessão.

**De quem são os dados.** A conta vem sempre da sessão. Nenhuma rota aceita o código de uma conta, e um id que não é
da pessoa responde `404`, igual a um que não existe. De um amigo só sai o nome e o que é dos dois: nunca saldo,
salário, gastos, cartões ou telefone inteiro.

### Formatos básicos

```ts
type Cents = number;    // centavos, sempre inteiros: R$ 33,34 é 3334
type Day = string;      // um dia do calendário: '2026-09-25'. Todo campo que termina em Date
type Month = string;    // um mês: '2026-09'
type Instant = string;  // um instante em UTC: '2026-09-25T15:01:00.000Z'. Todo campo que termina em At
type Id = string;       // um texto que não muda nunca. Guarde e devolva; não tente ler nada dentro dele

type Person = {
  id: Id;               // o mesmo em qualquer rota, mas só para quem está logado: cada pessoa vê um id diferente
  isFriend: boolean;    // falso para quem deixou de ser amigo e ainda tem contas em aberto
  name: string;         // o apelido que a pessoa deu, ou o primeiro nome
};
```

Os valores e as datas já vêm prontos do servidor. **O painel não calcula nada de dinheiro**: não soma, não divide, não
arredonda e não decide o que está vencido.

### Mudar alguma coisa

Toda rota que muda alguma coisa responde com estes três campos, mais o que mudou, já atualizado:

```ts
type Change<Result> = {
  changed: boolean;          // falso quando já estava feito: um segundo toque no botão não é um erro
  result: Result;            // o que aconteceu, em uma palavra
  notified: boolean | null;  // o aviso no WhatsApp da outra pessoa já saiu? null: ninguém precisava ser avisado
};
```

Com `notified: false`, a mudança **valeu**: o WhatsApp falhou, ou é madrugada para a outra pessoa, e o servidor manda depois, sozinho. Não repita o
pedido. A tela pode dizer "feito, e vamos avisar Carlos assim que der".

### O que dá para fazer com cada coisa

Gastos, cobranças, pagamentos, propostas, divisões de todo mês e pendências trazem `actions`: a lista do que **esta** pessoa
pode fazer **agora**. Desenhe um botão para cada uma e não repita as regras no painel. O caminho já vem pronto.

```ts
type Action = {
  action: ActionName;
  method: 'DELETE' | 'PATCH' | 'POST';
  path: string;       // depois de /api/v1
  body?: {            // o que precisa ir como veio: é o valor que a pessoa está vendo na tela
    amountCents?: Cents;
    installmentId?: Id;
    month?: Month;
    proposalId?: Id;
    totalCents?: Cents;
  };
};
```

Devolver o `body` protege a pessoa: se o valor mudou enquanto ela decidia, nada é aceito e a resposta é `409
changed`, com a versão nova. Os botões e o que perguntar em cada um estão em [Ações](#ações).

### Repetir sem duplicar

A internet cai e as pessoas tocam duas vezes. O cabeçalho `Idempotency-Key` diz ao servidor que é o mesmo pedido.

- É **obrigatório** em `POST /expenses`, `POST /splits`, `POST /charges`, `POST /debts`, `POST /payments` e
  `POST /charges/:id/payments`. Nas outras rotas de mudança ele é aceito, mas repetir já não duplica nada.
- Tem de 8 a 64 letras, números, `_` ou `-`. Um `crypto.randomUUID()` serve.
- Crie **uma chave quando a pessoa abre a confirmação**, e não a cada toque. Use a mesma em todas as tentativas daquele
  envio; troque só quando ela começar outro.
- Repetir com a mesma chave devolve o que já foi criado, com `changed: false`. A mesma chave com um corpo diferente
  responde `409 idempotency_conflict`. Um erro solta a chave: corrija e envie de novo com ela.

### Erros

```ts
type ApiProblem = {
  error: {
    code: ErrorCode;                        // é ele que o painel compara
    message: string;                        // em português, pronta para mostrar
    fields?: Record<string, FieldProblem>;  // em invalid_fields: { 'participants[1].percent': 'only_one' }
  };
  // Ao lado de `error`, conforme o caso. Com `charge`, `settlement`, `expense` ou `totalCents`, atualize a tela com eles.
  charge?: Charge | ChargeDetail;       // como a cobrança está agora
  settlement?: Settlement | null;       // como a proposta de compensação está agora
  expense?: ExpenseDetail;              // como o gasto está agora, com o que dá para mudar nele
  people?: Person[];                    // not_friends: quem não é mais amigo
  person?: Person;                      // invalid_shares com reason installment_too_small: de quem é a parte
  reason?: string;                      // invalid_shares e installments_not_allowed: o motivo exato
  sumCents?: Cents;                     // invalid_shares: quanto as partes somam…
  totalCents?: Cents;                   // …e quanto deveriam somar. Em changed: o valor do gasto agora
  limitCents?: Cents | null;            // amount_too_high: o máximo possível
  paidCents?: Cents;                    // below_paid: quanto já foi pago
  toPayCents?: Cents;                   // nothing_to_settle: o que existe de cada lado
  toReceiveCents?: Cents;
  closingDate?: Day | null;             // installments_not_allowed com reason invoice_open: quando a fatura fecha
  until?: Instant;                      // too_soon: a partir de quando dá para repetir
  phoneEnding?: string;                 // no_account: o final do número digitado
  detail?: string;                      // apelido inválido: o motivo, em português
  limit?: number;                       // plan_limit: a cota do plano, quanto já foi usado e o plano
  max?: number;                         // key_limit: quantas chaves cabem
  plan?: string;
  used?: number;
};
type FieldProblem = 'duplicate' | 'invalid' | 'not_allowed' | 'not_found' | 'only_one' | 'required' | 'too_big' | 'too_long' | 'too_small' | 'unknown';
```

Um campo com nome errado também é um erro (`unknown`), para um `amount` no lugar de `amountCents` não passar em
silêncio. Todos os códigos estão em [Códigos de erro](#códigos-de-erro).

Quando há o que esperar (`429` e `503`), o cabeçalho `Retry-After` diz quantos segundos. Repita sozinho só o que veio
com `503 busy` ou `503 in_progress`, com a mesma `Idempotency-Key`.

### Páginas e filtros

```ts
type Page<Item> = { items: Item[]; nextCursor: string | null };  // nextCursor null: acabou
type PageQuery = { cursor?: string; limit?: number };            // limit de 1 a 100; sem ele, 50
type PeriodQuery = {
  from?: Day;
  to?: Day;                                             // os dois dias entram
  dateField?: 'any' | 'created' | 'due' | 'purchase';   // qual data comparar: criação, vencimento ou compra
};
```

Devolva o `cursor` do jeito que ele veio. Uma lista que muda entre uma página e outra não repete nem perde itens. Os
filtros que aceitam vários valores usam vírgula: `?status=accepted,partially_paid`.

### Limites

| O quê | Limite |
|---|---|
| Pedidos com sessão | 240 por minuto, por aparelho |
| Criar algo que chega em outra pessoa: convites, divisões, cobranças, dívidas, pagamentos, compensações | 40 a cada 10 minutos, por aparelho |
| Criar, corrigir, apagar e recuperar gastos | 120 a cada 10 minutos, por aparelho |
| Mensagens da conversa | 30 por minuto, por aparelho |
| Perguntar o que mudou (`GET /sync`) | 120 por minuto, por aparelho |
| Exportar planilha | 10 a cada 10 minutos, por aparelho |
| Tentar o PIN de acesso ou pedir um código de pareamento | 10 a cada 10 minutos, por endereço de rede |
| Consultar o pareamento | 300 a cada 10 minutos, por endereço de rede |
| Pedidos com sessão inválida | 30 a cada 10 minutos, por endereço de rede |
| Convites enviados · procuras por número ou PIN · PINs errados · trocas do PIN de amizade | 15 · 30 · 10 · 5 por dia, por pessoa |

Passar dos primeiros responde `429 too_many_requests`; dos da última linha, `429 daily_limit`.

## 4. Entrar e conta

> **São dois PINs, e eles nunca se misturam.**
>
> | | PIN de acesso | PIN de amizade |
> |---|---|---|
> | Para quê | Entrar no painel | Ser adicionado por um amigo |
> | Formato | 8 números | `SM-7K4P9X` |
> | Vale | 5 minutos, uma vez só | Até a pessoa trocar |
> | Quem vê | Só o dono, no WhatsApp dele | Quem ele quiser |
> | Onde | `POST /auth/pin` | `GET /friend-pin`, `POST /friend-requests` |
>
> A tela de entrar não aceita o PIN de amizade, e a tela de adicionar amigo não pede nem mostra o PIN de acesso.

**Com o PIN.** A pessoa manda `pin` (ou "quero entrar no aplicativo", "qual o meu PIN de acesso?"…) para o bot, no WhatsApp dela, e digita o número e os 8 dígitos no painel. O
número vai só com dígitos, com o 55 na frente; com ou sem o nono dígito, tanto faz. PIN errado, vencido, já usado ou de outro número dão a
mesma resposta, `401`, de propósito. Cinco erros inutilizam o PIN, e um novo pode ser pedido a cada minuto.
Depois de entrar, a pessoa recebe no WhatsApp o nome do aparelho e a hora, com o jeito de desconectar tudo. A mensagem do PIN está em
[16](#16-do-whatsapp-para-o-painel).

**Com o código `APP-123456`.** É o caminho contrário: o painel mostra um código e a pessoa o envia ao bot. Passo a
passo em [`api.md`](api.md#entrar).

O `token` só aparece uma vez. Guarde-o no lugar mais protegido que o aparelho oferecer, e nunca no endereço da
página, em registros ou em mensagens.

```ts
type Me = {
  user: { id: string; name: string };
  device: { id: string; name: string; since: Instant };
  channels: { whatsapp: { linked: boolean; ending: string } };  // ending: os quatro últimos números
  features: Record<string, boolean>;                            // o que está ligado no servidor. Esconda o resto
};
type Device = { id: string; name: string; since: Instant; lastUsedAt: Instant | null; current: boolean };
type ActivityEvent = { at: Instant; type: string; channel: string | null; detail?: string | null };
type Plan = {
  enabled: boolean;     // falso: os planos estão desligados, e não há tela de plano para mostrar
  plan: { id: string; name: string; priceCents: Cents; since: Instant | null } | null;
  limits: { aiCallsPerDay: number; banks: number; exportsPerMonth: number } | null;
  usage: { month: Month; exportsThisMonth: number } | null;
};

type AccountRoutes = {
  'POST /auth/pin': { body: { phone: string; pin: string; device?: string }; response: { token: string } };
  'POST /auth/pairing': {
    body: { device?: string };
    response: { id: string; secret: string; code: string; expiresAt: Instant; whatsappLink: string | null; pollAfterSeconds: number };
  };
  'POST /auth/pairing/claim': {
    body: { id: string; secret: string };
    response: { status: 'pending' } | { status: 'approved'; token: string; session: { id: string; expiresAt: Instant }; user: { id: string } };
    failure: { status: 'expired' | 'refused' | 'unknown' };  // com 410 ou 404, no lugar de `error`
  };
  'POST /auth/logout': { response: null };                   // 204, sem corpo
  'GET /me': { response: Me };
  'GET /devices': { response: { devices: Device[] } };
  'DELETE /devices/:id': { response: null };                 // 204, sem corpo
  'GET /activity': { response: { events: ActivityEvent[] } };
  'GET /plan': { response: Plan };
};
```

## 5. Amigos

Uma amizade é o que permite dividir contas. Ela só começa com o sim dos dois.

```ts
type FriendPin = {
  pin: string;                                     // 'SM-7K4P9X'. Sirva também para gerar um QR code: use o texto do pin
  createdAt: Instant;
  share: { link: string | null; text: string };    // o texto pronto para compartilhar, e o link que abre a conversa com o bot
};
type Friend = {
  id: Id;                                          // o mesmo de Person
  name: string;                                    // o que mostrar
  nickname: string | null;                         // o apelido que esta pessoa deu; o amigo não o vê
  firstName: string | null;                        // null em amizades antigas: use `name`
  phoneEnding: string | null;                      // só para quem foi adicionado pelo número
  status: 'active' | 'blocked' | 'inactive';
  since: Instant | null;
  balance?: Balance;                               // só falta se a divisão de contas estiver desligada no servidor
};
type Balance = {
  toPayCents: Cents;                               // aceito por esta pessoa e ainda não pago
  toReceiveCents: Cents;                           // aceito pelo amigo e ainda não pago
  netCents: Cents;                                 // a receber menos a pagar. Negativo: esta pessoa deve mais
  awaitingYouCents: Cents;                         // pedidos que esta pessoa ainda não respondeu. Não é dívida
  awaitingThemCents: Cents;                        // pedidos que o amigo ainda não respondeu. Não é dinheiro a receber
  openCharges: number;
  paidCharges: number;
};
type FriendRequest = {
  id: Id;
  direction: 'received' | 'sent';
  status: 'pending' | 'waiting_signup';            // waiting_signup: o número ainda não tem conta; o convite espera
  person: Person | null;                           // null em waiting_signup
  phoneEnding: string | null;
  createdAt: Instant;
  expiresAt: Instant | null;                       // 30 dias depois
};
type FriendPreview = {
  status: 'already_friends' | 'blocked_by_you' | 'found' | 'no_account' | 'request_received' | 'request_sent';
  person: Person | null;                           // null em no_account
  phoneEnding: string | null;
};

type FriendRoutes = {
  'GET /friend-pin': { response: FriendPin };
  'POST /friend-pin/regenerate': { response: Change<'regenerated'> & FriendPin };
  'GET /friends': { query: PageQuery & { q?: string; status?: 'active' | 'blocked' }; response: Page<Friend> };
  'GET /friends/:id': { response: { friend: Friend } };
  'PATCH /friends/:id': { body: { nickname: string }; response: Change<'renamed'> & { friend: Friend } };
  'DELETE /friends/:id': { response: Change<'removed'> & { balance?: Balance } };
  'POST /friends/:id/block': { response: Change<'blocked'> & { friend: Friend } };
  'DELETE /friends/:id/block': { response: Change<'unblocked'> & { friend: Friend | null } };
  'POST /friend-requests/preview': { body: { pin: string } | { phone: string }; response: FriendPreview };
  'POST /friend-requests': {
    body: { pin: string } | { phone: string; inviteIfMissing?: boolean } | { personId: Id };
    response: (Change<'already_sent' | 'sent' | 'waiting_signup'> & { request: FriendRequest }) | (Change<'accepted' | 'already_friends'> & { friend: Friend });
  };
  'GET /friend-requests': { query: PageQuery & { direction?: 'received' | 'sent' }; response: Page<FriendRequest> };
  'GET /friend-requests/:id': { response: { request: FriendRequest } };
  'POST /friend-requests/:id/accept': { response: Change<'accepted' | 'already_friends'> & { friend: Friend } };
  'POST /friend-requests/:id/cancel': { response: Change<'cancelled'> };
  'POST /friend-requests/:id/decline': { response: Change<'already_declined' | 'declined'> };
};
```

**Adicionar em dois passos.** Primeiro `POST /friend-requests/preview` com o PIN ou o número: nada é enviado, e a
resposta diz o primeiro nome. A tela pergunta "É a Bia que você quer adicionar?" e só então chama
`POST /friend-requests` (`201` quando algo novo foi enviado).

- O PIN pode vir com ou sem `SM-`, com espaços e em minúsculas. O telefone, do jeito que a pessoa digitar.
- Um PIN que não existe e um PIN de quem bloqueou a pessoa dão a mesma resposta (`404 person_not_found`). A tela não
  deve sugerir que houve um bloqueio.
- Se os dois convidarem um ao outro, o segundo convite já aceita o primeiro (`accepted`).
- Um número sem conta responde `404 no_account`. Com `inviteIfMissing: true` (depois de perguntar), o convite espera a
  pessoa se cadastrar. O servidor **não** manda mensagem para quem não tem conta: ofereça `share.text` para a
  própria pessoa enviar.
- `personId` serve para convidar de novo alguém que já foi amigo. Depois de uma recusa, é preciso esperar 1, 7 e 30
  dias, cada vez mais (`429 too_soon`, com `until`).

**Trocar o PIN** invalida o anterior na hora, e quem já é amigo continua amigo. Avise antes de confirmar.

**Desfazer a amizade não apaga dívidas.** As contas em aberto continuam nas pendências dos dois, e `balance` diz
quanto falta. Mostre isso antes de confirmar. **Bloquear** também desfaz a amizade e impede novos convites; quem foi
bloqueado não fica sabendo.

## 6. Dividir

```ts
type PaymentMethod = 'card' | 'debit' | 'pix';
type InstallmentMode = 'per_installment' | 'total';
type PaymentCard = { id: string; name: string; closingDay: number | null; dueDay: number | null; isDefault: boolean };
type Share = { amountCents?: Cents; percent?: number };  // um dos dois, ou nenhum: quem não tem regra divide igual o que sobra
type Repeat = {
  dayOfMonth: number;                                    // 1 a 31. Em meses mais curtos, vale o último dia
  from?: Month;                                          // começa em um mês que ainda vem; nada é enviado agora
};

type SplitInput = {
  participants: (Share & { personId: Id })[];            // de 1 a 20 amigos. Quem está logado não entra aqui
  description?: string;                                  // até 60 letras, sem links. Obrigatório sem `expense`
  totalCents?: Cents;                                    // o total da compra, mesmo parcelada. Obrigatório sem `expense`
  date?: Day;                                            // o dia da compra. Sem ele, hoje. Nunca no futuro
  payment?: { method: PaymentMethod; cardId?: string };
  installments?: number;                                 // de 1 a 48, só no cartão
  installmentMode?: InstallmentMode;                     // per_installment (padrão): cada amigo paga a parte dele a cada fatura
                                                         // total: os amigos acertam tudo de uma vez
  includeMe?: boolean;                                   // falso quando quem pagou não entra na conta. Padrão: verdadeiro
  myShare?: Share;                                       // a parte de quem pagou, quando não é igual à dos outros
  outsiders?: number;                                    // quantas pessoas da conta não estão no SalvaMoney. Só conta; ninguém é cobrado
  expense?: { id: Id; month: Month };                    // dividir um gasto já anotado (veja abaixo)
  repeat?: Repeat;                                       // todo mês. Não combina com parcelas
};
type SplitPreview = {
  description: string;
  date: Day;
  totalCents: Cents;
  includesYou: boolean;
  yourShareCents: Cents;
  toReceiveCents: Cents;                                 // só vira dinheiro a receber quando cada um aceitar
  outsiders: { count: number; amountCents: Cents };      // esta parte fica com quem pagou
  paymentMethod: PaymentMethod | null;
  cardId: string | null;
  installments: { count: number; mode: InstallmentMode | null; yoursCents: Cents[] };
  participants: { person: Person; amountCents: Cents; installmentsCents: Cents[] }[];
  repeat: { dayOfMonth: number; from: Month | null; nextDate: Day } | null;
  sameAs: { splitId: Id | null; createdAt: Instant } | null;   // a mesma conta já foi enviada: avise antes do botão
};
type Split = {
  id: Id;
  description: string;
  date: Day;
  totalCents: Cents;
  yourShareCents: Cents;                                 // o que de fato sai do bolso de quem pagou, hoje
  includesYou: boolean;
  outsiders: number;
  paymentMethod: PaymentMethod | null;
  cardId: string | null;
  installments: { count: number; mode: InstallmentMode | null };
  ledger: {                                              // onde está cada centavo: yours + awaitingAnswer + toReceive + received = total
    totalCents: Cents;
    yoursCents: Cents;
    awaitingAnswerCents: Cents;                          // ninguém aceitou ainda: não é dinheiro a receber
    toReceiveCents: Cents;
    receivedCents: Cents;
    returnedCents: Cents;                                // já está dentro de yours: partes que voltaram para quem pagou
  };
  participants: {
    person: Person;
    originalCents: Cents;                                // o valor pedido no começo
    amountCents: Cents;                                  // o valor de agora
    chargeId: Id | null;
    status: ChargeStatus | null;
    paidCents: Cents;
    remainingCents: Cents;
  }[];
  createdAt: Instant | null;
  actions: Action[];                                     // `cancel`: desistir da conta inteira
};
type SplitDetail = Split & { charges: Charge[] };
type RecurringSplit = {
  id: Id;
  kind: 'charge' | 'split';                              // charge: uma cobrança fixa, sem conta dividida
  description: string;
  dayOfMonth: number;
  month: Month;                                          // o mês da próxima
  nextDate: Day;
  isDue: boolean;                                        // já chegou o dia: espera a confirmação de quem paga
  totalCents: Cents;                                     // o último total enviado
  yourShareCents: Cents;
  participants: { person: Person; amountCents: Cents }[];
  createdAt: Instant;
  actions: Action[];
};

type SplitRoutes = {
  'GET /cards': { response: { items: PaymentCard[] } };
  'POST /splits/preview': { body: SplitInput; response: { preview: SplitPreview } };
  'POST /splits': { body: SplitInput; response: Change<'already_done' | 'created' | 'scheduled'> & { split: SplitDetail | null; recurring: RecurringSplit | null } };
  'GET /splits': { query: PageQuery & { from?: Day; personId?: Id; to?: Day }; response: Page<Split> };
  'GET /splits/:id': { response: { split: SplitDetail } };
  'POST /splits/:id/cancel': { response: Change<'already_cancelled' | 'cancelled'> & { split: SplitDetail } };
  'POST /charges': {
    body: { description: string; participants: { personId: Id; amountCents: Cents }[]; date?: Day; repeat?: Repeat };
    response: Change<'already_done' | 'created' | 'scheduled'> & { charges: Charge[]; recurring: RecurringSplit | null };
  };
  'POST /debts': { body: { amountCents: Cents; description: string; personId: Id; date?: Day; promisedDate?: Day }; response: Change<'already_done' | 'created'> & { charge: ChargeDetail } };
  'GET /recurring-splits': { query: PageQuery; response: Page<RecurringSplit> };
  'GET /recurring-splits/:id': { response: { recurring: RecurringSplit } };
  'PATCH /recurring-splits/:id': { body: { dayOfMonth?: number; totalCents?: Cents }; response: Change<'changed'> & { recurring: RecurringSplit } };
  'DELETE /recurring-splits/:id': { response: Change<'stopped'> };
  'POST /recurring-splits/:id/send': {
    body: { month: Month; totalCents: Cents };
    response: Change<'already_done' | 'sent'> & { expenseReused?: boolean; split: SplitDetail | null; charges: Charge[]; recurring: RecurringSplit | null };
  };
  'POST /recurring-splits/:id/skip': { body: { month: Month }; response: Change<'already_done' | 'skipped'> & { recurring: RecurringSplit } };
};
```

**A tela de dividir.** Monte o formulário com `GET /friends` e `GET /cards`. A cada mudança, chame
`POST /splits/preview` e mostre a resposta: é ela que faz as contas, e os centavos que sobram já vêm no lugar certo
(R$ 100 entre três: 33,34 + 33,33 + 33,33). Para enviar, mande **o mesmo corpo** para `POST /splits`, com a
`Idempotency-Key`. Responde `201` quando criou e `200` quando já existia.

```json SplitInput
{
  "description": "Hotel em Búzios",
  "totalCents": 60000,
  "payment": { "method": "card", "cardId": "c_nubank" },
  "installments": 3,
  "participants": [
    { "personId": "per_nLQlaexqnn-wzfdKz_vZSw", "percent": 25 },
    { "personId": "per_s-d0L9Z1_IclL9gMclv2aQ", "amountCents": 15000 }
  ]
}
```

- As partes que não fecham com o total respondem `422 invalid_shares`, com `reason`, `sumCents` e `totalCents`.
- `sameAs` na prévia diz que a pessoa já enviou esta mesma conta (mesmo dia, valores e pessoas). Avise antes do botão. O
  envio não é bloqueado: podem ser duas compras iguais.
- **Dividir um gasto já anotado:** mande `expense` com o `id` e o `month` que vieram de `GET /expenses`, sem `date`,
  `payment` e `installments`: são os do gasto. Nada é anotado de novo; o gasto passa a contar só a parte da pessoa.
  Se você mandar `totalCents`, ele só confere se o gasto ainda é o que a pessoa viu (`409 changed`).
- **Desistir da conta inteira** (`POST /splits/:id/cancel`) cancela o que ainda está em aberto com cada pessoa, e as
  partes voltam para o gasto de quem pagou. O que já foi pago continua valendo. Peça uma confirmação antes, com os nomes
  e os valores de `participants`. Para desistir de uma pessoa só, use a ação `cancel` da cobrança dela. Numa conta que
  se repete, isto cancela só a deste mês: para parar as próximas, `DELETE /recurring-splits/:id`.
- **Cobrar** (`POST /charges`) é para "Carlos me deve 40 do Uber": não entra nos gastos de quem cobra. **Anotar uma
  dívida** (`POST /debts`) é o contrário, "devo 40 ao Carlos": nasce aceita, e ele fica sabendo. `promisedDate` diz
  quando a pessoa pretende pagar. Antes de anotar, procure em `GET /charges?role=debtor&personId=…` uma cobrança do mesmo
  valor: pode ser a mesma conta, que só falta aceitar. No WhatsApp, o bot faz essa pergunta.
- **Todo mês nada é enviado sozinho.** No dia, a divisão aparece nas pendências com `isDue`, e quem paga confirma o
  total daquele mês (a conta de luz muda) com a ação `send`, ou pula com `skip`. O total enviado vira a sugestão do
  mês seguinte.

## 7. Cobranças

Uma cobrança é o que uma pessoa pede a outra: a parte de uma conta, um valor solto ou uma dívida anotada. As duas
veem o **mesmo id** e o mesmo histórico, cada uma do seu lado (`role`).

Aceitar, pagar e a fatura do cartão são três coisas separadas: dá para aceitar uma compra parcelada muito antes de a
fatura fechar.

```ts
type ChargeStatus = 'accepted' | 'awaiting_acceptance' | 'awaiting_invoice' | 'cancelled' | 'contested' | 'paid' | 'partially_paid' | 'payment_reported' | 'refused';
type Acceptance = 'accepted' | 'awaiting' | 'awaiting_correction' | 'cancelled' | 'contested' | 'refused';
type PaymentState = 'open' | 'paid' | 'partial' | 'reported';
type Parcel = { number: number; dueDate: Day; amountCents: Cents };

type Charge = {
  id: Id;
  kind: 'charge' | 'debt' | 'split';
  role: 'creditor' | 'debtor';                 // creditor: esta pessoa recebe
  person: Person;                              // a outra pessoa
  title: string;                               // o nome para mostrar, já com a parcela quando é uma só
  description: string;
  purchaseDate: Day | null;
  purchase: {                                  // a conta de que isto é uma parte. null em cobranças soltas
    amountCents: Cents | null;
    people: number | null;                     // em quantas pessoas; quem deve não vê quem são as outras
    splitId: Id | null;                        // só para quem dividiu
  } | null;
  paymentMethod: PaymentMethod | null;

  status: ChargeStatus;                        // o resumo, em uma palavra. É o que a lista mostra
  acceptance: Acceptance;
  payment: PaymentState;
  overdue: boolean;

  amountCents: Cents;
  paidCents: Cents;                            // só o que foi confirmado por quem recebe
  remainingCents: Cents;
  dueNowCents: Cents;                          // o que já dá para pagar. Parcelas de faturas que não fecharam ficam de fora
  nextDueDate: Day | null;
  toAcceptCents: Cents | null;                 // o valor que esta pessoa confirma se aceitar agora
  awaitingYou: boolean;                        // é a vez desta pessoa

  contest: { at: Instant | null; reason: string | null; amountCents: Cents | null } | null;       // amountCents: o valor sugerido, se houve
  refusal: {
    at: Instant | null;
    reason: string | null;
    needsDecision: boolean;                    // quem cobrou ainda não disse o que fazer com esta parte
    resolution: 'absorbed' | 'redistributed' | null;
  } | null;
  amountChange: {                              // um valor maior pedido depois do aceite. Só vale se quem deve aceitar
    at: Instant;
    amountCents: Cents;
    fromCents: Cents;
    reason: string | null;
    source: 'correction' | 'redistribution';   // redistribution: alguém recusou a parte dele e ela foi repartida
  } | null;
  promisedDate: Day | null;
  reportedPayments: { id: Id; amountCents: Cents; reportedAt: Instant | null }[];                 // esperando confirmação
  paymentPlan: { currentNumber: number; installments: (Parcel & { remainingCents: Cents })[] } | null;
  paymentPlanProposal: { id: Id; at: Instant; byYou: boolean; installments: Parcel[] } | null;
  remindersMuted: boolean | null;              // null para quem cobra
  installments: Installment[];                 // uma para cada fatura; uma só quando não é parcelada
  actions: Action[];
  createdAt: Instant | null;
  updatedAt: Instant | null;
};
type Installment = {
  id: Id;
  number: number;
  count: number;
  acceptance: Acceptance;
  payment: PaymentState;
  overdue: boolean;
  amountCents: Cents;
  paidCents: Cents;
  remainingCents: Cents;
  dueDate: Day | null;
  invoice: { closingDate: Day; status: 'closed' | 'open' } | null;
};
type HistoryStep = {
  at: Instant;
  by: 'other' | 'you' | null;                  // null: aconteceu sozinho, como uma fatura que fechou
  type: HistoryType;
  amountCents?: Cents;
  fromCents?: Cents;
  date?: Day;
};
type ChargeDetail = Charge & { history: HistoryStep[] };

type Total = { amountCents: Cents; count: number };
type ChargesSummary = {
  toPay: Total;                                // aceito e já dá para pagar
  toReceive: Total;
  laterToPay: Total;                           // aceito, mas de faturas ou parcelas que ainda vêm
  laterToReceive: Total;
  awaitingYourAnswer: Total;                   // daqui para baixo não é dívida nem dinheiro a receber
  awaitingTheirAnswer: Total;
  awaitingYourConfirmation: Total;
  awaitingTheirConfirmation: Total;
  people: { person: Person; openCharges: number; toPayCents: Cents; toReceiveCents: Cents; netCents: Cents; awaitingYouCents: Cents; awaitingThemCents: Cents }[];
};
type Redistribution = {
  planId: string;                              // muda se qualquer valor mudar. Devolva o que a pessoa viu
  refusedCents: Cents;
  yourAddedCents: Cents;                       // quanto entra na parte de quem cobrou
  others: { person: Person; chargeId: Id; fromCents: Cents; toCents: Cents; addedCents: Cents }[];
};
type ReminderSettings = {
  daysBefore: number;                          // de 0 a 15 dias antes do vencimento. 0 desliga
  repeatEveryDays: number;                     // de 0 a 30, depois do vencimento. 0 desliga
  muted: boolean;                              // nenhum lembrete de cobrança
};

type ChargeRoutes = {
  'GET /charges': { query: PageQuery & PeriodQuery & { personId?: Id; role?: 'creditor' | 'debtor'; status?: string }; response: Page<Charge> };
  'GET /charges/summary': { response: ChargesSummary };
  'GET /charges/:id': { response: { charge: ChargeDetail } };
  'POST /charges/:id/accept': {
    body: { amountCents: Cents; promisedDate?: Day };
    response: Change<'accepted' | 'already_accepted' | 'already_done' | 'amount_increase_accepted' | 'payment_recognized'> & { charge: ChargeDetail };
  };
  'POST /charges/:id/refuse': {
    body: { reason?: string };
    response: Change<'already_done' | 'already_refused' | 'amount_increase_refused' | 'payment_not_recognized' | 'refused'> & { charge: ChargeDetail };
  };
  'POST /charges/:id/contest': {
    body: { amountCents?: Cents; per?: 'installment' | 'total'; reason?: string };
    response: Change<'already_contested' | 'already_done' | 'contested'> & { charge: ChargeDetail };
  };
  'POST /charges/:id/promise': { body: { date: Day }; response: Change<'already_done' | 'already_promised' | 'promised'> & { charge: ChargeDetail } };
  'POST /charges/:id/mute': { response: Change<'muted'> & { charge: ChargeDetail } };
  'DELETE /charges/:id/mute': { response: Change<'unmuted'> & { charge: ChargeDetail } };
  'POST /charges/:id/approve-value': { body: { amountCents: Cents }; response: Change<'already_done' | 'suggested_amount_approved'> & { charge: ChargeDetail } };
  'POST /charges/:id/keep-value': { response: Change<'already_done' | 'amount_kept'> & { charge: ChargeDetail } };
  'POST /charges/:id/propose-value': {
    body: { amountCents: Cents; per?: 'installment' | 'total'; reason?: string };
    response: Change<'already_done' | 'already_requested' | 'amount_increase_requested' | 'amount_lowered' | 'sent_again' | 'suggested_amount_approved'> & { charge: ChargeDetail };
  };
  'POST /charges/:id/absorb': { response: Change<'absorbed' | 'already_done'> & { charge: ChargeDetail } };
  'GET /charges/:id/redistribution': { response: { redistribution: Redistribution } };
  'POST /charges/:id/redistribute': { body: { planId: string }; response: Change<'already_done' | 'redistributed'> & { charge: ChargeDetail } };
  'POST /charges/:id/remind': { response: Change<'already_done' | 'reminded'> & { charge: ChargeDetail } };
  'POST /charges/:id/cancel': { body: { installmentId?: Id }; response: Change<'already_cancelled' | 'already_done' | 'cancelled'> & { charge: ChargeDetail } };
  'GET /reminder-settings': { response: ReminderSettings };
  'PATCH /reminder-settings': { body: { daysBefore?: number; muted?: boolean; repeatEveryDays?: number }; response: ReminderSettings };
};
```

| `status` | Mostrar | O que quer dizer |
|---|---|---|
| `awaiting_acceptance` | Aguardando resposta | Quem deve ainda não aceitou. **Não é dívida.** Também quando um valor maior espera o sim |
| `contested` | Valor em discussão | Quem deve não concordou. Quem cobrou decide |
| `accepted` | A pagar | Aceita, sem nenhum pagamento |
| `awaiting_invoice` | Aguardando a fatura | Aceita; a fatura do cartão ainda não fechou |
| `partially_paid` | Paga em parte | Já houve pagamento confirmado e ainda falta |
| `payment_reported` | Pagamento a confirmar | Quem deve disse que pagou; quem recebe ainda não confirmou |
| `paid` | Paga | |
| `refused` | Recusada | Quem deve não reconheceu a conta |
| `cancelled` | Cancelada | Quem cobrou desistiu |

Regras que o servidor garante, e que a tela deve contar do mesmo jeito:

- **Nada é dívida antes do aceite.** Só depois dele a parte entra nos gastos de quem deve.
- **Aumentar** o valor de uma cobrança aceita depende de um novo sim; até lá vale o antigo. **Diminuir** vale na hora.
- **Uma parte recusada volta para quem cobrou decidir** (`refusal.needsDecision`): assumir (`absorb`), mandar outro
  valor (`propose_value`) ou repartir com quem ficou (`redistribute`, sempre mostrando antes o
  `GET /charges/:id/redistribution`). Quem já tinha aceitado precisa aceitar o aumento.
- **Lembrar** é manual, uma vez por dia para cada cobrança (`429 too_soon`), e quem deve pode calar (`409
  reminders_muted`).

## 8. Pagamentos, parcelas e compensação

O SalvaMoney **não move dinheiro**. Ele registra o que as pessoas acertaram entre elas. Quem deve *informa* que pagou,
e só vale quando quem recebe *confirma*. Quem recebe pode *anotar* direto o que já chegou.

```ts
type Payment = {
  id: Id;
  status: 'confirmed' | 'reported';            // reported: informado por quem pagou, sem confirmação ainda
  direction: 'made' | 'received';
  person: Person;
  amountCents: Cents;
  reportedAt: Instant | null;                  // null quando quem recebeu anotou direto
  confirmedAt: Instant | null;
  netted: boolean;                             // verdadeiro numa compensação: nenhum dinheiro trocou de mão
  charges: { id: Id; title: string; amountCents: Cents; installmentIds: Id[] }[];                 // um pagamento pode cobrir várias
  actions: Action[];
};
type Settlement = {                            // "eu te devo 15 e você me deve 43": sobra um pagamento de 28
  id: Id;
  status: 'accepted' | 'cancelled' | 'declined' | 'expired' | 'proposed';
  direction: 'received' | 'sent';
  person: Person;
  toPayCents: Cents;
  toReceiveCents: Cents;
  offsetCents: Cents;                          // quanto se compensa dos dois lados
  restCents: Cents;                            // o que ainda sobra depois…
  restPaidBy: 'other' | 'you' | null;          // …e quem paga
  chargeIds: Id[];
  createdAt: Instant;
  answeredAt: Instant | null;
  expiresAt: Instant;                          // 14 dias
  actions: Action[];
};
type SettlementPreview = {
  person: Person;
  toPayCents: Cents;
  toReceiveCents: Cents;
  offsetCents: Cents;
  restCents: Cents;
  restPaidBy: 'other' | 'you' | null;
  youOwe: { chargeId: Id; title: string; remainingCents: Cents }[];
  theyOwe: { chargeId: Id; title: string; remainingCents: Cents }[];
};

type PaymentRoutes = {
  'GET /payments': { query: PageQuery & { direction?: 'made' | 'received'; from?: Day; personId?: Id; status?: 'confirmed' | 'reported'; to?: Day }; response: Page<Payment> };
  'GET /payments/:id': { response: { payment: Payment } };
  'POST /charges/:id/payments': {
    body: { amountCents?: Cents; installmentId?: Id };
    response: Change<'already_done' | 'payment_recorded' | 'payment_reported'> & { payment: Payment | null; charges: ChargeDetail[] };
  };
  'POST /payments': {
    body: { amountCents: Cents; chargeIds: Id[] };
    response: Change<'already_done' | 'payment_recorded' | 'payment_reported'> & { payment: Payment | null; charges: (Charge | ChargeDetail)[] };
  };
  'POST /payments/:id/confirm': { body: { amountCents?: Cents }; response: Change<'already_confirmed' | 'already_done' | 'payment_confirmed'> & { payment: Payment | null; charges: Charge[] } };
  'POST /payments/:id/deny': { response: Change<'already_done' | 'payment_denied'> & { payment: Payment | null; charges: Charge[] } };
  'POST /charges/:id/payment-plan/preview': { body: { count: number; firstDueDate?: Day }; response: { installments: Parcel[] } };
  'POST /charges/:id/payment-plan': { body: { count: number; firstDueDate?: Day }; response: Change<'already_done' | 'already_proposed' | 'payment_plan_proposed'> & { charge: ChargeDetail } };
  'POST /charges/:id/payment-plan/accept': { body: { proposalId: Id }; response: Change<'already_done' | 'payment_plan_accepted'> & { charge: ChargeDetail } };
  'POST /charges/:id/payment-plan/decline': { body: { proposalId: Id }; response: Change<'already_done' | 'payment_plan_declined'> & { charge: ChargeDetail } };
  'POST /charges/:id/payment-plan/cancel': { response: Change<'already_done' | 'payment_plan_cancelled'> & { charge: ChargeDetail } };
  'GET /settlements': { query: PageQuery & { personId?: Id; status?: 'accepted' | 'cancelled' | 'declined' | 'expired' | 'proposed' }; response: Page<Settlement> };
  'GET /settlements/preview': { query: { personId: Id }; response: { preview: SettlementPreview } };
  'GET /settlements/:id': { response: { settlement: Settlement } };
  'POST /settlements': { body: { offsetCents: Cents; personId: Id }; response: Change<'already_done' | 'already_sent' | 'settlement_proposed'> & { settlement: Settlement | null } };
  'POST /settlements/:id/accept': { response: Change<'already_accepted' | 'already_done' | 'settlement_accepted'> & { settlement: Settlement } };
  'POST /settlements/:id/decline': { response: Change<'already_done' | 'settlement_declined'> & { settlement: Settlement } };
  'POST /settlements/:id/cancel': { response: Change<'already_done' | 'settlement_cancelled'> & { settlement: Settlement } };
};
```

- **A mesma rota serve para os dois lados.** `POST /charges/:id/payments` *informa* quando quem chama deve
  (`payment_reported`) e *anota* quando quem chama recebe (`payment_recorded`). Sem `amountCents`, vale `dueNowCents`
  ou, se nada venceu, o que falta.
- **Pagar várias de uma vez:** `POST /payments` com até 100 cobranças da mesma pessoa. O valor entra primeiro na que
  vence antes. É um pagamento só, com um id, e se confirma de uma vez.
- **Chegou menos do que ela disse:** confirme com o `amountCents` que chegou. O resto continua em aberto.
- **Não chegou nada:** `deny`. A dívida volta ao que era, e a outra pessoa é avisada.
- Com um pagamento esperando confirmação, quem recebe não pode anotar outro por cima
  (`409 payment_awaiting_confirmation`): seria o mesmo dinheiro duas vezes.
- **Acertar em parcelas:** de 2 a 24 vezes. Qualquer um dos dois propõe, e só vale quando o outro aceita. O valor da
  dívida não muda. Quando não dá, `409 installments_not_allowed` diz em `reason`: `awaiting_acceptance`,
  `charge_closed`, `already_in_installments`, `invoice_open` (com `closingDate`), `payment_awaiting_confirmation` ou
  `amount_in_discussion`.
- **Compensar** só aparece quando os dois se devem. Mostre o `GET /settlements/preview`, mande o `offsetCents` que a
  pessoa viu, e nada muda até o sim da outra. Cada conta guarda no histórico quanto foi compensado.

## 9. Pendências

Tudo o que está em aberto, em uma lista só: a mesma que o WhatsApp mostra em *pendentes*. Se a tela for uma só, é esta.

```ts
type PendingGroup = 'answer' | 'decide' | 'friends' | 'monthly' | 'pay' | 'proposals' | 'receive' | 'upcoming' | 'waiting';
type PendingStatus = 'awaiting_other' | 'awaiting_you' | 'open' | 'overdue' | 'upcoming';
type PendingType =
  | 'amount_increase' | 'charge_request' | 'payment_recognition'                                  // answer
  | 'charge_contested' | 'charge_refused' | 'payment_confirmation'                                // decide
  | 'friend_request'                                                                              // friends
  | 'installment_proposal' | 'settlement_proposal'                                                // proposals
  | 'recurring_split'                                                                             // monthly
  | 'to_pay' | 'to_receive'                                                                       // pay, receive
  | 'upcoming_payment' | 'upcoming_receipt'                                                       // upcoming
  | 'charge_sent' | 'contest_sent' | 'friend_invite' | 'friend_request_sent'                      // waiting
  | 'installment_proposal_sent' | 'payment_sent' | 'settlement_proposal_sent';                    // waiting

type Pending = {
  id: Id;                                      // não muda enquanto a pendência existir
  group: PendingGroup;                         // a seção em que ela aparece
  type: PendingType;
  status: PendingStatus;                       // de quem é a vez
  person: Person | null;                       // null: várias pessoas, ou um número sem conta
  phoneEnding: string | null;                  // em friend_invite
  title: string | null;
  amountCents: Cents | null;
  dueNowCents: Cents | null;                   // a parcela da vez, quando a dívida foi combinada em parcelas
  createdDate: Day | null;
  dueDate: Day | null;
  purchaseDate: Day | null;
  createdAt: Instant | null;
  updatedAt: Instant | null;
  expiresAt: Instant | null;                   // convites e propostas
  resource: { kind: 'charge' | 'friend_request' | 'payment' | 'recurring_split' | 'settlement'; id: Id; path: string };
  chargeIds: Id[];
  actions: Action[];
};
type PendingDetail = Pending & { history: HistoryStep[] };
type PendingSummary = {
  total: number;
  awaitingYou: number;                         // o número do selo no menu
  overdue: number;
  groups: { group: PendingGroup; count: number; amountCents: Cents }[];                           // sempre os nove, na ordem de mostrar
};
type PendingQuery = PeriodQuery & { group?: string; personId?: Id; status?: string; type?: string };

type PendingRoutes = {
  'GET /pending': { query: PageQuery & PendingQuery; response: Page<Pending> & { summary: PendingSummary } };
  'GET /pending/summary': { query: PendingQuery; response: PendingSummary };
  'GET /pending/:id': { response: { pending: PendingDetail } };
};
```

| `group` | Mostrar | `status` |
|---|---|---|
| `friends` | Solicitações de amizade | `awaiting_you` |
| `proposals` | Propostas para responder | `awaiting_you` |
| `monthly` | Divisões do mês | `awaiting_you` |
| `answer` | Contas para aceitar | `awaiting_you` |
| `decide` | Esperando sua decisão | `awaiting_you` |
| `pay` | A pagar | `open` ou `overdue` |
| `receive` | A receber | `open` ou `overdue` |
| `waiting` | Esperando os outros | `awaiting_other` |
| `upcoming` | Próximas | `upcoming` |

Uma pendência some da lista quando é resolvida, em qualquer lugar: `GET /pending/:id` passa a responder `404`. O
`summary` conta tudo o que combina com os filtros, e não só a página.

## 10. Notificações

O que **outra pessoa** fez e que interessa a esta, e o que aconteceu na conta dela fora da conversa: meta alcançada, limite
passado, fatura vencendo. Ficam 90 dias, até 200, com um texto pronto e curto.

```ts
type Notice = {
  id: string;                                  // cresce com o tempo: serve em `after` e `cursor`
  type: NoticeType;                      // para escolher o ícone
  text: string;                                // 'Carlos aceitou Pizza: R$ 33,33.'
  person: Person | null;
  amountCents: Cents | null;
  at: Instant;
  readAt: Instant | null;
  resource: {                                  // o que abrir ao tocar. null: aquilo não existe mais
    kind: 'charge' | 'friend' | 'friend_request' | 'payment' | 'settlement';
    id: Id;
    path: string;
  } | null;
};
type NoticeType =
  | 'amount_increase_accepted' | 'amount_increase_refused' | 'amount_increase_requested'
  | 'charge_accepted' | 'charge_amount_changed' | 'charge_amount_kept' | 'charge_amount_lowered' | 'charge_cancelled'
  | 'charge_contested' | 'charge_received' | 'charge_refused' | 'contest_approved' | 'debt_recorded'
  | 'friend_invite_delivered' | 'friend_request_accepted' | 'friend_request_declined' | 'friend_request_received'
  | 'goal_reached' | 'invoice_due' | 'limit_exceeded'         // da própria conta: person e resource vêm null
  | 'invoice_closed' | 'invoices_closed'
  | 'payment_confirmed' | 'payment_denied' | 'payment_not_recognized' | 'payment_promised' | 'payment_reported'
  | 'payment_plan_agreed' | 'payment_plan_declined' | 'payment_plan_proposed'
  | 'reminder' | 'settlement_accepted' | 'settlement_declined' | 'settlement_proposed';

type NoticeRoutes = {
  'GET /notifications': {
    query: { after?: string; cursor?: string; limit?: number; unread?: boolean };
    response: Page<Notice> & { latestId: string | null; unreadCount: number };
  };
  'POST /notifications/read': { body: { ids: string[] } | { all: boolean }; response: Change<'read'> & { readCount: number; unreadCount: number } };
  'GET /notifications/settings': { response: { settings: NoticeSettings } };
  'PATCH /notifications/settings': { body: { whatsapp: boolean }; response: Change<'already_done' | 'changed'> & { settings: NoticeSettings } };
};
type NoticeSettings = {
  available: boolean;                          // false: desligado no servidor. A escolha fica guardada, mas nada é enviado
  whatsapp: boolean;                           // a pessoa quer receber os avisos da própria conta no WhatsApp
  maxPerDay: number;
  hours: { from: number; until: number };      // entre que horas eles saem, no horário de São Paulo
};
```

Vêm da mais nova para a mais antiga. `after` traz só o que chegou depois do último `latestId` que o painel já tem;
`cursor` continua a lista para trás. Um tipo que o painel não conhece ainda pode ser mostrado com `text`: não esconda.

### O que também chega no WhatsApp

| | Entre pessoas | Da própria conta |
|---|---|---|
| O que é | Amizade pedida ou aceita, cobrança, aceite, recusa, contestação, pagamento informado ou confirmado, compensação, divisão de todo mês | `goal_reached`, `limit_exceeded`, `invoice_due` (dois dias antes) |
| Quem recebe | A outra pessoa. Quem agiu já viu o resultado na tela | Só quem ligou: *ativar avisos* no WhatsApp, ou `PATCH /notifications/settings` |
| Horário | Na hora. Das 23h às 7h espera até as 9h, a não ser que a pessoa tenha escrito no WhatsApp na última meia hora, ou escreva depois | Das 9h às 21h. Fora disso, sai na manhã seguinte |
| Quantos | Um por acontecimento, mais os limites por dia de convites e cobranças ([3](#limites)) | Um por acontecimento, e no máximo 2 por dia. O que passa disso fica só na lista do painel |
| Se o WhatsApp falhar | Tenta de novo sozinho, até 5 vezes | Igual |
| Como desligar | Bloquear a pessoa, ou parar os lembretes da conta | *desativar avisos*, ou a mesma rota |

- O texto é escrito na hora de enviar. Se a meta deixou de estar completa, o gasto foi corrigido ou a fatura foi paga, o aviso não sai.
- O que a pessoa fez **na conversa do WhatsApp** já foi respondido lá: entra na lista do painel, e não vira outra mensagem.
- O que é dito na conversa do painel nunca é repassado ao WhatsApp.
- Na API oficial do WhatsApp, quem não escreve há 24 horas não pode receber texto livre: o aviso espera a pessoa escrever.
- Com `notified: false`, a resposta da mudança pode dizer "o aviso vai assim que for possível". De madrugada isso é o normal.

Uma chave "Receber avisos no WhatsApp" na tela da conta, com `GET` e `PATCH /notifications/settings`, é o que falta no painel.
Mostre o horário e o limite de `hours` e `maxPerDay`, e esconda a chave com `available: false`.

## 11. Números e conversa

```ts
type Panel = Record<string, unknown>;          // o Panel de mobile/src/lib/types.ts está certo (o `banco` está em "Compras do banco")
type Expense = {
  id: Id;                                      // com o mês, serve em POST /splits para dividir este gasto
  date: Day | '';
  description: string;
  category: string;
  cents: Cents;
  source: string;                              // de onde veio: texto, áudio, foto, banco, fatura…
  pending: boolean;                            // a parte de uma conta dividida que a pessoa aceitou e ainda não pagou
  createdAt: Instant | '';
  installment: { number: number; total: number } | null;     // a parcela, em uma compra parcelada
  paymentMethod: PaymentMethod | null;         // null: a pessoa não disse
  cardId: string | null;                       // um dos GET /cards
  billCents: Cents | null;                     // o valor da conta inteira, quando `cents` é só a parte da pessoa
  resource: { kind: 'charge' | 'split'; id: Id; path: string } | null;  // a conta dividida de que ele faz parte: abra por aqui
  editable: ExpenseField[];                    // o que dá para corrigir neste gasto. Os outros campos ficam travados na tela
  actions: Action[];
};
type PaymentMethod = 'card' | 'cash' | 'debit' | 'pix';
type ExpenseField = 'amountCents' | 'category' | 'date' | 'description' | 'payment';
type ExpenseDetail = Expense & {
  name: string;                                // a descrição sem o "(2/6x)" da parcela: é o que vai no campo de editar
  plan: { totalCents: Cents; items: { id: Id; number: number; date: Day | ''; cents: Cents }[] } | null;  // todas as parcelas da compra
};
type ExpensePayment = { method: PaymentMethod; cardId?: string | null };                                  // cardId só com 'card'
type DeletedExpense = {
  id: Id;                                      // de um dos gastos que saíram juntos. Recuperar traz todos
  description: string;
  category: string;
  date: Day | '';                              // do primeiro deles
  cents: Cents;                                // a soma do que volta
  count: number;                               // quantas parcelas saíram juntas. 1 em um gasto comum
  deletedAt: Instant;
  restoreUntil: Instant;                       // 30 dias depois de apagado
  actions: Action[];
};
type ChatMessage = {
  id: Id;                                      // o mesmo em todos os aparelhos, e nunca se repete
  seq: number;                                 // a ordem na conversa. Ordene por ele, e não por `at`
  at: Instant;
  from: 'bot' | 'me';
  text: string;                                // com as quebras de linha, e com e-mails e documentos escondidos
  truncated: boolean;                          // era maior do que os 2.000 caracteres que ficam guardados
  channel: 'app' | 'whatsapp';                 // por onde foi dita
  clientMessageId: string | null;              // o que o painel mandou em POST /chat/messages. É como você reconhece a sua
  replyTo: Id | null;                          // na resposta do bot: a mensagem que ela responde
};
type MoneyProfile = {
  income: {
    kind: 'fixed' | 'variable';
    monthlyCents: Cents | null;                // quanto entra por mês. Com renda variável, a média. null: a pessoa não contou
    minimumCents: Cents | null;                // com renda variável: o mês mais fraco
    countedCents: Cents | null;                // com quanto o bot conta nas contas. Com renda variável, menos do que a média
  };
  payday: number | null;                       // o dia do mês em que o dinheiro cai, de 1 a 31
  monthlyBudgetCents: Cents | null;            // quanto a pessoa quer gastar por mês
};
type AccessKey = { id: string; name: string; scopes: string[]; createdAt: Instant; expiresAt: Instant; lastUsedAt: Instant | null; expired: boolean };

type DataRoutes = {
  'GET /dashboard': { response: { painel: Panel } };
  'POST /dashboard/actions': {
    body: { tipo: 'categoria'; chave: string; categoria: string; nova?: boolean } | { tipo: 'revisar'; id: string; acao: string; alvo?: string | null } | { tipo: 'desfazer'; de: string };
    response: { mensagem: string; desfazer?: string | null; painel: Panel };                       // desfazer: o que mandar em `de` para voltar atrás, se der
  };
  'GET /expenses': { query: { month?: Month }; response: { month: Month; totalCents: Cents; pendingCents: Cents; items: Expense[] } };
  'POST /expenses': {                                                                              // com Idempotency-Key
    body: {
      amountCents: Cents;                                                                          // o total da compra, também quando é parcelada
      description: string;                                                                         // até 100 letras
      date?: Day;                                                                                  // sem ele, hoje. Não aceita um dia que ainda não chegou
      category?: string;                                                                           // um `name` de GET /categories. Sem ele, o bot escolhe
      payment?: ExpensePayment;
      installments?: number;                                                                       // de 2 a 60. Só no cartão
    };
    response: Change<'already_done' | 'created'> & { expense: ExpenseDetail | null; notes: string[] };
  };
  'GET /expenses/:id': { response: { expense: ExpenseDetail } };                                  // de qualquer mês
  'PATCH /expenses/:id': {
    body: { amountCents?: Cents; description?: string; date?: Day; category?: string; payment?: ExpensePayment };
    response: Change<'already_done' | 'changed'> & { expense: ExpenseDetail };
  };
  'DELETE /expenses/:id': {
    query: { installments?: 'all' | 'one' | 'remaining' };                                        // já vem no `path` de cada ação
    response: Change<'already_done' | 'deleted'> & { deleted: DeletedExpense | null };
  };
  'GET /expenses/deleted': { query: PageQuery; response: Page<DeletedExpense> };
  'POST /expenses/:id/restore': { response: Change<'already_done' | 'restored'> & { expense: ExpenseDetail } };
  'GET /categories': { response: { items: { name: string; isCustom: boolean }[] } };              // isCustom: a pessoa que criou
  'GET /profile': { response: { profile: MoneyProfile } };
  'PATCH /profile': {
    body: {
      income?: { kind: 'fixed' | 'variable'; monthlyCents: Cents; minimumCents?: Cents | null };    // sempre inteira. minimumCents só com 'variable'
      payday?: number;
      monthlyBudgetCents?: Cents;
    };
    response: Change<'already_done' | 'changed'> & { profile: MoneyProfile };
  };
  'GET /expenses/export': { query: { month: Month }; response: null };                            // um arquivo CSV, e não JSON
  'GET /chat/messages': {
    query: { after?: string; before?: string; limit?: number };                                   // um ou outro. limit de 1 a 100; sem ele, 50
    response: {
      stored: boolean;                                                                             // falso: esta conta não guarda a conversa
      messages: ChatMessage[];                                                                     // da mais antiga para a mais nova
      cursor: string | null;                                                                       // mande em `after` para buscar só o que chegar depois
      previousCursor: string | null;                                                               // mande em `before` para as mais antigas. null: não há
      hasMore: boolean;                                                                            // com `after`: ainda há mais novas. Peça de novo com o `cursor` que veio
      reset: boolean;                                                                              // a conversa foi apagada: tire da tela o que tinha vindo do servidor
      gap: boolean;                                                                                // com `after`: algumas mensagens do meio já não estão guardadas
    };
  };
  'POST /chat/messages': {
    body: { text: string; clientMessageId: string };
    response: { reply: string; duplicate: boolean; messages: ChatMessage[] };                      // messages: a pergunta e a resposta como ficaram guardadas
  };
  'GET /access-keys': { response: { keys: AccessKey[]; scopes: { id: string; description: string }[]; max: number; defaultDays: number; maxDays: number } };
  'POST /access-keys': { body: { name?: string; scopes: string[]; days?: number }; response: { key: AccessKey; token: string } };
  'DELETE /access-keys/:id': { response: null };                                                  // 204, sem corpo
};
```

`totalCents` é o que já saiu do bolso, igual ao resumo do WhatsApp. O que a pessoa aceitou de uma conta dividida e ainda
não pagou vem marcado com `pending` e somado em `pendingCents`.

### Criar, corrigir, apagar e recuperar um gasto

São as mesmas regras da conversa, na mesma fila: o que se faz aqui aparece no WhatsApp, e o contrário.

- **Criar.** Sem `category`, vale o que o bot aprendeu com a pessoa ou o que ele reconhece pelo nome. Depois de criar, mostre
  `notes` se vier algo: é o que o bot diria no WhatsApp (o limite do mês estourou, essa compra já veio do banco, a conta a
  pagar foi quitada). `expense` só vem `null` quando o pedido é repetido e o gasto já foi apagado.
- **Compra parcelada.** `amountCents` é o total. Nasce um gasto por mês, os centavos que sobram ficam nas primeiras parcelas,
  e a resposta traz todas em `plan`.
- **Corrigir.** Mande só o que mudou, e mostre como campo aberto só o que está em `editable`. Nome, categoria e cartão de uma
  compra parcelada mudam em todas as parcelas. Mudar o dia para outro mês muda o gasto de lista, e o `id` continua o mesmo.
- **Apagar.** Em uma parcela aparecem até três ações: só ela, as que ainda vão vencer (de hoje em diante) ou a compra inteira.
  Peça uma confirmação. Um gasto de uma conta dividida em aberto não sai sozinho: use o `resource` dele.
- **Recuperar.** O que foi apagado, no painel ou no WhatsApp, fica 30 dias em `GET /expenses/deleted` e volta como estava. A
  resposta de apagar já traz a ação de recuperar: ela serve para um botão "Desfazer". Escrever *desfazer* no WhatsApp também
  volta a última mudança feita aqui.

| Por que não mudou | O que mostrar |
|---|---|
| `expense_shared` | É a parte da pessoa em uma conta com alguém. Leve para a cobrança ou a divisão em `expense.resource` |
| `expense_imported` | Veio do banco ou da fatura: só a categoria muda. Se não existe, dá para apagar |
| `expense_in_installments` | O valor e o dia são os da compra. Ofereça apagar as parcelas e anotar de novo |
| `card_bill` | A descrição é a de um pagamento de fatura, e as compras dela já contam. Peça o nome da compra |

### Renda e orçamento

`GET /profile` é o que a pessoa contou em frases como *recebo 3000 todo dia 5* e *definir orçamento 2000*. É daí que sai o
"livre para gastar": depois de um `PATCH /profile`, peça `GET /dashboard` de novo. Com `monthlyCents: null`, a tela pode
convidar a pessoa a contar quanto ganha. Quem ganha um valor diferente a cada mês usa `kind: 'variable'`: o bot conta com o
mês mais fraco, se souber qual é, e nunca com a média inteira.

### Detalhes e frases

O detalhe de cada uma, com a previsão de saldo e as regras de repetição da conversa, está em [`api.md`](api.md). As
chaves de acesso só existem com `FEATURE_PUBLIC_API=true` e estão em [`api-publica.md`](api-publica.md).

**Frases que o painel pode mandar para a conversa** e que funcionam mesmo com a IA desligada: `pendentes`,
`minhas pendências`, `quem me deve?`, `quanto eu devo?`, `a pagar`, `a receber`, `meus amigos`, `convites de amizade`,
`contas que dividi`, `cobranças vencidas`, `pagamentos aguardando confirmação`, `histórico de pagamentos`,
`quanto posso gastar?`, `como foi meu mês?`. Mas, para as telas de amigos e pendências, **prefira as rotas**: a
conversa responde em texto, e as rotas trazem os botões.

## 12. Manter a tela atualizada

É a mesma conta e o mesmo banco: o que a pessoa faz no WhatsApp, em outro aparelho, ou o que um amigo faz com ela, já
aparece no pedido seguinte do painel. `GET /sync` diz **quando** pedir e **o que** pedir, sem recarregar tudo.

```ts
type SyncArea =
  | 'activity' | 'bank' | 'bills' | 'budgets' | 'cards' | 'categories' | 'charges' | 'chat' | 'dashboard' | 'devices' | 'expenses' | 'friends' | 'goals'
  | 'memory' | 'notifications' | 'other' | 'pending' | 'plan' | 'profile' | 'settings' | 'splits';
type SyncEvent = {
  id: string;          // o mesmo id é a mesma mudança: receber duas vezes não faz mal
  area: SyncArea;      // o que mudou. Várias mudanças da mesma parte chegam juntas, em um evento só
  at: Instant;
  months?: Month[];    // em 'expenses': os meses que mudaram. Sem este campo, pode ter sido qualquer um
};

type SyncRoutes = {
  'GET /sync': {
    query: { cursor?: string; wait?: number };                      // wait: por quantos segundos esperar uma mudança, de 0 a 25
    response: {
      cursor: string;                                               // guarde e devolva no próximo pedido
      events: SyncEvent[];                                          // vazio: nada mudou
      reset: boolean;                                               // recarregue tudo o que está na tela
      pollAfterSeconds: number;                                     // quanto esperar antes de perguntar de novo
    };
  };
};
```

**Como funciona.** O painel pede `/sync?wait=25&cursor=…`. Se já houve mudança, a resposta vem na hora; senão, o servidor
segura o pedido, responde assim que algo mudar (em menos de um segundo) ou, sem novidade, depois dos 25 segundos. Aí o
painel pergunta de novo. É um pedido parado, e não um a cada segundo: quase não custa para o servidor nem para a bateria.

Só vai o nome da parte que mudou, e nunca o conteúdo. O conteúdo vem da rota dela, com a mesma permissão de sempre:

| `area` | O que pedir de novo |
|---|---|
| `expenses` | `GET /expenses?month=`, se o mês da tela estiver em `months`, e `GET /expenses/deleted`, se ela estiver aberta |
| `dashboard`, `bills`, `cards`, `goals`, `budgets`, `categories`, `bank` | `GET /dashboard`. Com `cards` e `categories`, também `GET /cards` e `GET /categories`, se estiverem na tela |
| `pending` | `GET /pending/summary` e a lista de pendências da tela |
| `charges`, `splits` | A cobrança ou a conta dividida que está aberta, e as listas delas |
| `friends` | `GET /friends`, `GET /friend-requests` e `GET /friend-pin` |
| `notifications` | `GET /notifications?after=` |
| `chat` | `GET /chat/messages?after=` |
| `profile` | `GET /me`, `GET /profile` e `GET /dashboard` |
| `devices` | `GET /devices` |
| `activity` | `GET /activity` |
| `plan` | `GET /plan` |
| `settings` | `GET /notifications/settings`, se a escolha estiver na tela |
| `memory` | Ainda sem rota própria: nada a fazer |
| `other` e qualquer nome que o painel não conheça | Recarregue a tela aberta |

Ignore as partes que não estão na tela: elas são pedidas quando a pessoa abrir. Uma ação feita no próprio painel também
volta como evento; use logo o que veio na resposta dela, e o evento só confirma.

**Um laço que funciona.** Este trecho roda nos testes contra o servidor de verdade (`test/live-sync.test.js`). `get` é a
chamada do painel, que lança um erro com `status` e `retryAfterSeconds`; `load` recarrega o que estiver na tela.

```js acompanhar
// `load(null)`: recarregue tudo. `load(events)`: só o que mudou. Devolve a função que para de acompanhar.
export function followAccount({ get, load, onSignedOut }) {
  const stop = new AbortController();
  const pause = (seconds) => new Promise((done) => {
    const timer = setTimeout(done, seconds * 1000);

    stop.signal.addEventListener('abort', () => {
      clearTimeout(timer);
      done();
    }, { once: true });
  });

  async function follow() {
    let cursor = null;
    let failures = 0;

    while (!stop.signal.aborted) {
      try {
        const news = await get(`/sync?wait=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { signal: stop.signal });

        if (news.reset || news.events.length) {
          await load(news.reset ? null : news.events);
        }

        // Só agora: se a recarga falhar, a próxima volta traz as mesmas mudanças de novo.
        cursor = news.cursor;
        failures = 0;
        await pause(news.pollAfterSeconds);
      } catch (error) {
        if (error.status === 401) {
          onSignedOut();

          return;
        }

        failures += 1;
        await pause(error.retryAfterSeconds ?? Math.min(30, 2 ** failures));
      }
    }
  }

  follow();

  return () => stop.abort();
}
```

- **Um laço por página**, e não um por tela. Pare quando a pessoa sair da conta e quando a janela ficar escondida;
  comece de novo quando ela voltar. O primeiro pedido, sem `cursor`, vem com `reset`: é o que carrega a tela, e nada do
  que mudou no meio do caminho se perde.
- **O servidor reiniciou, ou a janela ficou horas parada:** o `cursor` antigo não vale mais, e a resposta vem com `reset`.
- **Conexão que cai:** o laço tenta de novo sozinho, esperando cada vez mais, até 30 segundos.
- Com `pollAfterSeconds` maior que zero, o servidor não segurou o pedido (muitas janelas abertas): espere esse tempo.
- Um `409` já traz a versão nova ao lado do erro: troque na tela e diga que mudou.

### A conversa em dois canais

Quem começa no WhatsApp continua no painel, e o contrário também. Para juntar o que está na tela com o que chega, sem
repetir nem perder nada, e **sem precisar esperar um tempo fora** para atualizar:

```js juntar
// As que só existem nesta tela (sendo enviadas, ou que o servidor não guarda) têm `local: true`, o `clientMessageId` da
// pergunta e `after`, o `seq` da última mensagem que estava na tela quando nasceram.
export function mergeMessages(shown, { messages, reset = false }) {
  const arrived = new Set(messages.map(({ id }) => id));
  const mine = new Set(messages.map(({ clientMessageId }) => clientMessageId).filter(Boolean));
  const kept = shown.filter((message) => (message.local ? !mine.has(message.clientMessageId) : !reset && !arrived.has(message.id)));
  const place = ({ after = 0, local, seq }) => (local ? after : seq);

  return [...kept, ...messages].sort((a, b) => place(a) - place(b) || Number(Boolean(a.local)) - Number(Boolean(b.local)));
}
```

1. **Ao abrir**, `GET /chat/messages`. Guarde o `cursor`.
2. **Em um evento `chat`**, `GET /chat/messages?after=<cursor>`, junte com `mergeMessages` e guarde o `cursor` novo.
   Enquanto vier `hasMore`, repita.
3. **Ao enviar**, mostre a mensagem na hora como `local`. A resposta traz em `messages` a pergunta e a resposta já com
   `id` e `seq`: junte do mesmo jeito, e a local dá lugar a elas. **Não mexa no `cursor` com isto**: entre ele e a sua
   mensagem pode haver outra, dita no WhatsApp.
4. **Com `messages` vazio**, a troca não ficou guardada (a memória está desligada, ou era um código). Mostre `reply` como
   uma mensagem `local`, com o mesmo `clientMessageId`.
5. **Com `reset`**, a pessoa apagou a conversa ou desligou a memória, em qualquer canal: o que tinha vindo do servidor sai
   da tela. `mergeMessages` já faz isso.
6. **Com `gap`**, a pessoa conversou bastante enquanto a janela esteve fora, e o meio já não está guardado: vale um traço
   entre as mensagens.

O servidor guarda as últimas mensagens (24, por padrão) por até 30 dias, e só de quem aceitou a IA e deixou a memória
ligada. Com `stored: false`, a conversa funciona igual, mas o painel só tem o que foi dito nele. Nada do que é escrito
no painel é enviado ao WhatsApp da pessoa.

Repetir um envio com o mesmo `clientMessageId` devolve a mesma resposta, com `duplicate: true`, mesmo depois de um
reinício do servidor. Se a resposta não estiver guardada, vem `409 duplicate`: a mensagem já valeu, e só a resposta se
perdeu.

## 13. O que ainda não existe

- Aviso do celular ou do navegador com o painel fechado. Quem avisa é o WhatsApp ([10](#o-que-também-chega-no-whatsapp)).
- Uma lista do dinheiro que entrou fora do salário. O bot também não tem uma: quando a pessoa conta que recebeu algo a mais,
  ele pede o saldo da conta, e é o saldo que entra no "livre para gastar".
- Rotas próprias de faturas, assinaturas e metas, orçamento por categoria, e criar ou apagar uma categoria. O
  que existe hoje está dentro de `GET /dashboard`.
- Grupos, agentes financeiros, simulações e integrações bancárias.
- Áudio, foto e arquivo pela conversa do painel.
- Criar conta sem WhatsApp.

## 14. Mudanças

Rotas e campos novos entram sem aviso: **ignore um campo que você não conhece** e mostre um texto neutro para um
estado novo. Nada é renomeado ou removido em `/api/v1`.

| Data | O que mudou |
|---|---|
| 2026-12-30 | Primeira versão: amigos, divisões, cobranças, pagamentos, pendências e notificações. O `id` de `GET /expenses` passou a ser um identificador público (`exp_…`), estável, e a lista separa o que ainda não foi pago (`pending`, `pendingCents`). O PIN de acesso passou a valer para o número digitado com ou sem o nono dígito |
| 2026-12-30 | `POST /splits/:id/cancel` desiste da conta inteira, e `Split` ganhou `actions`. Em `POST /charges/:id/propose-value`, propor o mesmo valor que a pessoa sugeriu ao contestar agora fecha o acordo: `result` é `suggested_amount_approved`, e a cobrança já volta aceita |
| 2026-12-30 | `GET /sync`: o que mudou na conta, na hora, por qualquer canal. As mensagens da conversa ganharam `id`, `seq`, `channel`, `clientMessageId`, `replyTo` e `truncated`; `GET /chat/messages` aceita `after`, `before` e `limit`; `POST /chat/messages` devolve em `messages` a pergunta e a resposta como ficaram guardadas |
| 2026-12-31 | Gastos: `POST /expenses`, `GET`, `PATCH` e `DELETE /expenses/:id`, `GET /expenses/deleted` e `POST /expenses/:id/restore`. `GET` e `PATCH /profile`, com a renda, o dia do pagamento e o orçamento do mês. Cada gasto da lista ganhou `installment`, `paymentMethod`, `cardId`, `billCents`, `resource`, `editable` e `actions`. `GET /categories`, com os nomes que valem em `category`. `GET /cards` existe também com a parte de amigos desligada |
| 2027-01-01 | `GET` e `PATCH /notifications/settings`. Três notificações da própria conta: `goal_reached`, `invoice_due` e `limit_exceeded`, com `person` e `resource` vazios. O aviso entre pessoas espera a manhã quando é madrugada (`notified: false`). Em `POST /expenses`, `notes` também diz quando a mesma compra já tinha sido anotada pela conversa. O bot passou a mandar o endereço do painel com o PIN ([16](#16-do-whatsapp-para-o-painel)) |
| 2027-01-01 | `GET /dashboard`: `painel.banco` diz quantas compras do banco esperam o sim da pessoa, e o aviso também vem em `painel.livre.dicas`. As listas do banco deixaram de ficar guardadas na conversa ([16](#compras-do-banco)) |

## 15. Tabelas

### Ações

```ts
type ActionName =
  | 'absorb' | 'accept' | 'accept_friend_request' | 'accept_payment_plan' | 'accept_settlement' | 'approve_value' | 'block' | 'cancel' | 'cancel_friend_request'
  | 'cancel_settlement' | 'change' | 'confirm_payment' | 'contest' | 'decline_friend_request' | 'decline_payment_plan' | 'decline_settlement'
  | 'delete_all_installments' | 'delete_expense' | 'delete_remaining_installments' | 'deny_payment' | 'edit_expense' | 'keep_value' | 'mute_reminders' | 'promise' | 'propose_payment_plan' | 'propose_value' | 'record_payment' | 'redistribute' | 'refuse' | 'remind'
  | 'report_payment' | 'restore_expense' | 'send' | 'skip' | 'stop' | 'unmute_reminders' | 'withdraw_payment_plan';
```

| `action` | Botão | O que perguntar antes |
|---|---|---|
| `edit_expense` | Editar o gasto | Só os campos que estão em `editable` |
| `delete_expense` | Apagar o gasto, ou só esta parcela | Peça uma confirmação. Dá para recuperar por 30 dias |
| `delete_remaining_installments` | Apagar as parcelas que faltam | Peça uma confirmação. As que já venceram ficam |
| `delete_all_installments` | Apagar a compra inteira | Peça uma confirmação. Diga quantas parcelas saem |
| `restore_expense` | Recuperar | |
| `accept` | Aceitar | Mostre o valor. Opcional: até quando pretende pagar (`promisedDate`) |
| `refuse` | Não reconheço | Opcional: o motivo (`reason`) |
| `contest` | Contestar o valor | Opcional: o valor certo (`amountCents`) e o motivo. Em parcelas, diga em `per` se o valor é de cada uma ou do total |
| `report_payment` | Já paguei | Quanto. Com `Idempotency-Key` |
| `record_payment` | Já recebi | Quanto. Com `Idempotency-Key` |
| `confirm_payment` | Confirmar que recebi | Mostre o valor. Só mande `amountCents` se chegou menos |
| `deny_payment` | Não recebi | Peça uma confirmação |
| `promise` | Combinar uma data | O dia (`date`), até um ano à frente |
| `approve_value` | Aceitar o valor sugerido | Mostre os dois valores |
| `keep_value` | Manter o valor | |
| `propose_value` | Corrigir o valor | O valor certo (`amountCents`) |
| `absorb` | Assumir essa parte | Mostre quanto entra na parte da pessoa |
| `redistribute` | Dividir entre quem ficou | Mostre `GET /charges/:id/redistribution` e mande o `planId` dele |
| `remind` | Lembrar | |
| `cancel` | Cancelar a cobrança, ou a conta inteira quando vem em uma divisão | Peça uma confirmação. Com pagamento já confirmado, só o que falta deixa de ser cobrado |
| `mute_reminders`, `unmute_reminders` | Silenciar, voltar a lembrar | |
| `propose_payment_plan` | Pagar em parcelas | Em quantas vezes (`count`) e, opcional, o primeiro dia. Mostre a prévia |
| `accept_payment_plan`, `decline_payment_plan` | Aceitar, recusar as parcelas | Mostre as parcelas propostas |
| `withdraw_payment_plan` | Desistir da proposta | |
| `accept_settlement`, `decline_settlement`, `cancel_settlement` | Aceitar, recusar, desistir da compensação | Mostre quanto se compensa e o que sobra |
| `accept_friend_request`, `decline_friend_request`, `cancel_friend_request` | Aceitar, recusar, cancelar | |
| `block` | Bloquear | Peça uma confirmação |
| `send` | Enviar a deste mês | O total do mês (`totalCents`), já preenchido com o do `body` |
| `skip` | Pular este mês | |
| `change` | Editar | O dia (`dayOfMonth`) ou o total (`totalCents`) das próximas |
| `stop` | Parar de repetir | Peça uma confirmação. O que já foi enviado continua |

### Códigos de erro

```ts
type ErrorCode =
  | 'account_closed' | 'already_accepted' | 'already_paid' | 'amount_too_high' | 'awaiting_acceptance' | 'bad_request' | 'below_paid' | 'blocked_by_you' | 'busy'
  | 'card_bill' | 'changed' | 'charge_cancelled' | 'charge_contested' | 'charge_refused' | 'daily_limit' | 'different_people' | 'duplicate' | 'expense_imported'
  | 'expense_in_installments' | 'expense_shared' | 'expense_unavailable' | 'expired'
  | 'idempotency_conflict' | 'idempotency_key_required' | 'in_progress' | 'installments_not_allowed' | 'internal' | 'invalid_amount' | 'invalid_fields'
  | 'invalid_people' | 'invalid_shares' | 'key_limit' | 'limit_reached' | 'needs_amount' | 'nickname_taken' | 'no_account' | 'no_one_left' | 'not_allowed'
  | 'not_due' | 'not_found' | 'not_friends' | 'not_your_role' | 'nothing_to_answer' | 'nothing_to_settle' | 'payment_awaiting_confirmation' | 'person_not_found'
  | 'plan_limit' | 'proposal_open' | 'reminders_muted' | 'same_amount' | 'too_many_requests' | 'too_soon' | 'unauthorized' | 'yourself';
```

| Status | `code` | Quando |
|---|---|---|
| 400 | `invalid_fields` | Algum campo faltando, com nome ou formato errado. Veja `fields` |
| 400 | `idempotency_key_required` | Faltou o cabeçalho em uma rota que exige |
| 400, 413 | `bad_request` | JSON malformado ou grande demais; campo errado nas rotas de [`api.md`](api.md) |
| 401 | `unauthorized` | Sem sessão, sessão encerrada ou PIN de acesso recusado |
| 403 | `not_your_role` | Só a outra pessoa pode fazer isso |
| 403 | `plan_limit` | A cota do plano acabou (planilhas) |
| 404 | `not_found` | Não existe, ou não é desta pessoa |
| 404 | `person_not_found` | PIN, número ou pessoa que não se encontra |
| 404 | `no_account` | O número ainda não tem conta |
| 409 | `changed` | O valor não é mais o que a pessoa viu |
| 409 | `already_accepted`, `already_paid`, `charge_cancelled`, `charge_refused`, `charge_contested`, `awaiting_acceptance` | O estado da cobrança não permite isso agora. Veja `charge` |
| 409 | `nothing_to_answer`, `expired` | O pedido já foi respondido, desfeito ou venceu |
| 409 | `payment_awaiting_confirmation` | Há um pagamento informado esperando resposta |
| 409 | `installments_not_allowed` | Não dá para parcelar agora. Veja `reason` |
| 409 | `proposal_open` | Já há uma compensação esperando resposta. Veja `settlement` |
| 409 | `nothing_to_settle` | Os dois não se devem ao mesmo tempo |
| 409 | `no_one_left` | Não há com quem repartir a parte recusada |
| 409 | `not_friends`, `blocked_by_you`, `not_allowed`, `account_closed` | A relação com a pessoa não permite |
| 409 | `nickname_taken` | Outro amigo já tem esse apelido |
| 409 | `reminders_muted` | Quem deve preferiu não receber lembretes desta cobrança |
| 409 | `same_amount` | O valor proposto é o que já está lá |
| 409 | `expense_shared`, `expense_imported`, `expense_in_installments` | Esse gasto não muda assim. Veja `expense` e [a seção dos gastos](#criar-corrigir-apagar-e-recuperar-um-gasto) |
| 409 | `card_bill` | É o pagamento de uma fatura: as compras dela já contam como gasto |
| 409 | `expense_unavailable` | O gasto mudou, foi apagado ou já é de uma divisão |
| 409 | `not_due` | Ainda não é o dia dessa divisão de todo mês |
| 409 | `limit_reached` | Máximo de 30 divisões de todo mês |
| 409 | `idempotency_conflict` | A mesma chave em um pedido diferente |
| 409 | `duplicate`, `key_limit` | Da conversa e das chaves de acesso. Veja [`api.md`](api.md) |
| 422 | `invalid_shares` | As partes não fecham com o total |
| 422 | `amount_too_high`, `below_paid`, `invalid_amount`, `needs_amount` | O valor não cabe. Veja `limitCents` ou `paidCents` |
| 422 | `different_people`, `invalid_people`, `yourself` | A escolha de pessoas não vale |
| 429 | `too_many_requests`, `daily_limit`, `too_soon` | Um limite. Veja `Retry-After` e `until` |
| 500 | `internal` | Erro do servidor. Pode tentar de novo com a mesma `Idempotency-Key` |
| 503 | `busy`, `in_progress` | Outra mudança terminando. Repita depois de `Retry-After` |

### Passos do histórico

```ts
type HistoryType =
  | 'accepted' | 'amount_changed' | 'amount_increase_refused' | 'amount_increase_requested' | 'amount_kept' | 'cancelled' | 'contested' | 'created'
  | 'debt_recorded' | 'invoice_closed' | 'netted' | 'payment_confirmed' | 'payment_denied' | 'payment_not_recognized' | 'payment_plan_agreed'
  | 'payment_plan_declined' | 'payment_plan_proposed' | 'payment_plan_withdrawn' | 'payment_promised' | 'payment_reported' | 'proposed' | 'refusal_absorbed'
  | 'refusal_redistributed' | 'refused' | 'reminded' | 'sent';
```

| `type` | Mostrar |
|---|---|
| `created`, `debt_recorded` | Cobrança enviada · Dívida anotada |
| `accepted`, `refused`, `contested` | Aceita · Recusada · Contestada, com o valor sugerido em `amountCents` |
| `amount_changed` | Valor mudou de `fromCents` para `amountCents` |
| `amount_kept` | Valor mantido por quem cobrou |
| `amount_increase_requested`, `amount_increase_refused` | Pediu um valor maior · O valor maior foi recusado |
| `refusal_absorbed`, `refusal_redistributed` | A parte recusada foi assumida · foi repartida |
| `invoice_closed` | A fatura fechou |
| `payment_reported`, `payment_confirmed`, `payment_denied` | Disse que pagou · Recebimento confirmado · Disse que não recebeu |
| `payment_not_recognized` | Quem deve não reconheceu um pagamento anotado |
| `payment_promised` | Combinou pagar em `date` |
| `payment_plan_proposed`, `payment_plan_agreed`, `payment_plan_declined`, `payment_plan_withdrawn` | Parcelas propostas · combinadas · recusadas · proposta desfeita |
| `netted` | Compensada, em `amountCents`, com uma dívida do outro lado |
| `reminded` | Lembrete enviado |
| `cancelled` | Cancelada |
| `sent`, `proposed` | Só em solicitações de amizade e em propostas de compensação |

## 16. Do WhatsApp para o painel

### O endereço

O bot só conhece o painel por uma variável do servidor:

| Variável | Exemplo | Para quê |
|---|---|---|
| `APP_WEB_URL` | `https://salvamoney-painel.vercel.app/` | O endereço que o bot manda. Precisa de https. Vazia ou errada, o bot não fala do painel, e o servidor avisa ao ligar |
| `API_ALLOWED_ORIGINS` | `https://salvamoney-painel.vercel.app` | Quem pode chamar a API de dentro do navegador. Sem barra no fim |
| `FEATURE_APP_API` | `true` | Liga a API e o PIN |

Trocar de domínio, de hospedagem ou de marca é trocar as duas primeiras. `SITE_URL` é outra coisa: o site antigo, que lê o
Firebase. O bot não usa uma no lugar da outra.

### Entrar

| A pessoa escreve | O bot responde |
|---|---|
| *PIN* · *qual o meu PIN de acesso?* · *quero entrar no aplicativo* · *acessar minha conta* | O PIN novo e o endereço |
| *abrir meu painel* · *site* · *me manda o link do painel* | Com um aparelho já conectado, só o endereço. Sem nenhum, o endereço e o PIN |
| *ver meus gastos no painel* · *acompanhar metas no app* · *quero ver um gráfico* | O mesmo, com o endereço da tela certa |
| *sair do painel* | A lista dos aparelhos conectados, para escolher qual sai |
| *meu PIN de amizade* · *PIN do cartão* | Outro assunto: nunca recebe um PIN de acesso |

```text
Carlos, aqui está seu PIN para acessar o SalvaMoney:

🔑 48216930

Acesse:
https://salvamoney-painel.vercel.app/

Informe seu número de WhatsApp e esse PIN.

Ele vale por 5 minutos e só pode ser usado uma vez. Não passe para ninguém, nem para amigos.
```

- O PIN nunca vai no endereço, e o painel não deve aceitar um que venha nele.
- Ele só sai na conversa privada, para quem o escreveu agora. Por áudio, pela IA ou pela conversa do painel, o bot explica como pedir.
- Ele não fica na memória da conversa, não vai para a IA e é mascarado no registro do servidor. Vale igual na Evolution e na
  API oficial do WhatsApp.

### Os endereços de cada tela

O bot só manda endereços que existem no painel publicado. Hoje são quatro: `/`, `/gastos`, `/conversa` e `/conta`. Quem ainda
não entrou passa pela tela de entrar e volta para o endereço pedido: preserve isso.

| Assunto | O que o bot manda hoje | O que falta no painel |
|---|---|---|
| Gastos detalhados | `/gastos` | |
| Gráficos | `/` | |
| Metas | `/`, e diz para abrir *Detalhes* | Um endereço próprio, como `/metas` |
| Parcelas | `/`, e diz para abrir *Detalhes* | Um endereço próprio, como `/parcelas` |
| Simular uma compra | `/`, e diz para abrir *Simular* | Um endereço próprio, como `/simular` |
| Amigos | Não manda. Diz *meus amigos* | `/amigos` ([5](#5-amigos)) |
| Pendências | Não manda. Diz *minhas pendências* | `/pendencias` ([9](#9-pendências)) |
| Faturas | Não manda. Diz *minha fatura* | `/faturas`. A rota da API também não existe |
| Bancos conectados | Não manda. Diz *meus bancos* | `/bancos`. A rota da API também não existe |

Os nomes da última coluna são uma proposta. Quando a tela existir, basta acrescentá-la em `SCREENS` e `TOPICS`, em
`src/platform/app-links.js`: nada mais no bot muda.

Além do pedido direto, o bot **sugere** o painel depois de uma resposta com números em que ele ajuda (a lista de gastos, as
metas, as parcelas, uma simulação, a comparação de meses). No máximo uma vez por dia por pessoa, e o mesmo assunto só depois
de uma semana.

### O que já foi conferido, e o que falta no painel

Conferido com o painel publicado e um servidor de teste, com pessoas inventadas: entrar com o PIN, PIN usado, vencido ou de
outro número, endereço que continua depois de entrar, sair do painel quando a pessoa desconecta pelo WhatsApp, e uma pessoa não ver
os gastos da outra.

- **A tela não se atualiza sozinha.** O painel publicado ainda não chama `GET /sync`: o gasto anotado no WhatsApp só aparece ao
  recarregar. O laço pronto está em [12](#12-manter-a-tela-atualizada).
- A tela de gastos só lê. Criar, corrigir, apagar e recuperar já têm rota ([11](#criar-corrigir-apagar-e-recuperar-um-gasto)).
- A lista de notificações e a escolha dos avisos no WhatsApp ainda não têm tela ([10](#10-notificações)).

### Compras do banco

Conectar o banco **não lança nada**. As compras só viram gasto depois que a pessoa pede *conciliar banco* e responde *sim*, ou
com a conciliação automática ligada. Até lá, elas não estão em `GET /expenses`, e a tela de gastos parece vazia.

Em `GET /dashboard`, `painel.banco` diz isso:

| `painel.banco` | O que quer dizer |
|---|---|
| `{ "comprasParaLancar": 11, "paraLancarCents": 57876 }` | O banco mostrou 11 compras que esperam o sim |
| `null` | Nada esperando, banco não conectado ou banco fora do ar agora |

- A tela de início mostra isso em um cartão próprio. O mesmo aviso vem escrito em `painel.livre.dicas`, e o painel não o repete
  quando o cartão está na tela. Falta mostrar na tela **Gastos**, que é onde a pessoa procura: "11 compras do banco esperam você. Na conversa, envie *conciliar banco* e depois *sim*."
- A conversa do painel (`POST /chat/messages`) aceita os dois comandos: um botão pode abrir a conversa com *conciliar banco* escrito.
- Cada compra fica **no mês em que foi feita**. No começo do mês, quase tudo está no mês anterior (`GET /expenses?month=`).
- Saldo, extrato e fatura do banco não têm rota: quem mostra é a conversa (*saldo bancário*, *extrato bancário*).
- As listas do banco não ficam guardadas na conversa. Em `GET /chat/messages`, no lugar delas vem uma frase dizendo que foram mostradas.

### A mesma conta nos dois lados ao mesmo tempo

- Cada mudança entra em uma fila por pessoa, venha de onde vier: corrigir no painel enquanto o WhatsApp apaga não deixa um
  gasto pela metade. O segundo pedido recebe `404 not_found`, ou o gasto como ficou.
- A mesma compra anotada nos dois lados **não é apagada sozinha**, porque podem ter sido duas. Quem anotou por último recebe um
  aviso: no WhatsApp, na resposta; no painel, em `notes`. Mostre `notes`.
- O que o banco trouxe e já estava anotado é ligado ao gasto que existe, em vez de virar outro.
- Uma pergunta aberta na conversa pode ser respondida do outro lado. Vale o gasto como ele está na hora da resposta.
