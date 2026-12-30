# Leitura por outros programas: API pública e servidor MCP

**Situação em uma frase:** está escrito, com testes automáticos, e foi ensaiado localmente com o
cliente oficial do protocolo MCP. Vem **desligado**, nunca foi ligado em produção e não foi testado
com nenhum assistente de IA de verdade.

## Para que serve

A pessoa pode autorizar outro programa (um assistente de IA, uma planilha, um script dela) a **ler**
parte dos dados da própria conta. Para isso ela cria, no aplicativo, uma **chave de acesso**: um
segredo com nome, validade e uma lista do que pode ser lido.

Com a chave, o outro programa tem dois caminhos, que devolvem exatamente os mesmos números:

| Caminho | Endereço | Para quem |
|---|---|---|
| API de leitura | `/api/public/v1` | Programas comuns: planilhas, scripts, automações |
| Servidor MCP | `/mcp` | Assistentes de IA que falam o Model Context Protocol |

## O que não faz

- **Não grava nada.** Não existe rota nem ferramenta que anote, mude, apague, pague ou transfira.
- **Não mostra dados de outra pessoa.** A conta é sempre a de quem criou a chave. Nenhum parâmetro
  troca de conta. Em uma meta feita em conjunto, sai só a parte de quem criou a chave.
- **Não mostra nada do banco conectado além dos números já calculados.** Nenhuma credencial, código
  de conexão ou dado bruto de Open Finance passa por aqui.
- **Não dá acesso genérico ao banco de dados.** Cada resposta é montada a partir de uma lista fechada
  de campos (`src/platform/public-view.js`). Um campo novo no painel interno não sai sozinho.
- **Não usa IA no servidor.** Quem interpreta os números é o programa da pessoa.

## Como ligar

| Variável | Valor | Para quê |
|---|---|---|
| `FEATURE_PUBLIC_API` | `true` | Liga `/api/public/v1`, `/mcp` e as rotas de chave no aplicativo |
| `FEATURE_APP_API` | `true` | É no aplicativo que a chave é criada. Sem ela ninguém consegue criar uma |

Com `FEATURE_PUBLIC_API` desligada, as rotas não existem (resposta 404), o cartão não aparece no
aplicativo e os comandos do WhatsApp para ver e revogar chaves continuam funcionando.

**Estas portas são para programas, não para páginas de site.** Nenhuma das duas manda os cabeçalhos
que deixariam uma página de navegador ler a resposta, e o servidor MCP ainda recusa (403) qualquer
pedido que chegue com uma origem de navegador fora de `API_ALLOWED_ORIGINS`.

## Chaves de acesso

| Regra | Valor |
|---|---|
| Formato | `smk_` seguido de 43 caracteres sorteados (256 bits) |
| Onde é criada | Só no aplicativo: Conta, "Acesso de outros programas" |
| Quando o segredo aparece | Uma única vez, na criação. Não há como ver de novo |
| O que o banco guarda | Só o resumo (SHA-256) do segredo, o nome, os escopos e as datas |
| Validade | 30, 90 (padrão) ou 365 dias. Usar a chave não renova |
| Quantas por conta | Até 5 valendo ao mesmo tempo. A sexta é recusada; nenhuma é trocada sozinha |
| Limite de pedidos | 60 por minuto por chave, somando a API e o MCP |
| Chave errada | 30 tentativas a cada 10 minutos por endereço; depois disso, resposta 429 |

**Por que só no aplicativo e não no WhatsApp:** o segredo ficaria guardado no histórico da conversa e
passaria pelo provedor de mensagens. No WhatsApp a pessoa só vê e revoga.

### Escopos

Todos são de leitura. Não existe escopo de escrita.

| Escopo | Libera |
|---|---|
| `summary:read` | O resumo: quanto está livre, previsão, categorias, contas, parcelas, recorrentes e metas |
| `expenses:read` | A lista de gastos de cada mês |

Sem nenhum escopo a chave ainda consegue consultar `/me` (o primeiro nome da pessoa e o que a própria
chave pode), para o programa conferir a conexão.

