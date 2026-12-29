# Provedores de IA

O bot conversa com modelos de vários fornecedores pela mesma porta (`src/ai/ai-gateway.js`). Trocar de
fornecedor é mudar uma variável de ambiente: nenhuma parte do bot sabe qual modelo está respondendo.

## Como escolher os modelos

Três filas, uma por papel. Em cada fila os modelos são tentados na ordem; se um falha, estoura o
tempo, recusa ou devolve resposta cortada, o próximo assume.

| Variável | Papel | Para quê |
|---|---|---|
| `AI_MODELS` | `chat` | Conversa com a pessoa e decide quais ferramentas chamar |
| `AI_MODELS_FAST` | `fast` | Reescreve respostas curtas e resume a conversa. Vazio: usa `AI_MODELS` |
| `AI_MODELS_SMART` | `smart` | Análises mais longas. Vazio: usa `AI_MODELS` |

Formato de cada entrada: `provedor:modelo@entrada/saida`

- `entrada/saida` é o preço em **dólares por milhão de tokens**, com ponto decimal (a vírgula separa
  os modelos da fila).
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

## O que cada provedor precisa

| Provedor | Variáveis | Observações |
|---|---|---|
| `groq` | `GROQ_API_KEY` | Já usado para áudio e imagem |
| `deepseek` | `DEEPSEEK_API_KEY` | |
| `gemini` | `GEMINI_API_KEY` | Pelo endereço compatível com OpenAI do Google |
| `openai` | `OPENAI_API_KEY` | Envia `max_completion_tokens`; temperatura só com `OPENAI_SEND_TEMPERATURE=true` |
| `anthropic` | `ANTHROPIC_API_KEY` | Pelo SDK oficial. Ver abaixo |
| `ollama` | `OLLAMA_BASE_URL` | Servidor próprio; não entra no contador de custo por token |
| `compat` | `AI_COMPAT_BASE_URL` (+ `AI_COMPAT_API_KEY`) | Qualquer serviço com a API de "chat completions". Só HTTPS, ou HTTP na rede interna |

Assinatura pessoal de ChatGPT ou do Claude **não** é chave de API. Cada fornecedor cobra a API à parte,
por uso, em uma conta de desenvolvedor.

### Anthropic

- Os modelos atuais raciocinam antes de responder e esse raciocínio conta no limite de saída, por isso
  o limite mínimo por resposta é `ANTHROPIC_MAX_TOKENS` (4096). É também o teto de custo de uma chamada.
- O quanto o modelo raciocina vem do tipo de tarefa (`low` nas tarefas simples, `medium` na conversa,
  `high` nas análises). `ANTHROPIC_EFFORT` fixa um nível; `off` não envia o parâmetro (modelos antigos
  não aceitam).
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
| Teto mensal do sistema | `cost-tracker.js` | Reserva o custo estimado antes de cada chamada; sem tarifa ou sem câmbio, bloqueia |
| Teto por pessoa | `usage-limits.js` | Chamadas e tokens por dia, custo por mês (`AI_USER_*`). Guarda só contadores |
| Prazo | `ai-gateway.js` | Cada chamada tem tempo máximo; estourou, passa para o próximo modelo |
| Queda do fornecedor | `circuit-breaker.js` | Três falhas seguidas tiram o modelo da fila por um minuto |
| Tentativa repetida | `ai-gateway.js` | No máximo uma, só para falha passageira; limite de uso (429) passa direto ao próximo |
| Chamada de ferramenta inválida | `providers/*.js` | Argumentos que não são JSON ficam marcados e a ferramenta não roda; resposta cortada não aproveita chamada pela metade |

O uso por modelo (chamadas, tokens e custo estimado) fica em `sistema/custosIA/{mês}/modelos`.

## Como acrescentar um provedor

1. Se ele fala a API de "chat completions", use `compat` ou acrescente uma linha em
   `buildModelChains` (`src/ai/model-chain.js`) com `createOpenAiCompatibleProvider`.
2. Se tem API própria, escreva um adaptador em `src/ai/providers/` com `configured()` e
   `chat(pedido)`, que recebe e devolve o formato comum descrito em `providers/openai-format.js`.
3. Acrescente o nome em `KNOWN_PROVIDERS` e a chave em `PROVIDER_KEY_ENV` (`src/config.js`).

## O que ainda não foi testado com o serviço real

Os adaptadores têm testes automáticos com respostas simuladas no formato de cada API. Nenhum deles foi
exercitado contra o serviço de verdade neste repositório, porque isso exige chave e gera custo. Antes
de ligar um provedor novo em produção, rode o roteiro de avaliação com a chave dele
(`npm run eval:ia -- --confirmo-gasto`, descrito em `docs/avaliacao-conversa.md`). Ele mede uso das
ferramentas, números inventados, tempo de resposta e custo em 12 conversas fictícias.
