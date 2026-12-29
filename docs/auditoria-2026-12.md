# Auditoria do SalvaMoney — dezembro de 2026

Retrato do projeto antes da refatoração conversacional. Este arquivo não muda: o que foi feito depois está em
[`arquitetura.md`](arquitetura.md) e [`roadmap.md`](roadmap.md).

## Estado inicial

| Item | Valor |
|---|---|
| Versão auditada | `adc6aa6`, branch `claude/bold-allen-5yv8h5` |
| Testes | 1.121 no total: 1.116 passam, 0 falham, 5 pulados |
| Testes pulados | Os 5 são do PostgreSQL (`test/postgres-db.test.js`, `test/migrate-postgres.test.js`): só rodam com um banco de teste configurado |
| Código | 48 mil linhas de JavaScript fora dos testes; 129 arquivos em `src/bot`; 90 arquivos de teste |
| Execução | Node 20+, CommonJS, Express 4, sem framework de testes externo (`node --test`) |

## Mapa do que existe

```
WhatsApp (Evolution API) ──► POST /webhook ──► webhook-parser ──► bot-service.processarMensagem
                                                                      │
              ┌───────────────────────────────────────────────────────┤
              │ sem conta: boas-vindas e cadastro (determinístico)     │
              │ com conta: fila de ~40 serviços, cada um lê o texto    │
              │   com expressões regulares e responde com texto pronto │
              │ no fim da fila: IA classifica a intenção em JSON       │
              └───────────────────────────────────────────────────────┘
                                   │
            firebaseOps (get/set/update/transaction por caminho)
                     │                               │
           Firebase Realtime Database        PostgreSQL (uma linha JSONB)
```

- **Entrada e saída:** só WhatsApp pela Evolution API (`src/providers/whatsapp.js` envia texto; `src/webhook-parser.js` lê texto, áudio, imagem e contato).
- **Conta:** o número do WhatsApp é a conta; o código de 6 dígitos (`tag`) é o identificador interno. Dados em `grupos/SALVAMONEY/usuarios/{tag}`.
- **Domínio financeiro (determinístico, bem testado):** gastos, receitas, parcelas, cartões e faturas, contas fixas e anuais, metas (individuais e compartilhadas), saldo livre ("quanto posso gastar?"), simulação de compra, assinaturas, alertas, relatório semanal, divisão de contas, cobranças entre amigos, conciliação bancária.
- **Banco (Pluggy):** `src/bank/*` normaliza contas, movimentações e faturas; classifica transferências próprias, pagamento de fatura e estorno; concilia com o que foi anotado à mão (`match.js`); importa com prévia, confirmação e desfazer.
- **IA:** `src/ai/ai-gateway.js` (texto, sem ferramentas), `src/ai/cost-tracker.js` (teto mensal global em reais, bloqueia sem tarifa configurada), `src/ai/circuit-breaker.js`, `src/ai/privacy.js` (tira nome, telefone, e-mail, tag, apelidos e descrições antes de enviar).
- **Web:** `/painel` (link secreto por pessoa, válido por 2 horas) e `/dashboard` + `/api/dashboard` (antigo, protegido por um token único).

## O que está completo e deve ser preservado

1. Motor financeiro determinístico com 1.100+ testes: é ele que calcula, valida e grava.
2. Idempotência por mensagem (`src/services/idempotency-store.js`): o mesmo webhook não lança duas vezes.
3. Prévia e confirmação (`SIM`/`CANCELAR`) para o que grava em nome de outra pessoa ou muda vários registros.
4. Controle de custo com reserva atômica antes de cada chamada e falha fechada sem tarifa.
5. Camada de privacidade antes de qualquer envio externo e consentimento versionado da IA.
6. Conciliação bancária: transferência entre contas próprias, pagamento de fatura, estorno, parcelado e importação repetida.
7. Divisão de contas e cobranças com estados, pagamento parcial, contestação e lembretes.

## O que confirma os apontamentos do documento de missão

