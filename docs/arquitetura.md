# Arquitetura do SalvaMoney

Visão geral do sistema depois das Fases 2 a 7. Os detalhes de cada parte ficam em documentos próprios, citados
ao longo do texto. O retrato de antes da refatoração está em [`auditoria-2026-12.md`](auditoria-2026-12.md).

## Mapa

```
 WhatsApp (Evolution)      WhatsApp (API oficial)        Aplicativo / navegador        Painel web
   POST /webhook           GET|POST /webhook/whatsapp        /api/v1/*                  /painel
   token próprio           assinatura da Meta            sessão do aparelho           link de 2 horas
        │                          │                           │                          │
        └──────────┬───────────────┘                           │                          │
                   ▼                                           │                          │
       channels/inbound.js  (descarta repetida, entrega, responde)                        │
                   │                                           │                          │
                   ▼                                           ▼                          ▼
        ┌─────────────────────────────  bot-service.processarMensagem  ─────────────────────────┐
        │  1. conta: telefone → conta (prova de posse), cadastro, pareamento de aparelho         │
        │  2. motor determinístico: comandos, cálculos, gravações, perguntas em aberto           │
        │  3. agente de IA: escolhe ferramentas, lê os resultados, escreve a resposta            │
        │     (só quando o motor não reconhece o pedido e a IA está ligada)                      │
        └───────────────────────────────────────────────────────────────────────────────────────┘
                   │                               │
     serviços financeiros (gastos, cartões,   camada de IA: roteador de provedores,
     metas, banco, investimentos)             limites, custo, privacidade
                   │
     regras entre pessoas (src/social): amigos, divisões, cobranças, pagamentos, pendências
     a API chama estas regras direto; o WhatsApp chega a elas pela conversa
                   │
        firebaseOps (get / set / update / transaction por caminho)
          │                    │                              │
   Firebase RTDB     PostgreSQL, linha única       PostgreSQL, uma linha por conta
                     (formato antigo)              (formato novo, escolhido no banco)
```

## Princípios

1. **A IA interpreta e explica. O servidor calcula, valida, autoriza e executa.** Nenhum valor que a
   pessoa lê vem do modelo: vem de uma ferramenta, e a resposta é conferida contra os números que as
   ferramentas devolveram. Detalhes em [`arquitetura-conversa.md`](arquitetura-conversa.md).
2. **Uma conta, vários canais.** WhatsApp, aplicativo e navegador chegam ao mesmo serviço, com a mesma
   conta, a mesma conversa e os mesmos dados. Não existe um banco por canal.
3. **Nada muda de lugar sem volta.** Cada mudança estrutural tem um caminho de retorno testado e fica
   desligada até alguém ligar: API do aplicativo, API oficial do WhatsApp, formato novo do banco.
4. **Um processo só.** Um servidor Node, um banco. Sem fila, sem cache externo, sem microsserviços:
   nada disso se mostrou necessário até aqui (ver "Limites conhecidos").

## Camadas

### Canais

| Canal | Entrada | Quem prova a identidade | Documento |
|---|---|---|---|
| WhatsApp pela Evolution | `POST /webhook` | `WEBHOOK_TOKEN` prova que é a Evolution; o número vem dela | [`canais-whatsapp.md`](canais-whatsapp.md) |
| WhatsApp pela API oficial | `GET` e `POST /webhook/whatsapp` | Assinatura da Meta sobre o corpo do pedido | [`canais-whatsapp.md`](canais-whatsapp.md) |
| Aplicativo e navegador | `/api/v1/*` | Sessão do aparelho, criada com prova de posse do WhatsApp | [`api.md`](api.md), [`aplicativo.md`](aplicativo.md) |
| Painel web | `/painel` | Link pessoal que vale 2 horas, pedido pelo WhatsApp | [`assistente-financeiro.md`](assistente-financeiro.md) |
| Outros programas (só leitura) | `/api/public/v1/*` e `POST /mcp` | Chave de acesso com escopos, criada pela pessoa no aplicativo | [`api-publica.md`](api-publica.md) |

Os dois provedores de WhatsApp entregam a mensagem no mesmo formato para `src/channels/inbound.js`. O
resto do bot não sabe qual está ligado.