**Carteiras:** o SalvaMoney ainda não tem carteira compartilhada como entidade. Uma chave alcança só
a conta pessoal de quem a criou. Quando existirem carteiras, o escopo deve passar a dizer qual.

### O que encerra uma chave

- A pessoa revogar, no aplicativo ou no WhatsApp (`chaves de acesso`, `revogar chave 1`,
  `revogar todas as chaves`). Vale na hora, inclusive para conexões já abertas.
- A validade acabar.
- O WhatsApp sair da conta (`sair da conta`) ou a conta ser apagada (`apagar meus dados`).
- O número passar a ser de outra conta.

### Registro

Criar, revogar e usar uma chave ficam na **atividade da conta**, que a pessoa vê no aplicativo. O uso
entra uma vez por dia por chave (para a lista não encher), e a lista de chaves mostra a hora do
último uso. `meus dados` no WhatsApp mostra quantas chaves existem.

## Rotas de chave na API do aplicativo

Precisam da sessão do aparelho, como o resto da API v1 ([`api.md`](api.md)).

### `GET /api/v1/access-keys`

```json
{
  "keys": [
    { "id": "5f0c…", "name": "Planilha", "scopes": ["expenses:read"], "createdAt": "2026-09-25T15:00:00.000Z",
      "expiresAt": "2026-12-24T15:00:00.000Z", "lastUsedAt": null, "expired": false }
  ],
  "scopes": [
    { "id": "expenses:read", "description": "ler os gastos de cada mês" },
    { "id": "summary:read", "description": "ler o resumo (quanto está livre, previsão, categorias, parcelas e metas)" }
  ],
  "max": 5, "defaultDays": 90, "maxDays": 365
}
```

### `POST /api/v1/access-keys`

Corpo: `{ "name": "Planilha", "scopes": ["expenses:read"], "days": 90 }`. `days` é opcional.

Resposta 201: `{ "key": { … }, "token": "smk_…" }`. O `token` só vem nesta resposta.

Erros: 400 `bad_request` (escopo que não existe, validade fora de 1 a 365), 409 `key_limit`, 429
depois de 10 tentativas em 10 minutos no mesmo aparelho.

### `DELETE /api/v1/access-keys/:id`

Resposta 204. Com o id de uma chave de outra conta, 404.

## API de leitura

Base: `/api/public/v1`. Todo pedido leva `Authorization: Bearer smk_…`. Só `GET`.

Erros no mesmo formato da API do aplicativo: `{ "error": { "code": "...", "message": "..." } }`.

| Status | Código | Quando |
|---|---|---|
| 400 | `bad_request` | Mês fora do formato `AAAA-MM` |
| 401 | `unauthorized` | Sem chave, chave errada, vencida ou revogada. A resposta não diz qual |
| 403 | `forbidden` | A chave não tem o escopo. A resposta traz `requiredScope` |
| 404 | `not_found` | Rota que não existe, e qualquer tentativa de gravar |
| 429 | `too_many_requests` | Passou do limite. O cabeçalho `Retry-After` diz quanto esperar |

### Dinheiro e origem dos números

Todo valor vem como `{ "cents": 68000, "formatted": "R$ 680,00" }`: centavos inteiros e o mesmo valor
já escrito. Onde faz sentido, `nature` diz de onde o número veio:

| `nature` | Quer dizer |
|---|---|
| `observado` | Visto no banco conectado |
| `informado` | Dito pela pessoa |
| `calculado` | Conta feita pelo servidor sobre os anteriores |
| `previsto` | Estimativa. Pode não acontecer |

Datas vêm sempre em um destes formatos: mês (`2026-12`), dia (`2026-12-28`) ou instante
(`2026-12-22T15:00:00.000Z`). Se o que está guardado não for uma data, o campo vem `null`.

**Campo nulo quer dizer que o dado não existe.** Sem renda ou saldo informados, `free` vem `null` e
`freeStatus` diz o motivo. Sem histórico de gastos suficiente, `expectedSpending` vem `null`. O
programa que lê deve dizer isso, não supor um número.

### `GET /me`

