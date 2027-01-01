# O banco no SalvaMoney

Há dois jeitos de ligar o banco, e os dois usam a mesma conciliação:

- **Link pelo WhatsApp:** a pessoa envia `conectar banco`, aceita o aviso e recebe um link que vale 30 minutos e uma vez só. Precisa de `FEATURE_BANK_SYNC=true`, `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET` e do domínio público do serviço.
- **Meu Pluggy:** a conexão do titular é cadastrada no servidor, como explicado abaixo. Quem está cadastrado assim não usa o link.

## Link pelo WhatsApp

| Mensagem | O que acontece |
| --- | --- |
| `conectar banco` | Explica o que é lido, pede o aceite e manda o link |
| `meus bancos` · `saldo bancário` · `extrato bancário` | Mostra as conexões, o saldo e as últimas movimentações |
| `reconectar banco` | Manda um link para renovar a autorização |
| `desconectar banco` | Encerra a conexão no Pluggy e aqui. As compras já lançadas continuam |

- Cada pessoa pode ter até 5 bancos. Para o segundo, envie `conectar banco` de novo. Cada conexão traz as contas e os cartões daquele banco.
- No celular, a autorização abre o aplicativo ou o site do banco, e a página do link pode ser fechada no caminho. Por isso, quem registra a conexão também é o Pluggy, que avisa o servidor direto. O bot responde `conectado ✅` no WhatsApp, mesmo com a página fechada ou o link já vencido.
- A senha é digitada na tela do Pluggy e não passa pelo servidor do bot.
- O Pluggy recebe um código aleatório no lugar de nome, telefone e tag. Só entra a conexão que nasceu com o código da própria pessoa.
- Os dados do banco só aparecem no número de WhatsApp que fez a conexão, mesmo que outro número entre com a mesma tag.
- `apagar meus dados` também encerra as conexões. Se o Pluggy não responder, o bot repete o pedido de hora em hora.

## Meu Pluggy

Cada titular autoriza seu banco pelo fluxo oficial do [Meu Pluggy](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use). Valide a consulta com a conexão de Sandbox antes de vincular contas reais. Os comandos ficam disponíveis para o par de número completo de WhatsApp e tag cadastrado no servidor.

### Configuração

Configure `PLUGGY_PERSONAL_CONNECTIONS` como variável secreta, usando a estrutura abaixo com os dados do próprio titular.

```json
{
  "5521999999999": {
    "tag": "123456",
    "clientId": "id-do-titular",
    "clientSecret": "segredo-do-titular",
    "itemIds": ["primeira-conexao-do-titular", "segunda-conexao-do-titular"]
  }
}
```

Cada número aceita até cinco conexões do mesmo titular. Mantenha `itemId` no singular quando houver só uma conexão, ou use a lista `itemIds`. Use as credenciais do respectivo titular e remova uma conexão se ele revogar a autorização. A mesma conexão não pode ser usada por dois titulares: o servidor recusa a configuração ao iniciar.

## Comandos

| Mensagem | O que acontece |
| --- | --- |
| `conciliar banco` | Mostra o que já estava anotado, o que é novo e o que não é gasto. Só lança depois do *SIM* |
| `conciliar banco 60 dias` | Mesmo processo, com outro período (de 7 a 120 dias) |
| `ativar conciliação automática` | Antes de cada fechamento, lança as compras novas e separa o que for duvidoso |
| `desfazer conciliação` | Tira o que a última conciliação lançou. O que foi anotado à mão continua, e o que você apagou ou juntou depois não volta |
| `gastos do banco` | Total do mês por conta e cartão, sem contar a fatura duas vezes |
| `revisar` ou `tem parcela duplicada?` | Pergunta, um por um, os casos de possível duplicidade |
| `desfazer revisão` | Desfaz a última resposta da revisão |

## Como cada movimentação é tratada

- **Compra no cartão ou saída da conta:** é gasto. Se já existe um lançamento igual, o bot só liga os dois. Se parece igual, pergunta.
- **Valor anotado sem os centavos:** `mercado 92` e R$ 92,35 no banco são a mesma compra. Com o mesmo nome até o dia seguinte, ou a mesma categoria no mesmo dia, o bot liga as duas e acerta os centavos. Na dúvida, pergunta: valor arredondado na dezena (`mercado 90`), anotado dias depois ou com outro nome (`janta 67` para o restaurante). Vale nas duas ordens, anotando antes ou depois de o banco mostrar.
- **Conta dividida:** o banco mostra o valor cheio, e nos gastos fica só a parte da pessoa.
- **Pagamento da fatura:** não é gasto. As compras do cartão já contaram quando foram feitas. O bot reconhece o pagamento pela descrição e também pelo valor e pela data da fatura, o que cobre boletos sem descrição clara.
- **Transferência entre contas próprias, aplicação e resgate:** ficam fora dos gastos.
- **Parcelas:** cada parcela conta no próprio mês. As próximas entram como previstas e são trocadas pela cobrança real quando ela chega. Se o banco também mandar a compra inteira, ela fica de fora. Quem anotou o total arredondado (`sofá 3011 em 2x`) vê as parcelas seguintes acompanharem o valor cobrado.
- **Estorno:** anula a compra correspondente. Se a compra já estava nos gastos, trazida pelo banco ou anotada à mão, o bot pergunta antes de tirar. Quando o banco mostra o estorno antes da compra, ele espera por ela.
- **Compra que some do banco:** costuma ser pré-autorização cancelada. Depois de alguns dias o bot pergunta.

Quando a autorização é renovada, o banco troca os identificadores das movimentações. O bot reconhece as mesmas linhas e não lança de novo.

## Privacidade

A consulta é feita quando a pessoa pede ou, com a conciliação automática ligada, antes do fechamento. O extrato completo não é gravado: ficam só os lançamentos criados e um identificador embaralhado de cada movimentação, usado para não repetir. Dados bancários não são enviados ao modelo de IA e não aparecem nos logs.

## Diagnóstico

Para testar com valores fictícios, use `node --test test/pluggy-client.test.js test/bank-engine.test.js test/bank-sync.test.js test/bank-link.test.js test/review.test.js`. A prévia independente `node --env-file=.env scripts/pluggy-preview.js` aceita `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET`, `PLUGGY_ITEM_ID` e opcionalmente `PLUGGY_ACCOUNT_ID`. A saída pode conter dados financeiros e deve ficar no terminal privado.