### Conta e identidade (`src/platform/`)

- **Id global.** Cada conta tem um identificador estável (UUID), criado na primeira vez em que é
  pedido. É ele que o aplicativo recebe. O código interno da conta e o telefone não saem pela API.
- **Telefone ligado à conta.** O WhatsApp continua sendo a prova de quem é a pessoa: só quem manda
  mensagem do próprio número fala pela conta ligada a ele.
- **Entrar no aplicativo sem senha.** O aplicativo pede um código, a pessoa envia o código do próprio
  WhatsApp, o bot diz o nome do aparelho e espera um "sim". Só então o aplicativo recebe a sessão,
  uma única vez. Um telefone digitado na tela nunca liga nada.
- **Sessões de aparelho.** Chave aleatória; o banco guarda só o resumo criptográfico (SHA-256). Expira
  com 30 dias sem uso ou 180 dias no total. No máximo 10 aparelhos por conta. Cada um pode ser
  desligado pelo aplicativo ou pelo WhatsApp (`meus aparelhos`, `desconectar aparelho 1`).
- **Registro de atividade.** Entradas, saídas e mudanças sensíveis ficam em uma lista por conta (as
  últimas 200), que a própria pessoa consulta.
- **Chaves de acesso.** Segredo de leitura com escopos e validade, para outros programas. Segue o
  mesmo desenho das sessões (aleatória, só o resumo no banco, presa ao vínculo com o WhatsApp), mas
  é uma credencial separada: não entra na API do aplicativo, e a sessão não entra nas rotas de
  leitura.

### Regras entre pessoas (`src/social/`)

Amigos, divisões, cobranças, pagamentos, compensações e pendências. É a parte em que uma ação de uma
conta muda a outra, então ela tem regras próprias:

- **Uma regra só para os dois canais.** O WhatsApp (`src/bot/obligation-service.js` e vizinhos) lê a frase e
  escreve a resposta; o painel (`src/platform/api/`) lê o pedido e devolve JSON. Os dois chamam a mesma função,
  que decide pelo estado gravado.
- **Uma mudança por vez.** Há uma trava curta no banco (`travas`) para as cobranças de quem recebe e outra para
  cada amizade. Dois toques ao mesmo tempo, em canais diferentes, viram um resultado só, e a segunda resposta diz
  que já estava feito.
- **As duas cópias mudam juntas.** Cada lado tem a própria cópia da cobrança. As duas, o gasto de quem pagou e o
  de quem deve são gravados na mesma operação.
- **O aviso não depende da mudança.** A mensagem para a outra pessoa entra em uma fila no banco
  (`avisosPendentes`) e é tentada de novo se o WhatsApp falhar. A mudança não é desfeita por isso.
- **Contabilidade.** Quem deve não tem gasto nenhum antes de aceitar; depois, a parte não paga fica separada
  ("ainda a pagar") e nunca soma no que já foi gasto. Quem pagou a conta só vê o próprio gasto líquido.

O contrato das rotas está em [`web-integration.md`](web-integration.md); os controles, em
[`seguranca.md`](seguranca.md).

### Leitura por outros programas

Desligada por padrão. A API de leitura e o servidor MCP são duas portas para a mesma função: ambos
pedem o painel e os gastos aos mesmos serviços que atendem o WhatsApp e o aplicativo, e passam o
resultado por uma lista fechada de campos (`public-view.js`) antes de responder. Não há cálculo
próprio nem acesso direto ao banco. O servidor MCP foi escrito à mão sobre a especificação (uma
rota, respostas em JSON, sem sessão), sem biblioteca nova. Tudo em [`api-publica.md`](api-publica.md).

### Conversa

Motor determinístico primeiro; depois o agente com ferramentas. Gravações passam por uma prévia
escrita pelo servidor e por um "sim" lido pelo servidor. Memória individual com origem, data e
confiança. Tudo em [`arquitetura-conversa.md`](arquitetura-conversa.md); provedores de IA em
[`provedores-de-ia.md`](provedores-de-ia.md); medição de qualidade em
[`avaliacao-conversa.md`](avaliacao-conversa.md).

### Dados

