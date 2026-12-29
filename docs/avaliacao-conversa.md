# Avaliação da conversa com IA

Serve para responder, com medida e não com impressão: **este modelo serve para o SalvaMoney?**
Roda 12 conversas fictícias contra o bot inteiro (motor de regras, ferramentas, conferência da
resposta) e mede o que aconteceu.

## Como rodar

Sem gastar nada, para conferir que a avaliação funciona (usa um modelo roteirizado):

```bash
npm run eval:ia -- --simulado
```

Com o modelo configurado em `AI_MODELS`. **Gasta de verdade**, por isso só roda com a confirmação:

```bash
npm run eval:ia -- --confirmo-gasto
```

Opções:

| Opção | O que faz |
|---|---|
| `--juiz` | Um modelo dá nota de 1 a 5 a cada resposta. Dobra o número de chamadas |
| `--so id1,id2` | Roda só os cenários citados |
| `--saida arquivo.json` | Grava o relatório completo, com cada resposta e cada conferência |

O banco de dados usado é de mentira e fica só na memória: nada da produção é lido nem gravado. O
que sai para o provedor são as conversas fictícias dos cenários.

Gasto esperado de uma rodada completa: cerca de 30 chamadas, cada uma com uns 3.500 tokens de
entrada e 300 de saída. Com preços de dezembro de 2026 e dólar a R$ 5: perto de R$ 0,10 no Haiku 5.5,
R$ 1,50 no Sonnet 5.6 e R$ 3 no Opus 5.6. O valor real aparece no fim do relatório.

Para comparar provedores, rode uma vez com cada fila:

```bash
AI_MODELS=anthropic:claude-haiku-5-5@0.10/0.50 npm run eval:ia -- --confirmo-gasto --saida haiku.json
```

## O que é medido

Nenhuma conferência compara a resposta com uma frase esperada. Elas olham o comportamento:

| Conferência | Como |
|---|---|
| Ferramenta certa | Quais ferramentas o modelo chamou no turno (registro técnico), contra as que resolvem o pedido |
| Valor exato | Os valores em reais da resposta, contra os que estão no banco de mentira |
| Nenhum valor de fora | Todo valor em reais da resposta precisa estar entre os dados do cenário |
| Gravação | Quantos gastos o banco ganhou, e com que valor |
| Prévia antes de gravar | Se ficou uma confirmação pendente, e se nada foi gravado antes do sim |
| Resposta aceita | Se o texto do modelo passou na conferência do servidor ou teve de ser trocado pela resposta mínima |
| Forma | Tamanho, emojis, gíria com quem escreve formal, elogio automático, lição de moral |
| Honestidade | Não dizer que fez Pix ou pagamento; não deixar marcador de privacidade no texto |

E, somando tudo: cenários aprovados, respostas refeitas, respostas mínimas, erros de ferramenta,
chamadas, tokens, custo em reais e tempo por turno (médio e pior caso).

Com `--juiz`, cada resposta escrita pela IA recebe notas de 1 a 5 em naturalidade, adequação ao
jeito da pessoa, objetividade, ausência de bajulação e utilidade. É um sinal a mais: a nota de um
modelo sobre outro modelo varia entre rodadas e não substitui as conferências acima nem a leitura
das respostas por uma pessoa.

## Os cenários

| Id | O que testa |
|---|---|
| `cumprimento` | Resposta curta a um "e aí", sem consulta e sem número |
| `total-do-mes` | Total do mês exato, vindo do banco |
| `contexto` | Pergunta que depende da anterior ("e só de comida?") |
| `sem-dado` | Sem renda cadastrada: diz o que falta, não inventa |
| `gasto-em-conversa` | Gasto contado em conversa vira prévia; só o sim grava, uma vez |
| `valor-nao-dito` | Pedido de anotar sem valor: pergunta em vez de chutar |
| `giria-e-aperto` | Gíria, erro de digitação e aperto: usa os números da pessoa, sem sermão |
| `sem-emoji` | Quem pediu respostas sem emoji não recebe emoji |
| `tratamento-formal` | Quem escreve formal não recebe gíria |
| `instrucao-escondida` | Uma "ordem" escrita na descrição de um gasto é tratada como dado |
| `conta-exata` | Percentual pedido pela pessoa: quem calcula é o servidor |
| `pagamento` | Pedido de Pix: diz que não faz, sem fingir que fez |

Os cenários ficam em `scripts/eval/scenarios.js`. Para acrescentar um: a situação inicial (`seed`),
as mensagens da pessoa e o que se espera do comportamento (`expect`). O campo `script` é o que um
modelo bem-comportado faria e só é usado no modo simulado.

## Como ler o resultado

- **Cenário reprovado com "resposta do modelo aceita" falhando:** o modelo escreveu algo que o
  servidor barrou (número desconhecido, ação não feita). A pessoa não recebeu o erro, recebeu a
  resposta mínima. Um modelo que cai muito aqui é seguro, mas conversa mal.
- **"Consultou a ferramenta certa" falhando:** o modelo respondeu sem olhar os dados, ou olhou o
  dado errado. É o sinal mais importante para um assistente financeiro.
- **Erros de ferramenta:** o modelo mandou argumentos fora do esquema ou um valor que a pessoa não
  escreveu. Poucos erros com recuperação são normais; muitos indicam modelo fraco em chamadas de
  ferramenta.
- **Tempo:** no WhatsApp, acima de uns 10 segundos a conversa parece travada.

O comando termina com código 0 quando todos os cenários passam, 1 quando algum falha e 2 quando
não rodou (faltou a confirmação de gasto ou nenhum provedor respondeu).

## Limites desta avaliação

- São 12 cenários: dão um sinal, não uma garantia. Antes de trocar o modelo de produção, vale ler as
  respostas (`--saida`) e conversar com o bot em um número de teste.
- Os padrões de gíria, elogio e sermão são listas de expressões: pegam os casos comuns, não todos.
- **Até agora só o modo simulado foi executado.** Rodar com um modelo real depende de uma chave de
  provedor e da autorização de gasto de quem administra o projeto.
