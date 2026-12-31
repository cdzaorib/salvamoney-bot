# API v1 (aplicativo e navegador)

A API que o aplicativo e o site usam. Ela não tem regra de negócio própria: cada rota chama o mesmo
serviço que atende o WhatsApp, com a mesma conta.

> **Vai construir uma tela?** Comece por [`web-integration.md`](web-integration.md): ele tem todas as rotas, com
> os formatos em TypeScript, os erros, os avisos e as regras de cada tela, e é conferido por máquina. Amigos,
> divisões, cobranças, pagamentos, pendências e notificações estão só lá. Este documento guarda o detalhe das
> rotas de entrar, da conta, dos números e da conversa.

- **Endereço base:** `/api/v1`
- **Ligada por:** `FEATURE_APP_API=true` (vem desligada). Desligada, todas as rotas respondem 404.
- **Formato:** JSON em UTF-8. Corpo de até 64 kB.
- **Situação:** testada com um servidor de verdade em `test/api-*.test.js` e em um ensaio local de
  ponta a ponta, com o [aplicativo](aplicativo.md) rodando no navegador. Em produção, depende de
  alguém ligar.
- **Para experimentar:** `npm run dev:api` sobe a API com um banco de memória e três pessoas
  inventadas ([como usar](web-integration.md#2-testar-no-seu-computador)).

## Regras gerais

**Sessão.** Depois de entrar, toda chamada leva `Authorization: Bearer <chave da sessão>`. Não há
cookie. A chave é entregue uma única vez, ao entrar com o PIN ou no fim do pareamento, e o
aplicativo deve guardá-la no cofre do aparelho (Keychain, Keystore). O servidor guarda só um resumo
dela.

**De quem são os dados.** Nenhuma rota aceita telefone, código de conta ou id de outra pessoa. A conta
vem sempre da sessão. Um id que pertence a outra conta responde 404, como se não existisse.

**Erros.** Sempre no mesmo formato:

```json
{ "error": { "code": "unauthorized", "message": "Sessão inválida ou encerrada. Entre de novo." } }
```

| Status | `code` | Quando |
|---|---|---|
| 400 | `bad_request` | Campo faltando, formato errado, JSON malformado |
| 401 | `unauthorized` | Sem sessão, sessão vencida ou desligada, ou PIN de acesso recusado |
| 403 | `plan_limit` | A cota do plano acabou ([planos](planos.md)) |
| 404 | `not_found` | Rota ou item que não existe para esta conta |
| 409 | `duplicate` | Mensagem já processada antes de um reinício do servidor, e a resposta não está guardada |
| 409 | `key_limit` | A conta já tem o máximo de chaves de acesso valendo |
| 413 | `bad_request` | Corpo maior do que 64 kB |
| 429 | `too_many_requests` | Limite de uso; o cabeçalho `Retry-After` diz quantos segundos esperar |
| 500 | `internal` | Erro no servidor (sem detalhes na resposta) |
| 503 | `busy` | Pareamentos demais em andamento |
| 503 | `in_progress` | A tentativa anterior da mesma mensagem não terminou; `Retry-After` diz quando repetir |

As rotas de amigos e de contas divididas têm outros códigos:
[tabela completa](web-integration.md#códigos-de-erro).

**Limites de uso.**

| O quê | Limite | Contado por |
|---|---|---|
| Entrar com o PIN ou pedir código de pareamento | 10 a cada 10 minutos | Endereço de rede |
| Consultar o pareamento | 300 a cada 10 minutos | Endereço de rede |
| Chamadas sem sessão válida | 30 a cada 10 minutos | Endereço de rede |
| Chamadas com sessão | 240 por minuto | Aparelho |
| Mensagens da conversa | 30 por minuto | Aparelho |
| Perguntar o que mudou (`GET /sync`) | 120 por minuto | Aparelho |
| Convites, divisões, cobranças, pagamentos e compensações | 40 a cada 10 minutos | Aparelho |
| Exportar planilha | 10 a cada 10 minutos | Aparelho |
| Criar chave de acesso | 10 a cada 10 minutos | Aparelho |

Os limites vivem na memória do servidor: valem para uma instância só e zeram quando ela reinicia.

**Dinheiro.** Valores novos saem em centavos inteiros (`cents`, `totalCents`). O objeto `painel` usa
os mesmos nomes do painel web, também em centavos.

**Navegador.** Só os sites listados em `API_ALLOWED_ORIGINS` podem ler as respostas de dentro de um
navegador, e para eles o cabeçalho `Retry-After` fica visível (`Access-Control-Expose-Headers`), para
o site saber quanto esperar depois de um 429. Aplicativos nativos não dependem disso. Toda resposta
leva `Cache-Control: no-store`.

## Entrar

São dois jeitos, e os dois dependem de a pessoa estar com o próprio WhatsApp na mão.

### `POST /auth/pin`

A pessoa manda *pin* para o bot, no WhatsApp dela, recebe oito números e digita no site junto com o
número do celular. Não precisa de sessão.

```json
{ "phone": "5511900000000", "pin": "48291307", "device": "Painel web" }
```

- `phone`: só dígitos, com o 55 na frente. Com ou sem o nono dígito, a conta encontrada é a mesma.
- `pin`: os oito dígitos. Vale por 5 minutos e uma vez só; cinco erros o inutilizam. Um novo pode
  ser pedido a cada minuto, e invalida o anterior.
- `device`: opcional, o nome que aparece em *aparelhos conectados*.

Resposta `200`: `{ "token": "…" }`, a chave da sessão, entregue só esta vez. PIN errado, vencido, já
usado ou de outro número respondem todos `401`, com a mesma mensagem: a resposta não diz se um número
tem conta.

O PIN de acesso não tem relação com o **PIN de amizade** (`SM-7K4P9X`), que serve para ser adicionado
por alguém e não abre nada.

### `POST /auth/pairing`

Começa o pareamento. Não precisa de sessão.

Pedido:

```json
{ "device": "iPhone da Ana" }
```

`device` é opcional: um nome para a pessoa reconhecer o aparelho. O servidor limpa e corta em 40
caracteres.

Resposta `201`:

```json
{
  "code": "APP-482913",
  "expiresAt": "2026-09-25T15:10:00.000Z",
  "id": "…",
  "secret": "…",
  "whatsappLink": "https://wa.me/5511900000000?text=…",
  "pollAfterSeconds": 3
}
```

- `code`: o que a pessoa envia ao bot, do próprio WhatsApp. O aplicativo mostra na tela.
- `whatsappLink`: abre a conversa com o bot já com o código escrito. Vem `null` enquanto o servidor
  não conhece o número do bot (`BOT_WHATSAPP_NUMBER`).
- `id` e `secret`: ficam só no aplicativo. São eles que retiram a sessão depois. Quem vê o código na
  tela de outra pessoa não consegue retirar a sessão, porque não tem o `secret`.

### `POST /auth/pairing/claim`

Consulta o pareamento e, quando a pessoa disse "sim" no WhatsApp, retira a sessão. Não precisa de
sessão.

Pedido:

```json
{ "id": "…", "secret": "…" }
```

| Status | Resposta | Significado |
|---|---|---|
| 200 | `{ "status": "pending" }` | A pessoa ainda não confirmou. Consultar de novo em `pollAfterSeconds` |
| 200 | `{ "status": "approved", "token": "…", "session": { "id": "…", "expiresAt": "…" }, "user": { "id": "…" } }` | Confirmado. `token` é a chave da sessão e só é entregue esta vez |
| 410 | `{ "status": "expired" }` ou `{ "status": "refused" }` | O código venceu ou a pessoa respondeu "não". Começar de novo |
| 404 | `{ "status": "unknown" }` | `id` ou `secret` desconhecidos, ou sessão já retirada |

### `POST /auth/logout`

Encerra a sessão do aparelho que chamou. Resposta `204`, sem corpo.

## Conta

### `GET /me`

```json
{
  "user": { "id": "0b6c…", "name": "Ana" },
  "device": { "id": "…", "name": "iPhone da Ana", "since": "2026-09-25T15:00:00.000Z" },
  "channels": { "whatsapp": { "linked": true, "ending": "0001" } },
  "features": { "conversationalAi": false, "cards": true }
}
```

`user.id` é o id global da conta. `channels.whatsapp.ending` traz só os quatro últimos dígitos.
`features` diz quais recursos estão ligados no servidor, para o aplicativo esconder o que não existe.

### `GET /devices`

```json
{ "devices": [{ "id": "…", "name": "iPhone da Ana", "since": "…", "lastUsedAt": "…", "current": true }] }
```

### `DELETE /devices/:id`

Desliga um aparelho da própria conta. Resposta `204`. Um id de outra conta responde `404`.

### `GET /activity`

Os 50 registros mais recentes de atividade da conta.

```json
{ "events": [{ "at": "…", "type": "aparelho_conectado", "channel": "whatsapp", "detail": "iPhone da Ana" }] }
```

### Chaves de acesso: `GET`, `POST /access-keys` e `DELETE /access-keys/:id`

Só existem com `FEATURE_PUBLIC_API=true` (o campo `features.publicApi` de `GET /me` avisa o
aplicativo). Servem para a pessoa autorizar outro programa a **ler** os dados dela. O segredo da chave
vem uma única vez, na resposta da criação. Contratos, escopos e limites em
[`api-publica.md`](api-publica.md).

Uma chave de acesso **não** entra nesta API: ela só lê, pelas rotas de `/api/public/v1` e pelo
servidor MCP. E a sessão do aparelho não entra naquelas rotas.

## Números

### `GET /dashboard`

```json
{ "painel": { "gastos": {…}, "livre": {…}, "metas": {…}, "parcelas": […], "assinaturas": […], "revisar": […], "semCategoria": […], "categorias": […], "nome": "Ana", "atualizadoEm": "…" } }
```

O mesmo objeto do painel web, calculado pelos mesmos serviços da conversa.

### `POST /dashboard/actions`

Uma ação do painel. O campo `tipo` escolhe a ação:

| `tipo` | Outros campos | O que faz |
|---|---|---|
| `categoria` | `chave`, `categoria`, `nova` (opcional) | Põe um estabelecimento em uma categoria, inclusive as próximas compras |
| `revisar` | `id`, `acao`, `alvo` (opcional) | Resolve um caso da lista de revisão |
| `desfazer` | `de` | Desfaz a última ação de categoria ou de revisão |

Resposta `200`: `{ "mensagem": "…", "desfazer": "…", "painel": {…} }`. Um `tipo` desconhecido
responde `400`.

### `GET /expenses?month=AAAA-MM`

Os gastos de um mês. Sem `month`, o mês atual no fuso do bot (`TZ`), e a resposta diz qual é: perto
da virada do mês, o relógio do servidor pode já estar no mês seguinte.

```json
{
  "month": "2026-09",
  "totalCents": 15340,
  "pendingCents": 5000,
  "items": [{ "id": "exp_…", "date": "2026-09-25", "description": "mercado", "category": "Mercado", "cents": 4590, "source": "texto", "pending": false, "createdAt": "…" }]
}
```

`pending` marca a parte de uma conta dividida que a pessoa aceitou e ainda não pagou. Ela fica fora de
`totalCents`, que é o que já saiu do bolso, e entra em `pendingCents`.

O `id` não muda e, com o mês, serve para [dividir esse gasto](web-integration.md#6-dividir).

Os campos da edição (`installment`, `paymentMethod`, `cardId`, `editable`, `actions` e outros), e as rotas
para criar, corrigir, apagar e recuperar um gasto, estão
[no guia de integração](web-integration.md#11-números-e-conversa). Lá também estão `GET` e
`PATCH /profile`, com a renda, o dia do pagamento e o orçamento do mês.

### `GET /expenses/export?month=AAAA-MM`

Os gastos de um mês em CSV, para abrir em planilha. `month` é obrigatório. A resposta é um arquivo
(`text/csv`, com `Content-Disposition: attachment`), não JSON:

```
data;descricao;categoria;valor;origem;situacao
10/09/2026;mercado;Alimentação;312,45;anotado;pago
```

- Colunas separadas por ponto e vírgula, centavos com vírgula, UTF-8 com marca no começo.
- `origem` é `anotado`, `banco` ou `fatura`. `situacao` é `pago`, ou `a pagar` na parte de uma conta
  dividida que ainda não foi paga.
- Um texto que viraria fórmula em planilha (começa com `=`, `+`, `-`, `@`) sai com um apóstrofo na
  frente e é lido como texto.
- O arquivo pode ser importado de volta pelo WhatsApp (*prévia fatura*).
- Cada exportação fica registrada na atividade da conta (`dados_exportados`).
- Limite próprio: 10 exportações a cada 10 minutos por aparelho.
- Com os planos ligados, há uma cota mensal por conta. No limite, a resposta é `403`:

```json
{ "error": { "code": "plan_limit", "message": "Você chegou ao limite do seu plano neste mês." }, "limit": 2, "used": 2, "plan": "Grátis" }
```

### `GET /plan`

O plano da conta, os limites dele e o que já foi usado no mês. Ver [`planos.md`](planos.md).

```json
{
  "enabled": true,
  "plan": { "id": "gratis", "name": "Grátis", "priceCents": 0, "since": null },
  "limits": { "banks": 0, "exportsPerMonth": 2, "aiCallsPerDay": 40 },
  "usage": { "month": "2026-09", "exportsThisMonth": 1 }
}
```

Com os planos desligados no servidor: `{ "enabled": false, "plan": null, "limits": null, "usage": null }`.
O aplicativo não deve mostrar tela de plano nesse caso. Não há rota de compra: o preço é só
informação.

### Previsão dentro de `GET /dashboard`

`painel.livre.previsao` traz a previsão até o próximo pagamento, com a natureza de cada número,
para a tela não mostrar estimativa como se fosse saldo:

```json
{
  "ate": "2026-10-05", "dias": 10,
  "saldoDeHoje": { "cents": 300000, "natureza": "observado" },
  "compromissos": { "contasCents": 80000, "metaCents": 20000, "natureza": "informado" },
  "gastoAtePagamento": { "cents": 90000, "ritmoPorDiaCents": 9000, "diasDeHistorico": 28, "natureza": "previsto" },
  "sobraNoPagamento": { "cents": 110000, "natureza": "previsto" }
}
```

| `natureza` | Quer dizer |
|---|---|
| `observado` | Lido no banco conectado |
| `informado` | Dito pela pessoa (saldo, contas, meta) |
| `calculado` | Conta feita com a renda que ela informou e o que ela anotou |
| `previsto` | Estimativa pelo ritmo de gastos dos últimos 28 dias |

Sem histórico suficiente, `gastoAtePagamento` e `sobraNoPagamento` vêm `null`: não há previsão
inventada. Sem renda ou dia de pagamento, `previsao` vem `null`.

## O que mudou

### `GET /sync?cursor=…&wait=25`

Diz quais partes da conta mudaram desde o `cursor`, por qualquer canal, para a tela aberta recarregar só
elas. Com `wait` (até 25 segundos), o servidor segura o pedido até algo mudar: a novidade chega em menos
de um segundo.

```json
{
  "cursor": "k3J9xQ2a.42",
  "events": [{ "id": "k3J9xQ2a.42.expenses", "area": "expenses", "at": "2026-09-25T15:00:01.000Z", "months": ["2026-09"] }],
  "reset": false,
  "pollAfterSeconds": 0
}
```

- Só vai o nome da parte, e nunca o conteúdo. O que pedir em cada caso, o laço pronto e as regras de
  reconexão estão no [guia do painel](web-integration.md#12-manter-a-tela-atualizada).
- `reset: true` manda recarregar tudo: é a primeira pergunta, ou o servidor reiniciou.

## Conversa

### `GET /chat/messages`

A conversa recente da conta, do jeito que o assistente a guarda para ter contexto: o que foi dito no
WhatsApp **e** no aplicativo, na ordem. É o que deixa a pessoa continuar no aplicativo uma conversa
começada no WhatsApp (o caminho contrário já funciona sozinho: o assistente relê a mesma conversa
em qualquer canal).

Resposta `200`:

```json
{
  "stored": true,
  "messages": [
    { "id": "msg_4kQ0…", "seq": 1790348400000, "at": "2026-09-25T15:00:00.000Z", "from": "me", "channel": "whatsapp", "text": "gastei 30 no mercado", "truncated": false, "clientMessageId": null, "replyTo": null },
    { "id": "msg_9aZt…", "seq": 1790348400001, "at": "2026-09-25T15:00:01.000Z", "from": "bot", "channel": "whatsapp", "text": "✅ Anotei: *mercado* — R$ 30,00 (Alimentação)", "truncated": false, "clientMessageId": null, "replyTo": "msg_4kQ0…" }
  ],
  "cursor": "Zt81kQvm.1790348400001",
  "previousCursor": null,
  "hasMore": false,
  "reset": false,
  "gap": false
}
```

- `from`: `me` (a pessoa) ou `bot` (o SalvaMoney). `channel`: por onde foi dita. As guardadas antes de
  30 de dezembro de 2026 aparecem todas como `whatsapp`.
- `id` e `seq` não mudam e são os mesmos em todos os aparelhos. A ordem é a de `seq`.
- `?after=<cursor>` traz só o que chegou depois; `?before=<previousCursor>`, a página anterior; `limit`,
  de 1 a 100. As regras para juntar com o que já está na tela estão no
  [guia do painel](web-integration.md#a-conversa-em-dois-canais).
- `stored: false`, com a lista vazia, quando o servidor **não guarda** a conversa desta conta: o
  assistente está desligado no servidor, a pessoa não aceitou a IA, ou ela desligou a memória. Não é
  erro.
- `stored: true` com a lista vazia: a conversa é guardada, mas não há nada (conta nova, memória
  apagada ou mensagens fora do prazo).

O que vem é a conversa **recente**, não o histórico completo:

- só as últimas mensagens (24 por padrão) dos últimos 30 dias, com até 2.000 caracteres cada
  (`truncated: true` quando a mensagem era maior);
- e-mails, documentos e números longos saem escondidos (`[email]`, `[documento]`, `[numero]`), do
  jeito que ficam guardados;
- respostas literais, como o código de entrada do aplicativo, não entram;
- *apagar memória*, *desligar memória* e *desativar IA* apagam essa conversa no servidor, e a rota
  passa a devolver a lista vazia.

A rota só lê. Ela não tem parâmetro para escolher a conta: vale a sessão do aparelho.

### `POST /chat/messages`

A mesma conversa do WhatsApp: mesmo motor, mesma IA, mesma pergunta em aberto.

Pedido:

```json
{ "text": "padaria 12", "clientMessageId": "b1f0c2d4-5a6b-4c7d-8e9f-001122334455" }
```

- `text`: até 2.000 caracteres.
- `clientMessageId`: criado pelo aplicativo, um por mensagem, de 8 a 64 caracteres (letras, números,
  `_` e `-`). É ele que impede uma mensagem de ser processada duas vezes.

Resposta `200`:

```json
{ "reply": "…", "duplicate": false, "messages": [{ "id": "msg_…", "from": "me", "…": "…" }, { "id": "msg_…", "from": "bot", "…": "…" }] }
```

`messages` traz a pergunta e a resposta como ficaram na conversa guardada, no formato de
`GET /chat/messages`. Vem vazio quando a troca não fica guardada.

Repetição:

- Repetir o mesmo `clientMessageId` em até 10 minutos devolve a mesma resposta, com
  `"duplicate": true`, sem processar de novo. Vale também para dois envios ao mesmo tempo.
- Depois de um reinício do servidor, ou passados os 10 minutos, a mensagem também não roda de novo: o
  banco lembra dela. A resposta vem da conversa guardada, com `"duplicate": true`. Se a conversa não é
  guardada, vem `409 duplicate`: o aplicativo deve tratar como "já foi" e atualizar a tela pelos dados
  (`GET /expenses`, `GET /dashboard`).
- Se a tentativa anterior **parou no meio** (o banco de dados caiu, o servidor reiniciou durante o
  processamento), a resposta é `503 in_progress`, com `Retry-After` (120 segundos). Não quer dizer
  que a mensagem entrou, nem que não entrou: o aplicativo mantém a mensagem como não enviada e pode
  repetir o mesmo `clientMessageId` depois desse tempo. A recusa não fica guardada como resposta.

Falha: se o processamento der erro, a resposta é `500 internal`, e a mensagem pode ser repetida com o
mesmo `clientMessageId`. O que já tinha sido anotado não é anotado de novo.

O que é dito no aplicativo não é reenviado ao WhatsApp, e o contrário também não: nenhuma mensagem é
mandada de um canal para o outro. O que existe é a leitura da conversa recente guardada
(`GET /chat/messages`, acima).

## O que ainda não existe

- Envio de áudio, foto e arquivo pela conversa.
- Respostas em fluxo (parte por parte).
- Avisos com o aplicativo fechado. Os avisos de dentro do painel existem: `GET /notifications`.
- Criar conta sem WhatsApp.
- Paginação em `/expenses` (um mês por vez) e `/activity` (os 50 itens mais recentes). As outras listas
  têm páginas.

A lista completa do que falta para o painel está
[no guia de integração](web-integration.md#13-o-que-ainda-não-existe).

Rotas novas entram em `/api/v1` sem quebrar as atuais. Mudança que quebre um contrato vai para
`/api/v2`.