O código lê e grava por caminhos (`grupos/SALVAMONEY/usuarios/{conta}/gastos/...`) por meio de um
conjunto pequeno de operações. Três armazenamentos atendem a essas operações: Firebase, PostgreSQL em
linha única (o formato antigo) e PostgreSQL com uma linha por conta (o formato novo). O formato em
uso no PostgreSQL é decidido por um registro dentro do próprio banco, não por variável. Migrações
versionadas, caminho de ida e volta, e o que foi ensaiado: [`banco-de-dados.md`](banco-de-dados.md).

## Caminho de uma mensagem

**Pelo WhatsApp.** O provedor confere a origem (token ou assinatura) e confirma o recebimento na hora.
A parte comum descarta a mensagem repetida (lista em memória de 10 minutos). O serviço abre a sessão
da pessoa, registra a mensagem no banco com uma chave única (protege contra repetição por 7 dias,
mesmo depois de reiniciar), passa pelo motor e, se preciso, pelo agente. A resposta sai pelo mesmo
provedor.

**Pelo aplicativo.** `POST /api/v1/chat/messages` confere a sessão do aparelho, aplica o limite de
uso e chama o mesmo serviço, com o canal marcado como aplicativo. A resposta volta só para o
aplicativo: nada é reenviado ao WhatsApp. Um gasto anotado no aplicativo aparece no resumo pedido
pelo WhatsApp, e o contrário também, porque os dois leem os mesmos dados.

**A conversa entre os canais.** Com o assistente ligado e a IA aceita pela pessoa, a conversa recente
fica guardada uma vez só, na memória da conta, qualquer que seja o canal. É por isso que o assistente
lembra no WhatsApp do que foi dito no aplicativo. Para a pessoa **ver** essa conversa no aplicativo,
`GET /api/v1/chat/messages` devolve a lista guardada (as últimas mensagens, já sem documentos,
e-mails e números longos). Cada mensagem tem um identificador e uma ordem que não mudam, e a tela
pede só o que chegou depois do que já tem. Não há envio de mensagens de um canal para o outro.

**O que mudou, na hora.** Toda gravação do bot passa por `src/platform/changes.js`, que anota **qual parte**
da conta mudou (gastos, cobranças, metas…), venha ela do WhatsApp, do painel, de um amigo ou de uma tarefa
agendada. Um painel aberto pergunta em `GET /api/v1/sync` e o servidor responde assim que houver novidade.
Nenhum serviço precisa lembrar de avisar: o mapa de lugar do banco para parte da tela fica nesse arquivo, e
um teste falha se um lugar novo não estiver nele.

**Uma cobrança entre canais.** A pessoa aceita no painel; o WhatsApp já a trata como aceita na mensagem
seguinte, e o amigo é avisado pelo WhatsApp. O contrário também vale: o que é resolvido na conversa some das
pendências do painel. Não há cópia por canal para sincronizar: `GET /api/v1/sync` só diz à tela quando reler.

### Quando algo cai no meio

O que cada falha faz com uma mensagem, e o que a pessoa fica sabendo:

| O que caiu | O que acontece | O que a pessoa recebe |
|---|---|---|
| **Banco de dados**, antes de qualquer gravação | Nada é anotado. A mensagem sai da lista de repetidas: se o provedor entregar de novo, ela é atendida | Um aviso de que o pedido não foi concluído, pedindo para conferir em *últimos gastos* antes de repetir. O aviso não afirma que nada foi anotado, porque nem sempre dá para saber |
| **Banco de dados**, depois de reservar a mensagem e antes de anotar | Nada é anotado. A reserva fica como "em andamento" e vence sozinha em 2 minutos | O mesmo aviso. Se a mesma mensagem chegar de novo antes de a reserva vencer, a resposta diz que a primeira vez não terminou. **Nunca** diz "já foi registrada" |
| **Banco de dados**, depois de anotar e antes de gravar que terminou | O gasto fica anotado, uma vez. O processo lembra que terminou e grava isso quando o banco volta; nesse meio-tempo a mesma mensagem não é anotada de novo | A confirmação normal |
| **Provedor de WhatsApp**, na hora de responder | O que foi anotado continua anotado. A resposta se perde: não há fila de reenvio | Nada. O log registra que a resposta não saiu |
| **Provedor de WhatsApp**, ao avisar um amigo (convite, cobrança, pagamento) | A mudança vale, e o aviso fica na fila: nova tentativa em 10 e 30 minutos, 2, 6 e 12 horas, só durante o dia. Um aviso que perdeu o sentido não é mais enviado | O amigo recebe quando voltar. Quem agiu lê que o aviso ainda não foi entregue |
| **Provedor de IA** | A conversa livre passa para o provedor reserva ou é pausada; os comandos continuam ([`provedores-de-ia.md`](provedores-de-ia.md)) | A resposta do comando, ou um aviso de que a conversa livre está fora |
| **O servidor reinicia** no meio de uma mensagem | O que já foi gravado fica. A reserva "em andamento" vence em 2 minutos | Nada, a menos que o provedor entregue a mensagem de novo |

