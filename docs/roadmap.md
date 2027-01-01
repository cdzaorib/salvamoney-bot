# Roteiro: o que está feito, o que falta e o que depende de você

Atualizado ao fim de cada fase. "Feito" quer dizer escrito, com testes automáticos passando. Onde algo
só foi ensaiado localmente, ou só documentado, está dito com essas palavras.

As fases 0 a 7 foram publicadas no fim de dezembro de 2026. Em produção, a API do aplicativo, a leitura
por outros programas, a conexão com o banco e os lembretes automáticos continuam **desligados**. A evolução
em andamento, logo abaixo, está em branches separadas e **não foi publicada**.

## Evolução em andamento: contas entre amigos, painel e IA

| Parte | Situação |
|---|---|
| Amigos: PIN de amizade, convites, bloqueio, perfil | Feito |
| Divisão de contas: igual, por valor, percentual, parcelada, de todo mês, com outro pagador | Feito |
| Aceitar, recusar, contestar, pagar em partes, combinar parcelas, compensar | Feito |
| Lista única do que está pendente, igual no WhatsApp e no painel | Feito |
| Rotas para o painel web e o contrato delas. [`web-integration.md`](web-integration.md) | Feito para as partes acima, e também para criar, corrigir, apagar e recuperar gastos, e para a renda e o orçamento do mês. Falta o resto: faturas, metas, assinaturas, preferências, editar categorias e cartões |
| IA: DeepSeek atual, modelo por tarefa, segredos fora dos modelos, medição por modelo na tela do operador, 96 conversas de avaliação | Feito e testado com provedores de mentira. **Nenhum provedor de verdade foi chamado** |
| WhatsApp oficial (API da Meta): botões, listas, modelos, confirmação de entrega e a regra das 24 horas. [`canais-whatsapp.md`](canais-whatsapp.md) | Feito e desligado. Testado com um servidor de mentira. **Nunca falou com a Meta** |
| Aviso instantâneo entre os canais. [`web-integration.md`](web-integration.md) | Feito e testado localmente |
| Grupos (viagem, apartamento) | Não feito |

Conferido só localmente: o cenário inteiro de uma conta dividida (aceite, recusa, pagamentos em partes, avisos
repetidos e reinício do servidor) rodou na conversa, nas rotas e em um PostgreSQL de verdade. **Nenhuma cobrança
entre duas pessoas reais passou por esta versão.**

## Situação das fases anteriores

| Fase | Situação |
|---|---|
| 0. Diagnóstico | Feito. [`auditoria-2026-12.md`](auditoria-2026-12.md) |
| 1. Núcleo inteligente | Feito, sem modelo real. Ver abaixo |
| 2. Plataforma | Feito, sem produção. Ver abaixo |
| 3. Aplicativo | Feito em parte. Cinco telas sobre a API v1, testadas e ensaiadas no navegador. **Nunca rodou em um celular**, não foi publicado, e várias telas do pedido não existem. [`aplicativo.md`](aplicativo.md) |
| 4. Open Finance | Feito em parte. Interface comum, Pluggy e banco de demonstração: feito. Banco MCP: parcial, não lê dados, não pode ser escolhido. [`open-finance.md`](open-finance.md) |
| 5. Inteligência financeira avançada | Feito em parte. Novo: importação de extrato e fatura em CSV e OFX, previsão com a natureza de cada número, exportação em CSV. Faltam Excel, PDF e regra livre. [`inteligencia-financeira.md`](inteligencia-financeira.md) |
| 6. Comercialização | Feito em parte, **sem cobrança**. Catálogo de planos, limites aplicados pelo servidor, cota de uso, métricas agregadas e tela do operador: feito e desligado por padrão. Pagamento: não existe. [`planos.md`](planos.md) |
| 7. Expansão | Feito em parte, **desligado**. Leitura por outros programas: chaves de acesso com escopos, API de leitura e servidor MCP próprio, só de leitura. Ensaiado localmente com o cliente oficial do protocolo; **nunca usado por um assistente de verdade**. Login por OAuth: não feito. [`api-publica.md`](api-publica.md) |

## Fase 1: núcleo inteligente

Feito:

- Camada de provedores de IA trocáveis por configuração (Groq, Anthropic, OpenAI, Gemini, DeepSeek,
  Ollama e compatíveis), com fila de modelos, queda automática, disjuntor, limite por pessoa e teto de
  custo. [`provedores-de-ia.md`](provedores-de-ia.md)
- Agente com ferramentas: o modelo escolhe a ferramenta, o servidor calcula e grava, a resposta é
  conferida contra os números devolvidos. [`arquitetura-conversa.md`](arquitetura-conversa.md)