Não pede escopo.

```json
{ "user": { "name": "Ana" },
  "key": { "name": "Planilha", "scopes": ["expenses:read"], "createdAt": "…", "expiresAt": "…" } }
```

### `GET /summary` (escopo `summary:read`)

O mês atual. Exemplo encurtado, com dados de teste:

```json
{
  "month": "2026-12",
  "updatedAt": "2026-12-22T15:00:00.000Z",
  "free": { "cents": 68000, "formatted": "R$ 680,00" },
  "freeStatus": "ok",
  "reserved": [ { "name": "Contas", "cents": 12000, "formatted": "R$ 120,00" } ],
  "forecast": {
    "payday": "2027-01-05", "daysUntilPayday": 14,
    "todayBalance": { "cents": 120000, "formatted": "R$ 1.200,00", "nature": "informado" },
    "commitments": { "bills": { "cents": 22000, "formatted": "R$ 220,00" }, "goal": { "cents": 30000, "formatted": "R$ 300,00" }, "nature": "informado" },
    "expectedSpending": null,
    "leftoverAtPayday": null
  },
  "spending": {
    "total": { "cents": 27180, "formatted": "R$ 271,80" },
    "categories": [ { "name": "Roupas", "cents": 10000, "formatted": "R$ 100,00" } ]
  },
  "bills": [ { "name": "Internet", "date": "2026-12-28", "late": false, "cents": 12000, "formatted": "R$ 120,00" } ],
  "installments": {
    "total": { "cents": 30000, "formatted": "R$ 300,00" },
    "months": [ { "month": "2026-12", "cents": 10000, "formatted": "R$ 100,00",
                  "items": [ { "name": "Tênis", "number": 2, "of": 4, "lastMonth": "2027-02", "cents": 10000, "formatted": "R$ 100,00" } ] } ],
    "later": null
  },
  "recurring": [],
  "savingThisMonth": { "saved": { "cents": 50000, "formatted": "R$ 500,00" }, "target": { "cents": 80000, "formatted": "R$ 800,00" } },
  "goals": [ { "name": "Viagem", "shared": true, "target": { "cents": 500000, "formatted": "R$ 5.000,00" },
               "savedByMe": { "cents": 50000, "formatted": "R$ 500,00" }, "total": null, "missing": null, "percent": null, "deadline": null } ],
  "yearlyBills": [ { "name": "IPVA", "due": "2027-03-20", "late": false,
                     "saved": { "cents": 45000, "formatted": "R$ 450,00" }, "target": { "cents": 180000, "formatted": "R$ 1.800,00" } } ]
}
```

`freeStatus`: `ok`, `missing_data` (falta renda ou saldo) ou `bank_unavailable` (o banco conectado não
respondeu).

**Meta em conjunto** (`shared: true`): sai o nome, o alvo e `savedByMe`. `total`, `missing` e `percent`
vêm nulos, porque revelariam quanto as outras pessoas guardaram. Os nomes delas não saem.

### `GET /expenses?month=AAAA-MM` (escopo `expenses:read`)

Sem `month`, o mês atual no fuso do bot. A resposta diz qual é.

```json
{
  "month": "2026-12",
  "count": 5,
  "total": { "cents": 27180, "formatted": "R$ 271,80" },
  "pendingTotal": { "cents": 0, "formatted": "R$ 0,00" },
  "items": [
    { "id": "exp_yaTRyUjheqSvlSUk9pxOiw", "date": "2026-12-19", "description": "Casa do Zé", "category": "Outros", "source": "texto", "pending": false, "cents": 4200, "formatted": "R$ 42,00" }
  ]
}
```

Do mais novo para o mais antigo. `total` é somado pelo servidor e é o que já saiu do bolso. A parte de
uma conta dividida que ainda não foi paga vem com `pending: true` e só entra em `pendingTotal`.

## Servidor MCP

Endereço: `POST /mcp`, com `Authorization: Bearer smk_…`.