Uma confirmação interrompida (o "sim" de uma divisão, por exemplo) segue a mesma regra, e a
pergunta continua aberta: o "sim" enviado depois que a reserva vence é aceito.

No aplicativo, a mensagem interrompida volta como `500` e, se repetida antes de a reserva vencer,
como `503 in_progress` com o tempo de espera. Ela fica na tela como não enviada, com o botão de
tentar de novo.

O que **não** está coberto: se o gasto foi anotado, a gravação de "terminou" falhou, o servidor
reiniciou (perdendo a lembrança) e o provedor entregou a mesma mensagem mais de 2 minutos depois, o
gasto entra duas vezes. São três coincidências seguidas; fechar isso de vez pede que o gasto e o
registro de conclusão sejam gravados na mesma operação, o que ainda não foi feito.

## Onde fica cada coisa

| Pasta ou arquivo | Conteúdo |
|---|---|
| `server.js` | Monta tudo: configuração, banco, canal, rotas, tarefas agendadas |
| `src/config.js` | Variáveis de ambiente, chaves de recurso e a validação na partida |
| `src/routes.js` | Webhook da Evolution e a rota antiga `/api/dashboard` |
| `src/panel/` | Painel web (`/painel`) |
| `src/channels/` | Parte comum das mensagens recebidas e os provedores de WhatsApp |
| `src/platform/` | Id global, sessões de aparelho, pareamento, registro de atividade, limite de uso, API v1, planos, chaves de acesso, API de leitura e servidor MCP |
| `src/platform/api/` | Rotas do painel para amigos, divisões, cobranças, pagamentos, pendências e notificações |
| `src/social/` | Regras de amigos, divisões, cobranças, pagamentos, compensações e pendências, usadas pelos dois canais |
| `src/bot-service.js` | Ponto de entrada da conversa e montagem dos serviços |
| `src/bot/` | Motor determinístico e os serviços de cada recurso |
| `src/agent/` | O agente de IA: instruções, ferramentas, memória e a conferência da resposta |
| `src/ai/` | Roteador de provedores, limites, custo, privacidade, contexto do pedido |
| `src/services/` | Serviços de dados compartilhados (usuários, transações, chaves de repetição) |
| `src/db/`, `migrations/` | Migrações, troca de formato e escolha do armazenamento PostgreSQL |
| `src/postgres-db.js`, `src/postgres-docs-db.js` | Os dois formatos do PostgreSQL |
| `scripts/` | Comandos de operação: migrar, trocar formato, avaliar a IA e subir a API de ensaio (`npm run dev:api`) |
| `test/` | Testes automáticos (`node --test`) |

## Decisões da Fase 2 e alternativas descartadas

