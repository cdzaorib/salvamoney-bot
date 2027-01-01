# Inteligência financeira: o que existe e o que falta

Um mapa das funções que vão além de anotar gastos: importar documentos, simular decisões, prever,
avisar e exportar. Diz o que já existia, o que entrou na Fase 5 e o que continua faltando.

Regra que vale para tudo aqui: **quem calcula é o motor de regras**. A IA explica com os números
que o motor entrega, e uma resposta com um número que não veio do motor é barrada.

## Importar documentos

| Documento | Situação |
|---|---|
| **Extrato de conta ou fatura em CSV** | Lido do jeito que o banco exporta, sem legenda |
| **Extrato de conta ou fatura em OFX** | Lido, sem legenda |
| Foto de comprovante e áudio | Já existiam, pelo modelo de visão e de voz, quando a IA está ligada e aceita |
| Planilha Excel | Não é lida. O bot responde pedindo para salvar em CSV |
| PDF | Não é lido. Ler PDF de banco com segurança pede uma biblioteca e testes por banco. O bot responde pedindo CSV ou OFX |
| Outros arquivos | O bot responde dizendo o que mandar no lugar |

O caminho é o mesmo para CSV e OFX:

1. A pessoa envia o arquivo pelo WhatsApp. Não precisa de legenda nem de banco conectado.
2. O bot mostra a **prévia** e não grava nada: quantas compras novas, o total, quantas já estavam
   registradas, quantas precisam de confirmação, o que ficou de fora e as linhas inválidas.
3. Só com o **SIM** as compras entram.
4. **Desfazer importação** tira o lote inteiro.

O que os dois respeitam, com teste para cada linha:

- **Não conta duas vezes.** Em extrato de conta, pagamento de fatura, salário, aplicação e resgate
  não viram gasto: a fatura já tem as compras, e somar as duas coisas dobraria o gasto. As linhas
  passam pelo mesmo classificador da conciliação bancária.
- **Não duplica.** O mesmo arquivo enviado de novo não cria nada. Uma compra que a pessoa já tinha
  anotado é reconhecida. A mesma compra vinda de CSV e de OFX é a mesma compra.
- **Duas compras iguais no mesmo dia são duas** no extrato em CSV e, no OFX, quando o banco deu um número
  a cada uma. Na fatura em CSV, a linha repetida conta uma vez e aparece como repetida na prévia.
- **Centavos inteiros**, sem passar por número quebrado.
- **Estorno abate a compra.**
- O número da conta não é guardado, só um resumo dele. O documento, a agência e a conta de quem recebeu
  um Pix saem da descrição.

### Como o CSV é entendido

Cada banco exporta de um jeito. O leitor procura a tabela e entende:

| O que muda de um banco para outro | O que o bot aceita |
|---|---|
| Separador e acentos | `;`, `,` ou tabulação. UTF-8 ou Windows-1252 |
| Linhas antes da tabela | Até 30 linhas de apresentação (agência, período, saldo) |
| Nome das colunas | Data, data lançamento, histórico, descrição, título, estabelecimento, valor e variações |
| Sem cabeçalho | Três colunas: data, descrição e valor |
| O que saiu e o que entrou | Sinal de menos, colunas de crédito e débito, colunas de entrada e saída, ou uma coluna com D e C |
| Data | `05/12/2026`, `05/12/26`, `05-12-2026`, `2026-12-05` e `20261205`, com ou sem hora |
| Valor | `1.234,56`, `1234.56`, `1,234.56`, com ou sem `R$` |
| Descrição que continua na linha de baixo | As duas partes são juntadas |
| Saldo anterior, saldo do dia e total | Ignorados |

Na conta, o gasto vem negativo. Na fatura, a compra vem positiva. Por isso o bot decide primeiro qual dos
dois é, pelas colunas. Quando o arquivo serviria para os dois, a prévia diz como leu, e a pessoa pode
mandar de novo com a legenda *extrato* ou *fatura*. Um extrato sem nenhum sinal de menos não lança nada:
não há como saber o que saiu.