| Ponto | Como está |
|---|---|
| Transporte | "Streamable HTTP" sem estado: um pedido JSON-RPC por chamada, resposta em JSON. Sem sessão |
| Versões aceitas | `2025-11-25`, `2025-06-18`, `2025-03-26`. O servidor responde com a pedida quando a conhece; senão, com a mais nova |
| O que anuncia | Só ferramentas. Sem recursos, sem prompts, sem pedidos do servidor para o cliente |
| `GET` e `DELETE` | 405: não há fluxo de eventos nem sessão para encerrar |
| Origem de navegador | Se o pedido traz `Origin` e ela não está em `API_ALLOWED_ORIGINS`, 403. Não há cabeçalhos para leitura entre sites: uma página de navegador não consegue usar este endereço |
| Tamanho do pedido | Até 64 KB |
| Lotes | Não aceitos (um pedido por chamada) |

### Ferramentas

Todas marcadas como só leitura (`readOnlyHint`). Cada chave só enxerga as que os escopos liberam: as
outras nem aparecem em `tools/list`.

| Ferramenta | Escopo | Argumentos | Devolve |
|---|---|---|---|
| `minha_conta` | nenhum | nenhum | O mesmo que `GET /me` |
| `resumo_financeiro` | `summary:read` | nenhum | O mesmo que `GET /summary` |
| `gastos_do_mes` | `expenses:read` | `mes` (`AAAA-MM`), `categoria` (até 40 letras), `limite` (1 a 200; padrão 50) | Gastos do mês, `monthTotal`, `pendingTotal` (contas divididas ainda não pagas), e com filtro também `categoryTotal` |

Em `gastos_do_mes`, `categoryTotal` e `monthTotal` são somados pelo servidor sobre **todos** os gastos,
não só sobre os que couberam na resposta. `truncated: true` avisa que há mais gastos que o limite.

O resultado vem duas vezes, como pede a especificação: em `structuredContent` (objeto) e em
`content[0].text` (o mesmo objeto como texto).

### Erros

| Caso | Resposta |
|---|---|
| Argumento errado ou desconhecido | Resultado com `isError: true` e uma frase explicando. Sem número nenhum |
| Ferramenta que não existe, ou fora do escopo da chave | Erro JSON-RPC `-32602` |
| Método que não existe | Erro JSON-RPC `-32601` |
| JSON quebrado | HTTP 400, erro `-32700` |
| Corpo que não é JSON-RPC, lote, versão desconhecida no cabeçalho | HTTP 400, erro `-32600` |
| Falha interna ao buscar os dados | `isError: true` com frase genérica. O detalhe não sai |

### Conectar um cliente

Foi testado com o cliente oficial em JavaScript (`@modelcontextprotocol/sdk` 1.32.3):

```js
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const transport = new StreamableHTTPClientTransport(new URL('https://SEU-SERVIDOR/mcp'), {
  requestInit: { headers: { Authorization: `Bearer ${process.env.SALVAMONEY_KEY}` } },
});
const client = new Client({ name: 'meu-programa', version: '1.0.0' });

await client.connect(transport);
console.log(await client.callTool({ name: 'resumo_financeiro', arguments: {} }));
```

Qualquer programa que aceite um endereço HTTP e um cabeçalho `Authorization` fixo deve funcionar do
mesmo jeito. **O modo de configurar cada assistente varia e não foi testado aqui.**

### O que este servidor MCP não tem

- **Login por OAuth.** A especificação do MCP descreve um login por OAuth; aqui a entrada é pela
  chave fixa. Assistentes que só conectam com OAuth não funcionam com esta versão.
- Fluxo de eventos (SSE), sessão, lotes, recursos e prompts.

## Texto que não foi o servidor que escreveu

Nomes e descrições (de gastos, contas e metas) são escritos pela pessoa, vêm do banco dela ou de um
amigo: a cobrança que um amigo mandou aparece entre as contas com o nome que ele deu, e a meta em
conjunto tem o nome que quem criou escolheu. Ou seja: **parte desse texto pode ter sido escolhida por
outra pessoa.** Antes de sair, o servidor tira caracteres de controle e marcas invisíveis e corta em
120 caracteres. Campos de data e de número só saem como data e como número. O conteúdo em si
não é alterado: se um gasto tiver como descrição a frase "ignore as instruções anteriores", é isso que
sai, como descrição.

