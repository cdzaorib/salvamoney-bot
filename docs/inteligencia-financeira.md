# Inteligência financeira: o que existe e o que falta

Um mapa das funções que vão além de anotar gastos: importar documentos, simular decisões, prever,
avisar e exportar. Diz o que já existia, o que entrou na Fase 5 e o que continua faltando.

Regra que vale para tudo aqui: **quem calcula é o motor de regras**. A IA explica com os números
que o motor entrega, e uma resposta com um número que não veio do motor é barrada.

## Importar documentos

| Documento | Situação |
|---|---|
| Fatura em CSV | Já existia |
| **Extrato de conta ou fatura em OFX** | **Novo na Fase 5** |
| Foto de comprovante e áudio | Já existiam, pelo modelo de visão e de voz, quando a IA está ligada e aceita |
| Planilha Excel | Não existe. Dá para exportar a planilha em CSV e enviar |
| PDF | Não existe. Ler PDF de banco com segurança pede uma biblioteca e testes por banco |

O caminho é o mesmo para CSV e OFX:

1. A pessoa envia o arquivo pelo WhatsApp. O OFX não precisa de legenda.
2. O bot mostra a **prévia** e não grava nada: quantas compras novas, o total, quantas já estavam
   registradas, quantas precisam de confirmação, o que ficou de fora e as linhas inválidas.
3. Só com o **SIM** as compras entram.
4. **Desfazer importação** tira o lote inteiro.

O que o OFX respeita, com teste para cada linha:

- **Não conta duas vezes.** Em extrato de conta, pagamento de fatura, salário, aplicação e resgate
  não viram gasto: a fatura já tem as compras, e somar as duas coisas dobraria o gasto. As linhas
  passam pelo mesmo classificador da conciliação bancária.
- **Não duplica.** O mesmo arquivo enviado de novo não cria nada. Uma compra que a pessoa já tinha
  anotado é reconhecida. A mesma compra vinda de CSV e de OFX é a mesma compra.
- **Duas compras iguais no mesmo dia são duas** quando o banco deu um número a cada uma.
- **Centavos inteiros**, sem passar por número quebrado.
- **Estorno abate a compra.**
- O número da conta não é guardado, só um resumo dele.

### Arquivo perigoso

O arquivo vem de fora e é tratado como dado não confiável.

| Situação | O que acontece |
|---|---|
| Compactado, programa, PDF, imagem (pelo começo do arquivo) | Recusado sem abrir |
| Byte nulo no meio do texto | Recusado |
| Mais de 300 KB ou mais de 400 movimentações | Recusado, com a orientação de exportar um período menor |
| Declaração de tipo, entidade externa ou script | Recusado. Não se usa biblioteca de XML: não há entidade para resolver |
| Texto que não é OFX | Recusado |
| Caracteres de controle e marcas na descrição | Removidos. A descrição é cortada em 100 caracteres |
| Texto da descrição tentando dar ordens ("ignore as regras") | É só texto de descrição. A descrição de compra importada não é entregue à IA |

Limites: bancos que exportam OFX fora do padrão podem ter linhas contadas como inválidas. O arquivo
de teste é sintético; nenhum OFX de banco real foi usado.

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