| Decisão | Alternativa descartada | Motivo |
|---|---|---|
| Entrar no aplicativo com prova de posse pelo WhatsApp | E-mail e senha | Senha exige recuperação, política de troca e um provedor de e-mail. A conta já nasce de um número de WhatsApp: a prova de posse dele é mais forte e não custa nada |
| | Código por SMS | Custo por mensagem e contratação de um provedor |
| | Digitar o telefone no aplicativo e confiar | Qualquer pessoa entraria na conta de outra |
| Chave de sessão aleatória, com resumo no banco | JWT assinado | Uma chave no banco pode ser desligada na hora; um JWT vale até expirar, a menos que se mantenha uma lista de bloqueio, que é o mesmo banco com mais partes |
| Sessão em cabeçalho, sem cookie | Cookie de sessão | Sem cookie, um site estranho não consegue agir em nome de ninguém; não há o que proteger contra falsificação de pedido entre sites |
| A API chama o mesmo serviço do WhatsApp | Regras próprias na API | Duas implementações de "quanto gastei" acabam mostrando números diferentes |
| Conversa do aplicativo sem eco no WhatsApp | Espelhar tudo nos dois canais | Mensagens em dobro e risco de laço. O histórico é um só no servidor |
| Uma linha por conta, com a mesma árvore de caminhos | Tabelas relacionais por domínio já agora | Reescrever cerca de 130 serviços de uma vez, sem leitor que precise disso. As tabelas por domínio entram junto com o primeiro recurso que as lê (ver [`roadmap.md`](roadmap.md)) |
| Formato do banco decidido por um registro no banco | Variável de ambiente | Uma variável errada faria o bot gravar no formato antigo com o novo em uso, sem ninguém perceber |
| Isolamento por conta no código, coluna de dono pronta | Regras de isolamento por linha no PostgreSQL agora | O servidor é um processo só, com recursos legítimos entre contas (dividir conta, metas em grupo). Sem um papel de banco por pessoa, a regra não protegeria nada |
| Evolution continua padrão; API oficial opcional | Trocar já para a API oficial | Custo, número e aprovação de modelos dependem do dono. Trocar sem isso tiraria o bot do ar |
| O painel espera a próxima mudança em um pedido parado (`GET /sync?wait=25`) | SSE (`EventSource`) | No navegador ele não manda o cabeçalho `Authorization`: a chave da sessão teria de ir no endereço, que fica em registros. O React Native não o tem pronto, e uma conexão eterna é cortada pelos proxies. O pedido parado chega no mesmo segundo, com as mesmas regras das outras rotas |
| | WebSocket | Os mesmos problemas, mais um protocolo para manter, para uma informação que só vai em uma direção |
| | Perguntar a cada poucos segundos | Centenas de pedidos por hora e por janela para, quase sempre, ouvir "nada mudou" |
| O que mudou fica só na memória do servidor | Uma tabela de eventos | Cada gasto custaria mais uma gravação para uma informação que vale segundos. Depois de um reinício o painel recarrega uma vez. Com mais de um servidor, entra o `LISTEN/NOTIFY` do PostgreSQL |
| Limite de uso em memória | Redis | Só é preciso com mais de um servidor. Fica registrado como limite conhecido |

### Fase 7: leitura por outros programas

| Decisão | Alternativa descartada | Motivo |
|---|---|---|
| Só leitura | Ferramentas que anotam ou mudam | Um assistente de terceiros enganado por um texto hostil não pode conseguir mexer na conta. Escrita por fora pediria confirmação da pessoa a cada ação, que ainda não existe por esse caminho |
| Chave fixa com escopos e validade | Login por OAuth | OAuth exige telas de autorização, registro de clientes e renovação de tokens. A chave resolve o uso pessoal agora; OAuth fica como próximo passo se os assistentes exigirem |
| Chave criada só no aplicativo | Criar pelo WhatsApp | O segredo ficaria no histórico da conversa e passaria pelo provedor de mensagens |
| Credencial separada da sessão do aparelho | Reusar a sessão do aplicativo | A sessão conversa e muda a conta. Entregá-la a outro programa daria muito mais do que leitura |
| Lista fechada de campos na saída | Devolver o painel interno | Um campo novo no painel sairia sozinho. O painel tem o que cada pessoa guardou em uma meta em conjunto |
| Servidor MCP escrito à mão, sem estado | Biblioteca oficial do protocolo | A parte usada é pequena (quatro métodos). Evita uma dependência nova no servidor; a biblioteca oficial foi usada só como cliente, para conferir |
| Validade fixa, sem renovar ao usar | Chave que nunca vence | Uma chave esquecida para de funcionar sozinha |
| Recusar a sexta chave | Trocar a mais antiga sozinho | Trocar derrubaria, sem aviso, um programa que a pessoa ainda usa |

