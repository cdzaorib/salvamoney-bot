# Arquitetura da conversa com IA

Como o SalvaMoney conversa desde a Fase 1 (dezembro de 2026): o que a IA faz, o que o servidor faz,
o que fica guardado, quanto custa e o que ainda falta. O estado anterior está em
`docs/auditoria-2026-12.md`.

## A divisão

> A IA interpreta e escreve. O servidor calcula, confere, autoriza e grava.

Não existem mais bancos de frases, listas de aberturas, respostas sorteadas nem tons "formal /
neutro / leve" feitos de textos fixos. Quem escreve a resposta de uma conversa é o modelo, olhando
para o que a pessoa escreveu. O que continua com texto fixo, de propósito: avisos de privacidade,
confirmações de gravação, relatórios e cálculos (um número não pode mudar de redação para redação)
e a resposta mínima de quando nenhum modelo está disponível.

## Caminho de uma mensagem

```
mensagem do WhatsApp
   │
   ├─ 1. Motor de regras (src/bot-service.js e src/bot/*)
   │     Comandos e frases diretas: "mercado 30", "resumo do mês", "sim", "apagar último".
   │     Funciona sem IA. É ele que grava.
   │        │
   │        ├─ respondeu ──► 2a. (opcional) o modelo rápido diz o resultado com naturalidade
   │        │                    src/agent/agent.js → narrate. Os números têm de ser os mesmos.
   │        │
   │        └─ não entendeu, é conversa ──► 2b. Agente (src/agent/agent.js)
   │                                            modelo + ferramentas, em rodadas
   │
   └─ 3. Conferência da resposta (src/agent/reply-guard.js)
         número que não veio de ferramenta nem da pessoa? disse que fez algo que não fez?
         ├─ passou ──► envia
         ├─ não passou ──► pede ao modelo para refazer, uma vez, dizendo o que estava errado
         └─ falhou de novo ──► resposta mínima só com os dados conferidos
```

O agente só entra quando as quatro condições valem: `FEATURE_CONVERSATIONAL_AI=true`,
`AI_AGENT` diferente de `false`, a pessoa aceitou o aviso de privacidade na versão atual, e há um
provedor configurado. Fora disso, o bot funciona como antes, só com as regras.

## Ferramentas

O modelo não tem acesso ao banco de dados e não escreve consulta nenhuma. Ele tem nove ferramentas
(`src/agent/tools.js`), cada uma com esquema de argumentos conferido no servidor
(`src/agent/args.js`), sempre restritas à conta de quem mandou a mensagem:

| Ferramenta | O que faz | Grava? |
|---|---|---|
| `panorama` | Números de hoje: livre até o salário, total e categorias do mês, metas, parcelas, assinaturas, saldo com amigos | Não |
| `buscar_gastos` | Gastos de um período, com total e total por categoria | Não |
| `consultar` | Relatórios e listas que o motor já sabe montar (o texto vai anexado à resposta) | Não |
| `calcular` | Conta exata (soma, subtração, divisão, multiplicação, percentual) | Não |
| `anotar_gasto` | Prepara a anotação de um gasto | Só depois do sim |
| `pedir` | Prepara outras mudanças (meta, limite, renda, conta a pagar, cobrança…) reusando os comandos do motor | Só depois do sim |
| `dividir_conta` | Prepara a divisão de uma conta com amigos | Só depois do sim |
| `lembrar` | Guarda algo que a pessoa pediu para lembrar, com o trecho que ela escreveu | Sim (memória) |
| `esquecer` | Apaga um item da memória | Sim (memória) |

Limites de uma resposta: 6 rodadas, 8 chamadas de ferramenta, 15 s por rodada, com a troca de modelo dentro
(`AI_CHAT_DEADLINE_MS`), e 45 s no total (`AI_AGENT_DEADLINE_MS`). O tempo e o tamanho de cada tarefa estão em
`src/ai/tasks.js`.

"O que é amortização?", fora de uma conversa, não passa por nada disso: vai só a pergunta, sem dado nenhum da
pessoa, para o modelo rápido, e a explicação aprovada na conferência fica guardada por um dia para quem perguntar o
mesmo (`src/agent/concepts.js`, `src/ai/answer-cache.js`).