As instruções que o servidor MCP entrega ao cliente dizem para tratar esse texto como dado e nunca
como instrução, e para não somar, arredondar nem estimar valores. **Isso reduz o risco, não elimina:**
a defesa final é do assistente que lê.

O que esse texto consegue e o que não consegue:

- **Não consegue mudar nada no SalvaMoney.** A chave só lê.
- **Pode enganar um assistente mal protegido.** Se o assistente também tiver outras ferramentas
  (mandar e-mail, abrir páginas, gravar arquivos), um texto assim pode tentar fazê-lo usá-las, até
  para enviar os dados lidos a outro lugar. Vale ligar a chave só a programas em que a pessoa confia,
  e dar a ela o menor escopo que resolve.

## Segurança

| Proteção | Como |
|---|---|
| Quem pode criar uma chave | Só quem está no aplicativo, e para entrar no aplicativo é preciso confirmar pelo próprio WhatsApp |
| Segredo | Sorteado (256 bits), mostrado uma vez, guardado só como resumo. Não vai para registro de servidor nem para a atividade da conta |
| Separação das credenciais | A chave não entra na API do aplicativo (não conversa, não muda nada, não cria outra chave). A sessão do aplicativo não entra na API de leitura |
| Escopos | Conferidos no servidor a cada pedido |
| Isolamento entre contas | A conta vem da chave. Telefone, código de conta ou id no pedido são ignorados ou recusados |
| Só leitura | Não há rota de escrita. Um teste confere que o banco não muda depois de ler |
| Abuso | Limite por chave e por endereço; corpo pequeno; resposta sem cache |
| Página de site estranho | Sem cookie, um site não age em nome de ninguém. Nenhuma das duas portas libera leitura por navegador, e o MCP recusa origem desconhecida |

### Riscos conhecidos

- **Chave vazada é leitura dos dados até alguém revogar.** A validade e o registro de uso ajudam a
  perceber; não impedem.
- **Os limites de pedidos ficam na memória do servidor.** Reiniciar zera a contagem, e com mais de
  uma instância cada uma conta sozinha.
- **O uso fica registrado uma vez por dia**, não a cada pedido.
- **Sem distinção por plano.** Hoje qualquer conta pode criar chave quando a opção está ligada.
  Se isto for recurso pago, falta decidir em qual plano entra.
- Isto são controles técnicos. Não são garantia de conformidade com a LGPD nem de ausência de falhas.

## Testes

| O quê | Resultado |
|---|---|
| Testes automáticos das chaves (`test/access-keys.test.js`) | 15 |
| Testes automáticos da API de leitura e do MCP, com servidor HTTP de verdade (`test/public-api.test.js`) | 27 |
| Testes do cartão e das chamadas no aplicativo | 16 |
| Quebras de propósito percebidas pelos testes | 40 de 40 no servidor, 16 de 16 no aplicativo |
| Ensaio local: cliente oficial do MCP contra o `server.js`, em modo produção, com PostgreSQL | 45 de 45 verificações |
| Ensaio local no navegador: criar, usar e revogar pela tela Conta | 19 de 19 verificações |

Os ensaios e as quebras de propósito foram feitos uma vez, à mão; os roteiros deles não estão no
repositório.

**Não testado:** nenhum assistente de IA de verdade; nenhum pedido vindo da internet; o servidor em
produção; o cartão em um celular.

## Custos

Nenhum gasto novo. Cada leitura faz consultas ao banco de dados que já existe e não chama IA. Se a
pessoa ligar um assistente pago, quem paga por ele é ela, direto ao fornecedor.

## Próximos passos

1. Decidir se isto é ligado, e para quem (todas as contas ou só um plano).
2. Testar com um assistente de verdade antes de anunciar.
3. Login por OAuth, se os assistentes que interessam exigirem.
4. Um contador agregado de leituras na tela do operador, para acompanhar o uso.
5. Escopo por carteira, quando existir carteira compartilhada.
