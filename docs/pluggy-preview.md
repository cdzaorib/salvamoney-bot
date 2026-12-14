# Meu Pluggy no SalvaMoney

Cada titular autoriza seu banco pelo fluxo oficial do [Meu Pluggy](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use). Valide a consulta com a conexão de Sandbox antes de vincular contas reais. O comando fica disponível para o par de número completo de WhatsApp e tag cadastrado no servidor.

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

Cada número aceita até cinco conexões do mesmo titular. Mantenha `itemId` no singular quando houver só uma conexão, ou use a lista `itemIds`. Use as credenciais do respectivo titular e remova uma conexão se ele revogar a autorização. O comando `gastos do banco` mostra os débitos em BRL do mês por conta e as compras lançadas por cartão. A saída segue a ordem das conexões cadastradas. As saídas incluem transferências e pagamentos da fatura. Somá-las às compras do cartão pode duplicar esses pagamentos.

A consulta é sob demanda. `fechamento financeiro` e `revisar gastos do banco` cruzam os últimos sete dias com os lançamentos do SalvaMoney. Uma coincidência de data, valor e descrição só é indicada como única quando há uma candidata de cada lado. Casos com mesmo valor no mesmo dia ficam para revisar. Pagamentos de fatura e transferências próprias identificáveis ficam separados. A revisão não grava o extrato e não envia dados bancários ao modelo.

Para diagnóstico local com valores fictícios, use `node --test test/pluggy-preview.test.js test/personal-finance.test.js`. A prévia independente `node --env-file=.env scripts/pluggy-preview.js` aceita `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET`, `PLUGGY_ITEM_ID` e opcionalmente `PLUGGY_ACCOUNT_ID`. A saída pode conter dados financeiros e deve ficar no terminal privado.