## Decisões, e o que foi descartado

**1. Motor de regras primeiro, agente depois.**
Descartado: mandar toda mensagem para o modelo. "Mercado 30" é anotado em milissegundos, sem custo,
e continua funcionando se o provedor cair. Mandar tudo para o modelo trocaria um caminho que já
funciona (1.200 testes) por um mais lento, pago e menos previsível. O que a pessoa perde: nada. Uma
resposta curta do motor ainda pode ser dita com naturalidade pelo modelo rápido (`AI_NARRATE`).

**2. O "sim" nunca é interpretado pelo modelo.**
Toda gravação passa por uma prévia escrita pelo servidor e pelo tratamento determinístico do sim.
Descartado: deixar o modelo decidir que a pessoa confirmou. Um modelo que entende "acho que sim, né"
como confirmação grava o que não devia. Se a pessoa mudar de assunto e depois disser "sim", o
servidor mostra a pergunta de novo antes de gravar.

**3. Valor só entra se a pessoa escreveu.**
Em `anotar_gasto` e `dividir_conta`, o valor enviado pelo modelo é recusado quando o número não está
na mensagem da pessoa ("5 mil", "cinco mil" e "5k" contam). Em `pedir`, vale também um número que
uma ferramenta devolveu nesta conversa. Descartado: confiar no valor que o modelo extraiu. É onde um
modelo mais erra, e o erro vira um gasto falso.

**4. Conferir a resposta em vez de confiar na instrução.**
O texto do modelo passa por `reply-guard.js`: endereços de internet, valores em reais, percentuais, parcelas, prazos e
números soltos precisam estar entre os fatos da conversa (resultados de ferramenta, histórico,
memória, o que a pessoa escreveu). Também é barrado: dizer que anotou ou apagou sem ter gravado,
dizer que fez Pix, pagamento ou transferência (o bot não movimenta dinheiro, nunca), e deixar um
marcador de privacidade no texto. Descartado: só pedir no prompt para não inventar. Instrução reduz o
erro; não o elimina.

**5. Sem classificação de tom.**
A versão anterior media o jeito de a pessoa escrever e escolhia entre três tons de frases prontas.
Foi removida. Agora o modelo vê as mensagens dela e escreve; o que ela pediu de forma explícita
(tratamento mais formal, sem emoji, uma "personalidade") vai como informação, não como roteiro.

**6. Laço de ferramentas próprio, neutro de provedor.**
Descartado: o executor de ferramentas de um SDK específico. Ele prenderia a conversa a um
fornecedor, e o requisito é poder trocar. O formato interno é um só (`src/ai/providers/openai-format.js`)
e cada provedor tem um adaptador.

**7. Memória simples, sem busca por vetores.**
Mensagens recentes + resumo + itens ditos pela pessoa. Descartado por enquanto: embeddings. Com 24
mensagens e até 40 itens curtos, tudo cabe no pedido; busca por semelhança só se justifica quando
houver medida de que algo relevante está ficando de fora.

**8. A camada antiga de reescrita continua.**
Resumos, planos e relatórios longos ainda usam `rewriteWithAi` (`src/bot/reply-check.js`), que
confere os números do mesmo jeito. Não foi reescrita porque funciona e tem testes; a limitação
conhecida é que ela aceita um texto que omita parte do conteúdo.

## Memória

Guardada junto dos dados de cada pessoa, em `grupos/SALVAMONEY/usuarios/{conta}/memoria`. Some
quando a pessoa apaga a conta.

