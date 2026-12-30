# Provedores de IA

O bot conversa com modelos de vários fornecedores pela mesma porta (`src/ai/ai-gateway.js`). Trocar de
fornecedor é mudar uma variável de ambiente: nenhuma parte do bot sabe qual modelo está respondendo.

A IA só entra quando as regras do servidor não resolvem a mensagem sozinhas. Anotar, corrigir,
consultar, apagar, dividir e cobrar funcionam sem ela.

## Como escolher os modelos

Três filas, uma por papel. Em cada fila os modelos são tentados na ordem; se um falha, estoura o
tempo, recusa ou devolve resposta cortada, o próximo assume.

| Variável | Papel | Para quê |
|---|---|---|
| `AI_MODELS` | `chat` | Conversa com a pessoa e decide quais ferramentas chamar |
| `AI_MODELS_FAST` | `fast` | Tarefas simples: dizer uma resposta curta com naturalidade, explicar um termo, resumir a conversa |
| `AI_MODELS_SMART` | `smart` | Análises mais longas. Vazio: usa `AI_MODELS` |

Com `AI_MODELS_FAST` vazia, as tarefas simples ficam com o modelo mais barato de `AI_MODELS` e com os
que custam até três vezes o preço dele. Um modelo caro não entra nessa fila por falta de opção: se os
baratos falharem, a pessoa recebe o texto que o servidor já tinha pronto. A exceção é a explicação de um
termo, que não tem texto pronto: sem ela, a pergunta segue para a conversa, com o modelo de `AI_MODELS`.
Se nem o mais barato for barato, o servidor avisa no log quando sobe.

Formato de cada entrada: `provedor:modelo@entrada/saida` ou `provedor:modelo@entrada/saida/cache`

- Os preços são em **dólares por milhão de tokens**, com ponto decimal (a vírgula separa os modelos da
  fila).