| Apontamento | Situação no código |
|---|---|
| Conversa robótica | **Confirmado.** As respostas são textos fixos. A IA só entra no fim da fila, classifica a intenção em JSON (`conversation-service.js`) e devolve o texto pronto do comando correspondente. Só perguntas abertas recebem texto escrito pelo modelo, limitado a 6 linhas. |
| O problema é só a Groq? | **Não.** O modelo padrão é pequeno (`qwen/qwen3.8-27b`), mas o que limita é a arquitetura: prazo total de 3 s, 400 tokens de saída, 6 mensagens de contexto com 400 caracteres cada, e as respostas da IA guardadas no contexto só como `{"intent": ...}`. Trocar de fornecedor sem mudar isso não mudaria o resultado. |
| Contexto só em memória | **Confirmado.** `src/ai/conversation-context.js` guarda as mensagens em um `Map` do processo: some a cada reinício e não é compartilhado entre canais. |
| Sem chamada de ferramentas | **Confirmado.** Existe uma tabela de intenções → comandos (`src/bot/ai-actions.js`), que é um bom ponto de partida, mas o modelo não chama ferramentas nem vê o resultado delas. |
| Abstração de provedores | **Parcial.** Groq, DeepSeek e Ollama estão escritos direto no gateway, cada um com cliente próprio. Não há Gemini, OpenAI nem Anthropic, e a escolha de modelo por tarefa não existe. |
| PostgreSQL em JSONB central | **Confirmado, e é o maior risco de escala.** `src/postgres-db.js` guarda o banco inteiro em **uma linha** (`salvamoney_rtdb`, `id = 1`). Toda gravação trava essa linha e regrava o documento completo. Não há chaves estrangeiras, índices, isolamento por usuário nem RLS. |
| WhatsApp oficial | **Não existe.** Só Evolution, sem abstração de provedor de mensagens e sem envio de mídia. |
| Aplicativo | **Não existe.** Há um painel web de leitura com poucas ações. Não há API para aplicativo nem autenticação fora do link do WhatsApp. |
| Banco MCP | **Não existe.** Só Pluggy, chamado direto. O formato normalizado de `pluggy-client.js` serve de base para uma interface comum. |

## Duplicações

1. **Três sistemas de "jeito de falar"**: `personality-service.js` (personalidades com aberturas e fechamentos fixos), `voice.js` (tons leve/neutro/formal com frases por tom) e `personalization-service.js` (nome, nível e foco). Nenhum deles deixa o modelo escrever.
2. **Dois classificadores de intenção por IA**: `intent-router-service.js` (caminho antigo da Groq) e `conversation-service.js`.
3. **Dois caminhos de chamada de IA**: `ai-provider-router.js` (Groq legado, com resposta determinística de reserva) e `ai-gateway.js`.
4. **Dois painéis web**: `/dashboard` (antigo, token único) e `/painel` (novo, link por pessoa).
5. **Dois fluxos de cobrança**: `charge-service.js` (antigo, por código) e `obligation-service.js` (novo, com estados). O antigo já repassa ao novo quando a cobrança tem estado.

## Problemas, do mais grave ao menos grave

1. **Armazenamento não serve para vários clientes.** No Postgres, uma linha para tudo; no Firebase, sem regras por usuário (o servidor usa credencial de administrador). Uma gravação de qualquer pessoa reescreve o banco de todas.
2. **`/api/dashboard` dá acesso aos dados de qualquer telefone com um único token.** Em produção o token é obrigatório, mas ele é um segredo compartilhado, não uma autorização por pessoa.
3. **A fila de serviços por expressão regular é frágil para linguagem livre.** `src/bot-service.js` tem 1.700 linhas e a ordem dos serviços decide o significado da frase. Cada jeito novo de falar vira mais uma expressão regular.
4. **Sem identidade fora do WhatsApp.** Não há usuário global, sessão revogável de aplicativo nem prova de posse de um segundo canal.
5. **Memória da conversa volátil** e sem controle da pessoa (ver, corrigir, apagar).
6. **Custo de IA só tem teto global.** Uma pessoa pode consumir o orçamento de todas; não há limite por pessoa nem por plano.
7. **Envio de WhatsApp acoplado à Evolution**, que não é a API oficial: risco de bloqueio do número em uso comercial.
8. **Sem auditoria de operações sensíveis** além dos logs do processo.

## Integrações

| Integração | Estado |
|---|---|
| Groq | Texto (`qwen/qwen3.8-27b` e reserva `openai/gpt-oss-20b`), áudio (Whisper) e imagem. Funcional, com custo medido. |
| DeepSeek | Cliente pronto, usado quando `AI_TEXT_PROVIDER=deepseek`. |
| Ollama | Cliente pronto; quando configurado, vira o único provedor de texto. |
| Pluggy | Conexão pelo link do WhatsApp, leitura de contas, movimentações e faturas, conciliação e desligamento. Sem webhooks. |
| Evolution API | Recebe por `/webhook` com token; envia só texto. |
| Brave Search | Pesquisa de investimentos com política de fontes. |

## Cobranças entre amigos: o que ficou pendente da etapa anterior

- Fatura que fecha um mês depois de "minha fatura fechou hoje".
- Apagar o gasto de uma divisão com cobrança ainda aberta.
- Relatório `balanço` com linhas zeradas e rótulos pouco claros.
- Leitura de frases: `cobrar 100 do Carlos por 4`, número de telefone depois de "pix" e código de 6 dígitos depois de um apelido.
