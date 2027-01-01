# Open Finance: provedores de dados bancários

Como o SalvaMoney lê contas, saldos e compras do banco da pessoa, e como trocar a empresa que faz
essa ponte. Para ligar o Pluggy passo a passo, ver [`pluggy-preview.md`](pluggy-preview.md).

## Em uma frase

O bot não fala mais direto com o Pluggy. Ele fala com um **contrato comum de provedor bancário**, e
o Pluggy é um dos provedores. Isso permite trocar ou somar provedores sem mexer na conciliação, no
saldo, no extrato nem na conversa.

| Provedor | Situação | Como se escolhe |
|---|---|---|
| **Pluggy** | Funciona como antes. É o padrão | `BANK_PROVIDER=pluggy` ou nada |
| **Demonstração** (`simulado`) | Funciona. Dados inventados, avisados em toda resposta. Recusado em produção | `BANK_PROVIDER=simulado` fora de produção |
| **Banco MCP** (`bancomcp`) | **Parcial e não selecionável.** Abre a sessão de conexão e confere o aviso assinado. **Não lê contas nem movimentações.** Nunca falou com o serviço real | Não dá para escolher: o servidor recusa na partida |

## O contrato

Fica em [`src/bank/providers/contract.js`](../src/bank/providers/contract.js). Todo provedor tem:

| Parte | Para quê |
|---|---|
| `name`, `label` | O nome guardado junto de cada conexão e o nome mostrado à pessoa |
| `capabilities` | Como conecta (`widget`, `redirect` ou `instant`), se lê dados, se é de demonstração, se manda avisos. **`payments` é sempre `false`** |
| `isReady` | Tem as chaves de que precisa |
| `startConnection` | Começa a autorização, com um código aleatório no lugar da identidade da pessoa |
| `describeConnection` | Pergunta **ao provedor** de quem é uma conexão |
| `closeConnection` | Encerra a autorização no provedor |
| `fetchSnapshot` | Devolve o retrato no formato comum: contas, faturas, movimentações em centavos |

Regras que o contrato e o registro impõem, cada uma com teste:

- **Somente leitura.** Um provedor que se anuncie como meio de pagamento é recusado. Não existe Pix,
  pagamento nem transferência, e o contrato não tem lugar para isso.
- **O id que vem do navegador não prova nada.** Uma conexão só é registrada quando o provedor
  confirma que ela nasceu do código daquela conta.
- **Cada conexão guarda de qual provedor é.** Ler e encerrar usam o provedor de origem. As conexões
  antigas, sem essa marca, são do Pluggy.
- **O aceite vale para a empresa nomeada no aviso.** Trocar de provedor pede o aceite de novo.
- **Autorização de provedor ausente não some.** Se a pessoa desconecta um banco de um provedor que
  este servidor não tem carregado, o encerramento fica na fila até ele voltar.
- **Um provedor que não lê dados nunca vira o ativo.**
- **Dados de demonstração nunca em produção.** `BANK_PROVIDER=simulado` com `NODE_ENV=production`
  derruba o servidor na partida, com a explicação.

## Pluggy

Nada mudou no que ele faz. O código que fala com o Pluggy (`pluggy-client.js`,
`pluggy-link-client.js`) é o mesmo; passou a ser chamado por um adaptador
([`providers/pluggy.js`](../src/bank/providers/pluggy.js)). Os testes que já existiam continuam
passando sem alteração de comportamento. Quem foi cadastrado direto no servidor
(`PLUGGY_PERSONAL_CONNECTIONS`) continua lendo pelo Pluggy.

## Banco de demonstração

Serve para desenvolver, testar e mostrar o produto sem conta de verdade.

- Conecta na hora, sem falar com ninguém fora do servidor. A página de conexão não carrega nada de
  fora e diz que o banco não existe.
- Os dados são sempre os mesmos para a mesma conexão e o mesmo dia (não mudam a cada consulta).
- **Toda resposta do banco começa com "🧪 Dados de demonstração. Este banco não existe"**, e toda
  movimentação tem `DEMO` no começo da descrição, para a marca acompanhar a linha se ela virar
  lançamento, entrar em resumo ou for exportada.
- A conexão em andamento fica só na memória: reiniciar o servidor no meio pede um link novo.

## Banco MCP

### O que existe no código

- [`providers/bancomcp.js`](../src/bank/providers/bancomcp.js): abrir uma sessão de conexão,
  consultar uma sessão e ler o aviso de conexão criada.
- [`webhook-signature.js`](../src/bank/webhook-signature.js): conferir a assinatura de um aviso.
- [`webhook-receiver.js`](../src/bank/webhook-receiver.js): receber o aviso com todas as travas
  (assinatura sobre o corpo bruto, janela de 5 minutos, repetição reconhecida mesmo depois de
  reiniciar, erro nosso devolve 500 para o provedor tentar de novo).