- Memória individual com origem, data e confiança, que a pessoa vê, corrige, apaga e desliga.
- Bancos de frases, tons fixos e respostas sorteadas removidos.
- Avaliação com 96 conversas e 16 falhas de provedor. [`avaliacao-conversa.md`](avaliacao-conversa.md)

Falta conferir no mundo real:

- **Nenhum modelo de verdade foi chamado.** Os testes usam modelos roteirizados. Qualidade em
  português, precisão no uso das ferramentas, latência e custo real só aparecem rodando
  `npm run eval:ia` com uma chave.

## Fase 2: plataforma

Feito:

- **Identidade.** Id global por conta, sessões de aparelho, entrada no aplicativo com prova de posse
  pelo WhatsApp, registro de atividade.
- **API v1** para aplicativo e navegador, usando os mesmos serviços do WhatsApp. [`api.md`](api.md)
- **WhatsApp com provedor trocável.** Evolution (padrão, sem mudança) e API oficial da Meta.
  [`canais-whatsapp.md`](canais-whatsapp.md)
- **PostgreSQL.** Migrações versionadas e formato com uma linha por conta, com ida e volta
  ensaiadas. [`banco-de-dados.md`](banco-de-dados.md)
- **Segurança.** Dez falhas conhecidas de dependências corrigidas. [`seguranca.md`](seguranca.md)
- Visão geral em [`arquitetura.md`](arquitetura.md).

Conferido só localmente:

- A API, o pareamento e o formato novo do banco rodaram em um ensaio de ponta a ponta com o servidor
  de verdade e um PostgreSQL local, e nos testes automáticos do GitHub (com PostgreSQL de verdade).
- A API oficial do WhatsApp foi testada contra um servidor de mentira. **Nunca falou com a Meta.**

Não feito, de propósito:

- **Tabelas relacionais por domínio** (contas, canais, transações em centavos, com chaves
  estrangeiras). Continuam não feitas. A previsão era criá-las na Fase 6, para as métricas do
  operador, mas as métricas acabaram sendo contadores simples no armazenamento que já existe, que
  funciona igual no Firebase e no PostgreSQL. Uma cópia relacional dos gastos mantida em paralelo,
  sem ninguém lendo, seria só mais um lugar para o número sair errado. Entram junto com o primeiro
  recurso que precisar de consulta entre contas ou por período longo. Reescrever cerca de 130
  arquivos de serviço antes disso seria reescrita sem ganho.
- **Regras de isolamento por linha no banco.** Sem um papel de banco por pessoa, não protegeriam nada.
  A coluna de dono já existe.
- **Aprovar modelos de mensagem** na API oficial do WhatsApp, para o bot iniciar conversa com quem não escreve há
  24 horas. O bot já sabe usá-los; criar e aprovar é na conta da Meta. Até lá, os avisos entre amigos esperam a
  pessoa escrever.
- **Criar conta sem WhatsApp.** Precisa de e-mail ou SMS, ou seja, de um provedor contratado.

## Fase 3: aplicativo

Feito:

- Um código só (React Native, Expo, TypeScript) para Android, iPhone e navegador, em `mobile/`, sem
  banco de dados próprio e sem regra de dinheiro: tudo vem da API v1.
- Entrada pelo código confirmado no WhatsApp, Início (casos para conferir com desfazer, livre até o
  pagamento, previsão com a natureza de cada número, categorias, parcelas, recorrentes, metas),
  Gastos por mês com planilha, Conversa e Conta (aparelhos, atividade, plano, tema).
- A Conversa mostra a conversa recente guardada pelo servidor (o que foi dito no WhatsApp e no
  aplicativo) e a busca de novo quando a pessoa volta para o aplicativo.
- Demonstração com dados inventados e avisados em toda tela, sem falar com o servidor.
- 110 testes automáticos, que rodam no GitHub a cada envio.
- Configuração de builds (`eas.json`) validada, e projetos nativos gerados sem erro.

Conferido só localmente:

- Ensaio no navegador com o servidor de verdade: 45 verificações, incluindo um gasto anotado no
  WhatsApp aparecer no aplicativo e uma categoria escolhida no aplicativo valer no WhatsApp.
- Ensaio da conversa entre os canais: 21 verificações, com um modelo de IA de mentira, local (nenhum
  modelo de verdade foi chamado).

Não feito:

- **Teste em celular ou emulador.** Nenhum. É a primeira coisa a fazer.
- **Build e publicação.** Nenhuma build foi gerada. Faltam ícone, tela de abertura e os
  identificadores do aplicativo.