Limites: um Pix para a própria conta em outro banco aparece como saída, porque o arquivo não diz de quem
é a conta de destino. Dá para apagar depois, ou usar a conexão com o banco, que reconhece os dois lados.

### Arquivo perigoso

O arquivo vem de fora e é tratado como dado não confiável.

| Situação | O que acontece |
|---|---|
| Compactado, programa, PDF, imagem (pelo começo do arquivo) | Recusado sem abrir |
| Byte nulo no meio do texto | Recusado |
| Mais de 300 KB ou mais de 400 linhas | Recusado, com a orientação de exportar um período menor |
| Declaração de tipo, entidade externa ou script no OFX | Recusado. Não se usa biblioteca de XML: não há entidade para resolver |
| Texto que não é OFX nem uma tabela com data, descrição e valor | Recusado |
| Caracteres de controle e marcas na descrição | Removidos. A descrição é cortada em 100 caracteres |
| Texto da descrição tentando dar ordens ("ignore as regras") | É só texto de descrição. A descrição de compra importada não é entregue à IA |

Limites: bancos que exportam fora do padrão podem ter linhas contadas como inválidas. Os arquivos
de teste são sintéticos, com os nomes de colunas que os bancos usam; nenhum arquivo de banco real foi usado.

## Simular decisões

Já existia: compra à vista ou parcelada contra o saldo livre (`purchase-simulation.js`), projeção de
parcelas (`installment-projection.js`) e simulação de investimento com as taxas conferidas na fonte
(`investment-simulation.js`). As contas são do motor.

## Prever

Já existia: saldo livre até o próximo pagamento, com as contas que ainda vencem e a meta separadas
(`free-balance.js`); ritmo de gastos por dia, dos últimos 28 dias, sem contas e parcelas; e a
estimativa de quanto o mês fecha (`spending-insights.js`). São médias simples, explicáveis.

**Novo na Fase 5:** cada número sai com a sua **natureza**, para a IA e para a tela do aplicativo.

| Natureza | Quer dizer |
|---|---|
| observado | Lido no banco conectado |
| informado | Dito pela pessoa |
| calculado | Conta feita com a renda informada e o que foi anotado |
| previsto | Estimativa pelo ritmo de gastos |

A IA é instruída a dizer que um valor previsto é estimativa e a nunca apresentá-lo como saldo. Sem
histórico suficiente, não há previsão: os campos vêm vazios em vez de um número inventado. Nenhuma
conta nova foi criada; a previsão só rotula o que o motor já calculava.

Não existe: previsão por aprendizado de máquina, sazonalidade (13º, IPVA), intervalo de confiança.
Com poucas semanas de dados por pessoa, uma média simples erra menos e se explica melhor.

## Regras configuradas pela pessoa

Já existia: alertas de limite por categoria ou do mês (`alert-service.js`), lembretes de contas,
assinaturas e fechamento semanal. São regras estruturadas e validadas; ninguém escreve código.

Não existe: regra livre do tipo "se acontecer X, faça Y" com ações variadas.

## Relatórios e exportação

Já existia: resumo do mês, raio-x por categoria e estabelecimento, comparação com o mês anterior,
fechamento semanal e exportação de todos os dados da conta pelo WhatsApp.

**Novo na Fase 5:** exportação dos gastos de um mês em **CSV**, pela API do aplicativo
(`GET /api/v1/expenses/export`). Texto que viraria fórmula em planilha sai neutralizado; cada
exportação fica na atividade da conta; o arquivo pode ser importado de volta.

Não existe: exportação em Excel e PDF, e envio do arquivo pelo próprio WhatsApp (o canal só manda
texto).

## Finanças compartilhadas e investimentos

Já existiam: amigos, divisão de contas, cobranças com estados, metas compartilhadas; pesquisa de
investimentos com fontes e sem ordem de compra. Sem mudança na Fase 5.

## Testes

- [`test/statement-ofx.test.js`](../test/statement-ofx.test.js)
- [`test/forecast-view.test.js`](../test/forecast-view.test.js)
- [`test/api-v1.test.js`](../test/api-v1.test.js) (exportação)