**O receptor não está montado no servidor**, porque não há provedor ativo que o use. Está testado
com um servidor de verdade nos testes.

### O que NÃO existe

- Ler contas, saldos, movimentações e faturas.
- Encerrar uma conexão (revogar o consentimento) pelo servidor.
- A página de conexão que leva a pessoa ao site do provedor e a traz de volta.
- Ligar o aviso de conexão criada a uma conta.

Quem tentar usar `BANK_PROVIDER=bancomcp` recebe a recusa na partida do servidor.

### Por que parou aí

Os sites `banco.mcp.ai`, `mcp.ai` e `api.mcp.ai` não abrem a partir do ambiente em que este código
foi escrito. O que se sabe veio de **resumos de busca das páginas oficiais**, não da leitura direta.
A regra seguida foi não inventar rota, parâmetro, evento nem formato: só entrou o que os resumos
mostram de forma consistente, e nada que dependa do formato exato de uma resposta.

| Ponto | Situação | De onde veio |
|---|---|---|
| Endereço da API: `https://api.mcp.ai`; chave de workspace no cabeçalho `Authorization: Bearer` | Resumo de busca | [docs](https://banco.mcp.ai/docs) |
| A chave dá acesso ao workspace inteiro, então fica só no servidor | Resumo de busca | [guia](https://banco.mcp.ai/guias/mcp-no-seu-produto) |
| `POST /api/connect-sessions` com `install_id`, `client_ref`, `redirect_uri` → `session` + `connect_url` | Resumo de busca, com exemplo | [guia](https://banco.mcp.ai/guias/mcp-no-seu-produto) |
| Situações da sessão: `pending`, `connected`, `error`, `canceled`; só `connected` vale | Resumo de busca | [guia](https://banco.mcp.ai/guias/mcp-no-seu-produto) |
| `GET /api/connect-sessions/<id>` devolve a sessão com a situação e o `connection_id` | Resumo de busca, **sem exemplo da resposta** | [guia](https://banco.mcp.ai/guias/mcp-no-seu-produto) |
| Aviso `connection.created` com `install_id`, `connection_id`, `client_ref`, `ts` | Resumo de busca, com exemplo | [guia](https://banco.mcp.ai/guias/mcp-no-seu-produto) |
| Cabeçalho `X-MCP-Signature: t=<instante>,v1=<hex>`; HMAC-SHA256 de `${t}.${corpo}`; recusar com mais de 5 minutos | Resumo de busca | [guia](https://banco.mcp.ai/guias/webhook-quando-comprar-algo) |
| Unidade de `t` | **Não confirmada.** O exemplo usa milissegundos; o código aceita os dois | Idem |
| Movimentação do banco chega como `pluggy.inbound`, e o aviso é só um sinal | Resumo de busca. **Campos do aviso desconhecidos** | [guia](https://banco.mcp.ai/guias/webhook-quando-comprar-algo) |
| `POST /api/openfinance/accounts/list` e `transactions/list` (`account_id`, `from`, `to`, até 500 por página) | Resumo de busca. **Formato das respostas e da paginação desconhecido** | [docs](https://banco.mcp.ai/docs) |
| Como uma chamada de dados é limitada à conexão de UMA pessoa | **Desconhecido** | |
| Rota para encerrar uma conexão | **Desconhecida.** Existe a ferramenta `openfinance_disconnect_bank`; a rota equivalente não apareceu | [docs](https://banco.mcp.ai/docs) |
| Limite de 2 pedidos por segundo | Resumo de um guia, não da referência | [guia](https://banco.mcp.ai/guias/construir-gestor-financeiro-pessoal-no-lovable) |

### O que falta para ligar

1. **Ler o contrato de verdade.** A lista de rotas e formatos fica em
   `https://api.mcp.ai/api/openfinance/_openapi`. É preciso liberar `api.mcp.ai`, `banco.mcp.ai` e
   `mcp.ai` na rede do ambiente de trabalho, ou colar o conteúdo desse endereço.
2. Com o contrato em mãos: escrever a leitura (contas, movimentações, faturas) no formato comum,
   o encerramento da conexão e a ligação do aviso à conta, cada um com teste.
3. Responder, com a documentação e os termos, a pergunta que decide se dá para usar com clientes:
   **como uma consulta fica restrita à conexão de uma pessoa**. Sem isso não há isolamento.
4. Montar o receptor de avisos e a página de conexão por redirecionamento.
5. Testar com uma conta de verdade, sua, antes de qualquer cliente.

### Custo e termos

- Preço de referência informado pelo dono do projeto: **R$ 199,90 por mês para dez conexões por
  ciclo** e **R$ 9,90 por conexão extra**. Não foi conferido na página de preços.
- Dentro do pacote, cada conexão sai por cerca de R$ 20 por mês (R$ 199,90 ÷ 10); acima de dez,
  R$ 9,90 cada. Uma pessoa com dois bancos usa duas conexões.
- Consequência para os planos (estimativa, com esses preços de referência): em uma assinatura de
  R$ 19,90, uma única conexão consumiria de metade a todo o valor pago. Conexão bancária por este
  provedor só fecha a conta em um plano mais caro ou como extra cobrado à parte.
- **Antes de oferecer a clientes, confirme por escrito com o Banco MCP se o plano permite uso
  comercial com várias pessoas.** Os [termos](https://banco.mcp.ai/termos) não puderam ser lidos
  daqui. Um plano pessoal não deve ser usado para dar acesso bancário a clientes.
- Nenhuma contratação foi feita.

## Avisos assinados (webhooks)

O que o receptor garante, com teste para cada linha:

| Situação | O que acontece |
|---|---|
| Sem assinatura, assinatura errada, corpo alterado ou segredo de outra pessoa | 401, sem dizer o motivo. Nada é lido |
| Mesmo JSON montado de novo (outros bytes) | 401. Só vale o corpo exatamente como chegou |
| Entrega com mais de 5 minutos, ou do futuro | 401 |
| Trocar só o instante para "rejuvenescer" uma entrega antiga | 401: a assinatura cobre o instante |
| Sem segredo configurado | Nada é aceito |
| A mesma entrega duas vezes | Roda uma vez. A segunda responde 200 com `duplicate` |
| A mesma entrega depois de reiniciar o servidor | Continua reconhecida: a marca fica no banco de dados, como resumo |
| Aviso assinado de outra instalação, ou de tipo desconhecido | 200 e nada é feito |
| O nosso lado falha no meio | 500, e a entrega não fica marcada como feita: o provedor tenta de novo |
| Log | Diz o motivo da recusa. Nunca o corpo, o código da pessoa ou o segredo |

Um aviso é só um sinal de que algo mudou. Ele nunca é tratado como a movimentação: o dado sempre
vem de uma consulta ao provedor.

### O aviso do Pluggy de que um banco foi conectado

O Pluggy não assina este aviso, então ele não passa pelo receptor acima. Ele só serve para o bot ir conferir:

- Cada pessoa tem um endereço próprio (`/api/banco/aviso/<resumo do código dela>`), enviado ao Pluggy quando a
  tela do banco é aberta. Num endereço desconhecido, nada é feito e o Pluggy nem é consultado.
- O bot pergunta ao Pluggy de quem é a conexão. Só registra se ela nasceu com o código daquela pessoa.
- A página do link e o aviso podem chegar juntos ou repetidos: o banco é registrado uma vez, com uma mensagem só.
- O número, o aceite e o limite de bancos são conferidos de novo. Banco desconectado não volta por um aviso atrasado.
- A resposta é a mesma para o que serviu e para o que não serviu. Se o Pluggy não responder à consulta, o bot
  devolve 502 e o Pluggy tenta de novo mais tarde.

## Variáveis

| Variável | Valor | Para quê |
|---|---|---|
| `BANK_PROVIDER` | `pluggy` (padrão) ou `simulado` | Qual provedor atende às novas conexões |
| `FEATURE_BANK_SYNC` | `true` | Liga o comando *conectar banco* |
| `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET` | Chaves do Pluggy | Só no servidor |
| `PLUGGY_INCLUDE_SANDBOX` | `true` em teste | Mostra os bancos de teste do Pluggy |

Não há variável do Banco MCP: o adaptador não é ligado à configuração enquanto não ler dados.

## Testes

- [`test/bank-providers.test.js`](../test/bank-providers.test.js): contrato, escolha do provedor,
  banco de demonstração, isolamento entre pessoas, troca de provedor.
- [`test/bank-webhook.test.js`](../test/bank-webhook.test.js): assinatura, repetição, adulteração,
  adaptador do Banco MCP contra um dublê que segue os exemplos publicados.
- [`test/bank-link.test.js`](../test/bank-link.test.js) e os demais testes do banco: o caminho do
  Pluggy, sem mudança.

## Limites conhecidos

- O adaptador do Banco MCP foi escrito a partir de resumos de busca e testado só contra um dublê.
  Pode haver diferença para o serviço real.
- Com o banco de demonstração, o que a pessoa confirmar na conciliação vira lançamento na conta
  dela, com a marca `DEMO` na descrição. Use em uma conta de teste.
- Trocar o provedor ativo não migra conexões: as do provedor anterior param de ser lidas e
  continuam podendo ser desconectadas.