- **Telas de cartões, bancos, metas (edição), simulador, investimentos, agentes, finanças
  compartilhadas, memória e assinatura.** Cada uma precisa antes de uma rota na API. Hoje esses
  recursos funcionam pela conversa. A lista completa está em [`aplicativo.md`](aplicativo.md).
- **Áudio, foto, documento, histórico completo e resposta aos poucos na conversa.**
- **Notificações no celular.**
- **Conversa em tempo real na tela.** O servidor já avisa na hora o que mudou e identifica cada mensagem
  (`GET /sync`, `GET /chat/messages?after=`). Falta a tela usar: hoje ela só busca a conversa ao abrir e ao voltar.

## Fase 7: leitura por outros programas

Feito:

- **Chaves de acesso.** A pessoa cria no aplicativo, escolhe o que a chave lê (resumo, gastos) e por
  quanto tempo vale. O segredo aparece uma vez; o banco guarda só o resumo dele. Até cinco por conta.
  Dá para ver e revogar pelo aplicativo e pelo WhatsApp.
- **API de leitura** (`/api/public/v1`): quem é, resumo do mês e gastos por mês.
- **Servidor MCP** (`/mcp`): as mesmas três leituras como ferramentas para assistentes de IA.
- **Só leitura, por construção**: não existe rota nem ferramenta que grave.
- **Isolamento**: a conta vem da chave; em meta feita em conjunto sai só a parte de quem criou a chave.
- **Limites, registro e fim de vida**: 60 pedidos por minuto por chave, uso registrado na atividade da
  conta, e a chave morre com a revogação, o vencimento, a saída do WhatsApp ou o apagamento da conta.
- 42 testes automáticos no servidor e 16 no aplicativo.

Conferido só localmente:

- O cliente oficial do protocolo MCP conectando no servidor de verdade: 45 verificações.
- Criar, usar e revogar uma chave pela tela Conta, no navegador: 19 verificações.

Não feito:

- **Teste com um assistente de IA de verdade.** Nenhum. Só o cliente oficial do protocolo.
- **Login por OAuth.** Assistentes que só conectam assim não funcionam com esta versão.
- **Ligado em produção.** Vem desligado (`FEATURE_PUBLIC_API`).
- **Diferença por plano.** Com a opção ligada, toda conta pode criar chave.
- **Escrita.** De propósito. Ver o motivo em [`arquitetura.md`](arquitetura.md).
- **Escopo por carteira.** Não existe carteira compartilhada como entidade.
- **Contador de leituras na tela do operador.**

## Testes de aceitação do pedido

Cada cenário pedido, e onde ele é conferido. "Automático" quer dizer que há teste em `test/`, que roda
no GitHub a cada envio. Todos usam provedores de mentira (IA, banco, WhatsApp): nenhum fala com um
serviço de verdade.