## Variáveis de ambiente

A lista completa, com comentários, está em `.env.example`. As que a Fase 2 trouxe:

| Variável | Padrão | Para quê |
|---|---|---|
| `FEATURE_APP_API` | desligada | Liga a API do aplicativo e do navegador (`/api/v1`) |
| `API_ALLOWED_ORIGINS` | vazio | Sites que podem ler a API dentro de um navegador, separados por vírgula |
| `APP_WEB_URL` | vazio | O endereço do painel web que o bot manda com o PIN e nas respostas ([`web-integration.md`](web-integration.md#16-do-whatsapp-para-o-painel)) |
| `TRUST_PROXY_HOPS` | 1 no Railway, 0 fora | Quantos intermediários ficam na frente do servidor (para o limite por endereço) |
| `WHATSAPP_PROVIDER` | `evolution` | `evolution` ou `cloud` |
| `WHATSAPP_CLOUD_*` (cinco obrigatórias, duas opcionais) | vazio | Só com `WHATSAPP_PROVIDER=cloud` |
| `SALVAMONEY_TEST_DATABASE_URL` | vazio | Só nos testes: um PostgreSQL descartável para os testes de banco |

Depois da Fase 2: `PLANS_ENABLED` e `ADMIN_TOKEN` ([`planos.md`](planos.md)) e `FEATURE_PUBLIC_API`
([`api-publica.md`](api-publica.md)), todas desligadas por padrão.

As da conversa com IA estão em [`arquitetura-conversa.md`](arquitetura-conversa.md) e
[`provedores-de-ia.md`](provedores-de-ia.md).

## Testes

```bash
npm test
```

```bash
npm run check
```

Os testes de PostgreSQL só rodam com `SALVAMONEY_TEST_DATABASE_URL` apontando para um banco
descartável; sem ela, ficam marcados como pulados. Cada um cria e apaga o próprio esquema. Nunca
aponte essa variável para o banco de produção.

Os testes da plataforma sobem um servidor de verdade e conversam com ele por HTTP, com o bot inteiro
atrás: `test/api-v1.test.js`, `test/device-pairing.test.js`, `test/whatsapp-cloud.test.js`,
`test/postgres-docs-db.test.js`, `test/db-migrator.test.js`, `test/public-api.test.js`.

As quedas de serviço têm arquivo próprio, `test/failure-recovery.test.js`: o banco de dados cai antes,
durante e depois de cada gravação de um gasto, no meio de uma confirmação, junto com o WhatsApp, e
o teste confere que a pessoa nunca ouve que algo foi anotado sem ter sido e que, no fim, há um
registro só. `test/idempotency.test.js` cobre a peça que garante isso.

## Limites conhecidos

- **Uma instância só.** O limite de uso (inclusive o das chaves de acesso), a lista de mensagens
  repetidas, a memória de respostas da API e o aviso do que mudou (`GET /sync`) vivem na memória do processo. Com dois
  servidores, cada um teria a sua, e um painel ligado a um não ficaria sabendo na hora do que o outro gravou. Antes de
  escalar para mais de um, isso precisa ir para o banco.
- **Entrar no aplicativo exige WhatsApp.** Criar conta só pelo aplicativo depende de outro meio de
  provar a identidade (e-mail ou SMS), que precisa de um provedor contratado.
- **A rota antiga `/api/dashboard` usa uma chave única** (`DASHBOARD_TOKEN`), igual para todo mundo
  que a conhece. A API v1 a substitui; a rota antiga continua só para não quebrar quem já usa, e
  deve ser desligada quando o aplicativo estiver no ar.
- **Resposta que não saiu não é reenviada.** Se o provedor de WhatsApp recusa ou está fora do ar na
  hora de responder, o que foi anotado continua anotado, mas a pessoa não recebe a confirmação. Não
  há fila de reenvio; o log registra o envio que falhou.
- **Anotar exatamente uma vez tem uma brecha estreita**, descrita em "Quando algo cai no meio".
- **Nada foi exercitado em produção.** Tudo o que está descrito aqui rodou em testes e em ensaios
  locais. O que falta conferir no mundo real está em [`roadmap.md`](roadmap.md).