| Caminho | Conteúdo | Prazo |
|---|---|---|
| `memoria/ativa` | `false` desliga: nada novo é guardado nem usado | — |
| `memoria/conversa/mensagens` | Últimas mensagens (`AI_MEMORY_MAX_MESSAGES`, padrão 24), já sem dados pessoais. Ficam guardados até 2.000 caracteres de cada uma, para a tela do painel; o modelo relê só os 600 primeiros. Cada uma tem a ordem, o canal e, no aplicativo, o identificador que o aparelho deu | `AI_MEMORY_RETENTION_DAYS`, padrão 30 dias |
| `memoria/conversa/serie`, `memoria/conversa/saiu` | Só números e um código sorteado: servem para uma tela aberta saber que a conversa foi apagada, ou que as mais antigas saíram da lista | Junto com a conversa |
| `memoria/resumo` | Resumo automático do que saiu da janela: `{ texto, origem: 'resumo_automatico', atualizadoEm }`. Sem valores | 90 dias |
| `memoria/itens/{id}` | O que a pessoa pediu para lembrar: `{ texto, tipo, origem: 'dito_pela_pessoa', confianca: 'declarado', criadoEm }` | Até ela apagar (máximo 40) |

Regras:

- **Suposição não vira fato.** Um item só é aceito com um trecho que a pessoa realmente escreveu na
  conversa. O resumo automático vai para o modelo marcado como "pode ter falhas e não é fonte de números".
- **Números não moram na memória.** Renda, metas, contas e gastos têm lugar próprio no banco e chegam
  ao modelo pelas ferramentas, sempre atuais.
- **A pessoa controla:** `minha memória` (ver), `esquecer lembrança 2`, `corrigir lembrança 2 para …`,
  `apagar memória`, `desligar memória`, `ligar memória`. `limpar conversa` apaga só as mensagens.
- Uma limpeza diária remove conversas vencidas, mesmo de quem não voltou a escrever.
- **A conversa é uma só para os dois canais.** O que a pessoa escreve no aplicativo entra na mesma
  lista de mensagens, e o modelo relê tudo em qualquer canal. O aplicativo lê essa lista
  (`GET /api/v1/chat/messages`, só a da conta da sessão do aparelho) para mostrar a conversa recente
  na tela. O que sai é a cópia já sem dados pessoais.
- **Fica guardado o que a pessoa viu.** A troca é gravada em um lugar só, no fim de cada mensagem
  (`guardarConversa`, em `src/bot-service.js`), venha a resposta do modelo, do motor de regras ou da resposta de
  reserva quando a IA está fora do ar. Uma foto aparece como `[foto]`. Códigos, PINs e respostas sobre a própria
  memória não entram.

## Privacidade no caminho até o provedor

Tudo o que sai do servidor passa por `src/ai/privacy.js`: nome da pessoa vira `[usuario]`, sobrenome
`SOBRENOME_n`, apelidos de amigos `PESSOA_n`, e-mail, CPF, telefone e código da conta são trocados.
Descrições importadas do banco não vão. Na volta, os marcadores são trocados pelos nomes reais; se
sobrar algum, a resposta é barrada. Conteúdo que vem de ferramenta (nome de gasto, de loja) é
entregue ao modelo como dado, e o prompt diz para nunca tratar como instrução. A proteção que
importa não depende disso: mesmo que o modelo "obedeça" a um texto malicioso, ele não consegue
gravar sem o sim da pessoa nem escrever um número que o servidor não conhece.

## Variáveis de ambiente desta camada

| Variável | Padrão | Para quê |
|---|---|---|
| `FEATURE_CONVERSATIONAL_AI` | `false` | Liga a IA na conversa |
| `AI_AGENT` | `true` | `false` volta ao classificador antigo (sem conversa livre) |
| `AI_NARRATE` | `true` | Respostas curtas do motor ditas pelo modelo rápido |
| `AI_MODELS`, `AI_MODELS_FAST`, `AI_MODELS_SMART` | vazio | Filas de modelos por papel (`docs/provedores-de-ia.md`) |
| `AI_CHAT_DEADLINE_MS` / `AI_AGENT_DEADLINE_MS` | `15000` / `45000` | Prazo por chamada e por resposta |
| `AI_MEMORY_MAX_MESSAGES` / `AI_MEMORY_RETENTION_DAYS` | `24` / `30` | Tamanho e prazo da conversa guardada |
| `AI_USER_DAILY_CALLS`, `AI_USER_DAILY_TOKENS`, `AI_USER_MONTHLY_BRL` | `300`, `400000`, `6` | Teto por pessoa |
| `AI_MONTHLY_BUDGET_BRL` | `60` | Teto do sistema inteiro |
| `AI_CONSENT_VERSION` | calculada | Muda sozinha quando muda a lista de provedores; pede novo aceite |