- O terceiro preço é opcional: é o da entrada que o provedor já tinha guardada (veja
  [O que não é pago duas vezes](#o-que-não-é-pago-duas-vezes)). Sem ele, tudo conta pelo preço cheio, e a
  estimativa erra para cima. Na Anthropic ele é ignorado, porque o desconto já está na conta.
- Modelo sem preço fica **bloqueado** pelo controle de custos. As exceções são os modelos que já
  tinham tarifa configurada (`GROQ_TEXT_MODEL`, `GROQ_FALLBACK_MODEL`, `DEEPSEEK_MODEL`) e o Ollama,
  que roda em servidor próprio.
- Com as três variáveis vazias, vale a fila de sempre: Groq (ou DeepSeek com `AI_TEXT_PROVIDER=deepseek`)
  e depois a reserva da Groq; ou só o Ollama quando `OLLAMA_BASE_URL` está preenchida.

Exemplo com um modelo capaz para a conversa, a Groq de reserva e um modelo barato para as tarefas simples:

```
AI_MODELS=anthropic:claude-opus-5-6@4/20,groq:qwen/qwen3.8-27b
AI_MODELS_FAST=anthropic:claude-haiku-5-5@0.10/0.50
```

Os preços do exemplo são os de tabela da Anthropic em dezembro de 2026. **Confira a página de preços
do fornecedor antes de preencher**: é esse número que o controle de custos usa.

## Qual tarefa usa qual modelo

A decisão fica em um lugar só no código (`src/ai/tasks.js`):

| Tarefa | O que é | Fila | Limite da resposta | Tempo de uma chamada |
|---|---|---|---|---|
| `agent_chat` | Conversar e consultar os dados pelas ferramentas | `chat` | 700 tokens | 12 s (15 s com a troca de modelo) |
| `agent_concept` | Explicar um termo ("o que é amortização?") | `fast` | 300 | 6 s |
| `agent_narrate` | Dizer com naturalidade uma resposta curta do servidor | `fast` | 350 | 6 s |
| `agent_summary` | Resumir a conversa antiga, em segundo plano | `fast` | 400 | 12 s |
| `savings_goal_tip` | Dica curta sobre uma meta | `fast` | 200 | 2,5 s (3 s com a troca) |
| `monthly_summary`, `weekly_financial_report`, `weekly_financial_plan`, `financial_advice` | Reescrever resumos, relatórios e planos que o servidor já calculou | `smart` | 500 | 8 s |
| `intent_router`, `conversation_interpret`, `conversation_reply` | O modo antigo, sem conversa livre | `fast`, `fast`, `chat` | 200, 400, 400 | 2,5 s (3 s com a troca) |
| `quality_eval` | A nota do modelo avaliador em `npm run eval:ia -- --juiz` | `chat` | 400 | 15 s |

Onde a tabela mostra um tempo só, ele vale para a resposta inteira, com a troca de modelo dentro. Um
token tem cerca de quatro letras. Na Anthropic o raciocínio do modelo também conta como resposta, por
isso lá o limite sobe para `ANTHROPIC_MAX_TOKENS`.

Para mudar uma tarefa sem mexer no código:

```
AI_TASK_ROLES=financial_advice:chat
AI_TASK_MAX_TOKENS=agent_chat:900
AI_TASK_TIMEOUT_MS=agent_chat:20000, agent_narrate:4000
```

O que estiver escrito errado é ignorado, com um aviso no log quando o servidor sobe.

Qual tempo vale, nesta ordem: o da tarefa em `AI_TASK_TIMEOUT_MS`; o do provedor
(`GROQ_TEXT_TIMEOUT_MS`, `DEEPSEEK_TIMEOUT_MS`, `ANTHROPIC_TIMEOUT_MS`…); o da tabela. Os tempos de
provedor vêm vazios no `.env.example` porque um valor único serve mal para tarefas tão diferentes.
**Se o seu servidor ainda tem `GROQ_TEXT_TIMEOUT_MS=2500` ou `DEEPSEEK_TIMEOUT_MS=2500`, apague o
valor**: ele corta a conversa com ferramentas no meio. O log também avisa disso.

Três caminhos ficam fora destas filas e usam só a Groq: achar a categoria de um gasto que o servidor
não reconheceu (`GROQ_MODEL`), transcrever áudio (`GROQ_AUDIO_MODEL`) e ler foto (`GROQ_VISION_MODEL`).
A descrição de um gasto não vai para as filas de conversa, e essa regra não muda por configuração.

## O que cada provedor precisa

| Provedor | Variáveis | Observações |
|---|---|---|
| `groq` | `GROQ_API_KEY` | Já usado para áudio e imagem |
| `deepseek` | `DEEPSEEK_API_KEY` | Ver abaixo |
| `gemini` | `GEMINI_API_KEY` | Pelo endereço compatível com OpenAI do Google |
| `openai` | `OPENAI_API_KEY` | Envia `max_completion_tokens`; temperatura só com `OPENAI_SEND_TEMPERATURE=true` |
| `anthropic` | `ANTHROPIC_API_KEY` | Pelo SDK oficial. Ver abaixo |
| `ollama` | `OLLAMA_BASE_URL` | Servidor próprio; não entra no contador de custo por token |
| `compat` | `AI_COMPAT_BASE_URL` (+ `AI_COMPAT_API_KEY`) | Qualquer serviço com a API de "chat completions". Só HTTPS, ou HTTP na rede interna |

Assinatura pessoal de ChatGPT ou do Claude **não** é chave de API. Cada fornecedor cobra a API à parte,
por uso, em uma conta de desenvolvedor.

### DeepSeek

**Conferido em 30/12/2026, com uma ressalva.** O site da documentação não pôde ser aberto do ambiente
em que este código foi escrito. As páginas oficiais foram lidas pelos trechos que uma busca restrita a
esse site devolveu; o código oficial da DeepSeek no GitHub foi lido direto. Antes de ligar em produção,
abra a [página de preços](https://api-docs.deepseek.com/quick_start/pricing/) e confira os números.

Para ligar, com o Flash na conversa:

```
AI_MODELS=deepseek:deepseek-flash@0.30/1.20/0.006
DEEPSEEK_API_KEY=a-chave-da-sua-conta
USD_BRL_RATE=o-dolar-de-hoje
```

Os números são os do horário de pico. O bot não muda de preço pela hora, então assim a estimativa erra
para cima.

| | Flash | Pro |
|---|---|---|
| Nome na API | `deepseek-flash` | `deepseek-v4-pro` |
| Versão que atende | DeepSeek-V4.1-Flash-1214, desde 14/12/2026 | DeepSeek-V4-Pro-0813 (ver a divergência abaixo) |
| Entrada nova, por milhão de tokens | US$ 0,15 (pico: 0,30) | US$ 0,66 (pico: 1,32) |
| Entrada lida do cache | US$ 0,003 (pico: 0,006) | US$ 0,022 (pico: 0,044) |
| Saída | US$ 0,60 (pico: 1,20) | US$ 1,98 (pico: 3,96) |
| Contexto e saída máxima | 1.048.576 e 393.216 tokens | Iguais |
| Chamadas ao mesmo tempo, por conta | 2.500 | 500 |
| Imagem | Aceita | Só texto |

O pico vai das 22h à 1h e das 3h às 7h de Brasília, nos dias úteis de lá, fora os feriados chineses.
Fontes: [preços](https://api-docs.deepseek.com/quick_start/pricing/),
[histórico de mudanças](https://api-docs.deepseek.com/updates/),
[lista de modelos](https://api-docs.deepseek.com/api/list-models/) e
[limites de uso](https://api-docs.deepseek.com/quick_start/rate_limit/). Os dois nomes também estão no
[código de demonstração oficial](https://github.com/deepseek-ai/chat-demo).

O que a documentação diz e o que o bot faz com isso:

| Ponto | Na documentação | No bot |
|---|---|---|
| [Raciocínio](https://api-docs.deepseek.com/guides/thinking_mode/) | Vem ligado e conta no limite da resposta. Com ferramentas, precisa ser devolvido a cada rodada, senão o pedido é recusado | Desligado em toda chamada, para a resposta caber no tempo do WhatsApp |
| [Resposta em JSON](https://api-docs.deepseek.com/guides/json_mode/) | O pedido precisa conter a palavra "json", e a resposta pode vir em branco | Os pedidos têm a palavra; resposta em branco passa para o próximo modelo |
| [Ferramentas](https://api-docs.deepseek.com/guides/tool_calls/) | Mesmo formato da OpenAI | Já era o usado |
| [Motivo de parada](https://api-docs.deepseek.com/api/create-chat-completion/) | Além dos comuns, `insufficient_system_resource` e `aborted`: a geração parou no meio por um problema de lá | A resposta é descartada e o próximo modelo tenta |
| [Cache](https://api-docs.deepseek.com/guides/kv_cache/) | Automático, para pedidos que começam iguais. Dura de horas a dias, sem garantia | O começo do pedido é igual para todo mundo, e a parte lida do cache é contada pelo terceiro preço |
| [Espera na fila](https://api-docs.deepseek.com/quick_start/rate_limit/) | Enquanto o pedido espera, chegam linhas em branco. A conexão fecha em 10 minutos | O bot tem o próprio relógio e cancela no prazo da tarefa |
| [Erros](https://api-docs.deepseek.com/quick_start/error_codes/) | 400, 401, 402 (conta sem saldo), 422, 429, 500 e 503 | 500 e 503 são repetidos uma vez. 429 passa direto ao próximo modelo. Os demais não se repetem, e cada um aparece com o próprio nome na tela do operador |

**Onde as páginas oficiais não concordam.** O [anúncio do V4.1-Flash](https://api-docs.deepseek.com/news/news260910/)
diz que, desde 14/09/2026, todo pedido ao `deepseek-v4-pro` é atendido pelo V4.1-Flash, com o preço do
Flash. O [histórico de mudanças](https://api-docs.deepseek.com/updates/) diz que o V4-Pro continua no ar,
com a mesma cobrança, e a página de preços ainda o lista à parte. Pergunte ao suporte da DeepSeek qual
vale antes de pagar pelo Pro.

**O que não foi possível confirmar:**

- O preço de hoje: a busca pode mostrar uma versão antiga da página.
- Se a cobrança é interrompida quando o bot cancela uma chamada que passou do prazo. Na dúvida, o custo
  estimado continua lançado.
- O tempo de resposta e a qualidade do português. Nenhuma chamada foi feita à DeepSeek.
- Um modelo chamado `deepseek-pro`: não apareceu em nenhuma página. Não use esse nome.

Nomes antigos: o [histórico de mudanças](https://api-docs.deepseek.com/updates/) marcou o desligamento de
`deepseek-chat` e `deepseek-reasoner` para 24/07/2026. `deepseek-v4-flash` ainda é aceito, mas quem atende é
o Flash atual.

**Privacidade.** A [política da DeepSeek](https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html)
diz que os dados são processados e guardados na China, e nada foi encontrado nela sobre a LGPD. Escolher
esse provedor é também aceitar isso. Ao trocar, o bot mostra o aviso de novo, e cada pessoa decide se
aceita.

O bot não liga a [verificação de segurança reforçada](https://api-docs.deepseek.com/guides/safety/)
(`safety_check`), que a documentação recomenda para serviços abertos ao público e que cobra tokens a
mais. É uma decisão de quem administra o projeto.

### Anthropic

- Os modelos atuais raciocinam antes de responder e esse raciocínio conta no limite de saída, por isso
  o limite mínimo por resposta é `ANTHROPIC_MAX_TOKENS` (4096). É também o teto de custo de uma chamada.
- O quanto o modelo raciocina vem do tipo de tarefa: `low` nas simples, `medium` na conversa e nas
  análises. `ANTHROPIC_EFFORT` fixa um nível; `off` não envia o parâmetro (modelos antigos não aceitam).
- O bot não envia temperatura para a Anthropic: os modelos atuais recusam.
- Nos modelos que podem recusar um pedido por segurança (Opus 5.x, Sonnet 5.5/5.6, Fable 5.x), a troca
  automática para outro modelo da própria Anthropic vai ligada (`fallbacks: "default"`). Ela só age
  em recusa e a resposta de troca é cobrada pela tabela do modelo que respondeu, enquanto o controle
  de custos usa o preço do modelo pedido. `ANTHROPIC_REFUSAL_FALLBACK=false` desliga.
- As tentativas repetidas ficam com a fila do bot (que reserva o custo e respeita o prazo), então o
  SDK é criado com `maxRetries: 0`.
- As instruções da conversa são iguais para todo mundo e vão marcadas para cache no provedor
  (`cache_control`): o que muda a cada pedido (data, preferências, memória) vai em outra mensagem,
  depois da parte fixa. No controle de custos, o que foi lido do cache conta como um décimo do
  preço de entrada e o que foi gravado nele, como um quarto a mais. Em modelos com leitura ainda
  mais barata a conta erra para cima, que é o lado seguro do teto.
- O Opus 5.6 exige retenção de dados de 30 dias na conta da Anthropic. Em conta com retenção zero,
  o pedido é recusado: use outro modelo ou peça a autorização à Anthropic.

## Proteções que valem para qualquer provedor

| Proteção | Onde | Como funciona |
|---|---|---|
| Consentimento | `ai-gateway.js` | Sem o aceite da pessoa, nenhuma conversa sai do servidor |
| Privacidade | `privacy.js` | Nome, telefone, e-mail, CPF e código da conta saem do texto; apelidos de amigos viram `PESSOA_n` e voltam na resposta |
| Segredos | `secret-filter.js` | PIN de acesso, PIN de amizade, senha, código de aparelho, chave de acesso, token e link com token são apagados do que segue para um modelo e da conversa guardada |
| Teto mensal do sistema | `cost-tracker.js` | Reserva o custo estimado antes de cada chamada; sem tarifa ou sem câmbio, bloqueia |
| Teto por pessoa | `usage-limits.js` | Chamadas e tokens por dia, custo por mês (`AI_USER_*`). Guarda só contadores |
| Prazo | `ai-gateway.js` | Cada tarefa tem o seu tempo; estourou, passa para o próximo modelo |
| Queda do fornecedor | `circuit-breaker.js` | Três falhas seguidas tiram o modelo da fila por um minuto |
| Tentativa repetida | `ai-gateway.js` | No máximo uma, só para falha passageira; limite de uso (429) passa direto ao próximo |
| Resposta que não serve | `ai-gateway.js` | Cortada, vazia, recusada ou interrompida: é descartada e o próximo modelo tenta |
| Chamada de ferramenta inválida | `providers/*.js` | Argumentos que não são JSON ficam marcados e a ferramenta não roda; resposta cortada não aproveita chamada pela metade |

Limites do filtro de segredos: um código de 6 dígitos solto, sem a palavra "código", "tag" ou "APP" por
perto, é igual a um valor em dinheiro e passa. O conteúdo de fotos e áudios vai para a Groq como a
pessoa mandou, porque só dá para filtrar o que já virou texto.

Com `FEATURE_CONVERSATIONAL_AI=false` e uma `GROQ_API_KEY` preenchida, o bot ainda chama a Groq pelo
caminho antigo: a frase que as regras não entendem, a categoria de um gasto desconhecido e os resumos.
Esse caminho não pede o aceite. O bot apaga segredos, telefone, e-mail, documento e código da conta antes
de enviar; nomes e descrições de gastos vão.

O teto `AI_BUDGET_DEEPSEEK_BRL` vale só para a DeepSeek sem preço em `AI_MODELS` (com as variáveis
`DEEPSEEK_PRICE_*`). Com o preço em `AI_MODELS`, ela conta no teto da conversa, `AI_BUDGET_TEXT_BRL`, como
os outros provedores.

## O que não é pago duas vezes

**No servidor**, só a explicação de um termo. "O que é amortização?" tem a mesma resposta para qualquer
pessoa, então ela vai para o modelo barato sem a conversa e sem dado nenhum, e a explicação aprovada na
conferência fica guardada na memória do servidor por 24 horas, para até 200 termos
(`AI_CACHE_TTL_MS` e `AI_CACHE_MAX_ENTRIES`; zero desliga). Só entra a mensagem que é inteira a pergunta,
sem nome, sem número e sem nada que aponte para alguém. Se mudar o modelo ou o texto das instruções, a
resposta antiga deixa de valer.

O resto não é guardado, de propósito:

| Caminho | Por quê |
|---|---|
| Conversa, respostas ditas com naturalidade, resumos e análises | Levam dados da pessoa. Uma resposta guardada poderia chegar a outra |
| Categoria de um gasto | A descrição é da pessoa. O que ela corrige pode virar uma regra só dela, que não usa IA |
| Termos que o servidor já explica sozinho | Nem chamam a IA |

**No provedor**, o cache é do começo do pedido. As instruções e a lista de ferramentas vão primeiro e
são iguais para todo mundo; o que muda (data, preferências, memória, conversa) vem depois. A tela do
operador mostra quantos tokens foram lidos do cache, quando o provedor informa.

## Como acompanhar

A tela do operador (`/admin`, com `ADMIN_TOKEN`) tem a parte **Inteligência artificial**, com uma tabela
por modelo e outra por tarefa, dos últimos 7 ou 30 dias (com o período de 90, esta parte mostra 30):

| Coluna | O que quer dizer |
|---|---|
| Tempo comum e tempo pior | Metade das respostas sai até o primeiro; 95 em cada 100, até o segundo. São aproximados |
| Erros | O provedor devolveu erro ou não respondeu: sem saldo, chave recusada, limite de uso, modelo que não existe, servidor, rede, tempo esgotado |
| Descartadas ou bloqueadas | A resposta chegou e não servia (cortada, vazia, recusada), ou a chamada nem saiu (teto de gasto, falta de preço, modelo em pausa) |
| Pelo modelo reserva | Respondeu um modelo que não era o primeiro da fila |
| Reprovadas na conferência | O texto do modelo tinha um número que não veio dos dados, ou dizia ter feito algo que não fez. A pessoa não recebeu esse texto |
| Respostas guardadas usadas | Explicações que saíram da memória do servidor, sem pagar de novo |
| Sem resposta da IA | A pessoa recebeu o texto do servidor, e o motivo |

Muita coisa em "reprovadas" ou "pelo modelo reserva" é o sinal para trocar o modelo daquela tarefa.

São só contagens por dia, sem texto, nome, telefone ou código de ninguém. Ficam em
`sistema/metricasIA/dias/{dia}` por 35 dias e são gravadas uma vez por minuto: uma queda brusca do
servidor perde no máximo o último minuto. O gasto por modelo no mês continua em
`sistema/custosIA/{mês}/modelos`.

Fica de fora: a conferência dos resumos e relatórios longos (`src/bot/reply-check.js`) recusa textos, mas
essas recusas ainda não entram na conta.

## Como acrescentar um provedor

1. Se ele fala a API de "chat completions", use `compat` ou acrescente uma linha em
   `buildModelChains` (`src/ai/model-chain.js`) com `createOpenAiCompatibleProvider`.
2. Se tem API própria, escreva um adaptador em `src/ai/providers/` com `configured()` e
   `chat(pedido)`, que recebe e devolve o formato comum descrito em `providers/openai-format.js`.
3. Acrescente o nome em `KNOWN_PROVIDERS` e a chave em `PROVIDER_KEY_ENV` (`src/config.js`).

## O que ainda não foi testado com o serviço real

Os adaptadores têm testes automáticos com respostas simuladas no formato de cada API. **Nenhum deles foi
exercitado contra o serviço de verdade neste repositório**, nem o da DeepSeek, porque isso exige chave e
gera custo. Antes de ligar um provedor novo em produção, rode a avaliação com a chave dele
(`npm run eval:ia -- --confirmo-gasto`, descrita em [`avaliacao-conversa.md`](avaliacao-conversa.md)). Ela
mede o uso das ferramentas, os números inventados, o tempo de resposta e o custo em 93 conversas fictícias.