| Cenário | Situação | Onde |
|---|---|---|
| Gasto anotado no WhatsApp aparece no aplicativo | Automático | `api-v1.test.js`; ensaio no navegador |
| Categoria corrigida no aplicativo vale no WhatsApp | Automático | `api-v1.test.js`, `panel.test.js`; ensaio no navegador |
| Continuar uma conversa entre os canais | Automático, **com limites** | O assistente relê no WhatsApp o que foi dito no aplicativo, e o aplicativo mostra o que foi dito no WhatsApp (`chat-history.test.js`, `api-v1.test.js`; testes da tela em `mobile/__tests__/`; ensaio no navegador com 21 verificações, usando um modelo de IA de mentira). Limites: só a conversa recente guardada (24 mensagens, 30 dias), só para quem aceitou a IA e tem a memória ligada |
| O que acontece em um canal chega na hora à tela aberta no outro | Automático, **no servidor** | `live-sync.test.js`, `changes.test.js`: gasto, amizade, cobrança recusada, meta, conversa, dois aparelhos, reinício do servidor. Falta a tela do aplicativo usar |
| A mesma mensagem duas vezes não duplica | Automático | `idempotency.test.js`, `everyday-conversation.test.js`, `api-v1.test.js`, `agent-conversation.test.js` |
| Webhook bancário repetido não duplica | Automático, **para um provedor que ainda não lê dados** | `bank-webhook.test.js` (Banco MCP, parcial). Na Pluggy não há webhook: conferir de novo não duplica (`bank-sync.test.js`) |
| Ninguém acessa a conexão bancária de outra pessoa | Automático | `bank-link.test.js`, `bank-providers.test.js` |
| Compra anotada à mão é ligada à compra importada | Automático | `bank-engine.test.js`, `statement-ofx.test.js` |
| Pagamento de fatura não conta duas vezes | Automático | `bank-engine.test.js`, `bank-sync.test.js` |
| Simulações com contas exatas | Automático | `purchase-simulation.test.js`, `investment-guide.test.js`, `savings-simulation-command.test.js` |
| Sem o dado, nenhum número inventado | Automático | `agent-conversation.test.js`, `forecast-view.test.js`, `public-api.test.js` |
| Queda do provedor de IA | Automático | `ai-providers.test.js` (passa para o próximo modelo), `agent-conversation.test.js` (sem nenhum, os comandos seguem) |
| Limites de uso e de plano | Automático | `plans.test.js` |
| Revogar o acesso ao banco | Automático | `bank-link.test.js`, `bank-providers.test.js` |
| Apagar memórias | Automático | `agent-memory.test.js`, `activity-log.test.js` |
| Importar documentos com repetição e com erros | **Parcial** | Extrato e fatura em CSV e OFX (`statement-csv.test.js`, `statement-ofx.test.js`). Excel e PDF não são lidos: o bot diz o que mandar no lugar |
| Documento ou texto malicioso | Automático, no que existe | `statement-csv.test.js`, `statement-ofx.test.js`, `agent-conversation.test.js`, `investment-research.test.js`, `public-api.test.js` |
| Recuperar depois de uma falha | Automático, **com uma brecha conhecida** | `failure-recovery.test.js`: o banco de dados cai antes, durante e depois de cada gravação de um gasto, no meio de uma confirmação e junto com o WhatsApp; a pessoa é avisada, nunca ouve que algo foi anotado sem ter sido, e no fim há um registro só. `idempotency.test.js` cobre a peça por trás disso. Reinício do servidor: `agent-memory.test.js`, `bank-webhook.test.js`, `corrections.test.js`. Banco conectado fora do ar: `card-bills.test.js`. Ensaio com o servidor e o PostgreSQL de verdade, desligando o banco no meio da conversa: 17 de 17 conferências. A brecha e o que não tem reenvio estão em [`arquitetura.md`](arquitetura.md#quando-algo-cai-no-meio) |
| Conta dividida entre três, com aceite, recusa, pagamento em partes, aviso repetido e reinício | Automático | `api-splits.test.js`, `api-backends.test.js` (em PostgreSQL), `charge-lifecycle.test.js`, `api-sync.test.js` |
| Um amigo não vê a vida financeira do outro | Automático | `api-friends.test.js`, `social.test.js` |
| Preservar o que já funcionava | Automático | O conjunto inteiro: 1815 testes do servidor e 110 do aplicativo |
| Qualidade da conversa | Automático com modelo de mentira; **nunca medido com modelo de verdade** | `eval-ia.test.js` e `npm run eval:ia` (96 conversas fictícias). Ver [`avaliacao-conversa.md`](avaliacao-conversa.md) |

## O que depende de você

Nada disso foi feito, e nada disso será feito sem a sua autorização.

| O quê | Por quê | Custo |
|---|---|---|
| **Autorizar a publicação** das branches novas na `main` e na branch que o Railway publica | A evolução em andamento só existe nas branches de trabalho. A entrada do painel pelo PIN está na `main`, mas não na branch que o Railway publica | Nenhum |
| **Cópia de segurança do banco** antes de publicar | É o caminho de volta se algo der errado | Depende do plano do Railway |
| **Rodar as migrações em produção** (`npm run db:migrate -- --aplicar`) | Cria as tabelas do formato novo. Não apaga nem altera o que existe | Nenhum |
| **Decidir quando trocar o formato do banco** (`npm run db:layout -- dividir --aplicar`) | Opcional. O bot funciona nos dois formatos. Tem volta (`juntar`) | Nenhum |
| **Ligar a API do aplicativo** (`FEATURE_APP_API=true`) e liberar o endereço do painel (`API_ALLOWED_ORIGINS`) | O aplicativo e o painel dependem dela, e ela está desligada em produção. Sem isso só a demonstração funciona | Nenhum |
| **Testar o aplicativo em um celular** | Ele nunca rodou em um. Passo a passo em [`aplicativo.md`](aplicativo.md) | Nenhum |
| **Ícone, tela de abertura e identificadores do aplicativo** | Os identificadores não podem ser trocados depois de publicar, por isso ficaram em branco | Nenhum |
| **Onde hospedar o site** e qual será o endereço | O site é uma pasta de arquivos prontos. O endereço entra em `API_ALLOWED_ORIGINS` | Existem opções gratuitas. Não cotado |
| **Conta no Expo** para gerar builds, e **contas de desenvolvedor** no Google e na Apple para publicar | Sem elas não há como instalar fora do modo de desenvolvimento nem publicar | Expo: há plano gratuito com limite. Lojas: taxa única no Google e anuidade na Apple. Valores não conferidos |
| **Chave de um provedor de IA e rodar a avaliação** | Única forma de saber a qualidade e o custo reais da conversa | De centavos a alguns reais por rodada, conforme o modelo (estimativa). O relatório da avaliação mostra o custo exato: [`avaliacao-conversa.md`](avaliacao-conversa.md) |
| **Conta na Meta, número e variáveis da API oficial** | Tirar o risco de bloqueio do número conectado por QR code | A Meta cobra por conversa. Preço atual não conferido |
| **Liberar na rede desta sessão de trabalho** os sites `developers.facebook.com`, `banco.mcp.ai`, `mcp.ai` e `api.mcp.ai` | Para conferir os formatos direto na documentação oficial, em vez de por resumos de busca. Sem isso o Banco MCP não passa de parcial | Nenhum |
| **Decidir os planos e contratar um meio de pagamento** | Os planos existem como hipótese e não cobram ninguém. A conta de cada plano está em [`planos.md`](planos.md): o Premium a R$ 39,90 com banco incluído fica apertado | Taxa do meio de pagamento, não cotada |
| **Definir `ADMIN_TOKEN`** (32 caracteres ou mais) | Liga a tela do operador em `/admin` | Nenhum |
| **Decidir se a leitura por outros programas é ligada** (`FEATURE_PUBLIC_API=true`), e para quais planos | Ela abre uma porta nova de leitura dos dados, e ainda não foi testada com um assistente de verdade. Recomendo testar com a sua própria conta antes de liberar | Nenhum para o servidor. O assistente que a pessoa ligar é pago por ela |
| **Confirmar com o Banco MCP, por escrito, se o plano permite uso comercial** com várias pessoas, e o preço atual | Um plano pessoal não deve dar acesso bancário a clientes | Referência informada: R$ 199,90 por mês para dez conexões, R$ 9,90 por conexão extra (não conferido) |

## Pendências menores (da auditoria)

- Cartão fecha um mês atrasado depois de "minha fatura fechou hoje".
- Relatório `balanço`.
- A reescrita antiga com IA (`rewriteWithAi`) pode deixar conteúdo de fora; só é usada com o agente
  desligado.
- Desfazer a escolha de categoria no aplicativo ou no painel devolve os gastos que a escolha mudou,
  mas uma compra anotada entre a escolha e o desfazer continua na categoria nova.
- Resposta que o provedor de WhatsApp não enviou não é reenviada: o que foi anotado continua anotado,
  mas a confirmação se perde. Os avisos entre amigos já têm uma fila que tenta de novo; as respostas, não.
- Anotar exatamente uma vez tem uma brecha de três coincidências (o gasto entra, a gravação de
  "terminou" falha, o servidor reinicia e o provedor entrega a mesma mensagem minutos depois).
  Fecha-se gravando o gasto e a conclusão na mesma operação. [`arquitetura.md`](arquitetura.md#quando-algo-cai-no-meio)
- Com o banco de dados fora, a API do aplicativo responde `500`; `503` diria melhor que é passageiro.
- Dez falhas moderadas de dependências na cadeia do `firebase-admin`.
- No aplicativo, 20 avisos moderados nas ferramentas de montagem do Expo e 4 altos nas de teste.
  Nenhum vai para o celular. [`aplicativo.md`](aplicativo.md)

## Custos

Nenhuma mudança feita até aqui gera gasto novo. Estimativas, não medições:

| Item | Estimativa |
|---|---|
| IA por resposta | R$ 0,005 (modelo pequeno) a R$ 0,18 (modelo grande). Teto padrão: R$ 6 por pessoa e R$ 60 no total por mês |
| Banco de dados e servidor | O que já é pago ao Railway. O formato novo não muda o tamanho de forma relevante |
| API oficial do WhatsApp | Cobrada pela Meta por conversa. Não conferido |
| Aplicativo | Não cria gasto: a conversa usa a mesma IA e os mesmos tetos do WhatsApp |
| Aplicativo nas lojas | Taxas das lojas da Apple e do Google. Não contratado |
| Leitura por outros programas | Não cria gasto: só consultas ao banco que já existe, limitadas a 60 por minuto por chave. Nenhuma chamada de IA do nosso lado |