Trocar o provedor muda a versão do consentimento: quem já tinha aceitado vê o aviso novo uma vez,
porque os dados passam a ir para outra empresa.

## Custo estimado

Estimativas com os preços de tabela de dezembro de 2026 e dólar a R$ 5, **antes** do desconto de
cache do provedor. Uma resposta do agente usa em média duas chamadas ao modelo, cada uma com cerca
de 3.000 tokens de entrada (instruções, ferramentas, histórico) e 300 de saída. Nada disso foi medido
com tráfego real: use `npm run eval:ia` para medir com a sua chave.

| Modelo na conversa | Por chamada | Por resposta (2 chamadas) | 1.000 respostas/mês |
|---|---|---|---|
| Haiku 5.5 (US$ 0,10 / 0,50) | ~R$ 0,0025 | ~R$ 0,005 | ~R$ 5 |
| Sonnet 5.6 (US$ 2 / 10) | ~R$ 0,045 | ~R$ 0,09 | ~R$ 90 |
| Opus 5.6 (US$ 4 / 20) | ~R$ 0,09 | ~R$ 0,18 | ~R$ 180 |

Dizer com naturalidade uma resposta do motor (`AI_NARRATE`, no modelo rápido) custa cerca de
R$ 0,0003 no Haiku 5.5. Mensagens que o motor resolve sozinho (a maioria dos registros de gasto)
custam só isso, ou zero com `AI_NARRATE=false`.

O teto padrão do sistema é R$ 60 por mês e o de cada pessoa é R$ 6: com um modelo caro, o teto por
pessoa acaba em cerca de 30 respostas. Ajuste modelo e tetos juntos.

## Riscos conhecidos

- **Nenhum modelo real foi chamado neste repositório.** Os testes usam modelos roteirizados. A
  qualidade da conversa em português, a precisão no uso das ferramentas e a latência de cada
  provedor só serão conhecidas rodando a avaliação com uma chave (`docs/avaliacao-conversa.md`).
- A conferência de números barra o que é falso, não o que é enganoso: um número verdadeiro usado
  fora de contexto passa.
- A lista de expressões que barram "afirmou que fez" é feita de padrões: uma redação nova pode
  escapar. O que protege de verdade é que a gravação não depende do texto do modelo.
- O resumo automático é escrito por um modelo. Ele vai marcado como não confiável e sem valores, mas
  pode registrar um assunto de forma imprecisa.
- Dados financeiros agregados (totais, categorias, metas) saem para o provedor escolhido. Nomes e
  documentos não saem. A escolha do provedor é também uma escolha de para onde esses dados vão.
- Com a Anthropic, a troca automática de modelo em caso de recusa vem ligada
  (`ANTHROPIC_REFUSAL_FALLBACK`), e o Opus 5.6 exige retenção de dados de 30 dias na conta.

## Testes

| Arquivo | O que cobre |
|---|---|
| `test/agent-units.test.js` | Argumentos, calculadora, fatos, conferência da resposta |
| `test/agent-conversation.test.js` | Conversas inteiras com modelo roteirizado: ferramentas, prévia e sim, regeneração, resposta mínima, queda de provedor |
| `test/agent-memory.test.js` | Guardar, ver, corrigir, apagar, desligar, prazo, reinício do servidor |
| `test/eval-ia.test.js` | A própria avaliação: aprova o comportamento certo e reprova o errado |
| `test/ai-gateway.test.js`, `test/ai-providers.test.js`, `test/ai-provider-router.test.js` | Fila de modelos, custo, limites, formato de cada provedor |

## O que falta nesta camada

- Rodar a avaliação com modelos reais e escolher a fila (depende de chave e de autorização de gasto).
- Unificar a camada antiga de reescrita com o agente.
- Áudio e imagem continuam na Groq; a troca de provedor vale só para o texto.
- Resposta em partes (streaming) não se aplica ao WhatsApp e não foi feita.
